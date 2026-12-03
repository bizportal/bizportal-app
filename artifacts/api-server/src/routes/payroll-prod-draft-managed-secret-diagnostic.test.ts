import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";

const state=vi.hoisted(()=>({
  source:"postgresql://bizportal_payroll_prod_login.nzdweipzckfszczzqtuw:synthetic%40test@aws-1-ap-southeast-2.pooler.supabase.com:5432/postgres?sslmode=verify-full",
  pooledFails:true,directFails:false,disableGateOnPooledFailure:false,
  reads:0,poolerConnects:0,directConnects:0,writes:0,ends:0,
  commands:[] as string[],suppliedPasswords:[] as string[],
}));
const row=(data:unknown[]=[])=>({rows:data,rowCount:data.length});
vi.mock("@workspace/db",()=>({
  readSecret:async()=>{
    state.reads++;return state.source;
  },
  createProdPayrollDraftPool:()=>{
    state.writes++;throw Error("WRITER_POOL_FORBIDDEN");
  },
  createProdPayrollDraftPreflightPool:(raw:string)=>{
    const u=new URL(raw);
    const direct=u.hostname==="db.nzdweipzckfszczzqtuw.supabase.co";
    state.suppliedPasswords.push(u.password);
    return {
      connect:async()=>{
        if(direct)state.directConnects++;else state.poolerConnects++;
        if(!direct&&state.pooledFails){
          if(state.disableGateOnPooledFailure)process.env.PAYROLL_PROD_PAYMENT_ENABLED="true";
          throw Object.assign(Error("do not log synthetic credential"),{code:"28P01"});
        }
        if(direct&&state.directFails)
          throw Object.assign(Error("do not log synthetic credential"),{code:"28P01"});
        return {
          query:async(sql:string)=>{
            state.commands.push(sql);
            if(sql.startsWith("BEGIN")||sql==="ROLLBACK"||
               sql==="SET LOCAL ROLE bizportal_payroll_prod"||sql.includes("set_config"))return row();
            if(sql.includes("AS memberships"))
              return row([{actor:"bizportal_payroll_prod_login",login:"bizportal_payroll_prod_login",
                roles:2,memberships:1,set_only:true}]);
            if(sql.includes("AS company"))
              return row([{actor:"bizportal_payroll_prod",login:"bizportal_payroll_prod_login",company:"1"}]);
            if(sql.includes("AS rls_tables"))
              return row([{rls_tables:8,readable_tables:6,insert_tables:3,
                employee_columns:6,advance_columns:18,excessive:false,schema_create:false}]);
            throw Error("UNEXPECTED_SQL");
          },
          release:()=>{},
        };
      },
      end:async()=>{state.ends++;},
    };
  },
}));

beforeEach(()=>{
 vi.resetModules();vi.unstubAllEnvs();
 Object.assign(state,{pooledFails:true,directFails:false,disableGateOnPooledFailure:false,
  reads:0,poolerConnects:0,directConnects:0,writes:0,ends:0});
 state.commands.length=0;state.suppliedPasswords.length=0;
 for(const [k,v] of Object.entries({
  APP_ENV:"production",PAYROLL_PROD_DRAFT_PREFLIGHT_ENABLED:"true",
  PAYROLL_DRAFT_GCP_SECRET_NAME_PROD:"bizportal-payroll-draft-prod",
  PAYROLL_DRAFT_GCP_PROJECT_ID_PROD:"secret-504012",
  PAYROLL_DRAFT_DATABASE_URL_PROD:undefined,
  PAYROLL_PROD_HTTP_ENABLED:"false",PAYROLL_PROD_DRAFT_ENABLED:"false",
  PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED:"false",PAYROLL_PROD_SETUP_APPLY_ENABLED:"false",
  PAYROLL_PROD_APPROVAL_ENABLED:"false",PAYROLL_PROD_PAYMENT_ENABLED:"false",
  PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED:"false",PAYROLL_PROD_ATOMIC_POSTING_ENABLED:"false",
  PAYROLL_PROD_SUPER_ADMIN_APPROVAL_ENABLED:"false",
 }))vi.stubEnv(k,v);
});
afterEach(()=>vi.unstubAllEnvs());

describe("PROD Payroll safe in-process credential discriminator",()=>{
 it("does not change failed pooler status even when same secret passes directly",async()=>{
  const mod=await import("./payroll-prod-draft-runtime");
  await expect(mod.probeProdPayrollDraftReadiness()).rejects.toMatchObject({
    stage:"db_catalog",reason:"auth_failed",
  });
  const status=(await import("./payroll-prod-draft-preflight-status")).getProdDraftPreflightStatus();
  expect(status).toMatchObject({state:"failed",reason:"auth_failed",directAuthProbe:"passed"});
  expect(state.reads).toBe(1);
  expect(state.poolerConnects).toBe(1);expect(state.directConnects).toBe(1);
  expect(state.suppliedPasswords).toEqual(["synthetic%40test","synthetic%40test"]);
  expect(state.commands).toContain("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  expect(state.commands).toContain("ROLLBACK");
  expect(state.commands).not.toContain("COMMIT");
  expect(state.writes).toBe(0);expect(state.ends).toBe(2);
  expect(JSON.stringify(status)).not.toMatch(/synthetic|password|postgresql:\/\//i);
 });
 it("classifies same-secret direct SCRAM rejection but does not expose raw errors",async()=>{
  state.directFails=true;
  const mod=await import("./payroll-prod-draft-runtime");
  await expect(mod.probeProdPayrollDraftReadiness()).rejects.toMatchObject({reason:"auth_failed"});
  const status=(await import("./payroll-prod-draft-preflight-status")).getProdDraftPreflightStatus();
  expect(status).toMatchObject({state:"failed",directAuthProbe:"auth_failed"});
  expect(state.writes).toBe(0);expect(state.ends).toBe(2);
  expect(JSON.stringify(status)).not.toContain("synthetic");
 });
 it("does not open direct diagnostic pool when user-facing writer gate changes",async()=>{
  state.disableGateOnPooledFailure=true;
  const mod=await import("./payroll-prod-draft-runtime");
  await expect(mod.probeProdPayrollDraftReadiness()).rejects.toMatchObject({reason:"auth_failed"});
  expect(state.directConnects).toBe(0);
  expect(state.writes).toBe(0);
 });
 it("does not contact direct PostgreSQL when original pooler is healthy",async()=>{
  state.pooledFails=false;
  const mod=await import("./payroll-prod-draft-runtime");
  expect(await mod.probeProdPayrollDraftReadiness()).toBe(true);
  const status=(await import("./payroll-prod-draft-preflight-status")).getProdDraftPreflightStatus();
  expect(status.state).toBe("passed");
  expect(state.directConnects).toBe(0);expect(state.poolerConnects).toBe(1);
  expect(state.writes).toBe(0);
 });
 it("does not perform direct fallback for unrecognized pooler host",async()=>{
  state.source=state.source.replace("aws-1-ap-southeast-2","aws-0-ap-southeast-2");
  try{
   const mod=await import("./payroll-prod-draft-runtime");
   await expect(mod.probeProdPayrollDraftReadiness()).rejects.toMatchObject({reason:"auth_failed"});
   const status=(await import("./payroll-prod-draft-preflight-status")).getProdDraftPreflightStatus();
   expect(status.directAuthProbe).toBe("not_checked");
   expect(state.directConnects).toBe(0);
  }finally{state.source=state.source.replace("aws-0-ap-southeast-2","aws-1-ap-southeast-2");}
 });
});
