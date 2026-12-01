import { PAYROLL_SUPER_ADMIN_APPROVAL_MARKER, payrollSuperAdminApprovalDigest, readPayrollSuperAdminApprovalReceipt } from "./payroll-super-admin-approval-receipt";
import type { IRouter, Request, Response } from "express";
import type { PayrollDbClient } from "@workspace/db";
import type { Pool } from "pg";
import {
  getPayrollPool as getProdPayrollPool,
  payrollProdDedicatedRequired,
  payrollReadOnlyReady as prodReadOnlyReady,
  payrollScopedQuery as prodScopedQuery,
  setPayrollCompanyScope as setProdCompanyScope,
} from "./payroll-prod-db";
import {
  payrollDedicatedEnabled as devDedicatedEnabled,
  payrollScopedQuery as devScopedQuery,
} from "./payroll-db";
import {
  devApprovalDedicatedEnabled,
  getDevApprovalPool,
  setDevApprovalCompanyScope,
} from "./payroll-dev-approval-db";
import { isDevelopmentEnvironment } from "./dev-auth";
import { buildPayrollPreview, type PayrollPreviewItem } from "./payroll-preview";
import { verifyKasbonReviewLedger } from "./payroll-kasbon-hr-review-guard";
import {payrollDevReaderSafeReason} from "./payroll-dev-reader-safe-error";

/**
 * One approval by an authenticated Super Admin, with a durable receipt in the
 * existing payroll_runs.notes + approved_at fields. There is deliberately no
 * dependency on HR/accounting approval tables and no journal/payment write.
 */
export type ScopedRequest = Request & {
  payrollCompanyId?: number;
  payrollActor?: { id?: number | string; email?: string; role: string };
};
type Query = (sql: string, values: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }>;
type ItemRow = {
  id: number | string; employee_id: number | string; is_paid: boolean;
  base_salary: unknown; allowance: unknown; gross_salary: unknown;
  bpjs_jht_employee: unknown; bpjs_kes_employee: unknown; pph21: unknown;
  other_deductions: unknown; kasbon_deduction: unknown;
  total_deductions: unknown; net_salary: unknown;
};

const validId = (raw: unknown): number | null =>
  typeof raw === "string" && /^[1-9][0-9]*$/.test(raw) &&
  Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
const actorAllowed = (req: ScopedRequest): boolean =>
  req.payrollActor?.role?.trim().toLowerCase() === "super_admin" &&
  Boolean(String(req.payrollActor?.id ?? "").trim()) &&
  Boolean(String(req.payrollActor?.email ?? "").trim());
// Canonical DEV mount requires a verified signed OTP actor. DEV uses a separate, project-pinned
// Payroll login; PROD retains the pre-existing NOLOGIN scoped-role adapter.
// All approval writes fail closed unless their environment-specific opt-in is true.
const enabled = (): boolean => isDevelopmentEnvironment()
  ? devApprovalDedicatedEnabled() && process.env.PAYROLL_DEV_SUPER_ADMIN_APPROVAL_ENABLED === "true"
  : payrollProdDedicatedRequired() && process.env.PAYROLL_PROD_SUPER_ADMIN_APPROVAL_ENABLED === "true";
const approvalReadReady = (): boolean =>
  isDevelopmentEnvironment() ? devDedicatedEnabled() : prodReadOnlyReady();
const approvalScopedQuery = (companyId: number, sql: string, args: unknown[]) =>
  isDevelopmentEnvironment()
    ? devScopedQuery(companyId, sql, args)
    : prodScopedQuery(companyId, sql, args);
const approvalPool = () =>
  isDevelopmentEnvironment() ? getDevApprovalPool() : getProdPayrollPool();
const setApprovalCompanyScope = (client: PayrollDbClient, companyId: number) =>
  isDevelopmentEnvironment()
    ? setDevApprovalCompanyScope(client, companyId)
    : setProdCompanyScope(client, companyId);

