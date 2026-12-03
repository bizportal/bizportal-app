// @vitest-environment jsdom
import React from "react";
import {cleanup,fireEvent,render,screen,waitFor} from "@testing-library/react";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";

const state=vi.hoisted(()=>({company:1,allowed:false,attendance:false,production:false,wrongScope:false,fail:false,status:"draft"}));
vi.mock("@/components/layout/AppShell",()=>({AppShell:({children}: {children:React.ReactNode})=><>{children}</>}));
vi.mock("@/contexts/CompanyContext",()=>({useCompany:()=>({
 activeCompany:{companyName:"Fixture company "+state.company},activeCompanyId:state.company,isConsolidated:false,isLoading:false,
})}));
vi.mock("./PayrollSetupPreview",()=>({PayrollSetupPreview:()=>null}));
vi.mock("./PayrollLegacySalaryComparison",()=>({PayrollLegacySalaryComparison:()=>null}));
vi.mock("./PayrollDailySourceReference",()=>({PayrollDailySourceReference:()=>null}));
vi.mock("./payroll-components",()=>({default:()=>null}));
vi.mock("./PayrollPayslip",()=>({PayrollPayslip:()=>null}));
import PayrollWorkspace from "./payroll";

const run=(company:number)=>({id:8,companyId:company,month:11,year:2026,status:state.status,
 postingStatus:state.status==="approved"?"posted":"pending",approvalType:state.status==="reviewed"?"super_admin":null});
let fetcher:ReturnType<typeof vi.fn>;
beforeEach(()=>{
 Object.assign(state,{company:1,allowed:false,attendance:false,production:false,wrongScope:false,fail:false,status:"draft"});
 fetcher=vi.fn(async(url:string)=>{
  const company=Number(new URL(url,"https://fixture.example.test").searchParams.get("companyId"));
  if(url.includes("/capabilities?")){
   if(state.fail)return {ok:false,status:503,json:async()=>({message:"Runtime readiness unavailable"})};
   return {ok:true,json:async()=>({companyId:state.wrongScope?company+1:company,
    canCreateDraft:false,canEditItems:false,canReviewApproval:state.allowed,canPostAccounting:state.allowed,
    canPreviewRunAttendance:state.attendance,draftEnvironment:state.production?"production":undefined})};
  }
  if(url.includes("/runs/8?"))return {ok:true,json:async()=>({run:run(company),items:[]})};
  if(url.includes("/runs?"))return {ok:true,json:async()=>({runs:[run(company)]})};
  throw Error("Unexpected request "+url);
 });
 vi.stubGlobal("fetch",fetcher);
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
async function selectRun(){
 fireEvent.click(await screen.findByRole("button",{name:/11\/2026.*#8/}));
 await screen.findByText("Pembayaran karyawan tercatat: 0/0.",{exact:false});
}
const panel=()=>screen.queryByRole("region",{name:"Persetujuan Payroll Super Admin"});
describe("Payroll workspace capability refresh",()=>{
 it("reveals approval only after server grants current capability, then removes it on revocation",async()=>{
  render(<PayrollWorkspace/>);await selectRun();expect(panel()).toBeNull();
  state.allowed=true;fireEvent.click(screen.getByRole("button",{name:"Refresh"}));
  await screen.findByRole("region",{name:"Persetujuan Payroll Super Admin"});
  state.allowed=false;fireEvent.click(screen.getByRole("button",{name:"Refresh"}));
  await waitFor(()=>expect(panel()).toBeNull());
  await waitFor(()=>expect((screen.getByRole("button",{name:"Refresh"}) as HTMLButtonElement).disabled).toBe(false));
  expect(fetcher.mock.calls.filter(([url])=>String(url).includes("/capabilities?"))).toHaveLength(3);
 });
 it("does not retain approval capability after a failed readiness refresh",async()=>{
  state.allowed=true;render(<PayrollWorkspace/>);await selectRun();
  await screen.findByRole("region",{name:"Persetujuan Payroll Super Admin"});
  state.fail=true;fireEvent.click(screen.getByRole("button",{name:"Refresh"}));
  await screen.findByText("Runtime readiness unavailable");
  expect(panel()).toBeNull();
 });
 it("rejects a capability response for another company and never mounts the financial controls",async()=>{
  state.allowed=true;state.wrongScope=true;render(<PayrollWorkspace/>);
  await screen.findByText("Lingkup kapabilitas Payroll tidak cocok.");
  expect(panel()).toBeNull();
 });
 it("does not mount posting controls when a reviewed period has no server capability",async()=>{
  state.status="reviewed";render(<PayrollWorkspace/>);await selectRun();
  expect(screen.queryByRole("region",{name:"Posting jurnal akrual Payroll"})).toBeNull();
  expect(screen.getByText(/Runtime jurnal akrual khusus belum siap/)).toBeTruthy();
 });
 it("shows approved Payroll attendance independently of disabled Draft and financial capabilities",async()=>{
  state.status="approved";state.attendance=true;
  render(<PayrollWorkspace/>);await selectRun();
  expect(screen.getByRole("region",{name:"Rekap absensi periode Payroll"})).toBeTruthy();
  expect(screen.getByRole("button",{name:"Tampilkan rekap absensi"})).toBeTruthy();
  expect((screen.getByRole("button",{name:"Buat Draft (Belum Aktif)"}) as HTMLButtonElement).disabled).toBe(true);
  expect(panel()).toBeNull();
  expect(screen.queryByRole("region",{name:"Posting jurnal akrual Payroll"})).toBeNull();
  expect(fetcher.mock.calls.some(([url])=>String(url).includes("/attendance-preview?"))).toBe(false);
 });
 it("removes attendance when the server revokes its read capability",async()=>{
  state.status="approved";state.attendance=true;
  render(<PayrollWorkspace/>);await selectRun();
  expect(screen.getByRole("region",{name:"Rekap absensi periode Payroll"})).toBeTruthy();
  state.attendance=false;fireEvent.click(screen.getByRole("button",{name:"Refresh"}));
  await waitFor(()=>expect(screen.queryByRole("region",{name:"Rekap absensi periode Payroll"})).toBeNull());
 });
 it("does not mount DEV attendance on a production capability response",async()=>{
  state.status="approved";state.attendance=true;state.production=true;
  render(<PayrollWorkspace/>);await selectRun();
  expect(screen.queryByRole("region",{name:"Rekap absensi periode Payroll"})).toBeNull();
 });
});
