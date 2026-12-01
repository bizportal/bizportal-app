import React,{useEffect,useState} from "react";
import {Button} from "@/components/ui/button";
import {buildPayrollSetupBlankCsv} from "./payroll-setup-template";

type AttendanceSummary={
  presentDays:number;lateDays:number;sickDays:number;permittedDays:number;leaveDays:number;
  absentDays:number;recordedDays:number;simulatedDays:number;withoutClockTimes:number;
};
type PreviewRow={employeeId:number;employeeName:string;gross:string|null;net:string|null;
  deductions:{kasbon_deduction:string|null};issues:string[];attendanceIncludedInPayrollTotals:boolean;attendanceSummary:AttendanceSummary};
type Preview={companyId:number;runId:number;year:number;month:number;employeeCount:number;
  configuredCount:number;missingSalaryCount:number;missingDeductionConfigCount:number;invalidCount:number;
  rows:PreviewRow[];attendanceTotals:{recordedDays:number;simulatedDays:number;employeesWithRecords:number;attendanceIncludedRecordedDays:number};
  attendanceContextAvailable?:false;attendanceIsPayEvidence:false;attendanceAffectsSalaryCalculation:false;
  readOnly:true;persisted:false;canMaterialize:false;readyForPayment:false;
  digest?:string;canApplySetup?:boolean;applySetupStatus?:string};
type Props={companyId:number;runId:number;year:number;month:number;draftEnvironment?:"production"|"development";onApplied?:()=>Promise<void>};
const fmt=(v:string|null)=>v===null?"Belum tersedia":new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:2}).format(Number(v));
const moneyValue=(v:unknown):v is string|null=>v===null||(typeof v==="string"&&/^[0-9]+(?:\.[0-9]{1,2})?$/.test(v)&&Number.isFinite(Number(v)));
const applyStatusLabels:Record<string,string>={
  signed_session_required:"Masuk kembali dengan OTP email untuk menerapkan Draft.",
  role_not_allowed:"Hanya Owner atau Super Admin dapat menerapkan Draft.",
  feature_disabled:"Penerapan Draft Payroll belum diaktifkan.",
  configuration_incomplete:"Lengkapi gaji, potongan, dan rencana kasbon sebelum menerapkan Draft.",
  draft_not_clean:"Draft sudah berisi data atau tidak lagi bersih; tidak ada data yang akan ditimpa.",
};
const issues:Record<string,string>={
  STRUKTUR_GAJI_BELUM_ADA:"Struktur gaji belum ada",
  POTONGAN_BELUM_DIKONFIRMASI:"Potongan belum dikonfirmasi",
  KASBON_PLAN_SOURCE_NOT_ELIGIBLE:"Kasbon belum memenuhi syarat pencairan/jurnal",
  PILIH_PENUH_ATAU_CICILAN:"Pilih potong penuh atau cicilan",
  KASBON_BELUM_DIRENCANAKAN_OTOMATIS:"Rencana potongan kasbon belum terverifikasi",
  POTONGAN_MELEBIHI_GAJI:"Potongan melebihi gaji",
  POTONGAN_PERIODE_LAIN_BELUM_DIKONFIRMASI:"Potongan periode lain belum dikonfirmasi",
  KASBON_SUDAH_DIPERSIAPKAN_RUN_LAIN:"Kasbon telah dicadangkan pada Draft lain",
  TOTAL_SALARY_NOL:"Gaji pokok nol",
};
function validPreview(v:unknown,p:Props):v is Preview{
  if(!v||typeof v!=="object")return false;
  const x=v as Preview;
  return x.companyId===p.companyId&&x.runId===p.runId&&x.year===p.year&&x.month===p.month&&
    x.readOnly===true&&x.persisted===false&&x.canMaterialize===false&&x.readyForPayment===false&&
    [x.employeeCount,x.configuredCount,x.missingSalaryCount,x.missingDeductionConfigCount,x.invalidCount]
      .every(n=>Number.isSafeInteger(n)&&n>=0)&&
    Array.isArray(x.rows)&&x.employeeCount===x.rows.length&&x.rows.every(r=>
      Number.isSafeInteger(r.employeeId)&&r.employeeId>0&&typeof r.employeeName==="string"&&
      moneyValue(r.gross)&&moneyValue(r.net)&&r.deductions&&moneyValue(r.deductions.kasbon_deduction)&&
      typeof r.attendanceIncludedInPayrollTotals==="boolean"&&r.attendanceSummary&&
      Object.values(r.attendanceSummary).every(n=>Number.isSafeInteger(n)&&n>=0)&&
      Array.isArray(r.issues)&&r.issues.every(s=>typeof s==="string"))&&
    x.attendanceTotals&&Object.values(x.attendanceTotals).every(n=>Number.isSafeInteger(n)&&n>=0)&&
    (x.attendanceContextAvailable===undefined||x.attendanceContextAvailable===false)&&x.attendanceIsPayEvidence===false&&x.attendanceAffectsSalaryCalculation===false;
}

