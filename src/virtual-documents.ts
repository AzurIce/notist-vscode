import * as vscode from 'vscode';
import type { LanguageClient } from 'vscode-languageclient/node';
import {
  supportsReadVirtualDocument,
  type ReadVirtualDocumentParams,
  type ReadVirtualDocumentResponse,
} from './protocol';

export const NOTIST_VIRTUAL_SCHEMES = ['notist-builtin', 'notist-git'] as const;

export type ResolveVirtualDocumentClients = () => Promise<LanguageClient[]>;

/**
 * Read-only VS Code `TextDocumentContentProvider` serving `notist-builtin:///`
 * (e.g. `notist/ssg`, `notist/exp/agents`) and `notist-git:///` virtual modules
 * via the LSP custom request `notist/readVirtualDocument`.
 */
export class NotistVirtualDocumentProvider
  implements vscode.TextDocumentContentProvider, vscode.Disposable
{
  private readonly changeEmitter =
    typeof vscode.EventEmitter === 'function' ? new vscode.EventEmitter<vscode.Uri>() : undefined;
  private readonly openedUris = new Set<string>();

  public readonly onDidChange = this.changeEmitter?.event;

  constructor(
    private readonly resolveClients: ResolveVirtualDocumentClients,
    private readonly output?: vscode.OutputChannel,
  ) {}

  public async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    if (!NOTIST_VIRTUAL_SCHEMES.includes(uri.scheme as (typeof NOTIST_VIRTUAL_SCHEMES)[number])) {
      throw new Error(`Unsupported Notist virtual document scheme: ${uri.scheme}`);
    }

    const clients = await this.resolveClients();
    if (clients.length === 0) {
      throw new Error(
        `No Notist language server is running to load virtual document ${uri.toString()}.`,
      );
    }

    const params: ReadVirtualDocumentParams = { uri: uri.toString() };
    const capableClients = clients.filter((client) => supportsReadVirtualDocument(client));
    const candidates = capableClients.length > 0 ? capableClients : clients;

    let lastError: unknown;
    for (const client of candidates) {
      try {
        const response = await client.sendRequest<ReadVirtualDocumentResponse | null>(
          'notist/readVirtualDocument',
          params,
        );
        if (response && typeof response.text === 'string') {
          this.openedUris.add(uri.toString());
          return response.text;
        }
      } catch (error) {
        lastError = error;
      }
    }

    const detail = lastError instanceof Error ? lastError.message : String(lastError ?? 'not found');
    this.output?.appendLine(
      `Notist virtual document: failed to read ${uri.toString()}: ${detail}`,
    );
    throw new Error(`Could not load Notist virtual document ${uri.toString()}: ${detail}`);
  }

  public refreshOpenDocuments(): void {
    if (!this.changeEmitter) return;
    for (const raw of this.openedUris) {
      this.changeEmitter.fire(vscode.Uri.parse(raw));
    }
  }

  public dispose(): void {
    this.openedUris.clear();
    this.changeEmitter?.dispose();
  }
}
