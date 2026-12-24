# GCC Workforce 360 — Business rules

Deterministic rules the application enforces. Items marked **OWNER INPUT REQUIRED** cannot be finalised by engineering and block the related finalisation step until supplied.

## R1 Identity and access
- R1.1 One account per person; roles are additive. The primary role is the one shown in the sidebar footer; permissions come from all held roles.
- R1.2 Portal-only accounts (`employee`, `client`) never receive admin permissions. They cannot sign in to the admin shell.
- R1.3 Nobody can grant a role above their own level: HR managers can create and manage recruiters, interviewers, viewers, employees; only `admin`/`super_admin` can create HR, operations, project, finance and client roles; only `pnpm admin:setup` changes the super administrator.
- R1.4 Deactivating a user ends their sessions immediately and preserves their history (attribution, approvals, audit).

## R2 Candidate attribution (Phase 2)
- R2.1 **First touch wins.** The first intake of a candidate fixes `candidates.acquisition_channel`, `sourced_at` and, when a recruiter brought the person in, `sourced_by` (the **original sourcer**). Later intakes of the same person (another application, a CV update, an import, a second referral) never change these. The only way to change `sourced_by` is an audited correction by `hr_manager`/`admin` with a reason of at least 5 characters (`attribution_history.kind = correction`). Built 24 Dec 2026.
- R2.2 Channels: `job_application` (job form), `website` (Submit-your-CV portal), `referral` (recruiter referral link; `referral_link_id` kept), `recruiter_upload` (staff upload from Talent Search; sourcer = uploader), `import` (bulk import; sourcer = the recruiter chosen under "Credit sourcing to", otherwise none), `enquiry`, `sourcing:<source>`, `legacy` (records that pre-date the rule; backfilled from the old `source` column with `sourced_at = created_at`).
- R2.3 The **current assigned recruiter** (`assigned_recruiter_id`) may change freely (`kind = reassignment`); it never changes the original sourcer.
- R2.4 Marking an application `hired` creates one `placements` row per application (idempotent; cancelled placements do not block a new one). `sourcing_recruiter_id` is a **frozen copy** of `candidates.sourced_by` at that moment; `closing_recruiter_id` is the application's assigned recruiter, else the acting user; both can be the same person. The default credit split is 50/50 and is **a starting point, not a payout rule** — Phase 8 incentives read it; changing a split or either recruiter needs a reason and is logged. Engagement type is derived from the job's employment type (`contract`/`interim` → `contract_staffing`, otherwise `permanent`) and can be corrected.
- R2.5 Duplicate candidates are merged only through the existing duplicate review; the surviving record keeps the **earliest** first touch (channel, time, sourcer, referral link); the change is recorded as `kind = merge` and undo restores the previous values. Placements and attribution history move with the merge and back on undo. No second credit is created.
- R2.6 Similar names never merge automatically (existing rule).
- R2.7 Referral links are personal: a recruiter manages their own, HR/admins see everyone's. A deactivated or expired link still **accepts** the CV (the candidate is never turned away) but gives no credit; a repeat submission by the same person does not count as a new use.
- R2.8 A recruiter upload needs the recruiter to confirm the candidate agreed to be represented; that confirmation is stored as the submission's consent record and no confirmation/update-link email is sent to the candidate.

**OWNER INPUT REQUIRED:** the default 50/50 split and whether a "guarantee period" status should block incentive payout (see R8 incentives) — placeholders are editable, nothing pays out in Phase 2.

## R3 Engagement models (Phase 3/4)
`permanent, contract_staffing, staff_augmentation, hourly, daily, fixed_monthly, managed_services, milestone`. Permanent placements never create payroll; they create a placement-fee billing event. Contract models connect assignment → timesheet → payroll and billing.

## R4 Time (Phase 5)
- R4.1 Attendance (presence/leave status per day) and timesheets (project hours) are separate records; both are required for a billable day.
- R4.2 Paid leave is payable per policy; billable only if the contract says so (default: not billable). **OWNER INPUT REQUIRED:** leave types, accrual, carry-over per entity.
- R4.3 No overlapping timesheet entries per employee; no entries outside an active assignment; finalised periods are locked.

## R5 Payroll (Phase 6)
- R5.1 Money is computed in integer minor units; rounding is half-up at the component level, totals are sums of rounded components.
- R5.2 A payroll run snapshots its inputs (attendance, leave, timesheets, compensation, ruleset version). Reruns on the same snapshot produce the same result.
- R5.3 **OWNER INPUT REQUIRED:** statutory components per jurisdiction (India PF/ESI/PT/TDS, UAE WPS/GPSSA, others). No rate is invented; a ruleset without them is marked `incomplete` and cannot be finalised.
- R5.4 Payroll is never conditional on client payment.
- R5.5 Finalised runs are immutable; corrections are adjustment lines in the next run or a reversal run.

## R6 Billing (Phase 7)
- R6.1 Invoices derive from approved billing events (approved billable timesheet hours × effective rate, fixed monthly fees pro-rated by calendar days unless the contract says working days, milestone acceptance, placement fees, approved expenses).
- R6.2 A billing event can be invoiced once; voiding an invoice releases its events.
- R6.3 PO consumption is checked on draft generation; over-consumption raises an exception, never a silent cap.
- R6.4 Invoices never show payroll amounts or margins.
- R6.5 **OWNER INPUT REQUIRED:** invoice numbering per legal entity, tax treatment (GST/VAT), e-invoicing obligations, payment terms defaults.

## R7 Approvals
Maker-checker on compensation, bank details, rates, payroll finalisation, invoice issue, incentive approval and ownership correction. A requester cannot approve their own request. All approvals are logged with reason.

## R8 AI
AI proposes; people decide. AI output is stored with provenance and confidence, never auto-applied to financial or employment state. Prompts treat document text as untrusted.

## References consulted for patterns (no code copied)
Frappe HRMS (leave/attendance/payroll structure), ERPNext (customer/project/invoice flow), Kimai (timesheet approval), OpenProject (assignment workflow). Licences: GPLv3/AGPL — pattern reference only, no vendoring.
