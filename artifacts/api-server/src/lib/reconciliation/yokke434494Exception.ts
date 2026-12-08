/** One approved-review exception ONLY, not a general rounding tolerance.
 * Financial posting remains controlled by the existing canonical ledger gate.
 */
export const YOKKE434494_SCOPE = Object.freeze({
  mutationId: 434494,
  companyId: 1,
  bankAccountId: "2",
  settlementDate: "2026-11-14",
  bankAmount: 506850,
  grossAmount: 510000,
  recordedMdr: 2450,
  unexplainedDeduction: 700,
  accountNumber: "1640006707220",
  provider: "mandiri_direct",
  paymentIds: [894,895,896,897] as const,
});
export const YOKKE434494_CONFIRMATION =
  "SETUJUI_PENGECUALIAN_434494_RP700_TANPA_MENGUBAH_MDR";

export type YokkeExceptionMutation = {
  id:number;companyId:number;bankAccountId:string;date:string;
  amount:number;status:string;direction:string;
};
export type YokkeExceptionPayment = {
  id:number;companyId:number;amount:number;mdrAmount:number;
  method:string;provider:string;date:string;status:string;settlementStatus:string;
  bankAccountId:string;
};
export function isYokke434494ExceptionEligible(
  mutation:YokkeExceptionMutation,
  payments:YokkeExceptionPayment[],
):boolean {
  const scope=YOKKE434494_SCOPE;
  if(mutation.id!==scope.mutationId || mutation.companyId!==scope.companyId ||
     mutation.bankAccountId!==scope.bankAccountId || mutation.date!==scope.settlementDate ||
     mutation.amount!==scope.bankAmount || mutation.status.toLowerCase()!=="unmatched" ||
     mutation.direction.toUpperCase()!=="IN" || payments.length!==4) return false;
  const expected=[[894,350000,2450],[895,100000,0],[896,30000,0],[897,30000,0]];
  const ordered=[...payments].sort((a,b)=>a.id-b.id);
  return ordered.every((p,i)=>
    p.id===expected[i][0] && p.amount===expected[i][1] && p.mdrAmount===expected[i][2] &&
    p.companyId===1 && p.method==="QRIS" && p.provider===scope.provider &&
    p.date===scope.settlementDate && p.status==="confirmed" &&
    p.settlementStatus==="unsettled" && p.bankAccountId===scope.accountNumber
  ) && ordered.reduce((n,p)=>n+p.amount,0)===scope.grossAmount &&
     ordered.reduce((n,p)=>n+p.mdrAmount,0)===scope.recordedMdr &&
     scope.grossAmount-scope.recordedMdr-scope.bankAmount===scope.unexplainedDeduction;
}
