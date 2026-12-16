/* Bounded load/concurrency test against the real server actions with a
   throwaway in-memory database. No external or production service is
   touched. In-memory SQLite on one machine is faster than a hosted
   deployment, so read the numbers as "the code paths and queries hold up
   and stay scoped at this size", not as a production capacity claim.
   Run alone with: bun test tests/load.test.ts */
import { describe, test, expect } from "bun:test";
import { makeHarness, PW, rec } from "./harness";

const { call } = makeHarness();
const TENANTS = 4, PER_TENANT = 1000;
const tokens: string[] = [];
const report: Record<string, string> = {};

async function timed<T>(label: string, ops: number, fn: () => Promise<T>): Promise<T> {
  const start = performance.now();
  const out = await fn();
  const ms = performance.now() - start;
  report[label] = `${ops} ops in ${ms.toFixed(0)} ms (${(ops / (ms / 1000)).toFixed(0)} ops/s)`;
  return out;
}

describe("load: 4 companies, thousands of records, concurrency", () => {
  test("seed 4,000 records across 4 tenants via bulk import", async () => {
    for (let t = 0; t < TENANTS; t++)
      tokens.push((await call("signUp", { company: `Load ${t}`, name: "A", email: `a${t}@load.test`, password: PW })).sessionToken);
    await timed("bulk import", TENANTS * PER_TENANT, async () => {
      for (let t = 0; t < TENANTS; t++)
        for (let batch = 0; batch < PER_TENANT / 500; batch++)
          await call("importRecords", { sessionToken: tokens[t], rows: Array.from({ length: 500 }, (_, i) => {
            const n = batch * 500 + i;
            return rec({
              module: ["sales", "containers", "rolls", "invoices", "inventory"][n % 5],
              title: `T${t} record ${n}`, status: "Quote",
              date: `2026-${String((n % 12) + 1).padStart(2, "0")}-${String((n % 28) + 1).padStart(2, "0")}`,
              party: `Party ${n % 40}`, quantity: n % 17, amount: n * 3,
            });
          }) });
    });
    for (const token of tokens) expect((await call("listRecords", { sessionToken: token, limit: 1 })).total).toBe(PER_TENANT);
  }, 60_000);

  test("200 concurrent creates, then 200 concurrent reads, zero errors", async () => {
    const made = await timed("concurrent creates", 200, () => Promise.all(Array.from({ length: 200 }, (_, i) =>
      call("addRecord", { sessionToken: tokens[i % TENANTS], ...rec({ title: `Concurrent ${i}` }) })
        .then((r: { id: string }) => ({ id: r.id, t: i % TENANTS })))));
    expect(new Set(made.map((m) => m.id)).size).toBe(200);
    const read = await timed("concurrent by-id reads", 200, () => Promise.all(made.map((m) =>
      call("getRecord", { sessionToken: tokens[m.t], id: m.id }))));
    expect(read.length).toBe(200);
    // cross-tenant reads under load still all say not found
    const denied = await Promise.all(made.slice(0, 40).map((m) =>
      call("getRecord", { sessionToken: tokens[(m.t + 1) % TENANTS], id: m.id }).catch((e: Error) => e.message)));
    expect(new Set(denied)).toEqual(new Set(["Record not found."]));
  }, 60_000);

  test("paginated lists and searches at size: bounded pages, no overlap", async () => {
    const pages = await timed("paginated lists/searches", 100, () => Promise.all(Array.from({ length: 100 }, (_, i) =>
      i % 2
        ? call("listRecords", { sessionToken: tokens[i % TENANTS], limit: 20, offset: (i % 10) * 20 })
        : call("listRecords", { sessionToken: tokens[i % TENANTS], search: `record ${i}`, limit: 20 }))));
    for (const p of pages) expect(p.records.length).toBeLessThanOrEqual(20);
    const first = await call("listRecords", { sessionToken: tokens[0], limit: 100, offset: 0 });
    const second = await call("listRecords", { sessionToken: tokens[0], limit: 100, offset: 100 });
    expect(first.total).toBe(PER_TENANT + 50);
    expect(first.records.filter((r: { id: string }) => second.records.some((x: { id: string }) => x.id === r.id))).toEqual([]);
    const last = await call("listRecords", { sessionToken: tokens[0], limit: 100, offset: 1000 });
    expect(last.records.length).toBe(50);
    const sales = await call("listRecords", { sessionToken: tokens[0], module: "sales", limit: 1 });
    expect(sales.total).toBe(200 + 50);
  }, 60_000);

  test("dashboard state, exports and payroll runs across tenants", async () => {
    const states = await timed("getState (full workspace)", 20, () => Promise.all(Array.from({ length: 20 }, (_, i) =>
      call("getState", { sessionToken: tokens[i % TENANTS] }))));
    for (const s of states) expect(s.records.length).toBe(PER_TENANT + 50);
    await timed("module exports", 20, () => Promise.all(Array.from({ length: 20 }, (_, i) =>
      call("exportRecords", { sessionToken: tokens[i % TENANTS], module: "invoices" }))));
    await timed("payroll imports (100 slips each)", TENANTS, () => Promise.all(tokens.map((token, t) =>
      call("importRecords", { sessionToken: token, rows: [
        rec({ module: "payroll-runs", title: "2026-12", status: "Calculated", quantity: 100, amount: 500_000 }),
        ...Array.from({ length: 100 }, (_, i) => rec({
          module: "payslips", title: `Employee ${t}-${i}`, status: "Calculated", amount: 5000,
          custom: JSON.stringify({ "f-period": "2026-12" }),
        })),
      ] }))));
    // the duplicate-payroll guard still holds at size
    await expect(call("importRecords", { sessionToken: tokens[0], rows: [rec({
      module: "payslips", title: "employee 0-7", status: "Calculated",
      custom: JSON.stringify({ "f-period": "2026-12" }),
    })] })).rejects.toThrow(/already exists/);
    console.log("LOAD REPORT (in-memory, one machine):", JSON.stringify(report, null, 2));
  }, 60_000);
});
