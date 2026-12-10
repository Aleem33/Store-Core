import { requireAccess } from './auth.mjs';
import { reportWindow } from './cash-days.mjs';
import { choice, field, reject } from './validation.mjs';

export const reportTypes = {
  sales: { title: 'Sales report', access: ['sales', 'finance'], range: true },
  purchases: { title: 'Purchases report', access: ['purchases'], range: true },
  inventory: { title: 'Inventory and batches report', access: ['inventory'], range: false },
  ledger: { title: 'Finance activity report', access: ['finance'], range: true },
  debt: { title: 'Customer debt report', access: ['sales', 'finance'], range: false },
  closings: { title: 'Daily cash closings report', access: ['finance'], range: true },
  quotations: { title: 'Quotations report', access: ['pos', 'sales'], range: true }
};

const moneyFormat = new Intl.NumberFormat('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function cash(value) {
  const cents = Number(value || 0);
  return (cents < 0 ? '-' : '') + 'PKR ' + moneyFormat.format(Math.abs(cents) / 100);
}
export function printedDate(value, zone) {
  if (!value) return '';
  if (value.length === 10) return value;
  return new Intl.DateTimeFormat('en-PK', { dateStyle: 'medium', timeStyle: 'short', timeZone: zone }).format(new Date(value));
}
export const entryLabel = kind => ({
  sale: 'Sale', sale_return: 'Sale refund', purchase: 'Purchase payment', purchase_return: 'Purchase refund',
  supplier_payment: 'Supplier payment', customer_payment: 'Customer debt payment', opening: 'Opening balance',
  income: 'Income', expense: 'Expense', transfer: 'Transfer'
})[kind] || kind;
function matchFilter(request) {
  const query = field(request.query.q, 'Search', 100, false).toLowerCase();
  return '%' + query.replace(/[!%_]/g, item => '!' + item) + '%';
}
function sum(rows, select) { return rows.reduce((total, row) => total + Number(select(row) ?? 0), 0); }
function limit(rows) {
  if (rows.length > 10000) reject(400, 'This report exceeds 10,000 matching records. Narrow the dates or search.');
  return rows;
}
async function tradeReport(db, store, span, zone, sales, match) {
  const kinds = sales ? ['sale', 'sale_return'] : ['purchase', 'purchase_return'];
  const data = limit(await db.all(
    "SELECT d.*, COALESCE(m.subtotal_cents, d.total_cents) AS gross, COALESCE(m.line_discount_cents, 0) + COALESCE(m.bill_discount_cents, 0) AS discounts FROM documents d LEFT JOIN document_totals m ON m.document_id = d.id WHERE d.store_id = ? AND d.kind IN (?, ?) AND d.created_at >= ? AND d.created_at < ? AND (LOWER(d.reference) LIKE ? ESCAPE '!' OR LOWER(d.contact) LIKE ? ESCAPE '!') ORDER BY d.created_at DESC, d.id LIMIT 10001",
    [store, ...kinds, span.start, span.end, match, match]));
  const purchases = data.filter(row => row.kind === kinds[0]);
  const returns = data.filter(row => row.kind === kinds[1]);
  const result = {
    headers: ['Date', 'Reference', sales ? 'Customer' : 'Supplier', 'Type', 'Total', 'Outstanding'],
    rows: data.map(row => [printedDate(row.created_at, zone), row.reference, row.contact, row.kind === kinds[0] ? (sales ? 'Sale' : 'Purchase') : 'Return', cash(row.total_cents), cash(row.outstanding_cents)]),
    totals: [['Gross ' + (sales ? 'sales' : 'purchases'), cash(sum(purchases, row => row.gross))],
      ...(sales ? [['Discounts', cash(sum(purchases, row => row.discounts))]] : []),
      ['Returns', cash(sum(returns, row => row.total_cents))],
      ['Net ' + (sales ? 'sales' : 'purchases'), cash(sum(purchases, row => row.total_cents) - sum(returns, row => row.total_cents))]]
  };
  return result;
}
export async function report(db, req, zone) {
  const type = choice(req.params.type, Object.keys(reportTypes), 'Report');
  const config = reportTypes[type];
  requireAccess(req, ...config.access);
  const span = config.range ? reportWindow(req.query, req.user.today, zone) : null;
  const match = matchFilter(req);
  const store = req.user.store_id;
  let data;
  if (type === 'sales' || type === 'purchases') {
    data = await tradeReport(db, store, span, zone, type === 'sales', match);
  } else if (type === 'inventory') {
    const rows = limit(await db.all("SELECT p.name, p.sku, p.enabled, b.lot, b.expiry, b.available FROM products p LEFT JOIN batches b ON b.product_id = p.id AND b.store_id = p.store_id WHERE p.store_id = ? AND (LOWER(p.name) LIKE ? ESCAPE '!' OR LOWER(p.sku) LIKE ? ESCAPE '!' OR LOWER(b.lot) LIKE ? ESCAPE '!') ORDER BY p.name, b.expiry, b.lot, p.id LIMIT 10001", [store, match, match, match]));
    data = { headers: ['Product', 'SKU', 'Batch', 'Expiry', 'Units', 'Status'],
      rows: rows.map(row => [row.name, row.sku || '', row.lot || '', row.expiry || '', String(row.available ?? 0),
        !row.enabled ? 'Inactive' : row.expiry && row.expiry < req.user.today ? 'Expired' : 'Active']),
      totals: [['Units on hand', String(sum(rows, row => row.available))]] };
  } else if (type === 'ledger') {
    const rows = limit(await db.all("SELECT l.*, a.name AS account_name FROM ledger l JOIN accounts a ON a.id = l.account_id WHERE l.store_id = ? AND l.created_at >= ? AND l.created_at < ? AND (LOWER(a.name) LIKE ? ESCAPE '!' OR LOWER(l.note) LIKE ? ESCAPE '!') ORDER BY l.created_at DESC, l.id LIMIT 10001",
      [store, span.start, span.end, match, match]));
    data = { headers: ['Date', 'Account', 'Type', 'Reference / note', 'Amount'],
      rows: rows.map(row => [printedDate(row.created_at, zone), row.account_name, entryLabel(row.kind), row.note, cash(row.amount_cents)]),
      totals: [['Total inflows', cash(sum(rows, row => Math.max(0, Number(row.amount_cents))))], ['Total outflows', cash(sum(rows, row => Math.max(0, -Number(row.amount_cents))))], ['Net movement', cash(sum(rows, row => row.amount_cents))]] };
  } else if (type === 'debt') {
    const rows = limit(await db.all("SELECT c.name, c.phone, d.created_at, d.reference, d.total_cents, d.outstanding_cents FROM customers c JOIN document_totals m ON m.customer_id = c.id JOIN documents d ON d.id = m.document_id AND d.store_id = c.store_id WHERE c.store_id = ? AND d.kind = 'sale' AND d.outstanding_cents > 0 AND (LOWER(c.name) LIKE ? ESCAPE '!' OR LOWER(c.phone) LIKE ? ESCAPE '!' OR LOWER(d.reference) LIKE ? ESCAPE '!') ORDER BY c.name, d.created_at, d.id LIMIT 10001",
      [store, match, match, match]));
    data = { headers: ['Customer', 'Phone', 'Sale reference', 'Sale date', 'Amount due'],
      rows: rows.map(row => [row.name, row.phone, row.reference, printedDate(row.created_at, zone), cash(row.outstanding_cents)]),
      totals: [['Total receivables', cash(sum(rows, row => row.outstanding_cents))]] };
  } else if (type === 'closings') {
    const rows = limit(await db.all("SELECT c.*, a.name AS account_name FROM cash_closings c JOIN accounts a ON a.id = c.account_id WHERE c.store_id = ? AND c.business_date >= ? AND c.business_date <= ? AND (LOWER(a.name) LIKE ? ESCAPE '!' OR LOWER(c.note) LIKE ? ESCAPE '!') ORDER BY c.business_date DESC, a.name, c.id LIMIT 10001",
      [store, span.from, span.to, match, match]));
    data = { headers: ['Date', 'Till', 'Expected', 'Counted', 'Variance'],
      rows: rows.map(row => [row.business_date, row.account_name, cash(row.expected_cents), cash(row.counted_cents), cash(Number(row.counted_cents) - Number(row.expected_cents))]),
      totals: [['Net variance', cash(sum(rows, row => Number(row.counted_cents) - Number(row.expected_cents)))]] };
  } else {
    const rows = limit(await db.all("SELECT reference, contact, valid_until, total_cents, created_at FROM quotations WHERE store_id = ? AND created_at >= ? AND created_at < ? AND (LOWER(contact) LIKE ? ESCAPE '!' OR LOWER(reference) LIKE ? ESCAPE '!') ORDER BY created_at DESC, id LIMIT 10001",
      [store, span.start, span.end, match, match]));
    data = { headers: ['Date', 'Reference', 'Customer', 'Valid until', 'Quoted amount'],
      rows: rows.map(row => [printedDate(row.created_at, zone), row.reference, row.contact, row.valid_until || '', cash(row.total_cents)]),
      totals: [['Quoted total', cash(sum(rows, row => row.total_cents))]] };
  }
  return { ...data, title: config.title, caption: span ? span.from + ' to ' + span.to : 'As of ' + req.user.today,
    from: span?.from || '', to: span?.to || '', details: [], notes: [] };
}
export function reportRoutes(api, db, zone) {
  api.get('/reports/:type', async (req, res) => {
    const model = await report(db, req, zone);
    res.json({ ...model, rows: model.rows.slice(0, 40), count: model.rows.length });
  });
}
