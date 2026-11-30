CREATE TABLE IF NOT EXISTS users(uuid TEXT PRIMARY KEY, name TEXT NOT NULL, name_lc TEXT NOT NULL, created INTEGER, last_seen INTEGER DEFAULT 0, state TEXT, version TEXT, mode TEXT);
CREATE INDEX IF NOT EXISTS idx_users_name ON users(name_lc);
CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, uuid TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS nonces(nonce TEXT PRIMARY KEY, name_lc TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS friends(a TEXT NOT NULL, b TEXT NOT NULL, status TEXT NOT NULL, requester TEXT NOT NULL, created INTEGER, PRIMARY KEY(a, b));
CREATE INDEX IF NOT EXISTS idx_friends_b ON friends(b);
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, from_uuid TEXT NOT NULL, to_uuid TEXT NOT NULL, body TEXT NOT NULL, ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_msg_to ON messages(to_uuid, id);
CREATE INDEX IF NOT EXISTS idx_msg_pair ON messages(from_uuid, to_uuid, id);
CREATE TABLE IF NOT EXISTS invites(id INTEGER PRIMARY KEY AUTOINCREMENT, from_uuid TEXT NOT NULL, to_uuid TEXT NOT NULL, version TEXT, mode TEXT, ts INTEGER NOT NULL, state TEXT DEFAULT 'pending');
CREATE INDEX IF NOT EXISTS idx_inv_to ON invites(to_uuid, state);
-- v2 (launcher 1.7.0): shared worlds
ALTER TABLE users ADD COLUMN host_ip TEXT;
ALTER TABLE users ADD COLUMN host_port INTEGER;
ALTER TABLE users ADD COLUMN voice_port INTEGER;
