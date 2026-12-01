#!/usr/bin/env bash
# Isolated rehearsal only. Does not read environment credentials or mount any host path.
# Run with bash scripts/payroll-prod-promotion/test-schema-stage.sh.
# Accept only the cached PG16 tag or the release-pinned PG17 image; no pull and no network.
set -euo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
case "${1:-16}" in
  16) image=postgres:16-alpine ;;
  17) image=postgres@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73 ;;
  *) echo "Unsupported disposable PostgreSQL version" >&2; exit 2 ;;
esac
docker run --pull=never --rm -i --network none --memory=512m --pids-limit=128 \
  --user postgres --tmpfs /tmp:rw,exec,mode=1777 --entrypoint sh "$image" -c '
set -eu
cat > /tmp/stage.sql
initdb -D /tmp/payrolldb -A trust --no-locale >/dev/null
pg_ctl -D /tmp/payrolldb -o "-k /tmp -c listen_addresses=\"\"" -w start >/dev/null
export PGHOST=/tmp PGUSER=postgres PGDATABASE=postgres
p() { psql -X -q -v ON_ERROR_STOP=1 "$@"; }
p <<'"'"'SETUP'"'"'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE bizportal_payroll_prod NOLOGIN;
CREATE TABLE companies(id integer PRIMARY KEY);
CREATE TABLE employees(id integer PRIMARY KEY,company_id integer);
CREATE TABLE chart_of_accounts(id integer PRIMARY KEY,company_id integer,account_type text,type text,is_active boolean,is_header boolean,is_postable boolean);
CREATE TABLE payroll_runs(id integer PRIMARY KEY,company_id integer,month integer,year integer,status text,posting_status text,accounting_entry_id integer,payment_entry_id integer);
CREATE TABLE payroll_items(id integer PRIMARY KEY);
CREATE TABLE payroll_kasbon_auto_reservations(id bigint PRIMARY KEY);
CREATE TABLE cash_advances(id integer PRIMARY KEY);
CREATE TABLE accounting_entries(id integer PRIMARY KEY);
CREATE TABLE bank_mutations(id integer PRIMARY KEY);
CREATE TABLE company_bank_accounts(id integer PRIMARY KEY,company_id integer,account_type text,bank_name text,account_number text,currency text,coa_id integer,is_active boolean,account_holder text,currency_code text);
CREATE TABLE financial_periods(id integer PRIMARY KEY,company_id integer,month integer,year integer,is_closed boolean);
CREATE TABLE accounting_period_locks(id integer PRIMARY KEY,company_id integer,month integer,year integer,status text);
ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO anon,authenticated,service_role;
ALTER DEFAULT PRIVILEGES GRANT ALL ON SEQUENCES TO anon,authenticated,service_role;
ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO anon,authenticated,service_role;
ALTER DEFAULT PRIVILEGES GRANT USAGE ON SCHEMAS TO anon,authenticated,service_role;
SETUP
echo PG_VERSION="$(p -Atc "show server_version")"
p -f /tmp/stage.sql
echo PASS_fresh_install
p -f /tmp/stage.sql
echo PASS_exact_replay
p <<'"'"'ASSERT'"'"'
DO $qa$
DECLARE rel text; r text; priv text; oidv oid;
BEGIN
 FOREACH rel IN ARRAY ARRAY['"'"'public.payroll_attendance_days'"'"','"'"'public.payroll_coa_mappings'"'"','"'"'public.payroll_coa_mapping_audit'"'"','"'"'public.payroll_hr_reviews'"'"','"'"'public.payroll_accounting_reviews'"'"','"'"'public.payroll_financial_setup_events'"'"','"'"'payroll_internal.payroll_kasbon_settlement_events'"'"'] LOOP
  SELECT to_regclass(rel) INTO oidv;
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=oidv AND relrowsecurity AND relforcerowsecurity) THEN RAISE EXCEPTION '"'"'RLS failed'"'"'; END IF;
  FOREACH r IN ARRAY ARRAY['"'"'anon'"'"','"'"'authenticated'"'"','"'"'service_role'"'"','"'"'bizportal_payroll_prod'"'"'] LOOP
   FOREACH priv IN ARRAY ARRAY['"'"'SELECT'"'"','"'"'INSERT'"'"','"'"'UPDATE'"'"','"'"'DELETE'"'"','"'"'TRUNCATE'"'"','"'"'REFERENCES'"'"','"'"'TRIGGER'"'"'] LOOP
    IF has_table_privilege(r,oidv,priv) THEN RAISE EXCEPTION '"'"'unexpected privilege % % %'"'"',r,rel,priv; END IF;
   END LOOP;
  END LOOP;
 END LOOP;
 FOREACH r IN ARRAY ARRAY['"'"'anon'"'"','"'"'authenticated'"'"','"'"'service_role'"'"','"'"'bizportal_payroll_prod'"'"'] LOOP
  IF has_schema_privilege(r,'"'"'payroll_internal'"'"','"'"'USAGE'"'"') OR has_function_privilege(r,'"'"'public.payroll_coa_mapping_validate_account()'"'"','"'"'EXECUTE'"'"') OR has_function_privilege(r,'"'"'public.payroll_financial_setup_event_guard()'"'"','"'"'EXECUTE'"'"') THEN RAISE EXCEPTION '"'"'unexpected schema/function access %'"'"',r; END IF;
 END LOOP;
