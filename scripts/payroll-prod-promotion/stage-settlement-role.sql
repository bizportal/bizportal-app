-- STAGED PROD ACCRUAL ROLE CANDIDATE — DISPOSABLE REHEARSAL ONLY.
-- Adapted from verified CST-DEV ACLs and CST-PROD catalog, 2026-12-02.
-- Company 1 = PT Cahaya Sejati Teknologi, first company only.
-- No bank/salary-payment access, no approval receipt writes, no DDL rights.
-- No passwords, role memberships or LOGIN. No existing role/policy modification.
-- The hard fixture gate intentionally prevents applying this candidate live.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
DO $gate$
DECLARE name text; rel oid;
BEGIN
 IF current_database() <> 'payroll_ci' OR current_user <> 'postgres.xssrfshdrtdfupgqwfdw'
    OR NOT EXISTS (SELECT 1 FROM public.chart_of_accounts WHERE id=10 AND code='SYNTH-10')
 THEN RAISE EXCEPTION 'PAYROLL_ROLE_DISPOSABLE_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='bizportal_payroll_settlement_prod')
 THEN RAISE EXCEPTION 'PAYROLL_ROLE_ALREADY_EXISTS'; END IF;
 FOREACH name IN ARRAY ARRAY['accounting_entries','accounting_entry_lines','journal_sequences','ledger_events','financial_outbox_events','payroll_runs','payroll_items','cash_advances','cash_advance_repayments','payroll_kasbon_auto_reservations','fleet_ledger_entries','employees','chart_of_accounts','accounting_settings','payroll_coa_mappings','financial_periods','accounting_journals','payroll_cash_advance_allocations','cash_advance_installment_schedules']
 LOOP
  rel:=to_regclass('public.'||name);
  IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid=rel AND relkind IN ('r','p') AND relrowsecurity)
   OR EXISTS(SELECT 1 FROM pg_policy WHERE polrelid=rel AND polpermissive AND 0=ANY(polroles))
  THEN RAISE EXCEPTION 'PAYROLL_ROLE_SCHEMA_OR_PUBLIC_POLICY_REJECTED: %',name; END IF;
 END LOOP;
END $gate$;
CREATE ROLE bizportal_payroll_settlement_prod NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO bizportal_payroll_settlement_prod;

GRANT SELECT ON public.accounting_entries TO bizportal_payroll_settlement_prod;
GRANT INSERT ON public.accounting_entries TO bizportal_payroll_settlement_prod;
GRANT UPDATE(status, checksum_hash, previous_entry_id) ON public.accounting_entries TO bizportal_payroll_settlement_prod;
GRANT SELECT, USAGE ON SEQUENCE public.accounting_entries_id_seq TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.accounting_entries FOR SELECT TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1' AND source::text = 'payroll');
CREATE POLICY payroll_prod_accrual_insert ON public.accounting_entries FOR INSERT TO bizportal_payroll_settlement_prod WITH CHECK (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1' AND source::text = 'payroll' AND status::text='draft');
CREATE POLICY payroll_prod_accrual_update ON public.accounting_entries FOR UPDATE TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1' AND source::text = 'payroll') WITH CHECK (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1' AND source::text = 'payroll' AND status::text IN ('draft','posted'));

GRANT SELECT ON public.accounting_entry_lines TO bizportal_payroll_settlement_prod;
GRANT INSERT ON public.accounting_entry_lines TO bizportal_payroll_settlement_prod;
GRANT UPDATE(id) ON public.accounting_entry_lines TO bizportal_payroll_settlement_prod;
GRANT SELECT, USAGE ON SEQUENCE public.accounting_entry_lines_id_seq TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.accounting_entry_lines FOR SELECT TO bizportal_payroll_settlement_prod USING (EXISTS (SELECT 1 FROM public.accounting_entries e WHERE e.id=accounting_entry_lines.entry_id AND e.company_id=1 AND e.source::text='payroll' AND current_setting('app.payroll_company_id',true)='1'));
CREATE POLICY payroll_prod_accrual_insert ON public.accounting_entry_lines FOR INSERT TO bizportal_payroll_settlement_prod WITH CHECK (EXISTS (SELECT 1 FROM public.accounting_entries e WHERE e.id=accounting_entry_lines.entry_id AND e.company_id=1 AND e.source::text='payroll' AND current_setting('app.payroll_company_id',true)='1'));
CREATE POLICY payroll_prod_accrual_update ON public.accounting_entry_lines FOR UPDATE TO bizportal_payroll_settlement_prod USING (EXISTS (SELECT 1 FROM public.accounting_entries e WHERE e.id=accounting_entry_lines.entry_id AND e.company_id=1 AND e.source::text='payroll' AND current_setting('app.payroll_company_id',true)='1')) WITH CHECK (false);