const itemSQL = `SELECT pi.id, pi.employee_id, pi.base_salary::text,
 pi.allowance::text, pi.gross_salary::text, pi.bpjs_jht_employee::text,
 pi.bpjs_kes_employee::text, pi.pph21::text, pi.other_deductions::text,
 pi.kasbon_deduction::text, pi.total_deductions::text, pi.net_salary::text,
 pi.is_paid
 FROM public.payroll_items pi
 JOIN public.employees e ON e.id=pi.employee_id AND e.company_id=$1
   AND e.status='active' AND e.deleted_at IS NULL
 WHERE pi.run_id=$2 ORDER BY pi.id`;

async function inspect(query: Query, companyId: number, runId: number) {
  const [active, items, allItems] = await Promise.all([
    query("SELECT count(*)::integer AS total FROM public.employees WHERE company_id=$1 AND status='active' AND deleted_at IS NULL" + (isDevelopmentEnvironment() ? " AND NOT (lower(btrim(coalesce(first_name,'') || ' ' || coalesce(last_name,''))) = 'test kasbon')" : ""), [companyId]),
    query(itemSQL,[companyId,runId]),
    query("SELECT count(*)::integer AS total FROM public.payroll_items WHERE run_id=$1",[runId]),
  ]);
  const rows = items.rows as ItemRow[];
  const ids = rows.map(r => Number(r.employee_id));
  const normalized: PayrollPreviewItem[] = rows.map(r => ({
    id:Number(r.id),employeeId:Number(r.employee_id),
    baseSalary:String(r.base_salary),allowance:String(r.allowance),
    grossSalary:String(r.gross_salary),bpjsJhtEmployee:String(r.bpjs_jht_employee),
    bpjsKesEmployee:String(r.bpjs_kes_employee),pph21:String(r.pph21),
    otherDeductions:String(r.other_deductions),kasbonDeduction:String(r.kasbon_deduction),
    totalDeductions:String(r.total_deductions),netSalary:String(r.net_salary),
  }));
  const preview=buildPayrollPreview(normalized);
  const coverage = rows.length > 0 &&
    rows.length === Number(active.rows[0]?.total ?? 0) &&
    rows.length === Number(allItems.rows[0]?.total ?? 0) &&
    new Set(ids).size === rows.length &&
    ids.every(id => Number.isSafeInteger(id) && id > 0);
  const allUnpaid = rows.every(r=>r.is_paid === false && Number(r.base_salary) > 0);
  const kasbonVerified=await verifyKasbonReviewLedger(
    async(sql,args)=>query(sql,args),companyId,runId,rows,
  );
  const digest=payrollSuperAdminApprovalDigest(companyId,runId,normalized);
  return {
    ...preview,digest,fullCoverage:coverage,allUnpaid,
    kasbonVerified,canApproveData:coverage && allUnpaid &&
      kasbonVerified && preview.mismatchedItemIds.length === 0,
  };
}

/** Optional trusted server composition for the production OTP mount.
 * The existing DEV handler and its legacy tests keep their current adapter.
 * The production adapter supplies a coherent read-only preview snapshot,
 * a verified dedicated role and a request gate checked before commit.
 */
export type ProdApprovalAdapter = {
  actorAllowed(req:ScopedRequest):boolean;
  enabled(req:ScopedRequest):boolean;
  readReady(req:ScopedRequest):boolean;
  read<T>(req:ScopedRequest,companyId:number,fn:(query:Query)=>Promise<T>):Promise<T>;
  pool(req:ScopedRequest):Pick<Pool,"connect">;
  scope(client:PayrollDbClient,companyId:number):Promise<void>;
  assertCurrent(req:ScopedRequest):void;
};

