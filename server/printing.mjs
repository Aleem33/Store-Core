import PDFDocument from 'pdfkit';
import { fileURLToPath } from 'node:url';
import { requireAccess } from './auth.mjs';
import { paperSizes } from './receipt-preferences.mjs';
import { cash, entryLabel, printedDate, report } from './reports.mjs';
import { closingDetails, customerPayment, receiptProfile } from './retail.mjs';
import { authorizeDocument, documentDetails, findCustomer, quoteDetails } from './selling.mjs';
import { choice, id, selectRow } from './validation.mjs';
import { translate } from '../public/locale.js';

const company = 'Powered by AleemCore';
const site = 'aleemcore.com';
const fontPath = fileURLToPath(new URL('./fonts/NotoSansArabic.ttf', import.meta.url));
const labels = { sale: 'Sale receipt', sale_return: 'Sale return receipt', purchase: 'Purchase bill',
  purchase_return: 'Purchase return receipt', quotation: 'Quotation' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const base = title => ({ title, caption: '', details: [], headers: [], rows: [], totals: [], notes: [] });
const columns = (label, value) => value ? [[label, value]] : [];
function tradeModel(doc, zone) {
  const isQuote = doc.kind === 'quotation';
  const isReturn = doc.kind.endsWith('_return');
  const model = base(labels[doc.kind]);
  model.caption = doc.reference;
  model.details = [['Date', printedDate(doc.created_at, zone)], [doc.kind.startsWith('purchase') ? 'Supplier' : 'Customer', doc.contact],
    ...columns('Phone', doc.customer_phone), ...columns('Address', doc.customer_address),
    ...columns('Account', doc.account_name), ...columns('Valid until', doc.valid_until),
    ...columns('Supplier invoice', doc.invoice_number), ...columns('Supplier invoice date', doc.invoice_date)];
  model.headers = ['Item', 'Qty', 'Unit price', 'Discount', 'Amount'];
  model.rows = doc.items.map(item => [
    item.product_name + (item.lot ? ' / ' + item.lot : ''), String(item.quantity),
    cash(item.unit_cents), cash(item.discount_cents), cash(item.net_cents)
  ]);
  const showDiscount = Number(doc.line_discount_cents) > 0 || Number(doc.bill_discount_cents) > 0;
  if (showDiscount) {
    model.totals.push(['Subtotal', cash(doc.subtotal_cents)]);
    if (Number(doc.line_discount_cents)) model.totals.push([isReturn ? 'Discount on returned items' : 'Product discounts', cash(doc.line_discount_cents)]);
    if (Number(doc.bill_discount_cents)) model.totals.push(['Bill discount', cash(doc.bill_discount_cents)]);
  }
  model.totals.push(['Total', cash(doc.total_cents)]);
  if (!isQuote && doc.immediate_paid_cents != null) model.totals.push([isReturn ? 'Account refund' : 'Paid at checkout', cash(doc.immediate_paid_cents)]);
  if (Number(doc.debt_credit_cents)) model.totals.push(['Applied to outstanding balance', cash(doc.debt_credit_cents)]);
  if (!isReturn && !isQuote && Number(doc.outstanding_cents)) model.totals.push(['Outstanding balance', cash(doc.outstanding_cents)]);
  if (doc.notes) model.notes.push(doc.notes);
  return model;
}
async function customerStatement(req, db, store, customerId, zone) {
  requireAccess(req, 'sales', 'finance');
  const customer = await findCustomer(db, store, customerId);
  const invoices = await db.all("SELECT d.kind, d.reference, d.created_at, d.total_cents, d.outstanding_cents FROM documents d JOIN document_totals m ON m.document_id = d.id WHERE m.customer_id = ? AND d.store_id = ? AND d.kind IN ('sale', 'sale_return') ORDER BY d.created_at DESC, d.id", [customerId, store]);
  const payments = await db.all('SELECT reference, created_at, amount_cents FROM customer_payments WHERE store_id = ? AND customer_id = ? ORDER BY created_at DESC, id', [store, customerId]);
  const model = base('Customer statement');
  model.caption = 'As of ' + req.user.today;
  model.details = [['Customer', customer.name], ...columns('Phone', customer.phone), ...columns('Address', customer.address)];
  model.headers = ['Date', 'Reference', 'Type', 'Amount', 'Amount due'];
  const events = [
    ...invoices.map(row => ({ date: row.created_at, values: [row.reference, row.kind === 'sale' ? 'Sale' : 'Sale return', cash(row.total_cents), row.kind === 'sale' ? cash(row.outstanding_cents) : ''] })),
    ...payments.map(row => ({ date: row.created_at, values: [row.reference, 'Debt payment', cash(row.amount_cents), ''] }))
  ].sort((a, b) => b.date.localeCompare(a.date));
  model.rows = events.map(row => [printedDate(row.date, zone), ...row.values]);
  model.totals = [['Outstanding balance', cash(invoices.reduce((sum, row) => sum + Number(row.outstanding_cents), 0))]];
  return model;
}
async function printRecord(req, db, zone) {
  const { type } = req.params;
  const store = req.user.store_id;
  if (type === 'report') return report(db, req, zone);
  if (type === 'document') {
    const receipt = await documentDetails(db, store, id(req.params.id));
    authorizeDocument(req, receipt);
    return tradeModel(receipt, zone);
  }
  if (type === 'quotation') {
    requireAccess(req, 'pos', 'sales');
    return tradeModel({ ...await quoteDetails(db, store, id(req.params.id)), kind: 'quotation' }, zone);
  }
  if (type === 'customer') return customerStatement(req, db, store, id(req.params.id), zone);
  if (type === 'customer-payment') {
    requireAccess(req, 'sales', 'finance');
    const payment = await customerPayment(db, store, id(req.params.id));
    return { ...base('Customer payment receipt'), caption: payment.reference,
      details: [['Date', printedDate(payment.created_at, zone)], ['Customer', payment.customer_name], ...columns('Phone', payment.customer_phone), ['Account', payment.account_name]],
      headers: ['Sale reference', 'Payment applied'],
      rows: payment.items.map(item => [item.reference, cash(item.amount_cents)]),
      totals: [['Payment received', cash(payment.amount_cents)]], notes: payment.note ? [payment.note] : [] };
  }
  if (type === 'cash-closing') {
    requireAccess(req, 'finance');
    const close = await closingDetails(db, store, id(req.params.id));
    return { ...base('Cash closing receipt'), caption: close.business_date,
      details: [['Cash account', close.account_name], ['Closed by', close.closed_by], ['Recorded', printedDate(close.created_at, zone)]],
      totals: [['Opening cash', cash(close.opening_cents)], ['Cash in', cash(close.incoming_cents)], ['Cash out', cash(close.outgoing_cents)],
        ['Expected cash', cash(close.expected_cents)], ['Counted cash', cash(close.counted_cents)], ['Variance', cash(Number(close.counted_cents) - Number(close.expected_cents))]],
      notes: close.note ? [close.note] : [] };
  }
  if (type === 'stock') {
    requireAccess(req, 'inventory');
    const row = selectRow(await db.one('SELECT e.*, b.lot, p.name AS product_name, u.name AS actor FROM stock_events e JOIN batches b ON e.batch_id = b.id JOIN products p ON p.id = b.product_id JOIN users u ON u.id = e.user_id WHERE e.store_id = ? AND e.id = ?', [store, id(req.params.id)]), 'Stock adjustment');
    return { ...base('Stock adjustment receipt'), details: [['Date', printedDate(row.created_at, zone)], ['Product', row.product_name],
      ['Batch', row.lot], ['Recorded by', row.actor]], totals: [['Units adjusted', String(row.delta)]], notes: [row.reason] };
  }
  const entry = selectRow(await db.one('SELECT l.*, a.name AS account_name, d.reference, d.contact, c.id AS payment_id FROM ledger l JOIN accounts a ON a.id = l.account_id LEFT JOIN documents d ON d.id = l.document_id LEFT JOIN customer_payments c ON c.store_id = l.store_id AND c.reference = l.note AND l.kind = ? WHERE l.store_id = ? AND l.id = ?', ['customer_payment', store, id(req.params.id)]), 'Account entry');
  if (entry.kind === 'supplier_payment') requireAccess(req, 'finance', 'purchases');
  else requireAccess(req, 'finance');
  if (entry.payment_id) {
    req.params.id = entry.payment_id;
    req.params.type = 'customer-payment';
    return printRecord(req, db, zone);
  }
  return { ...base(entryLabel(entry.kind) + ' receipt'), caption: entry.reference || entry.id.slice(0, 8).toUpperCase(),
    details: [['Date', printedDate(entry.created_at, zone)], ['Account', entry.account_name], ...columns('Contact', entry.contact)],
    totals: [[Number(entry.amount_cents) < 0 ? 'Amount out' : 'Amount in', cash(Math.abs(Number(entry.amount_cents)))]],
    notes: entry.note && entry.note !== entry.reference ? [entry.note] : [] };
}
function pairs(rows, className) {
  return '<dl class="' + className + '">' + rows.map(([label, value]) => '<div><dt>' + esc(label) + '</dt><dd>' + esc(value) + '</dd></div>').join('') + '</dl>';
}
function footerTexts(profile) {
  return [profile.footer_1, profile.footer_2, profile.footer_3].filter(Boolean);
}
function html(model, profile, paper, pdfHref, autoPrint, language) {
  const text = value => esc(translate(value, language));
  const direction = language === 'ur' ? 'rtl' : 'ltr';
  const table = model.headers.length
    ? '<table><thead><tr>' + model.headers.map(value => '<th scope="col">' + esc(value) + '</th>').join('') +
      '</tr></thead><tbody>' + (model.rows.length ? model.rows.map(row => '<tr>' + row.map((value, index) =>
        '<td data-label="' + esc(model.headers[index]) + '">' + esc(value) + '</td>').join('') + '</tr>').join('')
        : '<tr><td colspan="' + model.headers.length + '">' + text('No matching records') + '</td></tr>') + '</tbody></table>'
    : '';
  return `<!doctype html><html lang="${language}" dir="${direction}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(model.title)}</title><link rel="icon" href="/favicon.png"><link rel="stylesheet" href="/print.css?v=2">${paper === 'a4' ? '<link rel="stylesheet" href="/print-a4.css">' : ''}<script src="/print.js?v=4" defer></script></head>
  <body class="${paper}"${autoPrint ? ' data-auto-print="true"' : ''}><div class="print-tools"><div><button type="button" id="print-button">${text('Print')}</button><a href="${esc(pdfHref)}">${text('Download A4 PDF')}</a></div>${paper === "a4" ? "" : `<p>${text(`In the print dialog, select your thermal printer and its ${paper === "thermal58" ? "58" : "80"} mm roll size. Turn off browser headers and footers.`)}</p>`}</div><main class="paper"><header><h1>${esc(profile.name)}</h1>${profile.phone ? '<p>' + esc(profile.phone) + '</p>' : ''}${profile.address ? '<p>' + esc(profile.address) + '</p>' : ''}</header>
  <section class="title"><h2>${esc(model.title)}</h2><p>${esc(model.caption)}</p></section>${pairs(model.details, 'details')}${table}${pairs(model.totals, 'totals')}${model.notes.map(note => '<p class="note">' + esc(note) + '</p>').join('')}
  <footer>${footerTexts(profile).map(text => '<p>' + esc(text) + '</p>').join('')}<strong>${company}</strong><a href="https://${site}">${site}</a></footer></main></body></html>`;
}
function pdf(res, model, profile, language, filename) {
  const rtl = language === 'ur';
  // PDFKit normally shapes space-separated words as separate runs.
  const shaping = value => /\p{Script=Arabic}/u.test(value) && !/[A-Za-z0-9]/.test(value) ? { features: [] } : {};
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: model.title, Author: profile.name } });
  res.type('application/pdf').attachment(filename);
  doc.pipe(res);
  doc.registerFont('Report', fontPath).font('Report');
  const left = 40;
  const width = doc.page.width - left * 2;
  const bottom = () => doc.page.height - 44;
  const ensure = (height, newPage = () => doc.addPage()) => { if (doc.y + height > bottom()) newPage(); };
  const center = (text, size, color = '#172137') => doc.fillColor(color).fontSize(size).text(text, left, doc.y, { width, align: 'center', ...shaping(text) });
  center(profile.name, 23);
  if (profile.phone) center(profile.phone, 9);
  if (profile.address) center(profile.address, 9);
  doc.moveDown(.7);
  const alignment = rtl ? { width, align: 'right' } : { width };
  doc.fillColor('#244895').fontSize(16).text(model.title, left, doc.y, { ...alignment, ...shaping(model.title) });
  if (model.caption) doc.fillColor('#50607b').fontSize(10).text(model.caption, left, doc.y, { ...alignment, ...shaping(model.caption) });
  doc.moveDown(.45);
  function keyValue(label, value) {
    doc.fontSize(10);
    if (rtl) {
      const labelWidth = width * .45;
      const valueWidth = width - labelWidth - 12;
      const labelOptions = { width: labelWidth, align: 'right', ...shaping(label) };
      const valueOptions = { width: valueWidth, align: 'right', ...shaping(value) };
      const height = Math.max(doc.heightOfString(label, labelOptions), doc.heightOfString(value, valueOptions));
      ensure(height);
      const top = doc.y;
      doc.fillColor('#172137').text(label, left + valueWidth + 12, top, labelOptions);
      doc.text(value, left, top, valueOptions);
      doc.y = top + height + 2;
      return;
    }
    const text = label + '  /  ' + value;
    ensure(doc.heightOfString(text, { width }));
    doc.fillColor('#172137').text(text, left, doc.y, { width });
  }
  for (const [label, value] of model.details) keyValue(label, value);
  if (model.headers.length) {
    doc.moveDown(.5);
    const columnWeights = { Qty: .58, Units: .58, Type: .72, Date: 1.24, Reference: 1.37, Item: 1.5, Product: 1.5, "Sale reference": 1.4, "Reference / note": 1.5 };
    const weights = model.headers.map((label, index) => columnWeights[model.originalHeaders?.[index] || label] || 1);
    const widths = weights.map(weight => width * weight / weights.reduce((sum, number) => sum + number, 0));
    function row(cells, heading) {
      const y = doc.y;
      const opts = index => ({ width: widths[index] - 11, lineGap: 0, align: rtl ? 'right' : 'left', ...shaping(cells[index]) });
      doc.fontSize(9);
      const height = 10 + Math.max(...cells.map((value, index) => doc.heightOfString(value, opts(index))));
      if (!heading && y + height > bottom()) {
        doc.addPage();
        row(model.headers, true);
      }
      const top = doc.y;
      if (heading) doc.rect(left, top, width, height).fill('#e7eefb');
      let x = rtl ? left + width : left;
      cells.forEach((value, index) => {
        if (rtl) x -= widths[index];
        doc.fillColor('#172137').text(value, x + 5, top + 4, opts(index));
        if (!rtl) x += widths[index];
      });
      doc.moveTo(left, top + height).lineTo(left + width, top + height).strokeColor('#e1e7ef').stroke();
      doc.x = left;
      doc.y = top + height;
    }
    ensure(48);
    row(model.headers, true);
    for (const values of model.rows) row(values, false);
    if (!model.rows.length) doc.fillColor('#50607b').fontSize(10).text(translate('No matching records', language), left, doc.y, alignment);
    doc.moveDown(.5);
  }
  for (const [label, value] of model.totals) keyValue(label, value);
  for (const note of model.notes) {
    doc.fontSize(10);
    ensure(doc.heightOfString(note, { width }) + 10);
    doc.moveDown(.35).fillColor('#50607b').text(note, left, doc.y, { width });
  }
  const footers = footerTexts(profile);
  doc.fontSize(9);
  ensure(40 + footers.reduce((height, footer) => height + doc.heightOfString(footer, { width }), 0));
  doc.moveDown(.65);
  for (const footer of footers) center(footer, 9);
  doc.moveDown(.45);
  center(company, 9);
  doc.fillColor('#244895').fontSize(9).text(site, left, doc.y, { width, align: 'center', link: 'https://' + site });
  doc.end();
}
export function printing(api, db, zone) {
  api.get('/print/report/:type', async (req, res) => {
    const model = await report(db, req, zone);
    const profile = await receiptProfile(db, req.user);
    sendPrint(req, res, model, profile, 'a4');
  });
  api.get('/print/:type/:id', async (req, res) => {
    choice(req.params.type, ['document', 'quotation', 'customer', 'customer-payment', 'cash-closing', 'ledger', 'stock'], 'Receipt type');
    const model = await printRecord(req, db, zone);
    const profile = await receiptProfile(db, req.user);
    const autoPrint = req.params.type === 'document' && req.query.auto === '1';
    sendPrint(req, res, model, profile, profile.paper, autoPrint);
  });
}
function urduPrintModel(model, forPdf) {
  const text = value => translate(value, 'ur');
  const currency = value => !forPdf && /^[-−]?PKR\s/.test(value) ? text(value) : value;
  return {
    ...model,
    title: text(model.title),
    caption: text(model.caption),
    originalHeaders: model.headers,
    headers: model.headers.map(text),
    details: model.details.map(([label, value]) => [text(label), !forPdf && label === 'Date' ? text(value) : currency(value)]),
    totals: model.totals.map(([label, value]) => [text(label), currency(value)]),
    rows: model.rows.map(row => row.map((value, index) =>
      ['Type', 'Status'].includes(model.headers[index]) || (!forPdf && model.headers[index] === 'Date') ? text(value) : currency(value)))
  };
}

function sendPrint(req, res, model, profile, defaultPaper, autoPrint = false) {
  const filename = model.title.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.pdf';
  const language = (req.get('cookie') || '').split(';').some(cookie => cookie.trim() === 'storecore_language=ur') ? 'ur' : 'en';
  if (language === 'ur') model = urduPrintModel(model, req.query.download === 'pdf');
  if (req.query.download === 'pdf') return pdf(res, model, profile, language, filename);
  const paper = choice(req.query.paper || defaultPaper, paperSizes, 'Paper format');
  if (autoPrint) {
    res.set('X-Frame-Options', 'SAMEORIGIN');
    const policy = res.get('Content-Security-Policy');
    res.set('Content-Security-Policy', policy.replace("frame-ancestors 'none'", "frame-ancestors 'self'"));
  }
  const url = new URL(req.originalUrl, 'http://localhost');
  url.searchParams.set('download', 'pdf');
  res.type('html').send(html(model, profile, paper, url.pathname + url.search, autoPrint, language));
}
