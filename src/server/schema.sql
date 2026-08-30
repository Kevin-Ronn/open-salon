-- Clients (customers who book appointments)
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

-- Staff members (stylists, therapists, technicians, etc.)
CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  title TEXT DEFAULT '',
  color TEXT NOT NULL DEFAULT '#7c3aed',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);

-- Services offered (haircut, massage, manicure, etc.)
CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  duration INTEGER NOT NULL DEFAULT 60,
  price REAL NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT '#6b7280',
  category TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);

-- Appointments (bookings)
CREATE TABLE IF NOT EXISTS appointments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  identifier TEXT NOT NULL UNIQUE,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'booked',
  scheduled_date TEXT NOT NULL DEFAULT (date('now')),
  start_time TEXT NOT NULL DEFAULT '09:00',
  end_time TEXT NOT NULL DEFAULT '10:00',
  total_price REAL NOT NULL DEFAULT 0,
  notes TEXT DEFAULT '',
  is_recurring INTEGER NOT NULL DEFAULT 0,
  recurrence_interval TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

-- Services included in an appointment (many-to-many)
CREATE TABLE IF NOT EXISTS appointment_services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  price REAL NOT NULL DEFAULT 0,
  duration INTEGER NOT NULL DEFAULT 60
);

-- Appointment notes / activity log
CREATE TABLE IF NOT EXISTS appointment_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);

-- Blocked time slots (breaks, days off, lunch, etc.)
CREATE TABLE IF NOT EXISTS blocked_slots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  blocked_date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  reason TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

-- Products (inventory: shampoo, creams, tools, etc.)
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  brand TEXT DEFAULT '',
  category TEXT DEFAULT '',
  sku TEXT DEFAULT '',
  price REAL NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  stock INTEGER NOT NULL DEFAULT 0,
  low_stock_alert INTEGER NOT NULL DEFAULT 5,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
-- Solarium locations
CREATE TABLE IF NOT EXISTS locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  city TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO locations (id, name, city, address)
VALUES
  (1, 'Enköping 1', 'Enköping', ''),
  (2, 'Enköping 2', 'Enköping', '');

-- Solarium rooms
CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  location_id INTEGER REFERENCES locations(id),
  created_at TEXT DEFAULT (datetime('now'))
);

-- Solarium beds
CREATE TABLE IF NOT EXISTS beds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'available',
  machine_state TEXT NOT NULL DEFAULT 'idle',
  occupancy INTEGER NOT NULL DEFAULT 0,
  fault TEXT NOT NULL DEFAULT '',
  last_seen TEXT DEFAULT '',
  lamp_hours INTEGER DEFAULT 0,
  last_service TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

-- Controlled doors
CREATE TABLE IF NOT EXISTS doors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER REFERENCES rooms(id) ON DELETE CASCADE,
  location_id INTEGER REFERENCES locations(id),
  name TEXT NOT NULL,
  mqtt_topic TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'locked',
  last_opened TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

-- Tanning sessions
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  bed_id INTEGER NOT NULL REFERENCES beds(id) ON DELETE CASCADE,
  appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
  duration INTEGER NOT NULL DEFAULT 10,
  status TEXT NOT NULL DEFAULT 'scheduled',
  started_at TEXT DEFAULT '',
  finished_at TEXT DEFAULT '',
  payment_status TEXT NOT NULL DEFAULT 'unpaid',
  payment_provider TEXT DEFAULT '',
  payment_id TEXT DEFAULT '',
  remaining_seconds INTEGER NOT NULL DEFAULT 0,
  -- SHA-256 hash of the capability token issued to the customer at
  -- session creation. Only the hash is stored. The plaintext token
  -- is returned once in the creation response and never persisted.
  -- Required (unless the caller is an admin) to read or finish the
  -- session through the public endpoints, so sequential session ids
  -- cannot be enumerated by strangers.
  session_token_hash TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

-- Door access history
CREATE TABLE IF NOT EXISTS access_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  door_id INTEGER REFERENCES doors(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  timestamp TEXT DEFAULT (datetime('now'))
);

-- Auto-incrementing identifier counter
CREATE TABLE IF NOT EXISTS _meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT OR IGNORE INTO _meta (key, value) VALUES ('appointment_counter', '0');
INSERT OR IGNORE INTO _meta (key, value) VALUES ('appointment_prefix', 'APT');

-- Example staff
INSERT OR IGNORE INTO staff (id, name, email, title, color)
VALUES
  (1, 'Alex', 'alex@example.com', 'Senior Stylist', '#3b82f6'),
  (2, 'Jordan', 'jordan@example.com', 'Therapist', '#10b981'),
  (3, 'Sam', 'sam@example.com', 'Specialist', '#f59e0b'),
  (4, 'Taylor', 'taylor@example.com', 'Junior Stylist', '#8b5cf6');

