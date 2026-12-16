/* MFA end-to-end plus internal penetration-test-style checks (authorized,
   own app, throwaway in-memory DB — NOT an independent third-party pen
   test), simulated drag events, and real File/Blob import-download paths.
   The TOTP codes here are generated with Node's HMAC, independently of the
   server's WebCrypto implementation, so the two cross-check each other. */
import { describe, test, expect } from "bun:test";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { makeHarness, PW, rec } from "./harness";
import { Actions } from "../server/src/actions";
import { __test } from "../client/src/App";

const { sqlite, blobs, call } = makeHarness();

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function unbase32(s: string): Buffer {
  let bits = 0, value = 0; const out: number[] = [];
  for (const ch of s) { value = (value << 5) | B32.indexOf(ch); bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
function totp(secret: string, offsetSteps = 0): string {
  const step = Math.floor(Date.now() / 30_000) + offsetSteps;
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", unbase32(secret)).update(msg).digest();
  const o = (mac[19] ?? 0) & 15;
  const binary = (((mac[o] ?? 0) & 127) << 24) | ((mac[o + 1] ?? 0) << 16) | ((mac[o + 2] ?? 0) << 8) | (mac[o + 3] ?? 0);
  return String(binary % 1_000_000).padStart(6, "0");
}
const wrongCode = (secret: string) => {
  const valid = new Set([totp(secret, -1), totp(secret), totp(secret, 1)]);
  let n = 0; while (valid.has(String(n).padStart(6, "0"))) n++;
  return String(n).padStart(6, "0");
};
/** Enrol confirming with the previous step, so the current code stays usable. */
async function enrol(sessionToken: string) {
  const { secret, otpauthUri } = await call("beginMfaEnrollment", { sessionToken, password: PW });
  const { recoveryCodes } = await call("confirmMfaEnrollment", { sessionToken, code: totp(secret, -1) });
  return { secret, otpauthUri, recoveryCodes };
}

let admin = "", sup = "", view = "", secret = "", recovery: string[] = [], secretId = "";

describe("MFA: enrolment", () => {
  test("setup company; existing users are not locked out by default", async () => {
    admin = (await call("signUp", { company: "Mfa Co", name: "Admin", email: "admin@m.test", password: PW })).sessionToken;
    await call("createUser", { sessionToken: admin, name: "Sup", email: "sup@m.test", password: PW, role: "Supervisor", branch: "", department: "", modules: ["sales", "containers"] });
    await call("createUser", { sessionToken: admin, name: "View", email: "view@m.test", password: PW, role: "Viewer", branch: "", department: "", modules: ["sales"] });
    secretId = (await call("addRecord", { sessionToken: admin, ...rec({ title: "Company secret 100%", amount: 42 }) })).id;
    sup = (await call("logIn", { email: "sup@m.test", password: PW })).sessionToken;
    view = (await call("logIn", { email: "view@m.test", password: PW })).sessionToken;
    const s = await call("getState", { sessionToken: sup });
    expect(s.mfaPolicy).toBe("optional");
    expect(s.user.mfaEnabled).toBe(false);
    expect(s.records.length).toBe(1); // no MFA yet, still works
  });
  test("wrong password cannot start enrolment; wrong code does not enable it", async () => {
    await expect(call("beginMfaEnrollment", { sessionToken: admin, password: "Wr0ng!Password" })).rejects.toThrow(/incorrect/);
    const started = await call("beginMfaEnrollment", { sessionToken: admin, password: PW });
    secret = started.secret;
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(started.otpauthUri).toContain("otpauth://totp/");
    expect(started.otpauthUri).toContain(`secret=${secret}`);
    expect(started.otpauthUri).toContain("algorithm=SHA1&digits=6&period=30");
    await expect(call("confirmMfaEnrollment", { sessionToken: admin, code: wrongCode(secret) })).rejects.toThrow(/not correct/);
    expect((await call("getState", { sessionToken: admin })).user.mfaEnabled).toBe(false);
  });
  test("verified code switches MFA on; recovery codes hashed, secrets never logged", async () => {
    recovery = (await call("confirmMfaEnrollment", { sessionToken: admin, code: totp(secret, -1) })).recoveryCodes;
    expect(recovery.length).toBe(10);
    expect(new Set(recovery).size).toBe(10);
    for (const c of recovery) expect(c).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);
    expect((await call("getState", { sessionToken: admin })).user.mfaEnabled).toBe(true);
    const row = sqlite.query("SELECT mfa_recovery_hashes, mfa_pending_secret FROM users WHERE email='admin@m.test'").get() as { mfa_recovery_hashes: string; mfa_pending_secret: string | null };
    expect(row.mfa_pending_secret).toBeNull();
    for (const c of recovery) expect(row.mfa_recovery_hashes).not.toContain(c.replaceAll("-", ""));
    const auditText = JSON.stringify(sqlite.query("SELECT action, detail FROM audit_log").all());
    expect(auditText).not.toContain(secret);
    for (const c of recovery) expect(auditText).not.toContain(c);
    expect(auditText).toContain("mfa enabled");
    await expect(call("beginMfaEnrollment", { sessionToken: admin, password: PW })).rejects.toThrow(/already on/);
  });
});

describe("MFA: login challenge, replay, recovery, lockout", () => {
  test("password alone gets no session; challenge is not a session", async () => {
    const r = await call("logIn", { email: "admin@m.test", password: PW });
    expect(r.sessionToken).toBe("");
    expect(r.mfaChallenge.length).toBeGreaterThan(30);
    await expect(call("getState", { sessionToken: r.mfaChallenge })).rejects.toThrow(/log in again/);
    await expect(call("verifyMfaLogin", { mfaChallenge: r.mfaChallenge, code: wrongCode(secret) })).rejects.toThrow(/not correct, or was already used/);
    const code = totp(secret);
    const ok = await call("verifyMfaLogin", { mfaChallenge: r.mfaChallenge, code });
    expect((await call("getState", { sessionToken: ok.sessionToken })).company).toBe("Mfa Co");
    // challenge single-use, and the same TOTP code can never be replayed
    await expect(call("verifyMfaLogin", { mfaChallenge: r.mfaChallenge, code })).rejects.toThrow(/expired/);
    const again = await call("logIn", { email: "admin@m.test", password: PW });
    await expect(call("verifyMfaLogin", { mfaChallenge: again.mfaChallenge, code })).rejects.toThrow(/not correct, or was already used/);
    // a recovery code works once, then never again
    const used = recovery[0]!;
    expect((await call("verifyMfaLogin", { mfaChallenge: again.mfaChallenge, code: used })).sessionToken).toBeTruthy();
    const third = await call("logIn", { email: "admin@m.test", password: PW });
    await expect(call("verifyMfaLogin", { mfaChallenge: third.mfaChallenge, code: used })).rejects.toThrow(/not correct/);
    expect((await call("verifyMfaLogin", { mfaChallenge: third.mfaChallenge, code: recovery[1] })).sessionToken).toBeTruthy();
  });
  test("expired challenge refused; five wrong codes lock the account", async () => {
    const t = (await call("signUp", { company: "Lock Mfa", name: "Lou", email: "lou@m.test", password: PW })).sessionToken;
    const e = await enrol(t);
    const r = await call("logIn", { email: "lou@m.test", password: PW });
    sqlite.exec("UPDATE mfa_challenges SET expires_at = 1");
    await expect(call("verifyMfaLogin", { mfaChallenge: r.mfaChallenge, code: totp(e.secret) })).rejects.toThrow(/expired/);
    const r2 = await call("logIn", { email: "lou@m.test", password: PW });
    for (let i = 0; i < 5; i++)
      await expect(call("verifyMfaLogin", { mfaChallenge: r2.mfaChallenge, code: wrongCode(e.secret) })).rejects.toThrow();
    await expect(call("logIn", { email: "lou@m.test", password: PW })).rejects.toThrow(/locked/);
    const auditText = JSON.stringify(sqlite.query("SELECT action FROM audit_log").all());
    expect(auditText).toContain("mfa locked out");
  });
});

describe("MFA: Admin policy and reset", () => {
  test("required role sees no data until enrolled; Viewer unaffected", async () => {
    await expect(call("setMfaPolicy", { sessionToken: sup, policy: "optional" })).rejects.toThrow(/Only an Admin/);
    await call("setMfaPolicy", { sessionToken: admin, policy: "admins-supervisors" });
    const gated = await call("getState", { sessionToken: sup });
    expect(gated.mfaRequired).toBe(true);
    expect(gated.records).toEqual([]);
    expect(gated.config).toBeNull();
    await expect(call("addRecord", { sessionToken: sup, ...rec() })).rejects.toThrow(/requires multi-factor/);
    await expect(call("listRecords", { sessionToken: sup })).rejects.toThrow(/requires multi-factor/);
    await expect(call("exportRecords", { sessionToken: sup })).rejects.toThrow(/requires multi-factor/);
    expect((await call("getState", { sessionToken: view })).records.length).toBe(1);
    const e = await enrol(sup);
    expect((await call("getState", { sessionToken: sup })).records.length).toBe(1);
    const users = (await call("getState", { sessionToken: admin })).users;
    expect(users.map((u: { email: string; mfaEnabled: boolean }) => [u.email, u.mfaEnabled])).toContainEqual(["sup@m.test", true]);
    expect(users.map((u: { email: string; mfaEnabled: boolean }) => [u.email, u.mfaEnabled])).toContainEqual(["view@m.test", false]);
    // reset needs password AND a valid code; then the gate closes again
    await expect(call("disableMfa", { sessionToken: sup, password: "Wr0ng!Password", code: e.recoveryCodes[0] })).rejects.toThrow(/not correct/);
    await expect(call("disableMfa", { sessionToken: sup, password: PW, code: wrongCode(e.secret) })).rejects.toThrow(/not correct/);
    await call("disableMfa", { sessionToken: sup, password: PW, code: e.recoveryCodes[0] });
    expect((await call("getState", { sessionToken: sup })).records).toEqual([]);
    await enrol(sup); // reset complete: new secret, data back
    expect((await call("getState", { sessionToken: sup })).records.length).toBe(1);
  });
});

describe("internal pen-test style: bypass, injection, mass assignment, uploads", () => {
  test("auth bypass and session fixation attempts fail", async () => {
    await expect(call("getState", {})).rejects.toThrow();
    for (const sessionToken of ["' OR 1=1 --".padEnd(40, "x"), "A".repeat(43), "../".repeat(15)])
      await expect(call("getState", { sessionToken })).rejects.toThrow(/log in again/);
    const chosen = "attacker-chosen-session-token-1234567890";
    const r = await call("logIn", { email: "view@m.test", password: PW, sessionToken: chosen, role: "Admin" });
    expect(r.sessionToken).not.toBe(chosen);
    expect(r.user.role).toBe("Viewer"); // client-supplied role ignored
    const r2 = await call("logIn", { email: "view@m.test", password: PW });
    expect(r2.sessionToken).not.toBe(r.sessionToken); // fresh token every login
  });
  test("mass assignment: tenant, owner, id and MFA fields are ignored", async () => {
    const other = (await call("signUp", { company: "Other", name: "O", email: "o@m.test", password: PW })).sessionToken;
    const otherTenant = (sqlite.query("SELECT tenant_id FROM users WHERE email='o@m.test'").get() as { tenant_id: string }).tenant_id;
    const { id } = await call("addRecord", { sessionToken: admin, ...rec({ title: "Mine" }),
      tenantId: otherTenant, publicId: "11111111-1111-1111-1111-111111111111", createdBy: "x", id: 1 });
    expect(id).not.toBe("11111111-1111-1111-1111-111111111111");
    await expect(call("getRecord", { sessionToken: other, id })).rejects.toThrow("Record not found.");
    expect((await call("listRecords", { sessionToken: other, search: "Company secret" })).total).toBe(0);
    const made = await call("createUser", { sessionToken: admin, name: "N", email: "n@m.test", password: PW,
      role: "Viewer", branch: "", department: "", modules: ["sales"], tenantId: otherTenant, mfaSecret: "JBSWY3DPEHPK3PXP" });
    expect(made.user.mfaEnabled).toBe(false);
    expect((sqlite.query("SELECT tenant_id FROM users WHERE email='n@m.test'").get() as { tenant_id: string }).tenant_id).not.toBe(otherTenant);
  });
  test("search injection: SQL and LIKE wildcards are literal data", async () => {
    expect((await call("listRecords", { sessionToken: admin, search: "' OR 1=1 --" })).total).toBe(0);
    expect((await call("listRecords", { sessionToken: admin, search: "%" })).total).toBe(1); // only "100%"
    expect((await call("listRecords", { sessionToken: admin, search: "_" })).total).toBe(0);
    expect((await call("listRecords", { sessionToken: admin, search: "'; DROP TABLE records;--" })).total).toBe(0);
    expect((sqlite.query("SELECT COUNT(*) n FROM records").get() as { n: number }).n).toBeGreaterThan(0);
    await expect(call("listRecords", { sessionToken: admin, limit: 101 })).rejects.toThrow();
    await expect(call("listRecords", { sessionToken: admin, offset: -1 })).rejects.toThrow();
  });
  test("privilege escalation and audit tampering have no path", async () => {
    await expect(call("createUser", { sessionToken: sup, name: "x", email: "x@m.test", password: PW, role: "Admin", branch: "", department: "", modules: ["*"] })).rejects.toThrow(/Only an Admin/);
    await expect(call("updateUserAccess", { sessionToken: sup, userId: "x", role: "Admin", branch: "", department: "", modules: ["*"], active: true })).rejects.toThrow(/Only an Admin/);
    expect(Object.keys(Actions).filter((k) => /audit/i.test(k))).toEqual([]); // no audit write/delete action
    const client = readFileSync(new URL("../client/src/App.tsx", import.meta.url), "utf8");
    const server = readFileSync(new URL("../server/src/actions.ts", import.meta.url), "utf8");
    expect(client).not.toContain("document.cookie"); // token in body: cookie CSRF n/a
    expect(server).not.toContain("Set-Cookie");
    expect(client).not.toContain("dangerouslySetInnerHTML");
    expect(server).not.toContain("eval(");
  });
  test("upload abuse: script/SVG/oversized refused, type decided by bytes", async () => {
    const svg = btoa('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    await expect(call("addRecord", { sessionToken: admin, ...rec(), photo: { dataBase64: svg, mimeType: "image/png" } })).rejects.toThrow(/JPEG, PNG/);
    await expect(call("addRecord", { sessionToken: admin, ...rec(), photo: { dataBase64: "A".repeat(8_000_001), mimeType: "image/png" } })).rejects.toThrow();
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";
    await call("addRecord", { sessionToken: admin, ...rec({ title: "Photo" }), photo: { dataBase64: png, mimeType: "text/html" } });
    expect([...blobs.values()].map((b) => b.contentType)).toEqual(["image/png"]); // declared type ignored
  });
  test("error leakage: cross-company and nonexistent stay identical", async () => {
    const other = (await call("logIn", { email: "o@m.test", password: PW })).sessionToken;
    const a = await call("getRecord", { sessionToken: other, id: secretId }).catch((e: Error) => e.message);
    const b = await call("getRecord", { sessionToken: other, id: crypto.randomUUID() }).catch((e: Error) => e.message);
    expect(a).toBe(b);
    expect(a).not.toContain("secret");
  });
});

describe("drag gesture (simulated HTML5 events) and move alternatives", () => {
  test("dragstart sets a payload, dragover targets, drop reorders, end clears", () => {
    let drag: { kind: string; from: number; over: number } | null = null;
    const setDrag = (d: typeof drag) => { drag = d; };
    const dropped: [number, number][] = [];
    const payload: Record<string, string> = {};
    const dt = { effectAllowed: "", dropEffect: "", setData: (k: string, v: string) => { payload[k] = v; } };
    const ev = () => ({ preventDefault: () => {}, dataTransfer: dt }) as never;
    const props = (i: number) => __test.dragProps(drag, setDrag, "module", i, (f, t) => dropped.push([f, t]), true) as Record<string, (e: never) => void>;
    props(0)["onDragStart"]!(ev());
    expect(payload["text/plain"]).toBe("module:0"); // Firefox needs this to start a drag
    expect(drag).toEqual({ kind: "module", from: 0, over: 0 });
    props(2)["onDragOver"]!(ev());
    expect(drag).toEqual({ kind: "module", from: 0, over: 2 });
    expect(dt.dropEffect).toBe("move");
    props(2)["onDrop"]!(ev());
    expect(dropped).toEqual([[0, 2]]);
    expect(drag).toBeNull();
    expect(__test.move(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    // a drag from another list can never drop here; disabled means no handlers
    drag = { kind: "widget", from: 1, over: 1 };
    props(0)["onDrop"]!(ev());
    expect(dropped).toEqual([[0, 2]]);
    expect(__test.dragProps(null, setDrag, "module", 0, () => {}, false)).toEqual({});
    // keyboard/touch move buttons use the same bounded move
    expect(__test.move([1, 2, 3], 1, 0)).toEqual([2, 1, 3]);
    expect(__test.move([1, 2, 3], 0, -1)).toEqual([1, 2, 3]);
  });
});

describe("browser file picker paths: real File in, real Blob out", () => {
  const def = __test.MODULES.find((m) => m.id === "containers")!;
  test("a real CSV File maps to rows; wrong type/empty/oversized refused", async () => {
    const csv = 'Date,Container,Status,Supplier,Containers,Amount,Notes\n2026-12-16,"MSCU 123,456",Arrived,RFL,6,,"=SUM(A1:A9) note"\n,MSCU 999,Expected,,2,,';
    const file = new File([csv], "containers.csv", { type: "text/csv" });
    expect(__test.validateCsvFile(file)).toBeNull();
    const rows = __test.mapCsvImport(await file.text(), "containers", def.statuses, [], "2026-12-16");
    expect(rows.length).toBe(2);
    expect(rows[0]).toMatchObject({ title: "MSCU 123,456", status: "Arrived", quantity: 6, date: "2026-12-16" });
    expect(__test.validateCsvFile(new File(["x"], "book.xlsx"))).toContain("CSV");
    expect(__test.validateCsvFile(new File([], "empty.csv"))).toContain("empty");
    expect(__test.validateCsvFile({ name: "big.csv", size: 2_000_001, type: "text/csv" })).toContain("2 MB");
  });
  test("malformed files import nothing and say which row", () => {
    const head = "Date,Name,Status,Party,Qty,Amount,Notes\n";
    expect(() => __test.mapCsvImport(head + "2026-13-40,X,Arrived,,1,,", "containers", def.statuses, [])).toThrow(/Row 2.*date/);
    expect(() => __test.mapCsvImport(head + "2026-12-16,X,Arrived,,many,,", "containers", def.statuses, [])).toThrow(/not a number/);
    expect(() => __test.mapCsvImport(head + "2026-12-16,X,Teleported,,1,,", "containers", def.statuses, [])).toThrow(/not a status/);
    expect(() => __test.mapCsvImport(head, "containers", def.statuses, [])).toThrow(/header row/);
    const many = head + Array.from({ length: 501 }, (_, i) => `2026-12-16,C${i},Arrived,,1,,`).join("\n");
    expect(() => __test.mapCsvImport(many, "containers", def.statuses, [])).toThrow(/500/);
  });
  test("download Blob: exact content, formula neutralisation, round-trip", async () => {
    const rows = [{
      id: crypto.randomUUID(), module: "containers", title: "=HYPERLINK(\"evil\")", status: "Arrived",
      date: "2026-12-16", party: "RFL", quantity: 6, amount: null, notes: 'say "hi", then go',
      custom: "{}", branch: "", department: "", photoUrl: null,
    }] as never[];
    const blob = new Blob([__test.recordsCsv(def, [], rows)], { type: "text/csv" });
    expect(blob.type).toBe("text/csv");
    const text = await blob.text();
    expect(text).toContain(`"'=HYPERLINK`);
    expect(text).not.toContain(`"=HYPERLINK`);
    const back = __test.parseCsv(text);
    expect(back[0]?.[1]).toBe(def.titleLabel);
    expect(back[1]?.[6]).toBe('say "hi", then go');
    expect(`${def.id}.csv`).toBe("containers.csv"); // the download filename shape
  });
});
