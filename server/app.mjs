import express from 'express';
import { fileURLToPath } from 'node:url';
import { authFor, hashPassword, provisionOwner } from './auth.mjs';
import { openDatabase } from './db.mjs';
import { administration } from './administration.mjs';
import { documents } from './documents.mjs';
import { removeDemoStores, removeExpiredPublicDemos } from './deletion.mjs';
import { seedDemoMart } from './demo-mart.mjs';
import { subscriptionReceipts } from './subscription-receipts.mjs';
import { quotations } from './selling.mjs';
import { retail } from './retail.mjs';
import { reportRoutes } from './reports.mjs';
import { printing } from './printing.mjs';
import { inventoryAndFinance } from './store.mjs';
import { AppError, reject, todayAt } from './validation.mjs';

const root = fileURLToPath(new URL('../public', import.meta.url));
const pdfRuntime = fileURLToPath(new URL('../node_modules/pdfjs-dist/', import.meta.url));
const ocrRuntime = fileURLToPath(new URL('../public/ocr-runtime/v2/', import.meta.url));
const scanner = fileURLToPath(new URL('../node_modules/@zxing/browser/umd/zxing-browser.min.js', import.meta.url));
export async function createApp(config = process.env) {
  const production = config.NODE_ENV === 'production';
  const timeZone = config.STORE_TIME_ZONE || 'Asia/Karachi';
  todayAt(timeZone);
  if (production && (!config.APP_ORIGIN || !config.APP_ORIGIN.startsWith('https://') || new URL(config.APP_ORIGIN).origin !== config.APP_ORIGIN)) {
    throw new Error('APP_ORIGIN must be the HTTPS origin in production, without a trailing slash.');
  }
  const db = await openDatabase(config);
  try {
    await provisionOwner(db, config);
    await removeDemoStores(db);
    await seedDemoMart(db, timeZone, hashPassword);
    await removeExpiredPublicDemos(db, Math.floor(Date.now() / 1000));
  }
  catch (error) { await db.close(); throw error; }
  const app = express();
  app.disable('x-powered-by');
  if (production) app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin', 'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    });
    if (production) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  const api = express.Router();
  app.use('/api', api);
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const expected = config.APP_ORIGIN || req.protocol + '://' + req.get('host');
      if (req.get('sec-fetch-site') === 'cross-site' || (req.get('origin') && req.get('origin') !== expected)) reject(403, 'Request origin is invalid.');
      if (!req.is('application/json')) reject(415, 'This endpoint accepts JSON.');
    }
    next();
  });
  const regularBody = express.json({ limit: '730kb' });
  const receiptBody = express.json({ limit: '2800kb' });
  api.use((req, res, next) => {
    const parser = req.method === 'POST' && req.path === '/subscription/receipts' ? receiptBody : regularBody;
    parser(req, res, next);
  });
  api.use((req, _res, next) => { req.body ??= {}; next(); });
  const auth = authFor(db, config);
  app.get('/healthz', async (_req, res) => {
    await db.one('SELECT 1 AS ready');
    res.set('Cache-Control', 'no-store').json({ ok: true });
  });
  api.post('/login', auth.signIn);
  api.post('/demo/start', auth.startPublicDemo);
  api.post('/logout', auth.signOut);
  api.use(auth.session);
  api.get('/session', (req, res) => res.json(req.user));
  api.post('/password', auth.changePassword);
  api.use((req, _res, next) => {
    if (req.user.must_change) reject(403, 'Change your temporary password to continue.');
    next();
  });
  api.post('/platform/demo', (req, res) => auth.startDemo(req, res));
  api.post('/demo/return', auth.returnFromDemo);
  administration(api, db);
  subscriptionReceipts(api, db);
  api.use((req, _res, next) => {
    if (req.user.role === 'platform') reject(403, 'Open the platform administration panel.');
    if (req.user.store_locked) reject(423, 'This store’s subscription needs renewal.');
    next();
  });
  documents(api, db);
  quotations(api, db);
  retail(api, db, timeZone);
  reportRoutes(api, db, timeZone);
  printing(api, db, timeZone);
  inventoryAndFinance(api, db, timeZone);
  api.use((_req, _res) => reject(404, 'This endpoint does not exist.'));
  app.get('/runtime/store_core_bg.wasm', (_req, res) => res.type('application/wasm').sendFile(root + '/wasm/store_core_bg.wasm', { maxAge: '5m' }));
  const ocrPrefix = '/runtime/invoice-ocr/v2';
  const compressedOcrFiles = [
    ['assets/worker.js', 'text/javascript'],
    ['ort-wasm-simd-threaded.wasm', 'application/wasm'],
    ['ort-wasm-simd-threaded.jsep.wasm', 'application/wasm']
  ];
  for (const [name, type] of compressedOcrFiles) {
    app.get(ocrPrefix + '/' + name, (req, res) => {
      res.vary('Accept-Encoding');
      if (name === 'assets/worker.js') {
        // OpenCV generates bindings in its worker. The app document keeps its separate CSP.
        res.set('Content-Security-Policy', "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'self'");
      }
      const compressed = req.acceptsEncodings('br', 'identity') === 'br';
      if (compressed) res.set('Content-Encoding', 'br');
      res.type(type).sendFile(ocrRuntime + name + (compressed ? '.br' : ''), { maxAge: '1d' });
    });
  }
  app.use(ocrPrefix, express.static(ocrRuntime, { index: false, maxAge: '1d' }));
  const pdfPrefix = '/runtime/invoice-pdf/v1';
  for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    app.get(pdfPrefix + '/' + file, (_req, res) => {
      res.type('text/javascript').sendFile(pdfRuntime + 'build/' + file, { maxAge: '1d' });
    });
  }
  for (const folder of ['cmaps', 'iccs', 'standard_fonts', 'wasm']) {
    app.use(pdfPrefix + '/' + folder, express.static(pdfRuntime + folder, { index: false, maxAge: '1d' }));
  }
  app.get('/fonts/store-urdu.ttf', (_req, res) => res.type('font/ttf').sendFile(fileURLToPath(new URL('./fonts/NotoSansArabic.ttf', import.meta.url)), { maxAge: '7d' }));
  app.get('/vendor/scanner.js', (_req, res) => res.sendFile(scanner, { maxAge: '1d' }));
  app.use(express.static(root, { index: false, maxAge: '5m' }));
  app.get('/demo', (_req, res) => res.redirect(302, '/'));
  app.get(['/', '/app/{*path}'], (_req, res) => res.sendFile(root + '/index.html', { maxAge: 0 }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof AppError) return res.status(error.status).json({ error: error.message });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'This upload is too large.' });
    if (error.code === 'ER_DUP_ENTRY' || (error.code === 'ERR_SQLITE_ERROR' && /UNIQUE constraint/.test(error.message))) {
      return res.status(409).json({ error: 'An item with this email, barcode, SKU, or name already exists.' });
    }
    if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'SQLITE_BUSY'].includes(error.code)) {
      return res.status(409).json({ error: 'The record is busy. Please retry your request.' });
    }
    console.error(req.method, req.path, error.code || error.name);
    return res.status(500).json({ error: 'The request failed. Try again.' });
  });
  return { app, db };
}
