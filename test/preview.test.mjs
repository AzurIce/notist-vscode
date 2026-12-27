import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import * as http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import { build } from 'esbuild';

const wasmDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../vendor/notist-html-wasm');

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/extension.ts', import.meta.url))],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  external: ['vscode', 'vscode-languageclient/node'],
  logOverride: { 'empty-import-meta': 'silent' },
});

function makeDefaultEvaluatedIr(source = '# Hello\n\nBody\n') {
  const encoder = new TextEncoder();
  const totalBytes = encoder.encode(source).length;
  const hEnd = Math.min(7, totalBytes);
  const pStart = Math.min(9, totalBytes);
  const pEnd = Math.max(pStart, totalBytes - 1);
  return {
    kind: 'document',
    span: { start: 0, end: totalBytes },
    body: {
      kind: 'fragment',
      span: { start: 0, end: totalBytes },
      children: [
        {
          kind: 'heading',
          level: 1,
          span: { start: 0, end: hEnd },
          title: { kind: 'text', value: 'Hello', span: { start: 2, end: hEnd } },
        },
        {
          kind: 'paragraph',
          span: { start: pStart, end: pEnd },
          content: {
            kind: 'fragment',
            span: { start: pStart, end: pEnd },
            children: [
              { kind: 'text', value: 'Body ', span: { start: pStart, end: pEnd } },
              {
                kind: 'wikiLink',
                target: 'guide#intro',
                span: { start: 0, end: 0 },
                label: { kind: 'text', value: 'Guide', span: { start: 0, end: 0 } },
              },
              {
                kind: 'image',
                target: './pic.png',
                alt: 'Pic',
                span: { start: 0, end: 0 },
              },
            ],
          },
        },
        {
          kind: 'custom',
          module: 'lib/ui.not',
          name: 'card',
          span: { start: 0, end: 0 },
          props: [['title', { kind: 'string', value: 'Demo' }]],
        },
      ],
    },
  };
}

