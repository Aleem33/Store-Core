import { randomUUID } from 'node:crypto';
import { hashPassword, requireRole, resetPassword } from './auth.mjs';
import { demoStore, isDemoStore, publicDemoStore } from './demo-accounts.mjs';
import { choice, date, email, field, id, money, normalizePermissions, pageOf, integer, reject, selectRow } from './validation.mjs';

const blankPayment = { bank: '', holder: '', account: '', instructions: '', has_qr: false };
function qrImage(value) {
  if (value === '') return '';
  if (typeof value !== 'string' || value.length > 700_000) reject(400, 'Use a PNG, JPEG or WebP QR image under 500 KB.');
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) reject(400, 'Use a PNG, JPEG or WebP QR image.');
  const bytes = Buffer.from(match[2], 'base64');
  const valid = match[1] === 'png' ? bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
    : match[1] === 'jpeg' ? bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
      : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
  if (!valid || bytes.length > 500_000) reject(400, 'Use a valid QR image under 500 KB.');
  return value;
}
async function payment(db) {
  const row = await db.one("SELECT bank, holder, account, instructions, CASE WHEN qr <> '' THEN 1 ELSE 0 END AS has_qr FROM payment_settings WHERE id = 1");
  return row || blankPayment;
}
export function administration(api, db) {
  api.get('/platform/stores', async (req, res) => {
    requireRole(req, 'platform');
    const page = integer(req.query.page ?? '1', 'Page', 1, 10000);
    const rows = await db.all("SELECT s.*, u.id AS owner_id, u.name AS owner_name, u.email AS owner_email FROM stores s JOIN users u ON u.store_id = s.id AND u.role = 'owner' WHERE s.id NOT IN (?, ?) ORDER BY s.created_at DESC, s.id LIMIT ? OFFSET ?", [demoStore, publicDemoStore, 41, (page - 1) * 40]);
    res.json(pageOf(rows, page, 40));
  });
  api.post('/platform/stores', async (req, res) => {
    requireRole(req, 'platform');
    const body = req.body;
    const storeId = randomUUID();
    const login = email(body.email);
    const name = field(body.name, 'Store name');
    const owner = field(body.owner_name, 'Owner name');
    const hash = await hashPassword(body.password);
    const expiry = date(body.expiry, 'Expiry date');
    const due = money(body.due, 'Amount due', true);
    await db.transaction(async tx => {
      await tx.run('INSERT INTO stores VALUES (?, ?, ?, ?, ?, ?)', [storeId, name, expiry, due, 'active', new Date().toISOString()]);
      await tx.run('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [randomUUID(), storeId, login, owner, 'owner', '[]', hash, 1, 1]);
      await tx.run('INSERT INTO accounts VALUES (?, ?, ?, ?, ?)', [randomUUID(), storeId, 'Cash in hand', 'cash', 0]);
    });
    res.status(201).json({ id: storeId });
  });
  api.put('/platform/stores/:id', async (req, res) => {
    requireRole(req, 'platform');
    const storeId = id(req.params.id);
    if (isDemoStore(storeId)) reject(403, 'Demo subscriptions are managed by Store Core.');
    const body = req.body;
    const name = field(body.name, 'Store name');
    const expiry = date(body.expiry, 'Expiry date');
    const due = money(body.due, 'Amount due', true);
    const status = choice(body.status, ['active', 'suspended'], 'Subscription status');
    await db.transaction(async tx => {
      selectRow(await tx.one('SELECT id FROM stores WHERE id = ?' + tx.lock, [storeId]), 'Store');
      await tx.run('UPDATE stores SET name = ?, expiry = ?, due_cents = ?, status = ? WHERE id = ?', [name, expiry, due, status, storeId]);
    });
    res.json({ ok: true });
  });
  api.post('/platform/stores/:id/reset', async (req, res) => {
    requireRole(req, 'platform');
    const storeId = id(req.params.id);
    if (isDemoStore(storeId)) reject(403, 'Demo sign-in is managed by Store Core.');
    const hash = await hashPassword(req.body.password);
    await db.transaction(async tx => {
      const owner = selectRow(await tx.one("SELECT id FROM users WHERE store_id = ? AND role = 'owner'" + tx.lock, [storeId]), 'Store owner');
      await resetPassword(tx, owner.id, hash);
    });
    res.json({ ok: true });
  });
  api.get('/platform/payment', async (req, res) => {
    requireRole(req, 'platform');
    res.json(await payment(db));
  });
  api.put('/platform/payment', async (req, res) => {
    requireRole(req, 'platform');
    const body = req.body;
    const values = [field(body.bank, 'Bank', 150, false), field(body.holder, 'Account holder', 150, false),
      field(body.account, 'Account number or IBAN', 100, false), field(body.instructions, 'Instructions', 500, false)];
    const newQr = Object.hasOwn(body, 'qr') ? qrImage(body.qr) : null;
    await db.transaction(async tx => {
      const prior = await tx.one('SELECT id FROM payment_settings WHERE id = 1' + tx.lock);
      if (!prior) await tx.run('INSERT INTO payment_settings VALUES (1, ?, ?, ?, ?, ?)', [...values, newQr || '']);
      else await tx.run('UPDATE payment_settings SET bank = ?, holder = ?, account = ?, instructions = ?, qr = COALESCE(?, qr) WHERE id = 1', [...values, newQr]);
    });
    res.json({ ok: true });
  });
  api.get('/subscription', async (req, res) => {
    requireRole(req, 'owner');
    if (req.user.demo_store) reject(403, 'Live payment details are unavailable in the demo store.');
    res.json({ ...req.user.subscription, ...await payment(db) });
  });
  api.get('/payment-qr', async (req, res) => {
    if (req.user.demo_store || !['owner', 'platform'].includes(req.user.role)) reject(403, 'You do not have access to payment details.');
    const row = await db.one('SELECT qr FROM payment_settings WHERE id = 1');
    if (!row?.qr) reject(404, 'Payment QR has not been set.');
    const separator = row.qr.indexOf(',');
    res.type(row.qr.slice(5, row.qr.indexOf(';'))).send(Buffer.from(row.qr.slice(separator + 1), 'base64'));
  });
  api.get('/staff', async (req, res) => {
    requireRole(req, 'owner');
    const page = integer(req.query.page ?? '1', 'Page', 1, 10000);
    const rows = await db.all("SELECT id, name, email, enabled, permissions FROM users WHERE store_id = ? AND role = 'staff' ORDER BY name, id LIMIT ? OFFSET ?", [req.user.store_id, 41, (page - 1) * 40]);
    res.json(pageOf(rows.map(row => ({ ...row, permissions: JSON.parse(row.permissions) })), page, 40));
  });
  api.post('/staff', async (req, res) => {
    requireRole(req, 'owner');
    const body = req.body;
    const login = email(body.email);
    const name = field(body.name, 'Staff name');
    const allowed = normalizePermissions(body.permissions);
    const hash = await hashPassword(body.password);
    const staffId = randomUUID();
    await db.run('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [staffId, req.user.store_id, login, name, 'staff', JSON.stringify(allowed), hash, 1, 1]);
    res.status(201).json({ id: staffId });
  });
  api.put('/staff/:id', async (req, res) => {
    requireRole(req, 'owner');
    const staffId = id(req.params.id);
    const name = field(req.body.name, 'Staff name');
    const login = email(req.body.email);
    const allowed = normalizePermissions(req.body.permissions);
    const enabled = Boolean(req.body.enabled);
    await db.transaction(async tx => {
      selectRow(await tx.one("SELECT id FROM users WHERE id = ? AND store_id = ? AND role = 'staff'" + tx.lock, [staffId, req.user.store_id]), 'Staff member');
      await tx.run('UPDATE users SET name = ?, email = ?, permissions = ?, enabled = ? WHERE id = ?',
        [name, login, JSON.stringify(allowed), Number(enabled), staffId]);
      if (!enabled) await tx.run('DELETE FROM sessions WHERE user_id = ?', [staffId]);
    });
    res.json({ ok: true });
  });
  api.post('/staff/:id/reset', async (req, res) => {
    requireRole(req, 'owner');
    const staffId = id(req.params.id);
    const hash = await hashPassword(req.body.password);
    await db.transaction(async tx => {
      selectRow(await tx.one("SELECT id FROM users WHERE id = ? AND store_id = ? AND role = 'staff'" + tx.lock, [staffId, req.user.store_id]), 'Staff member');
      await resetPassword(tx, staffId, hash);
    });
    res.json({ ok: true });
  });
}
