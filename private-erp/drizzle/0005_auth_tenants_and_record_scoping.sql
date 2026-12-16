CREATE TABLE tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'Viewer',
  branch TEXT NOT NULL DEFAULT '',
  department TEXT NOT NULL DEFAULT '',
  modules TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1,
  mfa_enrolled_at INTEGER,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX users_tenant ON users (tenant_id);
--> statement-breakpoint
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX sessions_user ON sessions (user_id);
--> statement-breakpoint
CREATE TABLE login_attempts (
  email_hash TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  window_started_at INTEGER NOT NULL,
  locked_until INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE tenant_configs (
  tenant_id TEXT PRIMARY KEY,
  json TEXT NOT NULL
);
--> statement-breakpoint
ALTER TABLE records ADD COLUMN tenant_id TEXT;
--> statement-breakpoint
ALTER TABLE records ADD COLUMN public_id TEXT;
--> statement-breakpoint
ALTER TABLE records ADD COLUMN created_by TEXT;
--> statement-breakpoint
ALTER TABLE records ADD COLUMN branch TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE records ADD COLUMN department TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE UNIQUE INDEX records_public_id ON records (public_id);
--> statement-breakpoint
CREATE INDEX records_tenant_module_date ON records (tenant_id, module, date DESC, id DESC);
--> statement-breakpoint
ALTER TABLE audit_log ADD COLUMN tenant_id TEXT;
--> statement-breakpoint
ALTER TABLE audit_log ADD COLUMN actor_id TEXT;
--> statement-breakpoint
CREATE INDEX audit_log_tenant ON audit_log (tenant_id, id DESC);
