/* Automated black-box (action behaviour) + white-box (internal paths,
   storage, scoping) tests. Runs the real server actions, with their real
   request/response schemas, against a throwaway in-memory database built
   from the real migrations.  Run:  bun test tests/
   Test passwords below are throwaway fixtures for the in-memory DB. */
import { describe, test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { Actions } from "../server/src/actions";
import * as schema from "../server/src/schema";
import { __test } from "../client/src/App";

const sqlite = new Database(":memory:");
for (const f of readdirSync(new URL("../drizzle", import.meta.url)).filter((x) => x.endsWith(".sql")).sort())
  for (const stmt of readFileSync(new URL(`../drizzle/${f}`, import.meta.url), "utf8").split("--> statement-breakpoint"))
    if (stmt.trim()) sqlite.exec(stmt);
const db = drizzle(sqlite, { schema });
const blobs = new Map<string, unknown>();
const ctx = {
  db: () => db,
  blobs: {
    put: async (k: string, v: unknown) => { blobs.set(k, v); },
    getUrl: async (k: string) => `blob://${k}`,
    delete: async (k: string) => { blobs.delete(k); },
    head: async () => null, list: async () => [],
  },
  invalidateQueries: () => {},
} as never;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(name: keyof typeof Actions, args: any): Promise<any> {
  const def = Actions[name] as never as { request: { parse: (a: unknown) => unknown }; response: { parse: (a: unknown) => unknown }; handler: (c: unknown, a: unknown) => Promise<unknown> };
  return def.response.parse(await def.handler(ctx, def.request.parse(args)));
}
const PW = "Str0ng!TestPass";
const rec = (over: Record<string, unknown> = {}) => ({
  module: "sales", title: "Record", status: "Quote", date: "2026-12-01", party: "",
  quantity: null, amount: null, notes: "", custom: "{}", ...over,
});

let A = "", B = "", C = "", ops = "", viewer = "", hr = "";
let secretId = "", jeddahId = "", riyadhId = "", invoiceId = "", aUserId = "";

describe("accounts: sign-up, login, hashing, lockout", () => {
  test("weak passwords and bad emails are rejected by the schema", async () => {
    for (const password of ["short1!A", "alllowercase1!", "ALLUPPERCASE1!", "NoNumbersHere!", "NoSymbol12345"])
      await expect(call("signUp", { company: "X", name: "X", email: "x@x.test", password })).rejects.toThrow();
    await expect(call("signUp", { company: "X", name: "X", email: "not-an-email", password: PW })).rejects.toThrow();
    await expect(call("signUp", { company: "  ", name: "X", email: "x@x.test", password: PW })).rejects.toThrow();
  });
  test("three companies sign up; duplicate email rejected", async () => {
    A = (await call("signUp", { company: "Alpha Trading", name: "Admin A", email: "Admin@A.test", password: PW })).sessionToken;
    B = (await call("signUp", { company: "Beta Retail", name: "Bea B", email: "admin@b.test", password: PW })).sessionToken;
    C = (await call("signUp", { company: "Crud Co", name: "Cid C", email: "admin@c.test", password: PW })).sessionToken;
    await expect(call("signUp", { company: "Copy", name: "Copy", email: "admin@a.test", password: PW })).rejects.toThrow(/already has an account/);
  });
  test("passwords stored salted+hashed, sessions stored hashed only", () => {
    const users = sqlite.query("SELECT email, password_hash FROM users").all() as { email: string; password_hash: string }[];
    for (const u of users) {
      expect(u.password_hash).toStartWith("pbkdf2-sha256$600000$");
      expect(u.password_hash).not.toContain(PW);
    }
    expect(new Set(users.map((u) => u.password_hash)).size).toBe(users.length); // unique salts
    const sessions = sqlite.query("SELECT token_hash FROM sessions").all() as { token_hash: string }[];
    expect(sessions.map((s) => s.token_hash)).not.toContain(A);
  });
  test("wrong password and unknown email give the same generic error", async () => {
    await expect(call("logIn", { email: "admin@a.test", password: "Wr0ng!Password" })).rejects.toThrow("Email or password is incorrect.");
    await expect(call("logIn", { email: "ghost@a.test", password: PW })).rejects.toThrow("Email or password is incorrect.");
    expect((await call("logIn", { email: "admin@a.test", password: PW })).company).toBe("Alpha Trading");
  });
  test("five failures lock the account, even for the right password", async () => {
    await call("signUp", { company: "Lock Co", name: "Lou", email: "lou@lock.test", password: PW });
    for (let i = 0; i < 5; i++)
      await expect(call("logIn", { email: "lou@lock.test", password: "Wr0ng!Password" })).rejects.toThrow();
    await expect(call("logIn", { email: "lou@lock.test", password: PW })).rejects.toThrow(/locked/);
  });
  test("garbage and expired sessions are refused; logout works", async () => {
    await expect(call("getState", { sessionToken: "x".repeat(40) })).rejects.toThrow(/log in again/);
    const t = (await call("logIn", { email: "admin@b.test", password: PW })).sessionToken;
    sqlite.exec("UPDATE sessions SET expires_at = 1 WHERE expires_at = (SELECT MAX(expires_at) FROM sessions)");
    await expect(call("getState", { sessionToken: t })).rejects.toThrow(/log in again/);
    const t2 = (await call("logIn", { email: "admin@b.test", password: PW })).sessionToken;
    await call("logOut", { sessionToken: t2 });
    await expect(call("getState", { sessionToken: t2 })).rejects.toThrow(/log in again/);
  });
});

describe("every module: CRUD, custom entity, validation", () => {
  test("all 44 built-in modules create, read, update, list, delete", async () => {
    expect(__test.MODULES.length).toBe(44);
    expect(new Set(__test.MODULES.map((m) => m.id)).size).toBe(44);
    for (const m of __test.MODULES) {
      const { id } = await call("addRecord", { sessionToken: C, ...rec({ module: m.id, title: `${m.name} one`, status: m.statuses[0], quantity: 3, amount: 10.5 }) });
      expect(id).toMatch(/^[0-9a-f-]{36}$/); // unguessable, never sequential
      expect((await call("getRecord", { sessionToken: C, id })).record.title).toBe(`${m.name} one`);
      await call("updateRecord", { sessionToken: C, id, ...rec({ module: m.id, title: `${m.name} edited`, status: m.statuses[0], quantity: 4, amount: 11 }) });
    }
    expect((await call("getState", { sessionToken: C })).records.length).toBe(44);
    const rows = (await call("exportRecords", { sessionToken: C })).records;
    for (const r of rows) await call("deleteRecord", { sessionToken: C, id: r.id });
    expect((await call("getState", { sessionToken: C })).records.length).toBe(0);
  });
  test("a user-created entity behaves like a built-in module", async () => {
    const { id } = await call("addRecord", { sessionToken: C, ...rec({ module: "x-vehicles-abc123", title: "Truck 7", status: "Active", quantity: 12 }) });
    expect((await call("getRecord", { sessionToken: C, id })).record.quantity).toBe(12);
  });
  test("validation: empty, oversized, bad date, injection-shaped module, NaN", async () => {
    await expect(call("addRecord", { sessionToken: C, ...rec({ title: "   " }) })).rejects.toThrow();
    await expect(call("addRecord", { sessionToken: C, ...rec({ title: "y".repeat(161) }) })).rejects.toThrow();
    await expect(call("addRecord", { sessionToken: C, ...rec({ date: "2026-13-40" }) })).rejects.toThrow();
    await expect(call("addRecord", { sessionToken: C, ...rec({ date: "01/12/2026" }) })).rejects.toThrow();
    await expect(call("addRecord", { sessionToken: C, ...rec({ module: "sales'; DROP TABLE records;--" }) })).rejects.toThrow();
    await expect(call("addRecord", { sessionToken: C, ...rec({ amount: Number.NaN }) })).rejects.toThrow();
    await expect(call("addRecord", { sessionToken: C, ...rec({ amount: 1e15 }) })).rejects.toThrow();
    await expect(call("addRecord", { sessionToken: C, ...rec({ custom: "not json" }) })).rejects.toThrow(/not valid/);
    await expect(call("addRecord", { sessionToken: C, ...rec({ custom: "[1,2]" }) })).rejects.toThrow(/not valid/);
  });
  test("SQL/XSS payloads are stored as plain text; tables intact", async () => {
    const payload = `'; DROP TABLE records;-- <script>alert(1)</script>`;
    const { id } = await call("addRecord", { sessionToken: C, ...rec({ title: payload, custom: JSON.stringify({ ok: "yes", nested: { a: 1 }, "bad key!": "x" }) }) });
    const r = (await call("getRecord", { sessionToken: C, id })).record;
    expect(r.title).toBe(payload); // React renders it as text, never HTML
    expect(JSON.parse(r.custom)).toEqual({ ok: "yes" }); // nested/bad keys stripped
    expect((sqlite.query("SELECT COUNT(*) n FROM records").get() as { n: number }).n).toBeGreaterThan(0);
  });
  test("uploads: fake images rejected by magic bytes, real PNG accepted", async () => {
    const fake = btoa("MZ this is not an image at all");
    await expect(call("addRecord", { sessionToken: C, ...rec(), photo: { dataBase64: fake, mimeType: "image/png" } })).rejects.toThrow(/JPEG, PNG/);
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";
    const { id } = await call("addRecord", { sessionToken: C, ...rec({ title: "With photo" }), photo: { dataBase64: png, mimeType: "image/png" } });
    expect((await call("getRecord", { sessionToken: C, id })).record.photoUrl).toContain("tenants/");
    await call("deleteRecord", { sessionToken: C, id });
    expect(blobs.size).toBe(0); // attachment removed with the record
  });
  test("concurrent creates get unique ids; import is all-or-nothing", async () => {
    const made = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      call("addRecord", { sessionToken: C, ...rec({ title: `Concurrent ${i}` }) })));
    expect(new Set(made.map((m) => m.id)).size).toBe(10);
    const before = (await call("getState", { sessionToken: C })).records.length;
    await expect(call("importRecords", { sessionToken: C, rows: [rec({ title: "good" }), rec({ title: "bad", custom: "{" })] })).rejects.toThrow();
    expect((await call("getState", { sessionToken: C })).records.length).toBe(before);
    expect((await call("importRecords", { sessionToken: C, rows: [rec({ title: "i1" }), rec({ title: "i2" })] })).imported).toBe(2);
  });
  test("payroll import cannot pay the same person twice for a period", async () => {
    const slip = rec({ module: "payslips", title: "Sara", status: "Calculated", amount: 100, custom: JSON.stringify({ "f-period": "2026-12" }) });
    await call("importRecords", { sessionToken: C, rows: [slip] });
    await expect(call("importRecords", { sessionToken: C, rows: [slip] })).rejects.toThrow(/already exists/);
    await expect(call("importRecords", { sessionToken: C, rows: [
      rec({ module: "payslips", title: "Omar", status: "Calculated", custom: JSON.stringify({ "f-period": "2026-12" }) }),
      rec({ module: "payslips", title: "Omar", status: "Calculated", custom: JSON.stringify({ "f-period": "2026-12" }) }),
    ] })).rejects.toThrow(/already exists/);
  });
});

