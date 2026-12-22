import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";

const { state, query } = vi.hoisted(() => ({
  state: { dev:true, actor:null as null | {role:string;companyId:number|null} },
  query:vi.fn(),
}));
vi.mock("@workspace/db",()=>({pool:{query}}));
vi.mock("./dev-auth",()=>({isDevelopmentEnvironment:()=>state.dev}));
vi.mock("./admin-auth",()=>({authenticateAdmin:(req:any,res:any,next:()=>void)=>{
  if (!state.actor) return res.status(401).json({error:"Unauthorized"});
  req.adminUser=state.actor; next();
}}));
import router from "./dev-ar-aging";

let server:Server, url:string;
beforeAll(async()=>{
  const app=express();app.use("/api",router);
  server=createServer(app);server.listen(0,"127.0.0.1");await once(server,"listening");
  url="http://127.0.0.1:"+ (server.address() as AddressInfo).port + "/api/reports/ar-aging";
});
afterAll(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));});
beforeEach(()=>{state.dev=true;state.actor={role:"finance",companyId:1};query.mockReset();query.mockResolvedValue({rows:[]});});
async function read(q="?companyId=1"){
  const response=await fetch(url+q);return {status:response.status,body:await response.json() as Record<string, unknown>};
}
const row=(id:number,days:number,total:string,paid:string)=>({id,doc_number:"INV-"+id,customer_name:"Synthetic",total_cents:total,paid_cents:paid,invoice_day:"2026-09-01",days_old:days});
describe("DEV AR aging protected read-only endpoint",()=>{
  it("restores the exact UI contract with partial, full paid and all bucket boundaries",async()=>{
    query.mockResolvedValue({rows:[row(1,0,"10001","1"),row(2,30,"100","0"),row(3,31,"200","0"),row(4,60,"300","0"),row(5,61,"400","0"),row(6,90,"500","100"),row(7,91,"600","0"),row(8,120,"100","100")]});
    const result=await read();
    expect(result.status).toBe(200);expect(result.body.items).toHaveLength(7);
    expect(result.body.buckets).toEqual({"0-30":101,"31-60":5,"61-90":8,"90+":6});
    expect(result.body.total).toBe(120);expect(result.body.basis).toBe("sales_documents");expect(result.body.ledgerReconciled).toBe(false);
    expect(query).toHaveBeenCalledTimes(1);const [sql,params]=query.mock.calls[0];
    expect(params).toEqual([1]);expect(sql).toContain("company_id = $1");
    expect(sql).toContain("invoice_status::text = 'invoiced'");expect(sql).toContain("status::text in ('confirmed','done')");
    expect(sql.trim()).toMatch(/^select/i);expect(sql).not.toMatch(/\b(update|insert|delete|alter|truncate)\b/i);
  });
  it("returns zero for genuinely empty authorized scope",async()=>{const r=await read();expect(r.status).toBe(200);expect(r.body.total).toBe(0);expect(r.body.items).toEqual([]);});
  it("denies anonymous without querying",async()=>{state.actor=null;expect((await read()).status).toBe(401);expect(query).not.toHaveBeenCalled();});
  it("keeps PROD route inaccessible",async()=>{state.dev=false;expect((await read()).status).toBe(404);expect(query).not.toHaveBeenCalled();});
  it("denies wrong company, unbound finance and unauthorized role",async()=>{
    expect((await read("?companyId=3")).status).toBe(403);
    state.actor={role:"finance",companyId:null};expect((await read()).status).toBe(403);
    state.actor={role:"gudang",companyId:1};expect((await read()).status).toBe(403);expect(query).not.toHaveBeenCalled();
  });
  it("rejects missing, consolidated, conflicting and malformed scopes",async()=>{
    for(const q of ["","?companyId=all","?companyId=1&company=3","?companyId=1&companyId=3","?companyId=0","?companyId=1.5"]) expect((await read(q)).status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });
  it("permits existing super admin explicitly selected company",async()=>{state.actor={role:"super_admin",companyId:null};expect((await read("?company=3")).status).toBe(200);expect(query.mock.calls[0][1]).toEqual([3]);});
  it("fails closed on read errors and malformed financial rows",async()=>{
    query.mockRejectedValueOnce(new Error("db down"));expect((await read()).status).toBe(503);
    query.mockResolvedValueOnce({rows:[row(1,0,"100","-1")]});expect((await read()).status).toBe(503);
  });
});
