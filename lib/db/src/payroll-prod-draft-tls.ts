import type {PoolConfig} from "pg";
import {SUPABASE_CA} from "./payroll-dev-direct-tls";

/** Existing, already delegated PROD draft/setup login. This config never
 * provisions a role or permits a shared, approval or settlement credential. */
export function payrollProdDraftConnectionConfig(raw:unknown,
 env:Readonly<Record<string,string|undefined>>):Pick<PoolConfig,"connectionString"|"ssl">{
 const reject=():never=>{throw Error("PAYROLL_PROD_DRAFT_TLS_REJECTED");};
 if(env.APP_ENV!=="production"||env.PAYROLL_PROD_HTTP_ENABLED!=="true"||
    env.PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED!=="true"||
    env.PAYROLL_PROD_DRAFT_ENABLED!=="true"||
    env.PAYROLL_DRAFT_GCP_SECRET_NAME_PROD!=="bizportal-payroll-draft-prod"||
    env.PAYROLL_DRAFT_DATABASE_URL_PROD!==undefined||
    typeof raw!=="string"||raw.length>16384||/[\s\u0000]/.test(raw))return reject();
 let u:URL,login:string;
 try{u=new URL(raw);login=decodeURIComponent(u.username);}catch{return reject();}
 const project="nzdweipzckfszczzqtuw",role="bizportal_payroll_prod_login";
 const direct=u.hostname==="db."+project+".supabase.co"&&login===role;
 const pooler=/^aws-[0-9]+-ap-southeast-2\.pooler\.supabase\.com$/.test(u.hostname)&&login===role+"."+project;
 if(!["postgres:","postgresql:"].includes(u.protocol)||!(direct||pooler)||
    (u.port||"5432")!=="5432"||!u.password||u.pathname!=="/postgres"||u.hash||
    [...u.searchParams.keys()].some(k=>k!=="sslmode")||
    u.searchParams.getAll("sslmode").length!==1||u.searchParams.get("sslmode")!=="verify-full")return reject();
 u.searchParams.delete("sslmode");
 return {connectionString:u.toString(),ssl:{ca:SUPABASE_CA,rejectUnauthorized:true,servername:u.hostname}};
}
