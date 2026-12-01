import React from "react";
import {Button} from "@/components/ui/button";
export type PayslipItem={
  id:number;employeeId:number;baseSalary:string;allowance:string;grossSalary:string;
  kasbonDeduction:string;bpjsJhtEmployee:string;bpjsKesEmployee:string;pph21:string;
  otherDeductions:string;totalDeductions:string;netSalary:string;
  isPaid:boolean;paidAt:string|null;paidBy:string|null;
};
type Props={companyName:string;employeeName:string;period:string;item:PayslipItem;onClose:()=>void};
const money=(value:string)=>new Intl.NumberFormat("id-ID",{style:"currency",currency:"IDR",minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(value));
export function PayrollPayslip({companyName,employeeName,period,item,onClose}:Props){
  if(!item.isPaid||!item.paidAt)return null;
  return <div role="dialog" aria-modal="true" aria-label="Slip gaji" className="fixed inset-0 z-[100] overflow-y-auto bg-black/50 p-4">
    <style>{`@media print { body * { visibility:hidden !important; } #payroll-payslip-print, #payroll-payslip-print * { visibility:visible !important; } #payroll-payslip-print { position:fixed !important; inset:0 !important; width:100% !important; background:#fff !important; color:#111 !important; padding:28px !important; } .payroll-payslip-actions { display:none !important; } }`}</style>
    <div id="payroll-payslip-print" className="mx-auto max-w-2xl space-y-5 rounded-lg bg-white p-6 text-slate-950 shadow-xl">
      <header className="border-b pb-4">
        <p className="text-xs uppercase tracking-widest text-slate-500">{companyName}</p>
        <h2 className="mt-2 text-2xl font-bold">Slip Gaji</h2>
        <p className="text-sm text-slate-600">Periode {period}</p>
      </header>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div><dt className="text-slate-500">Nama karyawan</dt><dd className="font-semibold">{employeeName}</dd></div>
        <div><dt className="text-slate-500">ID karyawan</dt><dd className="font-semibold">{item.employeeId}</dd></div>
        <div><dt className="text-slate-500">Tanggal pembayaran tercatat</dt><dd className="font-semibold">{new Date(item.paidAt).toLocaleDateString("id-ID")}</dd></div>
        <div><dt className="text-slate-500">Dicatat oleh</dt><dd className="font-semibold">{item.paidBy||"Tidak tersedia"}</dd></div>
      </dl>
      <section>
        <h3 className="mb-2 font-semibold">Pendapatan</h3>
        <div className="space-y-2 text-sm">
          <div className="flex justify-between"><span>Gaji pokok</span><span>{money(item.baseSalary)}</span></div>
          <div className="flex justify-between"><span>Tunjangan</span><span>{money(item.allowance)}</span></div>
          <div className="flex justify-between border-t pt-2 font-semibold"><span>Gaji kotor</span><span>{money(item.grossSalary)}</span></div>
        </div>
      </section>
      <section>
        <h3 className="mb-2 font-semibold">Potongan</h3>
        <div className="space-y-2 text-sm">
          <div className="flex justify-between"><span>BPJS JHT</span><span>{money(item.bpjsJhtEmployee)}</span></div>
          <div className="flex justify-between"><span>BPJS Kesehatan</span><span>{money(item.bpjsKesEmployee)}</span></div>
          <div className="flex justify-between"><span>PPh 21</span><span>{money(item.pph21)}</span></div>
          <div className="flex justify-between"><span>Potongan lainnya</span><span>{money(item.otherDeductions)}</span></div>
          <div className="flex justify-between"><span>Kasbon</span><span>{money(item.kasbonDeduction)}</span></div>
          <div className="flex justify-between border-t pt-2 font-semibold"><span>Total potongan</span><span>{money(item.totalDeductions)}</span></div>
        </div>
      </section>
      <div className="flex justify-between rounded-md border-2 border-slate-800 p-4 text-lg font-bold">
        <span>Gaji bersih dibayarkan</span><span>{money(item.netSalary)}</span>
      </div>
      <p className="text-xs text-slate-500">Slip ini hanya tersedia setelah status pembayaran karyawan tercatat. Dokumen ini tidak memicu transfer atau perubahan transaksi.</p>
      <div className="payroll-payslip-actions flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>Tutup</Button>
        <Button onClick={()=>window.print()}>Cetak / Simpan PDF</Button>
      </div>
    </div>
  </div>;
}
