import { describe,it,expect } from "vitest";
import {
  isYokke434494ExceptionEligible,
  YOKKE434494_SCOPE,
  YOKKE434494_CONFIRMATION,
  type YokkeExceptionMutation,
  type YokkeExceptionPayment,
} from "../lib/reconciliation/yokke434494Exception";

const mutation: YokkeExceptionMutation={id:434494,companyId:1,bankAccountId:"2",date:"2026-11-14",amount:506850,status:"unmatched",direction:"IN"};
const payments: YokkeExceptionPayment[]=[
 {id:894,companyId:1,amount:350000,mdrAmount:2450,method:"QRIS",provider:"mandiri_direct",date:"2026-11-14",status:"confirmed",settlementStatus:"unsettled",bankAccountId:"1640006707220"},
 {id:895,companyId:1,amount:100000,mdrAmount:0,method:"QRIS",provider:"mandiri_direct",date:"2026-11-14",status:"confirmed",settlementStatus:"unsettled",bankAccountId:"1640006707220"},
 {id:896,companyId:1,amount:30000,mdrAmount:0,method:"QRIS",provider:"mandiri_direct",date:"2026-11-14",status:"confirmed",settlementStatus:"unsettled",bankAccountId:"1640006707220"},
 {id:897,companyId:1,amount:30000,mdrAmount:0,method:"QRIS",provider:"mandiri_direct",date:"2026-11-14",status:"confirmed",settlementStatus:"unsettled",bankAccountId:"1640006707220"},
];
describe("YOKKE exception strictly limited to the November 14 mutation",()=>{
 it("accepts only the exact already reviewed cohort and keeps Rp100k payment MDR zero",()=>{
   expect(isYokke434494ExceptionEligible(mutation,payments)).toBe(true);
   expect(YOKKE434494_SCOPE.unexplainedDeduction).toBe(700);
   expect(payments.find(p=>p.id===895)?.mdrAmount).toBe(0);
   expect(YOKKE434494_CONFIRMATION).toContain("TANPA_MENGUBAH_MDR");
 });
 const invalidMutations: Array<[Partial<YokkeExceptionMutation>,string]> = [
   [{id:434495},"different bank mutation"],
   [{amount:506851},"different incoming amount"],
   [{companyId:3},"different company"],
   [{date:"2026-11-15"},"different date"],
   [{bankAccountId:"3"},"different bank account"],
   [{status:"approved"},"already approved"],
   [{direction:"OUT"},"different direction"],
 ];
 for(const [override,label] of invalidMutations){
   it("rejects "+label,()=>{
     expect(isYokke434494ExceptionEligible({...mutation,...override},payments)).toBe(false);
   });
 }
 it("rejects any payment substitution, amount manipulation or MDR injection",()=>{
   for(const p of payments){
      for(const patch of [{id:p.id+10000},{amount:p.amount+1},{mdrAmount:p.mdrAmount+700},{provider:"another_provider"},{status:"rejected"},{settlementStatus:"settled"}]){
        expect(isYokke434494ExceptionEligible(mutation,payments.map(x=>x.id===p.id?{...x,...patch}:x))).toBe(false);
      }
   }
   expect(isYokke434494ExceptionEligible(mutation,payments.slice(1))).toBe(false);
 });
});
