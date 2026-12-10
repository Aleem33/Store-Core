import { randomUUID } from 'node:crypto';
import { requireRole } from './auth.mjs';
import { decodeUpload, receiptLimit } from './uploads.mjs';
import { choice, field, id, integer, pageOf, reject, selectRow } from './validation.mjs';

const columns = 'r.id, r.store_id, r.billing_month, r.status, r.submitted_at, r.reviewed_at, r.review_note';
function billingMonth(value) {
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) reject(400, 'Select a billing month.');
  return value;
}

export function subscriptionReceipts(api, db) {
  api.get('/subscription/receipts', async (req, res) => {
    requireRole(req, 'owner');
    if (req.user.demo_store) reject(403, 'Subscription payments are unavailable in the demo.');
    const page = integer(req.query.page ?? 1, 'Page', 1, 10000);
    const records = await db.all('SELECT ' + columns + ' FROM subscription_receipts r WHERE r.store_id = ? ORDER BY r.billing_month DESC LIMIT ? OFFSET ?',
      [req.user.store_id, 41, (page - 1) * 40]);
    res.json(pageOf(records, page, 40));
  });
  api.post('/subscription/receipts', async (req, res) => {
    requireRole(req, 'owner');
    if (req.user.demo_store) reject(403, 'Subscription payments are unavailable in the demo.');
    const month = billingMonth(req.body.billing_month);
    const upload = decodeUpload(req.body.receipt, { pdf: true, limit: receiptLimit });
    const store = req.user.store_id;
    const saved = await db.transaction(async tx => {
      selectRow(await tx.one('SELECT id FROM stores WHERE id = ?' + tx.lock, [store]), 'Store');
      const active = await tx.one('SELECT id FROM users WHERE id = ? AND store_id = ? AND enabled = 1', [req.user.id, store]);
      if (!active) reject(403, 'Sign in again to continue.');
      const old = await tx.one('SELECT id, status FROM subscription_receipts WHERE store_id = ? AND billing_month = ?' + tx.lock, [store, month]);
      if (old?.status === 'confirmed') reject(409, 'Payment for this month has already been confirmed.');
      const receiptId = randomUUID();
      const submitted = new Date().toISOString();
      if (old) await tx.run('DELETE FROM subscription_receipts WHERE id = ? AND store_id = ?', [old.id, store]);
      await tx.run('INSERT INTO subscription_receipts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [receiptId, store, month, 'submitted', upload.type, upload.bytes.toString('base64'), submitted, null, null, '']);
      return { id: receiptId, billing_month: month, status: 'submitted', submitted_at: submitted };
    });
    res.status(201).json(saved);
  });
  api.get('/platform/payment-receipts', async (req, res) => {
    requireRole(req, 'platform');
    const page = integer(req.query.page ?? 1, 'Page', 1, 10000);
    const args = [];
    const clauses = [];
    if (req.query.month) { clauses.push('r.billing_month = ?'); args.push(billingMonth(req.query.month)); }
    if (req.query.status) { clauses.push('r.status = ?'); args.push(choice(req.query.status, ['submitted', 'confirmed', 'rejected'], 'Status')); }
    const filter = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
    const records = await db.all('SELECT ' + columns + ', s.name AS store_name FROM subscription_receipts r JOIN stores s ON s.id = r.store_id'
      + filter + " ORDER BY CASE WHEN r.status = 'submitted' THEN 0 ELSE 1 END, r.submitted_at DESC, r.id LIMIT ? OFFSET ?", [...args, 41, (page - 1) * 40]);
    res.json(pageOf(records, page, 40));
  });
  api.put('/platform/payment-receipts/:id', async (req, res) => {
    requireRole(req, 'platform');
    const receipt = id(req.params.id, 'Receipt');
    const status = choice(req.body.status, ['confirmed', 'rejected'], 'Review status');
    const note = field(req.body.review_note, 'Review note', 300, false);
    await db.transaction(async tx => {
      const row = selectRow(await tx.one('SELECT status FROM subscription_receipts WHERE id = ?' + tx.lock, [receipt]), 'Receipt');
      if (row.status !== 'submitted' && row.status !== status) reject(409, 'This receipt has already been reviewed.');
      if (row.status === 'submitted') await tx.run('UPDATE subscription_receipts SET status = ?, reviewed_at = ?, reviewed_by = ?, review_note = ? WHERE id = ?',
        [status, new Date().toISOString(), req.user.id, note, receipt]);
    });
    res.json({ ok: true });
  });
  api.get('/subscription/receipts/:id/file', async (req, res) => {
    if (!['owner', 'platform'].includes(req.user.role)) reject(403, 'You do not have access to payment receipts.');
    const receipt = id(req.params.id, 'Receipt');
    const ownStore = req.user.role === 'owner';
    const row = selectRow(await db.one('SELECT billing_month, mime_type, file_base64 FROM subscription_receipts WHERE id = ?' + (ownStore ? ' AND store_id = ?' : ''),
      ownStore ? [receipt, req.user.store_id] : [receipt]), 'Receipt');
    const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' }[row.mime_type];
    res.type(row.mime_type).set('Content-Disposition', 'inline; filename="payment-receipt-' + row.billing_month + '.' + extension + '"')
      .send(Buffer.from(row.file_base64, 'base64'));
  });
}
