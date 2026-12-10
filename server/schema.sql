CREATE TABLE IF NOT EXISTS stores (
  id VARCHAR(36) PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  expiry VARCHAR(10) NOT NULL,
  due_cents BIGINT NOT NULL,
  status VARCHAR(16) NOT NULL,
  created_at VARCHAR(24) NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(36) PRIMARY KEY,
  store_id VARCHAR(36),
  email VARCHAR(254) NOT NULL UNIQUE,
  name VARCHAR(150) NOT NULL,
  role VARCHAR(16) NOT NULL,
  permissions TEXT NOT NULL,
  password_hash VARCHAR(160) NOT NULL,
  must_change INTEGER NOT NULL,
  enabled INTEGER NOT NULL,
  FOREIGN KEY (store_id) REFERENCES stores(id)
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  expires BIGINT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS payment_settings (
  id INTEGER PRIMARY KEY,
  bank VARCHAR(150) NOT NULL,
  holder VARCHAR(150) NOT NULL,
  account VARCHAR(100) NOT NULL,
  instructions VARCHAR(500) NOT NULL,
  qr MEDIUMTEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts (
  id VARCHAR(36) PRIMARY KEY,
  store_id VARCHAR(36) NOT NULL,
  name VARCHAR(150) NOT NULL,
  kind VARCHAR(16) NOT NULL,
  balance_cents BIGINT NOT NULL,
  UNIQUE (store_id, name),
  FOREIGN KEY (store_id) REFERENCES stores(id)
);
CREATE TABLE IF NOT EXISTS products (
  id VARCHAR(36) PRIMARY KEY,
  store_id VARCHAR(36) NOT NULL,
  name VARCHAR(150) NOT NULL,
  sku VARCHAR(100),
  barcode VARCHAR(100),
  category VARCHAR(100) NOT NULL,
  price_cents BIGINT NOT NULL,
  reorder_level INTEGER NOT NULL,
  enabled INTEGER NOT NULL,
  UNIQUE (store_id, barcode),
  UNIQUE (store_id, sku),
  FOREIGN KEY (store_id) REFERENCES stores(id)
);
CREATE TABLE IF NOT EXISTS batches (
  id VARCHAR(36) PRIMARY KEY,
  store_id VARCHAR(36) NOT NULL,
  product_id VARCHAR(36) NOT NULL,
  lot VARCHAR(100) NOT NULL,
  expiry VARCHAR(10),
  cost_cents BIGINT NOT NULL,
  available INTEGER NOT NULL,
  received VARCHAR(24) NOT NULL,
  FOREIGN KEY (store_id) REFERENCES stores(id),
  FOREIGN KEY (product_id) REFERENCES products(id)
);
CREATE TABLE IF NOT EXISTS documents (
  id VARCHAR(36) PRIMARY KEY,
  store_id VARCHAR(36) NOT NULL,
  reference VARCHAR(32) NOT NULL,
  kind VARCHAR(20) NOT NULL,
  contact VARCHAR(150) NOT NULL,
  total_cents BIGINT NOT NULL,
  outstanding_cents BIGINT NOT NULL,
  account_id VARCHAR(36),
  source_id VARCHAR(36),
  created_at VARCHAR(24) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  UNIQUE (store_id, reference),
  FOREIGN KEY (store_id) REFERENCES stores(id),
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (source_id) REFERENCES documents(id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS document_lines (
  id VARCHAR(36) PRIMARY KEY,
  document_id VARCHAR(36) NOT NULL,
  batch_id VARCHAR(36) NOT NULL,
  product_id VARCHAR(36) NOT NULL,
  product_name VARCHAR(150) NOT NULL,
  quantity INTEGER NOT NULL,
  returned INTEGER NOT NULL,
  unit_cents BIGINT NOT NULL,
  source_line_id VARCHAR(36),
  FOREIGN KEY (document_id) REFERENCES documents(id),
  FOREIGN KEY (batch_id) REFERENCES batches(id),
  FOREIGN KEY (product_id) REFERENCES products(id),
  FOREIGN KEY (source_line_id) REFERENCES document_lines(id)
);
CREATE TABLE IF NOT EXISTS ledger (
  id VARCHAR(36) PRIMARY KEY,
  store_id VARCHAR(36) NOT NULL,
  account_id VARCHAR(36) NOT NULL,
  amount_cents BIGINT NOT NULL,
  kind VARCHAR(24) NOT NULL,
  note VARCHAR(200) NOT NULL,
  document_id VARCHAR(36),
  created_at VARCHAR(24) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  FOREIGN KEY (store_id) REFERENCES stores(id),
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (document_id) REFERENCES documents(id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS stock_events (
  id VARCHAR(36) PRIMARY KEY,
  store_id VARCHAR(36) NOT NULL,
  batch_id VARCHAR(36) NOT NULL,
  delta INTEGER NOT NULL,
  reason VARCHAR(200) NOT NULL,
  created_at VARCHAR(24) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  FOREIGN KEY (store_id) REFERENCES stores(id),
  FOREIGN KEY (batch_id) REFERENCES batches(id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS mutation_receipts (
  store_id VARCHAR(36) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  request_id VARCHAR(36) NOT NULL,
  route VARCHAR(160) NOT NULL,
  response TEXT NOT NULL,
  PRIMARY KEY (store_id, user_id, request_id),
  FOREIGN KEY (store_id) REFERENCES stores(id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);
