import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import { authenticateAdmin, type AdminRequest } from "./admin-auth";
import { isDevelopmentEnvironment } from "./dev-auth";

const router: IRouter = Router();

// Operational sales-invoice balance only. This does not attest accounting
// subledger completeness, settlement approval or posted GL reconciliation.
const REPORT_SQL = `
select id, coalesce(nullif(invoice_number,''), doc_number) as doc_number,
       customer_name,
       round(grand_total * 100)::text as total_cents,
       round(coalesce(amount_paid,0) * 100)::text as paid_cents,
       coalesce(invoice_date, confirmed_at::date, created_at::date)::text as invoice_day,
       greatest(0, timezone('Asia/Jakarta',now())::date -
           coalesce(invoice_date, confirmed_at::date, created_at::date))::int as days_old
from public.sales_documents
where company_id = $1
  and kind::text = 'order'
  and invoice_status::text = 'invoiced'
  and status::text in ('confirmed','done')
  and grand_total > coalesce(amount_paid,0)
order by days_old desc, id desc
`;

type Row = { id: number; doc_number: string; customer_name: string | null;
  total_cents: string; paid_cents: string; invoice_day: string; days_old: number };

function cents(value: string): number {
  const result = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(result)) throw new Error("Invalid report amount");
  return result;
}

router.get("/reports/ar-aging", (request,response,next) => {
  if (!isDevelopmentEnvironment()) { response.status(404).json({error:"Not found"}); return; }
  next();
}, authenticateAdmin, async (request,response): Promise<void> => {
  const actor = (request as AdminRequest).adminUser;
  if (!actor) { response.status(401).json({error:"Unauthorized"}); return; }
  const values = [request.query.companyId, request.query.company_id, request.query.company].filter(v => v !== undefined);
  if (!values.length || values.some(v => typeof v !== "string" || !/^[1-9]\d*$/.test(v) || v !== values[0])) {
    response.status(400).json({error:"Pilih satu perusahaan untuk laporan piutang.",code:"COMPANY_REQUIRED"}); return;
  }
  const companyId = Number(values[0]);
  if (!Number.isSafeInteger(companyId)) { response.status(400).json({error:"Perusahaan tidak valid."}); return; }
  const role = actor.role.toLowerCase();
  if (!["owner","super_admin","admin","finance","accounting"].includes(role) ||
      (!["owner","super_admin"].includes(role) && actor.companyId !== companyId)) {
    response.status(403).json({error:"Perusahaan di luar hak akses.",code:"COMPANY_SCOPE_MISMATCH"}); return;
  }
  try {
    const { rows } = await pool.query<Row>(REPORT_SQL,[companyId]);
    const bucketCents = {"0-30":0,"31-60":0,"61-90":0,"90+":0};
    let totalCents = 0;
    const items = rows.flatMap(row => {
      const gross = cents(row.total_cents), paid = cents(row.paid_cents);
      const amount = gross - paid;
      if (amount <= 0) return [];
      if (!Number.isSafeInteger(row.days_old) || row.days_old < 0 ||
          !/^\d{4}-\d{2}-\d{2}$/.test(row.invoice_day ?? "")) throw new Error("Invalid invoice date");
      const bucket = row.days_old <= 30 ? "0-30" : row.days_old <= 60 ? "31-60" : row.days_old <= 90 ? "61-90" : "90+";
      bucketCents[bucket] += amount; totalCents += amount;
      if (!Number.isSafeInteger(totalCents)) throw new Error("Report amount overflow");
      return [{id:row.id, docNumber:row.doc_number, customerName:row.customer_name,
        grandTotal:gross/100, amountPaid:paid/100, amount:amount/100,
        daysOld:row.days_old,bucket,confirmedAt:row.invoice_day+"T00:00:00.000Z"}];
    });
    const buckets = Object.fromEntries(Object.entries(bucketCents).map(([key,value]) => [key,value/100]));
    response.setHeader("Cache-Control","no-store");
    response.json({total:totalCents/100,buckets,items,companyId,basis:"sales_documents",ledgerReconciled:false});
  } catch {
    request.log?.error({companyId},"DEV AR aging read failed");
    response.status(503).json({error:"Laporan piutang belum tersedia.",code:"AR_AGING_UNAVAILABLE"});
  }
});

export default router;
