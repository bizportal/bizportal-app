// @vitest-environment jsdom
import React from "react";
import {afterEach,describe,expect,it,vi} from "vitest";
import {cleanup,fireEvent,render,screen,waitFor} from "@testing-library/react";
import {PayrollSetupPreview} from "./PayrollSetupPreview";
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const props={companyId:1,runId:8,year:2026,month:11};
const attendanceSummary={presentDays:0,lateDays:0,sickDays:0,permittedDays:0,leaveDays:0,
  absentDays:0,recordedDays:0,simulatedDays:0,withoutClockTimes:0};
const attendanceTotals={recordedDays:0,simulatedDays:0,employeesWithRecords:0,payrollEligibleRecordedRows:0};
const payload={...props,readOnly:true,persisted:false,canMaterialize:false,readyForPayment:false,
  attendanceIsPayEvidence:false,attendanceAffectsSalaryCalculation:false,attendanceTotals,
  employeeCount:1,configuredCount:0,missingSalaryCount:1,missingDeductionConfigCount:1,invalidCount:0,
  attendanceIsPayEvidence:false,attendanceAffectsSalaryCalculation:false,
  attendanceTotals:{recordedDays:0,simulatedDays:0,employeesWithRecords:0,attendanceIncludedRecordedDays:0},
  rows:[{employeeId:21,employeeName:"QA Employee",gross:null,net:null,
    deductions:{kasbon_deduction:null},issues:["STRUKTUR_GAJI_BELUM_ADA"],
    attendanceIncludedInPayrollTotals:true,
    attendanceSummary:{presentDays:0,lateDays:0,sickDays:0,permittedDays:0,leaveDays:0,
      absentDays:0,recordedDays:0,simulatedDays:0,withoutClockTimes:0}}]};
  rows:[{employeeId:21,employeeName:"QA Employee",gross:null,net:null,deductions:{kasbon_deduction:null},
    issues:["STRUKTUR_GAJI_BELUM_ADA"],payrollEligible:true,attendanceSummary}]};
const attendanceSummary={presentDays:0,lateDays:0,sickDays:0,permittedDays:0,leaveDays:0,absentDays:0,
  recordedDays:0,simulatedDays:0,withoutClockTimes:0};
const attendanceTotals={recordedDays:0,simulatedDays:0,employeesWithRecords:0,payrollEligibleRecordedRows:0};
const previewRow={payrollEligible:true,attendanceSummary};
const payload={...props,readOnly:true,persisted:false,canMaterialize:false,readyForPayment:false,
  attendanceTotals,attendanceIsPayEvidence:false,attendanceAffectsSalaryCalculation:false,
  employeeCount:1,configuredCount:0,missingSalaryCount:1,missingDeductionConfigCount:1,invalidCount:0,
  rows:[{...previewRow,employeeId:21,employeeName:"QA Employee",gross:null,net:null,deductions:{kasbon_deduction:null},issues:["STRUKTUR_GAJI_BELUM_ADA"]}]};