function createPreviewHarness(options = {}) {
  const handlers = {};
  const commands = {};
  const instances = [];
  const panels = [];
  const warnings = [];
  const infos = [];
  const errors = [];
  const contexts = new Map();
  const requests = [];
  const openedDocs = [];
  const shownDocs = [];
  const revealedRanges = [];
  const externalLinks = [];
  const settings = {
    'server.path': 'notist',
    'server.args': ['lsp'],
    'preview.debounceMs': 10,
    'preview.scrollPreviewWithEditor': true,
    'preview.scrollEditorWithPreview': true,
    'preview.clickToSource': true,
    'preview.mathMode': 'raw',
    ...(options.settings ?? {}),
  };

  let evaluateDocumentSupported = options.evaluateDocumentSupported ?? true;
  let renderDocumentSupported = options.renderDocumentSupported ?? true;
  let packageAssetResponder = options.packageAssetResponder ?? (() => null);

  let evaluateResponder = options.evaluateResponder ?? ((params) => ({
    version: 1,
    irVersion: 1,
    ir: makeDefaultEvaluatedIr(params.text ?? '# Hello\n\nBody\n'),
    title: 'Hello',
    manifest: {
      components: [
        {
          tag: 'notist-lib-card',
          modulePath: 'lib/ui.not',
          name: 'card',
          entryPath: 'lib/card.js',
          scriptCandidates: ['lib/card.js'],
        },
      ],
      componentTags: {
        'lib/ui.not::card': 'notist-lib-card',
      },
      packageAssets: [],
      verifiedPackageMounts: [],
      wikilinkHrefs: {
        'guide#intro': '../guide.md#intro',
      },
      vrootPrefix: null,
      dependencies: {},
      layoutModuleKey: null,
      missingAssets: [],
    },
    error: null,
    missingImports: [],
    missingData: [],
  }));

  let renderResponder = options.renderResponder ?? ((params) => ({
    version: 1,
    html: `<section data-notist-line="0"><h1 data-notist-line="0" data-notist-start="0">Hello</h1><p data-notist-line="2" data-notist-start="9">Body</p></section>`,
    title: 'Hello',
    headings: [{ level: 1, id: 'hello', text: 'Hello', line: 0 }],
    components: [
      {
        tag: 'notist-lib-card',
        modulePath: 'lib/ui.not',
        name: 'card',
        entryPath: 'lib/card.js',
        scriptCandidates: ['lib/card.js'],
      },
    ],
    error: null,
    missingImports: [],
    missingData: [],
    missingAssets: [],
    packageAssets: [],
  }));

  const uri = (file) => ({
    scheme: 'file',
    fsPath: file,
    toString: () => pathToFileURL(file).href,
  });

  const folderPaths = options.folders ?? ['/project/a'];
  const folders = folderPaths.map((file, index) => ({
    uri: uri(file),
    name: path.basename(file),
    index,
  }));

  const makeDoc = (file, languageId = 'notist-markdown', text = '# Hello\n\nBody\n', version = 1) => {
    const doc = {
      uri: uri(file),
      languageId,
      version,
      get lineCount() {
        return doc._text.split('\n').length;
      },
      _text: text,
      getText: () => doc._text,
      positionAt: (offset) => {
        const lines = doc._text.slice(0, offset).split('\n');
        return { line: lines.length - 1, character: lines[lines.length - 1].length };
      },
    };
    return doc;
  };

  const disposable = () => ({ dispose() {} });
  const event = (name) => (callback) => {
    handlers[name] = handlers[name] ?? [];
    handlers[name].push(callback);
    return disposable();
  };
  const emit = (name, payload) => {
    for (const fn of handlers[name] ?? []) {
      fn(payload);
    }
  };

  const workspace = {
    isTrusted: true,
    workspaceFolders: folders,
    textDocuments: [],
    getWorkspaceFolder: (value) => folders.find((folder) => value.fsPath.startsWith(`${folder.uri.fsPath}/`)),
    getConfiguration: () => ({
      get: (key, fallback) => (key in settings ? settings[key] : fallback),
    }),
    createFileSystemWatcher: () => disposable(),
    findFiles: async () => (options.hasManifest ? [uri('/project/a/Notist.toml')] : []),
    openTextDocument: async (targetUri) => {
      const existing = workspace.textDocuments.find((d) => d.uri.toString() === targetUri.toString());
      if (existing) return existing;
      const created = makeDoc(targetUri.fsPath, 'markdown', '# Linked\n');
      openedDocs.push(created);
      workspace.textDocuments.push(created);
      return created;
    },
    onDidOpenTextDocument: event('open'),
    onDidChangeTextDocument: event('change'),
    onDidSaveTextDocument: event('save'),
    onDidGrantWorkspaceTrust: event('trust'),
    onDidChangeWorkspaceFolders: event('folders'),
    onDidChangeConfiguration: event('configuration'),
  };

  class LanguageClient {
    constructor(id, name, server, opts) {
      Object.assign(this, { id, name, server, options: opts, disposed: false, started: false });
      this.initializeResult = {
        capabilities: {
          experimental: {
            notist: {
              protocolVersion: 1,
              editorDecor: true,
              evalWidgets: true,
              evalWidgetsIr: evaluateDocumentSupported,
              evaluateDocument: evaluateDocumentSupported,
              renderDocument: renderDocumentSupported,
              readPackageAsset: true,
              readVirtualDocument: true,
            },
          },
        },
      };
      instances.push(this);
    }
    async start() {
      this.started = true;
    }
    async dispose() {
      this.disposed = true;
    }
    async sendRequest(method, params) {
      requests.push({ method, params });
      if (method === 'notist/evaluateDocument') {
        return evaluateResponder(params);
      }
      if (method === 'notist/renderDocument') {
        return renderResponder(params);
      }
      if (method === 'notist/readPackageAsset') {
        return packageAssetResponder(params);
      }
      return null;
    }
  }

  class Position {
    constructor(line, character) {
      this.line = line;
      this.character = character;
    }
  }

  class Range {
    constructor(startLine, startChar, endLine, endChar) {
      if (typeof startLine === 'object') {
        this.start = startLine;
        this.end = startChar;
      } else {
        this.start = new Position(startLine, startChar);
        this.end = new Position(endLine, endChar);
      }
    }
  }

  const windowObj = {
    activeTextEditor: undefined,
    visibleTextEditors: [],
    createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
    showErrorMessage: async (message) => { errors.push(message); },
    showWarningMessage: async (message) => { warnings.push(message); },
    showInformationMessage: async (message) => { infos.push(message); },
    onDidChangeActiveTextEditor: event('activeEditor'),
    onDidChangeTextEditorVisibleRanges: event('visibleRanges'),
    showTextDocument: async (doc, opts) => {
      shownDocs.push({ doc, opts });
      const editor = {
        document: doc,
        viewColumn: opts?.viewColumn ?? 1,
        revealRange: (range, type) => {
          revealedRanges.push({ uri: doc.uri.fsPath, range, type });
        },
      };
      return editor;
    },
    createWebviewPanel: (viewType, title, showOptions, panelOptions) => {
      let disposeListener;
      let messageListener;
      const posted = [];
      const panel = {
        viewType,
        title,
        showOptions,
        panelOptions,
        posted,
        disposed: false,
        revealed: [],
        webview: {
          cspSource: 'https://vscode-webview.local',
          html: '',
          asWebviewUri: (u) => ({
            toString: () => `https://webview.local${u.fsPath}`,
          }),
          postMessage: async (msg) => {
            posted.push(msg);
            return true;
          },
          onDidReceiveMessage: (cb) => {
            messageListener = cb;
            return disposable();
          },
          _receive: async (msg) => {
            if (messageListener) await messageListener(msg);
          },
        },
        reveal: (col, preserveFocus) => {
          panel.revealed.push({ col, preserveFocus });
        },
        onDidDispose: (cb) => {
          disposeListener = cb;
          return disposable();
        },
        dispose: () => {
          panel.disposed = true;
          if (disposeListener) disposeListener();
        },
      };
      panels.push(panel);
      return panel;
    },
  };

  const vscode = {
    workspace,
    window: windowObj,
    Uri: {
      file: uri,
      parse: (raw) => ({ toString: () => raw }),
    },
    Position,
    Range,
    ViewColumn: { Active: -1, Beside: -2, One: 1 },
    TextEditorRevealType: { AtTop: 3, InCenterIfOutsideViewport: 2 },
    RelativePattern: class {
      constructor(base, pattern) {
        Object.assign(this, { base, pattern });
      }
    },
    env: {
      openExternal: async (target) => {
        externalLinks.push(target.toString());
        return true;
      },
    },
    commands: {
      registerCommand: (name, cb) => {
        commands[name] = cb;
        return disposable();
      },
      executeCommand: async (cmd, key, value) => {
        if (cmd === 'setContext') contexts.set(key, value);
      },
    },
  };

  const module = { exports: {} };
  vm.runInNewContext(bundle.outputFiles[0].text, {
    module,
    exports: module.exports,
    __dirname: wasmDir,
    Buffer,
    URL,
    TextEncoder,
    TextDecoder,
    WebAssembly,
    Uint8Array,
    setTimeout,
    clearTimeout,
    require: (name) =>
      name === 'vscode'
        ? vscode
        : name === 'vscode-languageclient/node'
          ? { LanguageClient }
          : name === 'node:path'
            ? path
            : name === 'node:crypto'
              ? crypto
              : name === 'node:http'
                ? http
                : name === 'node:fs/promises'
                  ? fsPromises
                  : null,
  });

  return {
    ...module.exports,
    workspace,
    window: windowObj,
    commands,
    instances,
    panels,
    warnings,
    infos,
    errors,
    contexts,
    requests,
    openedDocs,
    shownDocs,
    revealedRanges,
    externalLinks,
    makeDoc,
    emit,
    activate: () => module.exports.activate({ subscriptions: [] }),
    setEvaluateResponder: (fn) => { evaluateResponder = fn; },
    setRenderResponder: (fn) => { renderResponder = fn; },
    setEvaluateDocumentSupported: (value) => { evaluateDocumentSupported = value; },
    setRenderDocumentSupported: (value) => { renderDocumentSupported = value; },
  };
}

