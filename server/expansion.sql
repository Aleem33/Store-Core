CREATE TABLE IF NOT EXISTS receipt_profiles (
  store_id VARCHAR(36) PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  phone VARCHAR(80) NOT NULL,
  address VARCHAR(500) NOT NULL,
  footer_1 VARCHAR(200) NOT NULL,
  footer_2 VARCHAR(200) NOT NULL,
  footer_3 VARCHAR(200) NOT NULL,
  FOREIGN KEY (store_id) REFERENCES stores(id)
);
CREATE TABLE IF NOT EXISTS customers (
  id VARCHAR(36) PRIMARY KEY,
  store_id VARCHAR(36) NOT NULL,
  name VARCHAR(150) NOT NULL,
  phone VARCHAR(80) NOT NULL,
  email VARCHAR(254) NOT NULL,
  address VARCHAR(500) NOT NULL,
  note VARCHAR(500) NOT NULL,
  created_at VARCHAR(24) NOT NULL,
  FOREIGN KEY (store_id) REFERENCES stores(id)
);
CREATE TABLE IF NOT EXISTS document_totals (
  document_id VARCHAR(36) PRIMARY KEY,
  customer_id VARCHAR(36),
  subtotal_cents BIGINT NOT NULL,
  line_discount_cents BIGINT NOT NULL,
  bill_discount_cents BIGINT NOT NULL,
  immediate_paid_cents BIGINT NOT NULL,
  debt_credit_cents BIGINT NOT NULL,
  FOREIGN KEY (document_id) REFERENCES documents(id),
  FOREIGN KEY (customer_id) REFERENCES customers(id)
);
CREATE TABLE IF NOT EXISTS document_line_totals (
  line_id VARCHAR(36) PRIMARY KEY,
  discount_cents BIGINT NOT NULL,
  FOREIGN KEY (line_id) REFERENCES document_lines(id)
);
CREATE TABLE IF NOT EXISTS customer_payments (
  id VARCHAR(36) PRIMARY KEY,
  store_id VARCHAR(36) NOT NULL,
  customer_id VARCHAR(36) NOT NULL,
  account_id VARCHAR(36) NOT NULL,
  reference VARCHAR(32) NOT NULL,
  amount_cents BIGINT NOT NULL,
  note VARCHAR(200) NOT NULL,
  created_at VARCHAR(24) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  UNIQUE (store_id, reference),
  FOREIGN KEY (store_id) REFERENCES stores(id),
  FOREIGN KEY (customer_id) REFERENCES customers(id),
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS customer_payment_items (
  payment_id VARCHAR(36) NOT NULL,
  document_id VARCHAR(36) NOT NULL,
  amount_cents BIGINT NOT NULL,
  PRIMARY KEY (payment_id, document_id),
  FOREIGN KEY (payment_id) REFERENCES customer_payments(id),
  FOREIGN KEY (document_id) REFERENCES documents(id)
);
CREATE TABLE IF NOT EXISTS quotations (
  id VARCHAR(36) PRIMARY KEY,
  store_id VARCHAR(36) NOT NULL,
  reference VARCHAR(32) NOT NULL,
  customer_id VARCHAR(36),
  contact VARCHAR(150) NOT NULL,
  valid_until VARCHAR(10),
  notes VARCHAR(500) NOT NULL,
  subtotal_cents BIGINT NOT NULL,
  line_discount_cents BIGINT NOT NULL,
  bill_discount_cents BIGINT NOT NULL,
  total_cents BIGINT NOT NULL,
  created_at VARCHAR(24) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  UNIQUE (store_id, reference),
  FOREIGN KEY (store_id) REFERENCES stores(id),
  FOREIGN KEY (customer_id) REFERENCES customers(id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS quotation_lines (
  quotation_id VARCHAR(36) NOT NULL,
  position_num INTEGER NOT NULL,
  product_id VARCHAR(36) NOT NULL,
  product_name VARCHAR(150) NOT NULL,
  quantity INTEGER NOT NULL,
  unit_cents BIGINT NOT NULL,
  discount_cents BIGINT NOT NULL,
  net_cents BIGINT NOT NULL,
  PRIMARY KEY (quotation_id, position_num),
  FOREIGN KEY (quotation_id) REFERENCES quotations(id),
  FOREIGN KEY (product_id) REFERENCES products(id)
);
CREATE TABLE IF NOT EXISTS cash_closings (
  id VARCHAR(36) PRIMARY KEY,
  store_id VARCHAR(36) NOT NULL,
  account_id VARCHAR(36) NOT NULL,
  business_date VARCHAR(10) NOT NULL,
  opening_cents BIGINT NOT NULL,
  incoming_cents BIGINT NOT NULL,
  outgoing_cents BIGINT NOT NULL,
  expected_cents BIGINT NOT NULL,
  counted_cents BIGINT NOT NULL,
  note VARCHAR(200) NOT NULL,
  created_at VARCHAR(24) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  UNIQUE (store_id, account_id, business_date),
  FOREIGN KEY (store_id) REFERENCES stores(id),
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS receipt_print_preferences (
  store_id VARCHAR(36) PRIMARY KEY,
  paper VARCHAR(16) NOT NULL,
  auto_print INTEGER NOT NULL,
  FOREIGN KEY (store_id) REFERENCES stores(id)
);

CREATE TABLE IF NOT EXISTS subscription_receipts (
  id VARCHAR(36) PRIMARY KEY,
  store_id VARCHAR(36) NOT NULL,
  billing_month VARCHAR(7) NOT NULL,
  status VARCHAR(16) NOT NULL,
  mime_type VARCHAR(30) NOT NULL,
  file_base64 MEDIUMTEXT NOT NULL,
  submitted_at VARCHAR(24) NOT NULL,
  reviewed_at VARCHAR(24),
  reviewed_by VARCHAR(36),
  review_note VARCHAR(300) NOT NULL,
  UNIQUE (store_id, billing_month),
  FOREIGN KEY (store_id) REFERENCES stores(id),
  FOREIGN KEY (reviewed_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS batch_prices (
  batch_id VARCHAR(36) PRIMARY KEY,
  sale_cents BIGINT NOT NULL,
  FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS supplier_invoices (
  document_id VARCHAR(36) PRIMARY KEY,
  invoice_number VARCHAR(100) NOT NULL,
  invoice_date VARCHAR(10),
  FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public_demo_stores (
  store_id VARCHAR(36) PRIMARY KEY,
  expires BIGINT NOT NULL,
  FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE
);