describe("PayrollSetupPreview read-only UI",()=>{
  it("loads only on click and labels unknown salary instead of zero",async()=>{
    const request=vi.fn(async()=>({ok:true,json:async()=>payload}));vi.stubGlobal("fetch",request);
    render(<PayrollSetupPreview {...props}/>);
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"Tampilkan pratinjau"}));
    expect(await screen.findByText("QA Employee")).toBeTruthy();
    expect(screen.getAllByText("Belum tersedia")).toHaveLength(3);
    expect(screen.getByText("Struktur gaji belum ada")).toBeTruthy();
    expect(request).toHaveBeenCalledWith("/api/payroll/runs/8/setup-preview?companyId=1",expect.objectContaining({credentials:"include",cache:"no-store"}));
    expect(screen.queryByText("Simpan")).toBeNull();
  });
  it("applies only an explicitly confirmed complete preview with its exact digest",async()=>{
    const verified={...payload,configuredCount:1,missingSalaryCount:0,missingDeductionConfigCount:0,
      canApplySetup:true,applySetupStatus:"ready",digest:"a".repeat(64),
      rows:[{employeeId:21,employeeName:"QA Employee",gross:"5100000.00",net:"4450000.00",
        deductions:{kasbon_deduction:"500000.00"},issues:[],attendanceIncludedInPayrollTotals:true,
        attendanceSummary:{presentDays:0,lateDays:0,sickDays:0,permittedDays:0,leaveDays:0,
          absentDays:0,recordedDays:0,simulatedDays:0,withoutClockTimes:0}}]};
        deductions:{kasbon_deduction:"500000.00"},issues:[],payrollEligible:true,attendanceSummary}]};
      rows:[{...previewRow,employeeId:21,employeeName:"QA Employee",gross:"5100000.00",net:"4450000.00",
        deductions:{kasbon_deduction:"500000.00"},issues:[]}]};
    const request=vi.fn(async(_url:string,opts?:RequestInit)=>({ok:true,json:async()=>opts?.method==="POST"?
      {companyId:1,runId:8,added:1,appliedToDraft:true,approved:false,posted:false,paid:false,
        settledKasbon:false,readyForPayment:false}:verified}));
    const confirm=vi.fn(()=>false);
    vi.stubGlobal("fetch",request);vi.stubGlobal("confirm",confirm);
    const refreshed=vi.fn(async()=>{});
    render(<PayrollSetupPreview {...props} onApplied={refreshed}/>);
    fireEvent.click(screen.getByRole("button",{name:"Tampilkan pratinjau"}));
    const apply=await screen.findByRole("button",{name:"Terapkan ke Draft Payroll"});
    fireEvent.click(apply);expect(request).toHaveBeenCalledTimes(1);
    confirm.mockReturnValue(true);
    fireEvent.click(apply);
    await waitFor(()=>expect(refreshed).toHaveBeenCalledTimes(1));
    expect(request).toHaveBeenLastCalledWith("/api/payroll/runs/8/apply-setup?companyId=1",
      expect.objectContaining({method:"POST",body:JSON.stringify({expectedDigest:"a".repeat(64),confirm:true})}));
    expect(await screen.findByText("Konfigurasi diterapkan ke Draft. Kasbon hanya direservasi, belum ada pembayaran.")).toBeTruthy();
  });
  it("does not expose the apply control for incomplete setup even with a contradictory readiness flag",async()=>{
    const request=vi.fn(async()=>({ok:true,json:async()=>({...payload,canApplySetup:true,digest:"a".repeat(64)})}));
    vi.stubGlobal("fetch",request);
    render(<PayrollSetupPreview {...props}/>);
    fireEvent.click(screen.getByRole("button",{name:"Tampilkan pratinjau"}));
    expect(await screen.findByText("QA Employee")).toBeTruthy();
    expect(screen.queryByRole("button",{name:"Terapkan ke Draft Payroll"})).toBeNull();
  });
  it("does not offer apply to legacy sessions even when the salary data is complete",async()=>{
    const request=vi.fn(async()=>({ok:true,json:async()=>({...payload,configuredCount:1,
      missingSalaryCount:0,missingDeductionConfigCount:0,canApplySetup:false,
      applySetupStatus:"signed_session_required",digest:"a".repeat(64),
      rows:[{employeeId:21,employeeName:"QA Employee",gross:"5000000.00",net:"5000000.00",
        deductions:{kasbon_deduction:"0.00"},issues:[],attendanceIncludedInPayrollTotals:true,
        attendanceSummary:{presentDays:0,lateDays:0,sickDays:0,permittedDays:0,leaveDays:0,
          absentDays:0,recordedDays:0,simulatedDays:0,withoutClockTimes:0}}]})}));
        deductions:{kasbon_deduction:"0.00"},issues:[],payrollEligible:true,attendanceSummary}]})}));
      rows:[{...previewRow,employeeId:21,employeeName:"QA Employee",gross:"5000000.00",net:"5000000.00",deductions:{kasbon_deduction:"0.00"},issues:[]}]})}));    vi.stubGlobal("fetch",request);
    render(<PayrollSetupPreview {...props}/>);
    fireEvent.click(screen.getByRole("button",{name:"Tampilkan pratinjau"}));
    expect(await screen.findByText("Masuk kembali dengan OTP email untuk menerapkan Draft.")).toBeTruthy();
    expect(screen.queryByRole("button",{name:"Terapkan ke Draft Payroll"})).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("does not render a foreign or materializable response",async()=>{
    const request=vi.fn(async()=>({ok:true,json:async()=>({...payload,companyId:2})}));vi.stubGlobal("fetch",request);
    render(<PayrollSetupPreview {...props}/>);
    fireEvent.click(screen.getByRole("button",{name:"Tampilkan pratinjau"}));
    expect(await screen.findByRole("alert")).toBeTruthy();
    await waitFor(()=>expect(screen.queryByText("QA Employee")).toBeNull());
  });
});
