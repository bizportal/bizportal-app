// @vitest-environment jsdom
import React from "react";
import {cleanup,render,screen,waitFor} from "@testing-library/react";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {PayrollOwnerOverview} from "./PayrollOwnerOverview";

const example=()=>({
 companyId:1,year:2026,month:11,readOnly:true,
 source:"EFFECTIVE_PAYROLL_CONFIGURATION_REFERENCE",
 employeeCount:14,configuredCount:14,deductionConfiguredCount:14,readyCount:14,
 salary:{baseReference:"70780000.00",allowanceReference:"0.00",grossReference:"70780000.00",
  configuredDeductionsReference:"0.00"},
 kasbon:{sourceCount:19,employees:9,positiveBalanceSources:12,
  positiveBalanceReference:"45700000.00",eligibleAutoDeductionSources:0,
  reviewRequiredSources:12,balanceInconsistencies:0},
 canCreateDraft:false,canApprove:false,canPostJournal:false,canPay:false,
 actualPayrollCalculated:false,automaticKasbonIncluded:false
});
let fetcher:ReturnType<typeof vi.fn>;
beforeEach(()=>{
 fetcher=vi.fn(async()=>({ok:true,status:200,json:async()=>example()}));
 vi.stubGlobal("fetch",fetcher);
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe("CST Owner Payroll configuration preview in the existing OTP workspace",()=>{
 it("renders configured salary and cautions about unverified kasbon without password prompt",async()=>{
  render(<PayrollOwnerOverview companyId={1} year={2026} month={11}/>);
  await screen.findByText(/Rp\s*70\.780\.000/);
  expect(screen.getByText(/Rp\s*45\.700\.000/)).toBeTruthy();
  expect(screen.getByText("14/14 konfigurasi lengkap")).toBeTruthy();
  expect(screen.getByText(/12 catatan belum layak potong otomatis/)).toBeTruthy();
  expect(screen.getByText(/Bukan gaji bersih final atau jumlah pembayaran/)).toBeTruthy();
  expect(screen.getByText(/tidak ada password Payroll tambahan/)).toBeTruthy();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][0]).toBe("/api/payroll/owner-overview?companyId=1&year=2026&month=11");
  expect(fetcher.mock.calls[0][1]).toMatchObject({credentials:"include",cache:"no-store"});
 });
 it("stays hidden for other company scopes and makes no network request",()=>{
  render(<PayrollOwnerOverview companyId={2} year={2026} month={11}/>);
  expect(screen.queryByRole("region",{name:"Ringkasan gaji CST baca-saja"})).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
 });
 it.each([403,404])("is hidden when backend returns %i",async(status)=>{
  fetcher.mockResolvedValueOnce({ok:false,status,json:async()=>({})});
  render(<PayrollOwnerOverview companyId={1} year={2026} month={11}/>);
  await waitFor(()=>expect(screen.queryByRole("region",{name:"Ringkasan gaji CST baca-saja"})).toBeNull());
 });
 it("handles backend outage without changing financial controls or exposing errors",async()=>{
  fetcher.mockResolvedValueOnce({ok:false,status:503,json:async()=>({code:"PROD_DOWN"})});
  render(<PayrollOwnerOverview companyId={1} year={2026} month={11}/>);
  await screen.findByText(/Ringkasan baca-saja sementara tidak tersedia/);
  expect(screen.queryByText("PROD_DOWN")).toBeNull();
 });
 it("rejects any response that would authorize a payroll financial writer",async()=>{
  fetcher.mockResolvedValueOnce({ok:true,status:200,json:async()=>({...example(),canPay:true})});
  render(<PayrollOwnerOverview companyId={1} year={2026} month={11}/>);
  await screen.findByText(/Ringkasan baca-saja sementara tidak tersedia/);
  expect(screen.queryByText(/Rp\s*70\.780\.000/)).toBeNull();
 });
 it("does not show a previous period when selection switches",async()=>{
  const {rerender}=render(<PayrollOwnerOverview companyId={1} year={2026} month={11}/>);
  await screen.findByText(/Rp\s*70\.780\.000/);
  fetcher.mockResolvedValueOnce({ok:true,status:200,json:async()=>({...example(),month:12,
   salary:{...example().salary,grossReference:"60000000.00"}})});
  rerender(<PayrollOwnerOverview companyId={1} year={2026} month={12}/>);
  await screen.findByText(/Rp\s*60\.000\.000/);
  expect(screen.queryByText(/Rp\s*70\.780\.000/)).toBeNull();
 });
});

[executed on device: srv1792369 (0891e23a-6a6b-4f8c-a16a-962e888e2014)]