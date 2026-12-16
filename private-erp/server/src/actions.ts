import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, count, desc, eq, inArray, isNull, ne, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import * as schema from "./schema";

/* ── Security model ────────────────────────────────────────────────────
   - Every company is a tenant. Users, sessions, configuration, records,
     attachments and audit entries belong to exactly one tenant.
   - The actor is ALWAYS derived from the server-side session. No action
     accepts a client-supplied user, company or owner id, so there is
     nothing to tamper with.
   - Records are addressed by unguessable UUIDs, and every by-id read,
     update, delete, link and export re-checks tenant + assigned modules
     + branch/department scope + role on the server. A record outside the
     actor's scope returns the same "Record not found." as one that never
     existed — no existence or field leak (IDOR / broken access control).
   - Lists, search, dashboards, reports and exports all read through the
     same scoped query, so another company's data cannot appear in counts
     or totals either.
   - All queries are parameterized through Drizzle (no string-built SQL),
     inputs are schema-validated, and the React client renders text as
     text (no raw HTML), which covers SQL injection and XSS here.
   - Passwords: salted PBKDF2-HMAC-SHA256 (600k iterations), never stored
     or logged in plaintext. Sessions are opaque random tokens stored
     only as SHA-256 hashes, expire in 12 hours, and are sent in the
     action body rather than a cookie, so cookie-based CSRF does not
     apply. Login is rate-limited with lockout and generic errors.
   - MFA is on: TOTP (RFC 6238, SHA-1, 6 digits, 30s) with verified
     enrolment, single-use time steps (replay protection), hashed
     one-time recovery codes, the same lockout as passwords, and an
     Admin policy that can require it for Admins, Admins+Supervisors or
     everyone. Required-but-unenrolled users can reach enrolment only —
     no records — and existing users are never locked out by default.
   - Honest limits of this hosted MVP are listed in the Security screen:
     a production multi-tenant deployment additionally needs a managed
     identity provider, a WAF, backups/DR and independent penetration
     testing. No system can honestly claim to prevent every attack. */

type UserRow = typeof schema.users.$inferSelect;
type RecordRow = typeof schema.records.$inferSelect;
type MfaPolicy = "optional" | "admins" | "admins-supervisors" | "everyone";
type Actor = { user: UserRow; tenantName: string; tokenHash: string; modules: string[]; mfaPolicy: MfaPolicy; mfaRequired: boolean };