-- Example services (generic so they work across verticals)
INSERT OR IGNORE INTO services (id, name, description, duration, price, color, category)
VALUES
  (1, 'Standard Session', 'Standard appointment', 60, 50, '#3b82f6', 'General'),
  (2, 'Quick Service', 'Short appointment', 30, 30, '#10b981', 'General'),
  (3, 'Premium Session', 'Extended premium service', 90, 85, '#8b5cf6', 'Premium'),
  (4, 'Express Touch-up', 'Quick 15-minute service', 15, 20, '#f59e0b', 'Express'),
  (5, 'Consultation', 'Initial consultation', 30, 0, '#6b7280', 'General'),
  (6, 'Package Deal', 'Multiple services bundled', 120, 120, '#ec4899', 'Premium');

-- Example clients
INSERT OR IGNORE INTO clients (id, name, email, phone)
VALUES
  (1, 'Jamie Rivera', 'jamie@example.com', '555-0101'),
  (2, 'Casey Morgan', 'casey@example.com', '555-0102'),
  (3, 'Riley Chen', 'riley@example.com', '555-0103'),
  (4, 'Dakota Smith', 'dakota@example.com', '555-0104');

-- Example products
INSERT OR IGNORE INTO products (id, name, brand, category, price, cost, stock)
VALUES
  (1, 'Professional Shampoo', 'ProCare', 'Hair Care', 24.99, 12.00, 25),
  (2, 'Styling Gel', 'ProCare', 'Styling', 15.99, 7.50, 40),
  (3, 'Moisturizing Cream', 'SkinLux', 'Skin Care', 32.99, 16.00, 18),
  (4, 'Essential Oil Set', 'AromaPlus', 'Wellness', 45.99, 22.00, 12);

-- Example solarium setup
INSERT OR IGNORE INTO rooms (id, name, description, location_id)
VALUES
  (1, 'Solarium Room 1', '', 1),
  (2, 'Solarium Room 1', '', 2);

INSERT OR IGNORE INTO beds (id, room_id, name)
VALUES
  (1, 1, 'Bed 1'),
  (2, 2, 'Bed 1');

INSERT OR IGNORE INTO doors (
  id,
  room_id,
  location_id,
  name,
  mqtt_topic
)
VALUES
  (1, NULL, 1, 'Main Entrance', 'solarium/frontdoor'),
  (2, NULL, 2, 'Main Entrance', 'solarium/enkoping2/frontdoor');

-- Indexes
CREATE INDEX IF NOT EXISTS idx_appointments_client ON appointments(client_id);
CREATE INDEX IF NOT EXISTS idx_appointments_staff ON appointments(staff_id);
CREATE INDEX IF NOT EXISTS idx_appointments_date ON appointments(scheduled_date);
CREATE INDEX IF NOT EXISTS idx_appointments_status ON appointments(status);
CREATE INDEX IF NOT EXISTS idx_appointment_services_apt ON appointment_services(appointment_id);
CREATE INDEX IF NOT EXISTS idx_appointment_notes_apt ON appointment_notes(appointment_id);
CREATE INDEX IF NOT EXISTS idx_blocked_slots_staff ON blocked_slots(staff_id);
CREATE INDEX IF NOT EXISTS idx_blocked_slots_date ON blocked_slots(blocked_date);
CREATE INDEX IF NOT EXISTS idx_clients_name ON clients(name);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);
CREATE INDEX IF NOT EXISTS idx_services_category ON services(category);
CREATE INDEX IF NOT EXISTS idx_beds_room ON beds(room_id);
CREATE INDEX IF NOT EXISTS idx_beds_status ON beds(status);
CREATE INDEX IF NOT EXISTS idx_doors_room ON doors(room_id);
CREATE INDEX IF NOT EXISTS idx_sessions_client ON sessions(client_id);
CREATE INDEX IF NOT EXISTS idx_sessions_bed ON sessions(bed_id);
CREATE INDEX IF NOT EXISTS idx_access_logs_door ON access_logs(door_id);

-- Solarium pricing (server-side source of truth, in öre per minute)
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

-- Admin authentication
CREATE TABLE IF NOT EXISTS admin_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  admin_user_id INTEGER NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_user
ON admin_sessions(admin_user_id);

-- Smart Gate control for solarium beds
CREATE TABLE IF NOT EXISTS smart_gates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bed_id INTEGER NOT NULL UNIQUE REFERENCES beds(id) ON DELETE CASCADE,
  door_status TEXT NOT NULL DEFAULT 'closed',
  lock_status TEXT NOT NULL DEFAULT 'locked',
  last_opened_at TEXT,
  last_closed_at TEXT,
  updated_at TEXT DEFAULT (datetime('now')),
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_smart_gates_bed
ON smart_gates(bed_id);

-- Create a Smart Gate for every existing bed
INSERT OR IGNORE INTO smart_gates (bed_id)
SELECT id FROM beds;
CREATE INDEX IF NOT EXISTS idx_sessions_status
ON sessions(status);

CREATE INDEX IF NOT EXISTS idx_sessions_active_bed
ON sessions(bed_id, status);

CREATE INDEX IF NOT EXISTS idx_sessions_token_hash
ON sessions(session_token_hash);

-- Rate limit counters (per action+identifier). Each row stores the
-- window_start epoch so the limiter can roll the counter over.
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  bucket_key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

-- At most one live (not yet finished/cancelled) session per bed.
-- This is the database-level backstop against double-booking races.
CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_one_live_per_bed
ON sessions(bed_id)
WHERE status IN ('payment_pending', 'waiting', 'active');

