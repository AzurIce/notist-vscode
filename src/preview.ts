import * as crypto from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { LanguageClient } from 'vscode-languageclient/node';
import { renderEvaluatedPreview } from './html-renderer';
import { buildPreviewHtml } from './preview-html';
import { isPackageAssetPath, PreviewAssetProxy } from './preview-proxy';
import {
  isSafeAssetBaseUrl,
  supportsEvaluateDocument,
  supportsRenderDocument,
  type EvaluateDocumentParams,
  type EvaluateDocumentResponse,
  type MathRenderMode,
  type RenderDocumentParams,
  type RenderDocumentResponse,
  type RenderedHeading,
  type RequiredComponent,
} from './protocol';

export interface PreviewClientHandle {
  client: LanguageClient;
  root: vscode.Uri;
}

export type ResolvePreviewClient = (
  document: vscode.TextDocument,
) => Promise<PreviewClientHandle | undefined>;

const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown', '.nmd', '.notmd']);
const DEPENDENCY_EXTENSIONS = new Set(['.not', '.toml', '.json', '.txt', '.csv']);

export function isPreviewableDocument(document: vscode.TextDocument): boolean {
  if (document.uri.scheme !== 'file') return false;
  if (document.languageId === 'notist-markdown') return true;
  const ext = path.extname(document.uri.fsPath).toLowerCase();
  return MARKDOWN_EXTENSIONS.has(ext);
}

export function isDependencyDocument(document: vscode.TextDocument): boolean {
  if (document.uri.scheme !== 'file') return false;
  if (document.languageId === 'notist') return true;
  const base = path.basename(document.uri.fsPath);
  if (base === 'Notist.toml') return true;
  const ext = path.extname(base).toLowerCase();
  return DEPENDENCY_EXTENSIONS.has(ext);
}

interface PreviewConfig {
  debounceMs: number;
  scrollPreviewWithEditor: boolean;
  scrollEditorWithPreview: boolean;
  clickToSource: boolean;
  mathMode: MathRenderMode;
}

function readPreviewConfig(scope?: vscode.Uri): PreviewConfig {
  const cfg = vscode.workspace.getConfiguration('notist', scope);
  const rawDebounce = cfg.get<number>('preview.debounceMs', 150);
  const debounceMs = Number.isFinite(rawDebounce) && rawDebounce >= 0 ? rawDebounce : 150;
  const mathMode = cfg.get<MathRenderMode>('preview.mathMode', 'raw') === 'html' ? 'html' : 'raw';
  return {
    debounceMs,
    scrollPreviewWithEditor: cfg.get<boolean>('preview.scrollPreviewWithEditor', true),
    scrollEditorWithPreview: cfg.get<boolean>('preview.scrollEditorWithPreview', true),
    clickToSource: cfg.get<boolean>('preview.clickToSource', true),
    mathMode,
  };
}

interface WebviewComponentPayload extends RequiredComponent {
  entryUri: string | null;
}

