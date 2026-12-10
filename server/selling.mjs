import { randomBytes, randomUUID } from 'node:crypto';
import { requireAccess } from './auth.mjs';
import { mutateStore, now } from './store.mjs';
import { choice, date, field, id, integer, money, pageOf, reject, selectRow } from './validation.mjs';

export function readDiscount(value) {
  if (!value) return { mode: 'pkr', value: 0 };
  const mode = choice(value.mode, ['pkr', 'percent'], 'Discount type');
  const cents = money(value.value, 'Discount', true);
  if (mode === 'percent' && cents > 10000) reject(400, 'A percentage discount cannot exceed 100%.');
  return { mode, value: cents };
}
export function readCart(value, useBatches = false) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100) reject(400, 'Add between 1 and 100 items.');
  const items = value.map(item => ({
    product: id(item?.product_id, 'Product'), quantity: integer(item?.quantity, 'Quantity', 1),
    batch: useBatches && item.batch_id ? id(item.batch_id, 'Batch') : null,
    expectedUnit: useBatches && item.unit_cents != null ? integer(item.unit_cents, 'Displayed unit price', 0, 99_999_999_999) : null,
    discount: readDiscount(item.discount)
  }));
  if (useBatches && new Set(items.map(item => item.product + ':' + (item.batch || ''))).size !== items.length) {
    reject(400, 'Combine matching products from the same batch into one line.');
  }
  return items;
}
export function portion(value, count, total) {
  return total ? Number(BigInt(value) * BigInt(count) / BigInt(total)) : 0;
}
function discountAmount(amount, { mode, value }) {
  if (mode === 'percent') return Number((BigInt(amount) * BigInt(value) + 5000n) / 10000n);
  if (value > amount) reject(400, 'A fixed discount cannot exceed its subtotal.');
  return value;
}
export async function priceCart(tx, store, items, billDiscount, allocate) {
  const products = [];
  let subtotal = 0;
  let lineDiscount = 0;
  for (const item of items) {
    const product = selectRow(await tx.one('SELECT id, name, price_cents FROM products WHERE id = ? AND store_id = ? AND enabled = 1', [item.product, store]), 'Active product');
    const unit = Number(product.price_cents);
    const allocations = allocate ? await allocate(item, product) : [];
    const gross = allocate ? allocations.reduce((sum, line) => sum + line.unit * line.quantity, 0) : unit * item.quantity;
    subtotal += gross;
    if (!Number.isSafeInteger(subtotal) || subtotal > 99_999_999_999) reject(400, 'Document total exceeds supported limits.');
    const itemDiscount = discountAmount(gross, item.discount);
    lineDiscount += itemDiscount;
    products.push({ ...item, allocations, name: product.name, unit, gross, itemDiscount, discount: itemDiscount, net: gross - itemDiscount });
  }
  const afterLine = subtotal - lineDiscount;
  const bill = discountAmount(afterLine, billDiscount);
  let cumulative = 0;
  for (const item of products) {
    const old = portion(bill, cumulative, afterLine);
    cumulative += item.net;
    const allocated = portion(bill, cumulative, afterLine) - old;
    item.discount += allocated;
    item.net -= allocated;
  }
  return { products, subtotal, lineDiscount, bill, total: afterLine - bill };
}
export async function findCustomer(tx, store, customerId) {
  return selectRow(await tx.one('SELECT * FROM customers WHERE store_id = ? AND id = ?', [store, customerId]), 'Customer');
}
export function authorizeDocument(req, document) {
  if (document.kind === 'sale' && document.user_id === req.user.id) requireAccess(req, 'pos', 'sales');
  else requireAccess(req, document.kind.startsWith('sale') ? 'sales' : 'purchases');
}
export async function documentDetails(db, store, documentId) {
  const document = selectRow(await db.one('SELECT d.*, m.subtotal_cents, m.line_discount_cents, m.bill_discount_cents, m.immediate_paid_cents, m.debt_credit_cents, a.name AS account_name, c.phone AS customer_phone, c.address AS customer_address, i.invoice_number, i.invoice_date FROM documents d LEFT JOIN supplier_invoices i ON i.document_id = d.id LEFT JOIN document_totals m ON m.document_id = d.id LEFT JOIN customers c ON c.id = m.customer_id LEFT JOIN accounts a ON a.id = d.account_id WHERE d.id = ? AND d.store_id = ?', [documentId, store]), 'Document');
  const items = await db.all('SELECT l.*, b.lot, b.available AS batch_available, COALESCE(e.discount_cents, 0) AS discount_cents FROM document_lines l JOIN batches b ON l.batch_id = b.id LEFT JOIN document_line_totals e ON e.line_id = l.id WHERE l.document_id = ? ORDER BY l.product_name, b.received, l.id', [documentId]);
  const payments = await db.all("SELECT l.id, l.kind, l.amount_cents, l.created_at, a.name AS account_name FROM ledger l JOIN accounts a ON a.id = l.account_id WHERE l.document_id = ? AND l.store_id = ? AND l.kind = 'supplier_payment' ORDER BY l.created_at, l.id", [documentId, store]);
  return { ...document, items: items.map(item => ({ ...item, remaining: item.quantity - item.returned, net_cents: item.quantity * Number(item.unit_cents) - Number(item.discount_cents) })), payments };
}

