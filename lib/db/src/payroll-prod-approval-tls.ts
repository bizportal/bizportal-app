import type { PoolConfig } from "pg";
import { SUPABASE_CA } from "./payroll-dev-direct-tls";

/** Preserve the existing production NOLOGIN capability role and separate
 * SET-only login. This constructor is for the managed approval secret only.
 * Never use the shared application connection or accept a request-supplied URL.
 */
export function payrollProdApprovalConnectionConfig(raw:unknown,
 env:Readonly<Record<string,string|undefined>>):Pick<PoolConfig,"connectionString"|"ssl"> {
 const reject=():never=>{throw Error("PAYROLL_PROD_APPROVAL_TLS_REJECTED");};
 if(env.APP_ENV!=="production" || env.PAYROLL_PROD_HTTP_ENABLED!=="true" ||
    env.PAYROLL_PROD_SUPER_ADMIN_OTP_ENABLED!=="true" ||
    env.PAYROLL_PROD_SUPER_ADMIN_APPROVAL_ENABLED!=="true" ||
    env.PAYROLL_APPROVAL_GCP_SECRET_NAME_PROD!=="bizportal-payroll-approver-prod" ||
    env.PAYROLL_APPROVAL_DATABASE_URL_PROD!==undefined ||
    typeof raw!=="string" || raw.length>16384 || /[\s\u0000]/.test(raw))return reject();
 let url:URL,login:string;
 try{url=new URL(raw);login=decodeURIComponent(url.username);}catch{return reject();}
 const project="nzdweipzckfszczzqtuw", role="bizportal_payroll_prod_login";
 const direct=url.hostname==="db."+project+".supabase.co" && login===role;
 const pooler=/^aws-[0-9]+-ap-southeast-2\.pooler\.supabase\.com$/.test(url.hostname) && login===role+"."+project;
 if(!["postgres:","postgresql:"].includes(url.protocol)||!(direct||pooler)||
    (url.port||"5432")!=="5432"||!url.password||url.pathname!=="/postgres"||url.hash||
    [...url.searchParams.keys()].some(k=>k!=="sslmode")||
    url.searchParams.getAll("sslmode").length!==1||url.searchParams.get("sslmode")!=="verify-full")return reject();
 url.searchParams.delete("sslmode");
 return {connectionString:url.toString(),ssl:{ca:SUPABASE_CA,rejectUnauthorized:true,servername:url.hostname}};
}
