/* Shared throwaway environment for the MFA/security and load suites:
   the real server actions and schemas against an in-memory database
   built from the real migrations. Never the user's database. */
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { Actions } from "../server/src/actions";
import * as schema from "../server/src/schema";

export function makeHarness() {
  const sqlite = new Database(":memory:");
  for (const f of readdirSync(new URL("../drizzle", import.meta.url)).filter((x) => x.endsWith(".sql")).sort())
    for (const stmt of readFileSync(new URL(`../drizzle/${f}`, import.meta.url), "utf8").split("--> statement-breakpoint"))
      if (stmt.trim()) sqlite.exec(stmt);
  const db = drizzle(sqlite, { schema });
  const blobs = new Map<string, { bytes: unknown; contentType?: string }>();
  const ctx = {
    db: () => db,
    blobs: {
      put: async (k: string, v: unknown, opts?: { contentType?: string }) => { blobs.set(k, { bytes: v, contentType: opts?.contentType }); },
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
  return { sqlite, blobs, call };
}

export const PW = "Str0ng!TestPass";
export const rec = (over: Record<string, unknown> = {}) => ({
  module: "sales", title: "Record", status: "Quote", date: "2026-12-01", party: "",
  quantity: null, amount: null, notes: "", custom: "{}", ...over,
});