export async function quoteDetails(db, store, quoteId) {
  const quote = selectRow(await db.one('SELECT q.*, c.phone AS customer_phone, c.address AS customer_address FROM quotations q LEFT JOIN customers c ON c.id = q.customer_id WHERE q.id = ? AND q.store_id = ?', [quoteId, store]), 'Quotation');
  const items = await db.all('SELECT * FROM quotation_lines WHERE quotation_id = ? ORDER BY position_num', [quoteId]);
  return { ...quote, items };
}
export function quotations(api, db) {
  api.get('/quotations', async (req, res) => {
    requireAccess(req, 'pos', 'sales');
    const page = integer(req.query.page ?? '1', 'Page', 1, 10000);
    const query = field(req.query.q, 'Search', 100, false).toLowerCase();
    const match = '%' + query.replace(/[!%_]/g, item => '!' + item) + '%';
    const rows = await db.all("SELECT id, reference, contact, total_cents, valid_until, created_at FROM quotations WHERE store_id = ? AND (LOWER(reference) LIKE ? ESCAPE '!' OR LOWER(contact) LIKE ? ESCAPE '!') ORDER BY created_at DESC, id LIMIT ? OFFSET ?",
      [req.user.store_id, match, match, 41, (page - 1) * 40]);
    res.json(pageOf(rows, page, 40));
  });
  api.get('/quotations/:id', async (req, res) => {
    requireAccess(req, 'pos', 'sales');
    res.json(await quoteDetails(db, req.user.store_id, id(req.params.id)));
  });
  api.post('/quotations', async (req, res) => {
    requireAccess(req, 'pos', 'sales');
    const body = req.body;
    const items = readCart(body.items);
    const discount = readDiscount(body.discount);
    const customerId = body.customer_id ? id(body.customer_id, 'Customer') : null;
    const contact = field(body.contact, 'Customer', 150, false);
    const validUntil = date(body.valid_until, 'Valid until', false);
    if (validUntil && validUntil < req.user.today) reject(400, 'The quotation validity date must be today or later.');
    const notes = field(body.notes, 'Notes', 500, false);
    res.status(201).json(await mutateStore(db, req, async (tx, store) => {
      const customer = customerId ? await findCustomer(tx, store, customerId) : null;
      const priced = await priceCart(tx, store, items, discount);
      const quote = randomUUID();
      const reference = 'QUO-' + randomBytes(6).toString('hex').toUpperCase();
      await tx.run('INSERT INTO quotations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [quote, store, reference, customerId, customer?.name || contact || 'Walk-in customer', validUntil, notes,
          priced.subtotal, priced.lineDiscount, priced.bill, priced.total, now(), req.user.id]);
      for (const [position, item] of priced.products.entries()) {
        await tx.run('INSERT INTO quotation_lines VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [quote, position, item.product, item.name, item.quantity, item.unit, item.discount, item.net]);
      }
      return { id: quote, reference, total_cents: priced.total };
    }));
  });
}
