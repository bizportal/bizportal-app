import React,{ useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type Employee = {
  id:number; firstName:string;lastName:string;
};
type SalaryRow = {
  employeeId:number; baseSalary:string; allowance:string; kasbonDeduction:string;
  bpjsJhtEmployee:string; bpjsKesEmployee:string; pph21:string;
  otherDeductions:string; notes:string;
};
type Validation = { rows:SalaryRow[]; gross:string; deductions:string; net:string };
const header = [
  "ID", "Nama", "GajiPokokEfektif", "TunjanganEfektif", "KasbonManual (wajib 0)",
  "BPJS_JHT", "BPJS_Kesehatan", "PPh21", "PotonganLain", "CatatanSumber",
].join("\t");
const keys = [
  "baseSalary","allowance","kasbonDeduction","bpjsJhtEmployee",
  "bpjsKesEmployee","pph21","otherDeductions",
] as const;
const moneyPattern = /^(0|[1-9][0-9]{0,11})(?:\.([0-9]{1,2}))?$/;
function cents(raw:string):bigint {
  const [whole,fraction=""] = raw.split(".");
  return BigInt(whole)*100n+BigInt(fraction.padEnd(2,"0"));
}
function rupiah(value:bigint):string {
  return new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",maximumFractionDigits:2}).format(Number(value)/100);
}
function moneyString(value:bigint):string {
  return `${value/100n}.${String(value%100n).padStart(2,"0")}`;
}
// The existing editor loads only the signed, company-scoped active roster.
function activeRoster(employees:Employee[]) {return [...employees].sort((a,b)=>a.id-b.id);}
function rosterName(e:Employee){return [e.firstName,e.lastName].filter(Boolean).join(" ").replace(/[\r\n\t]/g," ").trim();}
function sheetSafeName(e:Employee){const name=rosterName(e);return /^[=+@-]/.test(name)?"\x27"+name:name;}
function prepareTemplate(roster:Employee[]):string {
  return [header,...roster.map(e=>[
    e.id, sheetSafeName(e),
    "","","","","","","","",
  ].join("\t"))].join("\n");
}
function validatePaste(text:string,roster:Employee[]):Validation {
  if(text.length>100_000)throw Error("Data tempel terlalu besar.");
  const lines=text.replace(/\r/g,"").trimEnd().split("\n");
  if(lines[0]!==header)throw Error("Judul kolom tidak sesuai template. Gunakan tombol Buat Template.");
  if(lines.length!==roster.length+1)throw Error(`Harus ada tepat ${roster.length} karyawan aktif, tanpa baris hilang atau tambahan.`);
  const known=new Map(roster.map(e=>[e.id,sheetSafeName(e)])),seen=new Set<number>();
  let gross=0n,deductions=0n;
  const rows:SalaryRow[]=[];
  for(const line of lines.slice(1)) {
    const cells=line.split("\t");
    if(cells.length!==10)throw Error("Setiap baris harus berisi 10 kolom tabulasi.");
    const employeeId=Number(cells[0]);
    if(!Number.isSafeInteger(employeeId)||!known.has(employeeId)||seen.has(employeeId))
      throw Error("ID karyawan tidak sesuai master atau tercantum dua kali.");
    if(cells[1]!==known.get(employeeId))throw Error(`Nama dan ID #${employeeId} tidak cocok dengan roster. Buat template baru.`);
    seen.add(employeeId);
    const numbers=cells.slice(2,9).map(x=>x.trim());
    if(numbers.some(n=>!moneyPattern.test(n)))
      throw Error(`Karyawan #${employeeId}: isi semua 7 nominal. Nol harus ditulis sebagai 0, bukan dikosongkan.`);
    const source=cells[9].trim();
    if(source.length<5||source.length>500)
      throw Error(`Karyawan #${employeeId}: catatan sumber gaji minimal 5 dan maksimal 500 karakter.`);
    const values=numbers.map(cents);
    const salary=values[0]+values[1];
    const cut=values.slice(2).reduce((a,b)=>a+b,0n);
    if(values[2]!==0n)throw Error("Kasbon manual wajib Rp0; gunakan rencana otomatis.");
    if(values[0]<=0n||cut>salary)throw Error(`Karyawan #${employeeId}: gaji pokok nol atau potongan melebihi gaji.`);
    gross+=salary;deductions+=cut;
    rows.push({
      employeeId,
      ...Object.fromEntries(keys.map((key,i)=>[key,numbers[i]])) as Record<typeof keys[number],string>,
      notes:source,
    });
  }
  rows.sort((a,b)=>a.employeeId-b.employeeId);
  return {rows,gross:moneyString(gross),deductions:moneyString(deductions),net:moneyString(gross-deductions)};
}
export function PayrollBulkSetup({
  companyId,employees,canEdit,onSaved,
}:{
  companyId:number;employees:Employee[];canEdit:boolean;onSaved:()=>void;
}) {
  const roster=activeRoster(employees);
  const [paste,setPaste]=useState("");
  const [effectiveFrom,setEffectiveFrom]=useState("");
  const [confirmed,setConfirmed]=useState(false);
  const [preview,setPreview]=useState<Validation|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");

  function buildTemplate(){
    if(roster.length<1||roster.length>50)return;
    setPaste(prepareTemplate(roster));setPreview(null);setConfirmed(false);
    setError("");setNotice("");
  }
  function verify() {
    setError("");setNotice("");setPreview(null);setConfirmed(false);
    try {
      const validated=validatePaste(paste,roster);
      if(!/^20\d\d-(0[1-9]|1[0-2])-\d\d$/.test(effectiveFrom)||
        Number.isNaN(new Date(effectiveFrom+"T00:00:00Z").getTime())||
        new Date(effectiveFrom+"T00:00:00Z").toISOString().slice(0,10)!==effectiveFrom)
        throw Error("Tanggal berlaku tidak valid.");
      setPreview(validated);
    } catch(cause) {
      setError(cause instanceof Error?cause.message:"Pratinjau tidak valid.");
    }
  }
  async function save(dryRun=false){
    if(!canEdit||!confirmed||!preview||busy)return;
    setBusy(true);setError("");setNotice("");
    try {
      // Revalidate immediately before write; stale company or roster changes
      // are still rejected by the server inside the same SQL transaction.
      const checked=validatePaste(paste,roster);
      const response=await fetch(`/api/payroll/setup/complete-batch?companyId=${companyId}`,{
        method:"PUT",credentials:"include",cache:"no-store",
        headers:{"content-type":"application/json"},
        body:JSON.stringify({confirm:true,dryRun,effectiveFrom,
          expectedEmployeeIds:roster.map(e=>e.id),employees:checked.rows}),
      });
      const body=await response.json().catch(()=>({}));
      if(!response.ok)throw Error(body.message||`HTTP ${response.status}`);
      if(body.companyId!==companyId||body.savedEmployees!==roster.length||
         body.savedSalaryProfiles!==roster.length||
         body.savedDeductionSettings!==roster.length*5||
         body.netSalary!==checked.net||body.grossSalary!==checked.gross||body.totalDeductions!==checked.deductions||
         body.effectiveFrom!==effectiveFrom||body.exactReadback!==true||body.dryRun!==dryRun||body.persisted!==!dryRun||body.appliedToPayroll!==false||body.posted!==false||body.paid!==false||body.settledCashAdvance!==false)
        throw Error("Read-back massal tidak sesuai. Periksa konfigurasi sebelum tindakan lain.");
      if(dryRun){setNotice(`Uji rollback berhasil: ${body.savedEmployees} karyawan, ${body.savedDeductionSettings} potongan. Tidak ada baris konfigurasi yang disimpan.`);return;}
      setNotice(`Tersimpan: ${body.savedEmployees} karyawan, ${body.savedDeductionSettings} potongan, semua nominal dan catatan cocok. Belum mengubah Draft atau kasbon.`);
      setPreview(null);setConfirmed(false);onSaved();
    }catch(cause){setError(cause instanceof Error?cause.message:"Gagal menyimpan data massal.");}
    finally{setBusy(false);}
  }

  return <Card>
    <CardHeader><CardTitle>Input Massal Gaji & Potongan — DEV</CardTitle></CardHeader>
    <CardContent className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Siapkan {roster.length} karyawan aktif dalam satu penyimpanan atomik. 
        Salin tabel ke Excel, lengkapi semua nominal dan catatan, lalu tempel kembali di sini.
        Tidak ada sinkronisasi Google Sheets atau Rekonsiliasi Bank.
      </p>
      <p className="text-xs text-muted-foreground">
        Gaji pokok, tunjangan dan potongan wajib dikonfirmasi; gaji harian dari sumber tidak otomatis menjadi gaji pokok tetap.
        Untuk kasbon otomatis Penuh/Cicilan, isi KasbonManual = 0 secara sadar dan gunakan pilihan otomatis di formulir karyawan.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">Tanggal berlaku
          <input className="ml-2 rounded border bg-background p-2" type="date" disabled={busy} value={effectiveFrom}
            onChange={e=>{setEffectiveFrom(e.target.value);setPreview(null);setConfirmed(false);}}/>
        </label>
        <Button type="button" variant="outline" disabled={busy||roster.length===0||roster.length>50} onClick={buildTemplate}>Buat Template {roster.length} Karyawan</Button>
      </div>
      <label className="block text-sm">Tempel tabel dari Excel (tabulasi, termasuk baris judul)
        <textarea aria-label="Tabel massal gaji dan potongan" className="mt-1 min-h-48 w-full rounded border bg-background p-2 font-mono text-xs"
          spellCheck={false} disabled={busy} value={paste} onChange={e=>{setPaste(e.target.value);setPreview(null);setConfirmed(false);}}/>
      </label>
      <div className="flex items-center gap-3">
        <Button type="button" variant="outline" disabled={busy||!paste.trim()} onClick={verify}>Periksa Semua Nominal</Button>
        <span className="text-xs text-muted-foreground">Kosong bukan Rp0. Tidak ada data yang dikirim saat memeriksa.</span>
      </div>
      {preview&&<div className="space-y-2 rounded border p-3 text-sm">
        <p>Valid: {preview.rows.length} karyawan. Gaji kotor {rupiah(cents(preview.gross))}; total potongan {rupiah(cents(preview.deductions))}; neto konfigurasi sebelum kasbon otomatis {rupiah(cents(preview.net))}.</p>
        <label className="flex items-center gap-2"><input type="checkbox" disabled={busy} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
          Saya sudah mencocokkan identitas, tanggal, tujuh nominal dan sumber seluruh karyawan; konfigurasi DEV saja.</label>
        <p className="text-xs text-muted-foreground">Impor hanya membuat konfigurasi baru untuk tanggal tersebut. Tidak menimpa konfigurasi lama. Perhitungan belum memasukkan kasbon otomatis dan bukan jumlah yang siap dibayar.</p>
        <Button type="button" variant="outline" disabled={!canEdit||!confirmed||busy} onClick={()=>void save(true)}>Uji Simpan (Rollback)</Button>
        <Button type="button" disabled={!canEdit||!confirmed||busy} onClick={()=>{if(window.confirm("Simpan konfigurasi seluruh karyawan pada "+effectiveFrom+"? Tidak ada pembayaran atau jurnal."))void save(false);}}>
          {busy?"Menyimpan...":`Simpan ${preview.rows.length} Karyawan Sekaligus`}
        </Button>
      </div>}
      {!canEdit&&<p className="text-xs text-amber-600">Pengisian tidak tersedia sampai role dan izin Payroll DEV aktif.</p>}
      {error&&<p role="alert" className="text-sm text-red-600">{error}</p>}
      {notice&&<p role="status" className="text-sm">{notice}</p>}
    </CardContent>
  </Card>;
}
