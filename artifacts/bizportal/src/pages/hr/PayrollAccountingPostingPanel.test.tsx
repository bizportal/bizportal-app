// @vitest-environment jsdom
import React from "react";
import {afterEach,describe,expect,it,vi} from "vitest";
import {cleanup,fireEvent,render,screen,waitFor} from "@testing-library/react";
import {PayrollAccountingPostingPanel} from "./PayrollAccountingPostingPanel";
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const preview={companyId:1,runId:8,status:"reviewed",approvedSnapshotMatches:true,digest:"a".repeat(64),
  itemCount:19,gross:"100000.00",deductions:"10000.00",net:"90000.00",
  blockedReasons:["RUN_NOT_CLEAN_DRAFT"],readyForPayment:false,accountingPosted:false};
describe("PayrollAccountingPostingPanel",()=>{
  it("requires a matching approved snapshot, a date and explicit confirmation",async()=>{
    const changed=vi.fn(async()=>{});
    const fetcher=vi.fn(async(_url:string,opts?:RequestInit)=>({ok:true,json:async()=>opts?.method==="POST"?
      {companyId:1,runId:8,ok:true,entryId:71,accountingPosted:true,salaryPaid:false}:preview}));
    vi.stubGlobal("fetch",fetcher);vi.stubGlobal("confirm",vi.fn(()=>true));
    render(<PayrollAccountingPostingPanel companyId={1} runId={8} canPostAccounting onPosted={changed}/>);
    fireEvent.click(screen.getByRole("button",{name:"Periksa snapshot yang disetujui"}));
    const post=await screen.findByRole("button",{name:"Posting Jurnal Akrual"});
    expect((post as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Tanggal jurnal akrual"),{target:{value:"2026-11-30"}});
    fireEvent.click(post);
    await waitFor(()=>expect(changed).toHaveBeenCalledTimes(1));
    expect(fetcher).toHaveBeenLastCalledWith("/api/payroll/runs/8/post-accounting?companyId=1",expect.objectContaining({
      method:"POST",body:JSON.stringify({expectedDigest:preview.digest,postingDate:"2026-11-30"})}));
    expect(await screen.findByText("Jurnal akrual tercatat. Gaji belum dibayar.")).toBeTruthy();
  });
  it("shows only bounded backend error code for a failed preview",async()=>{
    vi.stubGlobal("fetch",vi.fn(async()=>({ok:false,status:503,json:async()=>({code:"PAYROLL_POSTING_UNAVAILABLE",message:"Posting Payroll belum tersedia atau gagal."})})));
    render(<PayrollAccountingPostingPanel companyId={1} runId={8} canPostAccounting onPosted={async()=>{}}/>);
    fireEvent.click(screen.getByRole("button",{name:"Periksa snapshot yang disetujui"}));
    expect((await screen.findByRole("alert")).textContent).toContain("PAYROLL_POSTING_UNAVAILABLE");
  });
  it("shows bounded DEV posting reason but not arbitrary backend diagnostics",async()=>{
    const fetcher=vi.fn(async(_url:string,opts?:RequestInit)=>opts?.method==="POST"?
      {ok:false,status:503,json:async()=>({code:"PAYROLL_POSTING_UNAVAILABLE",message:"Posting Payroll belum tersedia atau gagal.",diagnostic:{stage:"transaction",reason:"integrity_guard",sql:"SECRET"}})}:
      {ok:true,json:async()=>preview});
    vi.stubGlobal("fetch",fetcher);vi.stubGlobal("confirm",vi.fn(()=>true));
    render(<PayrollAccountingPostingPanel companyId={1} runId={8} canPostAccounting onPosted={async()=>{}}/>);
    fireEvent.click(screen.getByRole("button",{name:"Periksa snapshot yang disetujui"}));
    const post=await screen.findByRole("button",{name:"Posting Jurnal Akrual"});
    fireEvent.change(screen.getByLabelText("Tanggal jurnal akrual"),{target:{value:"2026-11-30"}});
    fireEvent.click(post);
    const alert=await screen.findByRole("alert");
    expect(alert.textContent).toContain("transaction: integrity_guard");
    expect(alert.textContent).not.toContain("SECRET");
  });
  it("refuses a changed approved snapshot",async()=>{
    vi.stubGlobal("fetch",vi.fn(async()=>({ok:true,json:async()=>({...preview,approvedSnapshotMatches:false})})));
    render(<PayrollAccountingPostingPanel companyId={1} runId={8} canPostAccounting onPosted={async()=>{}}/>);
    fireEvent.click(screen.getByRole("button",{name:"Periksa snapshot yang disetujui"}));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("button",{name:"Posting Jurnal Akrual"})).toBeNull();
  });
  it("keeps posting unavailable when the dedicated DEV runtime is not bound",async()=>{
    vi.stubGlobal("fetch",vi.fn(async()=>({ok:true,json:async()=>preview})));
    render(<PayrollAccountingPostingPanel companyId={1} runId={8} canPostAccounting={false} onPosted={async()=>{}}/>);
    fireEvent.click(screen.getByRole("button",{name:"Periksa snapshot yang disetujui"}));
    expect(await screen.findByText(/Runtime jurnal akrual khusus belum siap/)).toBeTruthy();
    expect(screen.queryByRole("button",{name:"Posting Jurnal Akrual"})).toBeNull();
  });
  it("retains the verified journal and blocks retry when detail refresh fails",async()=>{
    const changed=vi.fn(async()=>{throw Error("fixture refresh failure");});
    const fetcher=vi.fn(async(_url:string,opts?:RequestInit)=>({ok:true,json:async()=>opts?.method==="POST"?
      {companyId:1,runId:8,ok:true,entryId:71,accountingPosted:true,salaryPaid:false}:preview}));
    vi.stubGlobal("fetch",fetcher);vi.stubGlobal("confirm",vi.fn(()=>true));
    render(<PayrollAccountingPostingPanel companyId={1} runId={8} canPostAccounting onPosted={changed}/>);
    fireEvent.click(screen.getByRole("button",{name:"Periksa snapshot yang disetujui"}));
    const post=await screen.findByRole("button",{name:"Posting Jurnal Akrual"});
    fireEvent.change(screen.getByLabelText("Tanggal jurnal akrual"),{target:{value:"2026-11-30"}});
    fireEvent.click(post);fireEvent.click(post);
    expect(await screen.findByText(/Jurnal telah tercatat, tetapi rincian/)).toBeTruthy();
    expect(screen.getByText("Jurnal akrual tercatat. Gaji belum dibayar.")).toBeTruthy();
    const load=screen.getByRole("button",{name:"Periksa snapshot yang disetujui"}) as HTMLButtonElement;
    expect(load.disabled).toBe(true);fireEvent.click(load);
    expect(fetcher).toHaveBeenCalledTimes(2);expect(changed).toHaveBeenCalledTimes(1);
  });
  it("blocks a posting when the server capability is withdrawn after preview",async()=>{
    const fetcher=vi.fn(async()=>({ok:true,json:async()=>preview}));
    vi.stubGlobal("fetch",fetcher);vi.stubGlobal("confirm",vi.fn(()=>true));
    const props={companyId:1,runId:8,onPosted:async()=>{}};
    const view=render(<PayrollAccountingPostingPanel {...props} canPostAccounting/>);
    fireEvent.click(screen.getByRole("button",{name:"Periksa snapshot yang disetujui"}));
    await screen.findByRole("button",{name:"Posting Jurnal Akrual"});
    fireEvent.change(screen.getByLabelText("Tanggal jurnal akrual"),{target:{value:"2026-11-30"}});
    view.rerender(<PayrollAccountingPostingPanel {...props} canPostAccounting={false}/>);
    expect(screen.queryByRole("button",{name:"Posting Jurnal Akrual"})).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

});
