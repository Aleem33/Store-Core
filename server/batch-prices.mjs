export async function saveBatchPrice(tx, batch, price) {
  if (await tx.one('SELECT batch_id FROM batch_prices WHERE batch_id = ?', [batch])) {
    await tx.run('UPDATE batch_prices SET sale_cents = ? WHERE batch_id = ?', [price, batch]);
  } else {
    await tx.run('INSERT INTO batch_prices VALUES (?, ?)', [batch, price]);
  }
}
