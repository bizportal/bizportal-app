import {Router,type IRouter,type Request,type Response} from "express";
import {getProductionSession,getProductionPayrollOtpActor,type DevAuthUser} from "./dev-auth";
import {isProdPayrollOtpSession,isPinnedProdPayrollAuthority,PROD_PAYROLL_COMPANY_ID} from "./payroll-prod-otp-policy";
import {PROD_SETTLEMENT_ORIGIN} from "./payroll-prod-settlement-config";
import {getReadyProdPayrollDraftRuntime,prodPayrollDraftConfigured,prodPayrollSetupApplyReady,withProdDraftTransaction} from "./payroll-prod-draft-runtime";
import {createPayrollDraftInTransaction,applyPayrollSetupInTransaction,completeSetup,payrollSetupConfigurationDigest} from "./payroll-draft-core";
import {loadEffectivePayrollSetupPreview} from "./payroll-setup-effective-read";
import {PAYROLL_SUPER_ADMIN_APPROVAL_MARKER} from "./payroll-super-admin-approval-receipt";
import type {PayrollDbClient} from "@workspace/db";

type HttpResult={status:number;body:unknown};
const decision=(status:number,body:unknown,commit=status<400)=>({commit,value:{status,body} as HttpResult});
const error=(status:number,code:string,message:string)=>decision(status,{code,message},false);
const companyId=PROD_PAYROLL_COMPANY_ID;
function positiveId(raw:unknown):number|null{
 if(typeof raw!=="string"||! /^[1-9][0-9]*$/.test(raw))return null;
 const n=Number(raw);return Number.isSafeInteger(n)&&n<=2147483647?n:null;
}
function bodyWithKeys(req:Request,keys:string[]):Record<string,unknown>|null{
 if(!req.is("application/json"))return null;
 const body=req.body as Record<string,unknown>|null;
 return body&&typeof body==="object"&&!Array.isArray(body)&&Object.keys(body).every(k=>keys.includes(k))?body:null;
}
export function prodPayrollDraftActorAllowed(actor:DevAuthUser|null|undefined):boolean{
 return isPinnedProdPayrollAuthority(actor)&&!!actor&&
  (actor.role==="super_admin"||(actor.role==="owner"&&actor.companyId===companyId));
}
export function prodPayrollDraftReady():boolean{
 return getReadyProdPayrollDraftRuntime()!==null;
}

/** Mount only the existing Draft endpoints, never approval, journal, salary
 * component edits, bank or payment actions. Request credentials and company
 * are revalidated before checkout and before any commit.
 * No request-time secret/pool initialization or shared fallback.
 */
