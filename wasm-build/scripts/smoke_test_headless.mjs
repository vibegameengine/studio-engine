import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const outDir = process.argv[2];
if (!outDir) {
  console.error('usage: node smoke_test_headless.mjs <out-dir>');
  process.exit(1);
}

const manifestPath = path.join(outDir, 'manifest.json');
const jsPath = path.join(outDir, 'studio-bpy.js');
const wasmZstPath = path.join(outDir, 'studio-bpy.wasm.zst');
const assetsZstPath = path.join(outDir, 'assets.tar.zst');

for (const file of [manifestPath, jsPath, wasmZstPath, assetsZstPath]) {
  if (!fs.existsSync(file)) {
    console.error(`missing build artifact: ${file}`);
    process.exit(1);
  }
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const wasmInfo = manifest.files['studio-bpy.wasm.zst'];
const assetsInfo = manifest.files['assets.tar.zst'];
if (!wasmInfo?.compressedBytes || !assetsInfo?.compressedBytes) {
  console.error('invalid manifest.json', manifest);
  process.exit(1);
}

const tempWasm = path.join(outDir, '_smoke.wasm');
execFileSync('zstd', ['-df', wasmZstPath, '-o', tempWasm], { stdio: 'inherit' });
const bytes = fs.readFileSync(tempWasm);
const mod = await WebAssembly.compile(bytes);
const exportsList = WebAssembly.Module.exports(mod).map((e) => e.name);
fs.unlinkSync(tempWasm);

console.log(JSON.stringify({
  ok: true,
  wasmCompressedMB: Number((wasmInfo.compressedBytes / (1024 * 1024)).toFixed(2)),
  wasmDecompressedMB: Number((wasmInfo.decompressedBytes / (1024 * 1024)).toFixed(2)),
  assetsCompressedMB: Number((assetsInfo.compressedBytes / (1024 * 1024)).toFixed(2)),
  assetsDecompressedMB: Number((assetsInfo.decompressedBytes / (1024 * 1024)).toFixed(2)),
  exportCount: exportsList.length,
  hasMain: exportsList.includes('main') || exportsList.includes('_main'),
}, null, 2));