GRANT SELECT ON public.journal_sequences TO bizportal_payroll_settlement_prod;
GRANT INSERT(journal_prefix, company_id, year, next_seq) ON public.journal_sequences TO bizportal_payroll_settlement_prod;
GRANT UPDATE(next_seq) ON public.journal_sequences TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.journal_sequences FOR SELECT TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1');
CREATE POLICY payroll_prod_accrual_insert ON public.journal_sequences FOR INSERT TO bizportal_payroll_settlement_prod WITH CHECK (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1');
CREATE POLICY payroll_prod_accrual_update ON public.journal_sequences FOR UPDATE TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1') WITH CHECK (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1');

GRANT SELECT ON public.ledger_events TO bizportal_payroll_settlement_prod;
GRANT INSERT(company_id, event_type, period, entry_id, ledger_entry_id, actor, payload) ON public.ledger_events TO bizportal_payroll_settlement_prod;
GRANT SELECT, USAGE ON SEQUENCE public.ledger_events_id_seq TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.ledger_events FOR SELECT TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1');
CREATE POLICY payroll_prod_accrual_insert ON public.ledger_events FOR INSERT TO bizportal_payroll_settlement_prod WITH CHECK (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1');

GRANT SELECT ON public.financial_outbox_events TO bizportal_payroll_settlement_prod;
GRANT INSERT(event_type, payload, entry_id, company_id) ON public.financial_outbox_events TO bizportal_payroll_settlement_prod;
GRANT SELECT, USAGE ON SEQUENCE public.financial_outbox_events_id_seq TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.financial_outbox_events FOR SELECT TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1');
CREATE POLICY payroll_prod_accrual_insert ON public.financial_outbox_events FOR INSERT TO bizportal_payroll_settlement_prod WITH CHECK (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1');

GRANT SELECT ON public.payroll_runs TO bizportal_payroll_settlement_prod;
GRANT UPDATE(status, posting_status, accounting_entry_id, posted_at, posting_error, posting_claimed_at) ON public.payroll_runs TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.payroll_runs FOR SELECT TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1');
CREATE POLICY payroll_prod_accrual_update ON public.payroll_runs FOR UPDATE TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1' AND status='reviewed' AND posting_status='pending' AND approved_at IS NOT NULL AND accounting_entry_id IS NULL AND payment_entry_id IS NULL AND COALESCE(notes,'') LIKE '%[PAYROLL_SUPER_ADMIN_APPROVAL_V1]%') WITH CHECK (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1' AND status='approved' AND posting_status='posted' AND accounting_entry_id IS NOT NULL AND payment_entry_id IS NULL);

GRANT SELECT ON public.payroll_items TO bizportal_payroll_settlement_prod;
GRANT UPDATE(id) ON public.payroll_items TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.payroll_items FOR SELECT TO bizportal_payroll_settlement_prod USING (EXISTS (SELECT 1 FROM public.payroll_runs r WHERE r.id=payroll_items.run_id AND r.company_id=1 AND current_setting('app.payroll_company_id',true)='1'));
CREATE POLICY payroll_prod_accrual_update ON public.payroll_items FOR UPDATE TO bizportal_payroll_settlement_prod USING (EXISTS (SELECT 1 FROM public.payroll_runs r WHERE r.id=payroll_items.run_id AND r.company_id=1 AND current_setting('app.payroll_company_id',true)='1')) WITH CHECK (false);

GRANT SELECT ON public.cash_advances TO bizportal_payroll_settlement_prod;
GRANT UPDATE(settled_amount, remaining_amount, status, lifecycle_status, repayment_journal_id, repaid_at, updated_at) ON public.cash_advances TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.cash_advances FOR SELECT TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1' AND type='kasbon' AND employee_id IS NOT NULL);
CREATE POLICY payroll_prod_accrual_update ON public.cash_advances FOR UPDATE TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1' AND type='kasbon' AND employee_id IS NOT NULL AND remaining_amount>0 AND status NOT IN ('draft','repaid','void','rejected','cancelled')) WITH CHECK (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1' AND type='kasbon' AND employee_id IS NOT NULL AND remaining_amount>=0 AND settled_amount>=0 AND lifecycle_status IN ('outstanding','partially_settled','disbursed','settled'));

