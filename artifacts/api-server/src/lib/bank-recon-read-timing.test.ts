import { test } from "vitest";
import assert from "node:assert/strict";
import { createBankReconReadTiming } from "./bank-recon-read-timing";

test("mutations: auth, count and list durations and total are numeric", () => {
  let clock = 10;
  const seen: unknown[] = [];
  const timer = createBankReconReadTiming("mutations", true, (x) => seen.push(x), () => clock);
  const auth = timer.start(); clock += 4; timer.mark("auth", auth);
  const count = timer.start(); clock += 6; timer.mark("count_query", count);
  const list = timer.start(); clock += 9; timer.mark("list_query", list);
  clock += 2; timer.finish(200);
  assert.deepEqual(seen, [{kind:"mutations",status:200,total_ms:21,auth_ms:4,count_query_ms:6,list_query_ms:9}]);
});
test("summary: no fabricated list or count duration", () => {
  let clock = 0;
  const seen: unknown[] = [];
  const timer = createBankReconReadTiming("summary", true, (x) => seen.push(x), () => clock);
  const auth = timer.start(); clock += 3; timer.mark("auth", auth);
  const summary = timer.start(); clock += 7; timer.mark("summary_query", summary);
  timer.finish(200);
  assert.deepEqual(seen,[{kind:"summary",status:200,total_ms:10,auth_ms:3,summary_query_ms:7}]);
});
test("disabled mode does not use clock or emit", () => {
  const timer = createBankReconReadTiming("mutations", false, () => assert.fail("emit"), () => assert.fail("clock"));
  assert.equal(timer.start(),null); timer.mark("auth",null); timer.finish(200);
});
test("finish is idempotent and sink failure does not affect request", () => {
  let emits=0;
  const timer = createBankReconReadTiming("summary", true, () => { emits++; throw new Error("simulated sink failure"); }, () => 15);
  assert.doesNotThrow(() => timer.finish(503)); timer.finish(503);
  assert.equal(emits,1);
});
test("incomplete query is omitted instead of reporting fabricated duration", () => {
  let clock=0;
  const seen: unknown[]=[];
  const timer=createBankReconReadTiming("mutations",true,x=>seen.push(x),()=>clock);
  const auth=timer.start(); clock=2; timer.mark("auth",auth); timer.start(); clock=8; timer.finish(503);
  assert.deepEqual(seen,[{kind:"mutations",status:503,total_ms:8,auth_ms:2}]);
});
