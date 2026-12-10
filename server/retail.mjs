import { randomBytes, randomUUID } from 'node:crypto';
import { requireAccess, requireRole } from './auth.mjs';
import { dayStart, shiftDate } from './cash-days.mjs';
import { findCustomer } from './selling.mjs';
import { receiptPreferences, saveReceiptPreferences } from './receipt-preferences.mjs';
import { ledger, mutateStore, now } from './store.mjs';
import { date, email, field, id, integer, money, pageOf, reject, selectRow } from './validation.mjs';

const pageSize = 40;
const pageNumber = req => integer(req.query.page ?? '1', 'Page', 1, 10000);
export async function receiptProfile(db, user) {
  const profile = await db.one('SELECT name, phone, address, footer_1, footer_2, footer_3 FROM receipt_profiles WHERE store_id = ?', [user.store_id]);
  const fallback = { name: user.store_name, phone: '', address: '', footer_1: '', footer_2: '', footer_3: '' };
  return { ...(profile || fallback), ...await receiptPreferences(db, user.store_id) };
}
export async function debtSales(db, store, customer) {
  return db.all("SELECT d.id, d.kind, d.reference, d.total_cents, d.outstanding_cents, d.created_at FROM documents d JOIN document_totals m ON m.document_id = d.id WHERE d.store_id = ? AND m.customer_id = ? AND d.kind = 'sale' AND d.outstanding_cents > 0 ORDER BY d.created_at, d.id", [store, customer]);
}
export async function customerPayment(db, store, payment) {
  const row = selectRow(await db.one('SELECT p.*, c.name AS customer_name, c.phone AS customer_phone, a.name AS account_name FROM customer_payments p JOIN customers c ON p.customer_id = c.id JOIN accounts a ON p.account_id = a.id WHERE p.store_id = ? AND p.id = ?', [store, payment]), 'Payment');
  const items = await db.all('SELECT d.reference, i.amount_cents FROM customer_payment_items i JOIN documents d ON i.document_id = d.id WHERE i.payment_id = ? ORDER BY d.created_at, d.id', [payment]);
  return { ...row, items };
}
export async function closingDetails(db, store, closing) {
  return selectRow(await db.one('SELECT c.*, a.name AS account_name, u.name AS closed_by FROM cash_closings c JOIN accounts a ON a.id = c.account_id JOIN users u ON u.id = c.user_id WHERE c.store_id = ? AND c.id = ?', [store, closing]), 'Cash closing');
}
function customerFields(body) {
  const address = field(body.email, 'Email', 254, false);
  return [field(body.name, 'Customer name'), field(body.phone, 'Phone', 80, false), address ? email(address) : '',
    field(body.address, 'Address', 500, false), field(body.note, 'Note', 500, false)];
}
export function retail(api, db, zone) {
  api.get('/receipt-settings', async (req, res) => {
    requireRole(req, 'owner');
    res.json(await receiptProfile(db, req.user));
  });
  api.put('/receipt-settings', async (req, res) => {
    requireRole(req, 'owner');
    const values = [field(req.body.name, 'Receipt store name'), field(req.body.phone, 'Store phone', 80, false), field(req.body.address, 'Store address', 500, false)];
    for (const number of [1, 2, 3]) values.push(field(req.body['footer_' + number], 'Footer ' + number, 200, false));
    res.json(await mutateStore(db, req, async (tx, store) => {
      const current = await tx.one('SELECT store_id FROM receipt_profiles WHERE store_id = ?', [store]);
      if (current) {
        await tx.run('UPDATE receipt_profiles SET name = ?, phone = ?, address = ?, footer_1 = ?, footer_2 = ?, footer_3 = ? WHERE store_id = ?', [...values, store]);
      } else {
        await tx.run('INSERT INTO receipt_profiles VALUES (?, ?, ?, ?, ?, ?, ?)', [store, ...values]);
      }
      await saveReceiptPreferences(tx, store, req.body);
      return { ok: true, ...await receiptPreferences(tx, store) };
    }));
  });
  api.get('/customers', async (req, res) => {
    requireAccess(req, 'pos', 'sales', 'finance');
    const lookup = req.query.lookup === '1';
    if (!lookup) requireAccess(req, 'sales', 'finance');
    const page = pageNumber(req);
    const query = field(req.query.q, 'Search', 100, false).toLowerCase();
    const match = '%' + query.replace(/[!%_]/g, item => '!' + item) + '%';
    const filtered = " WHERE c.store_id = ? AND (LOWER(c.name) LIKE ? ESCAPE '!' OR LOWER(c.phone) LIKE ? ESCAPE '!' OR LOWER(c.email) LIKE ? ESCAPE '!')";
    const amount = "COALESCE((SELECT SUM(d.outstanding_cents) FROM document_totals m JOIN documents d ON d.id = m.document_id WHERE m.customer_id = c.id AND d.store_id = c.store_id AND d.kind = 'sale' AND d.outstanding_cents > 0), 0)";
    const columns = lookup ? 'c.id, c.name, c.phone' : 'c.*, ' + amount + ' AS debt_cents';
    const filter = !lookup && req.query.debt === '1' ? ' AND ' + amount + ' > 0' : '';
    const records = await db.all('SELECT ' + columns + ' FROM customers c' + filtered + filter + ' ORDER BY c.name, c.id LIMIT ? OFFSET ?',
      [req.user.store_id, match, match, match, pageSize + 1, (page - 1) * pageSize]);
    res.json(pageOf(records, page, pageSize));
  });
  api.post('/customers', async (req, res) => {
    requireAccess(req, 'pos', 'sales', 'finance');
    const values = customerFields(req.body);
    res.status(201).json(await mutateStore(db, req, async (tx, store) => {
      const customer = randomUUID();
      await tx.run('INSERT INTO customers VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [customer, store, ...values, now()]);
      return { id: customer, name: values[0], phone: values[1] };
    }));
  });
  api.put('/customers/:id', async (req, res) => {
    requireAccess(req, 'sales', 'finance');
    const customer = id(req.params.id);
    const values = customerFields(req.body);
    res.json(await mutateStore(db, req, async (tx, store) => {
      await findCustomer(tx, store, customer);
      await tx.run('UPDATE customers SET name = ?, phone = ?, email = ?, address = ?, note = ? WHERE id = ? AND store_id = ?', [...values, customer, store]);
      return { ok: true };
    }));
  });
  api.get('/customers/:id', async (req, res) => {
    requireAccess(req, 'sales', 'finance');
    const store = req.user.store_id;
    const customer = await findCustomer(db, store, id(req.params.id));
    const page = pageNumber(req);
    const invoices = await debtSales(db, store, customer.id);
    const payments = await db.all('SELECT p.*, a.name AS account_name FROM customer_payments p JOIN accounts a ON a.id = p.account_id WHERE p.store_id = ? AND p.customer_id = ? ORDER BY p.created_at DESC, p.id LIMIT ? OFFSET ?',
      [store, customer.id, pageSize + 1, (page - 1) * pageSize]);
    res.json({ ...customer, invoices, payments: pageOf(payments, page, pageSize), debt_cents: invoices.reduce((sum, item) => sum + Number(item.outstanding_cents), 0) });
  });
  api.post('/customers/:id/payments', async (req, res) => {
    requireAccess(req, 'finance');
    const customer = id(req.params.id);
    const account = id(req.body.account_id, 'Payment account');
    const amount = money(req.body.amount);
    if (amount <= 0) reject(400, 'Enter a payment greater than zero.');
    const note = field(req.body.note, 'Note', 200, false);
    res.status(201).json(await mutateStore(db, req, async (tx, store) => {
      await findCustomer(tx, store, customer);
      const invoices = await debtSales(tx, store, customer);
      if (amount > invoices.reduce((sum, row) => sum + Number(row.outstanding_cents), 0)) reject(409, 'Payment exceeds the customer’s outstanding debt.');
      const payment = randomUUID();
      const reference = 'CP-' + randomBytes(6).toString('hex').toUpperCase();
      await tx.run('INSERT INTO customer_payments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [payment, store, customer, account, reference, amount, note, now(), req.user.id]);
      let remaining = amount;
      for (const invoice of invoices) {
        const applied = Math.min(remaining, Number(invoice.outstanding_cents));
        await tx.run('UPDATE documents SET outstanding_cents = outstanding_cents - ? WHERE id = ? AND store_id = ?', [applied, invoice.id, store]);
        await tx.run('INSERT INTO customer_payment_items VALUES (?, ?, ?)', [payment, invoice.id, applied]);
        remaining -= applied;
        if (!remaining) break;
      }
      await ledger(tx, store, account, amount, 'customer_payment', reference, null, req.user.id);
      return { id: payment, reference };
    }));
  });
  api.get('/cash-closings', async (req, res) => {
    requireAccess(req, 'finance');
    const page = pageNumber(req);
    const rows = await db.all('SELECT c.*, a.name AS account_name FROM cash_closings c JOIN accounts a ON a.id = c.account_id WHERE c.store_id = ? ORDER BY c.business_date DESC, c.created_at DESC, c.id LIMIT ? OFFSET ?', [req.user.store_id, pageSize + 1, (page - 1) * pageSize]);
    res.json(pageOf(rows, page, pageSize));
  });
  api.post('/cash-closings', async (req, res) => {
    requireAccess(req, 'finance');
    const account = id(req.body.account_id, 'Cash account');
    const counted = money(req.body.counted, 'Counted cash');
    const day = date(req.body.business_date, 'Business date');
    if (day > req.user.today) reject(400, 'Cash closing cannot be in the future.');
    const note = field(req.body.note, 'Note', 200, false);
    const start = dayStart(day, zone);
    const end = dayStart(shiftDate(day, 1), zone);
    res.status(201).json(await mutateStore(db, req, async (tx, store) => {
      selectRow(await tx.one("SELECT id FROM accounts WHERE store_id = ? AND id = ? AND kind = 'cash'", [store, account]), 'Cash account');
      if (await tx.one('SELECT id FROM cash_closings WHERE store_id = ? AND account_id = ? AND business_date = ?', [store, account, day])) {
        reject(409, 'This cash account already has a closing for that date.');
      }
      const opening = Number((await tx.one('SELECT COALESCE(SUM(amount_cents), 0) AS amount FROM ledger WHERE store_id = ? AND account_id = ? AND created_at < ?', [store, account, start])).amount);
      const movement = await tx.one('SELECT COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END), 0) AS incoming, COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0) AS outgoing FROM ledger WHERE store_id = ? AND account_id = ? AND created_at >= ? AND created_at < ?', [store, account, start, end]);
      const incoming = Number(movement.incoming);
      const outgoing = Number(movement.outgoing);
      const expected = opening + incoming - outgoing;
      const closing = randomUUID();
      await tx.run('INSERT INTO cash_closings VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [closing, store, account, day, opening, incoming, outgoing, expected, counted, note, now(), req.user.id]);
      return { id: closing, expected_cents: expected, counted_cents: counted, variance_cents: counted - expected };
    }));
  });
}
