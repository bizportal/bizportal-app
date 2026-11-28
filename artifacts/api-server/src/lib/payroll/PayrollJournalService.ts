import {sql} from "drizzle-orm";
import type {NodePgDatabase} from "drizzle-orm/node-postgres";
import {postEntryWithClient,type DbClient,type PostingInput} from "../accounting.js";
import type {TransactionBoundPayrollWriter} from "../../routes/payroll-accounting-transaction.js";

/** The original PayrollJournalService accrual lines (CST-BIZPORTAL 72412ff),
 * with the already-tested PR113 transaction-bound patch. Reuses the canonical
 * accounting engine and its durable audit/outbox; no global pool, direct GL
 * INSERT, salary payment, second settlement journal or environment activation.
 */
export const PayrollJournalService:TransactionBoundPayrollWriter={
  transactionalAccrualVersion:"payroll-accrual-atomic-v1",
  async postAccrualJournal(mapping,p,client:NodePgDatabase){
    if(process.env.APP_ENV!=="development"||process.env.PAYROLL_DEV_ATOMIC_POSTING_ENABLED!=="true"||p.companyId!==1)
      throw Error("PAYROLL_ATOMIC_DEV_POSTING_DISABLED");
    const tx=client as unknown as DbClient;
    const other=p.totalOtherDeductions??0;
    if(!Number.isFinite(other)||other<0||(other>0&&(!Number.isSafeInteger(mapping.otherDeductionPayableAccountId)||mapping.otherDeductionPayableAccountId!<=0)))
      throw Error("PAYROLL_OTHER_DEDUCTION_MAPPING_REQUIRED");
    const journal=await tx.execute<{id:number;code:string}>(sql`
      SELECT id,code FROM public.accounting_journals WHERE company_id=${p.companyId} AND type='general' ORDER BY id
    `);
    if(journal.rows.length!==1||!Number.isSafeInteger(journal.rows[0]?.id)||!journal.rows[0]?.code)
      throw Error("PAYROLL_GENERAL_JOURNAL_NOT_UNIQUE");
    const j=journal.rows[0]!;
    const ref=`PAYROLL-${p.payrollRunId}`;
    const lines: PostingInput["lines"] = [];
    if (p.totalSalary > 0) {
      lines.push({ accountId: mapping.salaryExpenseAccountId, debit: p.totalSalary, credit: 0, description: "Beban Gaji" });
    }
    if (p.totalAllowance > 0) {
      lines.push({ accountId: mapping.allowanceExpenseAccountId, debit: p.totalAllowance, credit: 0, description: "Beban Tunjangan" });
    }
    if (p.totalSalaryPayable > 0) {
      lines.push({ accountId: mapping.salaryPayableAccountId, debit: 0, credit: p.totalSalaryPayable, description: "Utang Gaji" });
    }
    for (const k of p.kasbonByAccount) {
      if (k.amount > 0) {
        lines.push({ accountId: k.accountId, debit: 0, credit: k.amount, description: "Potongan Kasbon" });
      }
    }
    if (p.totalTax > 0) {
      lines.push({ accountId: mapping.taxPayableAccountId, debit: 0, credit: p.totalTax, description: "PPh 21" });
    }
    if (p.totalBpjs > 0) {
      lines.push({ accountId: mapping.bpjsPayableAccountId, debit: 0, credit: p.totalBpjs, description: "BPJS" });
    }

    if(other>0)lines.push({accountId:mapping.otherDeductionPayableAccountId!,debit:0,credit:other,description:"Potongan Lainnya"});
    const entry=await postEntryWithClient(tx,{
      journalId:j.id,date:new Date(p.date),ref,description:`${ref} — Payroll Accrual ${p.period}`,
      source:"payroll",sourceModule:"hrd",sourceId:p.payrollRunId,companyId:p.companyId,lines,
    } as PostingInput,j.code,"posted",true);
    return {entryId:entry.id};
  },
};