describe("tenant isolation: the IDOR suite", () => {
  test("setup: Alpha data, users and scopes", async () => {
    secretId = (await call("addRecord", { sessionToken: A, ...rec({ title: "Alpha secret deal", amount: 999000, branch: "Riyadh" }) })).id;
    jeddahId = (await call("addRecord", { sessionToken: A, ...rec({ module: "containers", title: "Jeddah container", status: "Arrived", quantity: 5, branch: "Jeddah" }) })).id;
    riyadhId = (await call("addRecord", { sessionToken: A, ...rec({ module: "containers", title: "Riyadh container", status: "Arrived", quantity: 7, branch: "Riyadh" }) })).id;
    invoiceId = (await call("addRecord", { sessionToken: A, ...rec({ module: "invoices", title: "INV-1", status: "Issued", amount: 5000, date: "2026-11-15" }) })).id;
    aUserId = (await call("getState", { sessionToken: A })).user.id;
    await call("createUser", { sessionToken: A, name: "Ops Jeddah", email: "ops@a.test", password: PW, role: "Supervisor", branch: "Jeddah", department: "", modules: ["containers", "rolls", "inventory", "sales"] });
    await call("createUser", { sessionToken: A, name: "Vera Viewer", email: "viewer@a.test", password: PW, role: "Viewer", branch: "", department: "", modules: ["containers", "sales"] });
    await call("createUser", { sessionToken: A, name: "Hana HR", email: "hr@a.test", password: PW, role: "Supervisor", branch: "", department: "", modules: ["hr", "payslips", "attendance"] });
    ops = (await call("logIn", { email: "ops@a.test", password: PW })).sessionToken;
    viewer = (await call("logIn", { email: "viewer@a.test", password: PW })).sessionToken;
    hr = (await call("logIn", { email: "hr@a.test", password: PW })).sessionToken;
  });
  test("another company: view/edit/delete/link by direct ID all say not found", async () => {
    const missing = await call("getRecord", { sessionToken: B, id: crypto.randomUUID() }).catch((e: Error) => e.message);
    for (const attempt of [
      () => call("getRecord", { sessionToken: B, id: secretId }),
      () => call("updateRecord", { sessionToken: B, id: secretId, ...rec({ title: "hijacked" }) }),
      () => call("deleteRecord", { sessionToken: B, id: secretId }),
      () => call("addRecord", { sessionToken: B, ...rec({ custom: JSON.stringify({ _link: secretId }) }) }),
    ]) await expect(attempt()).rejects.toThrow("Record not found.");
    expect(missing).toBe("Record not found."); // identical: no existence leak
    expect((await call("getRecord", { sessionToken: A, id: secretId })).record.title).toBe("Alpha secret deal");
  });
  test("another company: lists, totals, exports, config, audit, users stay clean", async () => {
    const b = await call("getState", { sessionToken: B });
    expect(b.records).toEqual([]);
    expect(b.config).toBeNull();
    expect(JSON.stringify(b)).not.toContain("Alpha secret");
    expect((await call("exportRecords", { sessionToken: B })).records).toEqual([]);
    expect((await call("exportRecords", { sessionToken: B, module: "sales" })).records).toEqual([]);
    await expect(call("updateUserAccess", { sessionToken: B, userId: aUserId, role: "Viewer", branch: "", department: "", modules: [], active: false }))
      .rejects.toThrow("User not found.");
    // denied attempts were audit-logged in the attacker's own tenant
    expect(b.audit.some((x: { action: string }) => x.action === "access denied")).toBe(true);
  });
  test("branch scope: Jeddah supervisor sees and writes only Jeddah", async () => {
    const s = await call("getState", { sessionToken: ops });
    expect(s.records.map((r: { title: string }) => r.title)).toEqual(["Jeddah container"]);
    expect(s.users).toEqual([]); // directory is Admin-only
    expect(s.audit).toEqual([]);
    await expect(call("getRecord", { sessionToken: ops, id: riyadhId })).rejects.toThrow("Record not found.");
    await expect(call("getRecord", { sessionToken: ops, id: secretId })).rejects.toThrow("Record not found.");
    // payload branch is overridden by the session scope
    const { id } = await call("addRecord", { sessionToken: ops, ...rec({ module: "rolls", title: "Rolls today", status: "Reported", quantity: 9, branch: "Riyadh" }) });
    expect((await call("getRecord", { sessionToken: ops, id })).record.branch).toBe("Jeddah");
    expect((await call("exportRecords", { sessionToken: ops })).records.every((r: { branch: string }) => r.branch === "Jeddah")).toBe(true);
  });
  test("module scope: unassigned modules are invisible and unwritable", async () => {
    await expect(call("getRecord", { sessionToken: ops, id: invoiceId })).rejects.toThrow("Record not found.");
    await expect(call("addRecord", { sessionToken: ops, ...rec({ module: "invoices", title: "x", status: "Draft" }) })).rejects.toThrow(/cannot change/);
    await expect(call("importRecords", { sessionToken: ops, rows: [rec({ module: "payslips", title: "x", status: "Calculated" })] })).rejects.toThrow(/cannot change/);
    expect((await call("exportRecords", { sessionToken: ops, module: "invoices" })).records).toEqual([]);
  });
  test("viewer: reads assigned data, changes nothing", async () => {
    expect((await call("getState", { sessionToken: viewer })).records.length).toBeGreaterThan(0);
    await expect(call("addRecord", { sessionToken: viewer, ...rec({ module: "containers", status: "Arrived" }) })).rejects.toThrow(/cannot change/);
    await expect(call("deleteRecord", { sessionToken: viewer, id: jeddahId })).rejects.toThrow(/cannot change/);
    await expect(call("saveConfig", { sessionToken: viewer, json: "{}" })).rejects.toThrow(/Viewers/);
    await expect(call("createUser", { sessionToken: viewer, name: "x", email: "x2@a.test", password: PW, role: "Admin", branch: "", department: "", modules: ["*"] })).rejects.toThrow(/Only an Admin/);
  });
  test("supervisor cannot escalate: users, permissions, period lock are Admin-only", async () => {
    await expect(call("createUser", { sessionToken: hr, name: "x", email: "x3@a.test", password: PW, role: "Admin", branch: "", department: "", modules: ["*"] })).rejects.toThrow(/Only an Admin/);
    await call("saveConfig", { sessionToken: A, json: JSON.stringify({ permissions: { payslips: "Admin edits only", inventory: "Read-only" }, lockedThrough: "" }) });
    await expect(call("saveConfig", { sessionToken: hr, json: JSON.stringify({ permissions: {}, lockedThrough: "" }) })).rejects.toThrow(/Only an Admin/);
    await expect(call("saveConfig", { sessionToken: hr, json: JSON.stringify({ permissions: { payslips: "Admin edits only", inventory: "Read-only" }, lockedThrough: "2026-01-01" }) })).rejects.toThrow(/Only an Admin/);
    // ordinary layout save by a supervisor still works
    await call("saveConfig", { sessionToken: hr, json: JSON.stringify({ permissions: { payslips: "Admin edits only", inventory: "Read-only" }, lockedThrough: "", currency: "SAR" }) });
  });
  test("module permissions: Admin-edits-only and Read-only are enforced", async () => {
    await expect(call("addRecord", { sessionToken: hr, ...rec({ module: "payslips", title: "Sara", status: "Calculated" }) })).rejects.toThrow(/cannot change/);
    await expect(call("addRecord", { sessionToken: ops, ...rec({ module: "inventory", title: "Roll stock", status: "In stock", branch: "Jeddah" }) })).rejects.toThrow(/cannot change/);
    await call("addRecord", { sessionToken: A, ...rec({ module: "payslips", title: "Sara", status: "Calculated", amount: 1 }) });
  });
  test("period lock blocks add, edit and delete in finance", async () => {
    await call("saveConfig", { sessionToken: A, json: JSON.stringify({ permissions: {}, lockedThrough: "2026-11-30" }) });
    await expect(call("addRecord", { sessionToken: A, ...rec({ module: "invoices", title: "old", status: "Issued", date: "2026-11-01" }) })).rejects.toThrow(/locked/);
    await expect(call("updateRecord", { sessionToken: A, id: invoiceId, ...rec({ module: "invoices", title: "moved", status: "Issued", date: "2026-12-20" }) })).rejects.toThrow(/locked/);
    await expect(call("deleteRecord", { sessionToken: A, id: invoiceId })).rejects.toThrow(/locked/);
    await call("saveConfig", { sessionToken: A, json: JSON.stringify({ permissions: {}, lockedThrough: "" }) });
  });
  test("a record cannot be moved to another module", async () => {
    await expect(call("updateRecord", { sessionToken: A, id: jeddahId, ...rec({ module: "invoices", status: "Issued" }) })).rejects.toThrow(/cannot be moved/);
  });
  test("deactivation ends sessions; password change ends other sessions", async () => {
    const users = (await call("getState", { sessionToken: A })).users;
    const v = users.find((u: { email: string }) => u.email === "viewer@a.test");
    await call("updateUserAccess", { sessionToken: A, userId: v.id, role: v.role, branch: v.branch, department: v.department, modules: v.modules, active: false });
    await expect(call("getState", { sessionToken: viewer })).rejects.toThrow(/log in again/);
    await expect(call("logIn", { email: "viewer@a.test", password: PW })).rejects.toThrow("Email or password is incorrect.");
    const s1 = (await call("logIn", { email: "hr@a.test", password: PW })).sessionToken;
    const s2 = (await call("logIn", { email: "hr@a.test", password: PW })).sessionToken;
    await expect(call("changePassword", { sessionToken: s1, currentPassword: "Wr0ng!Password", newPassword: "N3w!StrongPass" })).rejects.toThrow(/incorrect/);
    await call("changePassword", { sessionToken: s1, currentPassword: PW, newPassword: "N3w!StrongPass" });
    await expect(call("getState", { sessionToken: s2 })).rejects.toThrow(/log in again/);
    expect((await call("getState", { sessionToken: s1 })).user.email).toBe("hr@a.test");
  });
  test("admin cannot deactivate or demote themselves", async () => {
    await expect(call("updateUserAccess", { sessionToken: A, userId: aUserId, role: "Viewer", branch: "", department: "", modules: ["*"], active: true })).rejects.toThrow(/your own/);
  });
});

