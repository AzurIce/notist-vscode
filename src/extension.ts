import * as path from 'node:path';
import * as vscode from 'vscode';
import { LanguageClient, type LanguageClientOptions, type ServerOptions } from 'vscode-languageclient/node';
import {
  isPreviewableDocument,
  NotistPreviewManager,
  type PreviewClientHandle,
} from './preview';
import {
  NOTIST_VIRTUAL_SCHEMES,
  NotistVirtualDocumentProvider,
} from './virtual-documents';

const languages = new Set(['notist', 'notist-markdown']);

function isPlainMarkdown(document: vscode.TextDocument): boolean {
  return !languages.has(document.languageId) && isPreviewableDocument(document);
}

const clients = new Map<string, { client: LanguageClient; root: vscode.Uri; watchers: vscode.FileSystemWatcher[] }>();
let pending = Promise.resolve();
let disposed = false;
let output: vscode.OutputChannel;
let previewManager: NotistPreviewManager | undefined;
let virtualDocumentProvider: NotistVirtualDocumentProvider | undefined;

function enqueue(task: () => Promise<void>): Promise<void> {
  pending = pending.then(task).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    output.appendLine(message);
    void vscode.window.showErrorMessage(`Notist: ${message}. Check notist.server.path and the Notist output channel.`);
  });
  return pending;
}

async function updateHasProjectContext(): Promise<void> {
  if (typeof vscode.commands.executeCommand !== 'function') return;
  let hasProject = clients.size > 0;
  if (!hasProject && typeof vscode.workspace.findFiles === 'function') {
    try {
      const manifests = await vscode.workspace.findFiles('**/Notist.toml', '**/node_modules/**', 1);
      hasProject = manifests.length > 0;
    } catch {
      hasProject = false;
    }
  }
  try {
    await vscode.commands.executeCommand('setContext', 'notist.hasProject', hasProject);
  } catch {
    // Ignore when running under minimal unit test harnesses.
  }
}

async function ensureClient(
  document: vscode.TextDocument,
  allowMarkdown = false,
): Promise<PreviewClientHandle | undefined> {
  if (disposed || !vscode.workspace.isTrusted || document.uri.scheme !== 'file') {
    return undefined;
  }
  const eligible = languages.has(document.languageId) || (allowMarkdown && isPreviewableDocument(document));
  if (!eligible) {
    return undefined;
  }

  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  const root = folder?.uri ?? vscode.Uri.file(path.dirname(document.uri.fsPath));
  const key = root.toString();
  const existing = clients.get(key);
  if (existing) {
    return { client: existing.client, root: existing.root };
  }

  const config = vscode.workspace.getConfiguration('notist', root);
  const command = config.get<string>('server.path', 'notist');
  const args = config.get<string[]>('server.args', ['lsp']);
  const server: ServerOptions = { command, args, options: { cwd: root.fsPath } };
  const watchers = [
    vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, '**/*.{not,nmd,notmd,md,markdown}')),
    vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, '**/Notist.{toml,lock}')),
  ];
  const options: LanguageClientOptions = {
    documentSelector: [...languages].map(language => ({
      language,
      scheme: 'file',
      // LanguageClient uses protocol selectors, whose patterns are glob strings.
      pattern: `${root.fsPath.replace(/\\/g, '/').replace(/[?*\[\]{}]/g, '[$&]').replace(/\/$/, '')}/${folder ? '**/*' : '*'}`,
    })),
    workspaceFolder: folder,
    outputChannel: output,
    synchronize: { fileEvents: watchers },
    middleware: {
      handleDiagnostics(uri, diagnostics, next) {
        // The project server can send a new snapshot after didClose when
        // an editor switches back to Markdown. Respect the current mode.
        const key = uri.toString();
        const open = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === key);
        next(uri, open && isPlainMarkdown(open) ? [] : diagnostics);
      },
    },
  };
  const client = new LanguageClient('notist', `Notist (${path.basename(root.fsPath)})`, server, options);
  clients.set(key, { client, root, watchers });
  try {
    output.appendLine(`Starting ${command} ${JSON.stringify(args)} in ${root.fsPath}`);
    await client.start();
    output.appendLine(`Language server ready for ${root.fsPath}`);
    void updateHasProjectContext();
    return { client, root };
  } catch (error) {
    clients.delete(key);
    watchers.forEach(watcher => watcher.dispose());
    await client.dispose();
    throw error;
  }
}

