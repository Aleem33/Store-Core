import { randomBytes, randomUUID } from 'node:crypto';
import { hashPassword } from './auth.mjs';
import { dayStart, shiftDate } from './cash-days.mjs';
import { demoGuest, demoOwner, demoStore, publicDemoOwner, publicDemoStore } from './demo-accounts.mjs';
import { recordDoc } from './documents.mjs';
import { balance, ledger } from './store.mjs';
import { permissions, todayAt } from './validation.mjs';

const catalog = [
  ['Paracetamol 500 mg', 'Pain & fever', 210, 152, 72, 12],
  ['Ibuprofen 200 mg', 'Pain & fever', 320, 240, 48, 10],
  ['Cetirizine 10 mg', 'Allergy', 285, 208, 40, 8],
  ['Saline nasal spray', 'Allergy', 460, 335, 26, 6],
  ['Oral rehydration salts', 'Digestive care', 95, 62, 60, 12],
  ['Antacid tablets', 'Digestive care', 540, 390, 30, 8],
  ['Vitamin C tablets', 'Vitamins', 880, 645, 35, 8],
  ['Vitamin D3 capsules', 'Vitamins', 1150, 850, 22, 6],
  ['Children’s multivitamin', 'Vitamins', 1290, 950, 20, 6],
  ['Digital thermometer', 'Health devices', 1650, 1180, 14, 4],
  ['Blood glucose test strips', 'Health devices', 2250, 1680, 12, 4],
  ['First aid gauze pads', 'First aid', 180, 108, 45, 10],
  ['Adhesive bandage pack', 'First aid', 240, 150, 42, 10],
  ['Antiseptic wipes', 'First aid', 390, 260, 30, 8],
  ['Hand sanitizer 100 mL', 'Personal care', 350, 230, 32, 8],
  ['Sunscreen SPF 50', 'Personal care', 1480, 1080, 19, 5],
  ['Blood pressure monitor', 'Health devices', 7900, 6150, 6, 8],
  ['Disposable face masks', 'Personal care', 585, 385, 32, 8],
  ['Cotton wool roll', 'First aid', 195, 120, 34, 8],
  ['Glucose powder', 'Wellness', 410, 290, 24, 6]
];
function ean(index) {
  const base = '20001' + String(index + 1).padStart(7, '0');
  const weighted = [...base].reduce((sum, number, digit) => sum + Number(number) * (digit % 2 === 0 ? 1 : 3), 0);
  return base + (10 - weighted % 10) % 10;
}
export async function seedDemoPharmacy(db, zone) {
  await provisionDemo(db, zone, demoStore, demoOwner, 'pharmacy-owner@storecore.example', false);
  await provisionDemo(db, zone, publicDemoStore, publicDemoOwner, 'pharmacy-fixture@storecore.example', true);
}
async function provisionDemo(db, zone, demoStore, demoOwner, ownerEmail, publicPreview) {
  if (await db.one('SELECT id FROM stores WHERE id = ?', [demoStore])) return;
  const ownerHash = await hashPassword(randomBytes(32).toString('hex'));
  const guestHash = publicPreview ? await hashPassword(randomBytes(32).toString('hex')) : null;
  const today = todayAt(zone);
  const time = (days, hours = 10) => new Date(Math.min(Date.now(), Date.parse(dayStart(shiftDate(today, days), zone)) + hours * 3600000)).toISOString();
  try {
    await db.transaction(async tx => {
      if (await tx.one('SELECT id FROM stores WHERE id = ?', [demoStore])) return;
      await tx.run('INSERT INTO stores VALUES (?, ?, ?, ?, ?, ?)', [demoStore, 'Demo Pharmacy', '2099-12-31', 0, 'active', time(-8)]);
      await tx.run('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [demoOwner, demoStore, ownerEmail, 'Demo pharmacist', 'owner', '[]', ownerHash, 0, Number(!publicPreview)]);
      if (publicPreview) {
        await tx.run('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [demoGuest, demoStore, 'pharmacy-visitor@storecore.example', 'Demo visitor', 'demo', JSON.stringify(permissions), guestHash, 0, 1]);
      }
      await tx.run('INSERT INTO receipt_profiles VALUES (?, ?, ?, ?, ?, ?, ?)', [
        demoStore, 'Demo Pharmacy', '0300 000 0000', '12 Example Market, Lahore', 'Thank you for visiting.', 'Sample receipt for demonstration.', ''
      ]);
      await tx.run('INSERT INTO receipt_print_preferences VALUES (?, ?, ?)', [demoStore, 'thermal80', 0]);
      await sampleOperations(tx, today, time, zone, demoStore, demoOwner);
    });
  } catch (error) {
    if (['ER_DUP_ENTRY', 'ER_LOCK_DEADLOCK'].includes(error.code) && await db.one('SELECT id FROM stores WHERE id = ?', [demoStore])) return;
    throw error;
  }
}

async function sampleOperations(tx, today, time, zone, demoStore, demoOwner) {
  const cash = randomUUID();
  const bank = randomUUID();
  for (const [account, name, kind, opening] of [
    [cash, 'Main pharmacy till', 'cash', 2400000], [bank, 'Business bank (demo)', 'bank', 18000000]
  ]) {
    await tx.run('INSERT INTO accounts VALUES (?, ?, ?, ?, ?)', [account, demoStore, name, kind, 0]);
    await ledger(tx, demoStore, account, opening, 'opening', 'Demo opening balance', null, demoOwner, time(-8, 9));
  }
  const products = [];
  for (const [index, [name, category, price, cost, quantity, reorder]] of catalog.entries()) {
    const product = randomUUID();
    const batch = randomUUID();
    const lot = 'PH-' + String(index + 1).padStart(3, '0');
    const expiry = category === 'Health devices' || category === 'First aid' ? null : shiftDate(today, index === 4 ? 21 : 700 + index * 15);
    await tx.run('INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)',
      [product, demoStore, name, lot, ean(index), category, price * 100, reorder]);
    await tx.run('INSERT INTO batches VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [batch, demoStore, product, lot, expiry, cost * 100, quantity, time(-8, 10)]);
    products.push({ product, batch, name, unit: price * 100, cost: cost * 100, quantity });
  }
  for (const [batch, supplier, account] of [
    [products.slice(0, 10), 'Example Pharma Distributors', bank],
    [products.slice(10), 'Example Medical Wholesale', null]
  ]) {
    const items = batch.map(item => ({ ...item, unit: item.cost }));
    const total = items.reduce((sum, item) => sum + item.unit * item.quantity, 0);
    const invoice = await recordDoc(tx, { store: demoStore, kind: 'purchase', contact: supplier, total, outstanding: account ? 0 : total,
      account, source: null, user: demoOwner, lines: items, createdAt: time(-8, 10) });
    if (account) {
      await ledger(tx, demoStore, account, -total, 'purchase', invoice.reference, invoice.id, demoOwner, time(-8, 10));
    } else {
      const item = items.at(-1);
      const source = await tx.one('SELECT id FROM document_lines WHERE document_id = ? AND product_id = ?', [invoice.id, item.product]);
      const quantity = 2;
      const credit = item.unit * quantity;
      await tx.run('UPDATE batches SET available = available - ? WHERE id = ?', [quantity, item.batch]);
      await tx.run('UPDATE document_lines SET returned = ? WHERE id = ?', [quantity, source.id]);
      await tx.run('UPDATE documents SET outstanding_cents = outstanding_cents - ? WHERE id = ?', [credit, invoice.id]);
      await recordDoc(tx, { store: demoStore, kind: 'purchase_return', contact: supplier,
        total: credit, outstanding: 0, account: null, source: invoice.id, user: demoOwner,
        lines: [{ ...item, quantity, source: source.id }], createdAt: time(-3, 9),
        totals: { customer: null, subtotal: credit, lineDiscount: 0, bill: 0, paid: 0, credit } });
    }
  }
  const customers = [];
  for (const [index, name] of ['Sana Malik', 'Bilal Khan', 'Ayesha Shah', 'Omar Farooq', 'Hira Ahmed'].entries()) {
    const customer = { id: randomUUID(), name };
    await tx.run('INSERT INTO customers VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [customer.id, demoStore, name, '', 'customer-' + (index + 1) + '@example.test', '', 'Fictional demo customer', time(-7, 9)]);
    customers.push(customer);
  }
  async function sale(day, hours, selection, account, customer = null, unpaid = 0) {
    const lines = [];
    for (const [index, quantity, discount = 0] of selection) {
      const item = products[index];
      await tx.run('UPDATE batches SET available = available - ? WHERE id = ?', [quantity, item.batch]);
      lines.push({ ...item, quantity, discount });
    }
    const subtotal = lines.reduce((sum, line) => sum + line.unit * line.quantity, 0);
    const lineDiscount = lines.reduce((sum, line) => sum + line.discount, 0);
    const total = subtotal - lineDiscount;
    const paid = total - unpaid;
    const receipt = await recordDoc(tx, { store: demoStore, kind: 'sale', contact: customer?.name || 'Walk-in customer',
      total, outstanding: unpaid, account, source: null, user: demoOwner, lines, createdAt: time(day, hours),
      totals: { customer: customer?.id || null, subtotal, lineDiscount, bill: 0, paid, credit: 0 } });
    await ledger(tx, demoStore, account, paid, 'sale', receipt.reference, receipt.id, demoOwner, time(day, hours));
    return receipt;
  }
  await sale(-6, 10, [[0, 2], [4, 4]], cash, customers[0]);
  await sale(-5, 14, [[7, 2], [8, 1, 12900]], bank, customers[1]);
  const debt = await sale(-4, 11, [[9, 1], [10, 1]], cash, customers[2], 340000);
  await sale(-3, 10, [[17, 2], [12, 1], [18, 2]], cash);
  const original = await sale(-2, 12, [[15, 1], [16, 1]], bank, customers[3]);
  await sale(-1, 11, [[1, 2], [2, 1], [13, 2]], cash, customers[4]);
  const refundable = products[15];
  const source = await tx.one('SELECT id FROM document_lines WHERE document_id = ? AND product_id = ?', [original.id, refundable.product]);
  await tx.run('UPDATE document_lines SET returned = 1 WHERE id = ?', [source.id]);
  await tx.run('UPDATE batches SET available = available + 1 WHERE id = ?', [refundable.batch]);
  const refund = await recordDoc(tx, { store: demoStore, kind: 'sale_return', contact: customers[3].name,
    total: refundable.unit, outstanding: 0, account: bank, source: original.id, user: demoOwner,
    lines: [{ ...refundable, quantity: 1, source: source.id }], createdAt: time(-1, 13),
    totals: { customer: customers[3].id, subtotal: refundable.unit, lineDiscount: 0, bill: 0, paid: refundable.unit, credit: 0 } });
  await ledger(tx, demoStore, bank, -refundable.unit, 'sale_return', refund.reference, refund.id, demoOwner, time(-1, 13));
  const payment = randomUUID();
  const paymentRef = 'CP-DEMO-001';
  const amount = 70000;
  await tx.run('INSERT INTO customer_payments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [payment, demoStore, customers[2].id, cash, paymentRef, amount, 'Sample credit payment', time(-1, 15), demoOwner]);
  await tx.run('INSERT INTO customer_payment_items VALUES (?, ?, ?)', [payment, debt.id, amount]);
  await tx.run('UPDATE documents SET outstanding_cents = outstanding_cents - ? WHERE id = ?', [amount, debt.id]);
  await ledger(tx, demoStore, cash, amount, 'customer_payment', paymentRef, null, demoOwner, time(-1, 15));
  await ledger(tx, demoStore, cash, -65000, 'expense', 'Delivery expenses', null, demoOwner, time(-1, 17));

  const priorDay = shiftDate(today, -1);
  const start = dayStart(priorDay, zone);
  const expected = (await balance(tx, demoStore, cash)).balance_cents;
  const moves = await tx.one('SELECT COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents ELSE 0 END), 0) AS money_in, COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0) AS money_out FROM ledger WHERE store_id = ? AND account_id = ? AND created_at >= ?', [demoStore, cash, start]);
  const opening = Number(expected) - Number(moves.money_in) + Number(moves.money_out);
  await tx.run('INSERT INTO cash_closings VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [randomUUID(), demoStore, cash, priorDay, opening, moves.money_in, moves.money_out, expected, Number(expected) - 2000, 'Example till count', time(-1, 20), demoOwner]);

  await sale(0, 8, [[0, 1], [6, 1], [11, 3]], cash);
  const sample = products[18];
  await tx.run('UPDATE batches SET available = available - 1 WHERE id = ?', [sample.batch]);
  await tx.run('INSERT INTO stock_events VALUES (?, ?, ?, ?, ?, ?, ?)',
    [randomUUID(), demoStore, sample.batch, -1, 'Packaging damaged during count', time(-1, 16), demoOwner]);
  const quote = randomUUID();
  const quoteItem = products[9];
  await tx.run('INSERT INTO quotations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [quote, demoStore, 'QUO-DEMO-001', customers[0].id, customers[0].name, shiftDate(today, 14),
      'Sample quotation for two digital thermometers.', quoteItem.unit * 2, 0, 0, quoteItem.unit * 2, time(0, 8), demoOwner]);
  await tx.run('INSERT INTO quotation_lines VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [quote, 0, quoteItem.product, quoteItem.name, 2, quoteItem.unit, 0, quoteItem.unit * 2]);
}