describe("client logic: payroll, CSV, templates, config", () => {
  const R = (over: Record<string, unknown>) => ({
    id: crypto.randomUUID(), module: "hr", title: "Sara", status: "Active", date: "2026-12-01", party: "Ops",
    quantity: null, amount: 6000, notes: "", custom: "{}", branch: "", department: "", photoUrl: null, ...over,
  }) as never;
  test("payroll: allowances, overtime, unpaid, social, tax, fixed, loan", () => {
    const emp = R({ custom: JSON.stringify({ "f-allow-housing": "1500", "f-allow-transport": "500", "f-ded-fixed": "100" }) });
    const records = [emp,
      R({ module: "attendance", custom: JSON.stringify({ "f-ot-hours": "10", "f-absent": "1" }) }),
      R({ module: "leave", status: "Approved unpaid", quantity: 2 }),
      R({ module: "loans", status: "Active", amount: 300 }),
      R({ module: "attendance", title: "Someone Else", custom: JSON.stringify({ "f-ot-hours": "99" }) }),
    ];
    const l = __test.payrollLine(emp, records as never, "2026-12",
      { workDays: 30, hoursPerDay: 8, overtimeMultiplier: 1.5, socialPercent: 10, taxPercent: 5 }, {});
    expect(l.overtimePay).toBe(375);
    expect(l.gross).toBe(8375);
    expect(l.deductions).toBe(1900);
    expect(l.net).toBe(6475);
  });
  test("payroll boundaries: zero salary, zero workdays, overrides, large", () => {
    const rules = { workDays: 0, hoursPerDay: 0, overtimeMultiplier: 1.5, socialPercent: 0, taxPercent: 0 };
    const zero = __test.payrollLine(R({ amount: 0 }), [], "2026-12", rules, {});
    expect(zero.net).toBe(0);
    const big = __test.payrollLine(R({ amount: 1_000_000 }), [], "2026-12", rules, { ot: "0", unpaid: "0", extra: "5" });
    expect(big.net).toBe(999_995);
    expect(Number.isFinite(big.net)).toBe(true);
  });
  test("CSV parse: quotes, commas, newlines; export neutralises formulas", () => {
    expect(__test.parseCsv('a,"b,c","d""e"\r\n1,2,3')).toEqual([["a", "b,c", 'd"e'], ["1", "2", "3"]]);
    expect(__test.parseCsv("")).toEqual([]);
    expect(__test.csvCell("=HYPERLINK(evil)")).toBe(`"'=HYPERLINK(evil)"`);
    expect(__test.csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(__test.csvCell(null)).toBe('""');
  });
  test("templates reference real modules; corrupted config falls back safely", () => {
    const ids = new Set(__test.MODULES.map((m) => m.id));
    expect(__test.TEMPLATES.length).toBe(12);
    for (const t of __test.TEMPLATES) for (const m of t.modules) expect(ids.has(m)).toBe(true);
    expect(__test.parseConfig("{broken").modules.length).toBe(44);
    expect(__test.parseConfig(null).onboarded).toBe(false);
    expect(__test.move([1, 2, 3], 0, 2)).toEqual([2, 3, 1]);
    expect(__test.move([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
    expect(__test.move([1, 2, 3], 2, 9)).toEqual([1, 2, 3]);
  });
  test("daily summary totals containers and rolls for today only", () => {
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const s = __test.dailySummary([
      R({ module: "containers", date: today, quantity: 4 }), R({ module: "containers", date: today, quantity: 3 }),
      R({ module: "rolls", date: today, quantity: 11 }), R({ module: "rolls", date: "2020-01-01", quantity: 99 }),
    ] as never);
    expect(s).toContain("7 inbound containers");
    expect(s).toContain("11 rolls used");
  });
});
