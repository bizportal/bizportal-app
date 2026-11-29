import {afterAll,afterEach,beforeAll,beforeEach,describe,expect,it,vi} from "vitest";
import express from "express";
import {createServer,type Server} from "node:http";
import {once} from "node:events";

const state=vi.hoisted(()=>({environment:"development",actor:null as null|{id:string;email:string;role:string;companyId:number|null},
  sql:[] as Array<{sql:string;args:unknown[]}>,runStatus:"draft",released:0,fail:false,attendanceMissing:false,shared:0,pendingKasbon:false,connectError:null as Error|null}));
vi.mock("./dev-auth",()=>({isDevelopmentEnvironment:()=>state.environment==="development",
  getProductionSession:()=>null,getProductionUser:async()=>null,getDevSession:()=>state.actor}));
vi.mock("@workspace/db",()=>({
  pool:{query:async()=>{state.shared++;throw Error("SHARED_POOL_FORBIDDEN");},connect:async()=>{state.shared++;throw Error("SHARED_POOL_FORBIDDEN");}},
  createDedicatedPayrollPool:()=>({end:async()=>{},connect:async()=>{
    if(state.connectError)throw state.connectError;
    return {
    release:()=>{state.released++;},
    query:async(sql:string,args:unknown[]=[])=>{
      state.sql.push({sql,args});
      const rows=(rows:unknown[])=>({rows,rowCount:rows.length});
      if(sql.startsWith("BEGIN")||sql==="COMMIT"||sql==="ROLLBACK"||sql.includes("set_config"))return rows([]);
      if(sql.includes("FROM public.payroll_runs"))return rows(args[0]===1&&args[1]===8?[{id:8,month:11,year:2026,status:state.runStatus}]:[]);
      if(state.fail)throw Error("SYNTHETIC_READ_ERROR");
      if(sql.includes("FROM public.payroll_salary_profiles"))return rows([{employeeId:21,firstName:"QA",lastName:"Employee",baseSalary:"5000000",allowance:"1000000",salaryEffectiveFrom:"2026-11-01"}]);
      if(sql.includes("FROM public.payroll_deduction_settings"))return rows(["bpjs_jht_employee","bpjs_kes_employee","pph21","other_deductions","kasbon_deduction"].map(code=>({employeeId:21,code,amount:"0",effectiveFrom:"2026-11-01",notes:null})));
      if(sql.includes("FROM public.payroll_attendance_days")){
        if(state.attendanceMissing)throw Object.assign(new Error('relation "public.payroll_attendance_days" does not exist'),{code:"42P01"});
        return rows([{
          employeeId:21,presentDays:25,lateDays:1,sickDays:0,permittedDays:0,leaveDays:0,
          absentDays:0,recordedDays:26,simulatedDays:20,withoutClockTimes:20,
        }]);
      }
      if(sql.includes("FROM public.cash_advances"))return rows(state.pendingKasbon?[{
        id:23,companyId:1,employeeId:21,type:"kasbon",status:"active",lifecycleStatus:"approved",
        currency:"IDR",amount:"500000.00",paidAmount:"0.00",settledAmount:"0.00",
        remainingAmount:"500000.00",approvedAt:"2026-11-20",approvedBy:"fixture-owner",
        disbursedAt:null,disbursedBy:null,accountingEntryId:null,postingStatus:"PENDING",voidedAt:null,
      }]:[]);
      if(sql.includes("FROM public.payroll_kasbon_auto_plans"))return rows(state.pendingKasbon?[{
        companyId:1,employeeId:21,advanceId:23,choice:"FULL",installmentAmount:null,
        firstPeriod:"2026-11-01",updatedAt:"2026-11-20",
      }]:[]);
      if(sql.includes("FROM public.payroll_kasbon_auto_reservations"))return rows([]);
      throw Error("UNEXPECTED_QUERY");
    },
  };}}),
}));

