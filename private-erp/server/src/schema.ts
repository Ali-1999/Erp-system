import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

/* Multi-company model: every business is a tenant; every user, session,
   configuration, record and audit entry belongs to exactly one tenant.
   Records are addressed by an unguessable public_id, never by the
   sequential row id, and the server re-checks tenant + role + module +
   branch/department scope on every operation. */

export const tenants = sqliteTable("tenants", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /* optional | admins | admins-supervisors | everyone. Default optional,
     so switching MFA on never locks existing users out by surprise. */
  mfaPolicy: text("mfa_policy", { enum: ["optional", "admins", "admins-supervisors", "everyone"] })
    .notNull().default("optional"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  /* Salted PBKDF2-HMAC-SHA256, format pbkdf2-sha256$iterations$salt$hash.
     Plaintext passwords are never stored or logged. */
  passwordHash: text("password_hash").notNull(),
  role: text("role", { enum: ["Admin", "Supervisor", "Viewer"] }).notNull().default("Viewer"),
  branch: text("branch").notNull().default(""),
  department: text("department").notNull().default(""),
  /* JSON array of assigned module ids, or ["*"] for all modules. */
  modules: text("modules").notNull().default("[]"),
  active: integer("active").notNull().default(1),
  /* TOTP MFA, switched on per user. The secret must be recoverable by the
     server to check codes (that is how TOTP works), so it is never sent
     anywhere after enrolment, never logged, and never in any response
     except the one enrolment reply. Recovery codes are stored only as
     SHA-256 hashes. mfa_last_step makes every code single-use. */
  mfaEnrolledAt: integer("mfa_enrolled_at", { mode: "timestamp_ms" }),
  mfaSecret: text("mfa_secret"),
  mfaPendingSecret: text("mfa_pending_secret"),
  mfaLastStep: integer("mfa_last_step").notNull().default(0),
  mfaRecoveryHashes: text("mfa_recovery_hashes").notNull().default("[]"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const sessions = sqliteTable("sessions", {
  /* Only the SHA-256 hash of the opaque session token is stored. */
  tokenHash: text("token_hash").primaryKey(),
  userId: text("user_id").notNull(),
  tenantId: text("tenant_id").notNull(),
  expiresAt: integer("expires_at").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

/* Short-lived, single-use step between a correct password and a session
   when MFA is on. Only the token hash is stored; a challenge token is not
   a session and cannot be used as one. */
export const mfaChallenges = sqliteTable("mfa_challenges", {
  tokenHash: text("token_hash").primaryKey(),
  userId: text("user_id").notNull(),
  tenantId: text("tenant_id").notNull(),
  expiresAt: integer("expires_at").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const loginAttempts = sqliteTable("login_attempts", {
  emailHash: text("email_hash").primaryKey(),
  failures: integer("failures").notNull().default(0),
  windowStartedAt: integer("window_started_at").notNull(),
  lockedUntil: integer("locked_until").notNull().default(0),
});

export const tenantConfigs = sqliteTable("tenant_configs", {
  tenantId: text("tenant_id").primaryKey(),
  json: text("json").notNull(),
});

export const records = sqliteTable("records", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tenantId: text("tenant_id"),
  publicId: text("public_id"),
  createdBy: text("created_by"),
  branch: text("branch").notNull().default(""),
  department: text("department").notNull().default(""),
  module: text("module").notNull(),
  title: text("title").notNull(),
  status: text("status").notNull(),
  date: text("date").notNull(),
  party: text("party").notNull().default(""),
  quantity: real("quantity"),
  amount: real("amount"),
  notes: text("notes").notNull().default(""),
  custom: text("custom").notNull().default("{}"),
  photoBlobKey: text("photo_blob_key"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const auditLog = sqliteTable("audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tenantId: text("tenant_id"),
  actorId: text("actor_id"),
  action: text("action").notNull(),
  entity: text("entity").notNull(),
  detail: text("detail").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/* Pre-login single-workspace config, adopted by the first company that
   signs up and never read again afterwards. */
export const workspaceConfig = sqliteTable("workspace_config", {
  id: integer("id").primaryKey(),
  json: text("json").notNull(),
});
