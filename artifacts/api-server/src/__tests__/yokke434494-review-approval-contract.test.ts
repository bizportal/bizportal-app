import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
const route=readFileSync(resolve(process.cwd(),"src/routes/bank-reconciliation.ts"),"utf8");
const ui=readFileSync(resolve(process.cwd(),"../bizportal/src/pages/accounting/bank-reconciliation.tsx"),"utf8");
describe("YOKKE 434494 explicit Super Admin exception approval",()=>{
  const segment=route.slice(route.indexOf('// The Owner may accept the evidence/variance for this ONE Mandiri mutation.'),route.indexOf('router.post("/bank-reconciliation/:mutationId/approve",'));
  it("restricts production eligibility to exact 434494 and keeps DEV default-off",()=>{
    expect(segment).toContain('process.env.APP_ENV==="development" && process.env.BIZPORTAL_YOKKE434494_EXCEPTION_DEV_ENABLED==="true"');
    expect(segment).toContain('process.env.APP_ENV==="production"');
    expect(segment).not.toContain('BIZPORTAL_YOKKE434494_EXCEPTION_PROD_ENABLED');
    expect(segment).toContain('YOKKE_EXCEPTION_DISABLED');
    expect(segment).toContain('mutationId!==YOKKE434494_SCOPE.mutationId');
    expect(segment).toContain('YOKKE_EXCEPTION_OUT_OF_SCOPE');
    expect(segment).toContain('YOKKE434494_CONFIRMATION');
    expect(segment).toContain('YOKKE_EXCEPTION_SAME_ORIGIN_REQUIRED');
    expect(segment).toContain('originHost!==host');
    expect(segment).not.toContain('req.body?.companyId');
  });
  it("requires signed verified super admin and exact source cohort",()=>{
    expect(route).toContain('async function getYokke434494ReviewActor(req: Request)');
    expect(route).toContain('getProductionSession(req)');
    expect(route).toContain('getProductionUser(session)');
    expect(route).toContain('user.role.toLowerCase()!=="owner"');
    expect(route).toContain('if(user.companyId!==1 && !pinnedGlobalOwner)return null;');
    expect(route).toContain('isPinnedProdPayrollAuthority({id:session.id,email:session.email,role:user.role})');
    expect(route).toContain("u.id::text=$1");
    expect(route).toContain("to_jsonb(u)->>'is_active'='true'");
    expect(segment).toContain('getYokke434494ReviewActor(req)');
    expect(segment).toContain('isYokke434494ExceptionEligible');
    expect(segment).toContain('account.rows.length!==1');
    expect(segment).toContain('posted.rows.length!==4');
    expect(segment).toContain('active.rows.length || matches.rows.length');
  });
  it("only records an explicit review exception, not bank status, journal or MDR changes",()=>{
    expect(segment).toContain('YOKKE_434494_EXCEPTION_APPROVED');
    expect(segment).toContain('financialPostingAuthorized:false');
    expect(segment).toContain('bankStatus:"unmatched"');
    expect(segment).not.toMatch(/\bUPDATE\s+(?:public\.)?bank_mutations|\bUPDATE\s+sport_center\.sport_payments|\bUPDATE\s+sport_center\.accounting_journals/i);
    expect(segment).not.toMatch(/\bINSERT\s+INTO\s+(?:public\.)?bank_reconciliation_matches/i);
  });
  it("renders separate consent only for this case, with posting still blocked",()=>{
    expect(ui).toContain('isMandiriUnexplained700 && <Yokke434494ExceptionApproval mutationId={m.id}/>');
    expect(ui).toContain('SETUJUI_PENGECUALIAN_434494_RP700_TANPA_MENGUBAH_MDR');
    expect(ui).toContain('mutasi #434494 (14 November 2026)');
    expect(ui).toContain('tanpa membuat MATCH otomatis, dan tanpa posting jurnal');
  });
});
