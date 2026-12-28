import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import * as http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/extension.ts', import.meta.url))],
  bundle: true, platform: 'node', format: 'cjs', write: false,
  external: ['vscode', 'vscode-languageclient/node'],
  logOverride: { 'empty-import-meta': 'silent' },
});

function harness() {
  const handlers = {};
  const instances = [];
  const watchers = [];
  const errors = [];
  const providers = new Map();
  const virtualDocs = new Map();
  const virtualChangeEvents = [];
  const settings = { path: 'notist', args: ['lsp'] };
  let fail = false;
  const uri = file => ({ scheme: 'file', fsPath: file, toString: () => pathToFileURL(file).href });
  const parseUri = raw => {
    const scheme = raw.split(':', 1)[0];
    return { scheme, fsPath: raw, toString: () => raw };
  };
  const folders = ['/project/a', '/project/b'].map(file => ({ uri: uri(file), name: path.basename(file), index: 0 }));
  const document = (file, languageId = 'notist') => ({ uri: uri(file), languageId });
  const disposable = () => ({ dispose() {} });
  const event = name => callback => { handlers[name] = callback; return disposable(); };
  class EventEmitter {
    constructor() { this.listeners = []; }
    get event() { return cb => { this.listeners.push(cb); return disposable(); }; }
    fire(value) { virtualChangeEvents.push(value); for (const cb of this.listeners) cb(value); }
    dispose() { this.listeners = []; }
  }
  const workspace = {
    isTrusted: true,
    textDocuments: [],
    getWorkspaceFolder: value => folders.find(folder => value.fsPath.startsWith(`${folder.uri.fsPath}/`)),
    getConfiguration: () => ({ get: key => key === 'server.path' ? settings.path : settings.args }),
    createFileSystemWatcher: pattern => {
      const watcher = { pattern, disposed: false, dispose() { this.disposed = true; } };
      watchers.push(watcher);
      return watcher;
    },
    registerTextDocumentContentProvider: (scheme, provider) => {
      providers.set(scheme, provider);
      return disposable();
    },
    onDidOpenTextDocument: event('open'),
    onDidGrantWorkspaceTrust: event('trust'),
    onDidChangeWorkspaceFolders: event('folders'),
    onDidChangeConfiguration: event('configuration'),
  };
  class LanguageClient {
    constructor(id, name, server, options) {
      Object.assign(this, { id, name, server, options, disposed: false, started: false });
      this.initializeResult = {
        capabilities: {
          experimental: {
            notist: {
              protocolVersion: 1,
              evaluateDocument: true,
              readPackageAsset: true,
              readVirtualDocument: true,
            },
          },
        },
      };
      instances.push(this);
    }
    async start() { if (fail) throw new Error('ENOENT'); this.started = true; }
    async dispose() { this.disposed = true; }
    async sendRequest(method, params) {
      if (method === 'notist/readVirtualDocument') {
        const entry = virtualDocs.get(`${this.server.options.cwd}|${params.uri}`) ?? virtualDocs.get(params.uri);
        if (!entry) throw new Error(`unknown virtual document ${params.uri}`);
        return { uri: params.uri, text: entry, readOnly: true };
      }
      return null;
    }
  }
  const vscode = {
    workspace,
    EventEmitter,
    Uri: { file: uri, parse: parseUri },
    RelativePattern: class { constructor(base, pattern) { Object.assign(this, { base, pattern }); } },
    window: {
      activeTextEditor: undefined,
      createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
      showErrorMessage: async message => { errors.push(message); },
    },
    commands: {
      registerCommand: (name, callback) => {
        handlers[name] = callback;
        if (name === 'notist.restartLanguageServer') handlers.restart = callback;
        return disposable();
      },
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(bundle.outputFiles[0].text, {
    module, exports: module.exports,
    __dirname: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../vendor/notist-html-wasm'),
    Buffer, URL, TextEncoder, TextDecoder, WebAssembly, Uint8Array, setTimeout, clearTimeout,
    require: name =>
      name === 'vscode' ? vscode
      : name === 'vscode-languageclient/node' ? { LanguageClient }
      : name === 'node:path' ? path
      : name === 'node:crypto' ? crypto
      : name === 'node:http' ? http
      : name === 'node:fs/promises' ? fsPromises
      : null,
  });
  return {
    ...module.exports, workspace, window: vscode.window, instances, watchers, errors, handlers, settings, document,
    providers, virtualDocs, virtualChangeEvents, parseUri,
    activate: () => module.exports.activate({ subscriptions: [] }),
    fail: value => { fail = value; },
  };
}

test('one client per workspace folder with correct command, cwd and selectors', async () => {
  const h = harness();
  h.settings.path = '/tools/notist';
  h.settings.args = ['lsp', '--config', '/config/Notist.toml'];
  h.workspace.textDocuments = [h.document('/project/a/a.not'), h.document('/project/a/b.nmd', 'notist-markdown'), h.document('/project/b/a.not')];
  await h.activate();
  assert.equal(h.instances.length, 2);
  const client = h.instances[0];
  assert.equal(client.server.command, '/tools/notist');
  assert.equal(client.server.args[1], '--config');
  assert.equal(client.server.options.cwd, '/project/a');
  assert.equal(client.options.documentSelector[0].pattern, '/project/a/**/*');
  assert.equal(client.options.documentSelector[1].language, 'notist-markdown');
  await h.deactivate();
  assert.ok(h.instances.every(client => client.disposed));
  assert.ok(h.watchers.every(watcher => watcher.disposed));
});

test('untrusted workspaces do not execute the CLI; granting trust starts it', async () => {
  const h = harness();
  h.workspace.isTrusted = false;
  h.workspace.textDocuments = [h.document('/project/a/a.nmd', 'notist-markdown')];
  await h.activate();
  assert.equal(h.instances.length, 0);
  h.workspace.isTrusted = true;
  h.handlers.trust();
  await h.handlers.restart();
  assert.ok(h.instances.length > 0);
  assert.ok(h.instances.every(client => client.started));
  await h.deactivate();
});

test('Notist Markdown is registered without taking over ordinary Markdown files', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(!manifest.activationEvents?.includes('onLanguage:markdown'));
  for (const language of ['notist', 'notist-markdown']) {
    assert.ok(manifest.activationEvents.includes(`onLanguage:${language}`));
  }
  assert.ok(manifest.activationEvents.includes('onCommand:notist.restartLanguageServer'));
  assert.deepEqual(manifest.contributes.languages.find(language => language.id === 'notist-markdown').extensions, ['.nmd', '.notmd']);
  assert.ok(manifest.contributes.languages.every(language => language.id !== 'markdown'));
  assert.ok(manifest.contributes.grammars.every(grammar => grammar.language !== 'markdown'));
});

test('Notist Markdown-only workspaces start the server and synchronize documents and disk changes', async () => {
  const h = harness();
  h.workspace.textDocuments = [h.document('/project/a/a.nmd', 'notist-markdown'), h.document('/project/a/b.notmd', 'notist-markdown')];
  await h.activate();
  assert.equal(h.instances.length, 1);
  assert.ok(h.instances[0].started);
  const selector = h.instances[0].options.documentSelector.find(selector => selector.language === 'notist-markdown');
  assert.equal(selector.scheme, 'file');
  assert.equal(selector.pattern, '/project/a/**/*');
  assert.equal(h.watchers[0].pattern.pattern, '**/*.{not,nmd,notmd,md,markdown}');
  assert.ok(h.watchers.every(watcher => h.instances[0].options.synchronize.fileEvents.includes(watcher)));
  assert.ok(h.instances[0].options.documentSelector.every(selector => selector.language !== 'markdown'));
  await h.deactivate();
});

test('switching standalone Markdown to Notist Markdown starts a server in its directory', async () => {
  const h = harness();
  await h.activate();
  h.workspace.textDocuments = [h.document('/loose/a.md', 'markdown')];
  await h.handlers.restart();
  assert.equal(h.instances.length, 0);
  const document = h.document('/loose/a.md', 'notist-markdown');
  h.workspace.textDocuments.push(document);
  h.handlers.open(document);
  // Deactivation waits for the queued open event without recreating clients.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.instances.length, 1);
  assert.equal(h.instances[0].server.options.cwd, '/loose');
  assert.equal(h.instances[0].options.documentSelector.find(selector => selector.language === 'notist-markdown').pattern, '/loose/*');
  await h.deactivate();
});

test('switching back to Markdown clears Notist diagnostics and filters late snapshots', async () => {
  const h = harness();
  const note = h.document('/project/a/guide.md', 'notist-markdown');
  h.workspace.textDocuments = [note];
  await h.activate();
  const client = h.instances[0];
  const diagnostics = [{ source: 'notc:type', message: 'unknown name' }];
  let current;
  const publish = uri => client.options.middleware.handleDiagnostics(uri, diagnostics, (_, batch) => {
    current = batch;
  });
  client.diagnostics = { delete: uri => { if (uri.toString() === note.uri.toString()) current = []; } };
  publish(note.uri);
  assert.equal(current, diagnostics);
  const markdown = h.document(note.uri.fsPath, 'markdown');
  h.workspace.textDocuments = [markdown];
  h.handlers.open(markdown);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(current.length, 0);
  publish(h.document('/project/a/lib.not').uri);
  assert.equal(current, diagnostics);
  publish(note.uri);
  assert.equal(current.length, 0);
  h.workspace.textDocuments = [note];
  publish(note.uri);
  assert.equal(current, diagnostics);
  await h.deactivate();
});

test('deactivation prevents queued events from starting a process', async () => {
  const h = harness();
  await h.activate();
  h.handlers.open(h.document('/project/a/a.not'));
  await h.deactivate();
  assert.equal(h.instances.length, 0);
});

test('standalone files use their parent directory and other languages are ignored', async () => {
  const h = harness();
  h.workspace.textDocuments = [h.document('/loose/a.not'), h.document('/loose/b.nmd', 'notist-markdown'), h.document('/loose/a.ts', 'typescript')];
  await h.activate();
  assert.equal(h.instances.length, 1);
  assert.equal(h.instances[0].server.options.cwd, '/loose');
  assert.equal(h.instances[0].options.documentSelector[0].pattern, '/loose/*');
  await h.deactivate();
});

test('restart disposes clients and watchers before recreating them', async () => {
  const h = harness();
  h.workspace.textDocuments = [h.document('/project/a/a.not')];
  await h.activate();
  h.settings.path = '/new/notist';
  await h.handlers.restart();
  assert.equal(h.instances.length, 2);
  assert.ok(h.instances[0].disposed);
  assert.ok(h.watchers.slice(0, 2).every(watcher => watcher.disposed));
  assert.equal(h.instances[1].server.command, '/new/notist');
  await h.deactivate();
});

test('failed startup is reported, cleaned up and can be retried', async () => {
  const h = harness();
  h.fail(true);
  h.workspace.textDocuments = [h.document('/project/a/a.not')];
  await h.activate();
  assert.equal(h.errors.length, 1);
  assert.ok(h.instances[0].disposed);
  assert.ok(h.watchers.every(watcher => watcher.disposed));
  h.fail(false);
  await h.handlers.restart();
  assert.ok(h.instances[1].started);
  await h.deactivate();
});

test('registers read-only TextDocumentContentProvider for notist-builtin and notist-git schemes', async () => {
  const h = harness();
  const docA = h.document('/project/a/a.not');
  const docB = h.document('/project/b/b.not');
  h.workspace.textDocuments = [docA, docB];
  h.window.activeTextEditor = { document: docA };
  h.virtualDocs.set('notist-builtin:///notist/ssg.not', 'struct Page { title: String = "", description: String = "" }\n');
  h.virtualDocs.set('notist-builtin:///notist/exp/agents.not', 'struct Human;\nstruct Readonly;\nstruct Note(String);\n');
  h.virtualDocs.set('/project/b|notist-git:///theme-kit-1234/abcdef123456/lib.not', 'fn hero() -> Block;\n');

  await h.activate();
  assert.ok(h.providers.has('notist-builtin'));
  assert.ok(h.providers.has('notist-git'));

  const builtinProvider = h.providers.get('notist-builtin');
  const ssgText = await builtinProvider.provideTextDocumentContent(h.parseUri('notist-builtin:///notist/ssg.not'));
  assert.match(ssgText, /struct Page/);

  const agentsText = await builtinProvider.provideTextDocumentContent(h.parseUri('notist-builtin:///notist/exp/agents.not'));
  assert.match(agentsText, /struct Human;/);

  // Git package registered only on workspace folder B falls back across running clients.
  const gitProvider = h.providers.get('notist-git');
  const gitText = await gitProvider.provideTextDocumentContent(h.parseUri('notist-git:///theme-kit-1234/abcdef123456/lib.not'));
  assert.equal(gitText, 'fn hero() -> Block;\n');

  // Opening a virtual document never spawns an extra LSP client.
  const before = h.instances.length;
  h.handlers.open({ uri: h.parseUri('notist-builtin:///notist/ssg.not'), languageId: 'notist' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.instances.length, before);

  // Restart fires refresh notifications for previously opened virtual documents.
  await h.handlers.restart();
  assert.ok(h.virtualChangeEvents.some(u => u.toString() === 'notist-builtin:///notist/ssg.not'));

  await h.deactivate();
});
