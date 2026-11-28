import {Router,type IRouter,type Request} from "express";
import {isDevelopmentEnvironment} from "./dev-auth";
import {registerPayrollSuperAdminApprovalRoutes} from "./payroll-super-admin-approval";

type ApprovalRequest=Request&{payrollSignedSession?:boolean;payrollActor?:{id?:string;email?:string;role:string}};
export function canReviewDevPayrollApproval(req:ApprovalRequest):boolean{
  // payrollSignedSession is set only by the canonical authorization middleware
  // after getProductionSession and active-account revalidation. In DEV that
  // cookie is accepted only under the existing signed-email OTP policy.
  return isDevelopmentEnvironment() && req.payrollSignedSession===true &&
    req.payrollActor?.role?.trim().toLowerCase()==="super_admin" &&
    Boolean(req.payrollActor.id?.trim()) && Boolean(req.payrollActor.email?.trim());
}
export function registerDevPayrollApproval(router:IRouter):void{
  const approval=Router();
  approval.use(["/payroll/runs/:id/super-admin-approval-preview","/payroll/runs/:id/super-admin-approve"],
    (req:ApprovalRequest,res,next)=>{
      if(!isDevelopmentEnvironment()){next("router");return;}
      res.setHeader("Cache-Control","no-store");
      if(req.payrollSignedSession!==true){res.status(401).json({message:"Sesi OTP email terverifikasi diperlukan."});return;}
      if(!canReviewDevPayrollApproval(req)){res.status(403).json({message:"Hanya Super Admin boleh menyetujui Payroll."});return;}
      next();
    });
  registerPayrollSuperAdminApprovalRoutes(approval);
  router.use(approval);
}
