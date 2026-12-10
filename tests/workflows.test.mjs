import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../server/index.mjs';

test('Store onboarding, checkout, returns, accounts and store access', async t => {
  const config = { SQLITE_PATH: ':memory:', OWNER_EMAIL: 'owner@example.test', OWNER_INITIAL_PASSWORD: 'local-owner-seed' };
  const { app, db } = await createApp(config);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.on('listening', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await db.close(); });
  const root = 'http://127.0.0.1:' + server.address().port;
  function client() {
    let cookie = '';
    return {
      async request(path, method = 'GET', body, expected = 200, headers = {}) {
        const response = await fetch(root + '/api' + path, {
          method, headers: { cookie, ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined
        });
        if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
        const data = await response.json();
        assert.equal(response.status, expected, JSON.stringify(data));
        return data;
      },
      async login(email, initial, next, expected = 200) {
        const result = await this.request('/login', 'POST', { email, password: initial }, expected);
        if (next) {
          assert.equal(result.must_change, true);
          await this.request('/password', 'POST', { current_password: initial, new_password: next });
        }
        return result;
      }
    };
  }
  const admin = client();
  await admin.login(config.OWNER_EMAIL, config.OWNER_INITIAL_PASSWORD, 'local-owner-final');
  const first = await admin.request('/platform/stores', 'POST', { name: 'North Store', owner_name: 'North Owner', email: 'north@example.test', password: 'temp12', expiry: '2099-01-01', due: '1500.50' }, 201);
  const second = await admin.request('/platform/stores', 'POST', { name: 'South Store', owner_name: 'South Owner', email: 'south@example.test', password: 'temp34', expiry: '2099-01-01', due: '900' }, 201);
  await admin.request('/platform/payment', 'PUT', { bank: 'Test Bank', account: 'PK00TEST' });
  const north = client();
  const south = client();
  await north.login('north@example.test', 'temp12', 'north-only');
  await south.login('south@example.test', 'temp34', 'south-only');
  assert.equal((await north.request('/subscription')).due_cents, 150050);
  const [cash] = await north.request('/accounts');
  await north.request('/ledger', 'POST', { kind: 'income', account_id: cash.id, amount: '10000', note: 'Opening till' }, 201);
  const bank = await north.request('/accounts', 'POST', { name: 'Business bank', kind: 'bank', opening: '0' }, 201);
  await north.request('/ledger', 'POST', { kind: 'transfer', account_id: cash.id, destination_id: bank.id, amount: '500', note: 'Deposit' }, 201);
  const product = await north.request('/products', 'POST', { name: 'Tea', barcode: '0012345', sku: 'N01', price: '250', reorder_level: 2 }, 201);
  assert.equal((await south.request('/products?barcode=0012345')).items.length, 0);
  await south.request('/products', 'POST', { name: 'Tea', barcode: '0012345', price: '200', reorder_level: 1 }, 201);
  const purchase = await north.request('/purchases', 'POST', { contact: 'Supplier', items: [
    { product_id: product.id, lot: 'current', unit_cost: '100', quantity: 2 },
    { product_id: product.id, lot: 'expired', expiry: '2000-01-01', unit_cost: '90', quantity: 5 }
  ] }, 201);
  const payload = { account_id: cash.id, items: [{ product_id: product.id, quantity: 1 }] };
  const retry = { 'Idempotency-Key': randomUUID() };
  const sale = await north.request('/sales', 'POST', payload, 201, retry);
  assert.equal(sale.id, (await north.request('/sales', 'POST', payload, 201, retry)).id);
  await north.request('/sales', 'POST', { ...payload, items: [{ product_id: product.id, quantity: 2 }] }, 409);
  assert.equal((await north.request('/products?barcode=0012345')).items[0].stock, 1);
  await south.request('/documents/' + sale.id, 'GET', undefined, 404);
  const original = await north.request('/documents/' + sale.id);
  assert.equal(original.items[0].lot, 'current');
  const returnSale = { items: [{ line_id: original.items[0].id, quantity: 1 }] };
  await north.request('/documents/' + sale.id + '/return', 'POST', returnSale, 201);
  await north.request('/documents/' + sale.id + '/return', 'POST', returnSale, 409);
  assert.equal((await north.request('/products?barcode=0012345')).items[0].stock, 2);
  const bill = await north.request('/documents/' + purchase.id);
  const line = bill.items.find(item => item.lot === 'current');
  await north.request('/documents/' + purchase.id + '/return', 'POST', { items: [{ line_id: line.id, quantity: 1 }] }, 201);
  assert.equal((await north.request('/documents/' + purchase.id)).outstanding_cents, 55000);
  await north.request('/documents/' + purchase.id + '/pay', 'POST', { account_id: bank.id, amount: '499' });
  assert.equal((await north.request('/documents/' + purchase.id)).outstanding_cents, 5100);
  const staff = await north.request('/staff', 'POST', { name: 'Clerk', email: 'clerk@example.test', password: 'A! b?1', permissions: ['pos'] }, 201);
  const clerk = client();
  await clerk.login('clerk@example.test', 'A! b?1', 'clerk-final');
  await clerk.request('/ledger', 'GET', undefined, 403);
  await clerk.request('/subscription', 'GET', undefined, 403);
  await clerk.request('/payment-qr', 'GET', undefined, 403);
  await clerk.request('/purchases', 'POST', { items: [] }, 403);
  await north.request('/staff/' + staff.id + '/reset', 'POST', { password: 'new123' });
  await clerk.request('/session', 'GET', undefined, 401);
  await clerk.login('clerk@example.test', 'new123', 'clerk-updated');
  await admin.request('/platform/stores/' + first.id, 'PUT', { name: 'North Store', expiry: '2000-01-01', due: '1500.50', status: 'active' });
  await north.request('/products', 'GET', undefined, 423);
  assert.equal((await north.request('/subscription')).bank, 'Test Bank');
  await admin.request('/platform/stores/' + second.id + '/reset', 'POST', { password: 'reset!' });
  await south.request('/session', 'GET', undefined, 401);
  await south.login('south@example.test', 'reset!', 'south-recovered');
});
