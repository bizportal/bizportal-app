-- Disposable rehearsal only. Additional 11 trigger definitions from actual CST-PROD.
-- Existing six are supplied by dev-ledger-sync.sql and prod-journal-guard-fixture.sql.
-- All 17 are checked against the captured metadata below. No live DDL.
BEGIN;
DO $$ BEGIN
 IF current_database()<>'payroll_ci' OR current_user<>'postgres.xssrfshdrtdfupgqwfdw'
 OR NOT EXISTS(SELECT 1 FROM public.chart_of_accounts WHERE id=10 AND code='SYNTH-10')
 THEN RAISE EXCEPTION 'PAYROLL_PROD_TRIGGER_FIXTURE_ONLY'; END IF;
END $$;
-- Remove only the synthetic DEV rehearsal guard, not a production trigger.
-- PROD has no user trigger on payroll_runs in this captured catalog.
DROP TRIGGER ci_review_guard ON public.payroll_runs;
ALTER TABLE public.accounting_entries
 ALTER COLUMN ledger_source_id TYPE text USING ledger_source_id::text,
 ADD COLUMN source_payment_id bigint;
-- Synthetic dependency projections. No production rows or credentials.
CREATE SCHEMA sport_center;
CREATE TYPE sport_center.payment_provider AS ENUM ('mandiri_direct','paylabs','unknown');
CREATE TABLE sport_center.sport_payments(id integer PRIMARY KEY,company_id integer,payment_method text,payment_provider sport_center.payment_provider,bank_account_id text);
CREATE TABLE public.company_bank_accounts(id integer PRIMARY KEY,company_id integer,account_number text,coa_id integer,is_active boolean);
CREATE TABLE public.vendor_invoices(id integer PRIMARY KEY,company_id integer,journal_entry_id integer,reversal_journal_id integer,reversed_at timestamp without time zone,reversal_note text);
INSERT INTO sport_center.sport_payments VALUES(90001,1,'transfer','unknown','fixture-only');
INSERT INTO public.company_bank_accounts VALUES(90001,1,'fixture-only',10,true);
INSERT INTO public.vendor_invoices(id,company_id,journal_entry_id,reversal_note) VALUES(90001,1,91,'unchanged synthetic invoice');
ALTER TABLE sport_center.sport_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_invoices ENABLE ROW LEVEL SECURITY;
-- Source function MD5: 791b2ba21eedd8ebe7125f6907ec8c81
CREATE OR REPLACE FUNCTION public.ae_insert_guard_fn()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
    BEGIN
      -- Block completely anonymous inserts (no source at all)
      IF NEW.source IS NULL THEN
        RAISE EXCEPTION
          'LEDGER GUARD VIOLATION [INSERT]: accounting_entries.source WAJIB diisi. '
          'Gunakan ledgerGuard.createJournal() atau postEntry() melalui application layer. '
          'Direct SQL insert ke accounting_entries TIDAK DIIZINKAN.';
      END IF;
      -- Warn jika tidak ada actor (created_by_id)
      -- NOTE: NEW.source::text dipakai (bukan enum compare langsung) karena
      -- 'system_boot' BUKAN label valid di enum accounting_entry_source —
      -- compare langsung ke enum akan RAISE ERROR "invalid input value for enum"
      -- untuk SEMUA insert (bukan cuma warning) begitu trigger ini aktif.
      IF NEW.created_by_id IS NULL AND NEW.source::text NOT IN ('manual', 'system_boot', 'closing_entry') THEN
        RAISE WARNING
          'LEDGER GUARD WARNING [INSERT]: accounting_entries #% tidak memiliki created_by_id (source=%). '
          'Semua journal non-manual HARUS memiliki actor yang jelas.',
          NEW.id, NEW.source;
      END IF;
      RETURN NEW;
    END;
    $function$;

