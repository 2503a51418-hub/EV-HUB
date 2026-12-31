CREATE TABLE IF NOT EXISTS bookings (
    id TEXT PRIMARY KEY,
    driver_email TEXT,
    station_name TEXT NOT NULL,
    vehicle_number TEXT,
    booking_date TEXT,
    booking_time TEXT,
    status TEXT NOT NULL,
    amount NUMERIC(12, 2),
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS bookings_driver_email_idx ON bookings (driver_email);
CREATE INDEX IF NOT EXISTS bookings_updated_at_idx ON bookings (updated_at DESC);

CREATE TABLE IF NOT EXISTS users (
    email TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'admin')),
    password_hash TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stations (
    id BIGINT PRIMARY KEY,
    name TEXT NOT NULL,
    payload JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reviews (
    sort_order INTEGER PRIMARY KEY,
    payload JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS problem_reports (
    id TEXT PRIMARY KEY,
    report_type TEXT NOT NULL,
    station_name TEXT,
    description TEXT,
    urgency TEXT NOT NULL,
    user_name TEXT,
    status TEXT NOT NULL,
    resolution TEXT,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE stations ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS plan TEXT NOT NULL DEFAULT 'basic'
    CHECK (plan IN ('basic', 'silver', 'gold'));

ALTER TABLE bookings
    ADD COLUMN IF NOT EXISTS account_email TEXT REFERENCES users(email),
    ADD COLUMN IF NOT EXISTS station_id BIGINT REFERENCES stations(id),
    ADD COLUMN IF NOT EXISTS connector TEXT CHECK (connector IN ('CCS2', 'Type 2', 'CHAdeMO')),
    ADD COLUMN IF NOT EXISTS slot_date DATE,
    ADD COLUMN IF NOT EXISTS slot_time TIME,
    ADD COLUMN IF NOT EXISTS charger_number INTEGER CHECK (charger_number BETWEEN 1 AND 100),
    ADD COLUMN IF NOT EXISTS verification_code TEXT UNIQUE,
    ADD COLUMN IF NOT EXISTS request_key UUID,
    ADD COLUMN IF NOT EXISTS request_fingerprint TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS bookings_charger_slot_idx
    ON bookings (station_id, slot_date, slot_time, charger_number)
    WHERE charger_number IS NOT NULL AND status IN ('Upcoming', 'Checked in', 'Completed');
CREATE UNIQUE INDEX IF NOT EXISTS bookings_driver_slot_idx
    ON bookings (account_email, slot_date, slot_time)
    WHERE charger_number IS NOT NULL AND status IN ('Upcoming', 'Checked in', 'Completed');
CREATE UNIQUE INDEX IF NOT EXISTS bookings_request_idx
    ON bookings (account_email, request_key) WHERE request_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS bookings_station_schedule_idx
    ON bookings (station_id, slot_date, slot_time)
    WHERE status IN ('Upcoming', 'Checked in', 'Completed');
CREATE INDEX IF NOT EXISTS bookings_current_slot_idx
    ON bookings (slot_date, slot_time, station_id)
    WHERE status IN ('Upcoming', 'Checked in', 'Completed');
CREATE INDEX IF NOT EXISTS bookings_owner_history_idx
    ON bookings (account_email, created_at DESC);
CREATE INDEX IF NOT EXISTS bookings_upcoming_idx
    ON bookings (slot_date, slot_time) WHERE status = 'Upcoming' AND slot_date IS NOT NULL;

CREATE SEQUENCE IF NOT EXISTS evhub_review_order;
ALTER TABLE reviews ALTER COLUMN sort_order SET DEFAULT nextval('evhub_review_order');
ALTER TABLE reviews
    ADD COLUMN IF NOT EXISTS station_id BIGINT REFERENCES stations(id),
    ADD COLUMN IF NOT EXISTS author_email TEXT REFERENCES users(email),
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS request_key UUID;
CREATE UNIQUE INDEX IF NOT EXISTS reviews_request_idx ON reviews (author_email, request_key)
    WHERE request_key IS NOT NULL;

ALTER TABLE problem_reports
    ADD COLUMN IF NOT EXISTS station_id BIGINT REFERENCES stations(id),
    ADD COLUMN IF NOT EXISTS reporter_email TEXT REFERENCES users(email),
    ADD COLUMN IF NOT EXISTS request_key UUID;
CREATE INDEX IF NOT EXISTS reports_owner_history_idx ON problem_reports (reporter_email, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS reports_request_idx ON problem_reports (reporter_email, request_key)
    WHERE request_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    email TEXT NOT NULL REFERENCES users(email),
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS sessions_email_idx ON sessions (email);

CREATE TABLE IF NOT EXISTS driver_vehicles (
    id UUID PRIMARY KEY,
    email TEXT NOT NULL REFERENCES users(email),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    battery_kwh NUMERIC(6, 1) NOT NULL CHECK (battery_kwh BETWEEN 1 AND 250),
    connector TEXT NOT NULL CHECK (connector IN ('CCS2', 'Type 2', 'CHAdeMO')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (email, name, battery_kwh, connector)
);

CREATE TABLE IF NOT EXISTS station_queue (
    station_id BIGINT NOT NULL REFERENCES stations(id),
    email TEXT NOT NULL REFERENCES users(email),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    left_at TIMESTAMPTZ,
    PRIMARY KEY (station_id, email)
);
CREATE INDEX IF NOT EXISTS station_queue_active_idx
    ON station_queue (station_id, joined_at, email) WHERE left_at IS NULL;
CREATE INDEX IF NOT EXISTS station_queue_owner_idx
    ON station_queue (email, station_id) WHERE left_at IS NULL;

CREATE TABLE IF NOT EXISTS booking_policy (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    grace_minutes INTEGER NOT NULL DEFAULT 15 CHECK (grace_minutes IN (10, 15, 20, 30)),
    waive_fee BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO booking_policy (singleton) VALUES (TRUE) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS fraud_alerts (
    booking_id TEXT NOT NULL REFERENCES bookings(id),
    reason TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (booking_id, reason)
);

CREATE TABLE IF NOT EXISTS evhub_migrations (
    id TEXT PRIMARY KEY
);
