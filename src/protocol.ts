import type { LanguageClient } from 'vscode-languageclient/node';
import type {
  BlockWire,
  PackageMountEntry,
  RenderManifest,
} from '../vendor/notist-html-wasm/index.js';

export type { BlockWire, PackageMountEntry, RenderManifest };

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
  assetHash?: string;
}

export interface EvaluateDocumentParams {
  uri: string;
  text?: string;
}

export interface EvaluateDocumentResponse {
  version: number | null;
  irVersion: number;
  ir: BlockWire | null;
  title: string | null;
  manifest: RenderManifest;
  error: string | null;
  missingImports: string[];
  missingData: string[];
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
  missingAssets?: string[];
  packageAssets?: string[];
}

export interface ReadPackageAssetParams {
  uri?: string;
  assetPath: string;
}

export interface ReadPackageAssetResponse {
  assetPath: string;
  mimeType: string;
  encoding: string;
  content: string;
}

export interface ReadVirtualDocumentParams {
  uri: string;
}

export interface ReadVirtualDocumentResponse {
  uri: string;
  text: string;
  readOnly: boolean;
}

export interface NotistExperimentalCapabilities {
  protocolVersion?: number;
  editorDecor?: boolean;
  evalWidgets?: boolean;
  evalWidgetsIr?: boolean;
  evaluateDocument?: boolean;
  renderDocument?: boolean;
  inspectDocument?: boolean;
  readPackageAsset?: boolean;
  readVirtualDocument?: boolean;
}

export const ALLOWED_ASSET_BASE_URL_SCHEMES = new Set([
  'http',
  'https',
  'celestite-file',
  'celestite',
  'vscode-webview-resource',
  'vscode-resource',
  'tauri',
  'asset',
  'notist-asset',
]);

/**
 * Mirrors Notist LSP's `is_safe_asset_base_url` allowlist (`D4.5`).
 */
export function isSafeAssetBaseUrl(base: string): boolean {
  if (!base || /[\u0000-\u001f\u007f\s?#]/.test(base)) {
    return false;
  }
  if (base.startsWith('/')) {
    const rest = base.slice(1);
    if (rest.startsWith('/')) {
      return false;
    }
    return !rest.split('/').some((seg) => seg === '..' || seg.includes(':'));
  }
  const sep = base.indexOf('://');
  if (sep <= 0) {
    return false;
  }
  const scheme = base.slice(0, sep).toLowerCase();
  const rest = base.slice(sep + 3);
  if (!rest) {
    return false;
  }
  return ALLOWED_ASSET_BASE_URL_SCHEMES.has(scheme);
}

export function getNotistCapabilities(client: LanguageClient): NotistExperimentalCapabilities | undefined {
  const experimental = client.initializeResult?.capabilities?.experimental as
    | { notist?: NotistExperimentalCapabilities }
    | undefined;
  return experimental?.notist;
}

export function supportsEvaluateDocument(client: LanguageClient): boolean {
  const caps = getNotistCapabilities(client);
  return Boolean(caps?.evaluateDocument);
}

export function supportsRenderDocument(client: LanguageClient): boolean {
  const caps = getNotistCapabilities(client);
  return Boolean(caps?.renderDocument);
}

export function supportsReadPackageAsset(client: LanguageClient): boolean {
  const caps = getNotistCapabilities(client);
  return Boolean(caps?.readPackageAsset);
}

export function supportsReadVirtualDocument(client: LanguageClient): boolean {
  const caps = getNotistCapabilities(client);
  return Boolean(caps?.readVirtualDocument);
}
