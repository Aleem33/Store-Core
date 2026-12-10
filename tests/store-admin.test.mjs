import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../server/app.mjs';
import { removeDemoStores } from '../server/deletion.mjs';

test('monthly payment proof, JPG aliases, selected batches, and confirmed store deletion', async t => {
  const { app, db } = await createApp({ SQLITE_PATH: ':memory:', OWNER_EMAIL: 'platform@example.test', OWNER_INITIAL_PASSWORD: 'platform-test-pass' });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await db.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  function client() {
    let cookie = '';
    return async (path, method = 'GET', body, expected = 200) => {
      const response = await fetch(origin + path, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined });
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      const contentType = response.headers.get('content-type') || '';
      const data = contentType.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer());
      assert.equal(response.status, expected, Buffer.isBuffer(data) ? data.subarray(0, 256).toString() : JSON.stringify(data));
      return data;
    };
  }
  const platform = client();
  const admin = await platform('/api/login', 'POST', { email: 'platform@example.test', password: 'platform-test-pass' });
  await platform('/api/password', 'POST', { current_password: 'platform-test-pass', new_password: 'platform-test-verified' });
  assert.equal(admin.role, 'platform');
  const createStore = (name, expiry = '2099-01-01') =>
    platform('/api/platform/stores', 'POST', { name, owner_name: name, email: name.toLowerCase() + '@example.test', password: 'initial-test', expiry, due: '500' }, 201);
  const northStore = await createStore('North');
  const southStore = await createStore('South', '2000-01-01');
  async function signInStore(name) {
    const store = client();
    await store('/api/login', 'POST', { email: name + '@example.test', password: 'initial-test' });
    await store('/api/password', 'POST', { current_password: 'initial-test', new_password: 'new-test-pw' });
    return store;
  }
  const north = await signInStore('north');
  const south = await signInStore('south');

  const jpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
  const jpgAlias = 'data:image/jpg;base64,' + jpeg.toString('base64');
  await platform('/api/platform/payment', 'PUT', { bank: 'Test Bank', qr: jpgAlias });
  assert.deepEqual(await north('/api/payment-qr'), jpeg);
  assert.deepEqual(await south('/api/payment-qr'), jpeg);
  await platform('/api/platform/payment', 'PUT', { bank: 'Test Bank', qr: 'data:image/jpeg;base64,SGVsbG8=' }, 400);
  const month = admin.today.slice(0, 7);
  const proof = await south('/api/subscription/receipts', 'POST', { billing_month: month, receipt: jpgAlias }, 201);
  assert.equal(proof.status, 'submitted');
  assert.equal((await north('/api/subscription/receipts')).items.length, 0);
  await north('/api/subscription/receipts/' + proof.id + '/file', 'GET', undefined, 404);
  await south('/api/platform/payment-receipts', 'GET', undefined, 403);
  const matching = await platform('/api/platform/payment-receipts?month=' + month + '&status=submitted');
  assert.equal(matching.items[0].store_name, 'South');
  assert.deepEqual(await platform('/api/subscription/receipts/' + proof.id + '/file'), jpeg);
  await platform('/api/platform/payment-receipts/' + proof.id, 'PUT', { status: 'confirmed', review_note: 'Payment matched' });
  assert.equal((await south('/api/subscription/receipts')).items[0].status, 'confirmed');
  await south('/api/subscription/receipts', 'POST', { billing_month: month, receipt: jpgAlias }, 409);
  assert.equal((await south('/api/subscription')).expiry, '2000-01-01');

  const [cash] = await north('/api/accounts');
  const product = await north('/api/products', 'POST', { name: 'Tea', price: '100', barcode: '123456789', reorder_level: 0 }, 201);
  const invoice = await north('/api/purchases', 'POST', { contact: 'Distributor', invoice_number: 'TEST-SUP-306', invoice_date: '2026-12-01', items: [
    { product_id: product.id, quantity: 2, unit_cost: '50', lot: 'EARLY', expiry: '2090-01-01' },
    { product_id: product.id, quantity: 6, unit_cost: '65', sale_price: '120', lot: 'LATER', expiry: '2091-01-01' },
    { product_id: product.id, quantity: 50, unit_cost: '50', lot: 'EXPIRED', expiry: '2000-01-01' }
  ] }, 201);
  const savedInvoice = await north('/api/documents/' + invoice.id);
  assert.equal(savedInvoice.invoice_number, 'TEST-SUP-306');
  assert.equal(savedInvoice.invoice_date, '2026-12-01');
  assert.equal((await north('/api/documents?kind=purchase&q=TEST-SUP-306')).items[0].id, invoice.id);
  const batches = (await north('/api/products/' + product.id + '/sale-batches')).items;
  assert.deepEqual(batches.map(item => item.lot), ['EARLY', 'LATER']);
  await north('/api/sales', 'POST', { account_id: cash.id, items: [{ product_id: product.id, batch_id: batches[0].id, quantity: 3 }] }, 409);
  const customer = await north('/api/customers', 'POST', { name: 'Test Customer' }, 201);
  await north('/api/receipt-settings', 'PUT', { name: 'North receipts', paper: 'thermal58', auto_print: true });
  const sale = await north('/api/sales', 'POST', { account_id: cash.id, customer_id: customer.id, paid: '250', items: [
    { product_id: product.id, batch_id: batches[0].id, quantity: 1, discount: { mode: 'percent', value: '10' } },
    { product_id: product.id, batch_id: batches[1].id, quantity: 3, discount: { mode: 'pkr', value: '15' } }
  ], discount: { mode: 'pkr', value: '5' } }, 201);
  assert.equal(sale.total_cents, 43000);
  assert.deepEqual(sale.print, { paper: 'thermal58', auto_print: true });
  const details = await north('/api/documents/' + sale.id);
  assert.equal(details.items.find(item => item.lot === 'LATER').quantity, 3);
  assert.equal(details.items.find(item => item.lot === 'LATER').unit_cents, 12000);
  const originalCost = (await north('/api/documents/' + invoice.id)).items.find(item => item.lot === 'LATER');
  assert.equal(originalCost.unit_cents, 6500);
  await north('/api/batches/' + batches[1].id, 'PUT', { lot: 'LATER', expiry: '2091-01-01', sale_price: '130' });
  await north('/api/sales', 'POST', { account_id: cash.id, items: [{ product_id: product.id, batch_id: batches[1].id, quantity: 1, unit_cents: 12000 }] }, 409);
  assert.equal((await north('/api/documents/' + sale.id)).items.find(item => item.lot === 'LATER').unit_cents, 12000);
  await north('/api/customers/' + customer.id + '/payments', 'POST', { account_id: cash.id, amount: '25' }, 201);
  await north('/api/documents/' + sale.id + '/return', 'POST', { items: [{ line_id: details.items[0].id, quantity: 1 }] }, 201);
  await north('/api/quotations', 'POST', { customer_id: customer.id, items: [{ product_id: product.id, quantity: 5 }] }, 201);
  await north('/api/cash-closings', 'POST', { account_id: cash.id, business_date: admin.today, counted: '200' }, 201);
  const current = (await north('/api/batches')).items.find(row => row.lot === 'LATER');
  await north('/api/batches/' + current.id, 'PUT', { lot: current.lot, expiry: current.expiry, delta: '1', reason: 'Test stock count' });
  await north('/api/subscription/receipts', 'POST', { billing_month: month, receipt: jpgAlias }, 201);
  await north('/api/platform/stores/' + northStore.id, 'DELETE', { confirmation: 'North' }, 403);
  await platform('/api/platform/stores/' + northStore.id, 'DELETE', { confirmation: 'wrong' }, 400);
  await platform('/api/platform/stores/' + northStore.id, 'DELETE', { confirmation: 'North' });
  await north('/api/session', 'GET', undefined, 401);
  assert.equal(await db.one('SELECT id FROM documents WHERE id = ?', [invoice.id]), undefined);
  assert.equal(await db.one('SELECT id FROM products WHERE id = ?', [product.id]), undefined);
  assert.deepEqual((await platform('/api/platform/stores')).items.map(row => row.id), [southStore.id]);
  assert.deepEqual(await platform('/api/subscription/receipts/' + proof.id + '/file'), jpeg);
  await createStore('North');

  for (const id of ['017b5327-0cf6-48b3-b213-7ca591c224ae', '4dfb03c9-52f0-4fac-8146-a9bdf7b680b4']) {
    await db.run('INSERT INTO stores VALUES (?, ?, ?, ?, ?, ?)', [id, 'Old sample', '2099-01-01', 0, 'active', new Date().toISOString()]);
  }
  await removeDemoStores(db);
  await removeDemoStores(db);
  assert.equal((await platform('/api/platform/stores')).items.length, 2);

  const firstVisitor = client();
  const secondVisitor = client();
  await platform('/api/demo/start', 'POST', {}, 409);
  const first = await firstVisitor('/api/demo/start', 'POST', {});
  const second = await secondVisitor('/api/demo/start', 'POST', {});
  assert.equal(first.store_name, 'Demo Super Mart');
  assert.equal(first.public_demo, true);
  assert.notEqual(first.store_id, second.store_id);
  assert.equal((await firstVisitor('/api/demo/start', 'POST', {})).store_id, first.store_id);
  assert.equal((await firstVisitor('/api/session')).store_id, first.store_id);
  await firstVisitor('/api/platform/stores', 'GET', undefined, 403);
  await firstVisitor('/api/payment-qr', 'GET', undefined, 403);
  await firstVisitor('/api/staff', 'POST', {}, 403);
  await firstVisitor('/api/demo/return', 'POST', {}, 403);

  const [firstRice] = (await firstVisitor('/api/products?q=Basmati')).items;
  const [secondRice] = (await secondVisitor('/api/products?q=Basmati')).items;
  const [firstBatch] = (await firstVisitor('/api/products/' + firstRice.id + '/sale-batches')).items;
  const [secondBatch] = (await secondVisitor('/api/products/' + secondRice.id + '/sale-batches')).items;
  assert.notEqual(firstBatch.id, secondBatch.id);
  const [demoCash] = await firstVisitor('/api/accounts');
  await firstVisitor('/api/sales', 'POST', { account_id: demoCash.id, items: [{ product_id: firstRice.id, batch_id: firstBatch.id, quantity: 1 }] }, 201);
  assert.equal((await firstVisitor('/api/products/' + firstRice.id + '/sale-batches')).items[0].available, firstBatch.available - 1);
  assert.deepEqual((await secondVisitor('/api/products/' + secondRice.id + '/sale-batches')).items[0], secondBatch);
  assert.equal((await platform('/api/platform/stores')).items.length, 2);

  await db.run('UPDATE public_demo_stores SET expires = 0 WHERE store_id = ?', [first.store_id]);
  await db.run('UPDATE sessions SET expires = 0 WHERE user_id = ?', [first.id]);
  await firstVisitor('/api/session', 'GET', undefined, 401);
  const nextDemo = await firstVisitor('/api/demo/start', 'POST', {});
  assert.notEqual(nextDemo.store_id, first.store_id);
  assert.equal(await db.one('SELECT id FROM stores WHERE id = ?', [first.store_id]), undefined);
  await secondVisitor('/api/logout', 'POST', {});
  await secondVisitor('/api/session', 'GET', undefined, 401);
});
