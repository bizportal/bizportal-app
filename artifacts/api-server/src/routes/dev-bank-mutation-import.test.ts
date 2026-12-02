import { describe,it,expect,vi } from "vitest";
const { mockConnect,mockQuery } = vi.hoisted(()=>({mockConnect:vi.fn(),mockQuery:vi.fn()}));
vi.mock("@workspace/db",()=>({pool:{connect:mockConnect,query:mockQuery}}));
import { parseAmount,normalizeDate,default as importRouter } from "./dev-bank-mutation-import";
import express from "express";
import ExcelJS from "exceljs";
import pg from "pg";
import { createDevAuthRouter, setProductionSessionCookie } from "./dev-auth";

describe("DEV bank mutation import",()=>{
  it.each([
    ["1.234.567",1234567],
    ["1.234.567,89",1234567.89],
    ["1,234,567.89",1234567.89],
    ["Rp 25.000",25000],
    [25000,25000],
    ["",0],
  ])("parses Indonesian and international amount %s", (input,expected)=>{
    expect(parseAmount(input)).toBe(expected);
  });
  it.each([
    ["02/12/2026","2026-12-02"],
    ["2-12-2026","2026-12-02"],
    ["2026-12-02","2026-12-02"],
    ["not-a-date",""],
  ])("normalizes statement date %s", (input,expected)=>{
    expect(normalizeDate(input)).toBe(expected);
  });
  it("serves authenticated CSV preview and refuses unauthenticated preview",async()=>{
    const previous={app:process.env.APP_ENV,node:process.env.NODE_ENV,secret:process.env.SESSION_SECRET,emails:process.env.DEV_LOGIN_EMAILS,role:process.env.DEV_LOGIN_ROLE,flag:process.env.BIZPORTAL_BANK_MUTATION_IMPORT_ENABLED_DEV};
    process.env.APP_ENV="development"; process.env.NODE_ENV="test";
    process.env.SESSION_SECRET="qa-only-session-secret-012345678901234567890123";
    process.env.DEV_LOGIN_EMAILS="qa-owner@example.invalid"; process.env.DEV_LOGIN_ROLE="owner"; process.env.BIZPORTAL_BANK_MUTATION_IMPORT_ENABLED_DEV="true";
    const app=express(); app.use(express.json()); app.use(createDevAuthRouter()); app.use("/api/bank-mutation-import",importRouter);
    const server=app.listen(0,"127.0.0.1");
    try {
      await new Promise<void>(resolve=>server.once("listening",resolve));
      const address=server.address(); if(!address||typeof address==="string") throw new Error("TEST_SERVER_ADDRESS_UNAVAILABLE");
      const base=`http://127.0.0.1:${address.port}`;
      const csv="Tanggal,Keterangan,Debit,Kredit,Saldo\n02/12/2026,GAJI QA,1.234.567,,10.000.000\n";
      const deniedForm=new FormData(); deniedForm.append("file",new Blob([csv],{type:"text/csv"}),"mandiri-qa.csv");
      const denied=await fetch(base+"/api/bank-mutation-import/preview",{method:"POST",body:deniedForm});
      expect(denied.status).toBe(401);
      const login=await fetch(base+"/auth/dev-login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({email:"qa-owner@example.invalid"})});
      expect(login.status).toBe(200);
      const cookie=(login.headers.get("set-cookie")??"").split(";")[0];
      expect(cookie).toContain("bizportal_dev_session=");
      const form=new FormData(); form.append("file",new Blob([csv],{type:"text/csv"}),"mandiri-qa.csv");
      const preview=await fetch(base+"/api/bank-mutation-import/preview",{method:"POST",headers:{cookie},body:form});
      expect(preview.status).toBe(200);
      const body=await preview.json() as any;
      expect(body.total_rows).toBe(1);
      expect(body.auto_mapping).toMatchObject({Tanggal:"Date",Keterangan:"Description",Debit:"Debit"});
      expect(body.sheet_valid).toBe(true);
      const workbook=new ExcelJS.Workbook(); const sheet=workbook.addWorksheet("Mutasi");
      sheet.addRow(["Tanggal","Keterangan","Debit","Kredit","Saldo"]);
      sheet.addRow(["02/12/2026","GAJI QA XLSX","1.234.567",null,"10.000.000"]);
      const xlsx=await workbook.xlsx.writeBuffer();
      const xlsxForm=new FormData(); xlsxForm.append("file",new Blob([xlsx],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}),"mandiri-qa.xlsx");
      const xlsxPreview=await fetch(base+"/api/bank-mutation-import/preview",{method:"POST",headers:{cookie},body:xlsxForm});
      expect(xlsxPreview.status).toBe(200);
      expect((await xlsxPreview.json() as any).total_rows).toBe(1);
      const sqlCalls:string[]=[];
      const client={query:vi.fn(async (sql:string)=>{
        sqlCalls.push(sql);
        if(sql.includes("FROM public.company_bank_accounts")&&sql.includes("coa_id=75594")) return {rows:[{id:17}],rowCount:1};
        if(sql==="SELECT state FROM public.payroll_dev_funding_source_designations WHERE company_id=$1 AND bank_account_id=$2") return {rows:[{state:"selected_unverified"}],rowCount:1};
        if(sql.startsWith("INSERT INTO public.bank_mutation_import_batches")) return {rows:[{id:900}],rowCount:1};
        if(sql.startsWith("SELECT 1 FROM public.bank_mutation_imports")||sql.startsWith("SELECT 1 FROM public.bank_mutations")) return {rows:[],rowCount:0};
        if(sql.startsWith("INSERT INTO public.bank_mutation_import_rows")) return {rows:[{id:501}],rowCount:1};
        if(sql.startsWith("INSERT INTO public.bank_mutations")) return {rows:[{id:701}],rowCount:1};
        return {rows:[],rowCount:1};
      }),release:vi.fn()};
      mockConnect.mockResolvedValueOnce(client);
      const saved=await fetch(base+"/api/bank-mutation-import/save",{method:"POST",headers:{cookie,"content-type":"application/json"},body:JSON.stringify({filename:"mandiri-qa.csv",column_mapping:{Tanggal:"Date",Keterangan:"Description",Debit:"Debit",Kredit:"Credit",Saldo:"Balance",Referensi:"UNIQUE_KEY"},rows:[{Tanggal:"02/12/2026",Keterangan:"GAJI QA",Debit:"1.234.567",Kredit:"",Saldo:"10.000.000",Referensi:"QA-REF-01"},{Tanggal:"02/12/2026",Keterangan:"GAJI QA DUPLIKAT",Debit:"1.234.567",Kredit:"",Saldo:"10.000.000",Referensi:"QA-REF-01"}],company_id:1,notes:"isolated route test"})});
      expect(saved.status).toBe(201);
      const savedBody=await saved.json() as any;
      expect(savedBody).toMatchObject({batch_id:900,total:2,imported:1,skipped:1,bank_account_id:17,import_mode:"RECONCILIATION_ONLY",posting_enabled:false});
      expect(sqlCalls.some(q=>q.includes("accounting_entries")||q.includes("journal_entries"))).toBe(false);
      expect(client.release).toHaveBeenCalledOnce();
    } finally {
      await new Promise<void>(resolve=>server.close(()=>resolve()));
      for(const [key,value] of [["APP_ENV",previous.app],["NODE_ENV",previous.node],["SESSION_SECRET",previous.secret],["DEV_LOGIN_EMAILS",previous.emails],["DEV_LOGIN_ROLE",previous.role],["BIZPORTAL_BANK_MUTATION_IMPORT_ENABLED_DEV",previous.flag]] as const){if(value===undefined)delete process.env[key];else process.env[key]=value;}
    }
  });
  it("accepts only an active Owner from the verified signed email-OTP DEV session",async()=>{
    const previous={app:process.env.APP_ENV,node:process.env.NODE_ENV,secret:process.env.BIZPORTAL_SESSION_SECRET,otp:process.env.BIZPORTAL_SIGNED_OTP_ENABLED_DEV,flag:process.env.BIZPORTAL_BANK_MUTATION_IMPORT_ENABLED_DEV};
    process.env.APP_ENV="development";process.env.NODE_ENV="test";
    process.env.BIZPORTAL_SESSION_SECRET="qa-signed-otp-import-secret-01234567890123456789";
    process.env.BIZPORTAL_SIGNED_OTP_ENABLED_DEV="true";
    process.env.BIZPORTAL_BANK_MUTATION_IMPORT_ENABLED_DEV="true";
    mockQuery.mockImplementation(async(sql:string)=>{
      if(sql.includes("from public.users")){
        return {rows:[{user_data:{id:"qa-owner",email:"qa-owner@example.invalid",role:"owner",company_id:1,status:"active",is_active:true}}],rowCount:1};
      }
      return {rows:[],rowCount:0};
    });
    const app=express();app.use(express.json());app.get("/qa-only/session",(_req,res)=>{
      setProductionSessionCookie(res,{id:"qa-owner",email:"qa-owner@example.invalid",issuedAt:Date.now(),expiresAt:Date.now()+600000});
      res.json({ok:true});
    });app.use("/api/bank-mutation-import",importRouter);
    const server=app.listen(0,"127.0.0.1");
    try{
      await new Promise<void>(resolve=>server.once("listening",resolve));
      const address=server.address();if(!address||typeof address==="string")throw new Error("TEST_SERVER_ADDRESS_UNAVAILABLE");
      const base=`http://127.0.0.1:${address.port}`;
      const session=await fetch(base+"/qa-only/session");
      const cookie=(session.headers.get("set-cookie")??"").split(";")[0]??"";
      expect(cookie).toContain("bizportal_supabase_session=");
      const allowed=await fetch(base+"/api/bank-mutation-import/recon",{headers:{cookie}});
      expect(allowed.status).toBe(200);
      expect(await allowed.json()).toEqual({rows:[]});
      mockQuery.mockImplementation(async(sql:string)=>{
        if(sql.includes("from public.users")){
          return {rows:[{user_data:{id:"qa-owner",email:"qa-owner@example.invalid",role:"admin",company_id:1,status:"active",is_active:true}}],rowCount:1};
        }
        return {rows:[],rowCount:0};
      });
      const denied=await fetch(base+"/api/bank-mutation-import/recon",{headers:{cookie}});
      expect(denied.status).toBe(401);
    }finally{
      await new Promise<void>(resolve=>server.close(()=>resolve()));
      mockQuery.mockReset();
      for(const [key,value] of [["APP_ENV",previous.app],["NODE_ENV",previous.node],["BIZPORTAL_SESSION_SECRET",previous.secret],["BIZPORTAL_SIGNED_OTP_ENABLED_DEV",previous.otp],["BIZPORTAL_BANK_MUTATION_IMPORT_ENABLED_DEV",previous.flag]] as const){if(value===undefined)delete process.env[key];else process.env[key]=value;}
    }
  });
});

  it.skipIf(!process.env.BANK_IMPORT_QA_PG_URL)("saves reconciliation-only import to disposable PostgreSQL and skips duplicate keys",async()=>{
    const {Pool}=pg;
    const realPool=new Pool({connectionString:process.env.BANK_IMPORT_QA_PG_URL,max:2});
    const previous={app:process.env.APP_ENV,node:process.env.NODE_ENV,secret:process.env.SESSION_SECRET,emails:process.env.DEV_LOGIN_EMAILS,role:process.env.DEV_LOGIN_ROLE,flag:process.env.BIZPORTAL_BANK_MUTATION_IMPORT_ENABLED_DEV};
    process.env.APP_ENV="development";process.env.NODE_ENV="test";
    process.env.SESSION_SECRET="qa-only-session-secret-012345678901234567890123";
    process.env.DEV_LOGIN_EMAILS="qa-owner@example.invalid";process.env.DEV_LOGIN_ROLE="owner";
    process.env.BIZPORTAL_BANK_MUTATION_IMPORT_ENABLED_DEV="true";
    try {
      await realPool.query(`CREATE TABLE public.company_bank_accounts(id integer primary key,company_id integer,is_active boolean,bank_name text,currency text,account_holder text,coa_id integer)`);
      await realPool.query(`CREATE TABLE public.payroll_dev_funding_source_designations(company_id integer,bank_account_id integer,state text,primary key(company_id,bank_account_id))`);
      await realPool.query(`CREATE TABLE public.bank_mutation_import_batches(id serial primary key,filename text,status text,column_mapping jsonb,row_count integer,company_id integer,created_by text,notes text,created_at timestamptz default now(),updated_at timestamptz default now(),import_mode text)`);
      await realPool.query(`CREATE TABLE public.bank_mutation_import_rows(id serial primary key,batch_id integer references public.bank_mutation_import_batches(id),row_index integer,date text,description text,debit numeric,credit numeric,balance numeric,unique_key text,raw jsonb,skip_reason text,status text,linked_transaction_type text,linked_transaction_id integer,reconciliation_status text)`);
      await realPool.query(`CREATE TABLE public.bank_mutation_imports(id serial primary key,import_batch_id integer references public.bank_mutation_import_batches(id),transaction_date date,description text,debit numeric,credit numeric,balance numeric,unique_key text unique,status text not null,bank_account_id integer,company_id integer,import_mode text,coa_status text,subledger_status text,linked_transaction_type text,linked_transaction_id integer,reconciliation_status text,accounting_class text,erp_category text,used_fallback_coa boolean,rejection_reason text,rejected_by text,revenue_company_id integer,collecting_company_id integer,transaction_pair_id text,journal_entry_id integer)`);
      await realPool.query(`CREATE TABLE public.bank_mutations(id serial primary key,bank_account_id text,transaction_date text not null,description text not null default '',credit_amount numeric not null default 0,debit_amount numeric not null default 0,amount numeric not null,direction text not null,mutation_key text not null,normalized_description text not null default '',provider_name text,provider_order_id text,raw_payload jsonb,status text not null default 'unmatched',matched_payment_id integer,matched_order_id integer,uploaded_proof_url text,site_id integer,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),company_id integer,owner_app text,owner_company_id integer,owner_tenant_id integer,source_app text,source_module text,source_table text,source_id integer,approved_by_app text,approved_by_role text,accounting_posted boolean not null default false,journal_id text,import_batch_id integer,import_row_id integer,source text,source_account text,reconciliation_status text,linked_transaction_type text,linked_transaction_id integer,journal_entry_id integer,sheet_config_id integer,expense_category text,expense_classification_source text,expense_classification_confidence integer,expense_suggested_account_type text,expense_suggested_account_subtype text,expense_classification_notes text,expense_detected_vendor text,expense_is_internal_transfer boolean default false,expense_classified_at timestamptz,bank_reference text,canonical_key text unique,approved_at timestamptz,approved_by text,posted_by text,posted_at timestamptz,suspected_duplicate boolean not null default false,matching_type text,matching_group_id integer,recon_config_code text,source_classification text not null default 'unknown',review_reason text,review_code text,proof_ocr_status text not null default 'not_started',proof_ocr_result jsonb,proof_ocr_error text,proof_ocr_completed_at timestamptz)`);
      await realPool.query(`CREATE TABLE public.accounting_entries(id integer primary key,company_id integer,entry_number text,date date)`);
      await realPool.query(`CREATE TABLE public.accounting_entry_lines(entry_id integer,account_id integer,debit numeric,credit numeric)`);
      await realPool.query(`CREATE UNIQUE INDEX bank_mutation_key_account_unique_qa ON public.bank_mutations(mutation_key,bank_account_id) WHERE bank_account_id IS NOT NULL`);
      await realPool.query("INSERT INTO public.company_bank_accounts VALUES(17,1,true,'Bank Mandiri','IDR','PT CAHAYA SEJATI TEKNOLOGI',75594)");
      await realPool.query("INSERT INTO public.payroll_dev_funding_source_designations VALUES(1,17,'selected_unverified')");
      mockConnect.mockImplementation(()=>realPool.connect());
      mockQuery.mockImplementation((sql:string,values?:any[])=>realPool.query(sql,values));
      const app=express();app.use(express.json());app.use(createDevAuthRouter());app.use("/api/bank-mutation-import",importRouter);
      const server=app.listen(0,"127.0.0.1");
      try {
        await new Promise<void>(resolve=>server.once("listening",resolve));
        const address=server.address();if(!address||typeof address==="string")throw new Error("TEST_SERVER_ADDRESS_UNAVAILABLE");
        const base=`http://127.0.0.1:${address.port}`;
        const login=await fetch(base+"/auth/dev-login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({email:"qa-owner@example.invalid"})});
        const cookie=(login.headers.get("set-cookie")??"").split(";")[0];
        const body={filename:"mandiri-qa.csv",column_mapping:{Date:"Date",Description:"Description",Debit:"Debit",Credit:"Credit",Balance:"Balance",Ref:"UNIQUE_KEY"},rows:[{Date:"02/12/2026",Description:"PAYROLL QA",Debit:"1.234.567",Credit:"",Balance:"10.000.000",Ref:"BANK-QA-001"},{Date:"02/12/2026",Description:"PAYROLL QA DUP",Debit:"1.234.567",Credit:"",Balance:"10.000.000",Ref:"BANK-QA-001"}],company_id:1};
        const first=await fetch(base+"/api/bank-mutation-import/save",{method:"POST",headers:{cookie,"content-type":"application/json"},body:JSON.stringify(body)});
        const firstBody=await first.json() as any;
        expect({status:first.status,body:firstBody}).toMatchObject({status:201,body:{total:2,imported:1,skipped:1,bank_account_id:17,posting_enabled:false}});
        const secondBody={...body,rows:[body.rows[0]]};
        const second=await fetch(base+"/api/bank-mutation-import/save",{method:"POST",headers:{cookie,"content-type":"application/json"},body:JSON.stringify(secondBody)});
        expect(second.status).toBe(201);
        expect(await second.json()).toMatchObject({total:1,imported:0,skipped:1,bank_account_id:17,posting_enabled:false});
        const counts=await realPool.query("SELECT (SELECT count(*)::int FROM public.bank_mutation_import_batches) batches,(SELECT count(*)::int FROM public.bank_mutation_import_rows) audit_rows,(SELECT count(*)::int FROM public.bank_mutation_imports) imports,(SELECT count(*)::int FROM public.bank_mutations) canonical_mutations,(SELECT count(*)::int FROM public.bank_mutation_import_rows WHERE linked_transaction_type='public.bank_mutations' AND linked_transaction_id IS NOT NULL) linked_rows");
        expect(counts.rows[0]).toEqual({batches:2,audit_rows:3,imports:1,canonical_mutations:1,linked_rows:1});
        const preview=await fetch(base+"/api/bank-mutation-import/1/preview",{headers:{cookie}});
        const previewBody=await preview.json() as any;
        expect({status:preview.status,body:previewBody}).toMatchObject({status:200,body:{batch:{id:1,company_id:1,import_mode:"RECONCILIATION_ONLY"},rows:[{transaction_date:"2026-12-02T00:00:00.000Z",linked_transaction_type:"public.bank_mutations",linked_transaction_id:1}]}});
        const recon=await fetch(base+"/api/bank-mutation-import/recon?date_from=2026-12-01&date_to=2026-12-03",{headers:{cookie}});
        expect(recon.status).toBe(200);
        expect(await recon.json()).toMatchObject({rows:[{id:1,transaction_date:"2026-12-02",description:"PAYROLL QA",debit:"1234567",status:"unmatched",import_batch_id:1,filename:"mandiri-qa.csv"}]});
      } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));}
    } finally {
      mockConnect.mockReset(); mockQuery.mockReset();
      for(const [key,value] of [["APP_ENV",previous.app],["NODE_ENV",previous.node],["SESSION_SECRET",previous.secret],["DEV_LOGIN_EMAILS",previous.emails],["DEV_LOGIN_ROLE",previous.role],["BIZPORTAL_BANK_MUTATION_IMPORT_ENABLED_DEV",previous.flag]] as const){if(value===undefined)delete process.env[key];else process.env[key]=value;}
      await realPool.end();
    }
  },30000);

it("keeps the DEV importer hidden when its feature flag is OFF",async()=>{
  const previous={app:process.env.APP_ENV,node:process.env.NODE_ENV,flag:process.env.BIZPORTAL_BANK_MUTATION_IMPORT_ENABLED_DEV};
  process.env.APP_ENV="development";process.env.NODE_ENV="test";
  delete process.env.BIZPORTAL_BANK_MUTATION_IMPORT_ENABLED_DEV;
  const app=express();app.use("/api/bank-mutation-import",importRouter);
  const server=app.listen(0,"127.0.0.1");
  try{
    await new Promise<void>(resolve=>server.once("listening",resolve));
    const address=server.address();if(!address||typeof address==="string")throw new Error("TEST_SERVER_ADDRESS_UNAVAILABLE");
    const response=await fetch(`http://127.0.0.1:${address.port}/api/bank-mutation-import/recon`);
    expect(response.status).toBe(404);
  }finally{
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    for(const [key,value] of [["APP_ENV",previous.app],["NODE_ENV",previous.node],["BIZPORTAL_BANK_MUTATION_IMPORT_ENABLED_DEV",previous.flag]] as const){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  }
});
