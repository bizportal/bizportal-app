-- Disposable fixture only. Exact three invoker journal guards from CST-PROD.
-- No live trigger replacement, DDL, or data change. 2026-12-02.
BEGIN;
DO $$ BEGIN
 IF current_database()<>'payroll_ci' OR current_user<>'postgres.xssrfshdrtdfupgqwfdw'
 OR NOT EXISTS(SELECT 1 FROM public.chart_of_accounts WHERE id=10 AND code='SYNTH-10')
 THEN RAISE EXCEPTION 'PAYROLL_PROD_GUARD_DISPOSABLE_REQUIRED'; END IF;
END $$;
-- Add production columns not represented by the original Drizzle fixture.
ALTER TABLE public.accounting_entries ADD COLUMN ledger_source_type text,
 ADD COLUMN ledger_source_id integer, ADD COLUMN governance_flags jsonb;
-- Captured definition md5: 7b7ff9657b8d283e4f06d1fba0779353
CREATE OR REPLACE FUNCTION public.ae_immutability_fn()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
    DECLARE
      v_is_closed BOOLEAN;
      v_override  BOOLEAN;
    BEGIN
      -- Izinkan repair/cancellation: posted → draft dengan cancel_reason + cancelled_at
      -- Konsisten dengan fn_block_posted_entry_update (financeGovernanceMigration).
      IF OLD.status = 'posted' AND NEW.status = 'draft'
         AND NEW.cancel_reason IS NOT NULL AND NEW.cancelled_at IS NOT NULL THEN
        RETURN NEW;
      END IF;

      -- Jika status berubah dari 'posted' ke bukan 'voided' → BLOK
      IF OLD.status = 'posted' AND NEW.status IS DISTINCT FROM OLD.status AND NEW.status <> 'voided' THEN
        RAISE EXCEPTION
          'LEDGER IMMUTABILITY VIOLATION [UPDATE]: Entry #% status=posted TIDAK BISA diubah ke "%" — '
          'hanya perubahan ke "voided" (via reversal) yang diizinkan. '
          'Untuk membatalkan, gunakan voidApprovedJournal() atau POST /api/accounting/payments/:id/void.',
          OLD.id, NEW.status;
      END IF;

      -- Jika data finansial diubah pada entry posted → BLOK
      IF OLD.status = 'posted' AND (
        NEW.total_debit IS DISTINCT FROM OLD.total_debit OR
        NEW.total_credit IS DISTINCT FROM OLD.total_credit OR
        NEW.journal_id IS DISTINCT FROM OLD.journal_id OR
        NEW.date IS DISTINCT FROM OLD.date OR
        NEW.source IS DISTINCT FROM OLD.source OR
        NEW.source_id IS DISTINCT FROM OLD.source_id
      ) THEN
        RAISE EXCEPTION
          'LEDGER IMMUTABILITY VIOLATION [UPDATE]: Financial fields pada posted entry #% TIDAK BISA diubah. '
          'total_debit, total_credit, journal_id, date, source, source_id bersifat IMMUTABLE setelah di-post. '
          'Buat reversal entry untuk koreksi.',
          OLD.id;
      END IF;

      -- ── P0 hardening: draft→posted transition juga wajib lolos period lock ──
      -- postEntry() insert entry sebagai 'draft' dulu baru UPDATE ke 'posted'
      -- (untuk satisfy trg_block_lines_mutation). ae_period_lock_insert_guard
      -- hanya menangkap INSERT langsung dengan status='posted'; transisi
      -- draft→posted lewat UPDATE harus dicek di sini juga.
      IF OLD.status = 'draft' AND NEW.status = 'posted'
         AND NEW.company_id IS NOT NULL AND NEW.date IS NOT NULL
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
            'LEDGER PERIOD LOCK VIOLATION [UPDATE draft→posted]: Entry #% tidak bisa diposting ke '
            'periode %-% yang sudah DITUTUP (company_id=%, source=%).',
            OLD.id, EXTRACT(YEAR FROM NEW.date), EXTRACT(MONTH FROM NEW.date), NEW.company_id, NEW.source;
        END IF;
      END IF;

      -- ── P2 hardening: tag/audit metadata columns immutable setelah di-set ────
      -- Sebelumnya kolom ini (ledger_source_type, ledger_source_id, checksum_hash,
      -- previous_entry_id) BOLEH diubah kapan saja karena dianggap "metadata".
      -- Ini adalah celah: seseorang bisa re-tag source sebuah entry posted tanpa
      -- jejak audit. Pola pakai yang sah (tagJournalEntry/checksum computation)
      -- selalu men-set dari NULL → nilai, sesaat setelah INSERT selesai. Maka:
      -- set pertama (OLD IS NULL) tetap diizinkan, tapi begitu terisi, TIDAK
      -- BISA diubah lagi oleh siapapun/apapun.
      IF OLD.ledger_source_type IS NOT NULL AND NEW.ledger_source_type IS DISTINCT FROM OLD.ledger_source_type THEN
        RAISE EXCEPTION 'LEDGER IMMUTABILITY VIOLATION [UPDATE]: ledger_source_type entry #% sudah di-set ("%") dan TIDAK BISA diubah lagi ke "%".',
          OLD.id, OLD.ledger_source_type, NEW.ledger_source_type;
      END IF;
      IF OLD.ledger_source_id IS NOT NULL AND NEW.ledger_source_id IS DISTINCT FROM OLD.ledger_source_id THEN
        RAISE EXCEPTION 'LEDGER IMMUTABILITY VIOLATION [UPDATE]: ledger_source_id entry #% sudah di-set dan TIDAK BISA diubah lagi.', OLD.id;
      END IF;
      IF OLD.checksum_hash IS NOT NULL AND NEW.checksum_hash IS DISTINCT FROM OLD.checksum_hash THEN
        RAISE EXCEPTION 'LEDGER IMMUTABILITY VIOLATION [UPDATE]: checksum_hash entry #% sudah di-set dan TIDAK BISA diubah lagi.', OLD.id;
      END IF;
      IF OLD.previous_entry_id IS NOT NULL AND NEW.previous_entry_id IS DISTINCT FROM OLD.previous_entry_id THEN
        RAISE EXCEPTION 'LEDGER IMMUTABILITY VIOLATION [UPDATE]: previous_entry_id entry #% sudah di-set dan TIDAK BISA diubah lagi.', OLD.id;
      END IF;

      RETURN NEW;
    END;
    $function$;