GRANT SELECT ON public.cash_advance_repayments TO bizportal_payroll_settlement_prod;
GRANT INSERT(advance_id, amount, payment_method, date, notes, entry_id, idempotency_key, posted_at, created_by, payment_reference) ON public.cash_advance_repayments TO bizportal_payroll_settlement_prod;
GRANT UPDATE(id) ON public.cash_advance_repayments TO bizportal_payroll_settlement_prod;
GRANT SELECT, USAGE ON SEQUENCE public.cash_advance_repayments_id_seq TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.cash_advance_repayments FOR SELECT TO bizportal_payroll_settlement_prod USING (EXISTS (SELECT 1 FROM public.cash_advances a WHERE a.id=cash_advance_repayments.advance_id AND a.company_id=1 AND a.type='kasbon' AND current_setting('app.payroll_company_id',true)='1'));
CREATE POLICY payroll_prod_accrual_insert ON public.cash_advance_repayments FOR INSERT TO bizportal_payroll_settlement_prod WITH CHECK (EXISTS (SELECT 1 FROM public.cash_advances a WHERE a.id=cash_advance_repayments.advance_id AND a.company_id=1 AND a.type='kasbon' AND current_setting('app.payroll_company_id',true)='1') AND payment_method='payroll');
CREATE POLICY payroll_prod_accrual_update ON public.cash_advance_repayments FOR UPDATE TO bizportal_payroll_settlement_prod USING (EXISTS (SELECT 1 FROM public.cash_advances a WHERE a.id=cash_advance_repayments.advance_id AND a.company_id=1 AND a.type='kasbon' AND current_setting('app.payroll_company_id',true)='1')) WITH CHECK (false);

GRANT SELECT ON public.payroll_kasbon_auto_reservations TO bizportal_payroll_settlement_prod;
GRANT UPDATE(state, confirmed_at) ON public.payroll_kasbon_auto_reservations TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.payroll_kasbon_auto_reservations FOR SELECT TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1');
CREATE POLICY payroll_prod_accrual_update ON public.payroll_kasbon_auto_reservations FOR UPDATE TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1' AND state='prepared') WITH CHECK (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1' AND state='confirmed' AND confirmed_at IS NOT NULL);

