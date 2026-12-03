# Journal company identity — DEV correction

## Cause and correction

The database already has `accounting_entry_lines.company_id`, but the canonical
Drizzle schema did not map it and the shared journal writer did not insert it.
The correction maps the existing nullable column and derives every newly
inserted detail's company from the persisted journal header. It does not accept
the company from a detail-line payload or hardcode company 1. The public insert
schema omits this server-derived property.

The SHA-pinned Payroll native source receives the same field through its existing
transaction patch. The new patch hunk uses ordinary three-line context on both
sides and applies with `patch --batch --fuzz=0`. The preceding candidate's
asymmetric context failed at hunk 5 before native compilation.

Mapping the column and changing the native writer necessarily change the DEV
bundle bytes. After reproducible builds and real packaged PostgreSQL tests, the
independent Hostinger DEV release pin is:

`6eb65bc8f90562f3536787bc198b4c38ac090d23247377f1b52c61d071799ef3`

The artifact is 903154 bytes. The byte-mismatch check, source SHA checks,
verified-byte loader, explicit transaction requirement, RLS, posted-journal
immutability and rollback checks remain enabled. Updating a deployment's
separately configured DEV runtime pin remains a release operation; source tests
do not establish that a live deployment has adopted this hash.

## Production boundary

The existing production artifact and independent pin remain unchanged:

`3517da378f41cc7d583f0979db26dffc107a880eefd775f5f15f4359e591f279`

Its schema and native patch are explicit, verified release inputs from repository
commit `3f4799fb0137ae64fc24e58bb3939ae58c1cdae8`, stored in
`../payroll-native-runtime/production-v1/`. The builder records the actual frozen
inputs and reproduces the original 903230 bytes. This preserves production's
previous behavior; it does not promote the DEV correction to production or
activate any production configuration, credential, service, database or hosting
deployment. See the native runtime README for the input provenance contract.

## Isolated verification — 3 December 2026

The following checks ran in a fresh checkout with the frozen pnpm lockfile,
Node 22.23.3 and fresh loopback-only disposable PostgreSQL containers. No live
database credentials were loaded and no salary payments were sent.

| Check | Result |
| --- | --- |
| Release Gate's five cash / accounting / kasbon / payroll-component PostgreSQL files | 79/79 PASS |
| Native writer PostgreSQL scenarios | 16/16 PASS |
| Native package build and integrity checks | 21/21 PASS |
| Packaged native writer permission boundaries | 23/23 PASS |
| Packaged application transaction scenarios | 37/37 PASS |
| Packaged mapped other deductions | 22/22 PASS |
| Packaged cross-period kasbon | 16/16 PASS |
| Packaged legacy installments | 35/35 PASS |
| Unchanged production-profile service on isolated PostgreSQL 17 | 56/56 PASS |
| Selected DEV immutable-journal trigger snapshots | 20/20 PASS |
| Audited financial-period setup | 25/25 PASS |
| Hostinger packaging unit tests | 4/4 PASS |
| Actual private DEV package and SHA256 readback | PASS |

These are distinct, overlapping suites and are not summed into a unique E2E
acceptance total. The new cash scenario posts the same source ID for companies 1
and 2, verifies separate journals and every line's header/COA ownership, then
replays without additional financial or audit records. The native scenario posts
six valid company-2 lines under the restricted disposable role, checks balanced
amounts and replay, and confirms company-1 payroll/loan state is unchanged.

Integrity tests build each profile twice, require the unchanged independent
production hash, and reject tampered frozen schema, patch, dependency lockfile
and original upstream source. The Payroll workflow now also triggers for shared
accounting schema/writer/dependency changes that affect these bundles.

Reproduce using the existing runners:

```sh
node scripts/payroll-native-runtime/fetch-pinned-source.mjs /absolute/new/source
node scripts/payroll-native-runtime/verify-build.mjs /absolute/new/source
bash scripts/payroll-atomic-rehearsal/run-disposable.sh /absolute/new/source native
bash scripts/payroll-atomic-rehearsal/run-disposable.sh /absolute/new/source packaged
bash scripts/payroll-atomic-rehearsal/run-disposable.sh /absolute/new/source prod-profile
node --test scripts/payroll-native-runtime/package-hostinger.test.mjs
```

## Live read-only findings and limits

The CST-DEV audit on 3 December 2026 found the nullable company column already
present. The dedicated settlement role can INSERT that column but cannot UPDATE
it, and the existing header-scoped RLS remains compatible. No live schema or
privilege migration is necessary solely for this insert correction.

Historical rows are not silently rewritten. The audit found 596 NULL detail
companies among 717 joined detail rows: 179 draft, 414 posted and 3 voided, with
zero non-NULL header/detail company mismatches. Payroll run 8 remains approved
and posted to journal 688, with 18 employees, Rp64,080,000 net, balanced journal
totals and two NULL detail companies. Its 505 matching attendance rows cover all
18 employees; database coverage does not establish an authenticated UI preview.

The posted-line mutation guards remain enabled and require reversal for posted
financial corrections. This future-write source correction does not repair
historical posted/voided records, promote existing drafts, approve payroll, pay
salaries or establish full live-runtime acceptance. Historical remediation and
authenticated attendance-preview evidence must be assessed separately without
bypassing immutability or altering monetary values, accounts or references.