CREATE TRIGGER ae_immutability BEFORE UPDATE ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION ae_immutability_fn();

-- Captured definition md5: f3fcfff2c0344cd74e32da9d966de3fd
CREATE OR REPLACE FUNCTION public.fn_block_posted_entry_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'sport_center', 'ai_platform', 'pg_temp'
AS $function$
    BEGIN
      IF OLD.status = 'posted' THEN
        IF NEW.status = 'draft' AND NEW.cancel_reason IS NOT NULL AND NEW.cancelled_at IS NOT NULL THEN
          RETURN NEW;
        END IF;
        IF NEW.status = 'voided'
           AND NEW.void_entry_id IS NOT NULL
           AND NEW.total_debit  IS NOT DISTINCT FROM OLD.total_debit
           AND NEW.total_credit IS NOT DISTINCT FROM OLD.total_credit
           AND NEW.journal_id   IS NOT DISTINCT FROM OLD.journal_id
           AND NEW.date         IS NOT DISTINCT FROM OLD.date
           AND NEW.source       IS NOT DISTINCT FROM OLD.source
           AND NEW.source_id    IS NOT DISTINCT FROM OLD.source_id
        THEN
          RETURN NEW;
        END IF;
        IF NEW.status IS NOT DISTINCT FROM OLD.status
          AND NEW.total_debit  IS NOT DISTINCT FROM OLD.total_debit
          AND NEW.total_credit IS NOT DISTINCT FROM OLD.total_credit
          AND NEW.journal_id   IS NOT DISTINCT FROM OLD.journal_id
          AND NEW.date         IS NOT DISTINCT FROM OLD.date
          AND NEW.source       IS NOT DISTINCT FROM OLD.source
          AND NEW.source_id    IS NOT DISTINCT FROM OLD.source_id
        THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'IMMUTABILITY_VIOLATION: Cannot modify a posted journal entry (id=%). Posted entries are immutable. Use a reversal entry.', OLD.id;
      END IF;
      RETURN NEW;
    END;
    $function$;
CREATE TRIGGER trg_block_posted_update BEFORE UPDATE ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION fn_block_posted_entry_update();

-- Captured definition md5: 7297355e1f552eb93fc8d9a1e69c3f90
CREATE OR REPLACE FUNCTION public.fn_block_unreviewed_correction_post()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
begin
  if old.status::text = 'draft'
     and new.status::text in ('approved','posted','pending_approval')
     and coalesce(old.governance_flags->>'finance_review_required','false')='true'
  then
    raise exception
      'FINANCE_REVIEW_REQUIRED: entry % has unresolved tax/document validation and cannot be approved or posted',
      old.entry_number using errcode='P0001';
  end if;
  return new;
end;
$function$;
CREATE TRIGGER trg_block_unreviewed_correction_post BEFORE UPDATE OF status ON public.accounting_entries FOR EACH ROW EXECUTE FUNCTION fn_block_unreviewed_correction_post();
COMMIT;
