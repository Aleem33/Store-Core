import { randomUUID } from 'node:crypto';
import { saveBatchPrice } from './batch-prices.mjs';
import { requireAccess } from './auth.mjs';
import { choice, date, field, id, integer, money, pageOf, reject, selectRow, todayAt } from './validation.mjs';

export const now = () => new Date().toISOString();
export const activeStore = (store, today) => store.status === 'active' && store.expiry >= today;
const maxBalance = 9_000_000_000_000_000;
const page = req => integer(req.query.page ?? '1', 'Page', 1, 10000);
const size = 40;
const stockSql = "COALESCE((SELECT SUM(b.available) FROM batches b WHERE b.store_id = p.store_id AND b.product_id = p.id AND (b.expiry IS NULL OR b.expiry >= ?)), 0)";
export function mutateStore(db, req, operation) {
  return db.transaction(async tx => {
    const store = selectRow(await tx.one('SELECT id, status, expiry FROM stores WHERE id = ?' + tx.lock, [req.user.store_id]), 'Store');
    if (!activeStore(store, req.user.today)) reject(423, 'This store’s subscription needs renewal.');
    const user = await tx.one('SELECT enabled, permissions, must_change FROM users WHERE id = ?', [req.user.id]);
    if (!user?.enabled || user.must_change) reject(403, 'Sign in again to continue.');
    if (req.user.role === 'staff' && user.permissions !== JSON.stringify(req.user.permissions)) reject(403, 'Your permissions changed. Try again.');
    const token = selectRow(await tx.one('SELECT token_hash FROM sessions WHERE token_hash = ? AND user_id = ? AND expires > ?',
      [req.tokenHash, req.user.id, Math.floor(Date.now() / 1000)]), 'Session');
    const key = req.get('Idempotency-Key');
    if (!key) return operation(tx, store.id);
    const requestId = id(key, 'Request ID');
    const route = req.method + ' ' + req.path;
    const prior = await tx.one('SELECT route, response FROM mutation_receipts WHERE store_id = ? AND user_id = ? AND request_id = ?',
      [store.id, req.user.id, requestId]);
    if (prior) {
      if (prior.route !== route) reject(409, 'This request ID was already used.');
      return JSON.parse(prior.response);
    }
    const result = await operation(tx, store.id);
    await tx.run('INSERT INTO mutation_receipts VALUES (?, ?, ?, ?, ?)', [store.id, req.user.id, requestId, route, JSON.stringify(result)]);
    return result;
  });
}
export async function balance(tx, storeId, accountId) {
  return selectRow(await tx.one('SELECT id, name, balance_cents FROM accounts WHERE store_id = ? AND id = ?', [storeId, accountId]), 'Account');
}
export async function ledger(tx, storeId, accountId, amount, kind, note, documentId, userId, createdAt = now()) {
  if (!amount) return;
  const account = await balance(tx, storeId, accountId);
  const next = Number(account.balance_cents) + amount;
  if (next < 0) reject(409, 'Insufficient funds in ' + account.name + '.');
  if (!Number.isSafeInteger(next) || next > maxBalance) reject(400, 'The account balance exceeds supported limits.');
  await tx.run('UPDATE accounts SET balance_cents = ? WHERE id = ?', [next, accountId]);
  const entry = randomUUID();
  await tx.run('INSERT INTO ledger VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [entry, storeId, accountId, amount, kind, note, documentId, createdAt, userId]);
  return entry;
}
function productFields(body) {
  return [
    field(body.name, 'Product name'), field(body.sku, 'SKU', 100, false) || null,
    field(body.barcode, 'Barcode', 100, false) || null, field(body.category, 'Category', 100, false),
    money(body.price, 'Sale price'), integer(body.reorder_level ?? 0, 'Reorder threshold')
  ];
}
export function inventoryAndFinance(api, db, timeZone) {
  api.get('/overview', async (req, res) => {
    const store = req.user.store_id;
    const today = req.user.today;
    const can = permission => req.user.permissions.includes(permission);
    const results = { today };
    if (can('sales') || can('finance')) {
      const first = new Date(Date.now() - 6 * 86400_000);
      const dates = Array.from({ length: 7 }, (_, index) => todayAt(timeZone, new Date(+first + index * 86400_000)));
      const rows = await db.all("SELECT created_at, kind, total_cents FROM documents WHERE store_id = ? AND kind IN ('sale', 'sale_return') AND created_at >= ?", [store, new Date(+first - 86400_000).toISOString()]);
      const totals = Object.fromEntries(dates.map(date => [date, { date, net_cents: 0, sales_count: 0 }]));
      for (const row of rows) {
        const day = totals[todayAt(timeZone, new Date(row.created_at))];
        if (!day) continue;
        day.net_cents += Number(row.total_cents) * (row.kind === 'sale' ? 1 : -1);
        if (row.kind === 'sale') day.sales_count++;
      }
      results.trend = Object.values(totals);
      results.sales = totals[today];
    }
    if (can('inventory')) {
      results.low = await db.all("SELECT p.id, p.name, p.reorder_level, " + stockSql + " AS stock FROM products p WHERE p.store_id = ? AND p.enabled = 1 AND " + stockSql + " <= p.reorder_level ORDER BY stock, p.name LIMIT 8", [today, store, today]);
      results.expiring = await db.all("SELECT b.id, b.lot, b.expiry, b.available, p.name FROM batches b JOIN products p ON p.id = b.product_id WHERE b.store_id = ? AND b.available > 0 AND b.expiry IS NOT NULL AND b.expiry <= ? ORDER BY b.expiry, p.name LIMIT 8",
        [store, todayAt(timeZone, new Date(Date.now() + 30 * 86400_000))]);
    }
    if (can('finance')) {
      results.balances = await db.all('SELECT kind, SUM(balance_cents) AS balance_cents FROM accounts WHERE store_id = ? GROUP BY kind', [store]);
      results.payables = Number((await db.one("SELECT COALESCE(SUM(outstanding_cents), 0) AS amount FROM documents WHERE store_id = ? AND kind = 'purchase'", [store])).amount);
    }
    res.json(results);
  });
  api.get('/products', async (req, res) => {
    const list = page(req);
    const barcode = field(req.query.barcode, 'Barcode', 100, false);
    const query = field(req.query.q, 'Search', 100, false).toLowerCase();
    const all = req.query.all === '1';
    if (all) requireAccess(req, 'inventory');
    else requireAccess(req, 'pos', 'inventory', 'purchases');
    const values = [req.user.today, req.user.store_id];
    let filter = all ? '' : ' AND p.enabled = 1';
    if (barcode) {
      filter += ' AND p.barcode = ?';
      values.push(barcode);
    } else if (query) {
      const match = '%' + query.replace(/[!%_]/g, item => '!' + item) + '%';
      filter += " AND (LOWER(p.name) LIKE ? ESCAPE '!' OR LOWER(p.category) LIKE ? ESCAPE '!' OR LOWER(p.sku) LIKE ? ESCAPE '!' OR LOWER(p.barcode) LIKE ? ESCAPE '!')";
      values.push(match, match, match, match);
    }
    const rows = await db.all('SELECT p.*, ' + stockSql + ' AS stock FROM products p WHERE p.store_id = ?' + filter + ' ORDER BY p.name, p.id LIMIT ? OFFSET ?', [...values, size + 1, (list - 1) * size]);
    res.json(pageOf(rows, list, size));
  });
  api.post('/products', async (req, res) => {
    requireAccess(req, 'inventory');
    const values = productFields(req.body);
    res.status(201).json(await mutateStore(db, req, async (tx, store) => {
      const product = randomUUID();
      await tx.run('INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)', [product, store, ...values]);
      return { id: product };
    }));
  });
  api.put('/products/:id', async (req, res) => {
    requireAccess(req, 'inventory');
    const product = id(req.params.id);
    const values = productFields(req.body);
    res.json(await mutateStore(db, req, async (tx, store) => {
      selectRow(await tx.one('SELECT id FROM products WHERE id = ? AND store_id = ?', [product, store]), 'Product');
      await tx.run('UPDATE products SET name = ?, sku = ?, barcode = ?, category = ?, price_cents = ?, reorder_level = ?, enabled = ? WHERE id = ? AND store_id = ?',
        [...values, Number(Boolean(req.body.enabled)), product, store]);
      return { ok: true };
    }));
  });
  api.get('/batches', async (req, res) => {
    requireAccess(req, 'inventory');
    const list = page(req);
    const productId = req.query.product ? id(req.query.product, 'Product') : null;
    const q = field(req.query.q, 'Search', 100, false).toLowerCase();
    const params = [req.user.store_id];
    let condition = '';
    if (productId) { condition += ' AND b.product_id = ?'; params.push(productId); }
    if (q) {
      const match = '%' + q.replace(/[!%_]/g, item => '!' + item) + '%';
      condition += " AND (LOWER(p.name) LIKE ? ESCAPE '!' OR LOWER(b.lot) LIKE ? ESCAPE '!')";
      params.push(match, match);
    }
    const rows = await db.all('SELECT b.*, p.name AS product_name, COALESCE(bp.sale_cents, p.price_cents) AS sale_cents FROM batches b JOIN products p ON b.product_id = p.id LEFT JOIN batch_prices bp ON bp.batch_id = b.id WHERE b.store_id = ?' + condition + ' ORDER BY b.received DESC, b.id LIMIT ? OFFSET ?', [...params, size + 1, (list - 1) * size]);
    res.json(pageOf(rows, list, size));
  });
  api.get('/batches/:id/events', async (req, res) => {
    requireAccess(req, 'inventory');
    const batch = id(req.params.id);
    const list = page(req);
    const rows = await db.all('SELECT e.*, u.name AS actor FROM stock_events e JOIN users u ON u.id = e.user_id WHERE e.store_id = ? AND e.batch_id = ? ORDER BY e.created_at DESC, e.id LIMIT ? OFFSET ?',
      [req.user.store_id, batch, size + 1, (list - 1) * size]);
    res.json(pageOf(rows, list, size));
  });
  api.put('/batches/:id', async (req, res) => {
    requireAccess(req, 'inventory');
    const batch = id(req.params.id);
    const lot = field(req.body.lot, 'Batch or lot number', 100);
    const expiry = date(req.body.expiry, 'Expiry date', false);
    const sale = req.body.sale_price == null || req.body.sale_price === '' ? null : money(req.body.sale_price, 'Batch sale price');
    const delta = integer(req.body.delta === '' ? 0 : req.body.delta ?? 0, 'Stock adjustment', -1_000_000, 1_000_000);
    const reason = field(req.body.reason, 'Adjustment reason', 200, delta !== 0);
    res.json(await mutateStore(db, req, async (tx, store) => {
      const row = selectRow(await tx.one('SELECT available FROM batches WHERE id = ? AND store_id = ?', [batch, store]), 'Batch');
      const available = row.available + delta;
      if (available < 0 || available > 10_000_000) reject(409, 'This adjustment would put stock outside the supported range.');
      await tx.run('UPDATE batches SET lot = ?, expiry = ?, available = ? WHERE id = ? AND store_id = ?', [lot, expiry, available, batch, store]);
      if (sale != null) await saveBatchPrice(tx, batch, sale);
      if (delta) await tx.run('INSERT INTO stock_events VALUES (?, ?, ?, ?, ?, ?, ?)', [randomUUID(), store, batch, delta, reason, now(), req.user.id]);
      return { ok: true };
    }));
  });
  api.get('/accounts', async (req, res) => {
    requireAccess(req, 'pos', 'purchases', 'sales', 'finance');
    const columns = req.user.permissions.includes('finance') ? '*' : 'id, name, kind';
    res.json(await db.all('SELECT ' + columns + ' FROM accounts WHERE store_id = ? ORDER BY kind DESC, name', [req.user.store_id]));
  });
  api.post('/accounts', async (req, res) => {
    requireAccess(req, 'finance');
    const name = field(req.body.name, 'Account name');
    const kind = choice(req.body.kind, ['cash', 'bank'], 'Account type');
    const opening = money(req.body.opening, 'Opening balance', true);
    res.status(201).json(await mutateStore(db, req, async (tx, store) => {
      const account = randomUUID();
      await tx.run('INSERT INTO accounts VALUES (?, ?, ?, ?, ?)', [account, store, name, kind, 0]);
      await ledger(tx, store, account, opening, 'opening', 'Opening balance', null, req.user.id);
      return { id: account };
    }));
  });
  api.get('/ledger', async (req, res) => {
    requireAccess(req, 'finance');
    const list = page(req);
    const account = req.query.account ? id(req.query.account, 'Account') : null;
    const args = account ? [req.user.store_id, account] : [req.user.store_id];
    const rows = await db.all('SELECT l.*, a.name AS account_name FROM ledger l JOIN accounts a ON a.id = l.account_id WHERE l.store_id = ?' +
      (account ? ' AND l.account_id = ?' : '') + ' ORDER BY l.created_at DESC, l.id LIMIT ? OFFSET ?', [...args, size + 1, (list - 1) * size]);
    res.json(pageOf(rows, list, size));
  });
  api.post('/ledger', async (req, res) => {
    requireAccess(req, 'finance');
    const kind = choice(req.body.kind, ['income', 'expense', 'transfer'], 'Entry type');
    const amount = money(req.body.amount);
    if (!amount) reject(400, 'Amount must be greater than zero.');
    const account = id(req.body.account_id, 'Account');
    const destination = kind === 'transfer' ? id(req.body.destination_id, 'Destination account') : null;
    if (account === destination) reject(400, 'Select two different accounts for a transfer.');
    const note = field(req.body.note, 'Description', 200);
    res.status(201).json(await mutateStore(db, req, async (tx, store) => {
      const entry = await ledger(tx, store, account, kind === 'income' ? amount : -amount, kind, note, null, req.user.id);
      if (destination) await ledger(tx, store, destination, amount, kind, note, null, req.user.id);
      return { ok: true, id: entry };
    }));
  });
}