/** Projection only. Remounted when the selected company or run changes. */
export function PayrollSetupPreview(props:Props){
  const {companyId,runId,year,month}=props;
  const [attempt,setAttempt]=useState(0);
  const [result,setResult]=useState<Preview|null>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");
  const [applying,setApplying]=useState(false);
  const [notice,setNotice]=useState("");
  useEffect(()=>{
    if(attempt===0)return;
    const controller=new AbortController();
    let active=true;
    setLoading(true);setResult(null);setError("");
    fetch("/api/payroll/runs/"+runId+"/setup-preview?companyId="+companyId,{
      credentials:"include",cache:"no-store",signal:controller.signal,
    }).then(async response=>{
      const data:unknown=await response.json().catch(()=>null);
      if(!response.ok)throw Error("Pratinjau gaji belum dapat dimuat.");
      if(!validPreview(data,{companyId,runId,year,month}))throw Error("Lingkup atau status pratinjau tidak sesuai.");
      if(active)setResult(data);
    }).catch(e=>{if(active)setError(e instanceof Error?e.message:"Pratinjau tidak tersedia.");})
      .finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;controller.abort();};
  },[attempt,companyId,runId,year,month]);
  const applyReady=result!==null&&validPreview(result,props)&&result.canApplySetup===true&&result.applySetupStatus==="ready"&&
    typeof result.digest==="string"&&/^[0-9a-f]{64}$/.test(result.digest)&&
    result.employeeCount>0&&result.configuredCount===result.employeeCount&&
    !result.missingSalaryCount&&!result.missingDeductionConfigCount&&!result.invalidCount&&
    result.rows.every(r=>r.net!==null&&r.issues.length===0);
  async function applySetup(){
    if(applying||loading||!result||!applyReady)return;
    if(!window.confirm("Terapkan konfigurasi terverifikasi untuk semua karyawan ke Draft kosong? Kasbon hanya direservasi; tidak ada pembayaran atau pelunasan."))return;
    setApplying(true);setError("");setNotice("");
    try{
      const response=await fetch("/api/payroll/runs/"+runId+"/apply-setup?companyId="+companyId,{
        method:"POST",credentials:"include",cache:"no-store",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({expectedDigest:result.digest,confirm:true}),
      });
      const data=await response.json().catch(()=>null) as null|{
        companyId:number;runId:number;added:number;appliedToDraft:boolean;approved:boolean;
        posted:boolean;paid:boolean;settledKasbon:boolean;readyForPayment:boolean;message?:string;
      };
      if(!response.ok)throw Error(data?.message??"Draft belum berhasil diterapkan.");
      if(!data||data.companyId!==companyId||data.runId!==runId||data.added!==result.employeeCount||
        data.appliedToDraft!==true||data.approved!==false||data.posted!==false||data.paid!==false||
        data.settledKasbon!==false||data.readyForPayment!==false)throw Error("Respons penerapan Draft tidak sesuai. Periksa ulang periode.");
      setResult(null);
      setNotice("Konfigurasi diterapkan ke Draft. Kasbon hanya direservasi, belum ada pembayaran.");
      try{await props.onApplied?.();}catch{setError("Draft tersimpan, tetapi rincian belum dapat dimuat ulang. Buka kembali periode.");}
    }catch(e){setResult(null);setError(e instanceof Error?e.message:"Draft belum berhasil diterapkan.");}
    finally{setApplying(false);}
  }
  function downloadBlankTemplate() {
    if (!result || !validPreview(result,{companyId,runId,year,month})) return;
    const content = buildPayrollSetupBlankCsv(companyId,year,month,
      result.rows.map(({employeeId,employeeName})=>({employeeId,employeeName})));
    const url = URL.createObjectURL(new Blob([content],{type:"text/csv;charset=utf-8"}));
    try {
      const link = document.createElement("a");
      link.href=url;
      link.download="payroll-setup-blank-company-"+companyId+"-"+year+"-"+String(month).padStart(2,"0")+".csv";
      link.click();
    } finally { URL.revokeObjectURL(url); }
  }
  return <section aria-label="Pratinjau gaji dan kasbon" className="space-y-3 rounded-md border p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h3 className="font-semibold">Pratinjau Gaji &amp; Kasbon</h3>
        <p className="text-xs text-muted-foreground">Pratinjau {props.draftEnvironment==="production"?"PROD":"DEV"} · Baca-saja. Penerapan Draft merupakan tindakan terpisah; tidak mengurangi saldo kasbon atau membayar gaji.</p></div>
      <Button variant="outline" disabled={loading||applying} onClick={()=>setAttempt(n=>n+1)}>{loading?"Memuat pratinjau…":result?"Muat ulang pratinjau":"Tampilkan pratinjau"}</Button>
    </div>
    {notice&&<p role="status" className="text-sm">{notice}</p>}
    {error&&<p role="alert" className="text-sm text-red-500">{error}</p>}
    {result&&result.companyId===companyId&&result.runId===runId&&result.year===year&&result.month===month&&<>
      <p role="status" className="text-sm">{result.configuredCount}/{result.employeeCount} karyawan memiliki struktur gaji efektif. {result.missingSalaryCount} belum memiliki struktur gaji; {result.missingDeductionConfigCount} belum lengkap potongannya.</p>
      {!applyReady&&<p className="text-sm text-muted-foreground">{applyStatusLabels[result.applySetupStatus??""]??"Penerapan Draft belum siap. Muat ulang pratinjau setelah konfigurasi diverifikasi."}</p>}
      <div className="rounded-md border border-sky-500/30 bg-sky-500/5 p-3 text-sm space-y-1">
        <p className="font-medium">Rekap Absensi {String(month).padStart(2,"0")}/{year}</p>
        {result.attendanceContextAvailable===false?<p>Rekap absensi belum tersedia melalui koneksi Draft Payroll. Tidak dianggap nol hari hadir.</p>:<p>{result.attendanceTotals.recordedDays} catatan hadir/status tercatat · {result.attendanceTotals.simulatedDays} catatan simulasi DEV · {result.attendanceTotals.employeesWithRecords} karyawan memiliki catatan.</p>}
        <p className="text-xs text-muted-foreground">Data absensi ditampilkan sebagai referensi. Absensi belum menjadi faktor prorata, penambah, atau pengurang gaji; jam kerja dan kalender kerja belum ditetapkan.</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {applyReady&&
          <Button disabled={applying||loading} onClick={()=>void applySetup()}>{applying?"Menerapkan…":"Terapkan ke Draft Payroll"}</Button>}
        <Button variant="outline" onClick={downloadBlankTemplate}>Unduh template gaji &amp; potongan (kosong)</Button>
        <p className="text-xs text-muted-foreground">Hanya file CSV lokal; semua nominal sengaja dikosongkan. Tidak mengunggah atau menyimpan data ke Payroll.</p>
      </div>
      <div className="overflow-x-auto"><table className="w-full text-left text-sm">
        <thead><tr className="border-b"><th className="p-2">Karyawan</th><th className="p-2 text-right">Gaji kotor</th><th className="p-2 text-right">Usulan kasbon</th><th className="p-2 text-right">Usulan bersih</th><th className="p-2 text-right">Hadir</th><th className="p-2 text-right">Terlambat</th><th className="p-2">Sumber Absensi</th><th className="p-2">Kesiapan</th></tr></thead>
        <tbody>{result.rows.map(row=><tr key={row.employeeId} className="border-b">
          <td className="p-2">{row.employeeName}</td><td className="p-2 text-right">{fmt(row.gross)}</td>
          <td className="p-2 text-right">{fmt(row.deductions.kasbon_deduction)}</td>
          <td className="p-2 text-right">{fmt(row.issues.length?null:row.net)}</td>
          <td className="p-2 text-right">{result.attendanceContextAvailable===false?"—":row.attendanceSummary.presentDays}</td>
          <td className="p-2 text-right">{result.attendanceContextAvailable===false?"—":row.attendanceSummary.lateDays}</td>
          <td className="p-2">{result.attendanceContextAvailable===false?"Belum tersedia":<>{row.attendanceSummary.simulatedDays>0?"Simulasi DEV":row.attendanceSummary.recordedDays>0?"Catatan manual":"Belum ada catatan"}{!row.attendanceIncludedInPayrollTotals?" · Tidak dihitung dalam rekap absensi Payroll":""}</>}</td>
          <td className="p-2">{row.issues.length?row.issues.map(s=>issues[s]??s.replaceAll("_"," ")).join("; "):row.net===null?"Belum lengkap":"Siap dipratinjau"}</td>
        </tr>)}</tbody>
      </table></div>
      <p className="text-xs text-muted-foreground">Nominal belum tersedia bukan Rp0. Kasbon yang belum dicairkan atau belum memiliki jurnal tidak menjadi potongan otomatis.</p>
    </>}
  </section>;
}
