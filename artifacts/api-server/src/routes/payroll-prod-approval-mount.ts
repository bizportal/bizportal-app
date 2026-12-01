import { Router,type IRouter,type Request } from "express";
import { getProductionSession,getProductionPayrollOtpActor } from "./dev-auth";
import { isProdPayrollOtpSession,isPinnedProdPayrollAuthority,PROD_PAYROLL_COMPANY_ID } from "./payroll-prod-otp-policy";
import { PROD_SETTLEMENT_ORIGIN } from "./payroll-prod-settlement-config";
import { getReadyProdPayrollApprovalRuntime,prodPayrollApprovalConfigured,setProdApprovalScope,verifyProdApprovalAcl,withProdApprovalRead } from "./payroll-prod-approval-runtime";
import { prodPayrollAccountingReady } from "./payroll-prod-accounting-http";
import { registerPayrollSuperAdminApprovalRoutes,type ScopedRequest } from "./payroll-super-admin-approval";

export function prodPayrollApprovalReady():boolean{
 return prodPayrollApprovalConfigured() && getReadyProdPayrollApprovalRuntime()!==null && prodPayrollAccountingReady();
}
const validId=(raw:unknown)=>typeof raw==="string"&&/^[1-9][0-9]*$/.test(raw)&&
 Number.isSafeInteger(Number(raw))&&Number(raw)<=2147483647;

/** Reuse the canonical single-approval service. Independent, default-closed
 * PROD router authenticates the signed OTP actor itself before any pool use.
 * A request cannot provide a role, scope, connection, or runtime binding. */
export function createProdPayrollApprovalRouter():IRouter{
 const router:IRouter=Router();
 if(!prodPayrollApprovalConfigured())return router;
 type Context={binding:NonNullable<ReturnType<typeof getReadyProdPayrollApprovalRuntime>>;assertCurrent:()=>void};
 const contexts=new WeakMap<Request,Context>();
 const context=(req:ScopedRequest)=>{
  const ctx=contexts.get(req);
  if(!ctx)throw Error("PAYROLL_PROD_APPROVAL_CONTEXT_REQUIRED");
  return ctx;
 };
 router.use(["/payroll/runs/:id/super-admin-approval-preview","/payroll/runs/:id/super-admin-approve"],async(req:ScopedRequest,res,next)=>{
  res.setHeader("Cache-Control","no-store");
  try{
   if(!prodPayrollApprovalConfigured()){res.status(404).json({code:"NOT_FOUND"});return;}
   const session=getProductionSession(req);
   if(!session||!isProdPayrollOtpSession(session)){res.status(401).json({code:"PAYROLL_EMAIL_OTP_REQUIRED"});return;}
   const actor=await getProductionPayrollOtpActor(session);
   if(!actor||!isPinnedProdPayrollAuthority(actor)){res.status(403).json({code:"SUPER_ADMIN_REQUIRED"});return;}
   if(!validId(req.params.id)||!validId(req.query.companyId)||Object.keys(req.query).some(k=>k!=="companyId")){
    res.status(400).json({code:"PAYROLL_SCOPE_INVALID"});return;
   }
   if(Number(req.query.companyId)!==PROD_PAYROLL_COMPANY_ID){res.status(403).json({code:"PAYROLL_COMPANY_DENIED"});return;}
   if(req.headers["sec-fetch-site"]==="cross-site"||
      (req.method==="POST"?req.headers.origin!==PROD_SETTLEMENT_ORIGIN:
       req.headers.origin!==undefined&&req.headers.origin!==PROD_SETTLEMENT_ORIGIN)){
    res.status(403).json({code:"PAYROLL_ORIGIN_DENIED"});return;
   }
   if(req.method==="POST"){
    if(!req.is("application/json")){res.status(415).json({code:"JSON_REQUIRED"});return;}
    const body=req.body as Record<string,unknown>|null;
    if(!body||typeof body!=="object"||Array.isArray(body)||
       Object.keys(body).some(k=>!["confirm","expectedDigest","note"].includes(k))||
       body.confirm!==true||typeof body.expectedDigest!=="string"||!/^[0-9a-f]{64}$/.test(body.expectedDigest)||
       typeof body.note!=="string"||body.note.includes("[PAYROLL_SUPER_ADMIN_APPROVAL_V1]")){
     res.status(400).json({code:"PAYROLL_REQUEST_INVALID"});return;
    }
   }
   const binding=getReadyProdPayrollApprovalRuntime();
   if(!binding||!prodPayrollAccountingReady()){res.status(503).json({code:"PAYROLL_RUNTIME_NOT_BOUND"});return;}
   const assertCurrent=()=>{
    if(!prodPayrollApprovalReady()||getReadyProdPayrollApprovalRuntime()!==binding||
       !isProdPayrollOtpSession(session)||!isPinnedProdPayrollAuthority(actor))
      throw Error("PAYROLL_PROD_APPROVAL_AUTHORIZATION_CHANGED");
   };
   assertCurrent();
   req.payrollActor=actor;req.payrollCompanyId=PROD_PAYROLL_COMPANY_ID;
   contexts.set(req,{binding,assertCurrent});next();
  }catch{
   res.status(503).json({code:"PAYROLL_APPROVAL_UNAVAILABLE"});
  }
 });
 registerPayrollSuperAdminApprovalRoutes(router,{
  actorAllowed:req=>contexts.has(req)&&isPinnedProdPayrollAuthority(req.payrollActor),
  enabled:req=>contexts.has(req)&&prodPayrollApprovalReady(),
  readReady:req=>contexts.has(req)&&prodPayrollApprovalReady(),
  read:(req,companyId,fn)=>withProdApprovalRead(context(req).binding,companyId,fn),
  pool:req=>context(req).binding.pool,
  scope:async(client,companyId)=>{await setProdApprovalScope(client,companyId);await verifyProdApprovalAcl(client);},
  assertCurrent:req=>context(req).assertCurrent(),
 });
 return router;
}
