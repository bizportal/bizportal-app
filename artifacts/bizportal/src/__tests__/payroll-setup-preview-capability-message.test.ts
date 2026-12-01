import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";

// The BizPortal package test runner sets cwd to artifacts/bizportal.
// Avoid import.meta.url: Vitest transforms it into a non-file URL under jsdom.
const payrollPage=readFileSync(resolve(process.cwd(),"src/pages/hr/payroll.tsx"),"utf8");

describe("Payroll DEV setup preview capability is explicit",()=>{
  it("shows a non-actionable explanation when the authenticated API disables preview",()=>{
    expect(payrollPage).toContain("draft && !canPreviewSetup && detail.run.companyId === companyId");
    expect(payrollPage).toContain("Pratinjau Payroll baca-saja belum tersedia pada runtime ini.");
    expect(payrollPage).toContain("Periksa koneksi Payroll DEV khusus dan konfigurasi APP_ENV.");
    expect(payrollPage).toContain("Reader Payroll DEV belum dikonfigurasi pada aplikasi.");
    expect(payrollPage).toContain("Konfigurasi reader Payroll DEV tidak valid.");
    expect(payrollPage).toContain("previewSetupStatus === \"dedicated_reader_not_configured\"");
  });
  it("keeps preview gated and Calculate disabled",()=>{
    expect(payrollPage).toContain("draft && canPreviewSetup && detail.run.companyId === companyId");
    expect(payrollPage).toContain('<Button variant="outline" disabled title="Menunggu verifikasi alokasi kasbon"');
  });
});

describe("Audited financial period registration",()=>{
  it("requires server capability, matching company and pending draft or reviewed run",()=>{
    expect(payrollPage).toContain("const c=capabilities?.companyId===scope?capabilities:null");
    expect(payrollPage).toContain("setCanRegisterFinancialPeriod(c?.canRegisterFinancialPeriod===true)");
    expect(payrollPage).toContain("applyCapabilities(scopeCompanyId,null)");
    expect(payrollPage).toContain('canRegisterFinancialPeriod && detail.run.companyId===companyId && detail.run.postingStatus==="pending" && (draft || detail.run.status==="reviewed")');
    expect(payrollPage).toContain("setCanRegisterFinancialPeriod(false)");
  });
  it("uses the audited endpoint and keeps the same request on retry",()=>{
    expect(payrollPage).toContain("pending??{requestId:crypto.randomUUID(),note:note.trim()}");
    expect(payrollPage).toContain("/register-financial-period?companyId=");
    expect(payrollPage).toContain("result.companyId!==companyId||result.runId!==runId");
    expect(payrollPage).toContain("result.payrollApproved!==false||result.fundingApproved!==false||result.accountingPosted!==false||result.salaryPaid!==false");
  });
});
