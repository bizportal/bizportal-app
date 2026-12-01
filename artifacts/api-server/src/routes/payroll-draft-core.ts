import { createHash } from "node:crypto";
import type { PayrollDbClient } from "@workspace/db";
import { moneyToCents, payrollMonth } from "./payroll-kasbon-automatic";
import { loadEffectivePayrollSetupPreview,type PayrollSetupProjectionProfile } from "./payroll-setup-effective-read";
import { PAYROLL_SUPER_ADMIN_APPROVAL_MARKER } from "./payroll-super-admin-approval-receipt";

type QueryClient=Pick<PayrollDbClient,"query">;
function requireScope(companyId:number,runId?:number){
  if(!Number.isSafeInteger(companyId)||companyId<1||companyId>2147483647||
     (runId!==undefined&&(!Number.isSafeInteger(runId)||runId<1||runId>2147483647)))
    throw Error("INVALID_PAYROLL_DRAFT_SCOPE");
}

/** Internal transaction core only. Caller MUST own an authenticated,
 * company-scoped transaction and enforce the environment/credential gate.
 * No connection creation, role/permission changes, commit or rollback here.
 * This module does not activate or expose any new production route. */
export async function createPayrollDraftInTransaction(client:QueryClient,input:{
  companyId:number;year:number;month:number;notes?:string;
}){
  const {companyId,year,month,notes}=input;
  requireScope(companyId);
  if(!Number.isInteger(year)||year<2020||year>2100||!Number.isInteger(month)||month<1||month>12||
     (notes!==undefined&&(typeof notes!=="string"||notes.length>500||
      notes.includes(PAYROLL_SUPER_ADMIN_APPROVAL_MARKER))))
    throw Error("INVALID_PAYROLL_DRAFT_INPUT");
  await client.query("SELECT pg_advisory_xact_lock($1::integer, $2::integer)",[companyId,year*100+month]);
  const existing=await client.query("SELECT id FROM public.payroll_runs WHERE company_id = $1 AND month = $2 AND year = $3 LIMIT 1",[companyId,month,year]);
  if(existing.rowCount)return {kind:"exists" as const};
  const inserted=await client.query(
    `INSERT INTO public.payroll_runs (company_id, month, year, notes, status)
     VALUES ($1, $2, $3, $4, 'draft')
     RETURNING id, company_id, month, year, status, posting_status, approved_at, accounting_entry_id, payment_entry_id`,
    [companyId,month,year,notes?.trim()||null],
  );
  const row=inserted.rows[0];
  if(inserted.rowCount!==1||!row||!Number.isSafeInteger(Number(row.id))||Number(row.id)<1||
     Number(row.company_id)!==companyId||Number(row.year)!==year||Number(row.month)!==month||
     row.status!=="draft"||row.posting_status!=="pending"||
     row.approved_at!==null||row.accounting_entry_id!==null||row.payment_entry_id!==null)
    throw Error("PAYROLL_DRAFT_READBACK_INVALID");
  return {kind:"created" as const,row};
}

type SetupResult=Extract<Awaited<ReturnType<typeof loadEffectivePayrollSetupPreview>>,{kind:"ok"}>;
export function payrollSetupConfigurationDigest(result:SetupResult):string{
  const {companyId,runId,year,month,effectiveThrough,rows}=result.preview;
  // Attendance is read-only context and must not invalidate an unchanged
  // salary setup. Hash only the values that materialize payroll_items.
  const payrollRows=rows.map(row=>({
    employeeId:row.employeeId,
    employeeName:row.employeeName,
    baseSalary:row.baseSalary,
    allowance:row.allowance,
    gross:row.gross,
    deductions:row.deductions,
    totalDeductions:row.totalDeductions,
    net:row.net,
    issues:row.issues,
  }));
  const allocations=[...result.allocations].sort(([a],[b])=>a-b).map(([id,entries])=>
    [id,[...entries].sort((a,b)=>a.advanceId-b.advanceId)]);
  return createHash("sha256").update(JSON.stringify({companyId,runId,year,month,effectiveThrough,rows:payrollRows,allocations})).digest("hex");
}
export function completeSetup(result:SetupResult):boolean{
  const p=result.preview;
  return p.employeeCount>0 && p.configuredCount===p.employeeCount &&
    p.missingSalaryCount===0 && p.missingDeductionConfigCount===0 && p.invalidCount===0 &&
    p.rows.every(row=>row.issues.length===0 && row.baseSalary!==null && row.allowance!==null &&
      row.gross!==null && row.net!==null && row.totalDeductions!==null &&
      Object.values(row.deductions).every(v=>v!==null) && row.deductions.kasbon_deduction!==null);
}

const rejected=(status:404|409,message:string)=>({kind:"rejected" as const,status,message});

/** Materialize the same canonical effective setup into an empty draft.
 * Must be called inside a verified SERIALIZABLE transaction. Rejection means
 * the caller must rollback; the caller must never commit an exception.
 * Only payroll_items and prepared kasbon reservations are inserted. */
