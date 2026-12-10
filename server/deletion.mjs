import { reject, selectRow } from './validation.mjs';

const removedDemoStores = ['017b5327-0cf6-48b3-b213-7ca591c224ae', '4dfb03c9-52f0-4fac-8146-a9bdf7b680b4'];
const documents = '(SELECT id FROM documents WHERE store_id = ?)';
const documentLines = '(SELECT id FROM document_lines WHERE document_id IN ' + documents + ')';

export async function deleteStore(db, storeId, confirmation) {
  return db.transaction(async tx => {
    const store = selectRow(await tx.one('SELECT name FROM stores WHERE id = ?' + tx.lock, [storeId]), 'Store');
    if (confirmation !== store.name) reject(400, 'Enter the exact store name to confirm deletion.');
    const steps = [
      'DELETE FROM subscription_receipts WHERE store_id = ?',
      'DELETE FROM customer_payment_items WHERE payment_id IN (SELECT id FROM customer_payments WHERE store_id = ?)',
      'DELETE FROM customer_payments WHERE store_id = ?',
      'DELETE FROM quotation_lines WHERE quotation_id IN (SELECT id FROM quotations WHERE store_id = ?)',
      'DELETE FROM quotations WHERE store_id = ?',
      'DELETE FROM ledger WHERE store_id = ?',
      'DELETE FROM cash_closings WHERE store_id = ?',
      'DELETE FROM stock_events WHERE store_id = ?',
      'DELETE FROM document_line_totals WHERE line_id IN ' + documentLines,
      'UPDATE document_lines SET source_line_id = NULL WHERE document_id IN ' + documents + ' AND source_line_id IS NOT NULL',
      'DELETE FROM document_lines WHERE document_id IN ' + documents,
      'DELETE FROM document_totals WHERE document_id IN ' + documents,
      'UPDATE documents SET source_id = NULL WHERE store_id = ? AND source_id IS NOT NULL',
      'DELETE FROM documents WHERE store_id = ?',
      'DELETE FROM customers WHERE store_id = ?',
      'DELETE FROM batches WHERE store_id = ?',
      'DELETE FROM products WHERE store_id = ?',
      'DELETE FROM accounts WHERE store_id = ?',
      'DELETE FROM receipt_print_preferences WHERE store_id = ?',
      'DELETE FROM receipt_profiles WHERE store_id = ?',
      'DELETE FROM mutation_receipts WHERE store_id = ?',
      'DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE store_id = ?)',
      'DELETE FROM users WHERE store_id = ?',
      'DELETE FROM stores WHERE id = ?'
    ];
    for (const sql of steps) await tx.run(sql, [storeId]);
    return { ok: true };
  });
}

export async function removeExpiredPublicDemos(db, now) {
  const expired = await db.all('SELECT store_id FROM public_demo_stores WHERE expires <= ? ORDER BY expires LIMIT 12', [now]);
  for (const demo of expired) {
    try { await deleteStore(db, demo.store_id, 'Demo Super Mart'); }
    catch (error) { if (error.status !== 404) throw error; }
  }
}

export async function removeDemoStores(db) {
  for (const storeId of removedDemoStores) {
    const store = await db.one('SELECT name FROM stores WHERE id = ?', [storeId]);
    if (!store) continue;
    try { await deleteStore(db, storeId, store.name); }
    catch (error) { if (error.status !== 404) throw error; }
  }
}