-- Source function MD5: eb34326d3637fdaead699a7c7ad24555
CREATE OR REPLACE FUNCTION public.ae_period_lock_insert_guard_fn()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
    DECLARE
      v_is_closed BOOLEAN;
      v_override  BOOLEAN;
    BEGIN
      IF NEW.status = 'posted'
         AND NEW.company_id IS NOT NULL
         AND NEW.date IS NOT NULL
         AND NEW.source NOT IN ('closing_entry', 'reversal', 'bank_reconciliation_void')
      THEN
        SELECT is_closed, override_allowed INTO v_is_closed, v_override
        FROM financial_periods
        WHERE company_id = NEW.company_id
          AND year  = EXTRACT(YEAR  FROM NEW.date)::INT
          AND month = EXTRACT(MONTH FROM NEW.date)::INT
        LIMIT 1;

        IF v_is_closed AND NOT COALESCE(v_override, FALSE) THEN
          RAISE EXCEPTION
            'LEDGER PERIOD LOCK VIOLATION [INSERT]: accounting_entries tidak bisa di-insert '
            'dengan status=posted ke periode %-% yang sudah DITUTUP (company_id=%, source=%). '
            'Buat reversal/adjustment di periode terbuka, atau set override_allowed=true pada '
            'financial_periods jika koreksi ini benar-benar disengaja.',
            EXTRACT(YEAR FROM NEW.date), EXTRACT(MONTH FROM NEW.date), NEW.company_id, NEW.source;
        END IF;
      END IF;
      RETURN NEW;
    END;
    $function$;

-- Source function MD5: 2fc73f5b60308886f0e3c802dfdcda72
CREATE OR REPLACE FUNCTION public.fn_block_posted_entry_delete()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
    BEGIN
      IF OLD.status = 'posted' THEN
        RAISE EXCEPTION 'IMMUTABILITY_VIOLATION: Cannot delete a posted journal entry (id=%). Use reversal.', OLD.id;
      END IF;
      RETURN OLD;
    END;
    $function$;

-- Source function MD5: 5efa07d7c1ac2b94bcc18246bc27d6df
CREATE OR REPLACE FUNCTION public.check_period_locked()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
    DECLARE
      v_month          INTEGER;
      v_year           INTEGER;
      v_company_id     INTEGER;
      v_is_closed      BOOLEAN;
      v_override       BOOLEAN;
    BEGIN
      -- Ambil company_id dan tanggal dari baris baru
      v_company_id := NEW.company_id;

      -- Kolom date bisa bertipe DATE atau TIMESTAMP; cast aman ke DATE dulu
      v_month := EXTRACT(MONTH FROM NEW.date::DATE)::INTEGER;
      v_year  := EXTRACT(YEAR  FROM NEW.date::DATE)::INTEGER;

      -- Skip jika company_id NULL (data lama tanpa company)
      IF v_company_id IS NULL THEN
        RETURN NEW;
      END IF;

      -- Cek apakah periode terkunci
      SELECT is_closed, override_allowed
        INTO v_is_closed, v_override
        FROM financial_periods
       WHERE company_id = v_company_id
         AND month      = v_month
         AND year       = v_year
       LIMIT 1;

      -- Tidak ada row di financial_periods → periode belum didefinisikan → boleh
      IF NOT FOUND THEN
        RETURN NEW;
      END IF;

      -- Periode ditutup dan tidak ada override → BLOK
      IF v_is_closed AND NOT COALESCE(v_override, FALSE) THEN
        RAISE EXCEPTION 'PERIOD_LOCKED: Periode %/% untuk company_id % sudah ditutup dan tidak dapat diubah.',
          v_month, v_year, v_company_id
          USING ERRCODE = 'P0001';
      END IF;

      RETURN NEW;
    END;
    $function$;

