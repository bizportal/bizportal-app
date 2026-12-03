# DEV attendance context for existing Payroll runs

Payroll's configuration preview remains limited to Draft. An approved or posted
run now has a separate **Rekap Absensi** panel, using the employees recorded in
that run rather than the company's current active employee list.

## Read contract

`GET /api/payroll/runs/:id/attendance-preview?companyId=…` is mounted behind the
existing signed-session and company authorization. It additionally requires a
signed Owner/Super Admin session, the DEV attendance feature, and the existing
dedicated DEV Payroll connection. Production does not expose this capability.

The handler reads the persisted run's company and month, its distinct employee
roster, and attendance for that company, roster, and calendar month. It uses one
`REPEATABLE READ READ ONLY` transaction. Inactive or soft-deleted employees remain
in the run's roster; a corrupt cross-company employee reference fails without
returning another company's name or a partial total.

The response and UI distinguish missing records from an unavailable reader.
`attendedDays` includes late attendance, so late days must not be added to the
attendance count again. Records whose note begins with `SIMULASI DEV:` are
counted separately. These are current attendance records, **not a snapshot at
the time of Payroll approval**. Attendance does not change salary calculations
and does not establish that salary has been paid.

The UI validates company, run, period, distinct employees, every aggregate, and
the read-only flags. Switching company or run aborts the old request and clears
its result. The panel provides only read/refresh actions. Existing Draft setup,
approval, posting, and payment controls retain their existing restrictions.

## Existing attendance save correction

An authenticated DEV save was rejected before its attendance upsert because the
employee lookup used `FOR SHARE`. The dedicated Payroll role has SELECT on
employees and attendance write privileges, but deliberately lacks UPDATE on
employees. PostgreSQL rejected that locking read with SQLSTATE `42501`.

The lookup now uses a company-scoped SELECT in the existing SERIALIZABLE
transaction and employee-scoped advisory lock. Attendance validation, employee
status/hire-date checks, audit identity, row-level security, and upsert behavior
remain in place. No employee UPDATE privilege or database policy is added.

## Verification

Frontend regressions cover an approved/posted run with Draft creation disabled,
tenant/period mismatch, contradictory read-only flags, incorrect totals, empty
attendance versus reader failure, expired sessions, late responses from an old
scope, capability revocation, and production capability responses.

Backend regressions cover the real HTTP read and attendance save against a
disposable PostgreSQL instance, including company-scoped RLS, the restricted
employee SELECT-only role, stored historical rosters, and unchanged financial
rows. The Payroll PostgreSQL gate runs the dedicated regression file.

Targeted commands:

```sh
pnpm --filter @workspace/bizportal exec vitest run src/pages/hr/PayrollRunAttendancePreview.test.tsx src/pages/hr/PayrollWorkspaceCapabilities.test.tsx src/pages/hr/PayrollSetupPreview.test.tsx --maxWorkers=1
pnpm --filter @workspace/api-server exec vitest run src/routes/payroll-run-attendance-http.test.ts src/routes/payroll-attendance.test.ts --maxWorkers=1
# PAYROLL_PG_E2E_URL must point to the guarded disposable localhost fixture.
pnpm --filter @workspace/api-server exec vitest run src/routes/payroll-run-attendance-postgres-http.test.ts --maxWorkers=1 --no-file-parallelism
```

## Authorized DEV simulation completion

The scoped operational task is to add the missing 30 November 2026 attendance
for the 18 employees already in company 1, Payroll run 8, with explicit
`SIMULASI DEV:` notes. The example hours 09:00–17:00 are test input, not a claim
about actual attendance. No existing attendance is replaced.

Before filling those records, the roster had 505 November records; adding only
the 18 missing records should produce 523. Verify the count from the runtime,
not from a hardcoded response. Compare complete-row digests before and after for
run 8, its 18 salary items, journal 688 and its lines, plus attendance outside
the authorized targets. Payroll remains approved/posted, net Rp64,080,000, and
unpaid. Historical journal-line company values are not backfilled by this work.

No production deployment, salary recalculation, financial posting, payment, or
privilege change is part of this correction.
