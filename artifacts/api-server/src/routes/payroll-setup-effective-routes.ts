import type {IRouter,Request,Response} from "express";
import { applyPayrollSetupInTransaction, completeSetup, payrollSetupConfigurationDigest } from "./payroll-draft-core";
export { payrollSetupConfigurationDigest } from "./payroll-draft-core";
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

export function canApplyEffectiveSetup(role?:string):boolean{
  return ["owner","super_admin"].includes(role?.toLowerCase()??"") &&
    dedicatedReady() && process.env.PAYROLL_DEV_SETUP_APPLY_ENABLED==="true";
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
      const applied=await applyPayrollSetupInTransaction(client,{companyId,runId,expectedDigest:input.expectedDigest});
      if(applied.kind==="rejected"){
        await client.query("ROLLBACK");started=false;
        res.status(applied.status).json({message:applied.message});return;
      }
      const {added,reserved}=applied;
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
