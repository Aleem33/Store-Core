import initialize, { run } from './wasm/store_core.js?v=13';
import { localize, savedLanguage, translate } from './locale.js?v=1';
import './print-menu.js?v=1';

let language = savedLanguage();
const observer = new MutationObserver(changes => {
  for (const change of changes) {
    if (change.type === 'characterData') localize(change.target, language);
    else for (const node of change.addedNodes) localize(node, language);
  }
});

function applyLanguage() {
  const html = document.documentElement;
  html.lang = language;
  html.dir = language === 'ur' ? 'rtl' : 'ltr';
  document.title = translate('Store Core', language);
  localize(document.body, language);
  if (language === 'ur') observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  else observer.disconnect();
}

document.addEventListener('click', event => {
  if (!event.target.closest?.('[data-language-toggle]')) return;
  language = language === 'ur' ? 'en' : 'ur';
  document.cookie = 'storecore_language=' + language + '; Max-Age=31536000; Path=/; SameSite=Lax' +
    (location.protocol === 'https:' ? '; Secure' : '');
  applyLanguage();
});

applyLanguage();

let scannerLoad;
let scannerControls;
let scannerGeneration = 0;
const pendingMutations = new Map();
let checkoutWindow;
let printFrame;
const scanDialog = document.getElementById('scan-dialog');
const scannerStatus = document.getElementById('scan-status');
const scannerVideo = document.getElementById('scan-video');

function loadScanner() {
  if (!scannerLoad) {
    scannerLoad = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/vendor/scanner.js';
      script.onload = () => resolve(window.ZXingBrowser);
      script.onerror = () => { scannerLoad = undefined; reject(new Error('Could not load the scanner.')); };
      document.head.append(script);
    });
  }
  return scannerLoad;
}

function stopScanner() {
  scannerGeneration++;
  scannerControls?.stop();
  scannerControls = undefined;
  const stream = scannerVideo.srcObject;
  stream?.getTracks().forEach(track => track.stop());
  scannerVideo.srcObject = null;
}

document.getElementById('scan-close').addEventListener('click', () => scanDialog.close());
scanDialog.addEventListener('close', stopScanner);

window.addEventListener('message', event => {
  if (event.origin === location.origin && event.source === printFrame?.contentWindow && event.data === 'storecore:receipt-printed') {
    printFrame.remove();
    printFrame = undefined;
  }
});

function loadPurchaseScanner() {
  return import('./purchase-ocr.js?v=5');
}

