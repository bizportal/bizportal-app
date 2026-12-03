import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";

const state=vi.hoisted(()=>({
  allowed:true,attempts:0,failures:0,code:"28P01",
  events:[] as string[],
}));
vi.mock("./payroll-prod-draft-runtime",()=>({
  prodPayrollDraftPreflightConfigured:()=>state.allowed,
  probeProdPayrollDraftReadiness:async()=>{
    state.attempts++;
    if(state.attempts<=state.failures)
      throw Object.assign(new Error("secret-bearing message must not leak"),{code:state.code});
    return true;
  },
}));
vi.mock("../lib/logger",()=>({
  logger:{
    info:(details:unknown)=>state.events.push(JSON.stringify(details)),
    warn:(details:unknown)=>state.events.push(JSON.stringify(details)),
  },
}));

beforeEach(()=>{
  vi.useFakeTimers();
  vi.resetModules();
  Object.assign(state,{allowed:true,attempts:0,failures:0,code:"28P01"});
  state.events.length=0;
});
afterEach(()=>{
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("bounded PROD Draft READ ONLY startup recovery",()=>{
  it("makes no credential probe when the writer/secret gate is closed",async()=>{
    state.allowed=false;
    const {runProdDraftReadOnlyPreflight}=await import("./payroll-prod-draft-preflight-retry");
    await runProdDraftReadOnlyPreflight();
    await vi.advanceTimersByTimeAsync(900_000);
    expect(state.attempts).toBe(0);
  });

  it("passes immediately without scheduling another credential probe",async()=>{
    const {runProdDraftReadOnlyPreflight}=await import("./payroll-prod-draft-preflight-retry");
    await runProdDraftReadOnlyPreflight();
    await vi.advanceTimersByTimeAsync(900_000);
    expect(state.attempts).toBe(1);
    expect(state.events[0]).toContain('"prepared":true');
  });

  it("recovers after two transient auth failures without any manual restart",async()=>{
    state.failures=2;
    const {runProdDraftReadOnlyPreflight}=await import("./payroll-prod-draft-preflight-retry");
    await runProdDraftReadOnlyPreflight();
    expect(state.attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(state.attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.attempts).toBe(2);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(state.attempts).toBe(3);
    await vi.advanceTimersByTimeAsync(900_000);
    expect(state.attempts).toBe(3);
  });

  it("stops after three read-only retries even when authentication stays down",async()=>{
    state.failures=99;
    const {runProdDraftReadOnlyPreflight}=await import("./payroll-prod-draft-preflight-retry");
    await runProdDraftReadOnlyPreflight();
    await vi.advanceTimersByTimeAsync(30_000+120_000+600_000+3_600_000);
    expect(state.attempts).toBe(4);
    expect(state.events.length).toBe(4);
    expect(JSON.stringify(state.events)).not.toContain("secret-bearing message");
  });

  it("abandons the scheduled retry when a writer gate becomes active",async()=>{
    state.failures=2;
    const {runProdDraftReadOnlyPreflight}=await import("./payroll-prod-draft-preflight-retry");
    await runProdDraftReadOnlyPreflight();
    state.allowed=false;
    await vi.advanceTimersByTimeAsync(30_000+120_000);
    expect(state.attempts).toBe(1);
  });

  it.each(["42501","42P01"])("never retries permissions or SQL/ACL errors %s",async(code)=>{
    state.failures=99;state.code=code;
    const {runProdDraftReadOnlyPreflight}=await import("./payroll-prod-draft-preflight-retry");
    await runProdDraftReadOnlyPreflight();
    await vi.advanceTimersByTimeAsync(900_000);
    expect(state.attempts).toBe(1);
    expect(JSON.stringify(state.events)).not.toContain("secret-bearing message");
  });
});
