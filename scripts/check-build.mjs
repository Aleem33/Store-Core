import { readFile } from 'node:fs/promises';

const assets = ['store_core.js', 'store_core_bg.wasm'];
for (const asset of assets) {
  try {
    const bytes = await readFile(new URL('../public/wasm/' + asset, import.meta.url));
    if (bytes.length === 0) throw new Error('Empty asset');
    if (asset.endsWith('.wasm') && !WebAssembly.validate(bytes)) throw new Error('Invalid WASM');
  } catch (error) {
    console.error('Missing or invalid frontend asset: ' + asset + '. Build with npm run build:frontend before deployment.');
    process.exitCode = 1;
  }
}