export function createProdPayrollDraftRouter():IRouter{
 const router:IRouter=Router();
 if(!prodPayrollDraftConfigured())return router;
 type Action=(req:Request,client:PayrollDbClient)=>Promise<{commit:boolean;value:HttpResult}>;
 function handle(readOnly:boolean,action:Action,apply=false){
  return async(req:Request,res:Response):Promise<void>=>{
   res.setHeader("Cache-Control","no-store");
   try{
    if(!prodPayrollDraftConfigured()){res.status(404).json({code:"NOT_FOUND"});return;}
    const session=getProductionSession(req);
    if(!session||!isProdPayrollOtpSession(session)){
     res.status(401).json({code:"PAYROLL_EMAIL_OTP_REQUIRED",message:"Login OTP email Payroll diperlukan."});return;
    }
    const actor=await getProductionPayrollOtpActor(session);
    if(!actor||!prodPayrollDraftActorAllowed(actor)){
     res.status(403).json({code:"PAYROLL_AUTHORITY_REQUIRED",message:"Akun otorisasi Payroll tidak sesuai."});return;
    }
    const scope=positiveId(req.query.companyId);
    if(!scope||Object.keys(req.query).some(k=>k!=="companyId")){
     res.status(400).json({code:"PAYROLL_SCOPE_INVALID"});return;
    }
    if(scope!==companyId){res.status(403).json({code:"PAYROLL_COMPANY_DENIED"});return;}
    if(req.headers["sec-fetch-site"]==="cross-site"||
       (!readOnly?req.headers.origin!==PROD_SETTLEMENT_ORIGIN:
        req.headers.origin!==undefined&&req.headers.origin!==PROD_SETTLEMENT_ORIGIN)){
     res.status(403).json({code:"PAYROLL_ORIGIN_DENIED"});return;
    }
    if(!readOnly&&!req.is("application/json")){res.status(415).json({code:"JSON_REQUIRED"});return;}
    const binding=getReadyProdPayrollDraftRuntime();
    if(!binding||(apply&&!prodPayrollSetupApplyReady())){
     res.status(503).json({code:"PAYROLL_DRAFT_RUNTIME_NOT_BOUND",message:"Runtime Draft Payroll belum siap."});return;
    }
    const assertActor=async()=>{
     if(!isProdPayrollOtpSession(session)||!prodPayrollDraftActorAllowed(actor)||
        (apply&&!prodPayrollSetupApplyReady()))throw Error("PAYROLL_PROD_DRAFT_AUTHORIZATION_CHANGED");
     const fresh=await getProductionPayrollOtpActor(session);
     if(!fresh||!prodPayrollDraftActorAllowed(fresh)||fresh.id!==actor.id||fresh.role!==actor.role||
        fresh.email!==actor.email||fresh.companyId!==actor.companyId)
      throw Error("PAYROLL_PROD_DRAFT_AUTHORIZATION_CHANGED");
    };
    const result=await withProdDraftTransaction(binding,readOnly,client=>action(req,client),assertActor);
    res.status(result.status).json(result.body);
   }catch{
    req.log?.warn?.({code:"PAYROLL_PROD_DRAFT_UNAVAILABLE"},"PROD Payroll Draft operation failed or unconfirmed");
    res.status(503).json({code:"PAYROLL_PROD_DRAFT_UNAVAILABLE",message:"Operasi Draft belum terkonfirmasi. Periksa status sebelum mencoba kembali."});
   }
  };
 }
 router.post("/payroll/runs",handle(false,async(req,client)=>{
  const body=bodyWithKeys(req,["month","year","notes"]);
  const year=body?.year,month=body?.month,notes=body?.notes;
  if(!body||typeof year!=="number"||!Number.isInteger(year)||year<2020||year>2100||
     typeof month!=="number"||!Number.isInteger(month)||month<1||month>12||
     (notes!==undefined&&(typeof notes!=="string"||notes.length>500||notes.includes(PAYROLL_SUPER_ADMIN_APPROVAL_MARKER))))
   return error(400,"PAYROLL_DRAFT_INPUT_INVALID","Periode atau catatan Draft tidak valid.");
  const created=await createPayrollDraftInTransaction(client,{companyId,year,month,notes});
  if(created.kind==="exists")return error(409,"PAYROLL_DRAFT_EXISTS","Periode Payroll sudah ada.");
  return decision(201,{run:{id:Number(created.row.id),companyId,year,month,status:"draft",postingStatus:"pending",
   approvalType:null,approvedAt:null,integrityError:null}});
 }));
 router.get("/payroll/runs/:id/setup-preview",handle(true,async(req,client)=>{
  const runId=positiveId(req.params.id);
  if(!runId)return error(400,"PAYROLL_RUN_INVALID","ID Payroll tidak valid.");
  const result=await loadEffectivePayrollSetupPreview((sql,args)=>client.query(sql,args),companyId,runId,"production");
  if(result.kind==="missing")return error(404,"PAYROLL_RUN_MISSING","Periode bukan milik perusahaan aktif.");
  if(result.kind!=="ok")return error(409,"PAYROLL_DRAFT_REQUIRED","Pratinjau hanya tersedia pada Draft.");
  let applySetupStatus=prodPayrollSetupApplyReady()?"configuration_incomplete":"feature_disabled";
  if(applySetupStatus==="configuration_incomplete"&&completeSetup(result)){
   const clean=await client.query(`SELECT id FROM public.payroll_runs WHERE company_id=$1 AND id=$2
    AND status='draft' AND posting_status='pending' AND approved_at IS NULL
    AND accounting_entry_id IS NULL AND payment_entry_id IS NULL`,[companyId,runId]);
   const items=await client.query("SELECT id FROM public.payroll_items WHERE run_id=$1 LIMIT 1",[runId]);
   const holds=await client.query("SELECT id FROM public.payroll_kasbon_auto_reservations WHERE company_id=$1 AND run_id=$2 LIMIT 1",[companyId,runId]);
   applySetupStatus=clean.rowCount===1&&!items.rowCount&&!holds.rowCount?"ready":"draft_not_clean";
  }
  return decision(200,{...result.preview,digest:payrollSetupConfigurationDigest(result),applySetupStatus,canApplySetup:applySetupStatus==="ready"});
 }));
 router.post("/payroll/runs/:id/apply-setup",handle(false,async(req,client)=>{
  const runId=positiveId(req.params.id),body=bodyWithKeys(req,["confirm","expectedDigest"]);
  if(!runId||!body||body.confirm!==true||typeof body.expectedDigest!=="string"||!/^[0-9a-f]{64}$/.test(body.expectedDigest))
   return error(400,"PAYROLL_SETUP_INPUT_INVALID","Konfirmasi atau sidik pratinjau tidak valid.");
  const result=await applyPayrollSetupInTransaction(client,{companyId,runId,expectedDigest:body.expectedDigest,profile:"production"});
  if(result.kind==="rejected")return decision(result.status,{message:result.message},false);
  return decision(200,{companyId,runId,added:result.added,reserved:result.reserved,skipped:0,appliedToDraft:true,
   approved:false,posted:false,paid:false,settledKasbon:false,readyForPayment:false,
   message:"Konfigurasi diterapkan ke Draft kosong. Kasbon hanya direservasi; saldo belum berubah."});
 },true));
 return router;
}
