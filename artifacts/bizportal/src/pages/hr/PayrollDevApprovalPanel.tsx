import {useEffect,useRef,useState} from "react";
import {Button} from "@/components/ui/button";

// Shared approval-only controls. Server capabilities and signed OTP authorize
// each environment; this panel never enables a writer by itself.
type Preview={companyId:number;runId:number;status:string;canApprove:boolean;
  blockedReasons:string[];itemCount:number;gross:string;deductions:string;net:string;
  digest:string;fullCoverage:boolean;kasbonReservationVerified:boolean;
  readyForPayment:false;accountingPosted:false};
const money=(s:string)=>new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:2}).format(Number(s));
const amount=(v:unknown):v is string=>typeof v==="string"&&/^(0|[1-9][0-9]*)(?:\.[0-9]{1,2})?$/.test(v);
const reasons:Record<string,string>={
  RUN_NOT_CLEAN_DRAFT:"Periode bukan Draft bersih",
  ACTIVE_EMPLOYEE_COVERAGE_INCOMPLETE:"Item gaji belum mencakup seluruh karyawan aktif",
  PAID_OR_INVALID_ITEM:"Ada item tidak valid atau sudah dibayar",
  PAYROLL_TOTALS_MISMATCH:"Nominal gaji atau potongan tidak cocok",
  KASBON_RESERVATIONS_INVALID:"Reservasi kasbon tidak sesuai",
  SUPER_ADMIN_APPROVAL_DISABLED:"Penyimpanan persetujuan belum diaktifkan",
};
async function request(url:string,options:RequestInit={}){
  const response=await fetch(url,{credentials:"include",cache:"no-store",
    headers:{"Content-Type":"application/json"},...options});
  const data:unknown=await response.json().catch(()=>null);
  if(!response.ok)throw Error((data as {message?:string}|null)?.message??"Permintaan persetujuan gagal.");
  return data;
}
export function PayrollDevApprovalPanel({companyId,runId,onApproved}:{
  companyId:number;runId:number;onApproved:()=>Promise<void>;
}){
  const [preview,setPreview]=useState<Preview|null>(null);
  const [note,setNote]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [confirmed,setConfirmed]=useState(false);
  const inFlight=useRef(false);
  const accepted=useRef(false);
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const url=(suffix:string)=>"/api/payroll/runs/"+runId+"/"+suffix+"?companyId="+companyId;
  async function load(){
    if(inFlight.current||accepted.current)return;
    inFlight.current=true;
    setBusy(true);setError("");setNotice("");setPreview(null);
    try{
      const data=await request(url("super-admin-approval-preview")) as Preview;
      if(!data||data.companyId!==companyId||data.runId!==runId||data.status!=="draft"||
        typeof data.canApprove!=="boolean"||!Number.isSafeInteger(data.itemCount)||data.itemCount<0||
        ![data.gross,data.deductions,data.net].every(amount)||typeof data.digest!=="string"||
        !/^[0-9a-f]{64}$/.test(data.digest)||!Array.isArray(data.blockedReasons)||
        !data.blockedReasons.every(x=>typeof x==="string")||
        data.readyForPayment!==false||data.accountingPosted!==false)
        throw Error("Respons pratinjau persetujuan tidak sesuai.");
      if(alive.current)setPreview(data);
    }catch(e){if(alive.current)setError(e instanceof Error?e.message:"Pratinjau gagal.");}
    finally{inFlight.current=false;if(alive.current)setBusy(false);}
  }
  const ready=!confirmed&&preview?.canApprove===true&&preview.itemCount>0&&preview.fullCoverage===true&&
    preview.kasbonReservationVerified===true&&preview.blockedReasons.length===0&&note.trim().length>=10&&note.length<=500&&!note.includes("[PAYROLL_SUPER_ADMIN_APPROVAL_V1]");
  async function approve(){
    if(inFlight.current||accepted.current||!ready||!preview)return;
    if(!window.confirm("Setujui Payroll satu kali sebagai Owner/Super Admin yang ditetapkan dan kunci Draft? Tidak membuat jurnal atau pembayaran."))return;
    inFlight.current=true;
    setBusy(true);setError("");setNotice("");
    try{
      const data=await request(url("super-admin-approve"),{method:"POST",body:JSON.stringify({
        confirm:true,expectedDigest:preview.digest,note:note.trim(),
      })}) as {companyId:number;runId:number;status:string;oneSuperAdminApproval:boolean;oneAuthorizedPayrollApproval?:boolean;approvedActorRole?:string;
        readyForPayment:boolean;accountingPosted:boolean;paid:boolean};
      if(!data||data.companyId!==companyId||data.runId!==runId||data.status!=="reviewed"||
        !(data.oneSuperAdminApproval===true && (data.approvedActorRole===undefined||data.approvedActorRole==="super_admin") ||
          data.oneSuperAdminApproval===false&&data.oneAuthorizedPayrollApproval===true&&data.approvedActorRole==="owner")||
        data.readyForPayment!==false||
        data.accountingPosted!==false||data.paid!==false)throw Error("Bukti persetujuan tidak cocok. Periksa ulang periode.");
      // A verified receipt is durable even if the subsequent detail fetch
      // fails. Lock this panel, rather than offer a second financial write.
      accepted.current=true;
      if(alive.current){setConfirmed(true);setPreview(null);setNotice(data.approvedActorRole==="owner"?"Satu persetujuan Owner tercatat. Belum ada pembayaran atau jurnal.":"Satu persetujuan Super Admin tercatat. Belum ada pembayaran atau jurnal.");}
      try { await onApproved(); }
      catch { if(alive.current)setError("Persetujuan telah tercatat, tetapi rincian belum berhasil dimuat ulang. Gunakan Refresh; jangan setujui ulang."); }
    }catch(e){if(alive.current){setPreview(null);setError((e instanceof Error?e.message:"Persetujuan belum terkonfirmasi.")+" Periksa status terbaru sebelum mencoba lagi.");}}
    finally{inFlight.current=false;if(alive.current)setBusy(false);}
  }
  return <section className="space-y-3 rounded-lg border p-3 text-sm" aria-label="Persetujuan Payroll Super Admin">
    <h3 className="font-semibold">Persetujuan Payroll — Owner / Super Admin</h3>
    <p className="text-xs text-muted-foreground">Satu persetujuan melalui akun OTP email yang sah. Tidak memerlukan persetujuan HRD atau Accounting tambahan; tidak melakukan pembayaran.</p>
    <Button variant="outline" disabled={busy||confirmed} onClick={()=>void load()}>Periksa Sebelum Disetujui</Button>
    {error&&<p role="alert" className="text-sm text-red-600">{error}</p>}
    {notice&&<p role="status">{notice}</p>}
    {preview&&<>
      <p role="status">{preview.itemCount} item · {preview.itemCount===0?"Nominal belum tersedia":
        "Kotor "+money(preview.gross)+" · Potongan "+money(preview.deductions)+" · Bersih "+money(preview.net)}</p>
      {preview.blockedReasons.length>0&&<p role="alert" className="text-xs text-amber-700">
        Belum dapat disetujui: {preview.blockedReasons.map(r=>reasons[r]??r.replaceAll("_"," ")).join("; ")}.
      </p>}
      <label className="block text-xs">Catatan persetujuan (10–500 karakter)
        <textarea aria-label="Catatan Persetujuan Super Admin Payroll" className="mt-1 w-full rounded border bg-background p-2" maxLength={500} rows={2}
          value={note} disabled={busy||!preview.canApprove} onChange={e=>setNote(e.target.value)}/>
      </label>
      <Button disabled={busy||!ready} onClick={()=>void approve()}>Setujui Satu Kali &amp; Kunci Draft</Button>
    </>}
  </section>;
}
