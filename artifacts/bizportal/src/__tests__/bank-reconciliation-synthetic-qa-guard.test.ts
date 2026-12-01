// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(process.cwd(),"src/pages/accounting/bank-reconciliation.tsx"),"utf8");

describe("synthetic bank mutation is read-only in reconciliation UI",()=>{
  it("labels the synthetic row as a non-bank simulation",()=>{
    expect(source).toContain('m.source === "dev_qa_synthetic"');
    expect(source).toContain("SIMULASI DEV QA — bukan transaksi bank nyata.");
  });
  it("does not offer canonical approval or posting on synthetic rows",()=>{
    expect(source).toMatch(/const canApprove = \(m: BankMutation\) =>\s*m\.source !== "dev_qa_synthetic"/);
    expect(source).toMatch(/const canPost = \(m: BankMutation\) =>\s*m\.source !== "dev_qa_synthetic"/);
  });
});
