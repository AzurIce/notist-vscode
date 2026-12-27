import { copyFile, mkdir } from 'node:fs/promises';
import * as path from 'node:path';
import * as esbuild from 'esbuild';

const wasmSrc = path.resolve('vendor/notist-html-wasm/notist_html_wasm_bg.wasm');
const wasmDst = path.resolve('dist/notist_html_wasm_bg.wasm');

async function copyWasm() {
  await mkdir(path.dirname(wasmDst), { recursive: true });
  await copyFile(wasmSrc, wasmDst);
}

const context = await esbuild.context({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  external: ['vscode'],
  outfile: 'dist/extension.js',
  sourcemap: true,
  minify: !process.argv.includes('--watch'),
  logOverride: { 'empty-import-meta': 'silent' },
});
await copyWasm();
if (process.argv.includes('--watch')) {
  await context.watch();
} else {
  await context.rebuild();
  await context.dispose();
}
