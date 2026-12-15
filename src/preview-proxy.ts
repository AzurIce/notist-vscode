import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import type * as vscode from 'vscode';
import type { LanguageClient } from 'vscode-languageclient/node';
import {
  isSafeAssetBaseUrl,
  type ReadPackageAssetParams,
  type ReadPackageAssetResponse,
} from './protocol';

const MAX_LOCAL_ASSET_BYTES = 64 * 1024 * 1024;

export interface PreviewAssetContext {
  client: LanguageClient;
  docUri: string;
  rootFsPath: string;
}

const MIME_BY_EXT: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.html': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

export function mimeTypeForPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

export function isPackageAssetPath(relPath: string): boolean {
  const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  return clean.startsWith('_notist/pkgs/');
}

export function encodeUrlPath(relPath: string): string {
  return relPath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((seg) => seg.length > 0)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function normalizeAssetRelPath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes('\0') || /[\u0000-\u001f\u007f]/.test(rawPath)) {
    return null;
  }
  const segments = rawPath.replace(/\\/g, '/').split('/');
  const out: string[] = [];
  for (const rawSeg of segments) {
    if (!rawSeg || rawSeg === '.') {
      continue;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSeg);
    } catch {
      return null;
    }
    if (
      !decoded ||
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('\0') ||
      /[\u0000-\u001f\u007f]/.test(decoded)
    ) {
      return null;
    }
    out.push(decoded);
  }
  return out.length > 0 ? out.join('/') : null;
}

/**
 * Local loopback HTTP proxy for the VS Code preview webview.
 *
 * Serves:
 * - `/<token>/_notist/pkgs/<slug>/...` via LSP `notist/readPackageAsset`
 *   (JS/ESM modules, relative chunks, WASM, images, stylesheets).
 * - `/<token>/<workspace-rel>` from the active workspace root (strictly
 *   confined to `rootFsPath`, preventing traversal/symlink escape).
 *
 * Uses `http://127.0.0.1:<port>/<token>`, which is explicitly accepted by
 * Notist LSP's `assetBaseUrl` scheme allowlist (`D4.5`).
 */
export class PreviewAssetProxy implements vscode.Disposable {
  private server: http.Server | undefined;
  private startPromise: Promise<void> | undefined;
  private boundPort = 0;
  private readonly token = crypto.randomBytes(16).toString('hex');
  private context: PreviewAssetContext | undefined;
  private disposed = false;

  constructor(private readonly output?: vscode.OutputChannel) {}

  public get port(): number {
    return this.boundPort;
  }

  public get origin(): string {
    return `http://127.0.0.1:${this.boundPort}`;
  }

  public get baseUrl(): string {
    const url = `${this.origin}/${this.token}`;
    if (!isSafeAssetBaseUrl(url)) {
      throw new Error(`Invalid preview proxy assetBaseUrl: ${url}`);
    }
    return url;
  }

  public assetUrl(relPath: string): string {
    return `${this.baseUrl}/${encodeUrlPath(relPath)}`;
  }

  public setContext(context: PreviewAssetContext | undefined): void {
    this.context = context;
  }