describe("Payroll effective setup GET behind canonical authorization",()=>{
  let server:Server,root:string;
  const actor={id:"qa",email:"qa@example.invalid",role:"super_admin",companyId:null};
  const get=(run=8,scope=1)=>fetch(root+"/payroll/runs/"+run+"/setup-preview?companyId="+scope);
  beforeAll(async()=>{
    const {default:router}=await import("./payroll");
    const app=express();app.use(express.json());app.use("/api",router);
    server=createServer(app);server.listen(0,"127.0.0.1");await once(server,"listening");
    const address=server.address();if(!address||typeof address==="string")throw Error("NO_HTTP_LISTENER");
    root="http://127.0.0.1:"+address.port+"/api";
  });
  beforeEach(()=>{
    state.environment="development";state.actor=actor;state.sql=[];state.released=0;state.runStatus="draft";state.fail=false;state.shared=0;state.pendingKasbon=false;state.attendanceMissing=false;state.connectError=null;
    state.environment="development";state.actor=actor;state.sql=[];state.released=0;state.runStatus="draft";state.fail=false;state.attendanceMissing=false;state.shared=0;state.pendingKasbon=false;state.connectError=null;
    vi.stubEnv("APP_ENV","development");
    vi.stubEnv("PAYROLL_DATABASE_URL_DEV","postgresql://bizportal_payroll_dev.xssrfshdrtdfupgqwfdw:ci_only@127.0.0.1:65432/payroll_ci");
  });
  afterEach(async()=>{const {closeDedicatedPayrollPool}=await import("./payroll-db");await closeDedicatedPayrollPool();vi.unstubAllEnvs();});
  afterAll(async()=>{if(server)await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));});
  it("requires a session and valid assigned company before any DB access",async()=>{
    state.actor=null;expect((await get()).status).toBe(401);
    state.actor={...actor,role:"admin",companyId:1};expect((await get(8,2)).status).toBe(403);
    expect(state.sql).toHaveLength(0);expect(state.shared).toBe(0);
  });
  it("disallows unauthorized roles and PROD, no shared connection fallback",async()=>{
    state.actor={...actor,role:"finance",companyId:1};expect((await get()).status).toBe(403);
    state.actor=actor;vi.stubEnv("PAYROLL_DATABASE_URL_DEV","");expect((await get()).status).toBe(503);
    state.environment="production";vi.stubEnv("APP_ENV","production");expect((await get()).status).toBe(401);
    expect(state.sql).toHaveLength(0);expect(state.shared).toBe(0);
  });
  it("returns a non-secret reason for disabled preview while never enabling Payroll writes",async()=>{
    vi.stubEnv("PAYROLL_DATABASE_URL_DEV","");
    let cap=await fetch(root+"/payroll/capabilities?companyId=1");
    expect(await cap.json()).toMatchObject({
      canPreviewSetup:false,previewSetupStatus:"dedicated_reader_not_configured",
      canCalculate:false,canApprove:false,canPay:false,
    });
    vi.stubEnv("PAYROLL_DATABASE_URL_DEV","postgresql://wrong_role:placeholder@127.0.0.1:65432/payroll_ci");
    cap=await fetch(root+"/payroll/capabilities?companyId=1");
    const rejected=await cap.json() as Record<string,unknown>;
    expect(rejected).toMatchObject({
      canPreviewSetup:false,previewSetupStatus:"dedicated_reader_config_invalid",
    });
    expect(JSON.stringify(rejected)).not.toContain("placeholder");
    expect(JSON.stringify(rejected)).not.toContain("wrong_role");
    expect(state.sql).toHaveLength(0);expect(state.shared).toBe(0);
  });
  it("exposes an explicitly read-only DEV capability and GET projection in one scoped snapshot",async()=>{
    const cap=await fetch(root+"/payroll/capabilities?companyId=1");expect(await cap.json()).toMatchObject({canPreviewSetup:true,canCalculate:false,canApprove:false,canPay:false});
    const res=await get();expect(res.status).toBe(200);expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({
      companyId:1,runId:8,month:11,year:2026,readOnly:true,persisted:false,
      canMaterialize:false,readyForPayment:false,
      attendanceIsPayEvidence:false,attendanceAffectsSalaryCalculation:false,
      attendanceTotals:{recordedDays:26,simulatedDays:20,employeesWithRecords:1,attendanceIncludedRecordedDays:26},
      rows:[{employeeId:21,net:"6000000.00",issues:[],attendanceIncludedInPayrollTotals:true,
        attendanceSummary:{presentDays:25,lateDays:1,recordedDays:26,simulatedDays:20,withoutClockTimes:20}}],
    });
    expect(state.sql[0].sql).toBe("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    expect(state.sql[1].args).toEqual(["1"]);
    expect(state.sql.slice(2,-1).every(x=>x.sql.startsWith("SELECT")&&x.args[0]===1)).toBe(true);
    expect(state.sql.at(-1)?.sql).toBe("COMMIT");expect(state.released).toBe(1);expect(state.shared).toBe(0);
  });
  it("excludes attendance-only context from the configuration digest",async()=>{
    const {payrollSetupConfigurationDigest}=await import("./payroll-setup-effective-routes");
    const result={
      preview:{companyId:1,runId:8,year:2026,month:11,effectiveThrough:"2026-11-30",rows:[{
        employeeId:21,employeeName:"QA Employee",baseSalary:"5000000.00",allowance:"1000000.00",
        gross:"6000000.00",deductions:{bpjs_jht_employee:"0.00",bpjs_kes_employee:"0.00",
          pph21:"0.00",other_deductions:"0.00",kasbon_deduction:"0.00"},
        totalDeductions:"0.00",net:"6000000.00",issues:[],
        attendanceIncludedInPayrollTotals:true,
        attendanceSummary:{presentDays:20,lateDays:1,recordedDays:21,simulatedDays:20,withoutClockTimes:20},
      }]},allocations:new Map(),
    } as unknown as Parameters<typeof payrollSetupConfigurationDigest>[0];
    const original=payrollSetupConfigurationDigest(result);
    const changedContext=structuredClone(result) as typeof result;
    changedContext.preview.rows[0].attendanceSummary={presentDays:22,lateDays:0,sickDays:0,
      permittedDays:0,leaveDays:0,absentDays:0,recordedDays:22,simulatedDays:22,withoutClockTimes:22};
    changedContext.preview.rows[0].attendanceIncludedInPayrollTotals=false;
    expect(payrollSetupConfigurationDigest(changedContext)).toBe(original);
    const changedPay=structuredClone(result) as typeof result;
    changedPay.preview.rows[0].baseSalary="5100000.00";
    expect(payrollSetupConfigurationDigest(changedPay)).not.toBe(original);
  it("keeps the salary preview available when the optional attendance table is not migrated yet",async()=>{
    state.attendanceMissing=true;
    const res=await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      readOnly:true,persisted:false,canMaterialize:false,readyForPayment:false,
      attendanceTotals:{recordedDays:0,simulatedDays:0,employeesWithRecords:0,payrollEligibleRecordedRows:0},
      rows:[{employeeId:21,attendanceSummary:{presentDays:0,lateDays:0,recordedDays:0,simulatedDays:0}}],
    });
    expect(state.sql.at(-1)?.sql).toBe("COMMIT");
    expect(state.shared).toBe(0);  });
  it("never deducts approved but undisbursed kasbon even with a FULL payroll plan",async()=>{
    state.pendingKasbon=true;
    const res=await get();expect(res.status).toBe(200);
    const preview=await res.json();
    expect(preview).toMatchObject({readOnly:true,persisted:false,canMaterialize:false,readyForPayment:false});
    expect(preview).toMatchObject({rows:[{
      deductions:{kasbon_deduction:"0.00"},
      net:null,
      issues:expect.arrayContaining(["KASBON_PLAN_SOURCE_NOT_ELIGIBLE"]),
    }]});
    expect(state.sql.filter(x=>/^\s*(insert|update|delete)\b/i.test(x.sql))).toHaveLength(0);
    expect(state.sql.at(-1)?.sql).toBe("COMMIT");
    expect(state.shared).toBe(0);
  });
  it("rejects missing and non-draft runs without reading employee salary",async()=>{
    expect((await get(99)).status).toBe(404);
    state.runStatus="approved";expect((await get()).status).toBe(409);
    expect(state.sql.filter(x=>x.sql.includes("FROM public.employees"))).toHaveLength(0);
  });
  it.each([
    ["28P01","password authentication failed","PAYROLL_DEV_DATABASE_PASSWORD_REJECTED"],
    ["ENETUNREACH","network unavailable","PAYROLL_DEV_DATABASE_NETWORK_OR_TIMEOUT"],
    ["ENOTFOUND","host not found","PAYROLL_DEV_DATABASE_DNS_FAILED"],
    ["UNABLE_TO_VERIFY_LEAF_SIGNATURE","certificate verification failed","PAYROLL_DEV_DATABASE_TLS_FAILED"],
    ["XX000","Tenant or user not found","PAYROLL_DEV_POOLER_ROUTING_FAILED"],
    ["","timeout exceeded when trying to connect","PAYROLL_DEV_DATABASE_NETWORK_OR_TIMEOUT"],
    ["UNRECOGNIZED","unclassified driver exception","PAYROLL_DEV_DATABASE_OPERATION_FAILED"],
  ])("returns only fixed safe connect reasons (%s)",async(code,message,reason)=>{
    vi.stubEnv("PAYROLL_DATABASE_URL_DEV","postgresql://bizportal_payroll_dev.xssrfshdrtdfupgqwfdw:fixture_private_value@aws-1-ap-southeast-2.pooler.supabase.com:5432/postgres?sslmode=require");
    state.connectError=Object.assign(new Error(message+" fixture_private_value"),{code});
    const res=await get();expect(res.status).toBe(503);
    const payload=await res.json();
    expect(payload).toMatchObject({previewFailureStage:"reader_connect",previewFailureReason:reason,previewReaderTransport:"session_pooler"});
    expect(JSON.stringify(payload)).not.toContain("fixture_private_value");
    expect(JSON.stringify(payload)).not.toContain("aws-1-ap-southeast-2");
    expect(JSON.stringify(payload)).not.toContain("bizportal_payroll_dev");
    expect(state.sql).toHaveLength(0);expect(state.shared).toBe(0);expect(state.released).toBe(0);
  });
  it("rolls back on read failure and never enables Calculate or payment",async()=>{
    state.fail=true;const failed=await get();expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({previewFailureStage:"read_preview",message:"Pratinjau tidak dapat dihitung. Tidak ada data yang diubah."});
    expect(state.sql.at(-1)?.sql).toBe("ROLLBACK");expect(state.released).toBe(1);
    expect((await fetch(root+"/payroll/runs/8/calculate?companyId=1",{method:"POST"})).status).toBe(501);
    expect(state.shared).toBe(0);
  });
});
