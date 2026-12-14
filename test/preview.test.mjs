import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/extension.ts', import.meta.url))],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  external: ['vscode', 'vscode-languageclient/node'],
});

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

  let renderDocumentSupported = options.renderDocumentSupported ?? true;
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
  }));

  const uri = (file) => ({
    scheme: 'file',
    fsPath: file,
    toString: () => pathToFileURL(file).href,
  });

  const folders = ['/project/a'].map((file, index) => ({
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
              renderDocument: renderDocumentSupported,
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
      if (method === 'notist/renderDocument') {
        return renderResponder(params);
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
    setRenderResponder: (fn) => { renderResponder = fn; },
    setRenderDocumentSupported: (value) => { renderDocumentSupported = value; },
  };
}

const flush = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

test('openPreviewToSide renders via notist/renderDocument, maps assets & components, and refreshes on .not edits', async () => {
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
  assert.equal(h.requests[0].method, 'notist/renderDocument');
  assert.equal(h.requests[0].params.sourceMap, true);
  assert.equal(h.requests[0].params.text, undefined);
  assert.equal(h.requests[0].params.render.assetBaseUrl, 'https://webview.local/project/a');

  const renderMsg = panel.posted.find((m) => m.type === 'render');
  assert.ok(renderMsg);
  assert.equal(renderMsg.title, 'Hello');
  assert.equal(panel.title, 'Preview Hello');
  assert.equal(renderMsg.components[0].entryUri, 'https://webview.local/project/a/lib/card.js');

  // Switching active editor to a `.not` file keeps the preview pinned on `doc.nmd`,
  // and editing the `.not` file triggers a live re-render of `doc.nmd`!
  h.emit('activeEditor', { document: notDoc, viewColumn: 1 });
  h.emit('change', { document: notDoc });
  await flush(40);
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[1].params.uri, mdDoc.uri.toString());

  await h.deactivate();
  assert.equal(panel.disposed, true);
});

test('plain markdown files can be previewed directly with inline text payload', async () => {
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
  assert.equal(h.requests[0].params.text, '# Guide\n\nDraft text');

  plainMd._text = '# Guide\n\nUpdated unsaved text';
  h.emit('change', { document: plainMd });
  await flush(40);
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[1].params.text, '# Guide\n\nUpdated unsaved text');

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

test('preview warns when CLI lacks renderDocument capability or workspace is untrusted', async () => {
  const h = createPreviewHarness({ renderDocumentSupported: false });
  const mdDoc = h.makeDoc('/project/a/doc.nmd', 'notist-markdown', '# Hello');
  h.workspace.textDocuments = [mdDoc];
  h.window.activeTextEditor = { document: mdDoc, viewColumn: 1 };

  await h.activate();
  await h.commands['notist.openPreviewToSide']();
  const panel = h.panels[0];
  await panel.webview._receive({ type: 'ready' });
  await flush();

  const statusMsg = panel.posted.find((m) => m.type === 'status');
  assert.ok(statusMsg);
  assert.match(statusMsg.detail, /notist\/renderDocument/);
  assert.equal(h.requests.length, 0);
  await h.deactivate();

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