window.StoreCore = {
  preparePurchaseScanner() {
    loadPurchaseScanner().then(module => module.preparePurchaseScanner()).catch(() => {});
  },
  async readInvoice(input) {
    const file = input.files?.[0];
    if (!file) return JSON.stringify({ error: 'Choose a receipt photo or PDF.' });
    const dialog = input.closest('dialog');
    const status = dialog?.querySelector('#invoice-scan-status');
    const shouldContinue = () => Boolean(dialog?.open && status?.isConnected);
    const progress = message => { if (shouldContinue()) status.textContent = message; };
    try {
      const { scanPurchaseInvoice } = await loadPurchaseScanner();
      if (file.type.startsWith('image/')) progress('Reading the receipt… The first scan may take longer while the model downloads.');
      return JSON.stringify(await scanPurchaseInvoice(file, progress, shouldContinue));
    } catch {
      return JSON.stringify({ error: 'Invoice scanning could not load. Check your connection and try again.' });
    }
  },
  prepareReceiptPrint() {
    checkoutWindow = window.open('/print-wait.html', '_blank', 'popup');
  },
  completeReceiptPrint(path) {
    const preview = checkoutWindow;
    checkoutWindow = undefined;
    if (!path) {
      preview?.close();
      return;
    }
    if (preview) {
      if (!preview.closed) {
        preview.location.replace(path);
        preview.focus();
      }
      return;
    }
    printFrame?.remove();
    const frame = document.createElement('iframe');
    frame.className = 'automatic-print-frame';
    frame.title = 'Automatic receipt printing';
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.src = path;
    printFrame = frame;
    document.body.append(frame);
  },
  renderMarkup(element, markup) {
    const active = document.activeElement;
    const contained = active instanceof HTMLElement && element.contains(active);
    const search = contained && active instanceof HTMLInputElement && active.dataset.liveSearch
      ? { id: active.id, start: active.selectionStart, end: active.selectionEnd } : null;
    const cart = contained && active.dataset.cartField ? { field: active.dataset.cartField, name: active.name } : null;
    element.innerHTML = markup;
    if (language === 'ur') localize(element, language);
    const next = search ? document.getElementById(search.id) : cart
      ? [...element.querySelectorAll('[data-cart-field]')].find(field => field.dataset.cartField === cart.field && field.name === cart.name)
      : null;
    if (next && element.contains(next)) {
      next.focus({ preventScroll: true });
      if (search?.start != null) next.setSelectionRange(search.start, search.end);
    }
  },
  waitToSearch() { return new Promise(resolve => setTimeout(resolve, 180)); },
  async request(method, path, data) {
    const options = { method, headers: { Accept: 'application/json' }, credentials: 'same-origin' };
    let pendingKey;
    if (method !== 'GET') {
      options.headers['Content-Type'] = 'application/json';
      options.body = data || '{}';
      if (!/^\/api\/(login|logout|demo|password|platform|staff)(?:\/|$)/.test(path)) {
        pendingKey = method + path + options.body;
        if (pendingMutations.size > 64) pendingMutations.delete(pendingMutations.keys().next().value);
        if (!pendingMutations.has(pendingKey)) pendingMutations.set(pendingKey, crypto.randomUUID());
        options.headers['Idempotency-Key'] = pendingMutations.get(pendingKey);
      }
    }
    try {
      const response = await fetch(path, options);
      const body = await response.json();
      if (pendingKey && response.status < 500) pendingMutations.delete(pendingKey);
      if (response.ok && /^\/api\/(login|logout|demo\/start|demo\/return|platform\/demo)$/.test(path)) pendingMutations.clear();
      return JSON.stringify({ status: response.status, body });
    } catch {
      return JSON.stringify({ status: 0, body: { error: 'Connection interrupted. Check your connection and try again.' } });
    }
  },
  async image(input, receipt) {
    const file = input.files?.[0];
    if (!file) return '';
    const limit = receipt ? 2000000 : 500000;
    const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const hex = Array.from(header, byte => byte.toString(16).padStart(2, '0')).join('');
    const type = hex.startsWith('ffd8ff') ? 'image/jpeg'
      : hex.startsWith('89504e470d0a1a0a') ? 'image/png'
      : hex.startsWith('52494646') && hex.slice(16).startsWith('57454250') ? 'image/webp'
      : hex.startsWith('255044462d') ? 'application/pdf' : '';
    if (!type || (type === 'application/pdf' && !receipt)) {
      throw new Error(receipt ? 'Choose a JPG, PNG, WebP, or PDF receipt.' : 'Choose a JPG, PNG, or WebP QR image.');
    }
    if (type === 'application/pdf' && file.size > limit) throw new Error('Choose a PDF smaller than 2 MB.');
    if (file.size > 25000000) throw new Error('Choose an image smaller than 25 MB.');
    const toData = blob => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read the selected file.'));
      reader.readAsDataURL(blob);
    });
    const original = await toData(new Blob([file], { type }));
    if (file.size <= limit) return original;
    const decoded = new Image();
    decoded.src = original;
    try { await decoded.decode(); }
    catch { throw new Error('The image could not be opened. Choose another file.'); }
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const originalEdge = Math.max(decoded.naturalWidth, decoded.naturalHeight);
    for (const edge of receipt ? [2000, 1500, 1100] : [1450, 1150, 850]) {
      const ratio = Math.min(edge / originalEdge, 1);
      canvas.width = Math.max(1, Math.round(decoded.naturalWidth * ratio));
      canvas.height = Math.max(1, Math.round(decoded.naturalHeight * ratio));
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(decoded, 0, 0, canvas.width, canvas.height);
      const resized = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.86));
      if (resized && resized.size <= limit) return toData(resized);
    }
    throw new Error('The image is too large. Crop it or choose a smaller file.');
  },
  async scan(callback) {
    stopScanner();
    const generation = scannerGeneration;
    scannerStatus.textContent = 'Starting camera…';
    scanDialog.showModal();
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera scanning requires HTTPS or localhost.');
      const zxing = await loadScanner();
      if (generation !== scannerGeneration) return;
      const reader = new zxing.BrowserMultiFormatReader();
      const controls = await reader.decodeFromConstraints(
        { video: { facingMode: { ideal: 'environment' } }, audio: false },
        scannerVideo,
        (result, _, activeControls) => {
          if (!result || generation !== scannerGeneration || !scanDialog.open) return;
          scannerGeneration++;
          activeControls.stop();
          scanDialog.close();
          callback(result.getText());
        }
      );
      if (generation !== scannerGeneration) { controls.stop(); return; }
      scannerControls = controls;
      scannerStatus.textContent = 'Center the barcode in the camera.';
    } catch (error) {
      if (generation !== scannerGeneration) return;
      scannerStatus.textContent = error.name === 'NotAllowedError'
        ? 'Camera permission was denied. Allow access in your browser or enter the barcode.'
        : error.message || 'Camera unavailable. Enter the barcode.';
    }
  },
  date(iso) {
    const date = new Date(iso);
    return Number.isNaN(+date) ? '—' : new Intl.DateTimeFormat('en-PK', {
      dateStyle: 'medium', ...(iso.length > 10 ? { timeStyle: 'short' } : {}), timeZone: 'Asia/Karachi'
    }).format(date);
  },
  tell(message, error) {
    const toast = document.getElementById('notification');
    clearTimeout(toast.dismiss);
    toast.textContent = message;
    toast.classList.toggle('error', error);
    toast.hidden = false;
    toast.dismiss = setTimeout(() => { toast.hidden = true; }, error ? 6500 : 4000);
  }
};

try {
  await initialize({ module_or_path: new URL('/runtime/store_core_bg.wasm?v=13', window.location.origin) });
  run();
} catch (error) {
  console.error(error);
  document.querySelector('.boot').textContent = 'Store Core could not start. Reload to try again.';
}
