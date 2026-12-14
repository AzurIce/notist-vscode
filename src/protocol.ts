import type { LanguageClient } from 'vscode-languageclient/node';

export type MathRenderMode = 'raw' | 'html';

export interface RenderOptions {
  assetBaseUrl?: string;
  mathMode?: MathRenderMode;
}

export interface RenderDocumentParams {
  uri: string;
  text?: string;
  render?: RenderOptions;
  sourceMap?: boolean;
}

export interface RenderedHeading {
  level: number;
  id: string;
  text: string;
  line?: number;
}

export interface RequiredComponent {
  tag: string;
  modulePath: string;
  name: string;
  entryPath?: string | null;
  scriptCandidates: string[];
}

export interface RenderDocumentResponse {
  version: number | null;
  html: string | null;
  title: string | null;
  headings: RenderedHeading[];
  components: RequiredComponent[];
  error: string | null;
  missingImports: string[];
  missingData: string[];
}

export interface NotistExperimentalCapabilities {
  protocolVersion?: number;
  editorDecor?: boolean;
  evalWidgets?: boolean;
  renderDocument?: boolean;
}

export function getNotistCapabilities(client: LanguageClient): NotistExperimentalCapabilities | undefined {
  const experimental = client.initializeResult?.capabilities?.experimental as
    | { notist?: NotistExperimentalCapabilities }
    | undefined;
  return experimental?.notist;
}

export function supportsRenderDocument(client: LanguageClient): boolean {
  const caps = getNotistCapabilities(client);
  return Boolean(caps?.renderDocument);
}