GRANT SELECT ON public.fleet_ledger_entries TO bizportal_payroll_settlement_prod;
GRANT INSERT(company_id, ledger_date, period, source_type, source_id, source_ref, account_id, account_code, account_name, account_type, debit, credit, description, created_by) ON public.fleet_ledger_entries TO bizportal_payroll_settlement_prod;
GRANT UPDATE(id) ON public.fleet_ledger_entries TO bizportal_payroll_settlement_prod;
GRANT SELECT, USAGE ON SEQUENCE public.fleet_ledger_entries_id_seq TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.fleet_ledger_entries FOR SELECT TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1' AND source_type='payroll');
CREATE POLICY payroll_prod_accrual_insert ON public.fleet_ledger_entries FOR INSERT TO bizportal_payroll_settlement_prod WITH CHECK (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1' AND source_type='payroll');
CREATE POLICY payroll_prod_accrual_update ON public.fleet_ledger_entries FOR UPDATE TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1' AND source_type='payroll') WITH CHECK (false);

GRANT SELECT ON public.employees TO bizportal_payroll_settlement_prod;
GRANT UPDATE(id) ON public.employees TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.employees FOR SELECT TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1');
CREATE POLICY payroll_prod_accrual_update ON public.employees FOR UPDATE TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1') WITH CHECK (false);

GRANT SELECT ON public.chart_of_accounts TO bizportal_payroll_settlement_prod;
GRANT UPDATE(id) ON public.chart_of_accounts TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.chart_of_accounts FOR SELECT TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1');
CREATE POLICY payroll_prod_accrual_update ON public.chart_of_accounts FOR UPDATE TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1') WITH CHECK (false);

GRANT SELECT ON public.accounting_settings TO bizportal_payroll_settlement_prod;
GRANT UPDATE(id) ON public.accounting_settings TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.accounting_settings FOR SELECT TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1');
CREATE POLICY payroll_prod_accrual_update ON public.accounting_settings FOR UPDATE TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1') WITH CHECK (false);

GRANT SELECT ON public.payroll_coa_mappings TO bizportal_payroll_settlement_prod;
GRANT UPDATE(id) ON public.payroll_coa_mappings TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.payroll_coa_mappings FOR SELECT TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1');
CREATE POLICY payroll_prod_accrual_update ON public.payroll_coa_mappings FOR UPDATE TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1') WITH CHECK (false);

GRANT SELECT ON public.financial_periods TO bizportal_payroll_settlement_prod;
GRANT UPDATE(company_id) ON public.financial_periods TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.financial_periods FOR SELECT TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1');
CREATE POLICY payroll_prod_accrual_update ON public.financial_periods FOR UPDATE TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1') WITH CHECK (false);

GRANT SELECT ON public.accounting_journals TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.accounting_journals FOR SELECT TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1');

GRANT SELECT ON public.payroll_cash_advance_allocations TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.payroll_cash_advance_allocations FOR SELECT TO bizportal_payroll_settlement_prod USING (EXISTS (SELECT 1 FROM public.payroll_items i JOIN public.payroll_runs r ON r.id=i.run_id WHERE i.id=payroll_cash_advance_allocations.payroll_item_id AND r.company_id=1 AND current_setting('app.payroll_company_id',true)='1'));

GRANT SELECT ON public.cash_advance_installment_schedules TO bizportal_payroll_settlement_prod;
CREATE POLICY payroll_prod_accrual_read ON public.cash_advance_installment_schedules FOR SELECT TO bizportal_payroll_settlement_prod USING (company_id = 1 AND current_setting('app.payroll_company_id', true) = '1' AND EXISTS (SELECT 1 FROM public.cash_advances a WHERE a.id=cash_advance_installment_schedules.advance_id AND a.company_id=1 AND a.type='kasbon'));

-- Fail closed even if inherited PUBLIC rights make a fresh role unsafe.
DO $verify$
DECLARE rel record; r oid := 'bizportal_payroll_settlement_prod'::regrole;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE oid=r AND NOT rolcanlogin AND NOT rolinherit AND
   NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication)
 OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r OR roleid=r)
 OR has_schema_privilege(r,'public','CREATE')
 THEN RAISE EXCEPTION 'PAYROLL_ROLE_UNSAFE_IDENTITY'; END IF;
 FOR rel IN SELECT c.oid,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relkind IN ('r','p')
 LOOP
  IF has_table_privilege(r,rel.oid,'DELETE') OR has_table_privilege(r,rel.oid,'TRUNCATE')
    OR has_table_privilege(r,rel.oid,'UPDATE')
  THEN RAISE EXCEPTION 'PAYROLL_ROLE_BROAD_MUTATION: %',rel.relname; END IF;
  IF NOT rel.relname = ANY(ARRAY['accounting_entries','accounting_entry_lines','journal_sequences','ledger_events','financial_outbox_events','payroll_runs','payroll_items','cash_advances','cash_advance_repayments','payroll_kasbon_auto_reservations','fleet_ledger_entries','employees','chart_of_accounts','accounting_settings','payroll_coa_mappings','financial_periods','accounting_journals','payroll_cash_advance_allocations','cash_advance_installment_schedules'])
    AND (has_table_privilege(r,rel.oid,'INSERT') OR has_any_column_privilege(r,rel.oid,'INSERT')
      OR has_any_column_privilege(r,rel.oid,'UPDATE'))
  THEN RAISE EXCEPTION 'PAYROLL_ROLE_UNEXPECTED_WRITE: %',rel.relname; END IF;
 END LOOP;
END $verify$;
COMMIT;
