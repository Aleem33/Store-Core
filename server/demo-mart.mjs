import { randomBytes, randomUUID } from 'node:crypto';
import { hashPassword } from './auth.mjs';
import { saveBatchPrice } from './batch-prices.mjs';
import { shiftDate } from './cash-days.mjs';
import { demoOwner, demoStore } from './demo-accounts.mjs';
import { recordDoc } from './documents.mjs';
import { ledger } from './store.mjs';
import { todayAt } from './validation.mjs';

const products = [
  ['Basmati Rice 5 kg', 'Pantry', 1320, 1510],
  ['Fresh Milk 1 L', 'Dairy', 200, 245],
  ['Sunflower Oil 1 L', 'Pantry', 485, 570],
  ['White Sugar 1 kg', 'Pantry', 146, 169],
  ['Black Tea 450 g', 'Beverages', 820, 965],
  ['Masoor Dal 1 kg', 'Pantry', 286, 345],
  ['Plain Yogurt 500 g', 'Dairy', 184, 219],
  ['Orange Juice 1 L', 'Beverages', 310, 375],
  ['Dishwashing Liquid 500 mL', 'Household', 315, 399],
  ['Laundry Powder 1 kg', 'Household', 490, 580],
  ['Butter Cookies 300 g', 'Snacks', 320, 395],
  ['Table Salt 800 g', 'Pantry', 75, 99]
];
function barcode(index) {
  const digits = '20002' + String(index + 1).padStart(7, '0');
  const sum = [...digits].reduce((total, digit, position) => total + Number(digit) * (position % 2 === 0 ? 1 : 3), 0);
  return digits + (10 - sum % 10) % 10;
}
export async function seedDemoMart(db, zone) {
  if (await db.one('SELECT id FROM stores WHERE id = ?', [demoStore])) return;
  const hash = await hashPassword(randomBytes(32).toString('hex'));
  const today = todayAt(zone);
  const recent = new Date().toISOString();
  const earlier = new Date(Date.now() - 2 * 86400000).toISOString();
  const till = randomUUID();
  const bank = randomUUID();
  try {
    await db.transaction(async tx => {
      await tx.run('INSERT INTO stores VALUES (?, ?, ?, ?, ?, ?)', [demoStore, 'Demo Super Mart', '2099-12-31', 0, 'active', earlier]);
      await tx.run('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [demoOwner, demoStore, 'supermart@storecore.example', 'Demo manager', 'owner', '[]', hash, 0, 1]);
      await tx.run('INSERT INTO receipt_profiles VALUES (?, ?, ?, ?, ?, ?, ?)', [demoStore, 'Demo Super Mart', '', '', 'Sample sales receipt', 'Thank you for shopping.', '']);
      await tx.run('INSERT INTO receipt_print_preferences VALUES (?, ?, ?)', [demoStore, 'thermal80', 0]);
      await tx.run('INSERT INTO accounts VALUES (?, ?, ?, ?, ?)', [till, demoStore, 'Cash in hand', 'cash', 0]);
      await tx.run('INSERT INTO accounts VALUES (?, ?, ?, ?, ?)', [bank, demoStore, 'Demo bank account', 'bank', 0]);
      await ledger(tx, demoStore, till, 2500000, 'opening', 'Opening till balance', null, demoOwner, earlier);
      await ledger(tx, demoStore, bank, 15000000, 'opening', 'Opening bank balance', null, demoOwner, earlier);
      const purchases = [[], []];
      const examples = [];
      for (const [index, [name, category, cost, sale]] of products.entries()) {
        const product = randomUUID();
        const sku = 'SM-' + String(index + 1).padStart(3, '0');
        await tx.run('INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)', [product, demoStore, name, sku, barcode(index), category, sale * 100, 5]);
        for (const [lot, lines] of purchases.entries()) {
          const batch = randomUUID();
          const unit = (cost + lot * Math.max(8, Math.floor(cost * .12))) * 100;
          const price = (sale + lot * Math.max(15, Math.floor(sale * .12))) * 100;
          const quantity = (lot ? 30 : 15) + index % 4;
          const expiry = category === 'Household' ? null : shiftDate(today, (category === 'Dairy' ? 18 : 125) + 14 * lot);
          await tx.run('INSERT INTO batches VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [batch, demoStore, product, sku + (lot ? '-B' : '-A'), expiry, unit, quantity, lot ? recent : earlier]);
          await saveBatchPrice(tx, batch, price);
          lines.push({ batch, product, name, quantity, unit });
          if (index === 0 || index === 1) examples.push({ batch, product, name, quantity: lot + 1, unit: price });
        }
      }
      for (const [position, lines] of purchases.entries()) {
        const total = lines.reduce((sum, line) => sum + line.unit * line.quantity, 0);
        const purchase = await recordDoc(tx, { kind: 'purchase', store: demoStore, contact: 'Example Wholesale', total,
          outstanding: position === 0 ? 0 : total, account: position === 0 ? bank : null, source: null, user: demoOwner, lines, createdAt: position ? recent : earlier });
        if (!position) await ledger(tx, demoStore, bank, -total, 'purchase', purchase.reference, purchase.id, demoOwner, earlier);
      }
      const customer = randomUUID();
      await tx.run('INSERT INTO customers VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [customer, demoStore, 'Demo customer', '', '', '', 'Sample credit account', recent]);
      for (const [index, lines] of [examples.slice(0, 2), examples.slice(2)].entries()) {
        const total = lines.reduce((sum, line) => sum + line.unit * line.quantity, 0);
        for (const line of lines) await tx.run('UPDATE batches SET available = available - ? WHERE id = ?', [line.quantity, line.batch]);
        const outstanding = index ? Math.floor(total / 2) : 0;
        const receipt = await recordDoc(tx, { kind: 'sale', store: demoStore, contact: index ? 'Demo customer' : 'Walk-in customer',
          total, outstanding, account: till, source: null, user: demoOwner, lines, createdAt: recent,
          totals: { customer: index ? customer : null, subtotal: total, paid: total - outstanding, credit: 0, lineDiscount: 0, bill: 0 } });
        await ledger(tx, demoStore, till, total - outstanding, 'sale', receipt.reference, receipt.id, demoOwner, recent);
      }
    });
  } catch (error) {
    if (['ER_DUP_ENTRY', 'ERR_SQLITE_ERROR'].includes(error.code) && await db.one('SELECT id FROM stores WHERE id = ?', [demoStore])) return;
    throw error;
  }
}
