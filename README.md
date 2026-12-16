# ERP System

A customizable, drag-and-drop ERP for businesses of every size — 12 industry templates and 44 modules covering finance/accounting, HR and configurable payroll, inventory, purchasing, sales/CRM, manufacturing, projects, assets, quality, documents, approvals, inbound containers and RFL roll usage, plus custom fields and custom entities.

This repository contains both versions:

- [`private-erp/`](private-erp/) — the full-stack ERP with real company sign-up/login, TOTP MFA, server-enforced tenant/user isolation (users access only their given data, including by direct ID), audit logging, and automated tests (50 tests / 828 assertions). See its README for features, architecture and production caveats.
- [`demo/`](demo/) — the no-login public demo with invented sample data and simulated MFA; entries reset on reload. Live demo: https://muse.ai/s/erp-system-demo-jc6xyxkxwlv2xuxn/fe2T5tTK2CMl5fSj7ndSANBSNTp1z1TH2tpZ62y5OqQ

## Notes

- No database, business data, sessions, secrets or credentials are included in this repository. Test fixtures use fictional `.test` accounts only.
- Payroll/tax rules are configurable, not a certified statutory country pack; verify local rules before legal filing.
- Before a production launch outside Muse, add managed identity with email verification/password reset, WAF/IP rate limiting, encrypted backups/disaster recovery, monitoring, and an independent penetration test.
