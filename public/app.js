import initialize, { run } from './wasm/store_core.js?v=3';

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

window.StoreCore = {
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
  async copyDemoLink() {
    try {
      await navigator.clipboard.writeText(new URL('/demo', location.origin).href);
      return true;
    } catch { return false; }
  },
  async request(method, path, data) {
    const options = { method, headers: { Accept: 'application/json' }, credentials: 'same-origin' };
    let pendingKey;
    if (method !== 'GET') {
      options.headers['Content-Type'] = 'application/json';
      options.body = data || '{}';
      if (!/^\/api\/(login|logout|password|platform|staff)(?:\/|$)/.test(path)) {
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
      if (response.ok && (path === '/api/login' || path === '/api/logout')) pendingMutations.clear();
      return JSON.stringify({ status: response.status, body });
    } catch {
      return JSON.stringify({ status: 0, body: { error: 'Connection interrupted. Check your connection and try again.' } });
    }
  },
  async image(input) {
    const file = input.files?.[0];
    if (!file) return '';
    if (file.size > 500000) throw new Error('The QR image must be under 500 KB.');
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read the QR image.'));
      reader.readAsDataURL(file);
    });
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
  await initialize({ module_or_path: new URL('/runtime/store_core_bg.wasm?v=3', window.location.origin) });
  run();
} catch (error) {
  console.error(error);
  document.querySelector('.boot').textContent = 'Store Core could not start. Reload to try again.';
}