export class NotistPreviewManager implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private webviewReady = false;
  private targetUri: vscode.Uri | undefined;
  private targetRoot: vscode.Uri | undefined;
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private renderSeq = 0;
  private ignoreEditorScrollUntil = 0;
  private versionRetryCount = 0;
  private readonly assetProxy: PreviewAssetProxy;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly resolveClient: ResolvePreviewClient,
    private readonly output: vscode.OutputChannel,
  ) {
    this.assetProxy = new PreviewAssetProxy(output);
    const maybePush = (disposable: vscode.Disposable | undefined): void => {
      if (disposable) this.disposables.push(disposable);
    };
    maybePush(
      vscode.workspace.onDidChangeTextDocument?.((event) => {
        this.onDocumentChanged(event.document);
      }),
    );
    maybePush(
      vscode.workspace.onDidSaveTextDocument?.((document) => {
        this.onDocumentChanged(document);
      }),
    );
    maybePush(
      vscode.window.onDidChangeActiveTextEditor?.((editor) => {
        this.onActiveEditorChanged(editor);
      }),
    );
    maybePush(
      vscode.window.onDidChangeTextEditorVisibleRanges?.((event) => {
        this.onEditorVisibleRangesChanged(event);
      }),
    );
    maybePush(
      vscode.workspace.onDidChangeConfiguration?.((event) => {
        if (event.affectsConfiguration('notist.preview')) {
          this.postConfig();
          this.scheduleRender(0);
        }
      }),
    );
  }

  public isOpen(): boolean {
    return this.panel !== undefined;
  }

  public async openPreview(
    document: vscode.TextDocument | undefined,
    viewColumn: vscode.ViewColumn,
  ): Promise<void> {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage(
        'Notist: Preview requires a trusted workspace to run the Notist CLI.',
      );
      return;
    }

    const doc = document ?? vscode.window.activeTextEditor?.document;
    if (!doc) {
      void vscode.window.showInformationMessage('Notist: Open a Notist Markdown document to preview.');
      return;
    }

    if (!isPreviewableDocument(doc)) {
      if (this.panel && this.targetUri) {
        this.panel.reveal(viewColumn, true);
        this.scheduleRender(0);
        return;
      }
      void vscode.window.showInformationMessage(
        'Notist: Preview is available for Notist Markdown (.md, .markdown, .nmd, .notmd) documents.',
      );
      return;
    }

    const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
    const root = folder?.uri ?? vscode.Uri.file(path.dirname(doc.uri.fsPath));
    const rootChanged = this.targetRoot?.toString() !== root.toString();

    this.targetUri = doc.uri;
    this.targetRoot = root;
    this.versionRetryCount = 0;

    if (this.panel && rootChanged) {
      this.panel.dispose();
      this.panel = undefined;
    }

    const title = `Preview ${path.basename(doc.uri.fsPath)}`;
    if (!this.panel) {
      this.webviewReady = false;
      try {
        await this.assetProxy.ensureStarted();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.output.appendLine(`Notist preview: local asset proxy unavailable (${message}); falling back to webview URI.`);
      }
      const resourceRoots = this.collectResourceRoots(root);
      const portMapping =
        this.assetProxy.port > 0
          ? [{ webviewPort: this.assetProxy.port, extensionHostPort: this.assetProxy.port }]
          : undefined;
      const panel = vscode.window.createWebviewPanel(
        'notist.preview',
        title,
        { viewColumn, preserveFocus: viewColumn === vscode.ViewColumn.Beside },
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: resourceRoots,
          ...(portMapping ? { portMapping } : {}),
        },
      );
      this.panel = panel;
      panel.onDidDispose(() => {
        if (this.panel === panel) {
          this.panel = undefined;
          this.webviewReady = false;
          this.assetProxy.setContext(undefined);
          this.clearTimer();
        }
      });
      panel.webview.onDidReceiveMessage((message: unknown) => {
        void this.onWebviewMessage(message);
      });
      const nonce = crypto.randomBytes(16).toString('base64');
      panel.webview.html = buildPreviewHtml({
        cspSource: panel.webview.cspSource,
        nonce,
        title,
        assetOrigin: this.assetProxy.port > 0 ? this.assetProxy.origin : undefined,
      });
    } else {
      this.panel.title = title;
      this.panel.reveal(viewColumn, viewColumn === vscode.ViewColumn.Beside);
      this.scheduleRender(0);
    }
  }

  public refresh(): void {
    if (!this.panel || !this.targetUri) return;
    this.scheduleRender(0);
  }

  public dispose(): void {
    this.clearTimer();
    this.panel?.dispose();
    this.panel = undefined;
    this.assetProxy.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }

  private collectResourceRoots(root: vscode.Uri): vscode.Uri[] {
    const roots = new Map<string, vscode.Uri>();
    roots.set(root.toString(), root);
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      roots.set(folder.uri.toString(), folder.uri);
    }
    return [...roots.values()];
  }

  private clearTimer(): void {
    if (this.debounceTimer !== undefined) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
  }

  private scheduleRender(delayMs?: number): void {
    if (!this.panel || !this.targetUri) return;
    this.clearTimer();
    const wait = delayMs ?? readPreviewConfig(this.targetUri).debounceMs;
    if (wait <= 0) {
      void this.renderCurrent();
      return;
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      void this.renderCurrent();
    }, wait);
  }

  private onDocumentChanged(document: vscode.TextDocument): void {
    if (!this.panel || !this.targetUri) return;
    if (document.uri.toString() === this.targetUri.toString()) {
      this.versionRetryCount = 0;
      this.scheduleRender();
      return;
    }
    if (isDependencyDocument(document)) {
      this.scheduleRender();
    }
  }

  private onActiveEditorChanged(editor: vscode.TextEditor | undefined): void {
    if (!this.panel || !editor) return;
    const doc = editor.document;
    if (!isPreviewableDocument(doc)) {
      // Keep pinned on the current Markdown doc when jumping into `.not` helper modules.
      return;
    }
    if (this.targetUri?.toString() === doc.uri.toString()) {
      return;
    }
    const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
    const root = folder?.uri ?? vscode.Uri.file(path.dirname(doc.uri.fsPath));
    this.targetUri = doc.uri;
    this.targetRoot = root;
    this.versionRetryCount = 0;
    this.panel.title = `Preview ${path.basename(doc.uri.fsPath)}`;
    this.scheduleRender(0);
  }

  private onEditorVisibleRangesChanged(event: vscode.TextEditorVisibleRangesChangeEvent): void {
    if (!this.panel || !this.webviewReady || !this.targetUri) return;
    if (event.textEditor.document.uri.toString() !== this.targetUri.toString()) return;
    if (Date.now() < this.ignoreEditorScrollUntil) return;
    const cfg = readPreviewConfig(this.targetUri);
    if (!cfg.scrollPreviewWithEditor) return;
    const first = event.visibleRanges[0];
    if (!first) return;
    void this.panel.webview.postMessage({
      type: 'scrollToLine',
      line: first.start.line,
    });
  }

  private postConfig(): void {
    if (!this.panel || !this.webviewReady) return;
    const cfg = readPreviewConfig(this.targetUri);
    void this.panel.webview.postMessage({
      type: 'config',
      scrollEditorWithPreview: cfg.scrollEditorWithPreview,
      clickToSource: cfg.clickToSource,
    });
  }

  private async onWebviewMessage(raw: unknown): Promise<void> {
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as Record<string, unknown>;
    if (msg.type === 'ready') {
      this.webviewReady = true;
      this.postConfig();
      this.scheduleRender(0);
      return;
    }
    if (msg.type === 'revealLine' && typeof msg.line === 'number') {
      await this.revealEditorLine(msg.line);
      return;
    }
    if (msg.type === 'jumpToSource' && typeof msg.line === 'number') {
      const utf16Start = typeof msg.utf16Start === 'number' ? msg.utf16Start : undefined;
      await this.jumpToSource(msg.line, utf16Start);
      return;
    }
    if (msg.type === 'openExternal' && typeof msg.href === 'string') {
      await vscode.env.openExternal(vscode.Uri.parse(msg.href));
      return;
    }
    if (msg.type === 'openLink' && typeof msg.href === 'string') {
      await this.openLocalLink(msg.href);
    }
  }

  private async revealEditorLine(line: number): Promise<void> {
    if (!this.targetUri) return;
    const cfg = readPreviewConfig(this.targetUri);
    if (!cfg.scrollEditorWithPreview) return;
    const editor = vscode.window.visibleTextEditors.find(
      (ed) => ed.document.uri.toString() === this.targetUri?.toString(),
    );
    if (!editor) return;
    const clamped = Math.max(0, Math.min(line, Math.max(0, editor.document.lineCount - 1)));
    this.ignoreEditorScrollUntil = Date.now() + 260;
    editor.revealRange(
      new vscode.Range(clamped, 0, clamped, 0),
      vscode.TextEditorRevealType.AtTop,
    );
  }

  private async jumpToSource(line: number, utf16Start?: number): Promise<void> {
    if (!this.targetUri) return;
    const cfg = readPreviewConfig(this.targetUri);
    if (!cfg.clickToSource) return;

    const existing = vscode.window.visibleTextEditors.find(
      (ed) => ed.document.uri.toString() === this.targetUri?.toString(),
    );
    const document = existing?.document ?? (await vscode.workspace.openTextDocument(this.targetUri));
    const position =
      utf16Start !== undefined
        ? document.positionAt(Math.max(0, utf16Start))
        : new vscode.Position(
            Math.max(0, Math.min(line, Math.max(0, document.lineCount - 1))),
            0,
          );
    const editor = await vscode.window.showTextDocument(document, {
      viewColumn: existing?.viewColumn ?? vscode.ViewColumn.One,
      preserveFocus: false,
      selection: new vscode.Range(position, position),
    });
    this.ignoreEditorScrollUntil = Date.now() + 260;
    editor.revealRange(
      new vscode.Range(position, position),
      vscode.TextEditorRevealType.InCenterIfOutsideViewport,
    );
  }

  private async openLocalLink(href: string): Promise<void> {
    if (!this.targetUri) return;
    const [rawPath] = href.split('#');
    if (!rawPath) return;
    const baseDir = path.dirname(this.targetUri.fsPath);
    const resolved = rawPath.startsWith('/') && this.targetRoot
      ? path.resolve(this.targetRoot.fsPath, rawPath.slice(1))
      : path.resolve(baseDir, decodeURIComponent(rawPath));
    const targetUri = vscode.Uri.file(resolved);
    try {
      const doc = await vscode.workspace.openTextDocument(targetUri);
      await vscode.window.showTextDocument(doc, {
        viewColumn: vscode.ViewColumn.One,
        preserveFocus: false,
      });
    } catch (error) {
      this.output.appendLine(`Notist preview: failed to open link ${href}: ${String(error)}`);
    }
  }

  private async renderCurrent(): Promise<void> {
    const panel = this.panel;
    const targetUri = this.targetUri;
    if (!panel || !targetUri || !this.webviewReady) return;

    const seq = ++this.renderSeq;
    const document =
      vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === targetUri.toString()) ??
      (await vscode.workspace.openTextDocument(targetUri));

    let handle: PreviewClientHandle | undefined;
    try {
      handle = await this.resolveClient(document);
    } catch (error) {
      if (seq !== this.renderSeq || this.panel !== panel) return;
      const message = error instanceof Error ? error.message : String(error);
      void panel.webview.postMessage({
        type: 'status',
        kind: 'error',
        title: 'Notist language server failed to start',
        detail: message,
        clearContent: true,
        placeholder: 'Check notist.server.path and the Notist output channel.',
      });
      return;
    }

    if (seq !== this.renderSeq || this.panel !== panel) return;
    if (!handle) {
      void panel.webview.postMessage({
        type: 'status',
        kind: 'warning',
        title: 'Notist language server is not running',
        detail: 'Check workspace trust and notist.server.path.',
        clearContent: true,
        placeholder: 'Preview unavailable.',
      });
      return;
    }

    const { client, root } = handle;
    const useEvaluateDocument = supportsEvaluateDocument(client);
    const useLegacyRenderDocument = !useEvaluateDocument && supportsRenderDocument(client);
    if (!useEvaluateDocument && !useLegacyRenderDocument) {
      void panel.webview.postMessage({
        type: 'status',
        kind: 'warning',
        title: 'Notist CLI update required',
        detail:
          'The connected `notist lsp` server does not advertise `notist/evaluateDocument` or `notist/renderDocument`. Update the Notist CLI to enable live preview.',
        clearContent: true,
        placeholder: 'Preview requires a newer `notist` CLI.',
      });
      return;
    }

    const cfg = readPreviewConfig(targetUri);
    let assetBaseUrl: string | undefined;
    if (this.assetProxy.port > 0) {
      this.assetProxy.setContext({
        client,
        docUri: targetUri.toString(),
        rootFsPath: root.fsPath,
      });
      assetBaseUrl = this.assetProxy.baseUrl;
    } else {
      const candidate = panel.webview.asWebviewUri(root).toString();
      assetBaseUrl = isSafeAssetBaseUrl(candidate) ? candidate : undefined;
    }

    const inlineText = document.languageId === 'notist-markdown' ? undefined : document.getText();

    try {
      let version: number | null;
      let html: string | null;
      let title: string | null;
      let headings: RenderedHeading[] = [];
      let rawComponents: RequiredComponent[];
      let error: string | null;
      let missingImports: string[];
      let missingData: string[];
      let missingAssets: string[];

      if (useEvaluateDocument) {
        const evalParams: EvaluateDocumentParams = {
          uri: targetUri.toString(),
          ...(inlineText !== undefined ? { text: inlineText } : {}),
        };
        const response = await client.sendRequest<EvaluateDocumentResponse | null>(
          'notist/evaluateDocument',
          evalParams,
        );
        if (seq !== this.renderSeq || this.panel !== panel) return;
        if (!response) {
          void panel.webview.postMessage({
            type: 'status',
            kind: 'warning',
            title: 'No preview available',
            detail: 'This file is not a renderable Notist Markdown document.',
            clearContent: true,
            placeholder: 'No preview available.',
          });
          return;
        }

        version = response.version;
        title = response.title;
        rawComponents = response.manifest?.components ?? [];
        error = response.error;
        missingImports = response.missingImports ?? [];
        missingData = response.missingData ?? [];
        missingAssets = response.manifest?.missingAssets ?? [];

        if (response.ir && !response.error) {
          const rendered = await renderEvaluatedPreview({
            ir: response.ir,
            manifest: response.manifest,
            workspaceRootFsPath: root.fsPath,
            fileFsPath: targetUri.fsPath,
            assetBaseUrl,
            source: document.getText(),
            mathMode: cfg.mathMode,
          });
          if (seq !== this.renderSeq || this.panel !== panel) return;
          html = rendered.html;
          headings = rendered.headings;
          if (!title && headings.length > 0) {
            title = headings[0].text;
          }
        } else {
          html = null;
        }
      } else {
        const params: RenderDocumentParams = {
          uri: targetUri.toString(),
          // Documents in plain `markdown` language mode are not synchronized via LSP `didOpen`/`didChange`,
          // so pass their current unsaved buffer text inline.
          ...(inlineText !== undefined ? { text: inlineText } : {}),
          render: {
            ...(assetBaseUrl ? { assetBaseUrl } : {}),
            mathMode: cfg.mathMode,
          },
          sourceMap: true,
        };
        const response = await client.sendRequest<RenderDocumentResponse | null>(
          'notist/renderDocument',
          params,
        );
        if (seq !== this.renderSeq || this.panel !== panel) return;
        if (!response) {
          void panel.webview.postMessage({
            type: 'status',
            kind: 'warning',
            title: 'No preview available',
            detail: 'This file is not a renderable Notist Markdown document.',
            clearContent: true,
            placeholder: 'No preview available.',
          });
          return;
        }

        version = response.version;
        html = response.html;
        title = response.title;
        headings = response.headings ?? [];
        rawComponents = response.components ?? [];
        error = response.error;
        missingImports = response.missingImports ?? [];
        missingData = response.missingData ?? [];
        missingAssets = response.missingAssets ?? [];
      }

      if (
        document.languageId === 'notist-markdown' &&
        typeof version === 'number' &&
        version < document.version &&
        this.versionRetryCount < 3
      ) {
        this.versionRetryCount += 1;
        this.scheduleRender(50);
      } else {
        this.versionRetryCount = 0;
      }

      if (title) {
        panel.title = `Preview ${title}`;
      } else {
        panel.title = `Preview ${path.basename(targetUri.fsPath)}`;
      }

      const components: WebviewComponentPayload[] = rawComponents.map((comp) => {
        let entryUri: string | null = null;
        if (comp.entryPath) {
          if (this.assetProxy.port > 0) {
            entryUri = this.assetProxy.assetUrl(comp.entryPath);
          } else if (!isPackageAssetPath(comp.entryPath)) {
            entryUri = panel.webview
              .asWebviewUri(vscode.Uri.file(path.resolve(root.fsPath, comp.entryPath)))
              .toString();
          }
        }
        return {
          ...comp,
          entryUri,
        };
      });

      void panel.webview.postMessage({
        type: 'render',
        html,
        title,
        headings,
        components,
        error,
        missingImports,
        missingData,
        missingAssets,
      });
    } catch (error) {
      if (seq !== this.renderSeq || this.panel !== panel) return;
      const message = error instanceof Error ? error.message : String(error);
      this.output.appendLine(`Notist preview render error: ${message}`);
      void panel.webview.postMessage({
        type: 'render',
        html: null,
        error: message,
      });
    }
  }
}