  public async ensureStarted(): Promise<void> {
    if (this.disposed) {
      throw new Error('PreviewAssetProxy has been disposed');
    }
    if (this.server && this.boundPort > 0) {
      return;
    }
    if (this.startPromise) {
      return this.startPromise;
    }
    this.startPromise = new Promise<void>((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handleRequest(req, res);
      });
      server.once('error', (error) => {
        this.startPromise = undefined;
        reject(error);
      });
      server.listen(0, '127.0.0.1', () => {
        if (this.disposed) {
          server.close();
          reject(new Error('PreviewAssetProxy disposed during startup'));
          return;
        }
        const addr = server.address() as AddressInfo | null;
        if (!addr || typeof addr === 'string' || addr.port <= 0) {
          server.close();
          this.startPromise = undefined;
          reject(new Error('PreviewAssetProxy failed to obtain loopback port'));
          return;
        }
        this.server = server;
        this.boundPort = addr.port;
        resolve();
      });
    });
    return this.startPromise;
  }

  public dispose(): void {
    this.disposed = true;
    this.context = undefined;
    const srv = this.server;
    this.server = undefined;
    this.boundPort = 0;
    this.startPromise = undefined;
    if (srv) {
      srv.close();
    }
  }

  private writeHeaders(
    res: http.ServerResponse,
    status: number,
    mimeType: string,
    byteLength: number,
  ): void {
    res.writeHead(status, {
      'Content-Type': mimeType,
      'Content-Length': String(byteLength),
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'X-Content-Type-Options': 'nosniff',
    });
  }

  private sendError(res: http.ServerResponse, status: number, message: string, isHead = false): void {
    const body = Buffer.from(message, 'utf8');
    this.writeHeaders(res, status, 'text/plain; charset=utf-8', body.byteLength);
    if (isHead) {
      res.end();
    } else {
      res.end(body);
    }
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': '*',
      });
      res.end();
      return;
    }
    const isHead = method === 'HEAD';
    if (method !== 'GET' && !isHead) {
      this.sendError(res, 405, 'Method Not Allowed', isHead);
      return;
    }

    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      this.sendError(res, 400, 'Bad Request', isHead);
      return;
    }

    const prefix = `/${this.token}/`;
    if (!pathname.startsWith(prefix)) {
      this.sendError(res, 403, 'Forbidden', isHead);
      return;
    }

    const rawRel = pathname.slice(prefix.length);
    const relPath = normalizeAssetRelPath(rawRel);
    if (!relPath) {
      this.sendError(res, 400, 'Invalid asset path', isHead);
      return;
    }

    const ctx = this.context;
    if (!ctx) {
      this.sendError(res, 503, 'Preview context unavailable', isHead);
      return;
    }

    if (isPackageAssetPath(relPath)) {
      await this.servePackageAsset(ctx, relPath, res, isHead);
      return;
    }

    await this.serveWorkspaceAsset(ctx.rootFsPath, relPath, res, isHead);
  }

  private async servePackageAsset(
    ctx: PreviewAssetContext,
    relPath: string,
    res: http.ServerResponse,
    isHead: boolean,
  ): Promise<void> {
    const params: ReadPackageAssetParams = {
      uri: ctx.docUri,
      assetPath: relPath,
    };
    try {
      const response = await ctx.client.sendRequest<ReadPackageAssetResponse | null>(
        'notist/readPackageAsset',
        params,
      );
      if (!response || typeof response.content !== 'string') {
        this.sendError(res, 404, 'Package asset not found', isHead);
        return;
      }
      const encoding = response.encoding === 'base64' ? 'base64' : 'utf8';
      const bytes = Buffer.from(response.content, encoding);
      const mimeType = response.mimeType || mimeTypeForPath(relPath);
      this.writeHeaders(res, 200, mimeType, bytes.byteLength);
      if (isHead) {
        res.end();
      } else {
        res.end(bytes);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.output?.appendLine(`Notist preview: failed to read package asset ${relPath}: ${message}`);
      this.sendError(res, 404, 'Package asset unavailable', isHead);
    }
  }

  private async serveWorkspaceAsset(
    rootFsPath: string,
    relPath: string,
    res: http.ServerResponse,
    isHead: boolean,
  ): Promise<void> {
    try {
      const realRoot = await fs.realpath(rootFsPath);
      const candidate = path.resolve(realRoot, relPath);
      const realTarget = await fs.realpath(candidate);
      const rel = path.relative(realRoot, realTarget);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        this.sendError(res, 403, 'Forbidden', isHead);
        return;
      }
      const stat = await fs.stat(realTarget);
      if (!stat.isFile() || stat.size > MAX_LOCAL_ASSET_BYTES) {
        this.sendError(res, 404, 'Asset not found', isHead);
        return;
      }
      const bytes = await fs.readFile(realTarget);
      this.writeHeaders(res, 200, mimeTypeForPath(realTarget), bytes.byteLength);
      if (isHead) {
        res.end();
      } else {
        res.end(bytes);
      }
    } catch {
      this.sendError(res, 404, 'Asset not found', isHead);
    }
  }
}
