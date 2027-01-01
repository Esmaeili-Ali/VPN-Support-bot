import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Each entry runs once, in order. Never edit an entry that was already merged, add a new one.
const migrations = [
  `
  CREATE TABLE users (
    telegram_id INTEGER PRIMARY KEY,
    username TEXT,
    first_name TEXT,
    joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT;

  -- service, plan and price are copies, so later edits to a plan never change old sales.
  CREATE TABLE sold_urls (
    id INTEGER PRIMARY KEY,
    url TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users (telegram_id),
    service TEXT NOT NULL,
    plan TEXT NOT NULL,
    price INTEGER NOT NULL CHECK (price >= 0), -- final paid price in toman
    bought_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) -- UTC
  ) STRICT;

  CREATE INDEX sold_urls_user_id ON sold_urls (user_id);
  `,
  `
  ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin', 'owner'));
  ALTER TABLE users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0 CHECK (banned IN (0, 1));
  ALTER TABLE users ADD COLUMN pending_step TEXT; -- what the user's next message is for, if anything

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL -- JSON
  ) STRICT;
  `,
  `
  -- AUTOINCREMENT never reuses an ID, so an old button cannot act on a newer service or plan.
  CREATE TABLE services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1))
  ) STRICT;

  CREATE TABLE plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    service_id INTEGER NOT NULL REFERENCES services (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    price INTEGER NOT NULL CHECK (price > 0), -- toman
    available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1)),
    UNIQUE (service_id, name)
  ) STRICT;

  -- Selling a URL moves it from here to sold_urls.
  CREATE TABLE unsold_urls (
    id INTEGER PRIMARY KEY,
    plan_id INTEGER NOT NULL REFERENCES plans (id) ON DELETE CASCADE,
    url TEXT NOT NULL UNIQUE,
    added_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT;

  CREATE INDEX unsold_urls_plan_id ON unsold_urls (plan_id);

  INSERT INTO services (id, name, available) VALUES (1, 'سرویس معمولی', 1), (2, 'سرویس VIP', 0);
  INSERT INTO plans (service_id, name, price) VALUES
    (1, '10GB', 180000), (1, '20GB', 320000), (1, '30GB', 530000),
    (1, '50GB', 790000), (1, '100GB', 1300000), (1, '200GB', 2400000);
  `,
  `
  -- Service, plan, price and card are copies of what the customer was shown.
  CREATE TABLE orders (
    id INTEGER PRIMARY KEY,
    tracking_number TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users (telegram_id),
    plan_id INTEGER REFERENCES plans (id) ON DELETE SET NULL,
    service TEXT NOT NULL,
    plan TEXT NOT NULL,
    price INTEGER NOT NULL CHECK (price > 0), -- toman
    card_number TEXT NOT NULL,
    card_holder TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'AWAITING_RECEIPT' CHECK (status IN (
      'AWAITING_RECEIPT', 'REPLACED', 'EXPIRED', 'RECEIPT_SUBMITTED', 'REJECTED',
      'APPROVED_PENDING_DELIVERY', 'APPROVED_OUT_OF_STOCK', 'COMPLETED'
    )),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  ) STRICT;

  CREATE UNIQUE INDEX one_unpaid_order_per_user ON orders (user_id) WHERE status = 'AWAITING_RECEIPT';
  CREATE INDEX unpaid_orders_expires_at ON orders (expires_at) WHERE status = 'AWAITING_RECEIPT';

  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY,
    actor_id INTEGER NOT NULL REFERENCES users (telegram_id),
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    old_value TEXT,
    new_value TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ) STRICT;
  `,
  `
  ALTER TABLE orders ADD COLUMN receipt_file_id TEXT;
  ALTER TABLE orders ADD COLUMN receipt_at TEXT;
  ALTER TABLE orders ADD COLUMN reviewed_by INTEGER REFERENCES users (telegram_id);
  ALTER TABLE orders ADD COLUMN reviewed_at TEXT;
  ALTER TABLE orders ADD COLUMN reject_reason TEXT;
  ALTER TABLE orders ADD COLUMN sold_url_id INTEGER REFERENCES sold_urls (id);
  ALTER TABLE orders ADD COLUMN delivery_attempts INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE orders ADD COLUMN next_delivery_at TEXT;
  ALTER TABLE orders ADD COLUMN delivered_at TEXT;

  CREATE UNIQUE INDEX orders_sold_url_id ON orders (sold_url_id);
  CREATE INDEX orders_user_id ON orders (user_id);
  CREATE INDEX orders_status ON orders (status);

  -- The copies of a receipt sent to staff, so all of them can show the decision.
  CREATE TABLE receipt_messages (
    order_id INTEGER NOT NULL REFERENCES orders (id),
    chat_id INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    PRIMARY KEY (order_id, chat_id, message_id)
  ) STRICT, WITHOUT ROWID;
  `,
  `
  ALTER TABLE users ADD COLUMN referral_code TEXT; -- filled on the user's next message
  ALTER TABLE users ADD COLUMN referred_by INTEGER REFERENCES users (telegram_id);

  CREATE UNIQUE INDEX users_referral_code ON users (referral_code);
  CREATE INDEX users_referred_by ON users (referred_by);
  `,
  `
  ALTER TABLE users ADD COLUMN salesman_level INTEGER NOT NULL DEFAULT 0 CHECK (salesman_level BETWEEN 0 AND 3);
  ALTER TABLE users ADD COLUMN pending_level INTEGER NOT NULL DEFAULT 0; -- waiting for the owner's decision
  ALTER TABLE users ADD COLUMN asked_level INTEGER NOT NULL DEFAULT 0; -- highest level already asked or decided
  ALTER TABLE plans ADD COLUMN salesman_discount INTEGER NOT NULL DEFAULT 1 CHECK (salesman_discount IN (0, 1));
  ALTER TABLE orders ADD COLUMN original_price INTEGER;
  ALTER TABLE orders ADD COLUMN discount_percent INTEGER NOT NULL DEFAULT 0;
  UPDATE orders SET original_price = price;
  `,
  `
  ALTER TABLE users ADD COLUMN support_muted_on TEXT; -- the Iran date on which reminders are off

  CREATE TABLE tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users (telegram_id),
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
    handler_id INTEGER REFERENCES users (telegram_id),
    handler_active_at TEXT,
    waiting_since TEXT,
    created_at TEXT NOT NULL,
    closed_at TEXT,
    closed_by INTEGER REFERENCES users (telegram_id)
  ) STRICT;

  CREATE UNIQUE INDEX one_open_ticket_per_user ON tickets (user_id) WHERE status = 'OPEN';

  CREATE TABLE ticket_messages (
    id INTEGER PRIMARY KEY,
    ticket_id INTEGER NOT NULL REFERENCES tickets (id),
    sender_id INTEGER NOT NULL REFERENCES users (telegram_id),
    from_staff INTEGER NOT NULL CHECK (from_staff IN (0, 1)),
    kind TEXT NOT NULL,
    text TEXT,
    chat_id INTEGER NOT NULL, -- where the original message is
    message_id INTEGER NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE INDEX ticket_messages_ticket_id ON ticket_messages (ticket_id);

  CREATE TABLE ticket_copies (
    chat_id INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    ticket_id INTEGER NOT NULL REFERENCES tickets (id),
    is_card INTEGER NOT NULL CHECK (is_card IN (0, 1)),
    PRIMARY KEY (chat_id, message_id)
  ) STRICT, WITHOUT ROWID;

  CREATE INDEX ticket_copies_ticket_id ON ticket_copies (ticket_id);
  `,
  `
  CREATE TABLE apps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device TEXT NOT NULL CHECK (device IN ('android', 'ios', 'windows')),
    name TEXT NOT NULL,
    position INTEGER NOT NULL,
    visible INTEGER NOT NULL DEFAULT 0 CHECK (visible IN (0, 1)),
    download_url TEXT,
    install TEXT, -- these four are JSON: { text, entities }
    import_steps TEXT,
    ping TEXT,
    connect TEXT,
    video TEXT, -- Telegram file_id
    UNIQUE (device, name)
  ) STRICT;
  `,
  `
  CREATE TABLE broadcasts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    author_id INTEGER NOT NULL REFERENCES users (telegram_id),
    message_id INTEGER NOT NULL, -- the original, in the author's chat with the bot
    buttons TEXT NOT NULL DEFAULT '[]', -- JSON: [{ text, url }]
    status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SENDING', 'DONE', 'CANCELLED', 'FAILED')),
    total INTEGER NOT NULL DEFAULT 0,
    last_user_id INTEGER NOT NULL DEFAULT 0, -- everyone up to this ID is done
    sent INTEGER NOT NULL DEFAULT 0,
    blocked INTEGER NOT NULL DEFAULT 0,
    failed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT
  ) STRICT;
  `,
  `
  ALTER TABLE users ADD COLUMN personal_discount INTEGER NOT NULL DEFAULT 0 CHECK (personal_discount BETWEEN 0 AND 99);
  `,
  `
  CREATE TABLE offers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    percent INTEGER NOT NULL CHECK (percent BETWEEN 1 AND 99),
    all_plans INTEGER NOT NULL DEFAULT 1 CHECK (all_plans IN (0, 1)),
    starts_at TEXT,
    ends_at TEXT,
    enabled_at TEXT, -- empty while it is switched off
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE offer_plans (
    offer_id INTEGER NOT NULL REFERENCES offers (id) ON DELETE CASCADE,
    plan_id INTEGER NOT NULL REFERENCES plans (id) ON DELETE CASCADE,
    PRIMARY KEY (offer_id, plan_id)
  ) STRICT, WITHOUT ROWID;

  ALTER TABLE orders ADD COLUMN discount_source TEXT; -- salesman, personal or offer:<id>
  `,
  `
  -- The stock right after URLs were last added. The 80% warning is measured from here.
  ALTER TABLE plans ADD COLUMN stock_baseline INTEGER NOT NULL DEFAULT 0;
  UPDATE plans SET stock_baseline = (SELECT count(*) FROM unsold_urls WHERE plan_id = plans.id);

  ALTER TABLE users ADD COLUMN low_stock_muted_on TEXT;
  ALTER TABLE users ADD COLUMN empty_stock_muted_on TEXT;
  CREATE INDEX orders_delivered_at ON orders (delivered_at);
  `,
  `
  ALTER TABLE users ADD COLUMN flood_warnings INTEGER NOT NULL DEFAULT 0;
  `,
];

export function openDatabase(path) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path, { timeout: 5000 });
  // WAL lets you open the file in a database viewer while the bot is running.
  db.exec('PRAGMA journal_mode = WAL');

  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  for (let i = version; i < migrations.length; i++) {
    db.exec(`BEGIN IMMEDIATE; ${migrations[i]} PRAGMA user_version = ${i + 1}; COMMIT;`);
  }
  return db;
}

export function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