const flush = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

test('openPreviewToSide renders via notist/evaluateDocument + @notist/html-wasm, maps assets & components, and refreshes on .not edits', async () => {
  const h = createPreviewHarness({ hasManifest: true });
  const mdDoc = h.makeDoc('/project/a/notes/doc.nmd', 'notist-markdown', '# Hello\n\nBody\n');
  const notDoc = h.makeDoc('/project/a/lib/ui.not', 'notist', 'fn card() -> Block;\n');
  h.workspace.textDocuments = [mdDoc, notDoc];
  h.window.activeTextEditor = { document: mdDoc, viewColumn: 1 };

  await h.activate();
  assert.equal(h.contexts.get('notist.hasProject'), true);

  await h.commands['notist.openPreviewToSide']();
  assert.equal(h.panels.length, 1);
  const panel = h.panels[0];
  assert.match(panel.webview.html, /Content-Security-Policy/);
  assert.match(panel.webview.html, /wasm-unsafe-eval/);

  await panel.webview._receive({ type: 'ready' });
  await flush();

  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].method, 'notist/evaluateDocument');
  assert.equal(h.requests[0].params.uri, mdDoc.uri.toString());
  assert.equal(h.requests[0].params.text, undefined);
  assert.equal(h.requests[0].params.render, undefined);
  assert.ok(panel.panelOptions.portMapping?.length === 1);
  assert.match(panel.webview.html, /connect-src/);

  const renderMsg = panel.posted.find((m) => m.type === 'render');
  assert.ok(renderMsg);
  assert.equal(renderMsg.error, null);
  assert.equal(renderMsg.title, 'Hello');
  assert.equal(panel.title, 'Preview Hello');
  assert.deepEqual(JSON.parse(JSON.stringify(renderMsg.headings)), [
    { level: 1, id: 'hello', text: 'Hello', line: 0 },
  ]);

  // Verify real `@notist/html-wasm` preview HTML output (sectionize, sourceMap, wikilink, local image, custom component)
  assert.match(renderMsg.html, /<section id="hello"[^>]*data-notist-line="0"/);
  assert.match(renderMsg.html, /<h1[^>]*data-notist-line="0"[^>]*data-notist-start="0"[^>]*>Hello<\/h1>/);
  assert.match(renderMsg.html, /<p[^>]*data-notist-line="2"[^>]*data-notist-start="9"[^>]*>/);
  assert.match(renderMsg.html, /href="\.\.\/guide\.md#intro" data-notist-href="\.\.\/guide\.md#intro" class="notist-link"/);
  assert.match(renderMsg.html, /data-notist-asset="notes\/pic\.png"/);
  assert.match(renderMsg.html, /<notist-lib-card notist-content="block" notist-title="Demo"><\/notist-lib-card>/);
  assert.match(renderMsg.components[0].entryUri, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/lib\/card\.js$/);

  // Switching active editor to a `.not` file keeps the preview pinned on `doc.nmd`,
  // and editing the `.not` file triggers a live re-evaluation + WASM render of `doc.nmd`!
  h.emit('activeEditor', { document: notDoc, viewColumn: 1 });
  h.emit('change', { document: notDoc });
  await flush(50);
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[1].method, 'notist/evaluateDocument');
  assert.equal(h.requests[1].params.uri, mdDoc.uri.toString());

  await h.deactivate();
  assert.equal(panel.disposed, true);
});

