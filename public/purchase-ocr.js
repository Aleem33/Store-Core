import { parseInvoice } from './invoice-parser.js?v=2';

const runtime = '/runtime/invoice-ocr/v2/';
let scanner;
let active = false;
let preloading;

const detectionModel = '/ocr-models/PP-OCRv6_tiny_det.tar';
const recognitionModel = '/ocr-models/PP-OCRv6_tiny_rec.tar';

function engine() {
  if (!scanner) {
    const pending = { worker: undefined, ready: undefined };
    scanner = pending;
    pending.ready = import(runtime + 'paddleocr.mjs').then(({ PaddleOCR }) => PaddleOCR.create({
      textDetectionModelName: 'PP-OCRv6_tiny_det',
      textDetectionModelAsset: { url: detectionModel },
      textRecognitionModelName: 'PP-OCRv6_tiny_rec',
      textRecognitionModelAsset: { url: recognitionModel },
      worker: { createWorker() {
        if (scanner !== pending) throw new Error('Scanner replaced');
        pending.worker = new Worker(runtime + 'assets/worker.js', { type: 'module', name: 'purchase-invoice-ocr' });
        return pending.worker;
      } },
      ortOptions: { backend: 'wasm', wasmPaths: location.origin + runtime, numThreads: 1 }
    })).catch(error => {
      if (scanner === pending) scanner = undefined;
      throw error;
    });
  }
  return scanner;
}

export function preparePurchaseScanner() {
  if (!window.OffscreenCanvas) return;
  if (!preloading) {
    // Download model and WASM assets while the worker and image picker are starting.
    preloading = Promise.allSettled([detectionModel, recognitionModel, runtime + 'ort-wasm-simd-threaded.jsep.wasm']
      .map(async url => {
        const response = await fetch(url, { cache: 'force-cache' });
        if (!response.ok) throw new Error('OCR asset unavailable');
        await response.arrayBuffer();
      }));
  }
  engine().ready.catch(() => {});
}

function recognize(image) {
  let timer;
  const pending = engine();
  const scanned = pending.ready.then(ocr => ocr.predict(image, { textDetLimitSideLen: 1536, textDetLimitType: 'max' }));
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Model load timed out')), 300_000);
  });
  return Promise.race([scanned, timeout]).catch(error => {
    if (error.message === 'Model load timed out') {
      pending.worker?.terminate();
      if (scanner === pending) scanner = undefined;
    }
    throw error;
  }).finally(() => clearTimeout(timer));
}

async function prepareImage(file) {
  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error('This photo could not be opened. Try a JPG, PNG or WebP image.'); }
  try {
    const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error('This photo could not be prepared for scanning.');
    return blob;
  } finally {
    bitmap.close();
  }
}

export async function scanPurchaseInvoice(file, progress, shouldContinue) {
  if (active) return { error: 'An invoice is already scanning. Wait for it to finish.' };
  if (file.size > 24 * 1024 * 1024) return { error: 'Choose a receipt or PDF no larger than 24 MB.' };
  active = true;
  try {
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
      const { readPdfInvoice } = await import('./purchase-pdf.js?v=1');
      return await readPdfInvoice(file, image => {
        if (!window.OffscreenCanvas) throw new Error('Scanned PDFs need a newer browser. You can still enter this purchase manually.');
        preparePurchaseScanner();
        return recognize(image);
      }, progress, shouldContinue);
    }
    if (!window.OffscreenCanvas) return { error: 'Invoice scanning needs a newer browser. You can still enter this purchase manually.' };
    const image = await prepareImage(file);
    let result;
    try {
      [result] = await recognize(image);
    } catch (error) {
      console.warn('Receipt recognition failed', error?.message);
      return { error: error.message === 'Model load timed out'
        ? 'The scanner took too long to load. Try again or enter the purchase manually.'
        : 'The scanner could not read this photo. Try a sharper image or enter the purchase manually.' };
    }
    if (!result?.items?.length) return { error: 'No text detected. Retake the photo with the whole receipt flat and well lit.' };
    return parseInvoice(result.items);
  } catch (error) {
    return { error: error.message === 'Model load timed out'
      ? 'The scanner took too long to load. Try again or enter the purchase manually.'
      : error.message || 'The invoice could not be scanned.' };
  } finally {
    active = false;
  }
}
