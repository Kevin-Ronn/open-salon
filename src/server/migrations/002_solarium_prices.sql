-- 002: solarium pricing table
-- Server-side source of truth for the per-minute price (in öre),
-- replacing the hardcoded duration * 600 in the payment handler.
CREATE TABLE IF NOT EXISTS solarium_prices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  location_id INTEGER REFERENCES locations(id),
  price_per_minute INTEGER NOT NULL DEFAULT 600,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO solarium_prices (id, location_id, price_per_minute)
VALUES
  (1, 1, 600),
  (2, 2, 600);