test('plain markdown files can be previewed directly with inline text payload via evaluateDocument', async () => {
  const h = createPreviewHarness();
  const plainMd = h.makeDoc('/project/a/guide.md', 'markdown', '# Guide\n\nDraft text');
  h.workspace.textDocuments = [plainMd];
  h.window.activeTextEditor = { document: plainMd, viewColumn: 1 };

  await h.activate();
  assert.equal(h.instances.length, 0);

  await h.commands['notist.openPreviewToSide']();
  const panel = h.panels[0];
  await panel.webview._receive({ type: 'ready' });
  await flush();

  assert.equal(h.instances.length, 1);
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].method, 'notist/evaluateDocument');
  assert.equal(h.requests[0].params.text, '# Guide\n\nDraft text');

  plainMd._text = '# Guide\n\nUpdated unsaved text';
  h.emit('change', { document: plainMd });
  await flush(50);
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[1].params.text, '# Guide\n\nUpdated unsaved text');

  await h.deactivate();
});

test('multi-member vrootPrefix and package mounts render accurately without double-prefixing', async () => {
  const h = createPreviewHarness({
    evaluateResponder: () => ({
      version: 1,
      irVersion: 1,
      ir: {
        kind: 'document',
        span: { start: 0, end: 20 },
        body: {
          kind: 'fragment',
          span: { start: 0, end: 20 },
          children: [
            {
              kind: 'paragraph',
              span: { start: 0, end: 10 },
              content: {
                kind: 'fragment',
                span: { start: 0, end: 10 },
                children: [
                  { kind: 'image', target: './diagram.png', alt: 'Diagram', span: { start: 0, end: 0 } },
                  {
                    kind: 'imagePath',
                    target: { root: 'package', package: 'git+https://x/p#p', rel: 'assets/logo.svg' },
                    alt: 'Logo',
                    span: { start: 0, end: 0 },
                  },
                ],
              },
            },
            { kind: 'math', expr: 'x^2 + y^2', span: { start: 11, end: 20 } },
          ],
        },
      },
      title: 'Book Chapter',
      manifest: {
        components: [],
        componentTags: {},
        packageAssets: ['_notist/pkgs/p-1234/assets/logo.svg'],
        verifiedPackageMounts: [
          {
            packageId: 'git+https://x/p#p',
            rel: 'assets/logo.svg',
            mountRel: '_notist/pkgs/p-1234/assets/logo.svg',
          },
        ],
        wikilinkHrefs: {},
        vrootPrefix: 'book',
        dependencies: {},
        layoutModuleKey: null,
        missingAssets: [],
      },
      error: null,
      missingImports: [],
      missingData: [],
    }),
  });

  const mdDoc = h.makeDoc('/project/a/book/notes/ch1.nmd', 'notist-markdown', '![Diagram](./diagram.png)\n$$x^2 + y^2$$');
  h.workspace.textDocuments = [mdDoc];
  h.window.activeTextEditor = { document: mdDoc, viewColumn: 1 };

  await h.activate();
  await h.commands['notist.openPreviewToSide']();
  const panel = h.panels[0];
  await panel.webview._receive({ type: 'ready' });
  await flush();

  const renderMsg = panel.posted.find((m) => m.type === 'render');
  assert.ok(renderMsg);
  // Single `book/` prefix (never `book/book/...`)
  assert.match(renderMsg.html, /data-notist-asset="book\/notes\/diagram\.png"/);
  assert.ok(!renderMsg.html.includes('book/book/'), renderMsg.html);
  assert.match(renderMsg.html, /\/_notist\/pkgs\/p-1234\/assets\/logo\.svg"/);
  assert.match(renderMsg.html, /class="notist-math" data-math-block="true"/);

  await h.deactivate();
});

test('bidirectional scroll sync, click-to-source, and link navigation work cleanly', async () => {
  const h = createPreviewHarness();
  const mdDoc = h.makeDoc('/project/a/notes/doc.nmd', 'notist-markdown', '# Hello\n\nBody line\n');
  const editor = {
    document: mdDoc,
    viewColumn: 1,
    revealRange: (range, type) => {
      h.revealedRanges.push({ uri: mdDoc.uri.fsPath, range, type });
    },
  };
  h.workspace.textDocuments = [mdDoc];
  h.window.activeTextEditor = editor;
  h.window.visibleTextEditors = [editor];

  await h.activate();
  await h.commands['notist.openPreviewToSide']();
  const panel = h.panels[0];
  await panel.webview._receive({ type: 'ready' });
  await flush();

  // Editor scroll -> Preview scrollToLine
  h.emit('visibleRanges', {
    textEditor: editor,
    visibleRanges: [{ start: { line: 2 }, end: { line: 10 } }],
  });
  const scrollMsg = panel.posted.find((m) => m.type === 'scrollToLine');
  assert.equal(scrollMsg?.type, 'scrollToLine');
  assert.equal(scrollMsg?.line, 2);

  // Preview scroll -> Editor revealRange
  await panel.webview._receive({ type: 'revealLine', line: 2 });
  assert.equal(h.revealedRanges.length, 1);
  assert.equal(h.revealedRanges[0].range.start.line, 2);

  // Click-to-source with UTF-16 offset -> showTextDocument with exact position
  await panel.webview._receive({ type: 'jumpToSource', line: 2, utf16Start: 9 });
  assert.equal(h.shownDocs.length, 1);
  assert.equal(h.shownDocs[0].opts.selection.start.line, 2);
  assert.equal(h.shownDocs[0].opts.selection.start.character, 0);

  // External and local link messages
  await panel.webview._receive({ type: 'openExternal', href: 'https://example.com' });
  assert.deepEqual(h.externalLinks, ['https://example.com']);
  await panel.webview._receive({ type: 'openLink', href: './other.md#sec' });
  assert.equal(h.openedDocs[0].uri.fsPath, '/project/a/notes/other.md');

  await h.deactivate();
});

test('falls back to legacy notist/renderDocument when server lacks evaluateDocument, and warns when neither exists', async () => {
  // Legacy server: only `renderDocument: true`
  const hLegacy = createPreviewHarness({
    evaluateDocumentSupported: false,
    renderDocumentSupported: true,
  });
  const legacyDoc = hLegacy.makeDoc('/project/a/doc.nmd', 'notist-markdown', '# Hello\n\nBody\n');
  hLegacy.workspace.textDocuments = [legacyDoc];
  hLegacy.window.activeTextEditor = { document: legacyDoc, viewColumn: 1 };

  await hLegacy.activate();
  await hLegacy.commands['notist.openPreviewToSide']();
  const legacyPanel = hLegacy.panels[0];
  await legacyPanel.webview._receive({ type: 'ready' });
  await flush();

  assert.equal(hLegacy.requests.length, 1);
  assert.equal(hLegacy.requests[0].method, 'notist/renderDocument');
  assert.equal(legacyPanel.posted.find((m) => m.type === 'render')?.title, 'Hello');
  await hLegacy.deactivate();

  // Server advertising neither capability
  const hNone = createPreviewHarness({
    evaluateDocumentSupported: false,
    renderDocumentSupported: false,
  });
  const mdDoc = hNone.makeDoc('/project/a/doc.nmd', 'notist-markdown', '# Hello');
  hNone.workspace.textDocuments = [mdDoc];
  hNone.window.activeTextEditor = { document: mdDoc, viewColumn: 1 };

  await hNone.activate();
  await hNone.commands['notist.openPreviewToSide']();
  const panel = hNone.panels[0];
  await panel.webview._receive({ type: 'ready' });
  await flush();

  const statusMsg = panel.posted.find((m) => m.type === 'status');
  assert.ok(statusMsg);
  assert.match(statusMsg.detail, /notist\/evaluateDocument/);
  assert.equal(hNone.requests.length, 0);
  await hNone.deactivate();

  // Untrusted workspace
  const hUntrusted = createPreviewHarness();
  hUntrusted.workspace.isTrusted = false;
  const untrustedDoc = hUntrusted.makeDoc('/project/a/doc.nmd', 'notist-markdown', '# Hi');
  hUntrusted.window.activeTextEditor = { document: untrustedDoc, viewColumn: 1 };
  await hUntrusted.activate();
  await hUntrusted.commands['notist.openPreviewToSide']();
  assert.equal(hUntrusted.panels.length, 0);
  assert.equal(hUntrusted.instances.length, 0);
  assert.equal(hUntrusted.warnings.length, 1);
  await hUntrusted.deactivate();
});

test('local preview proxy serves /_notist/pkgs/* via notist/readPackageAsset and workspace assets safely with evaluateDocument + WASM', async () => {
  const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'notist-preview-proxy-'));
  try {
    await fsPromises.mkdir(path.join(tmpDir, 'assets'), { recursive: true });
    await fsPromises.writeFile(path.join(tmpDir, 'assets', 'local.svg'), '<svg/>', 'utf8');

    const jsSource = 'export default class DemoCard extends HTMLElement {}';
    const wasmBytes = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const assets = new Map([
      ['_notist/pkgs/demo-1234/entry.js', { mimeType: 'text/javascript; charset=utf-8', bytes: Buffer.from(jsSource, 'utf8') }],
      ['_notist/pkgs/demo-1234/engine.wasm', { mimeType: 'application/wasm', bytes: wasmBytes }],
      ['_notist/pkgs/demo-1234/logo.png', { mimeType: 'image/png', bytes: pngBytes }],
    ]);

    const h = createPreviewHarness({
      folders: [tmpDir],
      evaluateResponder: () => ({
        version: 1,
        irVersion: 1,
        ir: {
          kind: 'document',
          span: { start: 0, end: 11 },
          body: {
            kind: 'paragraph',
            span: { start: 0, end: 11 },
            content: {
              kind: 'imagePath',
              target: { root: 'package', package: 'git+https://x/demo#demo', rel: 'logo.png' },
              alt: 'Pkg Logo',
              span: { start: 0, end: 11 },
            },
          },
        },
        title: 'Pkg Demo',
        manifest: {
          components: [
            {
              tag: 'notist-demo-card',
              modulePath: 'demo/lib.not',
              name: 'card',
              entryPath: '_notist/pkgs/demo-1234/entry.js',
              scriptCandidates: ['_notist/pkgs/demo-1234/entry.js'],
            },
          ],
          componentTags: { 'demo/lib.not::card': 'notist-demo-card' },
          packageAssets: [...assets.keys()],
          verifiedPackageMounts: [
            {
              packageId: 'git+https://x/demo#demo',
              rel: 'logo.png',
              mountRel: '_notist/pkgs/demo-1234/logo.png',
            },
          ],
          wikilinkHrefs: {},
          vrootPrefix: null,
          dependencies: {},
          layoutModuleKey: null,
          missingAssets: [],
        },
        error: null,
        missingImports: [],
        missingData: [],
      }),
      packageAssetResponder: (params) => {
        const item = assets.get(params.assetPath);
        if (!item) throw new Error(`unauthorized asset ${params.assetPath}`);
        return {
          assetPath: params.assetPath,
          mimeType: item.mimeType,
          encoding: 'base64',
          content: item.bytes.toString('base64'),
        };
      },
    });

    const mdDoc = h.makeDoc(path.join(tmpDir, 'doc.nmd'), 'notist-markdown', '# Pkg Demo\n');
    h.workspace.textDocuments = [mdDoc];
    h.window.activeTextEditor = { document: mdDoc, viewColumn: 1 };

    await h.activate();
    await h.commands['notist.openPreviewToSide']();
    const panel = h.panels[0];
    await panel.webview._receive({ type: 'ready' });
    await flush();

    assert.equal(h.requests.find((r) => r.method === 'notist/evaluateDocument')?.method, 'notist/evaluateDocument');
    const renderMsg = panel.posted.find((m) => m.type === 'render');
    assert.ok(renderMsg);
    const entryUri = renderMsg.components[0].entryUri;
    const baseUrl = entryUri.replace(/\/_notist\/pkgs\/demo-1234\/entry\.js$/, '');
    assert.match(renderMsg.html, new RegExp(`${baseUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/_notist/pkgs/demo-1234/logo\\.png`));

    // 1. JS/ESM package asset via notist/readPackageAsset
    const jsRes = await fetch(`${baseUrl}/_notist/pkgs/demo-1234/entry.js`);
    assert.equal(jsRes.status, 200);
    assert.equal(jsRes.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal(jsRes.headers.get('access-control-allow-origin'), '*');
    assert.equal(await jsRes.text(), jsSource);

    // 2. WASM package asset via notist/readPackageAsset
    const wasmRes = await fetch(`${baseUrl}/_notist/pkgs/demo-1234/engine.wasm`);
    assert.equal(wasmRes.status, 200);
    assert.equal(wasmRes.headers.get('content-type'), 'application/wasm');
    assert.deepEqual(Buffer.from(await wasmRes.arrayBuffer()), wasmBytes);

    // 3. Image package asset via notist/readPackageAsset
    const pngRes = await fetch(`${baseUrl}/_notist/pkgs/demo-1234/logo.png`);
    assert.equal(pngRes.status, 200);
    assert.equal(pngRes.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await pngRes.arrayBuffer()), pngBytes);

    // Verify LSP received document URI + normalized assetPath
    const pkgReq = h.requests.find((r) => r.method === 'notist/readPackageAsset');
    assert.equal(pkgReq.params.uri, mdDoc.uri.toString());
    assert.equal(pkgReq.params.assetPath, '_notist/pkgs/demo-1234/entry.js');

    // 4. Unauthorized package asset returns 404
    const unauthRes = await fetch(`${baseUrl}/_notist/pkgs/demo-1234/secret.txt`);
    assert.equal(unauthRes.status, 404);

    // 5. Workspace local asset is served with correct MIME type
    const svgRes = await fetch(`${baseUrl}/assets/local.svg`);
    assert.equal(svgRes.status, 200);
    assert.equal(svgRes.headers.get('content-type'), 'image/svg+xml');
    assert.equal(await svgRes.text(), '<svg/>');

    // 6. Wrong session token is rejected with 403
    const origin = new URL(baseUrl).origin;
    const badTokenRes = await fetch(`${origin}/wrong-token/assets/local.svg`);
    assert.equal(badTokenRes.status, 403);

    // 7. Path traversal is rejected
    const traversalRes = await fetch(`${baseUrl}/..%2f..%2fetc%2fpasswd`);
    assert.equal(traversalRes.status, 400);

    await h.deactivate();
  } finally {
    await fsPromises.rm(tmpDir, { recursive: true, force: true });
  }
});
