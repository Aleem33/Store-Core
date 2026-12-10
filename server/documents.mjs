import { randomBytes, randomUUID } from 'node:crypto';
import { requireAccess } from './auth.mjs';
import { balance, ledger, mutateStore, now } from './store.mjs';
import { choice, date, field, id, integer, money, pageOf, reject, selectRow } from './validation.mjs';

const kinds = ['sale', 'sale_return', 'purchase', 'purchase_return'];
const labels = { sale: 'SALE', sale_return: 'SR', purchase: 'PUR', purchase_return: 'PR' };
const permission = kind => kind.startsWith('sale') ? 'sales' : 'purchases';
const size = 40;
function makeReference(kind) {
  return labels[kind] + '-' + randomBytes(6).toString('hex').toUpperCase();
}
function lines(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100) reject(400, 'Add between 1 and 100 items.');
  if (value.some(item => !item || typeof item !== 'object')) reject(400, 'An item is invalid.');
  return value;
}
function unique(items, key) {
  if (new Set(items.map(item => item[key])).size !== items.length) reject(400, 'Add each line once.');
  return items;
}
function total(lines) {
  const value = lines.reduce((sum, line) => sum + line.quantity * line.unit, 0);
  if (!Number.isSafeInteger(value) || value > 999_999_999_99) reject(400, 'Document total exceeds supported limits.');
  return value;
}
async function fetchDoc(tx, store, documentId) {
  return selectRow(await tx.one('SELECT * FROM documents WHERE id = ? AND store_id = ?', [documentId, store]), 'Document');
}
async function recordDoc(tx, data) {
  const document = randomUUID();
  const reference = makeReference(data.kind);
  await tx.run('INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
    document, data.store, reference, data.kind, data.contact, data.total, data.outstanding,
    data.account, data.source, now(), data.user
  ]);
  for (const line of data.lines) {
    await tx.run('INSERT INTO document_lines VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)', [
      randomUUID(), document, line.batch, line.product, line.name, line.quantity, line.unit, line.source || null
    ]);
  }
  return { id: document, reference, total_cents: data.total };
}
async function availableProduct(tx, store, product) {
  return selectRow(await tx.one('SELECT * FROM products WHERE id = ? AND store_id = ? AND enabled = 1', [product, store]), 'Active product');
}
function changed(data) { return { ...data, remaining: data.quantity - data.returned }; }
export function documents(api, db) {
  api.get('/documents', async (req, res) => {
    const kind = choice(req.query.kind, kinds, 'Document type');
    requireAccess(req, permission(kind));
    const page = integer(req.query.page ?? '1', 'Page', 1, 10000);
    const query = field(req.query.q, 'Search', 100, false).toLowerCase();
    const values = [req.user.store_id, kind];
    let filter = '';
    if (query) {
      const match = '%' + query.replace(/[!%_]/g, item => '!' + item) + '%';
      filter = " AND (LOWER(d.reference) LIKE ? ESCAPE '!' OR LOWER(d.contact) LIKE ? ESCAPE '!')";
      values.push(match, match);
    }
    const rows = await db.all('SELECT d.*, a.name AS account_name FROM documents d LEFT JOIN accounts a ON a.id = d.account_id WHERE d.store_id = ? AND d.kind = ?' + filter + ' ORDER BY d.created_at DESC, d.id LIMIT ? OFFSET ?', [...values, size + 1, (page - 1) * size]);
    res.json(pageOf(rows, page, size));
  });
  api.get('/documents/:id', async (req, res) => {
    const documentId = id(req.params.id);
    const document = await fetchDoc(db, req.user.store_id, documentId);
    if (document.kind === 'sale' && document.user_id === req.user.id) requireAccess(req, 'pos', 'sales');
    else requireAccess(req, permission(document.kind));
    const items = await db.all('SELECT l.*, b.lot, b.available AS batch_available FROM document_lines l JOIN batches b ON l.batch_id = b.id WHERE l.document_id = ? ORDER BY l.product_name, b.received, l.id', [documentId]);
    res.json({ ...document, items: items.map(changed) });
  });
  api.post('/sales', async (req, res) => {
    requireAccess(req, 'pos');
    const body = req.body;
    const input = unique(lines(body.items).map(item => ({
      product: id(item.product_id, 'Product'), quantity: integer(item.quantity, 'Quantity', 1)
    })), 'product');
    const account = id(body.account_id, 'Payment account');
    const contact = field(body.contact, 'Customer', 150, false) || 'Walk-in customer';
    res.status(201).json(await mutateStore(db, req, async (tx, store) => {
      await balance(tx, store, account);
      const allocated = [];
      for (const item of input) {
        const product = await availableProduct(tx, store, item.product);
        const batches = await tx.all('SELECT id, available FROM batches WHERE store_id = ? AND product_id = ? AND available > 0 AND (expiry IS NULL OR expiry >= ?) ORDER BY CASE WHEN expiry IS NULL THEN 1 ELSE 0 END, expiry, received, id',
          [store, item.product, req.user.today]);
        let remaining = item.quantity;
        for (const batch of batches) {
          const filled = Math.min(remaining, batch.available);
          await tx.run('UPDATE batches SET available = available - ? WHERE id = ?', [filled, batch.id]);
          allocated.push({ batch: batch.id, product: item.product, name: product.name, unit: Number(product.price_cents), quantity: filled });
          remaining -= filled;
          if (!remaining) break;
        }
        if (remaining) reject(409, 'There is not enough sellable stock for ' + product.name + '.');
      }
      const amount = total(allocated);
      const document = await recordDoc(tx, { kind: 'sale', store, contact, total: amount, outstanding: 0, account, source: null, user: req.user.id, lines: allocated });
      await ledger(tx, store, account, amount, 'sale', document.reference, document.id, req.user.id);
      return document;
    }));
  });
  api.post('/purchases', async (req, res) => {
    requireAccess(req, 'purchases');
    const body = req.body;
    const input = lines(body.items).map(item => ({
      product: id(item.product_id, 'Product'), quantity: integer(item.quantity, 'Quantity', 1),
      unit: money(item.unit_cost, 'Unit cost'), lot: field(item.lot, 'Batch or lot number', 100),
      expiry: date(item.expiry, 'Batch expiry', false)
    }));
    const amount = total(input);
    const contact = field(body.contact, 'Supplier');
    const account = body.account_id ? id(body.account_id, 'Payment account') : null;
    res.status(201).json(await mutateStore(db, req, async (tx, store) => {
      if (account) await balance(tx, store, account);
      for (const item of input) {
        const product = await availableProduct(tx, store, item.product);
        item.batch = randomUUID();
        item.name = product.name;
        await tx.run('INSERT INTO batches VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [item.batch, store, item.product, item.lot, item.expiry, item.unit, item.quantity, now()]);
      }
      const document = await recordDoc(tx, { kind: 'purchase', store, contact, total: amount, outstanding: account ? 0 : amount, account, source: null, user: req.user.id, lines: input });
      if (account) await ledger(tx, store, account, -amount, 'purchase', document.reference, document.id, req.user.id);
      return document;
    }));
  });
  api.post('/documents/:id/return', async (req, res) => {
    const source = id(req.params.id);
    const request = unique(lines(req.body.items).map(item => ({
      line: id(item.line_id, 'Original document line'), quantity: integer(item.quantity, 'Return quantity', 1)
    })), 'line');
    res.status(201).json(await mutateStore(db, req, async (tx, store) => {
      const original = await fetchDoc(tx, store, source);
      const kind = choice(original.kind, ['sale', 'purchase'], 'Original document type');
      requireAccess(req, permission(kind));
      const allocations = [];
      for (const item of request) {
        const row = selectRow(await tx.one('SELECT l.*, b.available FROM document_lines l JOIN batches b ON b.id = l.batch_id AND b.store_id = ? WHERE l.id = ? AND l.document_id = ?', [store, item.line, source]), 'Original line');
        if (item.quantity > row.quantity - row.returned) reject(409, 'Return quantity exceeds the remaining quantity on the original document.');
        if (kind === 'purchase' && item.quantity > row.available) reject(409, 'This batch no longer has enough stock to return.');
        if (kind === 'sale') {
          await tx.run('UPDATE batches SET available = available + ? WHERE id = ?', [item.quantity, row.batch_id]);
        } else {
          await tx.run('UPDATE batches SET available = available - ? WHERE id = ?', [item.quantity, row.batch_id]);
        }
        await tx.run('UPDATE document_lines SET returned = returned + ? WHERE id = ?', [item.quantity, item.line]);
        allocations.push({ batch: row.batch_id, product: row.product_id, name: row.product_name, unit: Number(row.unit_cents), quantity: item.quantity, source: item.line });
      }
      const amount = total(allocations);
      const credit = kind === 'purchase' ? Math.min(amount, Number(original.outstanding_cents)) : 0;
      const cash = amount - credit;
      const account = cash ? (original.account_id || id(req.body.account_id, 'Refund account')) : null;
      const document = await recordDoc(tx, { kind: kind + '_return', store, contact: original.contact, total: amount, outstanding: 0,
        account, source, user: req.user.id, lines: allocations });
      if (credit) await tx.run('UPDATE documents SET outstanding_cents = outstanding_cents - ? WHERE id = ?', [credit, source]);
      if (account) await ledger(tx, store, account, kind === 'sale' ? -cash : cash, kind + '_return', document.reference, document.id, req.user.id);
      return document;
    }));
  });
  api.post('/documents/:id/pay', async (req, res) => {
    requireAccess(req, 'purchases');
    const documentId = id(req.params.id);
    const account = id(req.body.account_id, 'Payment account');
    const amount = money(req.body.amount);
    if (!amount) reject(400, 'Payment must be greater than zero.');
    res.json(await mutateStore(db, req, async (tx, store) => {
      const purchase = await fetchDoc(tx, store, documentId);
      if (purchase.kind !== 'purchase' || amount > Number(purchase.outstanding_cents)) reject(409, 'Payment exceeds the outstanding amount.');
      await ledger(tx, store, account, -amount, 'supplier_payment', purchase.reference, documentId, req.user.id);
      await tx.run('UPDATE documents SET outstanding_cents = outstanding_cents - ? WHERE id = ?', [amount, documentId]);
      return { ok: true };
    }));
  });
}
