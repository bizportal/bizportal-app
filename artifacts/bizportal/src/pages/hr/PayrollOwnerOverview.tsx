import {useEffect,useState} from "react";
import {Card,CardContent,CardHeader,CardTitle} from "@/components/ui/card";

type Overview={
 companyId:number;year:number;month:number;readOnly:true;
 employeeCount:number;configuredCount:number;deductionConfiguredCount:number;readyCount:number;
 source:"EFFECTIVE_PAYROLL_CONFIGURATION_REFERENCE";
 salary:{baseReference:string;allowanceReference:string;grossReference:string;configuredDeductionsReference:string};
 kasbon:{sourceCount:number;employees:number;positiveBalanceSources:number;
  positiveBalanceReference:string;eligibleAutoDeductionSources:number;
  reviewRequiredSources:number;balanceInconsistencies:number};
 canCreateDraft:false;canApprove:false;canPostJournal:false;canPay:false;
 actualPayrollCalculated:false;automaticKasbonIncluded:false;
};
type View={scope:string;kind:"loading"|"hidden"|"error"|"ready";data?:Overview};
const currency=(s:string)=>new Intl.NumberFormat("id-ID",{
 style:"currency",currency:"IDR",maximumFractionDigits:0
}).format(Number(s));

/** Existing company scoped READ ONLY server session. Never asks for a DB password. */
export function PayrollOwnerOverview({companyId,year,month}:{
 companyId:number;year:number;month:number
}){
 const scope=companyId+":"+year+":"+month;
 const [view,setView]=useState<View>({scope,kind:"loading"});
 useEffect(()=>{
  if(companyId!==1||!Number.isInteger(year)||year<2020||year>2099||
     !Number.isInteger(month)||month<1||month>12){
   setView({scope,kind:"hidden"});return;
  }
  const controller=new AbortController();
  setView({scope,kind:"loading"});
  const url="/api/payroll/owner-overview?companyId=1&year="+year+"&month="+month;
  void fetch(url,{credentials:"include",cache:"no-store",signal:controller.signal})
   .then(async response=>{
    if(response.status===403||response.status===404){
     if(!controller.signal.aborted)setView({scope,kind:"hidden"});
     return;
    }
    if(!response.ok)throw Error("READ_ONLY_OVERVIEW_UNAVAILABLE");
    const data=await response.json() as Overview;
    if(data.companyId!==1||data.year!==year||data.month!==month||
       data.readOnly!==true||data.canCreateDraft!==false||
       data.canPay!==false||data.canPostJournal!==false||data.canApprove!==false||
       data.actualPayrollCalculated!==false||data.automaticKasbonIncluded!==false||
       data.source!=="EFFECTIVE_PAYROLL_CONFIGURATION_REFERENCE")
      throw Error("READ_ONLY_OVERVIEW_SCOPE_INVALID");
    if(!controller.signal.aborted)setView({scope,kind:"ready",data});
   })
   .catch(()=>{
    if(!controller.signal.aborted)setView({scope,kind:"error"});
   });
  return ()=>controller.abort();
 },[scope,companyId,year,month]);
 if(companyId!==1)return null;
 const shown=view.scope===scope?view:{scope,kind:"loading"};
 if(shown.kind==="hidden")return null;
 const d=shown.data;
 return <Card role="region" aria-label="Ringkasan gaji CST baca-saja">
   <CardHeader><CardTitle className="text-lg">Ringkasan Gaji CST — Baca-Saja</CardTitle></CardHeader>
   <CardContent className="space-y-3 text-sm">
    <p className="text-muted-foreground">Periode {String(month).padStart(2,"0")}/{year}. Login OTP BizPortal sudah cukup; tidak ada password Payroll tambahan.</p>
    {shown.kind==="loading"&&<p role="status">Memeriksa konfigurasi Payroll...</p>}
    {shown.kind==="error"&&<p role="status">Ringkasan baca-saja sementara tidak tersedia. Draft dan pembayaran tetap tertutup.</p>}
    {shown.kind==="ready"&&d&&<>
      <div className="grid gap-2 sm:grid-cols-3">
        <div className="rounded-md border p-3">
          <p className="text-muted-foreground">Konfigurasi karyawan</p>
          <p className="text-xl font-semibold">{d.readyCount}/{d.employeeCount} konfigurasi lengkap</p>
          <p className="text-xs">Profil {d.configuredCount}/{d.employeeCount}; potongan {d.deductionConfiguredCount}/{d.employeeCount}</p>
        </div>
        <div className="rounded-md border p-3">
          <p className="text-muted-foreground">Referensi gaji kotor</p>
          <p className="text-xl font-semibold">{currency(d.salary.grossReference)}</p>
          <p className="text-xs">Bukan gaji bersih final atau jumlah pembayaran</p>
        </div>
        <div className="rounded-md border p-3">
          <p className="text-muted-foreground">Saldo kasbon tercatat (lintas periode)</p>
          <p className="text-xl font-semibold">{currency(d.kasbon.positiveBalanceReference)}</p>
          <p className="text-xs">{d.kasbon.reviewRequiredSources} catatan belum layak potong otomatis</p>
        </div>
      </div>
      {d.kasbon.reviewRequiredSources>0&&<p role="status" className="rounded-md border border-amber-500/40 p-3">
        Periksa sumber kasbon: {d.kasbon.positiveBalanceSources} catatan bersaldo positif;
        {d.kasbon.eligibleAutoDeductionSources} memenuhi syarat potongan otomatis.
        Saldo kasbon bukan potongan gaji sebelum bukti persetujuan, pencairan, dan jurnal lengkap.
      </p>}
      {d.kasbon.balanceInconsistencies>0&&<p role="alert">Terdapat {d.kasbon.balanceInconsistencies} catatan kasbon dengan perhitungan saldo yang perlu diperiksa.</p>}
      <p className="text-muted-foreground">Hanya referensi konfigurasi periode; belum menghitung kasbon otomatis, prorata absensi, atau gaji bersih final. Tidak membuat Draft, jurnal, persetujuan, maupun pembayaran.</p>
    </>}
   </CardContent>
 </Card>;
}

[executed on device: srv1792369 (0891e23a-6a6b-4f8c-a16a-962e888e2014)]