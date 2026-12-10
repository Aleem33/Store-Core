import { build } from 'esbuild';
import { access, copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const at = path => new URL('../' + path, import.meta.url);
const sdk = 'node_modules/@paddleocr/paddleocr-js/dist/';
const runtime = 'node_modules/onnxruntime-web/dist/';
const output = 'public/ocr-runtime/v2/';
const compress = promisify(brotliCompress);
await Promise.all([
  access(at('public/ocr-models/PP-OCRv6_tiny_det.tar')),
  access(at('public/ocr-models/PP-OCRv6_tiny_rec.tar')),
  mkdir(at(output + 'assets/'), { recursive: true })
]);
const workers = (await readdir(at(sdk + 'assets/'))).filter(name => /^worker-entry-[\w-]+\.js$/.test(name));
if (workers.length !== 1) throw new Error('Expected one PaddleOCR worker.');
await Promise.all([
  build({
    entryPoints: [fileURLToPath(at(sdk + 'index.mjs'))], outfile: fileURLToPath(at(output + 'paddleocr.mjs')),
    bundle: true, platform: 'browser', format: 'esm', minify: true, legalComments: 'linked',
    plugins: [{
      name: 'paddle-worker-only',
      setup(builder) {
        // The SDK's main module imports OpenCV eagerly. Its worker has its own copy,
        // and the image transport used by Store Core needs no main-thread OpenCV.
        builder.onResolve({ filter: /^@techstark\/opencv-js$/ }, () => ({ path: 'opencv', namespace: 'worker-only' }));
        builder.onLoad({ filter: /.*/, namespace: 'worker-only' }, () => ({ contents: 'export default {};' }));
      }
    }],
    alias: { 'onnxruntime-web': 'onnxruntime-web/wasm' }
  }),
  copyFile(at(sdk + 'assets/' + workers[0]), at(output + 'assets/worker.js')),
  ...['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm']
    .map(name => copyFile(at(runtime + name), at(output + name)))
]);

for (const name of ['assets/worker.js', 'ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.jsep.wasm']) {
  const bytes = await readFile(at(output + name));
  const packed = await compress(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
  await writeFile(at(output + name + '.br'), packed);
}
