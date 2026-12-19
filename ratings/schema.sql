-- The ratings server's database (Cloudflare D1). Run once: npx wrangler d1 execute sms-ratings --remote --file schema.sql
CREATE TABLE IF NOT EXISTS votes (item TEXT NOT NULL, user TEXT NOT NULL, stars INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (item, user));
CREATE TABLE IF NOT EXISTS logins (state TEXT PRIMARY KEY, token TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL);
