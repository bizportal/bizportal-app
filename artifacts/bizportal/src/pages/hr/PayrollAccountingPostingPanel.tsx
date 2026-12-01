import React,{useEffect,useRef,useState} from "react";
import {Button} from "@/components/ui/button";
type Props={companyId:number;runId:number;canPostAccounting:boolean;onPosted:()=>Promise<void>};
type Preview={companyId:number;runId:number;status:string;approvedSnapshotMatches:boolean;digest:string;
  itemCount:number;gross:string;deductions:string;net:string;blockedReasons:string[];
  readyForPayment:false;accountingPosted:false};
const digestValid=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f]{64}$/.test(v);
const amount=(v:unknown):v is string=>typeof v==="string"&&/^(0|[1-9][0-9]*)(?:\.[0-9]{1,2})?$/.test(v);
const calendarDate=(value:string)=>{
  if(!/^20\d\d-(0[1-9]|1[0-2])-[0-3]\d$/.test(value))return false;
  const time=Date.parse(value+"T00:00:00.000Z");
  return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value;
};
const money=(v:string)=>new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:2}).format(Number(v));
export function PayrollAccountingPostingPanel({companyId,runId,canPostAccounting,onPosted}:Props){
  const [preview,setPreview]=useState<Preview|null>(null),[postingDate,setPostingDate]=useState("");
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState("");
  const [confirmed,setConfirmed]=useState(false);
  const inFlight=useRef(false),accepted=useRef(false),alive=useRef(true);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const url=(suffix:string)=>`/api/payroll/runs/${runId}/${suffix}?companyId=${companyId}`;
  async function request(suffix:string,body?:unknown){
    const response=await fetch(url(suffix),{credentials:"include",cache:"no-store",
      ...(body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{})});
    const data=await response.json().catch(()=>null);
    if(!response.ok){
      const code=typeof data?.code==="string"&&/^[A-Z][A-Z0-9_]{1,79}$/.test(data.code)?` (${data.code})`:"";
      const safeReasons=["integrity_guard","permission_denied","sql_failed","database_unavailable","transaction_conflict","unexpected"];
      const diagnostic=data?.diagnostic;
      const reason=import.meta.env.DEV&&response.status===503&&
        diagnostic?.stage==="transaction"&&safeReasons.includes(diagnostic?.reason)
        ?` [transaction: ${diagnostic.reason}]`:"";
      throw Error(`${typeof data?.message==="string"?data.message:`HTTP ${response.status}`}${code}${reason}`);
    }
    if(data?.companyId!==companyId||data?.runId!==runId)throw Error("Lingkup Payroll tidak sesuai.");
    return data;
  }
  async function load(){
    if(inFlight.current||accepted.current)return;
    inFlight.current=true;setBusy(true);setError("");setNotice("");setPreview(null);
    try{
      const data=await request("super-admin-approval-preview");
      if(data.status!=="reviewed"||typeof data.approvedSnapshotMatches!=="boolean"||
        !digestValid(data.digest)||!Number.isSafeInteger(data.itemCount)||data.itemCount<1||
        ![data.gross,data.deductions,data.net].every(amount)||!Array.isArray(data.blockedReasons)||
        data.readyForPayment!==false||data.accountingPosted!==false)throw Error("Pratinjau jurnal akrual tidak valid.");
      if(alive.current)setPreview(data as Preview);
    }catch(e){if(alive.current)setError(e instanceof Error?e.message:"Pratinjau gagal.");}
    finally{inFlight.current=false;if(alive.current)setBusy(false);}
  }
  const ready=!confirmed&&canPostAccounting&&preview?.approvedSnapshotMatches===true&&calendarDate(postingDate);
  async function post(){
    if(inFlight.current||accepted.current||!ready||!preview)return;
    if(!window.confirm("Posting jurnal akrual Payroll yang sudah disetujui? Ini tidak melakukan transfer bank atau menandai gaji dibayar."))return;
    inFlight.current=true;setBusy(true);setError("");setNotice("");
    try{
      const data=await request("post-accounting",{expectedDigest:preview.digest,postingDate});
      if(data.ok!==true||data.accountingPosted!==true||data.salaryPaid!==false||
        !Number.isSafeInteger(data.entryId)||data.entryId<=0)throw Error("Bukti posting belum valid. Muat ulang sebelum mencoba lagi.");
      // A validated response is not invalidated by a failed detail refresh.
      accepted.current=true;
      if(alive.current){setConfirmed(true);setPreview(null);setNotice("Jurnal akrual tercatat. Gaji belum dibayar.");}
      try { await onPosted(); }
      catch { if(alive.current)setError("Jurnal telah tercatat, tetapi rincian belum berhasil dimuat ulang. Gunakan Refresh; jangan posting ulang."); }
    }catch(e){if(alive.current){setPreview(null);setError((e instanceof Error?e.message:"Posting belum terkonfirmasi.")+" Periksa status terbaru sebelum mencoba lagi.");}}
    finally{inFlight.current=false;if(alive.current)setBusy(false);}
  }
  return <section className="space-y-3 rounded-lg border p-3 text-sm" aria-label="Posting jurnal akrual Payroll">
    <h3 className="font-semibold">Jurnal akrual Payroll</h3>
    <p className="text-xs text-muted-foreground">Hanya untuk snapshot yang cocok dengan satu persetujuan Owner/Super Admin yang ditetapkan. Posting jurnal tidak mentransfer dana dan tidak menandai gaji dibayar.</p>
    <Button variant="outline" disabled={busy||confirmed} onClick={()=>void load()}>Periksa snapshot yang disetujui</Button>
    {error&&<p role="alert" className="text-red-600">{error}</p>}
    {notice&&<p role="status">{notice}</p>}
    {preview&&<>
      <p role="status">{preview.itemCount} item · Kotor {money(preview.gross)} · Potongan {money(preview.deductions)} · Bersih {money(preview.net)}</p>
      {!preview.approvedSnapshotMatches&&<p role="alert" className="text-amber-700">Snapshot persetujuan berubah atau bukti tidak cocok. Posting ditolak.</p>}
      {preview.approvedSnapshotMatches&&!canPostAccounting&&<p role="status" className="text-amber-700">Runtime jurnal akrual khusus belum siap. Tidak ada jurnal atau pembayaran yang dibuat.</p>}
      {preview.approvedSnapshotMatches&&canPostAccounting&&<div className="space-y-2">
        <label className="block text-xs">Tanggal jurnal<input aria-label="Tanggal jurnal akrual" type="date" className="mt-1 block rounded border bg-background p-2" value={postingDate} onChange={e=>setPostingDate(e.target.value)}/></label>
        <Button disabled={busy||!ready} onClick={()=>void post()}>Posting Jurnal Akrual</Button>
      </div>}
    </>}
  </section>;
}
