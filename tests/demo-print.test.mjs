import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../server/app.mjs';
import { seedDemoPharmacy } from '../server/demo-pharmacy.mjs';

test('demo isolation, platform return and store-specific automatic print settings', async t => {
  const { app, db } = await createApp({ SQLITE_PATH: ':memory:', OWNER_EMAIL: 'platform@example.test', OWNER_INITIAL_PASSWORD: 'platform-test-only' });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await db.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  function client() {
    const cookies = new Map();
    return async (endpoint, { method = 'GET', body, status = 200 } = {}) => {
      const response = await fetch(origin + endpoint, {
        method, headers: { cookie: [...cookies].map(pair => pair.join('=')).join('; '), ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body && JSON.stringify(body)
      });
      for (const cookie of response.headers.getSetCookie()) {
        const [name, value] = cookie.split(';', 1)[0].split('=');
        if (value) cookies.set(name, value);
        else cookies.delete(name);
      }
      const data = response.headers.get('content-type')?.includes('json') ? await response.json() : await response.text();
      assert.equal(response.status, status, JSON.stringify(data));
      return { data, headers: response.headers };
    };
  }
  const post = (body = {}, status = 200) => ({ method: 'POST', body, status });
  const get = async (client, path) => (await client(path)).data;
  const visitor = client();
  assert.match(await get(visitor, '/demo'), /Store Core/);
  const publicUser = (await visitor('/api/demo', post())).data;
  assert.equal(publicUser.role, 'demo');
  assert.equal(publicUser.store_name, 'Demo Pharmacy');
  const publicProducts = (await get(visitor, '/api/products')).items;
  assert.equal(publicProducts.length, 20);
  assert.match(publicProducts[0].barcode, /^\d{13}$/);
  for (const type of ['sale', 'purchase', 'sale_return', 'purchase_return']) {
    assert.ok((await get(visitor, '/api/documents?kind=' + type)).items.length, type + ' missing from demo');
  }
  for (const report of ['sales', 'debt', 'quotations', 'ledger', 'closings']) {
    assert.ok((await get(visitor, '/api/reports/' + report)).count > 0, report + ' has no demo data');
  }
  await visitor('/api/products', post({ name: 'Guest change' }, 403));
  await visitor('/api/platform/demo', post({}, 403));
  await visitor('/api/demo/return', post({}, 403));
  await visitor('/api/subscription', { status: 403 });
  await visitor('/api/password', post({ current_password: 'anything', new_password: 'secret-test' }, 403));
  const sample = (await get(visitor, '/api/documents?kind=sale')).items[0];
  const manual = await visitor('/api/print/document/' + sample.id);
  assert.match(manual.data, /class="thermal80"/);
  assert.doesNotMatch(manual.data, /data-auto-print="true"/);
  assert.equal(manual.headers.get('x-frame-options'), 'DENY');
  const report = await get(visitor, '/api/print/report/sales');
  assert.match(report, /class="a4"/);
  const platform = client();
  const initial = await platform('/api/login', post({ email: 'platform@example.test', password: 'platform-test-only' }));
  await platform('/api/password', post({ current_password: 'platform-test-only', new_password: 'platform-pw-verified' }));
  await platform('/api/demo', post({}, 409));
  assert.equal((await get(platform, '/api/session')).role, 'platform');
  assert.equal((await get(platform, '/api/platform/stores')).items.length, 0);
  const demo = (await platform('/api/platform/demo', post())).data;
  assert.equal(demo.role, 'owner');
  assert.equal(demo.demo_operator, true);
  assert.notEqual(demo.store_id, publicUser.store_id);
  const profile = await get(platform, '/api/receipt-settings');
  assert.equal(profile.auto_print, false);
  const set = async (paper, autoPrint) => (await platform('/api/receipt-settings', { method: 'PUT', body: { ...profile, paper, auto_print: autoPrint } })).data;
  assert.deepEqual(await set('thermal58', true), { ok: true, paper: 'thermal58', auto_print: true });
  assert.equal((await get(platform, '/api/session')).auto_print, true);
  const privateProducts = (await get(platform, '/api/products')).items;
  const cash = (await get(platform, '/api/accounts')).find(account => account.kind === 'cash');
  await platform('/api/sales', post({ account_id: cash.id, items: [{ product_id: publicProducts[0].id, quantity: 1 }] }, 404));
  const sale = (await platform('/api/sales', post({ account_id: cash.id, items: [{ product_id: privateProducts[0].id, quantity: 1 }] }, 201))).data;
  assert.deepEqual(sale.print, { paper: 'thermal58', auto_print: true });
  const auto = await platform('/api/print/document/' + sale.id + '?auto=1');
  assert.equal(auto.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.match(auto.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.match(auto.data, /class="thermal58" data-auto-print="true"/);
  await visitor('/api/print/document/' + sale.id, { status: 404 });
  assert.deepEqual((await get(visitor, '/api/products')).items, publicProducts);
  await seedDemoPharmacy(db, 'Asia/Karachi');
  assert.equal((await get(platform, '/api/receipt-settings')).paper, 'thermal58');
  assert.deepEqual(await set('a4', false), { ok: true, paper: 'a4', auto_print: false });
  const resumed = (await platform('/api/demo/return', post())).data;
  assert.equal(resumed.id, initial.data.id);
  assert.equal(resumed.role, 'platform');
  await platform('/api/documents/' + sale.id, { status: 403 });
});