const enc = new TextEncoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const unb64 = (s: string) => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const sha256 = async (s: string) => b64(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));
const PBKDF2_ITERATIONS = 600_000;

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
}
async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(await pbkdf2(password, salt, PBKDF2_ITERATIONS))}`;
}
async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [, iterRaw, saltRaw, hashRaw] = stored.split("$");
  const iterations = Number(iterRaw);
  if (!iterations || !saltRaw || !hashRaw) return false;
  const expected = unb64(hashRaw);
  const actual = await pbkdf2(password, unb64(saltRaw), iterations);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= (actual[i] ?? 0) ^ (expected[i] ?? 0);
  return diff === 0;
}

const emailField = z.string().trim().toLowerCase().max(160)
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Enter a valid email address.");
const passwordField = z.string()
  .min(12, "Use at least 12 characters.").max(128)
  .regex(/[a-z]/, "Add a lowercase letter.")
  .regex(/[A-Z]/, "Add an uppercase letter.")
  .regex(/[0-9]/, "Add a number.")
  .regex(/[^A-Za-z0-9]/, "Add a symbol, e.g. ! or #.");
const sessionToken = z.string().min(20).max(200);
const roleField = z.enum(["Admin", "Supervisor", "Viewer"]);
const moduleId = z.string().trim().max(80).regex(/^[a-z0-9][a-z0-9-]*$/, "Invalid module.");
const assignedModules = z.array(z.union([z.literal("*"), moduleId])).max(120);

const recordSchema = z.object({
  id: z.string(),
  module: z.string(),
  title: z.string(),
  status: z.string(),
  date: z.string(),
  party: z.string(),
  quantity: z.number().nullable(),
  amount: z.number().nullable(),
  notes: z.string(),
  custom: z.string(),
  branch: z.string(),
  department: z.string(),
  photoUrl: z.string().nullable(),
});

const recordInput = {
  module: moduleId,
  title: z.string().trim().min(1, "Give this record a name.").max(160),
  status: z.string().trim().min(1).max(60),
  date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a real date.")
    .refine((d) => !Number.isNaN(new Date(`${d}T00:00:00`).getTime()), "Use a real date."),
  party: z.string().trim().max(160),
  quantity: z.number().finite().min(-1e12).max(1e12).nullable(),
  amount: z.number().finite().min(-1e12).max(1e12).nullable(),
  notes: z.string().trim().max(1000),
  custom: z.string().max(4000),
  branch: z.string().trim().max(80).optional(),
  department: z.string().trim().max(80).optional(),
};

const mfaPolicyField = z.enum(["optional", "admins", "admins-supervisors", "everyone"]);
const mfaCodeField = z.string().trim().min(6, "Enter the 6-digit code or a recovery code.").max(30);
const userSchema = z.object({
  id: z.string(), name: z.string(), email: z.string(), role: roleField,
  branch: z.string(), department: z.string(), modules: z.array(z.string()), active: z.boolean(),
  mfaEnabled: z.boolean(),
});
const mfaEnabled = (u: UserRow) => !!u.mfaSecret && !!u.mfaEnrolledAt;
const publicUser = (u: UserRow) => ({
  id: u.id, name: u.name, email: u.email, role: u.role, branch: u.branch,
  department: u.department, modules: parseModules(u.modules), active: u.active === 1,
  mfaEnabled: mfaEnabled(u),
});
const policyRequires = (policy: MfaPolicy, role: string) =>
  policy === "everyone" || (policy === "admins" && role === "Admin")
  || (policy === "admins-supervisors" && role !== "Viewer");
function parseModules(raw: string): string[] {
  try { const v = JSON.parse(raw) as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; }
  catch { return []; }
}

async function audit(ctx: Ctx, tenantId: string | null, actorId: string | null, action: string, entity: string, detail = "") {
  await ctx.db<typeof schema>().insert(schema.auditLog)
    .values({ tenantId, actorId, action, entity, detail: detail.slice(0, 300) });
}

async function startSession(ctx: Ctx, user: UserRow): Promise<string> {
  const token = b64(crypto.getRandomValues(new Uint8Array(32)));
  await ctx.db<typeof schema>().insert(schema.sessions).values({
    tokenHash: await sha256(token), userId: user.id, tenantId: user.tenantId,
    expiresAt: Date.now() + 12 * 60 * 60 * 1000,
  });
  return token;
}

/* ── TOTP MFA (RFC 6238) ───────────────────────────────────────────────
   Secrets and codes are never logged or audit-logged. A code's time step
   is recorded when accepted, so the same code can never be replayed,
   and recovery codes exist in the database only as SHA-256 hashes. */
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32(bytes: Uint8Array): string {
  let bits = 0, value = 0, out = "";
  for (const b of bytes) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function unbase32(s: string): Uint8Array {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of s.toUpperCase().replace(/[^A-Z2-7]/g, "")) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}
async function totpAt(secret: string, step: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", unbase32(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, BigInt(step));
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const offset = (mac[19] ?? 0) & 15;
  const binary = (((mac[offset] ?? 0) & 127) << 24) | ((mac[offset + 1] ?? 0) << 16)
    | ((mac[offset + 2] ?? 0) << 8) | (mac[offset + 3] ?? 0);
  return String(binary % 1_000_000).padStart(6, "0");
}
/** ±1 step for clock drift; returns the matched step or null. */
async function totpStep(secret: string, code: string): Promise<number | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const now = Math.floor(Date.now() / 30_000);
  for (const step of [now, now - 1, now + 1]) {
    const expected = await totpAt(secret, step);
    let diff = 0;
    for (let i = 0; i < 6; i++) diff |= expected.charCodeAt(i) ^ code.charCodeAt(i);
    if (diff === 0) return step;
  }
  return null;
}
const normalizeRecovery = (s: string) => s.toUpperCase().replace(/[^A-Z2-7]/g, "");
/** Checks a TOTP or recovery code and consumes it, so neither works twice. */
async function consumeMfaCode(ctx: Ctx, user: UserRow, raw: string): Promise<"totp" | "recovery" | null> {
  if (!user.mfaSecret) return null;
  const db = ctx.db<typeof schema>();
  const code = raw.trim();
  if (/^\d{6}$/.test(code)) {
    const step = await totpStep(user.mfaSecret, code);
    if (step === null || step <= user.mfaLastStep) return null; // wrong or replayed
    await db.update(schema.users).set({ mfaLastStep: step }).where(eq(schema.users.id, user.id));
    return "totp";
  }
  const normalized = normalizeRecovery(code);
  if (normalized.length < 10) return null;
  let hashes: string[] = [];
  try { hashes = JSON.parse(user.mfaRecoveryHashes) as string[]; } catch { hashes = []; }
  const hash = await sha256(normalized);
  if (!hashes.includes(hash)) return null;
  await db.update(schema.users)
    .set({ mfaRecoveryHashes: JSON.stringify(hashes.filter((h) => h !== hash)) })
    .where(eq(schema.users.id, user.id));
  return "recovery";
}
/** Shared password+MFA failure counter: 5 failures lock for 15 minutes. */
async function registerAuthFailure(ctx: Ctx, email: string): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const emailHash = await sha256(email);
  const now = Date.now();
  const [attempt] = await db.select().from(schema.loginAttempts).where(eq(schema.loginAttempts.emailHash, emailHash));
  const fresh = !attempt || now - attempt.windowStartedAt > 15 * 60 * 1000;
  const failures = fresh ? 1 : attempt.failures + 1;
  const lockedUntil = failures >= 5 ? now + 15 * 60 * 1000 : 0;
  await db.insert(schema.loginAttempts)
    .values({ emailHash, failures, windowStartedAt: fresh ? now : attempt.windowStartedAt, lockedUntil })
    .onConflictDoUpdate({ target: schema.loginAttempts.emailHash, set: { failures, windowStartedAt: fresh ? now : attempt.windowStartedAt, lockedUntil } });
  return lockedUntil > 0;
}
async function authLocked(ctx: Ctx, email: string): Promise<boolean> {
  const [attempt] = await ctx.db<typeof schema>().select().from(schema.loginAttempts)
    .where(eq(schema.loginAttempts.emailHash, await sha256(email)));
  return !!attempt && attempt.lockedUntil > Date.now();
}

/** The one place identity comes from: the server-side session. */
async function requireActor(ctx: Ctx, token: string, opts: { allowMfaSetup?: boolean } = {}): Promise<Actor> {
  const db = ctx.db<typeof schema>();
  const tokenHash = await sha256(token);
  const [session] = await db.select().from(schema.sessions).where(eq(schema.sessions.tokenHash, tokenHash));
  if (!session || session.expiresAt < Date.now()) throw new Error("Your session has ended. Please log in again.");
  const [user] = await db.select().from(schema.users)
    .where(and(eq(schema.users.id, session.userId), eq(schema.users.tenantId, session.tenantId)));
  if (!user || user.active !== 1) throw new Error("Your session has ended. Please log in again.");
  const [tenant] = await db.select().from(schema.tenants).where(eq(schema.tenants.id, user.tenantId));
  const mfaPolicy: MfaPolicy = tenant?.mfaPolicy ?? "optional";
  const mfaRequired = policyRequires(mfaPolicy, user.role);
  /* Server-side, not a hidden screen: a user whose role must use MFA and
     has not enrolled can reach enrolment and nothing else. */
  if (mfaRequired && !mfaEnabled(user) && !opts.allowMfaSetup)
    throw new Error("Your company requires multi-factor authentication for your role. Set it up to continue.");
  return { user, tenantName: tenant?.name ?? "", tokenHash, modules: parseModules(user.modules), mfaPolicy, mfaRequired };
}

const moduleAllowed = (a: Actor, module: string) =>
  a.user.role === "Admin" || a.modules.includes("*") || a.modules.includes(module);

type ConfigSecurity = { permissions: Record<string, string>; lockedThrough: string };
function configSecurity(json: string | null): ConfigSecurity {
  try {
    const c = JSON.parse(json ?? "{}") as Partial<ConfigSecurity>;
    return { permissions: c.permissions ?? {}, lockedThrough: typeof c.lockedThrough === "string" ? c.lockedThrough : "" };
  } catch { return { permissions: {}, lockedThrough: "" }; }
}
async function tenantConfigJson(ctx: Ctx, tenantId: string): Promise<string | null> {
  const [cfg] = await ctx.db<typeof schema>().select().from(schema.tenantConfigs)
    .where(eq(schema.tenantConfigs.tenantId, tenantId));
  return cfg?.json ?? null;
}
const securityOf = async (ctx: Ctx, a: Actor) => configSecurity(await tenantConfigJson(ctx, a.user.tenantId));

function canWrite(a: Actor, module: string, sec: ConfigSecurity): boolean {
  if (a.user.role === "Viewer" || !moduleAllowed(a, module)) return false;
  const perm = sec.permissions[module];
  if (perm === "Read-only") return false;
  if (perm === "Admin edits only" && a.user.role !== "Admin") return false;
  return true;
}
function requireWrite(a: Actor, module: string, sec: ConfigSecurity) {
  if (!canWrite(a, module, sec)) throw new Error("Your account cannot change records in that module.");
}

const LOCKED_MODULES = new Set(["finance", "chart-accounts", "journals", "invoices", "bills", "payments", "expenses", "bank-accounts", "payroll-runs", "payslips"]);
function checkPeriodLock(sec: ConfigSecurity, module: string, date: string) {
  if (LOCKED_MODULES.has(module) && sec.lockedThrough && date <= sec.lockedThrough)
    throw new Error(`That period is locked through ${sec.lockedThrough}. An Admin can unlock it in Reports.`);
}

/** SQL scope shared by lists, dashboards, reports and exports. */
function scopeConditions(a: Actor): SQL[] {
  const conds: SQL[] = [eq(schema.records.tenantId, a.user.tenantId)];
  if (a.user.role !== "Admin" && !a.modules.includes("*"))
    conds.push(inArray(schema.records.module, a.modules.length ? a.modules : ["__none__"]));
  if (a.user.branch) conds.push(eq(schema.records.branch, a.user.branch));
  if (a.user.department) conds.push(eq(schema.records.department, a.user.department));
  return conds;
}
const inScope = (a: Actor, r: RecordRow) =>
  r.tenantId === a.user.tenantId && moduleAllowed(a, r.module)
  && (!a.user.branch || r.branch === a.user.branch)
  && (!a.user.department || r.department === a.user.department);

/** Object-level authorization: out-of-scope and nonexistent look identical. */
async function recordOrNotFound(ctx: Ctx, a: Actor, publicId: string, intent: string): Promise<RecordRow> {
  const [row] = await ctx.db<typeof schema>().select().from(schema.records)
    .where(and(eq(schema.records.publicId, publicId), eq(schema.records.tenantId, a.user.tenantId)));
  if (!row || !inScope(a, row)) {
    await audit(ctx, a.user.tenantId, a.user.id, "access denied", "security", `${a.user.email} tried to ${intent} a record outside their scope`);
    throw new Error("Record not found.");
  }
  return row;
}

/** Custom fields must be a flat string map; a linked record must be in scope. */
async function sanitizeCustom(ctx: Ctx, a: Actor, raw: string): Promise<string> {
  let parsed: unknown;
  try { parsed = JSON.parse(raw || "{}"); } catch { throw new Error("Record fields were not valid."); }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("Record fields were not valid.");
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>).slice(0, 60))
    if (/^[A-Za-z0-9_-]{1,60}$/.test(k) && (typeof v === "string" || typeof v === "number")) clean[k] = String(v).slice(0, 500);
  if (clean["_link"]) await recordOrNotFound(ctx, a, clean["_link"], "link to");
  return JSON.stringify(clean);
}

/** A scoped user can never write outside their branch/department. */
const forcedScope = (a: Actor, branch?: string, department?: string) => ({
  branch: a.user.branch || branch || "",
  department: a.user.department || department || "",
});

async function toRecord(ctx: Ctx, r: RecordRow) {
  return {
    id: r.publicId ?? "", module: r.module, title: r.title, status: r.status, date: r.date,
    party: r.party, quantity: r.quantity, amount: r.amount, notes: r.notes, custom: r.custom,
    branch: r.branch, department: r.department,
    photoUrl: r.photoBlobKey ? await ctx.blobs.getUrl(r.photoBlobKey).catch(() => null) : null,
  };
}

/** Real image bytes only — the declared type is not trusted. */
function imageType(bytes: Uint8Array): string | null {
  const at = (i: number) => bytes[i] ?? 0;
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "image/jpeg";
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return "image/png";
  if (String.fromCharCode(at(0), at(1), at(2)) === "GIF") return "image/gif";
  if (String.fromCharCode(at(0), at(1), at(2), at(3)) === "RIFF" && String.fromCharCode(at(8), at(9), at(10), at(11)) === "WEBP") return "image/webp";
  return null;
}

export const Actions = {
  signUp: defineAction({
    description: "Creates a new company workspace and its first Admin account with a strong, salted-hashed password, and starts a session.",
    request: z.object({
      company: z.string().trim().min(1, "Enter your company name.").max(120),
      name: z.string().trim().min(1, "Enter your name.").max(100),
      email: emailField, password: passwordField,
    }),
    response: z.object({ sessionToken: z.string(), user: userSchema, company: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [existing] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, args.email));
      if (existing) throw new Error("That email already has an account. Log in instead.");
      const firstCompany = (await db.select({ id: schema.tenants.id }).from(schema.tenants).limit(1)).length === 0;
      const tenantId = crypto.randomUUID();
      await db.insert(schema.tenants).values({ id: tenantId, name: args.company });
      const [user] = await db.insert(schema.users).values({
        id: crypto.randomUUID(), tenantId, name: args.name, email: args.email,
        passwordHash: await hashPassword(args.password), role: "Admin", modules: JSON.stringify(["*"]),
      }).returning();
      if (!user) throw new Error("The account could not be created.");
      if (firstCompany) {
        /* Adopt the pre-login workspace (this private ERP's own data) into
           the first company, with unguessable ids. Later companies start
           empty and can never see it. */
        const [legacy] = await db.select().from(schema.workspaceConfig).where(eq(schema.workspaceConfig.id, 1));
        if (legacy) await db.insert(schema.tenantConfigs).values({ tenantId, json: legacy.json });
        for (const r of await db.select().from(schema.records).where(isNull(schema.records.tenantId)))
          await db.update(schema.records).set({ tenantId, publicId: r.publicId ?? crypto.randomUUID() }).where(eq(schema.records.id, r.id));
        await db.update(schema.auditLog).set({ tenantId }).where(isNull(schema.auditLog.tenantId));
      }
      await audit(ctx, tenantId, user.id, "company created", "security", `${args.company} · Admin ${args.email}`);
      return { sessionToken: await startSession(ctx, user), user: publicUser(user), company: args.company };
    },
  }),

  logIn: defineAction({
    description: "Checks email and password with lockout and generic errors; when MFA is on it returns a short-lived MFA challenge instead of a session.",
    request: z.object({ email: emailField, password: z.string().min(1, "Enter your password.").max(128) }),
    response: z.object({ sessionToken: z.string(), mfaChallenge: z.string(), user: userSchema, company: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (await authLocked(ctx, args.email))
        throw new Error("Too many failed logins. This account is locked for a few minutes — try again later.");
      const [user] = await db.select().from(schema.users).where(eq(schema.users.email, args.email));
      /* Verify against a dummy hash when the account does not exist, so
         timing does not reveal which emails are registered. */
      const ok = user && user.active === 1
        ? await verifyPassword(args.password, user.passwordHash)
        : (await pbkdf2(args.password, new Uint8Array(16), PBKDF2_ITERATIONS), false);
      if (!ok || !user) {
        const locked = await registerAuthFailure(ctx, args.email);
        if (user) await audit(ctx, user.tenantId, user.id, locked ? "login locked out" : "login failed", "security", args.email);
        throw new Error("Email or password is incorrect.");
      }
      const [tenant] = await db.select().from(schema.tenants).where(eq(schema.tenants.id, user.tenantId));
      if (mfaEnabled(user)) {
        /* No session yet, and the failure counter stays until MFA passes,
           so password+MFA guessing shares one lockout. One live challenge. */
        await db.delete(schema.mfaChallenges).where(eq(schema.mfaChallenges.userId, user.id));
        const challenge = b64(crypto.getRandomValues(new Uint8Array(32)));
        await db.insert(schema.mfaChallenges).values({
          tokenHash: await sha256(challenge), userId: user.id, tenantId: user.tenantId,
          expiresAt: Date.now() + 5 * 60 * 1000,
        });
        await audit(ctx, user.tenantId, user.id, "mfa challenge issued", "security", user.email);
        return { sessionToken: "", mfaChallenge: challenge, user: publicUser(user), company: tenant?.name ?? "" };
      }
      await db.delete(schema.loginAttempts).where(eq(schema.loginAttempts.emailHash, await sha256(args.email)));
      await audit(ctx, user.tenantId, user.id, "logged in", "security", user.email);
      return { sessionToken: await startSession(ctx, user), mfaChallenge: "", user: publicUser(user), company: tenant?.name ?? "" };
    },
  }),

  verifyMfaLogin: defineAction({
    description: "Completes an MFA login with a single-use TOTP or recovery code, under the same lockout as passwords; replayed codes are refused.",
    request: z.object({ mfaChallenge: sessionToken, code: mfaCodeField }),
    response: z.object({ sessionToken: z.string(), user: userSchema, company: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [challenge] = await db.select().from(schema.mfaChallenges)
        .where(eq(schema.mfaChallenges.tokenHash, await sha256(args.mfaChallenge)));
      if (!challenge || challenge.expiresAt < Date.now())
        throw new Error("That sign-in attempt has expired. Log in again.");
      const [user] = await db.select().from(schema.users)
        .where(and(eq(schema.users.id, challenge.userId), eq(schema.users.tenantId, challenge.tenantId)));
      if (!user || user.active !== 1 || !mfaEnabled(user)) throw new Error("That sign-in attempt has expired. Log in again.");
      if (await authLocked(ctx, user.email))
        throw new Error("Too many failed logins. This account is locked for a few minutes — try again later.");
      const how = await consumeMfaCode(ctx, user, args.code);
      if (!how) {
        const locked = await registerAuthFailure(ctx, user.email);
        if (locked) await db.delete(schema.mfaChallenges).where(eq(schema.mfaChallenges.userId, user.id));
        await audit(ctx, user.tenantId, user.id, locked ? "mfa locked out" : "mfa failed", "security", user.email);
        throw new Error("That code is not correct, or was already used. Wait for the next code and try again.");
      }
      await db.delete(schema.mfaChallenges).where(eq(schema.mfaChallenges.userId, user.id));
      await db.delete(schema.loginAttempts).where(eq(schema.loginAttempts.emailHash, await sha256(user.email)));
      const [tenant] = await db.select().from(schema.tenants).where(eq(schema.tenants.id, user.tenantId));
      await audit(ctx, user.tenantId, user.id, "logged in with mfa", "security", `${user.email} · ${how}`);
      return { sessionToken: await startSession(ctx, user), user: publicUser(user), company: tenant?.name ?? "" };
    },
  }),

  beginMfaEnrollment: defineAction({
    description: "Starts TOTP MFA enrolment for the logged-in user after re-checking their password, returning the manual key and otpauth URI once.",
    request: z.object({ sessionToken, password: z.string().min(1, "Enter your password.").max(128) }),
    response: z.object({ secret: z.string(), otpauthUri: z.string() }),
    async handler(ctx, args) {
      const a = await requireActor(ctx, args.sessionToken, { allowMfaSetup: true });
      if (mfaEnabled(a.user)) throw new Error("MFA is already on. Turn it off first if you need to set it up again.");
      if (await authLocked(ctx, a.user.email))
        throw new Error("Too many failed attempts. This account is locked for a few minutes — try again later.");
      if (!(await verifyPassword(args.password, a.user.passwordHash))) {
        const locked = await registerAuthFailure(ctx, a.user.email);
        await audit(ctx, a.user.tenantId, a.user.id, locked ? "mfa locked out" : "mfa enrolment failed", "security", a.user.email);
        throw new Error("Your password is incorrect.");
      }
      const secret = base32(crypto.getRandomValues(new Uint8Array(20)));
      await ctx.db<typeof schema>().update(schema.users).set({ mfaPendingSecret: secret })
        .where(eq(schema.users.id, a.user.id));
      await audit(ctx, a.user.tenantId, a.user.id, "mfa enrolment started", "security", a.user.email);
      const label = encodeURIComponent(`${a.tenantName || "ERP"}:${a.user.email}`);
      return {
        secret,
        otpauthUri: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(a.tenantName || "ERP")}&algorithm=SHA1&digits=6&period=30`,
      };
    },
  }),

  confirmMfaEnrollment: defineAction({
    description: "Switches MFA on only after a valid code from the authenticator, and returns ten one-time recovery codes shown once.",
    request: z.object({ sessionToken, code: mfaCodeField }),
    response: z.object({ recoveryCodes: z.array(z.string()) }),
    async handler(ctx, args) {
      const a = await requireActor(ctx, args.sessionToken, { allowMfaSetup: true });
      if (!a.user.mfaPendingSecret) throw new Error("Start MFA setup first, then enter the code from your authenticator.");
      if (await authLocked(ctx, a.user.email))
        throw new Error("Too many failed attempts. This account is locked for a few minutes — try again later.");
      const step = await totpStep(a.user.mfaPendingSecret, args.code.trim());
      if (step === null) {
        const locked = await registerAuthFailure(ctx, a.user.email);
        await audit(ctx, a.user.tenantId, a.user.id, locked ? "mfa locked out" : "mfa enrolment failed", "security", a.user.email);
        throw new Error("That code is not correct. Check your authenticator's time and try the next code.");
      }
      const recoveryCodes = Array.from({ length: 10 }, () => {
        const raw = base32(crypto.getRandomValues(new Uint8Array(8))).slice(0, 12);
        return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
      });
      const db = ctx.db<typeof schema>();
      await db.update(schema.users).set({
        mfaSecret: a.user.mfaPendingSecret, mfaPendingSecret: null,
        mfaEnrolledAt: new Date(), mfaLastStep: step,
        mfaRecoveryHashes: JSON.stringify(await Promise.all(recoveryCodes.map((c) => sha256(normalizeRecovery(c))))),
      }).where(eq(schema.users.id, a.user.id));
      await db.delete(schema.loginAttempts).where(eq(schema.loginAttempts.emailHash, await sha256(a.user.email)));
      await audit(ctx, a.user.tenantId, a.user.id, "mfa enabled", "security", a.user.email);
      /* No query invalidation here: the client must keep the one-time
         recovery codes on screen until the user says they saved them. */
      return { recoveryCodes };
    },
  }),

  disableMfa: defineAction({
    description: "Turns MFA off or resets it only with the current password plus a valid single-use MFA or recovery code, and ends other sessions.",
    request: z.object({ sessionToken, password: z.string().min(1, "Enter your password.").max(128), code: mfaCodeField }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const a = await requireActor(ctx, args.sessionToken, { allowMfaSetup: true });
      if (!mfaEnabled(a.user)) throw new Error("MFA is not on for this account.");
      if (await authLocked(ctx, a.user.email))
        throw new Error("Too many failed attempts. This account is locked for a few minutes — try again later.");
      const passwordOk = await verifyPassword(args.password, a.user.passwordHash);
      const how = passwordOk ? await consumeMfaCode(ctx, a.user, args.code) : null;
      if (!passwordOk || !how) {
        const locked = await registerAuthFailure(ctx, a.user.email);
        await audit(ctx, a.user.tenantId, a.user.id, locked ? "mfa locked out" : "mfa disable failed", "security", a.user.email);
        throw new Error("Your password or code is not correct, or the code was already used.");
      }
      const db = ctx.db<typeof schema>();
      await db.update(schema.users).set({
        mfaSecret: null, mfaPendingSecret: null, mfaEnrolledAt: null,
        mfaLastStep: 0, mfaRecoveryHashes: "[]",
      }).where(eq(schema.users.id, a.user.id));
      await db.delete(schema.sessions)
        .where(and(eq(schema.sessions.userId, a.user.id), ne(schema.sessions.tokenHash, a.tokenHash)));
      await audit(ctx, a.user.tenantId, a.user.id, "mfa disabled", "security", `${a.user.email} · ${how}`);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  setMfaPolicy: defineAction({
    description: "Admin only: sets whether MFA is optional or required for Admins, Admins and Supervisors, or everyone in the Admin's own company.",
    request: z.object({ sessionToken, policy: mfaPolicyField }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const a = await requireActor(ctx, args.sessionToken);
      if (a.user.role !== "Admin") throw new Error("Only an Admin can set the MFA policy.");
      await ctx.db<typeof schema>().update(schema.tenants).set({ mfaPolicy: args.policy })
        .where(eq(schema.tenants.id, a.user.tenantId));
      await audit(ctx, a.user.tenantId, a.user.id, "mfa policy changed", "security", args.policy);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  logOut: defineAction({
    description: "Ends the current session on the server.",
    request: z.object({ sessionToken }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db<typeof schema>().delete(schema.sessions).where(eq(schema.sessions.tokenHash, await sha256(args.sessionToken)));
      return { ok: true };
    },
  }),

  getState: defineAction({
    description: "Returns the logged-in user's company, role and scope, that company's layout, and only the records their modules, branch and department allow.",
    request: z.object({ sessionToken }),
    response: z.object({
      company: z.string(),
      user: userSchema,
      users: z.array(userSchema),
      config: z.string().nullable(),
      records: z.array(recordSchema),
      mfaPolicy: mfaPolicyField,
      mfaRequired: z.boolean(),
      audit: z.array(z.object({ id: z.number(), action: z.string(), entity: z.string(), detail: z.string(), at: z.string() })),
    }),
    async handler(ctx, args) {
      const a = await requireActor(ctx, args.sessionToken, { allowMfaSetup: true });
      const db = ctx.db<typeof schema>();
      /* Required but not enrolled: identity and policy only, no data. */
      if (a.mfaRequired && !mfaEnabled(a.user))
        return { company: a.tenantName, user: publicUser(a.user), users: [], config: null,
          records: [], mfaPolicy: a.mfaPolicy, mfaRequired: true, audit: [] };
      const rows = await db.select().from(schema.records)
        .where(and(...scopeConditions(a)))
        .orderBy(desc(schema.records.date), desc(schema.records.id));
      return {
        company: a.tenantName,
        user: publicUser(a.user),
        /* The user directory is Admin-only; audit detail can name records,
           so it is Admin-only too. */
        users: a.user.role === "Admin"
          ? (await db.select().from(schema.users).where(eq(schema.users.tenantId, a.user.tenantId))).map(publicUser)
          : [],
        config: await tenantConfigJson(ctx, a.user.tenantId),
        records: await Promise.all(rows.map((r) => toRecord(ctx, r))),
        mfaPolicy: a.mfaPolicy,
        mfaRequired: a.mfaRequired,
        audit: a.user.role === "Admin"
          ? (await db.select().from(schema.auditLog).where(eq(schema.auditLog.tenantId, a.user.tenantId))
              .orderBy(desc(schema.auditLog.id)).limit(80))
              .map((x) => ({ id: x.id, action: x.action, entity: x.entity, detail: x.detail, at: x.createdAt.toISOString() }))
          : [],
      };
    },
  }),

  getRecord: defineAction({
    description: "Fetches one record by its unguessable id, only if it belongs to the user's company and scope; otherwise it is not found.",
    request: z.object({ sessionToken, id: z.string().min(1).max(80) }),
    response: z.object({ record: recordSchema }),
    async handler(ctx, args) {
      const a = await requireActor(ctx, args.sessionToken);
      return { record: await toRecord(ctx, await recordOrNotFound(ctx, a, args.id, "view")) };
    },
  }),

  listRecords: defineAction({
    description: "Lists one bounded page of records in the user's own company and scope, with optional module and text search, for large workspaces.",
    request: z.object({
      sessionToken, module: moduleId.optional(),
      search: z.string().trim().max(120).optional(),
      limit: z.number().int().min(1).max(100).default(20),
      offset: z.number().int().min(0).max(1_000_000).default(0),
    }),
    response: z.object({ records: z.array(recordSchema), total: z.number(), limit: z.number(), offset: z.number() }),
    async handler(ctx, args) {
      const a = await requireActor(ctx, args.sessionToken);
      const conds = scopeConditions(a);
      if (args.module) conds.push(eq(schema.records.module, args.module));
      if (args.search) {
        /* Parameterized LIKE with wildcards escaped: search text is data,
           never a pattern the caller controls. */
        const pattern = `%${args.search.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
        const like = (col: AnyColumn) => sql`${col} LIKE ${pattern} ESCAPE '\\'`;
        conds.push(or(like(schema.records.title), like(schema.records.party), like(schema.records.notes), like(schema.records.status)) as SQL);
      }
      const db = ctx.db<typeof schema>();
      const [total] = await db.select({ n: count() }).from(schema.records).where(and(...conds));
      const rows = await db.select().from(schema.records).where(and(...conds))
        .orderBy(desc(schema.records.date), desc(schema.records.id)).limit(args.limit).offset(args.offset);
      return { records: await Promise.all(rows.map((r) => toRecord(ctx, r))),
        total: total?.n ?? 0, limit: args.limit, offset: args.offset };
    },
  }),

  exportRecords: defineAction({
    description: "Exports records through the same server-side company, module, branch and department scope as every list and report.",
    request: z.object({ sessionToken, module: moduleId.optional() }),
    response: z.object({ records: z.array(recordSchema) }),
    async handler(ctx, args) {
      const a = await requireActor(ctx, args.sessionToken);
      const conds = scopeConditions(a);
      if (args.module) conds.push(eq(schema.records.module, args.module));
      const rows = await ctx.db<typeof schema>().select().from(schema.records)
        .where(and(...conds)).orderBy(desc(schema.records.date), desc(schema.records.id));
      await audit(ctx, a.user.tenantId, a.user.id, "exported", args.module ?? "workspace", `${rows.length} records`);
      return { records: await Promise.all(rows.map((r) => toRecord(ctx, r))) };
    },
  }),

  saveConfig: defineAction({
    description: "Saves the user's own company drag-and-drop layout; Viewers cannot, and only an Admin can change module permissions or the period lock.",
    request: z.object({ sessionToken, json: z.string().min(2).max(600000) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const a = await requireActor(ctx, args.sessionToken);
      if (a.user.role === "Viewer") throw new Error("Viewers cannot change the layout.");
      let parsed: unknown;
      try { parsed = JSON.parse(args.json); } catch { throw new Error("The layout was not valid."); }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("The layout was not valid.");
      if (a.user.role !== "Admin") {
        const before = configSecurity(await tenantConfigJson(ctx, a.user.tenantId));
        const after = configSecurity(args.json);
        if (JSON.stringify(before.permissions) !== JSON.stringify(after.permissions) || before.lockedThrough !== after.lockedThrough)
          throw new Error("Only an Admin can change module permissions or the period lock.");
      }
      const db = ctx.db<typeof schema>();
      await db.insert(schema.tenantConfigs).values({ tenantId: a.user.tenantId, json: args.json })
        .onConflictDoUpdate({ target: schema.tenantConfigs.tenantId, set: { json: args.json } });
      await audit(ctx, a.user.tenantId, a.user.id, "layout saved", "workspace");
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  addRecord: defineAction({
    description: "Adds one record to the user's own company, in a module and branch/department their account is assigned to.",
    request: z.object({
      sessionToken, ...recordInput,
      photo: z.object({ dataBase64: z.string().max(8000000), mimeType: z.string().max(60) }).optional(),
    }),
    response: z.object({ id: z.string() }),
    async handler(ctx, args) {
      const a = await requireActor(ctx, args.sessionToken);
      const sec = await securityOf(ctx, a);
      const { photo, sessionToken: _t, branch, department, ...values } = args;
      requireWrite(a, values.module, sec);
      checkPeriodLock(sec, values.module, values.date);
      values.custom = await sanitizeCustom(ctx, a, values.custom);
      let photoBlobKey: string | null = null;
      if (photo) {
        const bytes = unb64(photo.dataBase64);
        const type = imageType(bytes);
        if (!type || bytes.length > 6_000_000) throw new Error("Attach a JPEG, PNG, GIF or WebP image under 6 MB.");
        photoBlobKey = `tenants/${a.user.tenantId}/records/${crypto.randomUUID()}`;
        await ctx.blobs.put(photoBlobKey, bytes, { contentType: type });
      }
      const publicId = crypto.randomUUID();
      await ctx.db<typeof schema>().insert(schema.records).values({
        ...values, ...forcedScope(a, branch, department),
        tenantId: a.user.tenantId, publicId, createdBy: a.user.id, photoBlobKey,
      });
      await audit(ctx, a.user.tenantId, a.user.id, "created", values.module, values.title);
      ctx.invalidateQueries();
      return { id: publicId };
    },
  }),

  updateRecord: defineAction({
    description: "Updates one record by id, only inside the user's company, assigned modules and branch/department scope.",
    request: z.object({ sessionToken, id: z.string().min(1).max(80), ...recordInput }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const a = await requireActor(ctx, args.sessionToken);
      const sec = await securityOf(ctx, a);
      const existing = await recordOrNotFound(ctx, a, args.id, "edit");
      const { id: _id, sessionToken: _t, branch, department, ...values } = args;
      if (values.module !== existing.module) throw new Error("A record cannot be moved to another module.");
      requireWrite(a, existing.module, sec);
      checkPeriodLock(sec, existing.module, existing.date);
      checkPeriodLock(sec, existing.module, values.date);
      values.custom = await sanitizeCustom(ctx, a, values.custom);
      await ctx.db<typeof schema>().update(schema.records)
        .set({ ...values, ...forcedScope(a, branch ?? existing.branch, department ?? existing.department) })
        .where(and(eq(schema.records.id, existing.id), eq(schema.records.tenantId, a.user.tenantId)));
      await audit(ctx, a.user.tenantId, a.user.id, "updated", existing.module, values.title);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  importRecords: defineAction({
    description: "Bulk-imports records into the user's own company only, checking module permission, scope and period lock for every row.",
    request: z.object({ sessionToken, rows: z.array(z.object(recordInput)).min(1).max(500) }),
    response: z.object({ imported: z.number() }),
    async handler(ctx, args) {
      const a = await requireActor(ctx, args.sessionToken);
      const sec = await securityOf(ctx, a);
      const values = [];
      for (const r of args.rows) {
        requireWrite(a, r.module, sec);
        checkPeriodLock(sec, r.module, r.date);
        const { branch, department, ...rest } = r;
        values.push({
          ...rest, custom: await sanitizeCustom(ctx, a, rest.custom),
          ...forcedScope(a, branch, department),
          tenantId: a.user.tenantId, publicId: crypto.randomUUID(), createdBy: a.user.id,
        });
      }
      /* Payroll idempotency: the same person can never be paid twice for a
         period, even on a double submit or a second device. All rows are
         validated before one insert, so a bad row imports nothing. */
      const db = ctx.db<typeof schema>();
      const slips = values.filter((v) => v.module === "payslips");
      if (slips.length) {
        /* Only the people in this import, not every payslip ever paid. */
        const existing = await db.select().from(schema.records)
          .where(and(eq(schema.records.tenantId, a.user.tenantId), eq(schema.records.module, "payslips"),
            inArray(sql`lower(${schema.records.title})`, [...new Set(slips.map((v) => v.title.trim().toLowerCase()))])));
        const key = (title: string, custom: string) => {
          try { return `${title.trim().toLowerCase()}|${(JSON.parse(custom) as Record<string, string>)["f-period"] ?? ""}`; }
          catch { return title.trim().toLowerCase(); }
        };
        const seen = new Set(existing.map((r) => key(r.title, r.custom)));
        for (const v of slips) {
          if (seen.has(key(v.title, v.custom)))
            throw new Error(`A payslip for ${v.title} already exists for that period. Nothing was imported.`);
          seen.add(key(v.title, v.custom));
        }
      }
      await db.insert(schema.records).values(values);
      await audit(ctx, a.user.tenantId, a.user.id, "imported", args.rows[0]?.module ?? "records", `${args.rows.length} rows`);
      ctx.invalidateQueries();
      return { imported: args.rows.length };
    },
  }),

  deleteRecord: defineAction({
    description: "Deletes one record by id, only inside the user's company and scope, and removes its attachment.",
    request: z.object({ sessionToken, id: z.string().min(1).max(80) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const a = await requireActor(ctx, args.sessionToken);
      const sec = await securityOf(ctx, a);
      const existing = await recordOrNotFound(ctx, a, args.id, "delete");
      requireWrite(a, existing.module, sec);
      checkPeriodLock(sec, existing.module, existing.date);
      await ctx.db<typeof schema>().delete(schema.records)
        .where(and(eq(schema.records.id, existing.id), eq(schema.records.tenantId, a.user.tenantId)));
      if (existing.photoBlobKey) await ctx.blobs.delete(existing.photoBlobKey).catch(() => undefined);
      await audit(ctx, a.user.tenantId, a.user.id, "deleted", existing.module, existing.title);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  createUser: defineAction({
    description: "Admin only: creates a user in the Admin's own company with a role, assigned modules, and optional branch and department scope.",
    request: z.object({
      sessionToken,
      name: z.string().trim().min(1, "Enter their name.").max(100),
      email: emailField, password: passwordField, role: roleField,
      branch: z.string().trim().max(80), department: z.string().trim().max(80),
      modules: assignedModules,
    }),
    response: z.object({ user: userSchema }),
    async handler(ctx, args) {
      const a = await requireActor(ctx, args.sessionToken);
      if (a.user.role !== "Admin") throw new Error("Only an Admin can add users.");
      const db = ctx.db<typeof schema>();
      const [existing] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, args.email));
      if (existing) throw new Error("That email already has an account.");
      const [user] = await db.insert(schema.users).values({
        id: crypto.randomUUID(), tenantId: a.user.tenantId, name: args.name, email: args.email,
        passwordHash: await hashPassword(args.password), role: args.role,
        branch: args.branch, department: args.department, modules: JSON.stringify(args.modules),
      }).returning();
      if (!user) throw new Error("The user could not be created.");
      await audit(ctx, a.user.tenantId, a.user.id, "user created", "security",
        `${args.email} · ${args.role}${args.branch ? ` · branch ${args.branch}` : ""}${args.department ? ` · ${args.department}` : ""}`);
      ctx.invalidateQueries();
      return { user: publicUser(user) };
    },
  }),

  updateUserAccess: defineAction({
    description: "Admin only: changes a user in the Admin's own company — role, modules, branch, department or active state — and ends their sessions when deactivated.",
    request: z.object({
      sessionToken, userId: z.string().min(1).max(80), role: roleField,
      branch: z.string().trim().max(80), department: z.string().trim().max(80),
      modules: assignedModules, active: z.boolean(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const a = await requireActor(ctx, args.sessionToken);
      if (a.user.role !== "Admin") throw new Error("Only an Admin can change access.");
      const db = ctx.db<typeof schema>();
      const [target] = await db.select().from(schema.users)
        .where(and(eq(schema.users.id, args.userId), eq(schema.users.tenantId, a.user.tenantId)));
      if (!target) {
        await audit(ctx, a.user.tenantId, a.user.id, "access denied", "security", `${a.user.email} tried to change a user outside their company`);
        throw new Error("User not found.");
      }
      if (target.id === a.user.id && (!args.active || args.role !== "Admin"))
        throw new Error("You cannot deactivate or demote your own Admin account.");
      await db.update(schema.users).set({
        role: args.role, branch: args.branch, department: args.department,
        modules: JSON.stringify(args.modules), active: args.active ? 1 : 0,
      }).where(and(eq(schema.users.id, target.id), eq(schema.users.tenantId, a.user.tenantId)));
      if (!args.active) {
        await db.delete(schema.sessions).where(eq(schema.sessions.userId, target.id));
        await db.delete(schema.mfaChallenges).where(eq(schema.mfaChallenges.userId, target.id));
      }
      await audit(ctx, a.user.tenantId, a.user.id, "access changed", "security",
        `${target.email} · ${args.role}${args.active ? "" : " · deactivated"}`);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  changePassword: defineAction({
    description: "Changes the logged-in user's own password after checking the current one, and signs out their other sessions.",
    request: z.object({ sessionToken, currentPassword: z.string().min(1).max(128), newPassword: passwordField }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const a = await requireActor(ctx, args.sessionToken);
      /* Same lockout as login: a stolen session cannot brute-force the
         current password here either. */
      if (await authLocked(ctx, a.user.email))
        throw new Error("Too many failed attempts. This account is locked for a few minutes — try again later.");
      if (!(await verifyPassword(args.currentPassword, a.user.passwordHash))) {
        const locked = await registerAuthFailure(ctx, a.user.email);
        await audit(ctx, a.user.tenantId, a.user.id, locked ? "login locked out" : "password change failed", "security", a.user.email);
        throw new Error("Your current password is incorrect.");
      }
      const db = ctx.db<typeof schema>();
      await db.update(schema.users).set({ passwordHash: await hashPassword(args.newPassword) })
        .where(and(eq(schema.users.id, a.user.id), eq(schema.users.tenantId, a.user.tenantId)));
      await db.delete(schema.sessions)
        .where(and(eq(schema.sessions.userId, a.user.id), ne(schema.sessions.tokenHash, a.tokenHash)));
      await audit(ctx, a.user.tenantId, a.user.id, "password changed", "security", a.user.email);
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