-- Source function MD5: 8f54706d05a0749d4cf93e547a230e4a
CREATE OR REPLACE FUNCTION public.sync_vendor_invoice_reversal_tracking()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
begin
  if new.source = 'reversal' and new.previous_entry_id is not null then
    update public.vendor_invoices vi
    set
      reversal_journal_id = new.id,
      reversed_at = coalesce(new.created_at, now()),
      reversal_note = new.description
    where vi.journal_entry_id = new.previous_entry_id;
  end if;

  return new;
end;
$function$;

-- Source function MD5: 2f47cca18e399792f6c4c9604cb63236
CREATE OR REPLACE FUNCTION public.fn_validate_entry_company_id()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
DECLARE
  v_journal_company_id integer;
BEGIN
  IF NEW.journal_id IS NULL OR NEW.company_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT company_id INTO v_journal_company_id
  FROM accounting_journals WHERE id = NEW.journal_id;

  IF v_journal_company_id IS NOT NULL AND v_journal_company_id != NEW.company_id THEN
    RAISE EXCEPTION 'accounting_entries.company_id (%) tidak cocok dengan accounting_journals.company_id (%) untuk journal_id %',
      NEW.company_id, v_journal_company_id, NEW.journal_id;
  END IF;

  RETURN NEW;
END;
$function$;

-- Source function MD5: af0c27e9cac19aedd04db18ea28c4eed
CREATE OR REPLACE FUNCTION public.fn_block_posted_lines_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
    DECLARE
      entry_status TEXT;
    BEGIN
      SELECT status INTO entry_status
      FROM accounting_entries
      WHERE id = COALESCE(NEW.entry_id, OLD.entry_id);

      IF entry_status = 'posted' THEN
        RAISE EXCEPTION 'IMMUTABILITY_VIOLATION: Cannot mutate lines of a posted journal entry. Use reversal.';
      END IF;
      RETURN COALESCE(NEW, OLD);
    END;
    $function$;

-- Source function MD5: 38a026c34bc50f660e6de72e2a06a590
CREATE OR REPLACE FUNCTION public.normalize_sport_center_direct_bank_receipt_line()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'sport_center'
AS $function$
DECLARE
  v_entry_source text;
  v_entry_company_id integer;
  v_entry_total_debit numeric;
  v_entry_payment_method text;
  v_entry_payment_provider text;
  v_entry_source_payment_id bigint;
  v_entry_source_id integer;
  v_payment_method text;
  v_payment_provider text;
  v_external_bank_account_id text;
  v_expected_coa_id integer;
  v_mapping_count integer;
