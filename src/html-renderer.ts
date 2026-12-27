import * as fsPromises from 'node:fs/promises';
import * as path from 'node:path';
import {
  initNotistHtml,
  renderDocument,
  type BlockWire,
  type RenderDocumentResult,
  type RenderManifest,
} from '../vendor/notist-html-wasm/index.js';
import type { MathRenderMode, RenderedHeading } from './protocol';

let wasmReady: Promise<void> | undefined;

async function ensureWasmInitialized(): Promise<void> {
  if (!wasmReady) {
    wasmReady = (async () => {
      const wasmPath = path.join(__dirname, 'notist_html_wasm_bg.wasm');
      const wasmBytes = await fsPromises.readFile(wasmPath);
      await initNotistHtml(wasmBytes);
    })().catch((err) => {
      wasmReady = undefined;
      throw err;
    });
  }
  await wasmReady;
}

/**
 * Compute a POSIX document path relative to the project's logical root (`vroot`)
 * so `@notist/html-wasm` resolves relative image/media paths without double-prefixing
 * `manifest.vrootPrefix` in multi-member workspaces.
 */
export function computeProjectDocPath(
  workspaceRootFsPath: string,
  fileFsPath: string,
  vrootPrefix?: string | null,
): string {
  const rel = path.relative(workspaceRootFsPath, fileFsPath).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return path.basename(fileFsPath);
  }
  const cleanPrefix = vrootPrefix?.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (cleanPrefix && rel.startsWith(`${cleanPrefix}/`)) {
    return rel.slice(cleanPrefix.length + 1);
  }
  return rel;
}

export interface EvaluatedPreviewRenderInput {
  ir: BlockWire;
  manifest?: RenderManifest;
  workspaceRootFsPath: string;
  fileFsPath: string;
  assetBaseUrl?: string;
  source: string;
  mathMode: MathRenderMode;
}

export interface EvaluatedPreviewRenderOutput {
  html: string;
  headings: RenderedHeading[];
}

export async function renderEvaluatedPreview(
  input: EvaluatedPreviewRenderInput,
): Promise<EvaluatedPreviewRenderOutput> {
  await ensureWasmInitialized();
  const docPath = computeProjectDocPath(
    input.workspaceRootFsPath,
    input.fileFsPath,
    input.manifest?.vrootPrefix,
  );
  const rendered: RenderDocumentResult = renderDocument(input.ir, {
    preset: 'preview',
    docPath,
    ...(input.assetBaseUrl ? { assetBaseUrl: input.assetBaseUrl } : {}),
    manifest: input.manifest,
    source: input.source,
    sourceMap: true,
    mathMode: input.mathMode,
  });
  const headings: RenderedHeading[] = rendered.headings.map(({ level, id, text, line }) => ({
    level,
    id,
    text,
    ...(line !== undefined ? { line } : {}),
  }));
  return {
    html: rendered.html,
    headings,
  };
}
