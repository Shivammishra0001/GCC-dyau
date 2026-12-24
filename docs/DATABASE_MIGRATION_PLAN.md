# GCC Workforce 360 — Database migration plan

Conventions (unchanged): plain SQL files in `server/db/migrations/NNNN_name.sql`, applied in order inside a transaction at API start, recorded in `schema_migrations`. **Additive only**: new tables, new nullable columns, widened CHECKs, new indexes. No drops, renames or type changes of existing columns. Each migration is reversible by a documented down-script in this file (kept as text, not auto-run).

| Migration | Phase | Adds | Down (manual) |
|---|---|---|---|
| 0010_workforce_foundation | 1 | `user_roles`, `legal_entities`, `user_entity_scopes`, `feature_flags`; widens `admin_users_role_check` to the twelve roles; backfills `user_roles` from `admin_users.role` | drop the four tables; restore the five-role CHECK |
| 0011_attribution | 2 — **applied 24 Dec 2026** | `candidates.{sourced_by, sourced_at, acquisition_channel, referral_link_id, ai_summary}` (nullable; channel/time backfilled from `source`/`created_at`), `referral_links`, `attribution_history` (bigserial, kind system/correction/reassignment/merge), `placements` (`GCC-PLC-` sequence, 8 engagement types, 5 statuses, unique live placement per application), `interview_question_sets` | drop tables/columns |
| 0012_clients_contracts | 3 — **applied 24 Dec 2026** | `clients` (`GCC-CLI-` sequence, unique lower(name)), `client_entities`, `client_contacts`, `contracts` (`GCC-CON-` sequence, parent self-reference, `legal_entity_id` scope anchor, frozen commercial columns), `rate_cards` (version unique per contract) + `rate_card_lines` (bigint minor units), `purchase_orders` (unique `po_number` per client, `consumed_minor`), `projects` (`GCC-PRJ-` sequence, pulled forward from 0013), `commercial_reminders` (PK entity_type, entity_id, milestone), nullable `jobs.client_id` / `jobs.project_id`. Contract documents and PO consumption ledger deferred to Phase 7 | drop the eight tables and the two `jobs` columns |
| 0013_workforce | 4 | `employees`, `employment_contracts`, `onboarding_cases`, `onboarding_tasks`, `assignments`, `assignment_history`, `approvals` (`projects` already in 0012) | drop |
| 0014_time | 5 | `holiday_calendars`, `holidays`, `work_schedules`, `attendance_days`, `attendance_events`, `leave_types`, `leave_policies`, `leave_balances`, `leave_requests`, `timesheet_periods`, `timesheets`, `timesheet_entries` | drop |
| 0015_payroll | 6 | `compensation_structures`, `compensation_components`, `payroll_rulesets`, `payroll_runs`, `payroll_lines`, `payroll_line_items`, `payslips`, `payroll_adjustments` | drop |
| 0016_billing | 7 | `billing_calendars`, `billing_events`, `invoices`, `invoice_lines`, `invoice_status_history`, `credit_notes`, `payments`, `payment_allocations`, `period_closes` | drop |
| 0017_incentives | 8 | `incentive_rules`, `recruiter_metrics_snapshots`, `incentive_awards` | drop |
| 0018_portals | 9 | `client_portal_users` link, `support_requests`, `exchange_rates` | drop |

Rules applied to every table: `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`, `created_at/updated_at timestamptz`, FKs with explicit `ON DELETE` behaviour (RESTRICT for financial parents), unique constraints for business keys (`employees.employee_code`, `invoices.invoice_number`, `(assignment_id, work_date)` etc.), partial indexes for active rows, effective-date ranges with `CHECK (valid_to IS NULL OR valid_to > valid_from)`.

Production procedure: migrations run automatically on deploy; before merging a phase to `main`, run `pnpm db:migrate` against a copy of the production database (DigitalOcean managed cluster, `docs/DEPLOYMENT.md`) and record the outcome in `QA_REPORT.md`.
