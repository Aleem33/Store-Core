// PaddleOCR supplies individual text boxes. Group boxes that share a baseline
// before trying to read invoice columns.
function receiptRows(items) {
  const boxes = items.flatMap(item => {
    const text = (item.text || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
    if (!text || !Array.isArray(item.poly) || item.poly.length < 4 || item.score < 0.35) return [];
    const x = Math.min(...item.poly.map(point => point[0]));
    const top = Math.min(...item.poly.map(point => point[1]));
    const bottom = Math.max(...item.poly.map(point => point[1]));
    return [{ text, x, center: (top + bottom) / 2, height: bottom - top }];
  }).sort((a, b) => a.center - b.center || a.x - b.x);
  const rows = [];
  for (const box of boxes) {
    const last = rows.at(-1);
    if (last && Math.abs(last.center - box.center) < Math.max(3, Math.min(last.height, box.height) * 0.55)) {
      last.boxes.push(box);
    } else {
      rows.push({ center: box.center, height: box.height, boxes: [box] });
    }
  }
  return rows.map(row => row.boxes.sort((a, b) => a.x - b.x).map(box => box.text).join(' '));
}

const currency = /(?:\b(?:PKR|RS)\.?\s*|₨\s*)/gi;
const number = /(?<![\w.,/-])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?(?![\w.,/-])/g;
const totals = /^(?:(?:sub|net|grand|invoice|bill)\s*)?total\b|^(?:amount\s+(?:due|payable)|balance\s+due)\b/i;
const skip = /^(?:tax invoice|invoice|receipt|date|time|page|phone|tel|mobile|cell|gst\b|sales tax|tax\b|discount|cash|change\b|tender|rounding|paid\b|payment|ntn\b|strn\b|customer|sold to|thank you|www\.|https?:)/i;
const header = /\b(?:qty|quantity)\b/i;
const rate = /\b(?:rate|unit\s+(?:cost|price)|price)\b/i;

function isoDate(value) {
  if (!value) return '';
  const parts = value.split(/[./-]/);
  const [year, month, day] = parts[0].length === 4 ? parts : [parts[2], parts[1], parts[0]];
  if (year.length !== 4) return '';
  const result = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-');
  const timestamp = Date.parse(result + 'T00:00:00Z');
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === result ? result : '';
}

function rowItem(raw, rateFirst) {
  const lot = raw.match(/\b(?:batch|lot)\s*(?:(?:no\.?|number|#)\s*)?[:#]?\s*([A-Z\d][A-Z\d./-]{0,39})/i)?.[1] || '';
  const expiryPattern = /\b(?:exp(?:iry)?(?:\s+date)?)\s*[:#]?\s*(\d{1,4}[./-]\d{1,2}[./-]\d{2,4})/i;
  const expiry = isoDate(raw.match(expiryPattern)?.[1]);
  const row = raw.replace(expiryPattern, '').replace(/\b(?:batch|lot)\s*(?:(?:no\.?|number|#)\s*)?[:#]?\s*[A-Z\d][A-Z\d./-]{0,39}/i, '')
    .replace(currency, '').replace(/\b(?:pcs|units|ea)\b/gi, '').replace(/\s+(?:x|×)\s+/gi, ' ').trim();
  const matches = [...row.matchAll(number)];
  const suffix = [];
  let end = row.length;
  for (const match of matches.reverse()) {
    if (row.slice(match.index + match[0].length, end).trim()) break;
    suffix.unshift(match);
    end = match.index;
    if (suffix.length === 3) break;
  }
  if (suffix.length < 2) return null;
  const label = row.slice(0, suffix[0].index).replace(/^\s*\d{1,3}[.)]?\s+(?=\p{L})/u, '').trim();
  if (!/\p{L}/u.test(label)) return null;
  const values = suffix.map(match => Number(match[0].replaceAll(',', '')));
  const [a, b, lineAmount] = values;
  const quantity = rateFirst ? b : a;
  const cost = rateFirst ? a : b;
  // Two numeric columns can mean quantity + amount or quantity + unit price.
  // Leave the cost blank in this case so the reviewer checks the source receipt.
  return {
    name: label.slice(0, 150), quantity: Number.isInteger(quantity) && quantity > 0 && quantity <= 1_000_000 ? String(quantity) : '',
    unit_cost: lineAmount === undefined ? '' : cost.toFixed(2),
    line_amount: (lineAmount ?? (rateFirst ? a : b)).toFixed(2), lot, expiry
  };
}

export function parseInvoice(items) {
  return parseInvoicePages([items]);
}

export function parseInvoicePages(pages) {
  const pageLines = pages.map(receiptRows);
  const lines = pageLines.flat();
  let supplier = '';
  let invoiceNumber = '';
  let invoiceDate = '';
  let detectedTotal = '';
  let rateFirst = false;
  let labeledSupplier = false;
  const detected = [];
  for (const line of lines) {
    const vendor = line.match(/^(?:supplier|vendor|seller)\s*:\s*(.+)$/i);
    if (vendor) {
      supplier = vendor[1].slice(0, 150);
      labeledSupplier = true;
    }
    const reference = line.match(/\b(?:invoice|bill|receipt)\s*(?:no\.?|number|#|ref\.?)\s*[:#]?\s*([\w/-]+)/i);
    if (!invoiceNumber && reference) invoiceNumber = reference[1].slice(0, 100);
    const date = line.match(/\bdate\s*[:#]?\s*(\d{1,4}[./-]\d{1,2}[./-]\d{2,4})/i);
    if (!invoiceDate && date) invoiceDate = isoDate(date[1]);
    if (totals.test(line)) {
      const amount = [...line.replace(currency, '').matchAll(number)].at(-1)?.[0];
      if (amount && !/^\s*sub\s*total/i.test(line)) detectedTotal = Number(amount.replaceAll(',', '')).toFixed(2);
      continue;
    }
    if (header.test(line) && /\b(?:item|description|product|amount|rate|price)\b/i.test(line) && !/\d/.test(line)) {
      rateFirst = line.search(rate) >= 0 && line.search(rate) < line.search(header);
      continue;
    }
    if (vendor || skip.test(line) || /\b(?:invoice date|invoice no|tax invoice)\b/i.test(line)) continue;
    const item = rowItem(line, rateFirst);
    if (item) detected.push(item);
    else if (!detected.length && !labeledSupplier && !supplier && /\p{L}{2}/u.test(line)) supplier = line.slice(0, 150);
  }
  return {
    supplier, invoice_number: invoiceNumber, invoice_date: invoiceDate, total: detectedTotal,
    items: detected.slice(0, 100), truncated: detected.length > 100,
    text: (pageLines.length === 1 ? lines.join('\n') : pageLines.map((page, i) => ['Page ' + (i + 1), ...page].join('\n')).join('\n\n')).slice(0, 20_000)
  };
}
