import { Router, type Request } from "express";
import multer from "multer";
import ExcelJS from "exceljs";
import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { pool } from "@workspace/db";
import {
  getDevSession,
  getProductionSession,
  getProductionUser,
  isDevelopmentEnvironment,
  isSignedOtpDevEnabled,
  isSignedOtpDevRequired,
} from "./dev-auth";

const router = Router();
const COMPANY_ID = 1;
const BANK_ACCOUNT_ID = 17;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_ROWS = 20_000;
const CANONICAL = ["Date","Description","Debit","Credit","Balance","ERP_CATEGORY","ENTITY_TYPE","ENTITY_NAME","BUSINESS_UNIT","COMPANY","TAX_TYPE","PAYMENT_METHOD","SOURCE_ACCOUNT","PL_FLAG","ACCOUNTING_CLASS","UNIQUE_KEY"];
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1 } });

async function actorEmail(req: Request): Promise<string | null> {
  if (!isDevelopmentEnvironment()) return null;
  let user: Awaited<ReturnType<typeof getProductionUser>> = null;
  if (isSignedOtpDevRequired()) {
    if (!isSignedOtpDevEnabled()) return null;
    const signedSession = getProductionSession(req);
    if (!signedSession) return null;
    user = await getProductionUser(signedSession);
  } else {
    user = getDevSession(req);
  }
  if (!user || !["owner","super_admin","superadmin"].includes(user.role.toLowerCase())) return null;
  return user.email;
}
router.use((req, res, next): void => {
  if (!isDevelopmentEnvironment() || process.env.BIZPORTAL_BANK_MUTATION_IMPORT_ENABLED_DEV !== "true") {
    res.status(404).json({ error: "NOT_FOUND" });
    return;
  }
  void actorEmail(req).then((email) => {
    if (!email) {
      res.status(401).json({ error: "DEV_OWNER_SESSION_REQUIRED" });
      return;
    }
    res.locals.bankMutationImportActorEmail = email;
    next();
  }).catch((error) => {
    req.log?.error?.({error},"DEV bank import Owner authorization failed");
    res.status(503).json({error:"DEV_OWNER_AUTHORIZATION_UNAVAILABLE"});
  });
});
function autoMap(headers: string[]): Record<string,string> {
  const aliases: Record<string,string[]> = {
    Date:["date","tanggal","transaction date","tgl"], Description:["description","keterangan","deskripsi","transaction description"],
    Debit:["debit","debet","uang keluar"], Credit:["credit","kredit","uang masuk"], Balance:["balance","saldo"],
    UNIQUE_KEY:["unique_key","reference","ref","no referensi","transaction id","id transaksi"]
  };
  const result:Record<string,string>={};
  for (const [canonical,names] of Object.entries(aliases)) {
    const h=headers.find(v=>names.includes(v.trim().toLowerCase()));
    if(h) result[h]=canonical;
  }
  return result;
}
export function parseAmount(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  let s=String(value??"").trim().replace(/[^0-9,.-]/g,"");
  if(!s) return 0;
  if(s.includes(",")&&s.includes(".")) {
    if(s.lastIndexOf(",")>s.lastIndexOf(".")) s=s.replace(/\./g,"").replace(",",".");
    else s=s.replace(/,/g,"");
  } else if(s.includes(",")) {
    const parts=s.split(",");
    s=parts.length===2&&parts[1].length<=2?s.replace(",","."):s.replace(/,/g,"");
  } else if(s.includes(".")) {
    const parts=s.split(".");
    if(parts.length>2||parts[parts.length-1].length===3) s=s.replace(/\./g,"");
  }
  const n=Number(s);
  return Number.isFinite(n)?n:0;
}
export function normalizeDate(value: unknown): string {
  if(value instanceof Date&&!Number.isNaN(value.getTime())) return value.toISOString().slice(0,10);
  const s=String(value??"").trim();
  let m=s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  if(m) return `${m[3]}-${m[2].padStart(2,"0")}-${m[1].padStart(2,"0")}`;
  m=s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if(m) return s;
  return "";
}
function cellValue(value: unknown): unknown {
  if (value && typeof value==="object" && "result" in value) return (value as {result:unknown}).result;
  if (value instanceof Date) return value.toISOString().slice(0,10);
  return value ?? null;
}
router.post("/preview", upload.single("file"), async (req,res) => {
  if (!req.file) return res.status(400).json({error:"FILE_REQUIRED"});
  const name=req.file.originalname.toLowerCase();
  if (!/\.(csv|xlsx|xlsm)$/.test(name)) return res.status(415).json({error:"UNSUPPORTED_FILE_TYPE"});
  try {
    const wb=new ExcelJS.Workbook();
    let ws:ExcelJS.Worksheet; let sheets:{index:number;name:string}[]=[];
    if(name.endsWith(".csv")){
      const stream=new Readable({read(){}}); stream.push(req.file.buffer); stream.push(null);
      ws=await wb.csv.read(stream as any); sheets=[{index:0,name:"Sheet1"}];
    } else {
      await wb.xlsx.load(req.file.buffer as any);
      sheets=wb.worksheets.map((s,i)=>({index:i,name:s.name}));
      const requested=Number(req.body?.sheet_index??0);
      const idx=Number.isInteger(requested)&&requested>=0&&requested<wb.worksheets.length?requested:0;
      ws=wb.worksheets[idx];
    }
    const headers:string[]=[];
    ws.getRow(1).eachCell({includeEmpty:true},(c,i)=>{headers[i-1]=String(c.value??`col_${i}`).trim();});
    const rows:Record<string,unknown>[]=[]; let total=0;
    ws.eachRow((row,n)=>{if(n===1)return; total++; if(rows.length>=MAX_ROWS)return; const o:Record<string,unknown>={};headers.forEach((h,i)=>o[h]=cellValue(row.getCell(i+1).value));rows.push(o);});
    return res.json({filename:req.file.originalname,headers,total_rows:total,all_rows:rows,preview_rows:rows.slice(0,100),truncated:total>MAX_ROWS,auto_mapping:autoMap(headers),canonical_columns:CANONICAL,sheets,selected_sheet_index:Number(req.body?.sheet_index??0),sheet_valid:headers.some(h=>["date","tanggal","tgl"].includes(h.toLowerCase()))&&headers.some(h=>["description","keterangan","deskripsi"].includes(h.toLowerCase()))});
  } catch(error) {
    req.log?.error({error},"DEV bank mutation preview failed");
    return res.status(400).json({error:"INVALID_BANK_FILE"});
  }
});
router.patch("/:id/mode", async (req,res) => {
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<=0) return res.status(400).json({error:"INVALID_BATCH_ID"});
  if(req.body?.import_mode!=="RECONCILIATION_ONLY") return res.status(409).json({error:"DEV_PAYROLL_IMPORT_REQUIRES_RECONCILIATION_ONLY"});
  try {
    const result=await pool.query("UPDATE public.bank_mutation_import_batches SET import_mode='RECONCILIATION_ONLY',updated_at=NOW() WHERE id=$1 AND company_id=$2 RETURNING id,import_mode,status",[id,COMPANY_ID]);
    if(result.rowCount!==1) return res.status(404).json({error:"BATCH_NOT_FOUND"});
    return res.json({batch_id:id,import_mode:"RECONCILIATION_ONLY",posting_enabled:false,status:result.rows[0].status});
  } catch(error) {
    req.log?.error({error},"DEV bank import mode update failed");
    return res.status(500).json({error:"IMPORT_MODE_UPDATE_FAILED"});
  }
});
router.post("/save", async (req,res) => {
  const email=res.locals.bankMutationImportActorEmail as string | undefined;
  if(!email) return res.status(401).json({error:"DEV_OWNER_SESSION_REQUIRED"});
  const body=req.body as {filename?:unknown;column_mapping?:unknown;rows?:unknown;company_id?:unknown;notes?:unknown};
  if(body.company_id!==COMPANY_ID || typeof body.filename!=="string" || !body.filename.trim() || !body.column_mapping || typeof body.column_mapping!=="object" || !Array.isArray(body.rows) || body.rows.length===0 || body.rows.length>MAX_ROWS) return res.status(400).json({error:"INVALID_IMPORT_PAYLOAD"});
  const mapping=body.column_mapping as Record<string,string>;
  if(!Object.values(mapping).includes("Date")||!Object.values(mapping).includes("Description")) return res.status(400).json({error:"DATE_AND_DESCRIPTION_MAPPING_REQUIRED"});
  const rows=body.rows as Record<string,unknown>[];
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    const account=await client.query("SELECT id FROM public.company_bank_accounts WHERE id=$1 AND company_id=$2 AND is_active=true AND bank_name ILIKE 'Bank Mandiri' AND currency='IDR' AND account_holder ILIKE 'PT CAHAYA SEJATI TEKNOLOGI' AND coa_id=75594",[BANK_ACCOUNT_ID,COMPANY_ID]);
    if(account.rowCount!==1) throw new Error("PAYROLL_SOURCE_BANK_ACCOUNT_NOT_READY");
    const designation=await client.query("SELECT state FROM public.payroll_dev_funding_source_designations WHERE company_id=$1 AND bank_account_id=$2",[COMPANY_ID,BANK_ACCOUNT_ID]);
    if(designation.rows[0]?.state!=="selected_unverified") throw new Error("PAYROLL_SOURCE_DESIGNATION_MISMATCH");
    const batch=await client.query("INSERT INTO public.bank_mutation_import_batches(filename,status,column_mapping,row_count,company_id,created_by,notes,import_mode) VALUES($1,'DRAFT_IMPORT',$2::jsonb,$3,$4,$5,$6,'RECONCILIATION_ONLY') RETURNING id",[body.filename,JSON.stringify(mapping),rows.length,COMPANY_ID,email,typeof body.notes==="string"?body.notes.slice(0,1000):null]);
    const batchId=Number(batch.rows[0].id);
    let imported=0,skipped=0; const skippedKeys:string[]=[]; const seen=new Set<string>();
    for(let i=0;i<rows.length;i++){
      const raw=rows[i]??{}; const mapped:Record<string,unknown>={};
      for(const [header,canonical] of Object.entries(mapping)) mapped[canonical]=raw[header]??null;
      const suppliedKey=String(mapped.UNIQUE_KEY??"").trim();
      const key=suppliedKey||createHash("sha256").update([COMPANY_ID,BANK_ACCOUNT_ID,normalizeDate(mapped.Date),String(mapped.Description??"").trim(),parseAmount(mapped.Debit),parseAmount(mapped.Credit),parseAmount(mapped.Balance)].join("|")).digest("hex");
      const existingImport=await client.query("SELECT 1 FROM public.bank_mutation_imports WHERE unique_key=$1 LIMIT 1",[key]);
      const existingMutation=await client.query("SELECT 1 FROM public.bank_mutations WHERE mutation_key=$1 AND bank_account_id=$2 LIMIT 1",[key,String(BANK_ACCOUNT_ID)]);
      const duplicate=seen.has(key)||(existingImport.rowCount??0)>0||(existingMutation.rowCount??0)>0;
      if(key)seen.add(key);
      const debit=parseAmount(mapped.Debit),credit=parseAmount(mapped.Credit),balance=parseAmount(mapped.Balance);
      const date=normalizeDate(mapped.Date),description=String(mapped.Description??"").trim();
      const skip=duplicate||(!debit&&!credit)||debit<0||credit<0||balance<0||!date||!description||(debit>0&&credit>0);
      if(skip){skipped++;if(duplicate)skippedKeys.push(key);}
      else imported++;
      const importRow=await client.query("INSERT INTO public.bank_mutation_import_rows(batch_id,row_index,date,description,debit,credit,balance,unique_key,raw,skip_reason,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11) RETURNING id",[batchId,i+1,date||null,description||null,debit||null,credit||null,balance||null,key||null,JSON.stringify(raw),duplicate?"DUPLICATE":(!date||!description||debit<0||credit<0||balance<0||(debit>0&&credit>0))?"INVALID_ROW":"ZERO_AMOUNT",skip?"SKIPPED":"DRAFT"]);
      if(!skip){
        const direction=debit>0?"OUT":"IN";
        const amount=debit>0?debit:credit;
        const normalizedDescription=description.toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
        const canonicalKey=createHash("sha256").update([COMPANY_ID,BANK_ACCOUNT_ID,date,direction,amount.toFixed(2),key].join("|")).digest("hex");
        const mutation=await client.query(
          "INSERT INTO public.bank_mutations(bank_account_id,transaction_date,description,credit_amount,debit_amount,amount,direction,mutation_key,normalized_description,raw_payload,status,company_id,owner_app,owner_company_id,source_app,source_module,source_table,source_id,accounting_posted,import_batch_id,import_row_id,source,source_account,reconciliation_status,canonical_key,source_classification) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,'unmatched',$11,'bizportal',$11,'bizportal_dev','bank_mutation_imports','bank_mutation_import_rows',$12,false,$13,$14,'bank_statement_import',$15,'unmatched',$16,'actual_bank_mutation') RETURNING id",
          [String(BANK_ACCOUNT_ID),date,description,credit,debit,amount,direction,key,normalizedDescription,JSON.stringify(raw),COMPANY_ID,Number(importRow.rows[0].id),batchId,Number(importRow.rows[0].id),"Mandiri •••• 7220",canonicalKey]
        );
        await client.query("UPDATE public.bank_mutation_import_rows SET linked_transaction_type='public.bank_mutations',linked_transaction_id=$2,reconciliation_status='unmatched' WHERE id=$1",[Number(importRow.rows[0].id),Number(mutation.rows[0].id)]);
        await client.query("INSERT INTO public.bank_mutation_imports(import_batch_id,transaction_date,description,debit,credit,balance,unique_key,status,bank_account_id,company_id,import_mode,coa_status,subledger_status,linked_transaction_type,linked_transaction_id,reconciliation_status) VALUES($1,$2::date,$3,$4,$5,$6,$7,'NEED_REVIEW',$8,$9,'RECONCILIATION_ONLY','MISSING','MISSING','public.bank_mutations',$10,'unmatched')",[batchId,date,description,debit||null,credit||null,balance||null,key||null,BANK_ACCOUNT_ID,COMPANY_ID,Number(mutation.rows[0].id)]);
      }
    }
    await client.query("UPDATE public.bank_mutation_import_batches SET row_count=$2 WHERE id=$1",[batchId,imported]);
    await client.query("COMMIT");
    return res.status(201).json({batch_id:batchId,total:rows.length,imported,skipped,skipped_keys:skippedKeys,import_mode:"RECONCILIATION_ONLY",posting_enabled:false,bank_account_id:BANK_ACCOUNT_ID});
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    const code=error instanceof Error?error.message:"IMPORT_SAVE_FAILED";
    req.log?.error({code},"DEV bank mutation draft save failed");
    return res.status(code==="PAYROLL_SOURCE_BANK_ACCOUNT_NOT_READY"||code==="PAYROLL_SOURCE_DESIGNATION_MISMATCH"?409:400).json({error:code});
  } finally { client.release(); }
});
router.get("/recon", async (req,res) => {
  const dateFrom=typeof req.query.date_from==="string"?req.query.date_from:null;
  const dateTo=typeof req.query.date_to==="string"?req.query.date_to:null;
  const limit=Math.min(Math.max(Number(req.query.limit)||500,1),1000);
  if((dateFrom&&!/^\d{4}-\d{2}-\d{2}$/.test(dateFrom))||(dateTo&&!/^\d{4}-\d{2}-\d{2}$/.test(dateTo))) return res.status(400).json({error:"INVALID_DATE_FILTER"});
  try {
    const result=await pool.query(
      "SELECT bm.id,bm.transaction_date,bm.description,COALESCE(bmi.debit,bm.debit_amount)::text AS debit,COALESCE(bmi.credit,bm.credit_amount)::text AS credit,bmi.accounting_class,bmi.erp_category,bm.status,bm.journal_entry_id,bm.import_batch_id,ae.entry_number,COALESCE(bank_line.debit,'0') AS je_debit,COALESCE(bank_line.credit,'0') AS je_credit,ae.date::date AS je_date,bib.filename FROM public.bank_mutations bm LEFT JOIN public.bank_mutation_imports bmi ON bmi.linked_transaction_type='public.bank_mutations' AND bmi.linked_transaction_id=bm.id LEFT JOIN public.bank_mutation_import_batches bib ON bib.id=bm.import_batch_id AND bib.company_id=bm.company_id LEFT JOIN public.accounting_entries ae ON ae.id=bm.journal_entry_id AND ae.company_id=bm.company_id LEFT JOIN public.company_bank_accounts cba ON cba.id::text=bm.bank_account_id AND cba.company_id=bm.company_id LEFT JOIN LATERAL (SELECT SUM(ael.debit)::text AS debit,SUM(ael.credit)::text AS credit FROM public.accounting_entry_lines ael WHERE ael.entry_id=ae.id AND ael.account_id=cba.coa_id) bank_line ON true WHERE bm.company_id=$1 AND bm.bank_account_id=$2 AND bm.source_app='bizportal_dev' AND bm.source_module='bank_mutation_imports' AND ($3::date IS NULL OR bm.transaction_date::date >= $3::date) AND ($4::date IS NULL OR bm.transaction_date::date <= $4::date) ORDER BY bm.transaction_date DESC,bm.id DESC LIMIT $5",
      [COMPANY_ID,String(BANK_ACCOUNT_ID),dateFrom,dateTo,limit]
    );
    return res.json({rows:result.rows});
  } catch(error) {
    req.log?.error({error},"DEV bank mutation reconciliation read failed");
    return res.status(503).json({error:"RECONCILIATION_READ_UNAVAILABLE"});
  }
});
router.get("/:id/preview", async (req,res) => {
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<=0) return res.status(400).json({error:"INVALID_BATCH_ID"});
  try {
    const batch=await pool.query("SELECT id,filename,status,row_count,company_id,import_mode,created_at FROM public.bank_mutation_import_batches WHERE id=$1 AND company_id=$2",[id,COMPANY_ID]);
    if(batch.rowCount!==1) return res.status(404).json({error:"BATCH_NOT_FOUND"});
    const rows=await pool.query("SELECT bmi.id,bmi.transaction_date,bmi.description,bmi.debit::text,bmi.credit::text,bmi.balance::text,bmi.erp_category,bmi.accounting_class,bmi.status,bm.journal_entry_id,NULL::text AS journal_entry_number,bmi.unique_key,bmi.used_fallback_coa,bmi.reconciliation_status,bmi.linked_transaction_type,bmi.linked_transaction_id,bmi.rejection_reason,bmi.rejected_by,bmi.coa_status,bmi.subledger_status,bmi.company_id,bmi.revenue_company_id,bmi.collecting_company_id,bmi.transaction_pair_id FROM public.bank_mutation_imports bmi LEFT JOIN public.bank_mutations bm ON bmi.linked_transaction_type='public.bank_mutations' AND bmi.linked_transaction_id=bm.id WHERE bmi.import_batch_id=$1 ORDER BY bmi.id",[id]);
    const skipped=await pool.query("SELECT id,row_index,date,description,debit::text,credit::text,unique_key,skip_reason FROM public.bank_mutation_import_rows WHERE batch_id=$1 AND status='SKIPPED' ORDER BY row_index",[id]);
    return res.json({batch:batch.rows[0],rows:rows.rows,skipped_rows:skipped.rows});
  } catch(error) {
    req.log?.error({error,batchId:id},"DEV bank import batch preview failed");
    return res.status(503).json({error:"BATCH_PREVIEW_UNAVAILABLE"});
  }
});

export default router;
