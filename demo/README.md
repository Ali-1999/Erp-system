# ERP System — Public Demo

This folder contains the **no-login public demo** of a customizable,
drag-and-drop ERP for businesses of every size, small or large.

**Live demo:** https://muse.ai/s/erp-system-demo-jc6xyxkxwlv2xuxn/fe2T5tTK2CMl5fSj7ndSANBSNTp1z1TH2tpZ62y5OqQ

Anyone with the link can open it — there is no sign-up and no password.

## What you can try

- 12 industry templates (retail, manufacturing, warehouse & rolls, services,
  construction, clinic, education, e-commerce, and more)
- A drag-and-drop builder: reorder and switch modules, widgets and fields
  (with ↑ ↓ move controls on a phone)
- Inbound containers and RFL roll usage quick-log with a daily summary
- HR & payroll with a live payslip calculation, finance, inventory,
  purchasing, sales/CRM, manufacturing, projects, and custom
  fields/entities
- Three sample companies and three demo roles (Admin / Manager / Staff),
  including a live tenant-isolation test: ask for another company's record
  by ID and you get the same "not found" as for an ID that does not exist
- A Security screen explaining the real system's design: tenant isolation,
  hashed passwords, role-based access, audit logs and backups

## Important: demo only

- **Sample data only.** Every company, person and figure is invented.
  No real business data is included.
- **No login, no passwords.** Sign-in is simulated with a role picker;
  there is no password field and nothing you type is collected or sent
  anywhere.
- **Simulated MFA.** The authenticator enrolment and sign-in code challenge
  use demo codes generated in your browser and shown in the app, for sample
  accounts only. No real TOTP secret, QR secret or recovery code exists
  here, and nothing in this demo is a credential. Real TOTP MFA lives in the
  private ERP, not in this static demo.
- **Resets on reload.** All state is in memory only. Entries, layout
  changes and MFA enrolment disappear when the page is reloaded; there is
  no server, database or browser storage behind this demo.
- Server-side security (password hashing, session cookies, CSRF tokens,
  parameterized queries, rate limiting) is explained/simulated here; it is
  enforced for real only in the private ERP.

Payroll and tax rules shown are configurable examples, not a certified
statutory pack, and need local verification before any legal filing.

## Running it locally

The demo is a single self-contained static file — no build step and no
dependencies to install:

- Open `index.html` directly in a browser, or
- serve this folder with any static file server, e.g.
  `python3 -m http.server` and open the printed address.

The only external request is Google Fonts (Plus Jakarta Sans and JetBrains
Mono); offline, the page falls back to system fonts and works the same.

## Files

- `index.html` — the complete demo (markup, styles, sample data and logic)
- `icon.webp` — demo icon
- `space.json` — static-runtime metadata for the hosted demo
- `README.md` — this file
