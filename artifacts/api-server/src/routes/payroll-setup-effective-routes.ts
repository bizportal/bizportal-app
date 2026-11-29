import type {IRouter,Request,Response} from "express";
import {createHash} from "node:crypto";
import {moneyToCents,payrollMonth} from "./payroll-kasbon-automatic";
import type {PayrollDbClient} from "@workspace/db";
import {getPayrollPool,payrollDedicatedEnabled,setPayrollCompanyScope} from "./payroll-db";
import {isDevelopmentEnvironment} from "./dev-auth";
import {loadEffectivePayrollSetupPreview} from "./payroll-setup-effective-read";
import {payrollDevReaderSafeReason,payrollDevReaderTransport} from "./payroll-dev-reader-safe-error";

type ScopedRequest=Request&{payrollCompanyId?:number;payrollActor?:{role:string};payrollSignedSession?:boolean};
type ApplySetupStatus="signed_session_required"|"role_not_allowed"|"feature_disabled"|"configuration_incomplete"|"draft_not_clean"|"ready";
const allowed=(role?:string)=>["admin","owner","super_admin"].includes(role?.toLowerCase()??"");
export type PayrollPreviewAvailability =
  "ready" | "dev_only" | "role_not_allowed" |
  "dedicated_reader_not_configured" | "dedicated_reader_config_invalid";

/**
 * Public status code only. Never include the database URL, username,
 * connection error text, or other secret-bearing configuration in API output.
 */
