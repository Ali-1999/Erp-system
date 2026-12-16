DROP TABLE entry_details;
--> statement-breakpoint
DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  module TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  date TEXT NOT NULL,
  party TEXT NOT NULL DEFAULT '',
  quantity REAL,
  amount REAL,
  notes TEXT NOT NULL DEFAULT '',
  custom TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE workspace_config (
  id INTEGER PRIMARY KEY,
  json TEXT NOT NULL
);