export async function applyPayrollSetupInTransaction(client:QueryClient,input:{
  companyId:number;runId:number;expectedDigest:string;profile?:PayrollSetupProjectionProfile;
}){
  const {companyId,runId,expectedDigest}=input;
  requireScope(companyId,runId);
  if(!/^[0-9a-f]{64}$/.test(expectedDigest))throw Error("INVALID_PAYROLL_SETUP_DIGEST");
  await client.query("SELECT pg_advisory_xact_lock($1::integer,$2::integer)",[companyId,-runId]);
  await client.query("SELECT pg_advisory_xact_lock($1::integer,$2::integer)",[companyId,-100000001]);
  const run=await client.query(`SELECT status,posting_status,approved_at,accounting_entry_id,payment_entry_id
    FROM public.payroll_runs WHERE company_id=$1 AND id=$2`,[companyId,runId]);
  if(run.rowCount!==1)return rejected(404,"Draft perusahaan tidak ditemukan.");
  const current=run.rows[0];
  if(current.status!=="draft"||current.posting_status!=="pending"||current.approved_at!==null||
    current.accounting_entry_id!==null||current.payment_entry_id!==null){
    return rejected(409,"Periode bukan Draft bersih.");
  }
  const result=await loadEffectivePayrollSetupPreview((sql,args)=>client.query(sql,args),companyId,runId,input.profile??"development");
  if(result.kind!=="ok")return rejected(409,"Periode Payroll berubah.");
  if(payrollSetupConfigurationDigest(result)!==expectedDigest){
    return rejected(409,"Konfigurasi berubah. Muat ulang pratinjau sebelum menerapkan.");
  }
  if(!completeSetup(result)){
    return rejected(409,"Konfigurasi gaji, potongan, atau kasbon belum lengkap dan valid.");
  }
  const existing=await client.query("SELECT id FROM public.payroll_items WHERE run_id=$1 LIMIT 1",[runId]);
  const held=await client.query("SELECT id FROM public.payroll_kasbon_auto_reservations WHERE company_id=$1 AND run_id=$2 LIMIT 1",[companyId,runId]);
  // Never mix verified configuration with previously generated or edited amounts.
  if(existing.rowCount||held.rowCount)return rejected(409,"Draft sudah memiliki item atau reservasi. Tidak ada data ditimpa.");
  let added=0,reserved=0;
  const period=payrollMonth(result.preview.year,result.preview.month);
  for(const row of result.preview.rows){
    const allocations=result.allocations.get(row.employeeId)??[];
    if(allocations.reduce((n,a)=>n+moneyToCents(a.amount),0n)!==moneyToCents(row.deductions.kasbon_deduction!))
      throw Error("KASBON_ALLOCATION_TOTAL_MISMATCH");
    const inserted=await client.query(`INSERT INTO public.payroll_items
      (run_id,employee_id,base_salary,allowance,gross_salary,bpjs_jht_employee,bpjs_kes_employee,
       pph21,other_deductions,kasbon_deduction,total_deductions,net_salary)
      SELECT $1::bigint,e.id,$3::numeric,$4::numeric,$5::numeric,$6::numeric,$7::numeric,
             $8::numeric,$9::numeric,$10::numeric,$11::numeric,$12::numeric
      FROM public.employees e JOIN public.payroll_runs r ON r.id=$1 AND r.company_id=$13
      WHERE e.id=$2 AND e.company_id=$13 AND e.status='active' AND e.deleted_at IS NULL
        AND r.status='draft' AND r.posting_status='pending' AND r.approved_at IS NULL
        AND r.accounting_entry_id IS NULL AND r.payment_entry_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM public.payroll_items i WHERE i.run_id=$1 AND i.employee_id=e.id)
      RETURNING id`,[runId,row.employeeId,row.baseSalary,row.allowance,row.gross,
      row.deductions.bpjs_jht_employee,row.deductions.bpjs_kes_employee,row.deductions.pph21,
      row.deductions.other_deductions,row.deductions.kasbon_deduction,row.totalDeductions,row.net,companyId]);
    const itemId=Number(inserted.rows[0]?.id);
    if(inserted.rowCount!==1||!Number.isSafeInteger(itemId)||itemId<1)throw Error("PAYROLL_ITEM_NOT_INSERTED");
    added++;
    for(const allocation of allocations){
      const saved=await client.query(`INSERT INTO public.payroll_kasbon_auto_reservations
        (company_id,employee_id,run_id,payroll_item_id,advance_id,period,amount,balance_at_preparation)
        VALUES ($1,$2,$3,$4,$5,$6::date,$7::numeric,$8::numeric) RETURNING id`,
        [companyId,row.employeeId,runId,itemId,allocation.advanceId,period,allocation.amount,allocation.balance]);
      if(saved.rowCount!==1)throw Error("KASBON_RESERVATION_NOT_SAVED");
      reserved++;
    }
  }
  if(added!==result.preview.employeeCount)throw Error("PAYROLL_ROSTER_NOT_COMPLETE");

  return {kind:"applied" as const,added,reserved};
}
