# Private ERP (full-stack)

This folder is the complete source code of the **private, full-stack ERP** —
the real application with company accounts, login, and a database. It is not
the public demo: the demo is a separate, sample-data-only app with simulated
sign-in, while everything here is the working system.

No live data is included. There is no database, no business records, no
users, sessions, passwords, tokens, `.env` files, or other secrets in this
export — only source code, migrations, tests, and configuration. The tests
run against a throwaway in-memory database with clearly fictional `.test`
accounts.

## What it does

A customizable, metadata-driven ERP that a business of any size can reshape
without code changes:

- **44 built-in modules** across business setup (companies/branches,
  departments, currencies, tax rates, number sequences), operations
  (inbound containers, daily roll usage, inventory, purchasing, sales,
  quotations, POS, CRM, production, bills of material, projects, tasks,
  timesheets, assets, maintenance, quality, documents, approvals),
  HR & payroll (employees, contracts, attendance, leave, salary structures,
  payroll runs, payslips, advances/loans), finance (chart of accounts,
  journals, invoices, supplier bills, payments, expenses, bank & cash),
  and industry modules (appointments, students, reservations, shipments,
  e-commerce orders).
- **12 industry templates** — general small business, retail & POS, trading
  & distribution, manufacturing, warehouse & logistics, services & agency,
  construction & projects, restaurant & hospitality, healthcare & clinic,
  education, e-commerce, and large business.
- **Drag-and-drop customization**: reorder and show/hide modules and
  dashboard widgets, rename modules, edit statuses, add custom fields, and
  create entirely new custom entities. One entity definition drives the
  form, list, filters, workflow, import/export, and totals.
- **Configurable payroll** with attendance, leave, overtime, allowances,
  deductions, advances, duplicate-run protection, and per-employee payslips.
- **Finance reports**: profit & loss, balance summary, trial balance,
  receivables/payables aging, and period locking.
- CSV import/export (all-or-nothing import, spreadsheet-formula-safe
  export), backup/restore, record photos, alerts, approvals, audit log,
  and a responsive phone-first UI with light and dark modes.

## Accounts, tenant isolation, and MFA

- Every business is a **tenant**; every user, session, configuration,
  record, and audit entry belongs to exactly one tenant.
- Roles are **Admin / Supervisor / Viewer**, with per-user assigned modules
  and branch/department scope.
- Identity is derived **only from the session** on the server. The client
  never supplies a user or company id, records are addressed by unguessable
  UUIDs (never sequential row ids), and the server re-checks tenant, role,
  module, and branch/department scope on every read, write, link, import,
  and export. Out-of-scope and nonexistent records return the identical
  "not found", so changing an ID in a request cannot reach another user's
  or company's data (IDOR prevention).
- Passwords are salted **PBKDF2-HMAC-SHA256, 600,000 iterations**; plaintext
  is never stored or logged. Session tokens are random, stored only as
  SHA-256 hashes, expire after 12 hours, and are sent in the action body
  (no cookie, so no CSRF surface). Login uses generic errors and locks out
  after repeated failures.
- **Real TOTP MFA**: authenticator enrolment (manual key + `otpauth:` URI,
  verified before it switches on), a short-lived single-use login challenge
  that is not a session, single-use time steps so codes cannot be replayed,
  ten one-time recovery codes stored only as hashes, the same lockout as
  passwords, password-plus-code disable, and an Admin policy to require MFA
  for admins, admins+supervisors, or everyone (optional by default so
  existing users are not locked out by surprise). Audit entries never
  contain secrets or codes.

## How it runs

This app was built for and runs on **Muse** as a TypeScript web artifact:

- `client/` — React 19 + TanStack Query + Tailwind CSS v4 phone-first UI.
- `server/src/actions.ts` — typed server actions; the only client-to-server
  boundary. All authorization lives here.
- `server/src/schema.ts` + `drizzle/` — Drizzle schema and SQL migrations
  for the per-app SQLite database (`ctx.db`); record photos live in blob
  storage (`ctx.blobs`), never as base64 in the database.
- `tests/` — 50 automated tests (auth, CRUD for all modules, validation,
  the full cross-tenant/IDOR suite, MFA end-to-end, internal
  penetration-style checks, and bounded load tests) that run the real
  actions and migrations against an in-memory database.
- `space.json`, `package.json`, `bun.lock`, tsconfigs — app metadata and
  build configuration.

One dependency is platform-provided: `@hatch/space-sdk` in `package.json`
points at a `file:` path inside the Muse runtime, which supplies the action
transport, database/blob access, and client build. So this code runs as-is
on Muse, but a plain `bun install` outside Muse will not resolve that
package — hosting it elsewhere means replacing that SDK layer (HTTP action
endpoint, SQLite/Drizzle connection, blob storage, and the client RPC
transport) with your own. The application logic itself — modules, payroll,
finance, authorization, MFA — is ordinary TypeScript with no other
platform lock-in.

## Production caveats

Before running a real business on this outside a managed platform, note:

- **Payroll and tax rules are configurable, not certified.** No statutory
  rates are hard-coded; verify your configured rates and calculations
  against local law (and e-invoicing rules where they apply) before any
  legal filing.
- Add a **managed identity provider** or at least email verification and
  self-service password reset; accounts here are created by an Admin.
- Put it behind HTTPS with a **WAF and IP-level rate limiting** — the app
  rate-limits login per account, not per network.
- Arrange **encrypted backups, disaster recovery, and monitoring**; the
  in-app backup/restore is a convenience, not a backup strategy. Protect
  the database file itself: TOTP secrets must be recoverable by the server
  to check codes (that is how TOTP works), so database access is sensitive
  even though passwords, sessions, and recovery codes are hashed.
- Commission an **independent penetration test** and keep dependencies
  updated. The test suite here includes internal penetration-style checks,
  but that is not a substitute for an external audit, and no system can
  honestly claim to prevent every attack.
