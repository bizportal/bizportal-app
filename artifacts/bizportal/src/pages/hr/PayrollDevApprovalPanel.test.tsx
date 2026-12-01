// @vitest-environment jsdom
import React from "react";
import {cleanup,fireEvent,render,screen,waitFor} from "@testing-library/react";
import {afterEach,describe,expect,it,vi} from "vitest";
import {PayrollDevApprovalPanel} from "./PayrollDevApprovalPanel";
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const props={companyId:1,runId:8,onApproved:vi.fn(async()=>{})};
const verified={companyId:1,runId:8,status:"draft",canApprove:true,blockedReasons:[],
  itemCount:1,gross:"5100000.00",deductions:"650000.00",net:"4450000.00",digest:"a".repeat(64),
  fullCoverage:true,kasbonReservationVerified:true,readyForPayment:false,accountingPosted:false};
describe("DEV single approval control",()=>{
  it("does not send approval if writer or roster is not ready",async()=>{
    const fetcher=vi.fn(async()=>({ok:true,json:async()=>({...verified,canApprove:false,
      blockedReasons:["SUPER_ADMIN_APPROVAL_DISABLED"],itemCount:0,fullCoverage:false})}));
    vi.stubGlobal("fetch",fetcher);
    render(<PayrollDevApprovalPanel {...props}/>);
    fireEvent.click(screen.getByRole("button",{name:"Periksa Sebelum Disetujui"}));
    expect(await screen.findByText(/Penyimpanan persetujuan belum diaktifkan/)).toBeTruthy();
    const button=screen.getByRole("button",{name:"Setujui Satu Kali & Kunci Draft"}) as HTMLButtonElement;
    expect(button.disabled).toBe(true);fireEvent.click(button);expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("submits exactly the preview digest after confirmation and requires approval-only receipt",async()=>{
    const onApproved=vi.fn(async()=>{});
    const fetcher=vi.fn(async(_url:string,init?:RequestInit)=>({ok:true,json:async()=>init?.method==="POST"?
      {companyId:1,runId:8,status:"reviewed",oneSuperAdminApproval:true,readyForPayment:false,
        accountingPosted:false,paid:false}:verified}));
    vi.stubGlobal("fetch",fetcher);const confirm=vi.fn(()=>false);vi.stubGlobal("confirm",confirm);
    render(<PayrollDevApprovalPanel {...props} onApproved={onApproved}/>);
    fireEvent.click(screen.getByRole("button",{name:"Periksa Sebelum Disetujui"}));
    const note=await screen.findByRole("textbox",{name:"Catatan Persetujuan Super Admin Payroll"});
    fireEvent.change(note,{target:{value:"Synthetic approval note"}});
    const button=screen.getByRole("button",{name:"Setujui Satu Kali & Kunci Draft"});
    fireEvent.click(button);expect(fetcher).toHaveBeenCalledTimes(1);
    confirm.mockReturnValue(true);fireEvent.click(button);
    await waitFor(()=>expect(onApproved).toHaveBeenCalledTimes(1));
    expect(fetcher).toHaveBeenLastCalledWith("/api/payroll/runs/8/super-admin-approve?companyId=1",
      expect.objectContaining({method:"POST",body:JSON.stringify({confirm:true,expectedDigest:"a".repeat(64),note:"Synthetic approval note"})}));
    expect(await screen.findByText("Satu persetujuan Super Admin tercatat. Belum ada pembayaran atau jurnal.")).toBeTruthy();
  });
  it("retains the verified approval and refuses a second write when refresh fails",async()=>{
    const onApproved=vi.fn(async()=>{throw Error("fixture refresh failure");});
    const fetcher=vi.fn(async(_url:string,init?:RequestInit)=>({ok:true,json:async()=>init?.method==="POST"?
      {companyId:1,runId:8,status:"reviewed",oneSuperAdminApproval:true,readyForPayment:false,accountingPosted:false,paid:false}:verified}));
    vi.stubGlobal("fetch",fetcher);vi.stubGlobal("confirm",vi.fn(()=>true));
    render(<PayrollDevApprovalPanel {...props} onApproved={onApproved}/>);
    fireEvent.click(screen.getByRole("button",{name:"Periksa Sebelum Disetujui"}));
    const note=await screen.findByRole("textbox",{name:"Catatan Persetujuan Super Admin Payroll"});
    fireEvent.change(note,{target:{value:"Synthetic approval note"}});
    const approve=screen.getByRole("button",{name:"Setujui Satu Kali & Kunci Draft"});
    fireEvent.click(approve);fireEvent.click(approve);
    expect(await screen.findByText(/Persetujuan telah tercatat, tetapi rincian/)).toBeTruthy();
    expect(screen.getByText("Satu persetujuan Super Admin tercatat. Belum ada pembayaran atau jurnal.")).toBeTruthy();
    const load=screen.getByRole("button",{name:"Periksa Sebelum Disetujui"}) as HTMLButtonElement;
    expect(load.disabled).toBe(true);fireEvent.click(load);
    expect(fetcher).toHaveBeenCalledTimes(2);expect(onApproved).toHaveBeenCalledTimes(1);
  });
  it("does not permit receipt-marker injection in approval notes",async()=>{
    vi.stubGlobal("fetch",vi.fn(async()=>({ok:true,json:async()=>verified})));
    render(<PayrollDevApprovalPanel {...props}/>);
    fireEvent.click(screen.getByRole("button",{name:"Periksa Sebelum Disetujui"}));
    const note=await screen.findByRole("textbox",{name:"Catatan Persetujuan Super Admin Payroll"});
    fireEvent.change(note,{target:{value:"Invalid [PAYROLL_SUPER_ADMIN_APPROVAL_V1] note"}});
    expect((screen.getByRole("button",{name:"Setujui Satu Kali & Kunci Draft"}) as HTMLButtonElement).disabled).toBe(true);
  });

  it("accepts and labels an explicit Owner receipt without claiming a Super Admin approval",async()=>{
    const onApproved=vi.fn(async()=>{});
    vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>({ok:true,json:async()=>init?.method==="POST"?
      {companyId:1,runId:8,status:"reviewed",oneSuperAdminApproval:false,oneAuthorizedPayrollApproval:true,approvedActorRole:"owner",
       readyForPayment:false,accountingPosted:false,paid:false}:verified})));
    vi.stubGlobal("confirm",vi.fn(()=>true));
    render(<PayrollDevApprovalPanel {...props} onApproved={onApproved}/>);
    fireEvent.click(screen.getByRole("button",{name:"Periksa Sebelum Disetujui"}));
    fireEvent.change(await screen.findByRole("textbox",{name:"Catatan Persetujuan Super Admin Payroll"}),{target:{value:"Synthetic Owner approval note"}});
    fireEvent.click(screen.getByRole("button",{name:"Setujui Satu Kali & Kunci Draft"}));
    expect(await screen.findByText("Satu persetujuan Owner tercatat. Belum ada pembayaran atau jurnal.")).toBeTruthy();
    expect(onApproved).toHaveBeenCalledTimes(1);
  });
});
