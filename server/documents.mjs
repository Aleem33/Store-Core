import { randomBytes, randomUUID } from 'node:crypto';
import { requireAccess } from './auth.mjs';
import { balance, ledger, mutateStore, now } from './store.mjs';
import { saveBatchPrice } from './batch-prices.mjs';
import { receiptPreferences } from './receipt-preferences.mjs';
import { authorizeDocument, documentDetails, findCustomer, portion, priceCart, readCart, readDiscount } from './selling.mjs';
import { choice, date, field, id, integer, money, pageOf, reject, selectRow } from './validation.mjs';

const kinds = ['sale', 'sale_return', 'purchase', 'purchase_return'];
const labels = { sale: 'SALE', sale_return: 'SR', purchase: 'PUR', purchase_return: 'PR' };
const permission = kind => kind.startsWith('sale') ? 'sales' : 'purchases';
const size = 40;

async function sellableBatches(db, store, product, today, batch = null) {
  const scope = 'SELECT b.id, b.lot, b.expiry, b.available, COALESCE(bp.sale_cents, p.price_cents) AS sale_cents FROM batches b JOIN products p ON p.id = b.product_id LEFT JOIN batch_prices bp ON bp.batch_id = b.id WHERE b.store_id = ? AND b.product_id = ? AND b.available > 0 AND (b.expiry IS NULL OR b.expiry >= ?)';
  const order = ' ORDER BY CASE WHEN expiry IS NULL THEN 1 ELSE 0 END, expiry, received, b.id';
  return db.all(scope + (batch ? ' AND b.id = ?' : '') + order, batch ? [store, product, today, batch] : [store, product, today]);
}
function lines(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100) reject(400, 'Add between 1 and 100 items.');
  if (value.some(item => !item || typeof item !== 'object')) reject(400, 'An item is invalid.');
  return value;
}
function total(lines) {
  const value = lines.reduce((sum, line) => sum + line.quantity * line.unit, 0);
  if (!Number.isSafeInteger(value) || value > 99_999_999_999) reject(400, 'Document total exceeds supported limits.');
  return value;
}
async function fetchDoc(tx, store, documentId) {
  return selectRow(await tx.one('SELECT d.*, m.customer_id FROM documents d LEFT JOIN document_totals m ON m.document_id = d.id WHERE d.id = ? AND d.store_id = ?', [documentId, store]), 'Document');
}
export async function recordDoc(tx, data) {
  const document = randomUUID();
  const reference = labels[data.kind] + '-' + randomBytes(6).toString('hex').toUpperCase();
  await tx.run('INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
    document, data.store, reference, data.kind, data.contact, data.total, data.outstanding, data.account, data.source, data.createdAt ?? now(), data.user
  ]);
  if (data.totals) {
    const sums = data.totals;
    await tx.run('INSERT INTO document_totals VALUES (?, ?, ?, ?, ?, ?, ?)', [
      document, sums.customer, sums.subtotal, sums.lineDiscount, sums.bill, sums.paid, sums.credit
    ]);
  }
  for (const line of data.lines) {
    const lineId = randomUUID();
    await tx.run('INSERT INTO document_lines VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)', [
      lineId, document, line.batch, line.product, line.name, line.quantity, line.unit, line.source || null
    ]);
    if (line.discount) await tx.run('INSERT INTO document_line_totals VALUES (?, ?)', [lineId, line.discount]);
  }
  return { id: document, reference, total_cents: data.total, outstanding_cents: data.outstanding };
}
async function availableProduct(tx, store, product) {
  return selectRow(await tx.one('SELECT * FROM products WHERE id = ? AND store_id = ? AND enabled = 1', [product, store]), 'Active product');
}
export function documents(api, db) {
  api.get('/products/:id/sale-batches', async (req, res) => {
    requireAccess(req, 'pos');
    const product = id(req.params.id, 'Product');
    const store = req.user.store_id;
    await availableProduct(db, store, product);
    res.json({ items: await sellableBatches(db, store, product, req.user.today) });
  });
  api.get('/documents', async (req, res) => {
    const kind = choice(req.query.kind, kinds, 'Document type');
    requireAccess(req, permission(kind));
    const page = integer(req.query.page ?? '1', 'Page', 1, 10000);
    const query = field(req.query.q, 'Search', 100, false).toLowerCase();
    const values = [req.user.store_id, kind];
    let filter = '';
    if (query) {
      const match = '%' + query.replace(/[!%_]/g, item => '!' + item) + '%';
      filter = " AND (LOWER(d.reference) LIKE ? ESCAPE '!' OR LOWER(d.contact) LIKE ? ESCAPE '!' OR LOWER(i.invoice_number) LIKE ? ESCAPE '!')";
      values.push(match, match, match);
    }
    const records = await db.all('SELECT d.*, a.name AS account_name, i.invoice_number, i.invoice_date FROM documents d LEFT JOIN accounts a ON a.id = d.account_id LEFT JOIN supplier_invoices i ON i.document_id = d.id WHERE d.store_id = ? AND d.kind = ?' + filter + ' ORDER BY d.created_at DESC, d.id LIMIT ? OFFSET ?', [...values, size + 1, (page - 1) * size]);
    res.json(pageOf(records, page, size));
  });
  api.get('/documents/:id', async (req, res) => {
    const document = await documentDetails(db, req.user.store_id, id(req.params.id));
    authorizeDocument(req, document);
    res.json(document);
  });
  api.post('/sales', async (req, res) => {
    requireAccess(req, 'pos');
    const body = req.body;
    const input = readCart(body.items, true);
    const discount = readDiscount(body.discount);
    const customerId = body.customer_id ? id(body.customer_id, 'Customer') : null;
    const contact = field(body.contact, 'Customer', 150, false) || 'Walk-in customer';
    const tendered = body.paid === '' || body.paid == null ? null : money(body.paid, 'Amount paid');
    res.status(201).json(await mutateStore(db, req, async (tx, store) => {
      const customer = customerId ? await findCustomer(tx, store, customerId) : null;
      const priced = await priceCart(tx, store, input, discount, async (item, product) => {
        const batches = await sellableBatches(tx, store, item.product, req.user.today, item.batch);
        if (item.batch && batches.length && item.expectedUnit != null && Number(batches[0].sale_cents) !== item.expectedUnit) {
          reject(409, 'The batch price for ' + product.name + ' has changed. Select the batch again to use the current price.');
        }
        const allocations = [];
        let remaining = item.quantity;
        for (const batch of batches) {
          const quantity = Math.min(remaining, batch.available);
          await tx.run('UPDATE batches SET available = available - ? WHERE id = ?', [quantity, batch.id]);
          allocations.push({ batch: batch.id, product: item.product, name: product.name, unit: Number(batch.sale_cents), quantity });
          remaining -= quantity;
          if (!remaining) break;
        }
        if (remaining) reject(409, item.batch
          ? 'The selected batch no longer has enough sellable stock for ' + product.name + '. Choose a different batch or quantity.'
          : 'There is not enough sellable stock for ' + product.name + '.');
        return allocations;
      });
      const allocated = priced.products.flatMap(item => {
        let cumulative = 0;
        return item.allocations.map(line => {
          const before = portion(item.discount, cumulative, item.gross);
          cumulative += line.unit * line.quantity;
          return { ...line, discount: portion(item.discount, cumulative, item.gross) - before };
        });
      });
      const paid = tendered ?? priced.total;
      if (paid > priced.total) reject(400, 'The amount paid cannot exceed the bill total.');
      const outstanding = priced.total - paid;
      if (outstanding && !customer) reject(400, 'Select a registered customer to record a credit sale.');
      const account = paid ? id(body.account_id, 'Payment account') : null;
      if (account) await balance(tx, store, account);
      const document = await recordDoc(tx, { kind: 'sale', store, contact: customer?.name || contact,
        total: priced.total, outstanding, account, source: null, user: req.user.id, lines: allocated,
        totals: { ...priced, customer: customerId, paid, credit: 0 } });
      if (account) await ledger(tx, store, account, paid, 'sale', document.reference, document.id, req.user.id);
      return { ...document, print: await receiptPreferences(tx, store) };
    }));
  });
  api.post('/purchases', async (req, res) => {
    requireAccess(req, 'purchases');
    const body = req.body;
    const input = lines(body.items).map(item => ({
      product: id(item.product_id, 'Product'), quantity: integer(item.quantity, 'Quantity', 1),
      unit: money(item.unit_cost, 'Unit cost'),
      sale: item.sale_price == null || item.sale_price === '' ? null : money(item.sale_price, 'Batch sale price'), lot: field(item.lot, 'Batch or lot number', 100),
      expiry: date(item.expiry, 'Batch expiry', false)
    }));
    const amount = total(input);
    const contact = field(body.contact, 'Supplier');
    const invoiceNumber = field(body.invoice_number, 'Supplier invoice number', 100, false);
    const invoiceDate = date(body.invoice_date, 'Supplier invoice date', false);
    const account = body.account_id ? id(body.account_id, 'Payment account') : null;
    res.status(201).json(await mutateStore(db, req, async (tx, store) => {
      if (account) await balance(tx, store, account);
      for (const item of input) {
        const product = await availableProduct(tx, store, item.product);
        item.batch = randomUUID();
        item.name = product.name;
        await tx.run('INSERT INTO batches VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [item.batch, store, item.product, item.lot, item.expiry, item.unit, item.quantity, now()]);
        await saveBatchPrice(tx, item.batch, item.sale ?? Number(product.price_cents));
      }
      const document = await recordDoc(tx, { kind: 'purchase', store, contact, total: amount, outstanding: account ? 0 : amount, account, source: null, user: req.user.id, lines: input });
      if (invoiceNumber || invoiceDate) {
        await tx.run('INSERT INTO supplier_invoices (document_id, invoice_number, invoice_date) VALUES (?, ?, ?)', [document.id, invoiceNumber, invoiceDate]);
      }
      if (account) await ledger(tx, store, account, -amount, 'purchase', document.reference, document.id, req.user.id);
      return document;
    }));
  });
  api.post('/documents/:id/return', async (req, res) => {
    const source = id(req.params.id);
    const request = lines(req.body.items).map(item => ({
      line: id(item.line_id, 'Original document line'), quantity: integer(item.quantity, 'Return quantity', 1)
    }));
    if (new Set(request.map(item => item.line)).size !== request.length) reject(400, 'Return each line once.');
    res.status(201).json(await mutateStore(db, req, async (tx, store) => {
      const original = await fetchDoc(tx, store, source);
      const kind = choice(original.kind, ['sale', 'purchase'], 'Original document type');
      requireAccess(req, permission(kind));
      const allocations = [];
      for (const item of request) {
        const row = selectRow(await tx.one('SELECT l.*, b.available, COALESCE(e.discount_cents, 0) AS discount_cents FROM document_lines l JOIN batches b ON b.id = l.batch_id AND b.store_id = ? LEFT JOIN document_line_totals e ON e.line_id = l.id WHERE l.id = ? AND l.document_id = ?', [store, item.line, source]), 'Original line');
        if (item.quantity > row.quantity - row.returned) reject(409, 'Return quantity exceeds the remaining quantity on the original document.');
        if (kind === 'purchase' && item.quantity > row.available) reject(409, 'This batch no longer has enough stock to return.');
        await tx.run('UPDATE batches SET available = available + ? WHERE id = ?', [kind === 'sale' ? item.quantity : -item.quantity, row.batch_id]);
        await tx.run('UPDATE document_lines SET returned = returned + ? WHERE id = ?', [item.quantity, item.line]);
        const discount = portion(row.discount_cents, row.returned + item.quantity, row.quantity) - portion(row.discount_cents, row.returned, row.quantity);
        allocations.push({ batch: row.batch_id, product: row.product_id, name: row.product_name, unit: Number(row.unit_cents), quantity: item.quantity, source: item.line, discount });
      }
      const subtotal = total(allocations);
      const lineDiscount = allocations.reduce((sum, item) => sum + item.discount, 0);
      const amount = subtotal - lineDiscount;
      const credit = Math.min(amount, Number(original.outstanding_cents));
      const cash = amount - credit;
      const account = cash ? id(req.body.account_id || original.account_id, 'Refund account') : null;
      if (account) await balance(tx, store, account);
      const document = await recordDoc(tx, { kind: kind + '_return', store, contact: original.contact, total: amount, outstanding: 0,
        account, source, user: req.user.id, lines: allocations,
        totals: { customer: original.customer_id, subtotal, lineDiscount, bill: 0, paid: cash, credit } });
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
      const ledgerId = await ledger(tx, store, account, -amount, 'supplier_payment', purchase.reference, documentId, req.user.id);
      await tx.run('UPDATE documents SET outstanding_cents = outstanding_cents - ? WHERE id = ?', [amount, documentId]);
      return { ok: true, ledger_id: ledgerId };
    }));
  });
}