BEGIN
  IF COALESCE(NEW.debit,0) <= 0 OR COALESCE(NEW.credit,0) <> 0 THEN
    RETURN NEW;
  END IF;

  SELECT ae.source::text,
         ae.company_id,
         ae.total_debit,
         ae.payment_method,
         ae.payment_provider,
         ae.source_payment_id,
         ae.source_id
    INTO v_entry_source,
         v_entry_company_id,
         v_entry_total_debit,
         v_entry_payment_method,
         v_entry_payment_provider,
         v_entry_source_payment_id,
         v_entry_source_id
    FROM public.accounting_entries ae
   WHERE ae.id = NEW.entry_id;

  IF NOT FOUND OR v_entry_source <> 'sport_center_payment' THEN
    RETURN NEW;
  END IF;

  IF v_entry_total_debit IS NULL
     OR ABS(COALESCE(NEW.debit,0)::numeric - v_entry_total_debit::numeric) > 0.01 THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(NULLIF(BTRIM(v_entry_payment_method), ''), sp.payment_method::text),
         COALESCE(NULLIF(BTRIM(v_entry_payment_provider), ''), sp.payment_provider::text),
         NULLIF(BTRIM(sp.bank_account_id::text), '')
    INTO v_payment_method,
         v_payment_provider,
         v_external_bank_account_id
    FROM sport_center.sport_payments sp
   WHERE sp.id = COALESCE(v_entry_source_payment_id::integer, v_entry_source_id)
     AND COALESCE(sp.company_id,1) = COALESCE(v_entry_company_id,1)
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF LOWER(COALESCE(v_payment_method,'')) NOT LIKE '%transfer%'
     OR LOWER(COALESCE(v_payment_provider,'')) NOT IN ('','unknown','manual') THEN
    RETURN NEW;
  END IF;

  IF v_external_bank_account_id IS NULL THEN
    RAISE EXCEPTION
      'SPORT_CENTER_DIRECT_BANK_ACCOUNT_UNRESOLVED: entry=% payment=% has no bank_account_id',
      NEW.entry_id, COALESCE(v_entry_source_payment_id::integer, v_entry_source_id)
      USING ERRCODE = 'P0001';
  END IF;

  SELECT COUNT(*)::integer, MIN(cba.coa_id)
    INTO v_mapping_count, v_expected_coa_id
    FROM public.company_bank_accounts cba
    JOIN public.chart_of_accounts coa ON coa.id = cba.coa_id
   WHERE cba.company_id = COALESCE(v_entry_company_id,1)
     AND cba.account_number::text = v_external_bank_account_id
     AND COALESCE(cba.is_active,true) = true
     AND COALESCE(coa.is_active,true) = true
     AND COALESCE(coa.is_header,false) = false
     AND COALESCE(coa.is_postable,true) = true;

  IF v_mapping_count <> 1 OR v_expected_coa_id IS NULL THEN
    RAISE EXCEPTION
      'SPORT_CENTER_DIRECT_BANK_COA_UNRESOLVED: entry=% payment=% bank=% matches=%',
      NEW.entry_id,
      COALESCE(v_entry_source_payment_id::integer, v_entry_source_id),
      v_external_bank_account_id,
      v_mapping_count
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.account_id IS DISTINCT FROM v_expected_coa_id THEN
    NEW.account_id := v_expected_coa_id;

    UPDATE public.accounting_entries
       SET bank_account_id = COALESCE(bank_account_id, v_external_bank_account_id),
           governance_flags = COALESCE(governance_flags,'{}'::jsonb)
             || jsonb_build_object(
                  'sport_center_bank_coa_normalized', true,
                  'sport_center_bank_coa_normalized_at', now(),
                  'sport_center_bank_coa_expected_id', v_expected_coa_id
                )
     WHERE id = NEW.entry_id;
  END IF;

  RETURN NEW;
END;
$function$;

-- Source function MD5: 5dcc3a4c7b34cc6c0b07c7542c812f09
CREATE OR REPLACE FUNCTION public.payroll_prod_validate_kasbon_reservation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
 SET row_security TO 'off'
AS $function$
DECLARE
  v_remaining NUMERIC(18,2);
  v_kasbon_deduction NUMERIC(18,2);
  v_month INTEGER;
  v_year INTEGER;
  v_existing NUMERIC(18,2);
  v_existing_advance INTEGER;
