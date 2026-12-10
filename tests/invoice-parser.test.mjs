import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseInvoice } from '../public/invoice-parser.mjs';

function text(value, x, y) {
  return { text: value, score: 0.99, poly: [[x, y], [x + 38, y], [x + 38, y + 16], [x, y + 16]] };
}

test('OCR boxes populate editable receipt fields and exclude financial summary rows', () => {
  const scan = parseInvoice([
    text('Supplier: City Wholesale', 10, 10), text('Invoice No: WH-154', 10, 40),
    text('Date: 11/12/2026', 10, 70), text('Item', 10, 100), text('Qty', 450, 101),
    text('Rate', 540, 99), text('Amount', 660, 100),
    text('Basmati Rice 5 kg', 10, 130), text('2', 450, 131), text('1,320.50', 540, 129), text('2,641.00', 660, 130),
    text('Fresh Milk 1 L 3 200.00 600.00 Batch M18 Exp 27/12/2026', 10, 160),
    text('Subtotal 3,241.00', 450, 190), text('Tax 50.00', 450, 220),
    text('Grand total PKR 3,291.00', 450, 250), text('Cash 3,300.00', 450, 280)
  ]);
  assert.equal(scan.supplier, 'City Wholesale');
  assert.equal(scan.invoice_number, 'WH-154');
  assert.equal(scan.invoice_date, '2026-12-11');
  assert.equal(scan.total, '3291.00');
  assert.deepEqual(scan.items, [
    { name: 'Basmati Rice 5 kg', quantity: '2', unit_cost: '1320.50', line_amount: '2641.00', lot: '', expiry: '' },
    { name: 'Fresh Milk 1 L', quantity: '3', unit_cost: '200.00', line_amount: '600.00', lot: 'M18', expiry: '2026-12-27' }
  ]);
});

test('unclear price columns require an explicit unit cost', () => {
  const scan = parseInvoice([
    text('Item Rate Qty Amount', 10, 10),
    text('Basmati Rice 500.00 2 1,000.00', 10, 40),
    text('Fresh Milk 600.00 3', 10, 70)
  ]);
  assert.equal(scan.items[0].unit_cost, '500.00');
  assert.equal(scan.items[0].quantity, '2');
  assert.equal(scan.items[1].unit_cost, '');
  assert.equal(scan.items[1].quantity, '3');
});