export function payrollPreviewAvailability(role?:string):PayrollPreviewAvailability{
  if(!isDevelopmentEnvironment())return "dev_only";
  if(!allowed(role))return "role_not_allowed";
  try{
    return payrollDedicatedEnabled()?"ready":"dedicated_reader_not_configured";
  }catch{
    return "dedicated_reader_config_invalid";
  }
}
function dedicatedReady():boolean{
  return payrollPreviewAvailability("super_admin")==="ready";
}
export function canPreviewEffectiveSetup(role?:string):boolean{
  return payrollPreviewAvailability(role)==="ready";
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
export function canApplyEffectiveSetup(role?:string):boolean{
  return ["owner","super_admin"].includes(role?.toLowerCase()??"") &&
    dedicatedReady() && process.env.PAYROLL_DEV_SETUP_APPLY_ENABLED==="true";
}
function completeSetup(result:SetupResult):boolean{
  const p=result.preview;
  return p.employeeCount>0 && p.configuredCount===p.employeeCount &&
    p.missingSalaryCount===0 && p.missingDeductionConfigCount===0 && p.invalidCount===0 &&
    p.rows.every(row=>row.issues.length===0 && row.baseSalary!==null && row.allowance!==null &&
      row.gross!==null && row.net!==null && row.totalDeductions!==null &&
      Object.values(row.deductions).every(v=>v!==null) && row.deductions.kasbon_deduction!==null);
}
/** Original apply-setup materialization, ported onto the existing shared projection.
 * Full roster only. No partial writes, no overwrite of legacy Draft items.
 * Same advisory locks as the original plan and approval routes. */
export function registerDevEffectiveSetupApply(router:IRouter):void{
  router.post("/payroll/runs/:id/apply-setup",async(req:ScopedRequest,res:Response):Promise<void>=>{
    res.setHeader("Cache-Control","no-store");
    if(!isDevelopmentEnvironment()){
      res.status(404).json({message:"Penerapan struktur gaji hanya tersedia di DEV."});return;
    }
    if(!["owner","super_admin"].includes(req.payrollActor?.role?.toLowerCase()??"")){
      res.status(403).json({message:"Hanya Owner atau Super Admin boleh menerapkan konfigurasi Payroll."});return;
    }
    if(req.payrollSignedSession!==true){
      res.status(401).json({message:"Penerapan Draft Payroll memerlukan sesi OTP email terverifikasi."});return;
    }
    if(!canApplyEffectiveSetup(req.payrollActor?.role)){
      res.status(501).json({message:"Penerapan Draft Payroll DEV belum diaktifkan."});return;
    }
    const raw=req.params.id,runId=typeof raw==="string"&&/^[1-9][0-9]*$/.test(raw)?Number(raw):NaN;
    const companyId=req.payrollCompanyId;
    const input=req.body;
    if(!Number.isSafeInteger(runId)||runId<1||!Number.isSafeInteger(companyId)||!companyId||companyId<1||
       !input||typeof input!=="object"||Array.isArray(input)||
       Object.keys(input).some(k=>!["expectedDigest","confirm"].includes(k))||
       req.query.sampleEmployeeIds!==undefined||input.confirm!==true||
       typeof input.expectedDigest!=="string"||! /^[0-9a-f]{64}$/.test(input.expectedDigest)){
      res.status(400).json({message:"ID, lingkup, konfirmasi, atau sidik pratinjau tidak valid."});return;
    }
    let client:PayrollDbClient|undefined,started=false;
    try{
      client=await getPayrollPool().connect();
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");started=true;
      await setPayrollCompanyScope(client,companyId);
      const reject=async(status:number,message:string)=>{
        await client!.query("ROLLBACK");started=false;res.status(status).json({message});
      };
      await client.query("SELECT pg_advisory_xact_lock($1::integer,$2::integer)",[companyId,-runId]);
      await client.query("SELECT pg_advisory_xact_lock($1::integer,$2::integer)",[companyId,-100000001]);
      const run=await client.query(`SELECT status,posting_status,approved_at,accounting_entry_id,payment_entry_id
        FROM public.payroll_runs WHERE company_id=$1 AND id=$2`,[companyId,runId]);
      if(run.rowCount!==1){await reject(404,"Draft perusahaan tidak ditemukan.");return;}
      const current=run.rows[0];
      if(current.status!=="draft"||current.posting_status!=="pending"||current.approved_at!==null||
        current.accounting_entry_id!==null||current.payment_entry_id!==null){
        await reject(409,"Periode bukan Draft bersih.");return;
      }
      const result=await loadEffectivePayrollSetupPreview((sql,args)=>client!.query(sql,args),companyId,runId);
      if(result.kind!=="ok"){await reject(409,"Periode Payroll berubah.");return;}
      if(payrollSetupConfigurationDigest(result)!==input.expectedDigest){
        await reject(409,"Konfigurasi berubah. Muat ulang pratinjau sebelum menerapkan.");return;
      }
      if(!completeSetup(result)){
        await reject(409,"Konfigurasi gaji, potongan, atau kasbon belum lengkap dan valid.");return;
      }
      const existing=await client.query("SELECT id FROM public.payroll_items WHERE run_id=$1 LIMIT 1",[runId]);
      const held=await client.query("SELECT id FROM public.payroll_kasbon_auto_reservations WHERE company_id=$1 AND run_id=$2 LIMIT 1",[companyId,runId]);
      // Never mix verified configuration with previously generated or edited amounts.
      if(existing.rowCount||held.rowCount){await reject(409,"Draft sudah memiliki item atau reservasi. Tidak ada data ditimpa.");return;}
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
      await client.query("COMMIT");started=false;
      res.json({companyId,runId,added,reserved,skipped:0,appliedToDraft:true,approved:false,posted:false,paid:false,
        settledKasbon:false,readyForPayment:false,
        message:"Konfigurasi diterapkan ke Draft kosong. Kasbon hanya direservasi; saldo belum berubah."});
    }catch(error){
      if(started&&client)try{await client.query("ROLLBACK");}catch{}
      req.log?.error?.({companyId,runId,reason:payrollDevReaderSafeReason(error)},"Payroll DEV setup apply failed");
      res.status(503).json({message:"Penerapan Draft gagal; seluruh perubahan dibatalkan."});
    }finally{client?.release();}
  });
}

/** Mounted only behind the existing authenticated Payroll company scope.
 * No shared-pool fallback, no PROD or sample roster. GET is always read-only. */
export function registerEffectiveSetupPreviewRoutes(router:IRouter):void{
  registerDevEffectiveSetupApply(router);
  router.get("/payroll/runs/:id/setup-preview",async(req:ScopedRequest,res:Response):Promise<void>=>{
    res.setHeader("Cache-Control","no-store");
    if(!isDevelopmentEnvironment()){
      res.status(404).json({message:"Pratinjau konfigurasi ini hanya tersedia di DEV."});return;
    }
    if(!allowed(req.payrollActor?.role)){
      res.status(403).json({message:"Akses pratinjau gaji ditolak."});return;
    }
    if(!dedicatedReady()){
      res.status(503).json({message:"Pratinjau memerlukan koneksi Payroll DEV khusus."});return;
    }
    const raw=req.params.id,runId=typeof raw==="string"&&/^[1-9][0-9]*$/.test(raw)?Number(raw):NaN;
    const companyId=req.payrollCompanyId;
    if(!Number.isSafeInteger(runId)||runId<1||!Number.isSafeInteger(companyId)||!companyId||companyId<1||
       req.query.sampleEmployeeIds!==undefined){
      res.status(400).json({message:"Periode atau lingkup perusahaan tidak valid."});return;
    }
    let client:PayrollDbClient|undefined,started=false;
    let stage:"reader_connect"|"begin_read_only"|"company_scope"|"read_preview"|"commit"="reader_connect";
    try{
      client=await getPayrollPool().connect();
      stage="begin_read_only";
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");started=true;
      stage="company_scope";
      await setPayrollCompanyScope(client,companyId);
      stage="read_preview";
      const result=await loadEffectivePayrollSetupPreview((sql,args)=>client!.query(sql,args),companyId,runId);
      // Keep the read-only preview available, but report why the signed write
      // is unavailable. Never offer Draft materialization to a legacy DEV session.
      let applySetupStatus:ApplySetupStatus=req.payrollSignedSession!==true?"signed_session_required":
        !["owner","super_admin"].includes(req.payrollActor?.role?.toLowerCase()??"")?"role_not_allowed":
        !canApplyEffectiveSetup(req.payrollActor?.role)?"feature_disabled":"configuration_incomplete";
      if(result.kind==="ok"&&applySetupStatus==="configuration_incomplete"&&completeSetup(result)){
        const run=await client.query(`SELECT id FROM public.payroll_runs WHERE company_id=$1 AND id=$2
          AND status='draft' AND posting_status='pending' AND approved_at IS NULL
          AND accounting_entry_id IS NULL AND payment_entry_id IS NULL`,[companyId,runId]);
        const items=await client.query("SELECT id FROM public.payroll_items WHERE run_id=$1 LIMIT 1",[runId]);
        const held=await client.query("SELECT id FROM public.payroll_kasbon_auto_reservations WHERE company_id=$1 AND run_id=$2 LIMIT 1",[companyId,runId]);
        applySetupStatus=run.rowCount===1&&!items.rowCount&&!held.rowCount?"ready":"draft_not_clean";
      }
      stage="commit";
      await client.query("COMMIT");started=false;
      if(result.kind==="missing"){
        res.status(404).json({message:"Periode bukan milik perusahaan aktif."});return;
      }
      if(result.kind==="not_draft"){
        res.status(409).json({message:"Pratinjau konfigurasi hanya tersedia pada periode Draft."});return;
      }
      res.json({...result.preview,digest:payrollSetupConfigurationDigest(result),applySetupStatus,canApplySetup:applySetupStatus==="ready"});
    }catch(error){
      if(started&&client)try{await client.query("ROLLBACK");}catch{}
      const previewFailureReason=payrollDevReaderSafeReason(error);
      const previewReaderTransport=payrollDevReaderTransport(process.env.PAYROLL_DATABASE_URL_DEV);
      // Never log the original driver exception or the configured connection string.
      req.log?.error?.({companyId,runId,stage,previewFailureReason,previewReaderTransport},"Payroll DEV effective setup preview failed");
      res.status(503).json({message:"Pratinjau tidak dapat dihitung. Tidak ada data yang diubah.",
        previewFailureStage:stage,previewFailureReason,previewReaderTransport});
    }finally{client?.release();}
  });
}
