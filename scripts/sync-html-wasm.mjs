#!/usr/bin/env bun
import { copyFile, mkdir, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const defaultUpstream = path.resolve(repoRoot, '..', 'notist', 'crates', 'notist-html-wasm', 'dist');
const upstreamDir = path.resolve(process.argv[2] ?? defaultUpstream);
const vendorDir = path.resolve(repoRoot, 'vendor', 'notist-html-wasm');

const files = [
  'index.js',
  'index.d.ts',
  'types.d.ts',
  'notist_html_wasm_bg.wasm',
];

await mkdir(vendorDir, { recursive: true });
for (const file of files) {
  const src = path.join(upstreamDir, file);
  const dst = path.join(vendorDir, file);
  await copyFile(src, dst);
}

const wasmSize = (await stat(path.join(vendorDir, 'notist_html_wasm_bg.wasm'))).size;
console.log(`Synced @notist/html-wasm from ${upstreamDir} -> ${vendorDir} (wasm=${wasmSize} bytes)`);
