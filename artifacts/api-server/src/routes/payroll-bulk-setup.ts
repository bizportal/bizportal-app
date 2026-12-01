import type { IRouter, Request, Response } from "express";
import type { PayrollDbClient } from "@workspace/db";
import { getPayrollPool, setPayrollCompanyScope } from "./payroll-db";
import {canWriteDevPayrollComponents} from "./payroll-standalone-components";
import {isDevelopmentEnvironment} from "./dev-auth";
import {payrollDevReaderSafeReason} from "./payroll-dev-reader-safe-error";
import { validatePayrollBulkInput } from "./payroll-bulk-input";

/**
 * One atomic, DEV-only setup of all active employees in the selected company.
 * It only writes Payroll salary/deduction configuration, never cash advances,
 * payroll items, pay slips, journal entries, bank reconciliation or payments.
 */
type ScopedRequest = Request & {
  payrollCompanyId?: number;
  payrollActor?: { role: string };
  payrollSignedSession?: boolean;
};

export function registerPayrollBulkSetupRoutes(router: IRouter): void {
  router.put("/payroll/setup/complete-batch", async (req: ScopedRequest, res: Response): Promise<void> => {
    res.setHeader("Cache-Control","no-store");
    if(!isDevelopmentEnvironment()){res.status(404).json({message:"Pengisian massal hanya tersedia di DEV."});return;}
    if(req.payrollSignedSession!==true){res.status(401).json({message:"Pengisian massal Payroll memerlukan sesi OTP email terverifikasi."});return;}
    if(!["owner","super_admin"].includes(req.payrollActor?.role?.toLowerCase()??"")){res.status(403).json({message:"Hanya Owner atau Super Admin."});return;}
    if (!canWriteDevPayrollComponents(req.payrollActor?.role)) {
      res.status(501).json({ message: "Pengisian massal Payroll DEV belum aktif." });
      return;
    }
    let parsed: ReturnType<typeof validatePayrollBulkInput>;
    try {
      parsed = validatePayrollBulkInput(req.body);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "FORMULIR_MASSAL_TIDAK_VALID";
      res.status(["POTONGAN_MELEBIHI_GAJI","KASBON_MANUAL_DILARANG"].includes(reason) ? 409 : 400).json({
        message: "Konfigurasi massal ditolak: " + reason + ". Tidak ada data diubah.",
      });
      return;
    }

    const companyId = req.payrollCompanyId;
    if (!Number.isSafeInteger(companyId) || !companyId || companyId < 1) {
      res.status(403).json({ message: "Perusahaan Payroll tidak valid." }); return;
    }
    let client: PayrollDbClient | undefined;
    let started = false;
    try {
      client = await getPayrollPool().connect();
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE"); started = true;
      await setPayrollCompanyScope(client, companyId);
      // The same company lock used by auto-kasbon plan/Draft materialization.
      await client.query("SELECT pg_advisory_xact_lock($1::integer,$2::integer)", [companyId, -100000001]);
      for (const employeeId of parsed.employeeIds) {
        await client.query("SELECT pg_advisory_xact_lock($1::integer,$2::integer)", [companyId, employeeId]);
      }

      // Require a complete roster snapshot. Never accept a guessed or stale
      // list, inactive employee, another company, or a silent subset of staff.
      const active = await client.query(
        `SELECT id FROM public.employees
          WHERE company_id=$1 AND status='active' AND deleted_at IS NULL
          ORDER BY id`, [companyId],
      );
      const actual = active.rows.map(r => Number(r.id)).sort((a,b) => a-b);
      if (actual.length !== parsed.employeeIds.length ||
          actual.some((id,i) => id !== parsed.employeeIds[i])) {
        await client.query("ROLLBACK"); started = false;
        res.status(409).json({ message: "Daftar karyawan aktif telah berubah. Segarkan sebelum simpan; tidak ada data diubah." });
        return;
      }

      // Bulk import is create-only at the chosen effective date. Editing
      // existing rows remains available in the individual setup interface.
      const existing = await client.query(`
        SELECT
          (SELECT COUNT(*) FROM public.payroll_salary_profiles
           WHERE company_id=$1 AND effective_from=$2::date
             AND employee_id=ANY($3::integer[])) AS salaries,
          (SELECT COUNT(*) FROM public.payroll_deduction_settings
           WHERE company_id=$1 AND effective_from=$2::date
             AND employee_id=ANY($3::integer[])) AS deductions
      `, [companyId, parsed.effectiveFrom, parsed.employeeIds]);
      if (Number(existing.rows[0]?.salaries) > 0 || Number(existing.rows[0]?.deductions) > 0) {
        await client.query("ROLLBACK"); started = false;
        res.status(409).json({ message: "Sebagian konfigurasi pada tanggal ini sudah ada. Gunakan edit per karyawan; impor massal tidak menimpa data lama." });
        return;
      }

      for (const row of parsed.rows) {
        await client.query(`
          INSERT INTO public.payroll_salary_profiles
            (company_id,employee_id,effective_from,base_salary,allowance,notes)
          VALUES ($1::bigint,$2::bigint,$3::date,$4::numeric,$5::numeric,$6)
        `, [companyId,row.employeeId,parsed.effectiveFrom,row.baseSalary,row.allowance,row.notes]);
        for (const [code,key] of [
          ["kasbon_deduction","kasbonDeduction"],
          ["bpjs_jht_employee","bpjsJhtEmployee"],
          ["bpjs_kes_employee","bpjsKesEmployee"],
          ["pph21","pph21"],
          ["other_deductions","otherDeductions"],
        ] as const) {
          await client.query(`
            INSERT INTO public.payroll_deduction_settings
              (company_id,employee_id,effective_from,code,amount,notes)
            VALUES ($1::bigint,$2::bigint,$3::date,$4,$5::numeric,$6)
          `, [companyId,row.employeeId,parsed.effectiveFrom,code,row[key],row.notes]);
        }
      }

      // Verify every stored amount and source note in the same transaction.
      const profiles=await client.query(`
        SELECT employee_id,base_salary::text,allowance::text,notes FROM public.payroll_salary_profiles
        WHERE company_id=$1 AND effective_from=$2::date AND employee_id=ANY($3::integer[])
        ORDER BY employee_id
      `,[companyId,parsed.effectiveFrom,parsed.employeeIds]);
      const deductions=await client.query(`
        SELECT employee_id,code,amount::text,notes FROM public.payroll_deduction_settings
        WHERE company_id=$1 AND effective_from=$2::date AND employee_id=ANY($3::integer[])
      `,[companyId,parsed.effectiveFrom,parsed.employeeIds]);
      const codes=[["kasbon_deduction","kasbonDeduction"],["bpjs_jht_employee","bpjsJhtEmployee"],
        ["bpjs_kes_employee","bpjsKesEmployee"],["pph21","pph21"],["other_deductions","otherDeductions"]] as const;
      if(profiles.rows.length!==parsed.rows.length||deductions.rows.length!==parsed.rows.length*5)
        throw Error("BULK_READBACK_COUNT_MISMATCH");
      for(const row of parsed.rows){
        const p=profiles.rows.filter(r=>Number(r.employee_id)===row.employeeId);
        if(p.length!==1||p[0].base_salary!==row.baseSalary||p[0].allowance!==row.allowance||p[0].notes!==row.notes)
          throw Error("BULK_READBACK_AMOUNT_MISMATCH");
        for(const [code,key] of codes){
          const d=deductions.rows.filter(r=>Number(r.employee_id)===row.employeeId&&r.code===code);
          if(d.length!==1||d[0].amount!==row[key]||d[0].notes!==row.notes)throw Error("BULK_READBACK_DEDUCTION_MISMATCH");
        }
      }

      // An authenticated DEV-only dry run executes the exact INSERT and
      // read-back path, then rolls the entire transaction back. It proves
      // the dedicated DB role/RLS can perform the work without retaining
      // any salary or deduction rows in the shared DEV project.
      const dryRun = req.body?.dryRun === true;
      if (dryRun) {
        await client.query("ROLLBACK"); started = false;
      } else {
        await client.query("COMMIT"); started = false;
      }
      res.setHeader("Cache-Control", "no-store");
      res.json({
        companyId, effectiveFrom: parsed.effectiveFrom,
        savedEmployees: parsed.rows.length,
        savedSalaryProfiles: profiles.rows.length,
        savedDeductionSettings: deductions.rows.length,
        exactReadback:true,
        grossSalary: parsed.grossSalary,
        totalDeductions: parsed.totalDeductions,
        netSalary: parsed.netSalary,
        dryRun, persisted: !dryRun,
        appliedToPayroll:false, settledCashAdvance:false,
        posted:false, paid:false,
      });
    } catch (error) {
      if (started && client) { try { await client.query("ROLLBACK"); } catch {} }
      req.log?.error?.({reason:payrollDevReaderSafeReason(error),companyId},"Bulk Payroll compensation save failed");
      res.status(503).json({ message: "Pengisian massal gagal dan seluruh transaksi dibatalkan; periksa data sebelum mengulang." });
    } finally { client?.release(); }
  });
}
