import { choice } from './validation.mjs';

export const paperSizes = ['a4', 'thermal58', 'thermal80'];
export const defaultReceiptPreferences = { paper: 'a4', auto_print: false };

export function receiptPaper(value) {
  return choice(value, paperSizes, 'Receipt paper size');
}
export async function receiptPreferences(db, storeId) {
  const row = await db.one('SELECT paper, auto_print FROM receipt_print_preferences WHERE store_id = ?', [storeId]);
  return row ? { paper: row.paper, auto_print: Boolean(row.auto_print) } : defaultReceiptPreferences;
}
export async function saveReceiptPreferences(tx, store, values) {
  if (!Object.hasOwn(values, 'paper') && !Object.hasOwn(values, 'auto_print')) return;
  const current = await tx.one('SELECT paper, auto_print FROM receipt_print_preferences WHERE store_id = ?', [store]);
  const paper = receiptPaper(values.paper ?? current?.paper ?? defaultReceiptPreferences.paper);
  const autoPrint = Object.hasOwn(values, 'auto_print')
    ? choice(values.auto_print, [true, false], 'Automatic printing')
    : Boolean(current?.auto_print);
  if (current) await tx.run('UPDATE receipt_print_preferences SET paper = ?, auto_print = ? WHERE store_id = ?', [paper, Number(autoPrint), store]);
  else await tx.run('INSERT INTO receipt_print_preferences VALUES (?, ?, ?)', [store, paper, Number(autoPrint)]);
}
