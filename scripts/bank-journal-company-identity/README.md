# Company identity for new bank reconciliation journals

PR #403 corrected the shared and native DEV journal writers. A follow-up review
after PR #404 found that bank reconciliation creates some draft journal lines
with direct SQL, outside those writers. Both single-mutation approval and the
vendor invoice batch writer omitted `accounting_entry_lines.company_id`.

The single-mutation path is also used when an approved bank mutation records a
Payroll item payment. The earlier disposable 18-employee HTTP scenario checked
money, posting, payments and replay, but its line-table fixture lacked the
`company_id` column. Its previous PASS did not establish line ownership.

## Source correction

Both new-header INSERT statements return the persisted `company_id`. Approval
rejects a missing or invalid company and rejects a company that differs from
the bank mutation's company before inserting any lines. All six direct line
INSERT sites use that validated header company: ordinary IN and OUT, vendor AP,
over-transfer, withholding liability, and vendor bank credit.

The existing header/replay branches remain unchanged. The patch does not add
another posting engine, change amounts, accounts, references, native build
inputs or release pins, or update historical journal lines.

## Verification scope

The existing real PostgreSQL fixture now represents the nullable company
column. New-journal assertions verify ownership as well as accounting amounts;
legacy NULL fixtures remain available to exercise the existing replay contract.
The regression scenarios include another company, both bank directions, the
18-employee Payroll HTTP flow, vendor batch line categories, and rejection of
an unexpected persisted header identity with transaction rollback.

These tests use the guarded, disposable localhost PostgreSQL service. No bank
transfer, live Payroll payment, or live journal correction is part of them.
The existing Release Gate runs the fixture as part of its mandatory five-suite
PostgreSQL step; the Payroll Gate remains required before DEV deployment.
The Payroll Gate path filter now includes the direct bank writer and its
canonical PostgreSQL fixture, so these downstream Payroll changes also trigger
the full gate automatically.

On 3 December 2026, the strengthened 18-employee scenario was first run against
the unchanged PR #404 source on PostgreSQL 17.12. Its existing money and payment
checks passed, but the new ownership assertion failed: 36 lines on 18 journals,
36 ownership mismatches and zero correctly owned lines. With the source fix,
the entire expanded fixture passed 52/52, including that same scenario.
The existing Marketplace bank-ingestion PostgreSQL integration also passed
11/11 with the corrected schema fixture, and API typecheck passed.

## Historical audit boundary

A separate read-only CST-DEV audit on 3 December 2026 found 596 NULL-company
lines on 243 headers: company 1 has 540 lines and company 4 has 56. Header and
COA ownership are unambiguous, with no orphan, cross-company mismatch, or
imbalance in this set. This does not make a live backfill authorized or safe.

414 lines belong to posted headers and remain protected by the enabled
immutability trigger. Ten other lines belong to five canonically draft but
locked headers. All affected headers also carry the legacy `entry_status` value
`POSTED`, and 242 older headers have no matching financial-period row. A missing
period is not evidence of an open period. The historical status discrepancy and
trigger effects require a separate remediation design.

Payroll #8 / journal #688 retains its two historical NULL-company lines. This
future-write correction preserves the approved/posted run, its 18 salary items,
Rp64,080,000 net, zero recorded payments, and the 523 attendance simulations
verified after PR #404. No historical backfill or production rollout is included.