export function registerPayrollSuperAdminApprovalRoutes(router: IRouter, prod?:ProdApprovalAdapter): void {
  const canApprove=(req:ScopedRequest)=>prod?prod.enabled(req):enabled();
  const authorized=(req:ScopedRequest)=>prod?prod.actorAllowed(req):actorAllowed(req);
  const canRead=(req:ScopedRequest)=>prod?prod.readReady(req):approvalReadReady();
  router.get("/payroll/runs/:id/super-admin-approval-preview",
    async(req: ScopedRequest,res:Response):Promise<void>=>{
      if(!canRead(req)){
        res.status(503).json({message:"Pratinjau persetujuan memerlukan koneksi database Payroll khusus."});return;
      }
      if(!authorized(req)){res.status(403).json({message:prod?"Hanya akun otorisasi Payroll yang ditetapkan dapat menyetujui.":"Hanya Super Admin dapat menyetujui Payroll."});return;}
      const runId=validId(req.params.id),companyId=req.payrollCompanyId;
      if(!runId||!companyId){res.status(400).json({message:"Periode Payroll tidak valid."});return;}
      try{
        const readSnapshot=async(query:Query)=>{
          const run=await query(
            "SELECT status,posting_status,accounting_entry_id,payment_entry_id,approved_at,notes FROM public.payroll_runs WHERE company_id=$1 AND id=$2",
            [companyId,runId]);
          if(run.rowCount!==1)return null;
          return {current:run.rows[0],data:await inspect(query,companyId,runId)};
        };
        const snapshot=prod?await prod.read(req,companyId,readSnapshot):
          await readSnapshot((sql,args)=>approvalScopedQuery(companyId,sql,args));
        if(!snapshot){res.status(404).json({message:"Periode Payroll tidak ditemukan."});return;}
        const {current,data}=snapshot;
        prod?.assertCurrent(req);
        const cleanDraft=current.status==="draft" && current.posting_status==="pending" &&
          current.accounting_entry_id==null && current.payment_entry_id==null &&
          current.approved_at==null && !String(current.notes??"").includes(PAYROLL_SUPER_ADMIN_APPROVAL_MARKER);
        const blockedReasons:string[]=[];
        if(!cleanDraft)blockedReasons.push("RUN_NOT_CLEAN_DRAFT");
        if(!data.fullCoverage)blockedReasons.push("ACTIVE_EMPLOYEE_COVERAGE_INCOMPLETE");
        if(!data.allUnpaid)blockedReasons.push("PAID_OR_INVALID_ITEM");
        if(data.mismatchedItemIds.length)blockedReasons.push("PAYROLL_TOTALS_MISMATCH");
        if(!data.kasbonVerified)blockedReasons.push("KASBON_RESERVATIONS_INVALID");
        if(!canApprove(req))blockedReasons.push("SUPER_ADMIN_APPROVAL_DISABLED");
        const receipt=readPayrollSuperAdminApprovalReceipt(current.notes,current.approved_at,current.status);
        const approvedSnapshotMatches=current.status==="reviewed" && current.posting_status==="pending"
          && current.accounting_entry_id==null && current.payment_entry_id==null
          && receipt?.digest===data.digest && data.canApproveData
          && (!prod || (receipt.actorId===String(req.payrollActor?.id??"").trim() &&
            receipt.actorEmail===String(req.payrollActor?.email??"").trim().toLowerCase() &&
            (receipt.actorRole??"super_admin")===req.payrollActor?.role));
        res.setHeader("Cache-Control","no-store");
        res.json({companyId,runId,status:current.status,approvedAt:current.approved_at??null,approvedSnapshotMatches,
          canApprove:blockedReasons.length===0,blockedReasons,
          itemCount:data.itemCount,gross:data.gross,deductions:data.deductions,net:data.net,
          digest:data.digest,fullCoverage:data.fullCoverage,kasbonReservationVerified:data.kasbonVerified,
          readyForPayment:false,accountingPosted:false});
      }catch(error){
        req.log?.error?.({reason:payrollDevReaderSafeReason(error),companyId,runId},"Super Admin Payroll approval preview failed");
        res.status(503).json({message:"Pratinjau persetujuan Payroll gagal."});
      }
    });

  router.post("/payroll/runs/:id/super-admin-approve",
    async(req: ScopedRequest,res:Response):Promise<void>=>{
      if(!canApprove(req)){
        res.status(501).json({message:"Persetujuan Super Admin Payroll belum diaktifkan untuk lingkungan ini."});return;
      }
      if(!authorized(req)){res.status(403).json({message:prod?"Hanya akun otorisasi Payroll yang ditetapkan dapat menyetujui.":"Hanya Super Admin dapat menyetujui Payroll."});return;}
      const runId=validId(req.params.id),companyId=req.payrollCompanyId;
      const note=typeof req.body?.note==="string"?req.body.note.trim():"";
      const digest=req.body?.expectedDigest;
      if(!runId||!companyId||req.body?.confirm!==true ||
        typeof digest!=="string"||!/^[0-9a-f]{64}$/.test(digest)||
        note.length<10||note.length>500){
        res.status(400).json({message:"Konfirmasi, catatan, dan sidik data Payroll wajib valid."});return;
      }
      const actorId=String(req.payrollActor?.id??"").trim();
      const actorEmail=String(req.payrollActor?.email??"").trim().toLowerCase();
      let client:PayrollDbClient|undefined,started=false,discard:Error|undefined;
      let approvalStage="connect";
      try{
        prod?.assertCurrent(req);
        client=await (prod?prod.pool(req):approvalPool()).connect();
        await client.query(prod?"BEGIN ISOLATION LEVEL SERIALIZABLE":"BEGIN ISOLATION LEVEL READ COMMITTED");started=true;
        approvalStage="company_scope";
        if(prod)await prod.scope(client,companyId);
        else await setApprovalCompanyScope(client,companyId);
        // The legacy DEV Payroll login also supports unsigned HR review.
        // Never authorize Super Admin approval through that shared login, even
        // if the feature flag is enabled by mistake. A separately provisioned,
        // narrowly scoped writer must be verified inside this transaction.
        approvalStage="writer_identity";
        if (isDevelopmentEnvironment()) {
          const identity=await client.query(
            "SELECT current_user AS role, current_setting('app.payroll_company_id',true) AS company",
          );
          if(identity.rowCount!==1 ||
            identity.rows[0]?.role!=="bizportal_payroll_approver_dev" ||
            identity.rows[0]?.company!==String(companyId)) {
            throw Error("PAYROLL_DEV_APPROVAL_WRITER_ROLE_NOT_VERIFIED");
          }
        }
        approvalStage="advisory_lock";
        await client.query("SELECT pg_advisory_xact_lock($1::integer,$2::integer)",[companyId,-runId]);
        approvalStage="draft_lock";
        const run=await client.query(
          "SELECT status,posting_status,accounting_entry_id,payment_entry_id,approved_at,notes FROM public.payroll_runs WHERE company_id=$1 AND id=$2 FOR UPDATE",
          [companyId,runId],
        );
        const isCleanDraft=(current:Record<string,unknown>)=>
          current.status==="draft"&&current.posting_status==="pending"&&
          current.accounting_entry_id==null&&current.payment_entry_id==null&&
          current.approved_at==null&&!String(current.notes??"").includes(PAYROLL_SUPER_ADMIN_APPROVAL_MARKER);
        if(run.rowCount!==1){
          // DEV approver UPDATE RLS deliberately hides a reviewed row from
          // SELECT FOR UPDATE, even though scoped SELECT can still see it.
          // Classify a replay after acquiring the same advisory lock. Never
          // lock or mutate through a different role or an unscoped pool.
          if(prod || isDevelopmentEnvironment()){
            const visible=await client.query(
              "SELECT status,posting_status,accounting_entry_id,payment_entry_id,approved_at,notes FROM public.payroll_runs WHERE company_id=$1 AND id=$2",
              [companyId,runId],
            );
            if(visible.rowCount===1){
              if(isCleanDraft(visible.rows[0]))throw Error(prod?"PAYROLL_PROD_APPROVAL_DRAFT_LOCK_DENIED":"PAYROLL_DEV_APPROVAL_DRAFT_LOCK_DENIED");
              await client.query("ROLLBACK");started=false;
              res.status(409).json({message:"Payroll sudah disetujui atau bukan Draft bersih."});return;
            }
          }
          await client.query("ROLLBACK");started=false;res.status(404).json({message:"Periode tidak ditemukan."});return;
        }
        if(!isCleanDraft(run.rows[0])){await client.query("ROLLBACK");started=false;res.status(409).json({message:"Payroll sudah disetujui atau bukan Draft bersih."});return;}
        approvalStage="snapshot_validation";
        const snapshot=await inspect(async(sql,args)=>client!.query(sql,args),companyId,runId);
        if(!snapshot.canApproveData||snapshot.digest!==digest){
          await client.query("ROLLBACK");started=false;
          res.status(409).json({message:"Data Payroll berubah, belum lengkap, atau reservasi kasbon tidak cocok."});return;
        }
        const actorRole=req.payrollActor?.role;
        const receipt=PAYROLL_SUPER_ADMIN_APPROVAL_MARKER+" "+JSON.stringify({actorId,actorEmail,digest,note,
          ...(prod?{actorRole}:{}),
        });
        approvalStage="approval_update";
        const changed=await client.query(
          `UPDATE public.payroll_runs
              SET status='reviewed',approved_at=now(),
                  notes=concat_ws(E'\\n',nullif(notes,''),$3::text)
            WHERE company_id=$1 AND id=$2 AND status='draft'
              AND posting_status='pending' AND approved_at IS NULL
              AND accounting_entry_id IS NULL AND payment_entry_id IS NULL
          RETURNING id,status,approved_at,notes`,
          [companyId,runId,receipt],
        );
        if(changed.rowCount!==1||!String(changed.rows[0]?.notes??"").includes(receipt)||
          changed.rows[0]?.approved_at==null)throw Error("SUPER_ADMIN_APPROVAL_READBACK_FAILED");
        approvalStage="commit";
        prod?.assertCurrent(req);
        await client.query("COMMIT");started=false;
        res.setHeader("Cache-Control","no-store");
        res.json({companyId,runId,status:"reviewed",approvedBy:actorEmail,
          approvedAt:changed.rows[0].approved_at,digest,itemCount:snapshot.itemCount,
          gross:snapshot.gross,deductions:snapshot.deductions,net:snapshot.net,
          oneSuperAdminApproval:!prod||actorRole==="super_admin",
          ...(prod?{oneAuthorizedPayrollApproval:true,approvedActorRole:actorRole}:{}),
          hrReviewRequired:false,accountingReviewRequired:false,
          readyForPayment:false,accountingPosted:false,paid:false});
      }catch(error){
        if(started&&client)try{await client.query("ROLLBACK");}catch{discard=Error("PAYROLL_APPROVAL_ROLLBACK_FAILED");}
        const reason=payrollDevReaderSafeReason(error);
        req.log?.error?.({reason,stage:approvalStage,companyId,runId},"Super Admin Payroll approval rolled back");
        // Hostinger's runtime log export only includes the log message. Expose
        // fixed, sanitized diagnostic tokens to the signed DEV caller only.
        res.setHeader("Cache-Control","no-store");
        res.status(503).json({
          message:prod?"Persetujuan belum terkonfirmasi. Periksa status Payroll sebelum mencoba ulang.":"Persetujuan gagal; transaksi dibatalkan tanpa jurnal atau pembayaran.",
          ...(isDevelopmentEnvironment()?{diagnostic:{stage:approvalStage,reason}}:{}),
        });
      }finally{client?.release(discard);}
    });
}
