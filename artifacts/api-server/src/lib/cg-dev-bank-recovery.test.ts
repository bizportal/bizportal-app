import { beforeEach,afterEach,describe,expect,it,vi } from "vitest";
import crypto from "node:crypto";
const m=vi.hoisted(()=>({query:vi.fn(),clientQuery:vi.fn(),release:vi.fn(),read:vi.fn(),write:vi.fn(),runtime:vi.fn(),connect:vi.fn()}));
vi.mock("@workspace/db",()=>({pool:{query:m.query,connect:m.connect},getRuntimeDatabaseUrl:m.runtime}));
vi.mock("./google-sheets",()=>({readSpreadsheetValues:m.read,writeSpreadsheetValues:m.write,spreadsheetCellRange:vi.fn()}));
import {recoverExistingDevBankSheet} from "./bank-sheet-sync";
const config={id:2,company_id:1,sheet_id:"synthetic-sheet",tab_name:"mutasidev",label:"QA",bank_account_id:7,bank_account_number:null,account_type:"bank"};
const canonical=crypto.createHash("sha256").update("1|7|2026-12-21|0|9000000|QA CORPORATE").digest("hex");
const row={id:9,mutation_key:"QA-KEY",canonical_key:"old-key",transaction_date:"2026-12-21",description:"QA Corporate",amount:"90000",credit_amount:"90000",debit_amount:"0",status:"unmatched",reconciliation_status:null,accounting_posted:false,journal_entry_id:null,matched_payment_id:null,matched_order_id:null,linked_transaction_type:null,linked_transaction_id:null,suspected_duplicate:false,sheet_config_id:null,import_batch_id:null,import_row_id:null,used:false,source_classification:"unknown"};
let item: Omit<typeof row, 'sheet_config_id'> & {sheet_config_id:number|null}={...row};
const keys=["APP_ENV","BIZPORTAL_CG_MANUAL_BANK_RECOVERY_DEV"] as const;
const env=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
beforeEach(()=>{
 vi.clearAllMocks();item={...row};process.env.APP_ENV="development";process.env.BIZPORTAL_CG_MANUAL_BANK_RECOVERY_DEV="true";
 m.runtime.mockResolvedValue("postgresql://postgres.xssrfshdrtdfupgqwfdw:synthetic@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres?sslmode=require");
 m.query.mockResolvedValue({rows:[config]});m.connect.mockResolvedValue({query:m.clientQuery,release:m.release});
 m.read.mockResolvedValue([["Tanggal","Keterangan","Debit","Kredit","mutation_key"],["2026-12-21","QA Corporate","0","90000","QA-KEY"]]);
 m.clientQuery.mockImplementation(async(sql:string)=>{
  if(sql.includes("current_user::text"))return {rows:[{actor:"postgres",login:"postgres"}]};
  if(sql.includes("from public.bank_sheet_configs config"))return {rows:[config]};
  if(sql.includes("from public.bank_mutations m where"))return {rows:[item]};
  if(sql.includes("as conflict"))return {rows:[{conflict:false}]};
  if(sql.includes("update public.bank_mutations set"))return {rows:[{id:9}]};
  if(sql.includes("select id from sport_center.cg_dev_bank_sync_proofs"))return {rows:[{id:1}]};
  return {rows:[]};
 });
});
afterEach(()=>{for(const k of keys){if(env[k]===undefined)delete process.env[k];else process.env[k]=env[k];}});
describe("one-time Corporate GYM existing DEV sheet recovery",()=>{
 it("previews exact existing source without writes",async()=>{
  const r=await recoverExistingDevBankSheet(2);
  expect(r).toMatchObject({mode:"preview",sourceRows:1,eligible:1,held:0,verified:0,workerActivated:false,sheetWriteback:false,newMutations:0});
  expect(m.clientQuery.mock.calls.some(x=>/^(update|insert|lock)/i.test(String(x[0])))).toBe(false);
  expect(m.write).not.toHaveBeenCalled();
 });
 it("uses exact preview manifest, updates provenance only and records proof without enabling config",async()=>{
  const preview=await recoverExistingDevBankSheet(2);
  const result=await recoverExistingDevBankSheet(2,preview.manifest);
  expect(result).toMatchObject({mode:"recovered",verified:1,newMutations:0,sheetWriteback:false});
  const update=m.clientQuery.mock.calls.find(x=>String(x[0]).startsWith("update public.bank_mutations set"));
  expect(update?.[1]).toContain(canonical);
  expect(String(update?.[0]).split("where")[0]).not.toMatch(/amount|transaction_date|bank_account_id|status=/);
  expect(m.clientQuery.mock.calls.some(x=>String(x[0]).startsWith("insert into public.bank_mutations"))).toBe(false);
  expect(m.clientQuery.mock.calls.some(x=>String(x[0]).includes("update public.bank_sheet_configs"))).toBe(false);
  expect(m.write).not.toHaveBeenCalled();
 });
 it("rejects drift and different config and never creates mutation",async()=>{
  const preview=await recoverExistingDevBankSheet(2);
  item={...row,sheet_config_id:5};
  const blocked=await recoverExistingDevBankSheet(2);expect(blocked.eligible).toBe(0);
  await expect(recoverExistingDevBankSheet(2,preview.manifest)).rejects.toThrow("CG_RECOVERY_MANIFEST_CHANGED");
  expect(m.clientQuery.mock.calls.some(x=>/^update public.bank_mutations/.test(String(x[0])))).toBe(false);
 });
 it("refuses wrong amount or approved evidence even when Sheet key matches",async()=>{
  item={...row,amount:"90001"};expect((await recoverExistingDevBankSheet(2)).eligible).toBe(0);
  item={...row,used:true};expect((await recoverExistingDevBankSheet(2)).eligible).toBe(0);
 });
 it("refuses PROD and opposite-project connection before touching source",async()=>{
  process.env.APP_ENV="production";await expect(recoverExistingDevBankSheet(2)).rejects.toThrow("CG_RECOVERY_DEV_ONLY");
  process.env.APP_ENV="development";m.runtime.mockResolvedValue("postgresql://postgres.nzdweipzckfszczzqtuw:synthetic@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres?sslmode=require");
  await expect(recoverExistingDevBankSheet(2)).rejects.toThrow("CG_RECOVERY_DB_TARGET_INVALID");
  expect(m.query).not.toHaveBeenCalled();expect(m.read).not.toHaveBeenCalled();
 });
});
