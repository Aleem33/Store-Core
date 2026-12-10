import { parseInvoice } from './invoice-parser.mjs?v=1';

const runtime = '/runtime/invoice-ocr/v1/';
let pipeline;
let active = false;

async function engine() {
  if (!pipeline) {
    pipeline = import(runtime + 'paddleocr.mjs').then(({ PaddleOCR }) => PaddleOCR.create({
      textDetectionModelName: 'PP-OCRv6_tiny_det',
      textDetectionModelAsset: { url: '/ocr-models/PP-OCRv6_tiny_det.tar' },
      textRecognitionModelName: 'PP-OCRv6_tiny_rec',
      textRecognitionModelAsset: { url: '/ocr-models/PP-OCRv6_tiny_rec.tar' },
      worker: true,
      ortOptions: { backend: 'wasm', wasmPaths: location.origin + runtime, numThreads: 1 }
    })).catch(error => { pipeline = undefined; throw error; });
  }
  return pipeline;
}

async function prepareImage(file) {
  if (file.size > 24 * 1024 * 1024) throw new Error('Choose a receipt photo under 24 MB.');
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

export async function scanPurchaseInvoice(file) {
  if (active) return { error: 'An invoice is already scanning. Wait for it to finish.' };
  if (!window.OffscreenCanvas) return { error: 'Invoice scanning needs a newer browser. You can still enter this purchase manually.' };
  active = true;
  try {
    const image = await prepareImage(file);
    let result;
    try {
      const ocr = await engine();
      [result] = await ocr.predict(image, { textDetLimitSideLen: 1536, textDetLimitType: 'max' });
    } catch (error) {
      console.warn('Receipt recognition failed', error?.message);
      return { error: 'The scanner could not read this photo. Try a sharper image or enter the purchase manually.' };
    }
    if (!result?.items?.length) return { error: 'No text detected. Retake the photo with the whole receipt flat and well lit.' };
    return parseInvoice(result.items);
  } catch (error) {
    return { error: error.message || 'The photo could not be scanned.' };
  } finally {
    active = false;
  }
}