END $qa$;
INSERT INTO companies VALUES(1),(2);
INSERT INTO employees VALUES(10,1);
INSERT INTO chart_of_accounts VALUES(1,1,'"'"'expense'"'"','"'"'expense'"'"',true,false,true),(2,2,'"'"'expense'"'"','"'"'expense'"'"',true,false,true),(3,1,'"'"'asset'"'"','"'"'asset'"'"',true,false,true);
INSERT INTO payroll_attendance_days(company_id,employee_id,attendance_date,status,created_by,updated_by) VALUES(1,10,'"'"'2026-01-01'"'"','"'"'present'"'"','"'"'fixture'"'"','"'"'fixture'"'"');
INSERT INTO payroll_coa_mappings(company_id,component,account_id,created_by,updated_by) VALUES(1,'"'"'salary_expense'"'"',1,'"'"'fixture'"'"','"'"'fixture'"'"');
DO $qa$
BEGIN
 BEGIN INSERT INTO payroll_attendance_days(company_id,employee_id,attendance_date,status,created_by,updated_by) VALUES(1,10,'"'"'2026-01-01'"'"','"'"'present'"'"','"'"'fixture'"'"','"'"'fixture'"'"'); RAISE EXCEPTION '"'"'duplicate attendance accepted'"'"'; EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN INSERT INTO payroll_attendance_days(company_id,employee_id,attendance_date,status,created_by,updated_by) VALUES(1,10,'"'"'2026-01-02'"'"','"'"'invalid'"'"','"'"'fixture'"'"','"'"'fixture'"'"'); RAISE EXCEPTION '"'"'invalid status accepted'"'"'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN INSERT INTO payroll_coa_mappings(company_id,component,account_id,created_by,updated_by) VALUES(1,'"'"'salary_payable'"'"',2,'"'"'fixture'"'"','"'"'fixture'"'"'); RAISE EXCEPTION '"'"'cross company account accepted'"'"'; EXCEPTION WHEN check_violation THEN IF SQLERRM<>'"'"'PAYROLL_COA_ACCOUNT_NOT_ELIGIBLE'"'"' THEN RAISE; END IF; END;
 BEGIN INSERT INTO payroll_coa_mappings(company_id,component,account_id,created_by,updated_by) VALUES(1,'"'"'salary_payable'"'"',3,'"'"'fixture'"'"','"'"'fixture'"'"'); RAISE EXCEPTION '"'"'incorrect account type accepted'"'"'; EXCEPTION WHEN check_violation THEN IF SQLERRM<>'"'"'PAYROLL_COA_ACCOUNT_TYPE_MISMATCH'"'"' THEN RAISE; END IF; END;
 BEGIN TRUNCATE payroll_financial_setup_events; RAISE EXCEPTION '"'"'audit truncate accepted'"'"'; EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'"'"'PAYROLL_FINANCIAL_SETUP_AUDIT_IMMUTABLE'"'"' THEN RAISE; END IF; END;
END $qa$;
ASSERT
echo PASS_7_tables_RLS_FORCE_196_privilege_checks
echo PASS_attendance_unique_status_and_COA_company_type_guards_and_audit_immutability
p -f /tmp/stage.sql
[ "$(p -Atc "select count(*) from payroll_attendance_days")" = 1 ] && [ "$(p -Atc "select count(*) from payroll_coa_mappings")" = 1 ]
echo PASS_replay_preserves_existing_fixture_rows
p -c "GRANT SELECT ON public.payroll_attendance_days TO anon"
if p -f /tmp/stage.sql > /tmp/drift.log 2>&1; then echo FAIL_acl_drift_accepted; exit 1; fi
grep PAYROLL_STAGE_ACL_DRIFT /tmp/drift.log
[ "$(p -Atc "select has_table_privilege('"'"'anon'"'"','"'"'public.payroll_attendance_days'"'"','"'"'SELECT'"'"')")" = t ]
echo PASS_acl_drift_rejected_without_rewriting_existing_acl
p -c "REVOKE SELECT ON public.payroll_attendance_days FROM anon"
p -c "ALTER TABLE public.payroll_attendance_days DROP CONSTRAINT payroll_attendance_days_status_check"
if p -f /tmp/stage.sql > /tmp/drift.log 2>&1; then echo FAIL_structure_drift_accepted; exit 1; fi
grep PAYROLL_STAGE_STRUCTURE_DRIFT /tmp/drift.log
echo PASS_structure_drift_rejected
createdb partial
PGDATABASE=partial p -c "CREATE TABLE public.payroll_attendance_days(id bigint)"
if PGDATABASE=partial p -f /tmp/stage.sql > /tmp/drift.log 2>&1; then echo FAIL_partial_accepted; exit 1; fi
grep PAYROLL_STAGE_PARTIAL_STATE /tmp/drift.log
[ "$(PGDATABASE=partial p -Atc "select count(*) from pg_tables where schemaname='"'"'public'"'"'")" = 1 ]
echo PASS_partial_state_no_extra_tables
echo ALL_DISPOSABLE_SCHEMA_CHECKS_PASS
' < "$SCRIPT_DIR/stage-schema.sql"
