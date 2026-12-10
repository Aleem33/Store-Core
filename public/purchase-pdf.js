import { parseInvoice, parseInvoicePages } from './invoice-parser.js?v=2';

const runtime = '/runtime/invoice-pdf/v1/';
const maxPages = 20;

function textBoxes(content, viewport, transform) {
  return content.items.flatMap(item => {
    if (!item.str?.trim() || !(item.width > 0)) return [];
    const [a, b, c, d, x, y] = transform(viewport.transform, item.transform);
    const baseline = Math.hypot(a, b);
    if (!baseline || !Number.isFinite(baseline)) return [];
    const dx = a * item.width / baseline;
    const dy = b * item.width / baseline;
    return [{ text: item.str, score: 1, poly: [[x, y], [x + dx, y + dy],
      [x + dx + c, y + dy + d], [x + c, y + d]] }];
  });
}

async function needsOcr(page, boxes, ops) {
  if (boxes.length && parseInvoice(boxes).items.length) return false;
  // Some scanned PDFs have only a searchable footer or watermark over the image.
  const { fnArray } = await page.getOperatorList();
  if (!boxes.length) return fnArray.length > 0;
  return fnArray.some(op => op === ops.paintImageXObject || op === ops.paintInlineImageXObject ||
    op === ops.paintInlineImageXObjectGroup || op === ops.paintImageXObjectRepeat ||
    op === ops.paintImageMaskXObject || op === ops.paintImageMaskXObjectGroup ||
    op === ops.paintImageMaskXObjectRepeat);
}

async function renderPage(page, viewport, annotationMode) {
  const scale = Math.min(3, 1800 / Math.max(viewport.width, viewport.height));
  const scaled = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(scaled.width));
  canvas.height = Math.max(1, Math.ceil(scaled.height));
  try {
    await page.render({ canvas, viewport: scaled, annotationMode, background: '#fff' }).promise;
    const image = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!image) throw new Error('A page in this PDF could not be rendered.');
    return image;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export async function readPdfInvoice(file, recognize, progress, shouldContinue) {
  const pdf = await import(runtime + 'pdf.min.mjs');
  pdf.GlobalWorkerOptions.workerSrc = runtime + 'pdf.worker.min.mjs';
  const assetUrl = path => new URL(runtime + path, location.origin).href;
  const loading = pdf.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    enableXfa: false,
    disableWorkerRendering: true,
    disableFontFace: true,
    maxImageSize: 40_000_000,
    cMapUrl: assetUrl('cmaps/'),
    cMapPacked: true,
    iccUrl: assetUrl('iccs/'),
    standardFontDataUrl: assetUrl('standard_fonts/'),
    wasmUrl: assetUrl('wasm/')
  });
  try {
    const document = await loading.promise;
    if (document.numPages > maxPages) {
      throw new Error('Choose a PDF with 20 pages or fewer. Split larger documents before scanning.');
    }
    const pages = [];
    const unreadPages = [];
    for (let number = 1; number <= document.numPages; number++) {
      if (!shouldContinue()) throw new Error('Invoice scan canceled.');
      progress('Reading PDF page ' + number + ' of ' + document.numPages + '…');
      const page = await document.getPage(number);
      try {
        const viewport = page.getViewport({ scale: 1 });
        const boxes = textBoxes(await page.getTextContent(), viewport, pdf.Util.transform);
        if (!await needsOcr(page, boxes, pdf.OPS)) {
          pages.push(boxes);
          continue;
        }
        progress('Scanning PDF page ' + number + ' of ' + document.numPages + '…');
        const image = await renderPage(page, viewport, pdf.AnnotationMode.DISABLE);
        const [scan] = await recognize(image);
        if (!scan?.items?.length) unreadPages.push(number);
        pages.push(scan?.items?.length ? scan.items : boxes);
      } finally {
        page.cleanup();
      }
    }
    if (!pages.some(boxes => boxes.length)) throw new Error('No readable text was found in this PDF.');
    return { ...parseInvoicePages(pages), unread_pages: unreadPages };
  } catch (error) {
    if (error.name === 'PasswordException') throw new Error('This PDF is password-protected. Upload an unlocked copy.');
    if (error.name === 'InvalidPDFException') throw new Error('This PDF could not be opened. Choose a valid PDF file.');
    throw error;
  } finally {
    await loading.destroy();
  }
}
