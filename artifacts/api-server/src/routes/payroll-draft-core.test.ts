import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPayrollDraftInTransaction,applyPayrollSetupInTransaction,payrollSetupConfigurationDigest } from "./payroll-draft-core";
import { loadEffectivePayrollSetupPreview } from "./payroll-setup-effective-read";
import { buildEffectiveSetupPreview, deductionCodes } from "./payroll-setup-effective-preview";

vi.mock("./payroll-setup-effective-read",()=>({loadEffectivePayrollSetupPreview:vi.fn()}));

const draft={id:8,company_id:1,year:2026,month:11,status:"draft",posting_status:"pending",
 approved_at:null,accounting_entry_id:null,payment_entry_id:null};
type Client=Parameters<typeof createPayrollDraftInTransaction>[0];
type Setup=Extract<Awaited<ReturnType<typeof loadEffectivePayrollSetupPreview>>,{kind:"ok"}>;
const rows=(values:unknown[])=>({rows:values,rowCount:values.length});
function fixtureSetup():Setup{
 const employee={employeeId:101,firstName:"Synthetic",lastName:"Employee",
  baseSalary:"5000000.00",allowance:"100000.00",salaryEffectiveFrom:"2026-11-01"};
 const deduction=deductionCodes.map(code=>({employeeId:101,code,amount:"0.00",effectiveFrom:"2026-11-01"}));
 return {kind:"ok",allocations:new Map(),preview:{companyId:1,runId:8,year:2026,month:11,
  ...buildEffectiveSetupPreview([employee],deduction,2026,11)}} as Setup;
}
function createClient(options:{existing?:boolean;foreign?:boolean;occupied?:boolean;closed?:boolean;failInsert?:boolean}={}){
 const query=vi.fn(async(sql:string,args:unknown[]=[])=>{
  if(sql.includes("pg_advisory_xact_lock"))return rows([]);
  if(sql.includes("SELECT id FROM public.payroll_runs")&&sql.includes("month = $2"))
    return rows(options.existing?[{id:8}]:[]);
  if(sql.includes("INSERT INTO public.payroll_runs"))
    return rows([{...draft,company_id:options.foreign?2:1}]);
  if(sql.includes("FROM public.payroll_runs WHERE company_id=$1 AND id=$2"))
    return rows([{...draft,status:options.closed?"reviewed":"draft"}]);
  if(sql.includes("SELECT id FROM public.payroll_items"))
    return rows(options.occupied?[{id:11}]:[]);
  if(sql.includes("SELECT id FROM public.payroll_kasbon_auto_reservations"))return rows([]);
  if(sql.includes("INSERT INTO public.payroll_items"))
    return rows(options.failInsert?[]:[{id:11}]);
  if(sql.includes("INSERT INTO public.payroll_kasbon_auto_reservations"))return rows([{id:21}]);
  throw Error("UNEXPECTED_QUERY: "+sql);
 });
 return {query,client:{query} as unknown as Client};
}
const input={companyId:1,year:2026,month:11,notes:"Synthetic payroll draft"};
const mutations=(q:ReturnType<typeof createClient>["query"])=>q.mock.calls.filter(([sql])=>/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql));
describe("reusable payroll draft core, caller-owned transaction",()=>{
 beforeEach(()=>vi.resetAllMocks());
 it("serializes period creation and returns only a verified empty draft",async()=>{
  const {client,query}=createClient();
  expect(await createPayrollDraftInTransaction(client,input)).toMatchObject({kind:"created",row:draft});
  expect(query.mock.calls[0]?.[1]).toEqual([1,202611]);
  expect(mutations(query)).toHaveLength(1);
  expect(query.mock.calls.every(([sql])=>!/^\s*(BEGIN|COMMIT|ROLLBACK|SET|GRANT)\b/i.test(sql))).toBe(true);
 });
 it("rejects duplicate periods before INSERT",async()=>{
  const {client,query}=createClient({existing:true});
  expect(await createPayrollDraftInTransaction(client,input)).toEqual({kind:"exists"});
  expect(mutations(query)).toHaveLength(0);
 });
 it("rejects wrong-company database readback for caller rollback",async()=>{
  const {client}=createClient({foreign:true});
  await expect(createPayrollDraftInTransaction(client,input)).rejects.toThrow("PAYROLL_DRAFT_READBACK_INVALID");
 });
 it("rejects invalid periods and forged receipt marker before SQL",async()=>{
  const {client,query}=createClient();
  await expect(createPayrollDraftInTransaction(client,{...input,month:13})).rejects.toThrow("INVALID_PAYROLL_DRAFT_INPUT");
  await expect(createPayrollDraftInTransaction(client,{...input,notes:"[PAYROLL_SUPER_ADMIN_APPROVAL_V1] invalid"})).rejects.toThrow("INVALID_PAYROLL_DRAFT_INPUT");
  expect(query).not.toHaveBeenCalled();
 });
 it("applies the same verified projection without creating an approval, journal or payment",async()=>{
  const result=fixtureSetup();vi.mocked(loadEffectivePayrollSetupPreview).mockResolvedValue(result);
  const {client,query}=createClient();
  expect(await applyPayrollSetupInTransaction(client,{companyId:1,runId:8,expectedDigest:payrollSetupConfigurationDigest(result)}))
    .toEqual({kind:"applied",added:1,reserved:0});
  expect(mutations(query)).toHaveLength(1);
  expect(mutations(query)[0]?.[0]).toContain("INSERT INTO public.payroll_items");
  expect(mutations(query)[0]?.[1]).toEqual([8,101,"5000000.00","100000.00","5100000.00","0.00","0.00","0.00","0.00","0.00","0.00","5100000.00",1]);
  expect(query.mock.calls.every(([sql])=>!/^\s*(BEGIN|COMMIT|ROLLBACK|SET|GRANT)\b/i.test(sql))).toBe(true);
 });
 it("rejects changed digest and occupied draft without overwriting amounts",async()=>{
  const result=fixtureSetup();vi.mocked(loadEffectivePayrollSetupPreview).mockResolvedValue(result);
  const stale=createClient();
  expect(await applyPayrollSetupInTransaction(stale.client,{companyId:1,runId:8,expectedDigest:"a".repeat(64)})).toMatchObject({kind:"rejected",status:409});
  expect(mutations(stale.query)).toHaveLength(0);
  const occupied=createClient({occupied:true});
  expect(await applyPayrollSetupInTransaction(occupied.client,{companyId:1,runId:8,expectedDigest:payrollSetupConfigurationDigest(result)})).toMatchObject({kind:"rejected",status:409});
  expect(mutations(occupied.query)).toHaveLength(0);
 });
 it("rejects a reviewed period before reading salary configuration",async()=>{
  const {client,query}=createClient({closed:true});
  expect(await applyPayrollSetupInTransaction(client,{companyId:1,runId:8,expectedDigest:"b".repeat(64)})).toMatchObject({kind:"rejected",status:409});
  expect(loadEffectivePayrollSetupPreview).not.toHaveBeenCalled();
  expect(mutations(query)).toHaveLength(0);
 });
 it("throws when a draft item was not persisted so the caller must rollback",async()=>{
  const result=fixtureSetup();vi.mocked(loadEffectivePayrollSetupPreview).mockResolvedValue(result);
  const {client}=createClient({failInsert:true});
  await expect(applyPayrollSetupInTransaction(client,{companyId:1,runId:8,expectedDigest:payrollSetupConfigurationDigest(result)})).rejects.toThrow("PAYROLL_ITEM_NOT_INSERTED");
 });
});
