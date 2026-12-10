import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../server/app.mjs';

test('discounted credit sales, debt recovery, cash reconciliation and print exports', async t => {
  const { app, db } = await createApp({ SQLITE_PATH: ':memory:', OWNER_EMAIL: 'admin@example.test', OWNER_INITIAL_PASSWORD: 'admin-test-only' });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await db.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  function browser() {
    let cookie = '';
    return async (endpoint, options = {}) => {
      const { method = 'GET', body, status = 200, headers = {}, binary = false } = options;
      const result = await fetch(origin + endpoint, {
        method, headers: { cookie, ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body && JSON.stringify(body)
      });
      if (result.headers.has('set-cookie')) cookie = result.headers.get('set-cookie').split(';')[0];
      if (binary) {
        assert.equal(result.status, status);
        return { contentType: result.headers.get('content-type'), bytes: Buffer.from(await result.arrayBuffer()) };
      }
      const data = result.headers.get('content-type')?.includes('json') ? await result.json() : await result.text();
      assert.equal(result.status, status, JSON.stringify(data));
      return data;
    };
  }
  const owner = browser();
  const platform = browser();
  const other = browser();
  const post = (body, status = 201) => ({ method: 'POST', body, status });
  const login = async (client, email, password) => {
    const user = await client('/api/login', post({ email, password }, 200));
    await client('/api/password', post({ current_password: password, new_password: password + '-new' }, 200));
    return user;
  };
  await login(platform, 'admin@example.test', 'admin-test-only');
  for (const name of ['north', 'south']) {
    await platform('/api/platform/stores', post({ name, owner_name: name, email: name + '@example.test',
      password: name + '-temp', expiry: '2099-01-01', due: '0' }));
  }
  const session = await login(owner, 'north@example.test', 'north-temp');
  await login(other, 'south@example.test', 'south-temp');
  await owner('/api/receipt-settings', { method: 'PUT', body: {
    name: 'North Retail', phone: '0300 1234567', address: 'Market Road', footer_1: 'First footer', footer_2: 'Second footer', footer_3: 'Third footer'
  } });
  const customer = await owner('/api/customers', post({ name: 'Client A', phone: '0301 1234567' }));
  await other('/api/customers/' + customer.id, { status: 404 });
  const [account] = await owner('/api/accounts');
  const product = await owner('/api/products', post({ name: 'Test item', price: '100.01', reorder_level: 0 }));
  await owner('/api/purchases', post({ contact: 'Distributor', items: [
    { product_id: product.id, quantity: 2, lot: 'EARLY', expiry: '2098-01-01', unit_cost: '20' },
    { product_id: product.id, quantity: 2, lot: 'LATE', expiry: '2098-02-01', unit_cost: '20' }
  ] }));
  const quote = await owner('/api/quotations', post({ customer_id: customer.id, valid_until: '2098-01-01',
    items: [{ product_id: product.id, quantity: 50, discount: { mode: 'percent', value: '5' } }] }));
  assert.equal((await owner('/api/products')).items[0].stock, 4);
  const quotePrint = await owner('/api/print/quotation/' + quote.id + '?paper=thermal58');
  assert.match(quotePrint, /Quotation/);
  assert.match(quotePrint, /thermal58/);
  assert.match(quotePrint, /Powered by AleemCore/);

  const saleBody = { customer_id: customer.id, account_id: account.id, paid: '65.02',
    items: [{ product_id: product.id, quantity: 3, discount: { mode: 'percent', value: '10' } }],
    discount: { mode: 'pkr', value: '5.01' } };
  await owner('/api/sales', post({ ...saleBody, customer_id: '' }, 400));
  await owner('/api/sales', post({ ...saleBody, discount: { mode: 'percent', value: '101' } }, 400));
  const sale = await owner('/api/sales', post(saleBody));
  assert.equal(sale.total_cents, 26502);
  assert.equal(sale.outstanding_cents, 20000);
  assert.equal((await owner('/api/customers/' + customer.id)).debt_cents, 20000);
  const debtReport = await owner('/api/reports/debt');
  assert.equal(debtReport.count, 1);
  assert.equal(debtReport.totals[0][1], 'PKR 200.00');
  const paymentOptions = { ...post({ account_id: account.id, amount: '50' }), headers: { 'Idempotency-Key': randomUUID() } };
  const payment = await owner('/api/customers/' + customer.id + '/payments', paymentOptions);
  assert.deepEqual(await owner('/api/customers/' + customer.id + '/payments', paymentOptions), payment);
  await owner('/api/customers/' + customer.id + '/payments', post({ account_id: account.id, amount: '999' }, 409));
  assert.match(await owner('/api/print/customer-payment/' + payment.id + '?paper=a4'), /Payment received/);

  const saleDoc = await owner('/api/documents/' + sale.id);
  assert.equal(saleDoc.items.reduce((sum, item) => sum + item.net_cents, 0), sale.total_cents);
  assert.equal(saleDoc.items.reduce((sum, item) => sum + item.discount_cents, 0), 3501);
  const earliest = saleDoc.items.find(item => item.lot === 'EARLY');
  const returnedFirst = await owner('/api/documents/' + sale.id + '/return', post({ items: [{ line_id: earliest.id, quantity: 1 }] }));
  const returnedSecond = await owner('/api/documents/' + sale.id + '/return', post({ items: [{ line_id: earliest.id, quantity: 1 }] }));
  assert.equal(returnedFirst.total_cents, 8834);
  assert.equal(returnedSecond.total_cents, 8834);
  assert.equal((await owner('/api/documents/' + returnedSecond.id)).immediate_paid_cents, 2668);
  assert.equal((await owner('/api/customers/' + customer.id)).debt_cents, 0);
  assert.equal((await owner('/api/accounts'))[0].balance_cents, 8834);

  const closing = await owner('/api/cash-closings', post({ business_date: session.today, account_id: account.id, counted: '90.00' }));
  assert.equal(closing.expected_cents, 8834);
  assert.equal(closing.variance_cents, 166);
  await owner('/api/cash-closings', post({ business_date: session.today, account_id: account.id, counted: '90.00' }, 409));
  assert.match(await owner('/api/print/cash-closing/' + closing.id + '?paper=thermal80'), /Thermal|thermal80/);
  const receipt = await owner('/api/print/document/' + sale.id + '?paper=a4');
  assert.match(receipt, /North Retail[\s\S]*First footer[\s\S]*Second footer[\s\S]*Third footer[\s\S]*Powered by AleemCore[\s\S]*https:\/\/aleemcore\.com/);
  await other('/api/print/document/' + sale.id, { status: 404 });
  for (const type of ['sales', 'purchases', 'inventory', 'ledger', 'debt', 'closings', 'quotations']) {
    const report = await owner('/api/reports/' + type);
    assert.ok(report.headers.length);
    const pdf = await owner('/api/print/report/' + type + '?download=pdf', { binary: true });
    assert.match(pdf.contentType, /application\/pdf/);
    assert.equal(pdf.bytes.subarray(0, 5).toString(), '%PDF-');
    assert.match(pdf.bytes.subarray(-32).toString(), /%%EOF/);
  }
});
