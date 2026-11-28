// @vitest-environment jsdom
import React from "react";
import {afterEach,describe,expect,it,vi} from "vitest";
import {cleanup,fireEvent,render,screen,waitFor} from "@testing-library/react";
import {PayrollBulkSetup} from "./payroll-bulk-setup";
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const people=[{id:21,firstName:"Fixture",lastName:"One"}];
function setup(){
  render(<PayrollBulkSetup companyId={1} employees={people} canEdit={true} onSaved={vi.fn()}/>);
  fireEvent.click(screen.getByRole("button",{name:"Buat Template 1 Karyawan"}));
  const input=screen.getByRole("textbox",{name:"Tabel massal gaji dan potongan"}) as HTMLTextAreaElement;
  const header=input.value.split("\n")[0];
  fireEvent.change(screen.getByLabelText("Tanggal berlaku"),{target:{value:"2026-11-01"}});
  return {input,header};
}
describe("restored bulk configuration",()=>{
  it("keeps unconfirmed amounts blank and rejects incorrect employee name",()=>{
    const {input,header}=setup();
    const verify=screen.getByRole("button",{name:"Periksa Semua Nominal"});
    fireEvent.click(verify);expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.change(input,{target:{value:header+"\n21\tOther Person\t5000000\t100000\t0\t100000\t50000\t0\t0\tSynthetic source"}});
    fireEvent.click(verify);expect(screen.getByRole("alert").textContent).toContain("tidak cocok");
  });
  it("requires local preview and explicit confirmation; rollback does not claim persistence",async()=>{
    const request=vi.fn(async()=>({ok:true,json:async()=>({companyId:1,effectiveFrom:"2026-11-01",savedEmployees:1,savedSalaryProfiles:1,savedDeductionSettings:5,
      grossSalary:"5100000.00",totalDeductions:"150000.00",netSalary:"4950000.00",exactReadback:true,dryRun:true,persisted:false,
      appliedToPayroll:false,settledCashAdvance:false,posted:false,paid:false})}));
    vi.stubGlobal("fetch",request);
    const {input,header}=setup();
    fireEvent.change(input,{target:{value:header+"\n21\tFixture One\t5000000\t100000\t0\t100000\t50000\t0\t0\tSynthetic source"}});
    fireEvent.click(screen.getByRole("button",{name:"Periksa Semua Nominal"}));
    expect(request).not.toHaveBeenCalled();
    const test=screen.getByRole("button",{name:"Uji Simpan (Rollback)"}) as HTMLButtonElement;
    expect(test.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(test);
    await waitFor(()=>expect(screen.getByRole("status").textContent).toContain("Uji rollback berhasil"));
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("/api/payroll/setup/complete-batch?companyId=1",expect.objectContaining({method:"PUT",body:expect.stringContaining('"dryRun":true')}));
  });
});