async function start(document: vscode.TextDocument): Promise<void> {
  if (isPlainMarkdown(document)) {
    for (const { client } of clients.values()) client.diagnostics?.delete(document.uri);
    return;
  }
  await ensureClient(document, false);
}

async function resolvePreviewClient(document: vscode.TextDocument): Promise<PreviewClientHandle | undefined> {
  await pending;
  let handle: PreviewClientHandle | undefined;
  let caught: unknown;
  await enqueue(async () => {
    try {
      handle = await ensureClient(document, true);
    } catch (error) {
      caught = error;
    }
  });
  if (caught !== undefined) {
    throw caught;
  }
  return handle;
}

async function stop(): Promise<void> {
  const running = [...clients.values()];
  clients.clear();
  await Promise.all(running.map(async ({ client, watchers }) => {
    watchers.forEach(watcher => watcher.dispose());
    await client.dispose();
  }));
}

async function startOpenDocuments(): Promise<void> {
  for (const document of vscode.workspace.textDocuments) {
    // One missing executable must not prevent other workspace folders from starting.
    try {
      await start(document);
    } catch (error) {
      output.appendLine(String(error));
      void vscode.window.showErrorMessage('Notist: Could not start the language server. Check notist.server.path and the Notist output channel.');
    }
  }
}

async function resolveVirtualDocumentClients(): Promise<LanguageClient[]> {
  await pending;
  const ordered: LanguageClient[] = [];
  const seen = new Set<LanguageClient>();
  const activeDoc = vscode.window.activeTextEditor?.document;
  if (activeDoc && activeDoc.uri.scheme === 'file') {
    const folder = vscode.workspace.getWorkspaceFolder(activeDoc.uri);
    const root = folder?.uri ?? vscode.Uri.file(path.dirname(activeDoc.uri.fsPath));
    const preferred = clients.get(root.toString());
    if (preferred) {
      ordered.push(preferred.client);
      seen.add(preferred.client);
    }
  }
  for (const entry of clients.values()) {
    if (!seen.has(entry.client)) {
      ordered.push(entry.client);
      seen.add(entry.client);
    }
  }
  return ordered;
}

export function activate(context: vscode.ExtensionContext): Promise<void> {
  disposed = false;
  output = vscode.window.createOutputChannel('Notist');
  previewManager = new NotistPreviewManager(resolvePreviewClient, output);
  virtualDocumentProvider = new NotistVirtualDocumentProvider(resolveVirtualDocumentClients, output);
  const virtualRegistrations: vscode.Disposable[] = [];
  if (typeof vscode.workspace.registerTextDocumentContentProvider === 'function') {
    for (const scheme of NOTIST_VIRTUAL_SCHEMES) {
      virtualRegistrations.push(
        vscode.workspace.registerTextDocumentContentProvider(scheme, virtualDocumentProvider),
      );
    }
  }
  context.subscriptions.push(
    output,
    previewManager,
    virtualDocumentProvider,
    ...virtualRegistrations,
    vscode.workspace.onDidOpenTextDocument(document => { void enqueue(() => start(document)); }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => { void enqueue(startOpenDocuments); }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      void enqueue(restart);
      void updateHasProjectContext();
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('notist.server')) void enqueue(restart);
    }),
    vscode.commands.registerCommand('notist.restartLanguageServer', () => enqueue(restart)),
    vscode.commands.registerCommand('notist.openPreview', (uri?: vscode.Uri) => openPreviewCommand(uri, vscode.ViewColumn?.Active ?? 1)),
    vscode.commands.registerCommand('notist.openPreviewToSide', (uri?: vscode.Uri) => openPreviewCommand(uri, vscode.ViewColumn?.Beside ?? -2)),
  );
  void updateHasProjectContext();
  return enqueue(startOpenDocuments);
}

async function openPreviewCommand(uri: vscode.Uri | undefined, viewColumn: vscode.ViewColumn): Promise<void> {
  if (!previewManager) return;
  const doc = uri
    ? await vscode.workspace.openTextDocument(uri)
    : vscode.window.activeTextEditor?.document;
  await previewManager.openPreview(doc, viewColumn);
}

async function restart(): Promise<void> {
  await stop();
  await startOpenDocuments();
  previewManager?.refresh();
  virtualDocumentProvider?.refreshOpenDocuments();
}

export async function deactivate(): Promise<void> {
  disposed = true;
  previewManager?.dispose();
  previewManager = undefined;
  virtualDocumentProvider?.dispose();
  virtualDocumentProvider = undefined;
  await pending;
  await stop();
}