BEGIN
  IF NEW.company_id IS DISTINCT FROM
      NULLIF(current_setting('app.payroll_company_id',true),'')::integer THEN
    RAISE EXCEPTION 'PAYROLL_KASBON_COMPANY_SCOPE_MISMATCH'
      USING ERRCODE='42501';
  END IF;

  SELECT a.remaining_amount
    INTO v_remaining
    FROM public.cash_advances a
   WHERE a.id=NEW.advance_id
     AND a.company_id=NEW.company_id
     AND a.employee_id=NEW.employee_id
     AND a.type='kasbon'
     AND COALESCE(a.currency,'IDR')='IDR'
     AND a.status NOT IN ('draft','repaid','void','rejected','cancelled')
     AND a.lifecycle_status IN ('outstanding','partially_settled','disbursed')
     AND a.approved_at IS NOT NULL
     AND NULLIF(btrim(a.approved_by),'') IS NOT NULL
     AND a.disbursed_at IS NOT NULL
     AND NULLIF(btrim(a.disbursed_by),'') IS NOT NULL
     AND a.accounting_entry_id IS NOT NULL
     AND lower(COALESCE(a.posting_status,''))='posted'
     AND a.voided_at IS NULL
   FOR UPDATE;
  IF NOT FOUND OR v_remaining IS DISTINCT FROM NEW.balance_at_preparation
      OR NEW.amount > v_remaining THEN
    RAISE EXCEPTION 'PAYROLL_KASBON_SOURCE_NOT_CURRENT_AND_VERIFIED'
      USING ERRCODE='42501';
  END IF;

  -- Serialize preparations for this same cash advance. A settled/confirmed
  -- prior installment is historical and may be followed by the next month.
  SELECT count(*)::integer
    INTO v_existing_advance
    FROM public.payroll_kasbon_auto_reservations r
   WHERE r.company_id=NEW.company_id
     AND r.advance_id=NEW.advance_id
     AND r.state='prepared';
  IF v_existing_advance > 0 THEN
    RAISE EXCEPTION 'PAYROLL_KASBON_ADVANCE_ALREADY_RESERVED'
      USING ERRCODE='42501';
  END IF;

  SELECT r.month,r.year
    INTO v_month,v_year
    FROM public.payroll_runs r
   WHERE r.id=NEW.run_id
     AND r.company_id=NEW.company_id
     AND r.status='draft'
   FOR SHARE;
  IF NOT FOUND OR NEW.period IS DISTINCT FROM make_date(v_year,v_month,1) THEN
    RAISE EXCEPTION 'PAYROLL_KASBON_RESERVATION_PERIOD_MISMATCH'
      USING ERRCODE='42501';
  END IF;

  -- Serialize competing reservations for the same Payroll item.
  SELECT i.kasbon_deduction
    INTO v_kasbon_deduction
    FROM public.payroll_items i
   WHERE i.id=NEW.payroll_item_id
     AND i.run_id=NEW.run_id
     AND i.employee_id=NEW.employee_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYROLL_KASBON_ITEM_SCOPE_MISMATCH'
      USING ERRCODE='42501';
  END IF;

  SELECT COALESCE(sum(r.amount),0)
    INTO v_existing
    FROM public.payroll_kasbon_auto_reservations r
   WHERE r.company_id=NEW.company_id
     AND r.payroll_item_id=NEW.payroll_item_id
     AND r.state IN ('prepared','confirmed');
  IF v_existing + NEW.amount > v_kasbon_deduction THEN
    RAISE EXCEPTION 'PAYROLL_KASBON_RESERVATION_EXCEEDS_ITEM_DEDUCTION'
      USING ERRCODE='42501';
  END IF;

  RETURN NEW;
