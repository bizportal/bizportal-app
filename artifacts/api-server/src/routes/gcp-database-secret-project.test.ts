import {generateKeyPairSync} from "node:crypto";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {readSecret} from "@workspace/db/gcp-database-secret";

const {privateKey}=generateKeyPairSync("rsa",{modulusLength:2048});
const privateKeyPem=privateKey.export({type:"pkcs8",format:"pem"}).toString();
const secretResponse=Buffer.from("fixture-payroll-dsn","utf8").toString("base64");
const secretUrl="https://secretmanager.googleapis.com/v1/projects/secret-504012/secrets/bizportal-payroll-draft-prod/versions/latest:access";
let requests:string[]=[];

beforeEach(()=>{
 requests=[];
 vi.stubEnv("GCP_SECRET_MANAGER_BOOTSTRAP_JSON",JSON.stringify({
  type:"service_account",project_id:"cst-bizportal-prod",
  client_email:"bizportal-runtime@cst-bizportal-prod.iam.gserviceaccount.com",
  private_key:privateKeyPem,token_uri:"https://oauth2.googleapis.com/token",
 }));
 vi.stubGlobal("fetch",vi.fn(async(input:string|URL)=>{
  const url=String(input);
  requests.push(url);
  if(url==="https://oauth2.googleapis.com/token"){
   return new Response(JSON.stringify({access_token:"fixture-token"}),{status:200});
  }
  if(url.startsWith("https://secretmanager.googleapis.com/v1/")){
   return new Response(JSON.stringify({payload:{data:secretResponse}}),{status:200});
  }
  return new Response("unexpected request",{status:404});
 }));
});

afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});

describe("Payroll Draft Secret Manager project pin",()=>{
 it("reads only the pinned Payroll Draft secret from the explicitly configured project",async()=>{
  await expect(readSecret("bizportal-payroll-draft-prod",{projectId:"secret-504012"}))
   .resolves.toBe("fixture-payroll-dsn");
  expect(requests).toContain(secretUrl);
 });
 it("keeps all other secret reads in the service-account project",async()=>{
  await expect(readSecret("cst-bizportal-prod-secret")).resolves.toBe("fixture-payroll-dsn");
  expect(requests).toContain("https://secretmanager.googleapis.com/v1/projects/cst-bizportal-prod/secrets/cst-bizportal-prod-secret/versions/latest:access");
 });
 it("rejects a project override for every other secret",async()=>{
  await expect(readSecret("cst-bizportal-prod-secret",{projectId:"secret-504012"}))
   .rejects.toThrow("GCP_SECRET_PROJECT_OVERRIDE_NOT_ALLOWED");
  expect(requests).toHaveLength(0);
 });
 it("rejects malformed project identifiers for the Payroll Draft secret",async()=>{
  await expect(readSecret("bizportal-payroll-draft-prod",{projectId:"https://example.test"}))
   .rejects.toThrow("GCP_SECRET_PROJECT_OVERRIDE_NOT_ALLOWED");
  expect(requests).toHaveLength(0);
 });
 it("rejects an empty project pin for the Payroll Draft secret",async()=>{
  await expect(readSecret("bizportal-payroll-draft-prod",{projectId:"   "}))
   .rejects.toThrow("GCP_SECRET_PROJECT_OVERRIDE_NOT_ALLOWED");
  expect(requests).toHaveLength(0);
 });
});
