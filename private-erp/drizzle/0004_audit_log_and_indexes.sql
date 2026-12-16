CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX records_module_date ON records (module, date DESC, id DESC);
--> statement-breakpoint
CREATE INDEX records_date ON records (date DESC, id DESC);
--> statement-breakpoint
CREATE INDEX audit_log_created ON audit_log (id DESC);