END
$function$;
CREATE TRIGGER ae_insert_guard BEFORE INSERT ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION ae_insert_guard_fn();
CREATE TRIGGER ae_period_lock_insert_guard BEFORE INSERT ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION ae_period_lock_insert_guard_fn();
CREATE TRIGGER trg_block_posted_delete BEFORE DELETE ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION fn_block_posted_entry_delete();
CREATE TRIGGER trg_check_period_locked_entries BEFORE INSERT OR UPDATE OF date, company_id ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION check_period_locked();
CREATE TRIGGER trg_sync_vendor_invoice_reversal_tracking AFTER INSERT ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION sync_vendor_invoice_reversal_tracking();
CREATE TRIGGER trg_validate_entry_company_id BEFORE INSERT OR UPDATE OF company_id, journal_id ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION fn_validate_entry_company_id();
CREATE TRIGGER trg_block_lines_delete BEFORE DELETE ON public.accounting_entry_lines FOR EACH ROW EXECUTE FUNCTION fn_block_posted_lines_mutation();
CREATE TRIGGER trg_block_lines_mutation BEFORE INSERT OR DELETE OR UPDATE ON public.accounting_entry_lines FOR EACH ROW EXECUTE FUNCTION fn_block_posted_lines_mutation();
CREATE TRIGGER trg_block_lines_update BEFORE UPDATE ON public.accounting_entry_lines FOR EACH ROW EXECUTE FUNCTION fn_block_posted_lines_mutation();
CREATE TRIGGER trg_sc_payment_bank_coa_normalize BEFORE INSERT ON public.accounting_entry_lines FOR EACH ROW EXECUTE FUNCTION normalize_sport_center_direct_bank_receipt_line();
CREATE TRIGGER payroll_prod_validate_kasbon_reservation BEFORE INSERT ON public.payroll_kasbon_auto_reservations FOR EACH ROW EXECUTE FUNCTION payroll_prod_validate_kasbon_reservation();
-- Compare exact captured definitions, including trigger targets and events.
DO $verify$
DECLARE observed integer;
BEGIN
 SELECT count(*) INTO observed
 FROM (VALUES
 ('accounting_entries','ae_immutability','ae_immutability_fn','7b7ff9657b8d283e4f06d1fba0779353','CREATE TRIGGER ae_immutability BEFORE UPDATE ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION ae_immutability_fn()'),
 ('accounting_entries','ae_insert_guard','ae_insert_guard_fn','791b2ba21eedd8ebe7125f6907ec8c81','CREATE TRIGGER ae_insert_guard BEFORE INSERT ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION ae_insert_guard_fn()'),
 ('accounting_entries','ae_period_lock_insert_guard','ae_period_lock_insert_guard_fn','eb34326d3637fdaead699a7c7ad24555','CREATE TRIGGER ae_period_lock_insert_guard BEFORE INSERT ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION ae_period_lock_insert_guard_fn()'),
 ('accounting_entries','trg_block_posted_delete','fn_block_posted_entry_delete','2fc73f5b60308886f0e3c802dfdcda72','CREATE TRIGGER trg_block_posted_delete BEFORE DELETE ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION fn_block_posted_entry_delete()'),
 ('accounting_entries','trg_block_posted_update','fn_block_posted_entry_update','f3fcfff2c0344cd74e32da9d966de3fd','CREATE TRIGGER trg_block_posted_update BEFORE UPDATE ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION fn_block_posted_entry_update()'),
 ('accounting_entries','trg_block_unreviewed_correction_post','fn_block_unreviewed_correction_post','7297355e1f552eb93fc8d9a1e69c3f90','CREATE TRIGGER trg_block_unreviewed_correction_post BEFORE UPDATE OF status ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION fn_block_unreviewed_correction_post()'),
 ('accounting_entries','trg_check_period_locked_entries','check_period_locked','5efa07d7c1ac2b94bcc18246bc27d6df','CREATE TRIGGER trg_check_period_locked_entries BEFORE INSERT OR UPDATE OF date, company_id ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION check_period_locked()'),
 ('accounting_entries','trg_sync_vendor_invoice_reversal_tracking','sync_vendor_invoice_reversal_tracking','8f54706d05a0749d4cf93e547a230e4a','CREATE TRIGGER trg_sync_vendor_invoice_reversal_tracking AFTER INSERT ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION sync_vendor_invoice_reversal_tracking()'),
 ('accounting_entries','trg_validate_entry_company_id','fn_validate_entry_company_id','2f47cca18e399792f6c4c9604cb63236','CREATE TRIGGER trg_validate_entry_company_id BEFORE INSERT OR UPDATE OF company_id, journal_id ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION fn_validate_entry_company_id()'),
 ('accounting_entry_lines','trg_block_lines_delete','fn_block_posted_lines_mutation','af0c27e9cac19aedd04db18ea28c4eed','CREATE TRIGGER trg_block_lines_delete BEFORE DELETE ON public.accounting_entry_lines FOR EACH ROW EXECUTE FUNCTION fn_block_posted_lines_mutation()'),
 ('accounting_entry_lines','trg_block_lines_mutation','fn_block_posted_lines_mutation','af0c27e9cac19aedd04db18ea28c4eed','CREATE TRIGGER trg_block_lines_mutation BEFORE INSERT OR DELETE OR UPDATE ON public.accounting_entry_lines FOR EACH ROW EXECUTE FUNCTION fn_block_posted_lines_mutation()'),
 ('accounting_entry_lines','trg_block_lines_update','fn_block_posted_lines_mutation','af0c27e9cac19aedd04db18ea28c4eed','CREATE TRIGGER trg_block_lines_update BEFORE UPDATE ON public.accounting_entry_lines FOR EACH ROW EXECUTE FUNCTION fn_block_posted_lines_mutation()'),
 ('accounting_entry_lines','trg_sc_payment_bank_coa_normalize','normalize_sport_center_direct_bank_receipt_line','38a026c34bc50f660e6de72e2a06a590','CREATE TRIGGER trg_sc_payment_bank_coa_normalize BEFORE INSERT ON public.accounting_entry_lines FOR EACH ROW EXECUTE FUNCTION normalize_sport_center_direct_bank_receipt_line()'),
 ('accounting_entry_lines','trg_sync_entry_line_to_ledger','fn_sync_entry_line_to_ledger','de12fb2b61680f63b35c96235b822d84','CREATE TRIGGER trg_sync_entry_line_to_ledger AFTER INSERT ON public.accounting_entry_lines FOR EACH ROW EXECUTE FUNCTION fn_sync_entry_line_to_ledger()'),
 ('fleet_ledger_entries','trg_fleet_ledger_immutable','fn_fleet_ledger_immutable','4a3c77a9d193cca66b2b6ec9e405bb09','CREATE TRIGGER trg_fleet_ledger_immutable BEFORE DELETE OR UPDATE ON public.fleet_ledger_entries FOR EACH ROW EXECUTE FUNCTION fn_fleet_ledger_immutable()'),
 ('fleet_ledger_entries','trg_ledger_period_lock','fn_ledger_period_lock','23c5d000b6c309986b42638609778876','CREATE TRIGGER trg_ledger_period_lock BEFORE INSERT ON public.fleet_ledger_entries FOR EACH ROW EXECUTE FUNCTION fn_ledger_period_lock()'),
 ('payroll_kasbon_auto_reservations','payroll_prod_validate_kasbon_reservation','payroll_prod_validate_kasbon_reservation','5dcc3a4c7b34cc6c0b07c7542c812f09','CREATE TRIGGER payroll_prod_validate_kasbon_reservation BEFORE INSERT ON public.payroll_kasbon_auto_reservations FOR EACH ROW EXECUTE FUNCTION payroll_prod_validate_kasbon_reservation()')
 ) AS e(table_name,trigger_name,function_name,hash,definition)
 JOIN pg_class c ON c.relname=e.table_name
 JOIN pg_namespace n ON n.oid=c.relnamespace AND n.nspname='public'
 JOIN pg_trigger t ON t.tgrelid=c.oid AND t.tgname=e.trigger_name AND NOT t.tgisinternal
 JOIN pg_proc p ON p.oid=t.tgfoid AND p.proname=e.function_name
 WHERE t.tgenabled='O' AND md5(pg_get_functiondef(p.oid))=e.hash AND pg_get_triggerdef(t.oid)=e.definition;
 IF observed<>17 THEN RAISE EXCEPTION 'PAYROLL_PROD_TRIGGER_PARITY_MISMATCH:%',observed; END IF;
 IF (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('accounting_entries','accounting_entry_lines','fleet_ledger_entries','payroll_kasbon_auto_reservations','payroll_runs','payroll_items','cash_advances','cash_advance_repayments','financial_periods','journal_sequences','ledger_events','financial_outbox_events') AND NOT t.tgisinternal)<>17
 THEN RAISE EXCEPTION 'PAYROLL_PROD_TRIGGER_COUNT_MISMATCH'; END IF;
END $verify$;
COMMIT;
