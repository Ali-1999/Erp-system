ALTER TABLE tenants ADD COLUMN mfa_policy TEXT NOT NULL DEFAULT 'optional';
--> statement-breakpoint
ALTER TABLE users ADD COLUMN mfa_secret TEXT;
--> statement-breakpoint
ALTER TABLE users ADD COLUMN mfa_pending_secret TEXT;
--> statement-breakpoint
ALTER TABLE users ADD COLUMN mfa_last_step INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE users ADD COLUMN mfa_recovery_hashes TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
CREATE TABLE mfa_challenges (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX mfa_challenges_user ON mfa_challenges (user_id);
--> statement-breakpoint
CREATE INDEX records_tenant_date ON records (tenant_id, date DESC, id DESC);
