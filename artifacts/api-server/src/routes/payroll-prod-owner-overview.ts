import type {IRouter,Request,Response} from "express";
import {payrollProdSharedReadOnlyEnabled,payrollScopedQuery} from "./payroll-prod-db";

type Scoped=Request&{payrollCompanyId?:number;payrollActor?:{role:string;companyId:number|null}};
const counter=(raw:unknown):number=>{
 const n=Number(raw);
 if(!Number.isSafeInteger(n)||n<0)throw Error("PAYROLL_OVERVIEW_COUNTER_INVALID");
 return n;
};
const amount=(raw:unknown):string=>{
 if(typeof raw!=="string"||!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,2})?$/.test(raw))
  throw Error("PAYROLL_OVERVIEW_AMOUNT_INVALID");
 return raw.includes(".")?raw:raw+".00";
};

/** Signed Owner/Super Admin aggregate only; existing shared scoped READ ONLY backend.
 * No credential prompt, Draft insertion, payment, journal, or secret access.
 */
export function registerPayrollProdOwnerOverviewRoutes(router:IRouter):void{
 router.get("/payroll/owner-overview",async(req:Scoped,res:Response):Promise<void>=>{
  res.setHeader("Cache-Control","no-store");
  if(process.env.APP_ENV!=="production"||!payrollProdSharedReadOnlyEnabled()){
   res.status(404).json({code:"PAYROLL_OVERVIEW_NOT_AVAILABLE"});return;
  }
  const role=req.payrollActor?.role?.toLowerCase();
  if(req.payrollCompanyId!==1||
    !(role==="super_admin"||(role==="owner"&&req.payrollActor?.companyId===1))){
   res.status(403).json({code:"PAYROLL_OVERVIEW_NOT_AUTHORIZED"});return;
  }
  const year=req.query.year,month=req.query.month;
  const y=typeof year==="string"&&/^20\d{2}$/.test(year)?Number(year):NaN;
  const m=typeof month==="string"&&/^(?:[1-9]|1[0-2])$/.test(month)?Number(month):NaN;
  if(!Number.isInteger(y)||y<2020||y>2099||!Number.isInteger(m)||
    Object.keys(req.query).some(k=>!["companyId","year","month"].includes(k))){
   res.status(400).json({code:"PAYROLL_OVERVIEW_PERIOD_INVALID"});return;
  }
  const effectiveThrough=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);
  try{
   const result=await payrollScopedQuery(1,`
     WITH roster AS MATERIALIZED (
       SELECT id FROM public.employees WHERE company_id=$1 AND status='active' AND deleted_at IS NULL
     ), setup AS (
       SELECT e.id,p.id AS profile_id,p.base_salary,p.allowance,
              d.code_count,d.negative_count,d.deduction_amount
       FROM roster e
       LEFT JOIN LATERAL (
         SELECT s.id,s.base_salary,s.allowance FROM public.payroll_salary_profiles s
         WHERE s.company_id=$1 AND s.employee_id=e.id AND s.effective_from<=$2::date
         ORDER BY s.effective_from DESC,s.id DESC LIMIT 1
       ) p ON TRUE
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS code_count,
           COUNT(*) FILTER(WHERE latest.amount<0)::int AS negative_count,
           COALESCE(SUM(latest.amount),0) AS deduction_amount
         FROM (
           SELECT DISTINCT ON (code) code,amount FROM public.payroll_deduction_settings
           WHERE company_id=$1 AND employee_id=e.id AND effective_from<=$2::date
             AND code IN ('bpjs_jht_employee','bpjs_kes_employee','pph21',
                          'other_deductions','kasbon_deduction')
           ORDER BY code,effective_from DESC,id DESC
         ) latest
       ) d ON TRUE
     ), salary AS (
       SELECT COUNT(*)::int AS "employeeCount",
         COUNT(*) FILTER(WHERE profile_id IS NOT NULL)::int AS "configuredCount",
         COUNT(*) FILTER(WHERE code_count=5)::int AS "deductionConfiguredCount",
         COUNT(*) FILTER(WHERE profile_id IS NOT NULL AND base_salary>0 AND allowance>=0
            AND code_count=5 AND negative_count=0
            AND deduction_amount<=base_salary+allowance)::int AS "readyCount",
         COALESCE(SUM(base_salary),0)::text AS "baseReference",
         COALESCE(SUM(allowance),0)::text AS "allowanceReference",
         COALESCE(SUM(base_salary+allowance),0)::text AS "grossReference",
         COALESCE(SUM(CASE WHEN code_count=5 THEN deduction_amount ELSE 0 END),0)::text
            AS "configuredDeductionsReference"
       FROM setup
     ), cash AS (
       SELECT a.employee_id,a.amount,a.paid_amount,a.settled_amount,a.remaining_amount,
          (a.remaining_amount>0
           AND lower(coalesce(a.status,'')) NOT IN ('draft','repaid','void','rejected','cancelled')
           AND lower(coalesce(a.lifecycle_status,'')) IN ('outstanding','partially_settled','disbursed')
           AND a.approved_at IS NOT NULL AND NULLIF(btrim(a.approved_by),'') IS NOT NULL
           AND a.disbursed_at IS NOT NULL AND NULLIF(btrim(a.disbursed_by),'') IS NOT NULL
           AND a.accounting_entry_id IS NOT NULL
           AND lower(coalesce(a.posting_status,''))='posted' AND a.voided_at IS NULL) AS eligible
       FROM public.cash_advances a INNER JOIN roster e ON e.id=a.employee_id
       WHERE a.company_id=$1 AND a.type='kasbon'
     ), cash_summary AS (
       SELECT COUNT(*)::int AS "kasbonSources",
         COUNT(DISTINCT employee_id)::int AS "kasbonEmployees",
         COUNT(*) FILTER(WHERE remaining_amount>0)::int AS "positiveBalanceSources",
         COALESCE(SUM(remaining_amount) FILTER(WHERE remaining_amount>0),0)::text AS "positiveBalanceReference",
         COUNT(*) FILTER(WHERE eligible)::int AS "eligibleAutoDeductionSources",
         COUNT(*) FILTER(WHERE remaining_amount>0 AND NOT eligible)::int AS "reviewRequiredSources",
         COUNT(*) FILTER(WHERE amount IS NULL OR paid_amount IS NULL OR settled_amount IS NULL
           OR remaining_amount IS NULL OR amount<>paid_amount+settled_amount+remaining_amount)::int
           AS "balanceInconsistencies"
       FROM cash
     )
     SELECT * FROM salary CROSS JOIN cash_summary
   `,[1,effectiveThrough]);
   if(result.rowCount!==1||!result.rows[0])throw Error("PAYROLL_OVERVIEW_RESULT_INVALID");
   const row=result.rows[0];
   const n=(key:string)=>counter(row[key]);
   const money=(key:string)=>amount(row[key]);
   const employeeCount=n("employeeCount"),readyCount=n("readyCount"),
     configuredCount=n("configuredCount"),deductionConfiguredCount=n("deductionConfiguredCount");
   const cashSources=n("kasbonSources"),positiveBalanceSources=n("positiveBalanceSources"),
     eligibleAutoDeductionSources=n("eligibleAutoDeductionSources"),
     reviewRequiredSources=n("reviewRequiredSources"),balanceInconsistencies=n("balanceInconsistencies");
   if(readyCount>employeeCount||configuredCount>employeeCount||
      deductionConfiguredCount>employeeCount||positiveBalanceSources>cashSources||
      eligibleAutoDeductionSources>positiveBalanceSources||reviewRequiredSources>positiveBalanceSources||
      eligibleAutoDeductionSources+reviewRequiredSources!==positiveBalanceSources)
     throw Error("PAYROLL_OVERVIEW_INCONSISTENT");
   res.status(200).json({
    companyId:1,year:y,month:m,effectiveThrough,
    source:"EFFECTIVE_PAYROLL_CONFIGURATION_REFERENCE",
    readOnly:true,employeeCount,configuredCount,deductionConfiguredCount,readyCount,
    salary:{baseReference:money("baseReference"),allowanceReference:money("allowanceReference"),
      grossReference:money("grossReference"),
      configuredDeductionsReference:money("configuredDeductionsReference")},
    kasbon:{sourceCount:cashSources,employees:n("kasbonEmployees"),
      positiveBalanceSources,positiveBalanceReference:money("positiveBalanceReference"),
      eligibleAutoDeductionSources,reviewRequiredSources,balanceInconsistencies},
    actualPayrollCalculated:false,automaticKasbonIncluded:false,
    canCreateDraft:false,canApprove:false,canPostJournal:false,canPay:false,
    warning:"Ringkasan konfigurasi bukan nilai gaji bersih final. Saldo kasbon tidak boleh dipotong tanpa verifikasi persetujuan, pencairan, jurnal, dan rencana."
   });
  }catch{
   res.status(503).json({code:"PAYROLL_OVERVIEW_READ_UNAVAILABLE",readOnly:true});
  }
 });
}

[executed on device: srv1792369 (0891e23a-6a6b-4f8c-a16a-962e888e2014)]