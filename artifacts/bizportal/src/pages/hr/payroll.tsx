import React from "react";
import {PayrollPayslip,type PayslipItem} from "./PayrollPayslip";
import { PayrollSetupPreview } from "./PayrollSetupPreview";
import { PayrollRunAttendancePreview } from "./PayrollRunAttendancePreview";
import {PayrollDevApprovalPanel} from "./PayrollDevApprovalPanel";
import {PayrollAccountingPostingPanel} from "./PayrollAccountingPostingPanel";
import {PayrollLegacySalaryComparison} from "./PayrollLegacySalaryComparison";
import {PayrollDailySourceReference} from "./PayrollDailySourceReference";
import PayrollStandaloneComponents from "./payroll-components";
import { summarizePersistedPayrollItems } from "./payroll-summary";
import { useEffect, useRef, useState } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { useCompany } from "@/contexts/CompanyContext";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AlertTriangle, Building2, Calculator, FileText, Loader2, RefreshCcw, Users } from "lucide-react";

type PayrollRun = {
  id: number;
  companyId: number | null;
  month: number;
  year: number;
  status: string;
  approvalType?: "super_admin" | "owner" | null;
  approvedAt?: string | null;
  postingStatus?: string;
  integrityError?: string | null;
};
type PayrollItem = {
  item: PayslipItem;
  employee: { firstName: string; lastName: string } | null;
};
type RunDetail = { run: PayrollRun; items: PayrollItem[]; integrityError?: string | null };
type PayrollCapabilities = { companyId: number; canCreateDraft: boolean; canEditItems: boolean; draftEnvironment?:"production";
  canPreviewSetup?:boolean; canPreviewRunAttendance?:boolean; canReviewComponents?:boolean; canReviewApproval?:boolean;
  canPostAccounting?:boolean; canRegisterFinancialPeriod?:boolean; previewSetupStatus?:string };
const money = (value: number | string) => new Intl.NumberFormat("id-ID", {
  style: "currency", currency: "IDR", maximumFractionDigits: 0,
}).format(Number(value || 0));

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init, credentials: "include", cache: "no-store",
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = typeof payload.code === "string" && /^[A-Z][A-Z0-9_]{1,79}$/.test(payload.code)
      ? ` (${payload.code})` : "";
    throw new Error(`${typeof payload.message === "string" ? payload.message : typeof payload.error === "string" ? payload.error : `HTTP ${response.status}`}${code}`);
  }
  return payload as T;
}

function PayrollFinancialPeriodPanel({companyId,runId,month,year}:{companyId:number;runId:number;month:number;year:number}) {
  const [note,setNote]=useState("");
  const [pending,setPending]=useState<{requestId:string;note:string}|null>(null);
  const [busy,setBusy]=useState(false);
  const [done,setDone]=useState(false);
  const [message,setMessage]=useState("");
  const valid=note.trim().length>=10&&note.trim().length<=500;
  async function register(){
    if(busy||done||(!pending&&!valid))return;
    if(!window.confirm("Daftarkan periode keuangan untuk perusahaan dan Draft ini? Tidak ada persetujuan gaji, jurnal atau pembayaran."))return;
    setBusy(true);setMessage("");
    try{
      const body=pending??{requestId:crypto.randomUUID(),note:note.trim()};
      setPending(body);
      const result=await api<{ok:boolean;companyId:number;runId:number;periodId:number;payrollApproved:boolean;fundingApproved:boolean;accountingPosted:boolean;salaryPaid:boolean}>(`/api/payroll/runs/${runId}/register-financial-period?companyId=${companyId}`,{method:"POST",body:JSON.stringify(body)});
      if(result.ok!==true||result.companyId!==companyId||result.runId!==runId||!Number.isSafeInteger(result.periodId)||result.periodId<=0||result.payrollApproved!==false||result.fundingApproved!==false||result.accountingPosted!==false||result.salaryPaid!==false)throw Error("Bukti registrasi belum valid.");
      setDone(true);setMessage(`Periode keuangan tersedia (ID ${result.periodId}). Tidak ada jurnal atau pembayaran.`);
    }catch(e){setMessage(e instanceof Error?e.message:"Registrasi gagal. Ulangi dengan permintaan yang sama.");}
    finally{setBusy(false);}
  }
  return <section className="space-y-2 rounded-lg border p-3 text-sm" aria-label="Registrasi periode keuangan Payroll">
    <h3 className="font-semibold">Periode Keuangan {month}/{year} — DEV</h3>
    <p>Registrasi perusahaan {companyId}, Payroll #{runId}. Tidak menyetujui atau membayar gaji.</p>
    <label className="block">Catatan registrasi<textarea aria-label="Catatan registrasi periode" className="block w-full rounded border p-2" value={note} maxLength={500} disabled={busy||done||pending!==null} onChange={e=>setNote(e.target.value)}/></label>
    <Button disabled={busy||done||(!pending&&!valid)} onClick={()=>void register()}>{busy?"Mendaftarkan…":pending&&!done?"Periksa ulang registrasi":"Daftarkan Periode Keuangan"}</Button>
    {message&&<p role={done?"status":"alert"}>{message}</p>}
  </section>;
}

export default function PayrollWorkspace() {
  const { activeCompany, activeCompanyId, isConsolidated, isLoading: companyLoading } = useCompany();
  const companyId = !isConsolidated && Number.isSafeInteger(Number(activeCompanyId)) && Number(activeCompanyId) > 0
    ? Number(activeCompanyId) : null;
  const currentCompany=useRef(companyId);
  currentCompany.current=companyId;
  const capabilityRequest=useRef(0);
  const [runs, setRuns] = useState<PayrollRun[]>([]);
  const [statusFilter, setStatusFilter] = useState<"all" | "draft" | "reviewed" | "approved" | "paid">("all");
  const [canCreateDraft, setCanCreateDraft] = useState(false);
  const [draftEnvironment,setDraftEnvironment]=useState<"production"|"development">("development");
  const [canEditItems, setCanEditItems] = useState(false);
  const [canPreviewSetup, setCanPreviewSetup] = useState(false);
  const [canPreviewRunAttendance, setCanPreviewRunAttendance] = useState(false);
  const [canReviewApproval,setCanReviewApproval]=useState(false);
  const [canPostAccounting,setCanPostAccounting]=useState(false);
  const [canRegisterFinancialPeriod,setCanRegisterFinancialPeriod]=useState(false);
  const [canReviewComponents, setCanReviewComponents] = useState(false);
  const [showComponents, setShowComponents] = useState(false);
  const [previewSetupStatus, setPreviewSetupStatus] = useState<string | null>(null);
  const [editingItemId, setEditingItemId] = useState<number | null>(null);
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedPayslip,setSelectedPayslip]=useState<PayrollItem|null>(null);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [month, setMonth] = useState(new Date().getMonth() + 1);
  const [year, setYear] = useState(new Date().getFullYear());
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const endpoint = companyId === null ? "" : `/api/payroll/runs?companyId=${companyId}`;
  const runUrl = (id: number, suffix = "") => `/api/payroll/runs/${id}${suffix}?companyId=${companyId}`;

  function applyCapabilities(scope:number,capabilities:PayrollCapabilities|null){
    const c=capabilities?.companyId===scope?capabilities:null;
    setCanCreateDraft(c?.canCreateDraft===true);
    setDraftEnvironment(c?.draftEnvironment==="production"?"production":"development");
    setCanEditItems(c?.canEditItems===true);
    setCanPreviewSetup(c?.canPreviewSetup===true);
    setCanPreviewRunAttendance(c?.canPreviewRunAttendance===true&&c.draftEnvironment!=="production");
    setCanReviewApproval(c?.canReviewApproval===true);
    setCanPostAccounting(c?.canPostAccounting===true);
    setCanRegisterFinancialPeriod(c?.canRegisterFinancialPeriod===true);
    setCanReviewComponents(c?.canReviewComponents===true);
    setPreviewSetupStatus(c?.previewSetupStatus??null);
  }
  async function refresh(scopeCompanyId: number, id?: number | null) {
    const generation=++capabilityRequest.current;
    const current=()=>currentCompany.current===scopeCompanyId&&capabilityRequest.current===generation;
    if(!current())return;
    // Clear financial controls while server readiness is being revalidated.
    applyCapabilities(scopeCompanyId,null);
    const [response,capabilities]=await Promise.all([
      api<{runs:PayrollRun[]}>(`/api/payroll/runs?companyId=${scopeCompanyId}`),
      api<PayrollCapabilities>(`/api/payroll/capabilities?companyId=${scopeCompanyId}`),
    ]);
    if(!current())return;
    if(capabilities.companyId!==scopeCompanyId)throw Error("Lingkup kapabilitas Payroll tidak cocok.");
    setRuns(response.runs.filter(r=>r.companyId===scopeCompanyId));
    applyCapabilities(scopeCompanyId,capabilities);
    if(id!=null){
      const chosen=response.runs.find(r=>r.id===id&&r.companyId===scopeCompanyId);
      const updated=chosen?await api<RunDetail>(`/api/payroll/runs/${id}?companyId=${scopeCompanyId}`):null;
      if(!current())return;
      if(updated&&(updated.run.id!==id||updated.run.companyId!==scopeCompanyId))
        throw Error("Lingkup rincian tidak cocok.");
      setDetail(updated);
    }
  }

  useEffect(() => {
    ++capabilityRequest.current;
    setRuns([]);
    setCanCreateDraft(false);
    setDraftEnvironment("development");
    setCanEditItems(false);
    setCanPreviewSetup(false);
    setCanPreviewRunAttendance(false);
    setCanReviewApproval(false);
    setCanPostAccounting(false);
    setCanRegisterFinancialPeriod(false);
    setCanReviewComponents(false);
    setShowComponents(false);
    setPreviewSetupStatus(null);
    setEditingItemId(null);
    setEditValues({});
    setSelectedId(null);
    setSelectedPayslip(null);
    setDetail(null);
    setError("");
    setNotice("");
    if (companyId == null) { setLoading(false); return; }
    let cancelled = false;
    const generation=++capabilityRequest.current;
    const current=()=>!cancelled&&currentCompany.current===companyId&&capabilityRequest.current===generation;
    setLoading(true);
    Promise.all([
      api<{ runs: PayrollRun[] }>(`/api/payroll/runs?companyId=${companyId}`),
      api<PayrollCapabilities>(`/api/payroll/capabilities?companyId=${companyId}`),
    ])
      .then(([{ runs: result }, capabilities]) => {
        if(!current())return;
        if(capabilities.companyId!==companyId)throw Error("Lingkup kapabilitas Payroll tidak cocok.");
        setRuns(result.filter(r=>r.companyId===companyId));
        applyCapabilities(companyId,capabilities);
      })
      .catch((e) => { if(current()){applyCapabilities(companyId,null);setError(e.message);} })
      .finally(() => { if(current())setLoading(false); });
    return () => { cancelled = true; };
  }, [companyId]);

  useEffect(() => {
    if (companyId == null || selectedId == null) return;
    let cancelled = false;
    setDetail(null);
    api<RunDetail>(runUrl(selectedId))
      .then((result) => { if (!cancelled && result.run.companyId === companyId) setDetail(result); })
      .catch((e) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [companyId, selectedId]);

  async function perform(action: "create" | "calculate") {
    if (companyId === null || busy) return;
    if (action !== "create" && (!selectedId || detail?.run.companyId !== companyId)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      if (action === "create") {
        if (month < 1 || month > 12 || year < 2020 || year > 2100) throw new Error("Periode tidak valid.");
        const result = await api<{ run: PayrollRun }>(endpoint, {
          method: "POST", body: JSON.stringify({ month, year }),
        });
        if (result.run.companyId !== companyId) throw new Error("Perusahaan pada respons tidak sesuai.");
        setSelectedId(result.run.id);
        await refresh(companyId, result.run.id);
        setNotice("Periode payroll draft berhasil dibuat.");
      } else {
        await api(runUrl(selectedId!, "/calculate"), { method: "POST" });
        await refresh(companyId, selectedId);
        setNotice("Perhitungan payroll diperbarui.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Operasi gagal.");
    } finally { setBusy(false); }
  }

  const draft = detail?.run.status === "draft";
  const paidItemCount = detail?.items.filter(({item})=>item.isPaid===true&&Boolean(item.paidAt)).length ?? 0;
  const statusCounts = {
    all: runs.length,
    draft: runs.filter((run) => run.status === "draft").length,
    reviewed: runs.filter((run) => run.status === "reviewed").length,
    approved: runs.filter((run) => run.status === "approved").length,
    paid: runs.filter((run) => run.status === "paid").length,
  };
  const visibleRuns = statusFilter === "all" ? runs : runs.filter((run) => run.status === statusFilter);
  const statusLabels: Record<string, string> = { draft: "Draft", reviewed: "Ditinjau", approved: "Disetujui", paid: "Dibayar", calculated: "Dihitung" };
  const displayStatus = (run: PayrollRun) => run.status !== "reviewed"
    ? statusLabels[run.status] || run.status
    : run.approvalType === "owner"
      ? "Ditinjau · Receipt Owner tercatat (identitas belum diverifikasi)"
      : run.approvalType === "super_admin"
      ? "Ditinjau · Receipt tercatat (identitas belum diverifikasi)"
      : "Ditinjau · Tanpa bukti Super Admin";
  const editableFields = [
    ["baseSalary", "Gaji Pokok"], ["allowance", "Tunjangan"],
    ["bpjsJhtEmployee", "BPJS JHT"], ["bpjsKesEmployee", "BPJS Kesehatan"],
    ["pph21", "PPh21"], ["otherDeductions", "Potongan Lain"],
  ] as const;

  function beginEditing(item: PayrollItem["item"]) {
    const values: Record<string, string> = {};
    for (const [field] of editableFields) values[field] = String(item[field] ?? 0);
    setEditValues(values);
    setEditingItemId(item.id);
    setError("");
  }

  async function saveEditedItem(itemId: number) {
    if (busy || companyId == null || selectedId == null || !canEditItems ||
      detail?.run.companyId !== companyId || detail.run.status !== "draft") return;
    const updates: Record<string, number> = {};
    for (const [field, label] of editableFields) {
      const raw = editValues[field]?.trim() ?? "";
      if (!/^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,2})?$/.test(raw)) {
        setError(`Nilai ${label} tidak valid.`);
        return;
      }
      const value = Number(raw);
      if (!Number.isFinite(value) || value > 1_000_000_000_000) {
        setError(`Nilai ${label} melebihi batas.`);
        return;
      }
      updates[field] = value;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      await api(runUrl(selectedId, `/items/${itemId}`), {
        method: "PATCH", body: JSON.stringify(updates),
      });
      await refresh(companyId, selectedId);
      setEditingItemId(null);
      setNotice("Komponen gaji Draft berhasil diperbarui.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal memperbarui gaji.");
    } finally {
      setBusy(false);
    }
  }
  const totals = summarizePersistedPayrollItems(detail?.items ?? []);
  const storedAmount = (value:number|null) => value===null ? "Belum dihitung" : money(value);

  return <AppShell>
    <div className="mx-auto max-w-7xl space-y-5 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Gaji Karyawan</h1>
          <p className="text-sm text-muted-foreground">Payroll multi-company — riwayat dan rincian. Pembuatan Draft hanya tersedia ketika server mengonfirmasi sesi dan runtime siap.</p>
        </div>
        <Button variant="outline" disabled={companyId == null || loading || busy} onClick={async () => {
          if (companyId === null) return;
          setLoading(true); setError("");
          try { await refresh(companyId, selectedId); } catch (e) { setError(e instanceof Error ? e.message : "Gagal memuat."); }
          finally { setLoading(false); }
        }}><RefreshCcw className="mr-2 h-4 w-4" />Refresh</Button>
      </div>

      {companyLoading ? <p>Memuat daftar perusahaan...</p> : companyId === null ?
        <div role="alert" className="rounded-lg border border-amber-500/40 p-4 text-sm">
          <Building2 className="mb-2 h-5 w-5" />
          Pilih satu perusahaan dari dropdown BizPortal. Mode Konsolidasi tidak dapat membuat, menghitung, atau membayar gaji.
        </div> :
        <div className="rounded-lg border px-4 py-3 text-sm">
          <Building2 className="mr-2 inline h-4 w-4" />
          Perusahaan: <strong>{activeCompany?.companyName}</strong> (ID {companyId})
        </div>}
      {error && <div role="alert" className="rounded-lg border border-red-500/40 p-3 text-sm text-red-500">{error}</div>}
      {notice && <div role="status" className="rounded-lg border p-3 text-sm">{notice}</div>}

      {companyId != null && <>
        {canReviewComponents && <>
          <Button variant="outline" onClick={()=>setShowComponents(v=>!v)}>{showComponents?"Tutup":"Buka"} Gaji, Tunjangan dan Potongan</Button>
          {showComponents && <PayrollStandaloneComponents key={companyId} companyId={companyId}/>}
        </>}
        <Card><CardHeader><CardTitle className="text-lg">Buat Periode Payroll</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap items-end gap-3">
            <label className="text-sm">Bulan
              <select aria-label="Bulan payroll" className="mt-1 block rounded-md border bg-background p-2" value={month} onChange={(e) => setMonth(Number(e.target.value))}>
                {Array.from({ length: 12 }, (_, i) => <option key={i + 1} value={i + 1}>{new Intl.DateTimeFormat("id-ID", { month: "long" }).format(new Date(2026, i, 1))}</option>)}
              </select>
            </label>
            <label className="text-sm">Tahun
              <input aria-label="Tahun payroll" className="mt-1 block w-28 rounded-md border bg-background p-2" type="number" min="2020" max="2100" value={year} onChange={(e) => setYear(Number(e.target.value))} />
            </label>
            <Button disabled={!canCreateDraft || busy || loading || runs.some((run) => run.month === month && run.year === year)} onClick={() => perform("create")}>{canCreateDraft ? (draftEnvironment==="production"?"Buat Draft PROD":"Buat Draft DEV") : "Buat Draft (Belum Aktif)"}</Button>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="space-y-3 pt-5">
            <p className="text-sm font-medium">Status periode penggajian</p>
            <Tabs value={statusFilter} onValueChange={(value) => setStatusFilter(value as typeof statusFilter)}>
              <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1">
                {([
                  ["all", "Semua"], ["draft", "Draft"], ["reviewed", "Ditinjau"], ["approved", "Disetujui"], ["paid", "Dibayar"],
                ] as const).map(([value, label]) =>
                  <TabsTrigger key={value} value={value} className="gap-2">
                    {label} <span className="rounded-full bg-muted px-2 py-0.5 text-xs">{statusCounts[value]}</span>
                  </TabsTrigger>,
                )}
              </TabsList>
            </Tabs>
            <p className="text-xs text-muted-foreground">Filter hanya menampilkan status asli dari database. Persetujuan dan posting hanya tersedia ketika server mengonfirmasi sesi dan runtime siap; pembayaran dan ekspor belum diaktifkan.</p>
          </CardContent>
        </Card>
        <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
          <Card><CardHeader><CardTitle className="text-lg">Riwayat Periode</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              {loading && <Loader2 className="h-5 w-5 animate-spin" />}
              {!loading && runs.length === 0 && <p className="text-sm text-muted-foreground">Belum ada periode.</p>}
              {!loading && runs.length > 0 && visibleRuns.length === 0 && <p className="text-sm text-muted-foreground">Tidak ada periode dengan status ini.</p>}
              {visibleRuns.map((run) => <button key={run.id} type="button" onClick={() => setSelectedId(run.id)}
                className={`flex w-full items-center justify-between rounded-md border p-3 text-left text-sm ${run.id === selectedId ? "border-primary bg-primary/10" : "hover:bg-muted"}`}>
                <span>{String(run.month).padStart(2, "0")}/{run.year} <span className="text-muted-foreground">#{run.id}</span></span>
                <Badge variant="secondary">{displayStatus(run)}</Badge>
              </button>)}
            </CardContent>
          </Card>
          <Card><CardHeader><CardTitle className="text-lg">Rincian Payroll</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              {!detail || detail.run.id !== selectedId || detail.run.companyId !== companyId ? <p className="text-sm text-muted-foreground">Pilih periode untuk melihat perhitungan.</p> : <>
                {detail.integrityError && <div role="alert" className="flex gap-2 rounded-md border border-red-500/40 p-3 text-sm text-red-500"><AlertTriangle className="h-4 w-4 shrink-0" />{detail.integrityError}</div>}
                <div className="flex flex-wrap gap-2">
                  <Badge>{displayStatus(detail.run)}</Badge>
                  <Badge variant="outline">Posting: {detail.run.postingStatus || "pending"}</Badge>
                </div>
                <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                  {[[ "Item Gaji", totals.itemCount.toString() ], [ "Gaji Kotor", storedAmount(totals.gross) ], [ "Kasbon", storedAmount(totals.advances) ], [ "Gaji Bersih", storedAmount(totals.net) ]].map(([label, value]) =>
                    <div key={label} className="rounded-md border p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="font-semibold">{value}</p></div>)}
                </div>
                <p role="status" className="text-xs text-muted-foreground">Pembayaran karyawan tercatat: {paidItemCount}/{detail.items.length}. Slip tersedia untuk karyawan yang status bayarnya sudah tercatat.</p>
                {canPreviewRunAttendance && detail.run.companyId === companyId && <PayrollRunAttendancePreview
                  companyId={companyId} runId={detail.run.id} year={detail.run.year} month={detail.run.month} />}
                {detail.items.length === 0 && <p role="status" className="text-sm text-muted-foreground">Belum ada item gaji tersimpan pada periode ini. Nominal belum dihitung, bukan Rp0. Jumlah karyawan aktif tersedia melalui pratinjau baca-saja.</p>}
                {draft && <div className="flex flex-wrap gap-2">
                  <Button variant="outline" disabled title="Impor gaji master lama dinonaktifkan. Gunakan konfigurasi Gaji, Tunjangan dan Potongan serta pratinjau."><Users className="mr-2 h-4 w-4" />Muat Karyawan Aktif</Button>
                  <Button variant="outline" disabled title="Menunggu verifikasi alokasi kasbon" onClick={() => perform("calculate")}><Calculator className="mr-2 h-4 w-4" />Hitung Payroll</Button>
                </div>}
                {draft && !canPreviewSetup && detail.run.companyId === companyId && (
                  <div role="status" className="rounded-md border border-amber-500/40 p-3 text-sm text-amber-700">
                    Pratinjau Payroll baca-saja belum tersedia pada runtime ini.
                    Periksa koneksi Payroll DEV khusus dan konfigurasi APP_ENV.
                    {previewSetupStatus === "dedicated_reader_not_configured" && <p>Reader Payroll DEV belum dikonfigurasi pada aplikasi.</p>}
                    {previewSetupStatus === "dedicated_reader_config_invalid" && <p>Konfigurasi reader Payroll DEV tidak valid.</p>}
                    {previewSetupStatus === "role_not_allowed" && <p>Peran pengguna tidak memiliki akses pratinjau.</p>}
                    Tidak ada pemotongan kasbon atau transaksi yang dijalankan.
                  </div>
                )}
                {draft && canPreviewSetup && detail.run.companyId === companyId && <PayrollSetupPreview key={`${companyId}:${detail.run.id}`} draftEnvironment={draftEnvironment} companyId={companyId} runId={detail.run.id} year={detail.run.year} month={detail.run.month} onApplied={async()=>{
                  const scope=companyId, id=detail.run.id;
                  const updated=await api<RunDetail>(`/api/payroll/runs/${id}?companyId=${scope}`);
                  if(updated.run.id!==id||updated.run.companyId!==scope)throw Error("Lingkup rincian tidak cocok.");
                  setDetail(previous=>previous?.run.id===id&&previous.run.companyId===scope?updated:previous);
                }} />}
                {canRegisterFinancialPeriod && detail.run.companyId===companyId && detail.run.postingStatus==="pending" && (draft || detail.run.status==="reviewed") && <PayrollFinancialPeriodPanel key={`period:${companyId}:${detail.run.id}`} companyId={companyId} runId={detail.run.id} month={detail.run.month} year={detail.run.year}/>}
                {draft && canReviewApproval && detail.run.companyId===companyId && <PayrollDevApprovalPanel
                  key={companyId+":"+detail.run.id} companyId={companyId} runId={detail.run.id}
                  onApproved={async()=>{
                    const scope=companyId,id=detail.run.id;
                    const updated=await api<RunDetail>(`/api/payroll/runs/${id}?companyId=${scope}`);
                    if(updated.run.id!==id||updated.run.companyId!==scope)throw Error("Lingkup rincian tidak cocok.");
                    setDetail(previous=>previous?.run.id===id&&previous.run.companyId===scope?updated:previous);
                    setRuns(previous=>previous.map(r=>r.id===id&&r.companyId===scope?updated.run:r));
                  }}/>}
                {detail.run.status==="reviewed" && detail.run.companyId===companyId && (canReviewApproval||canPostAccounting) && <PayrollAccountingPostingPanel
                  key={companyId+":"+detail.run.id} companyId={companyId} runId={detail.run.id}
                  canPostAccounting={canPostAccounting}
                  onPosted={async()=>{
                    const scope=companyId,id=detail.run.id;
                    const updated=await api<RunDetail>(`/api/payroll/runs/${id}?companyId=${scope}`);
                    if(updated.run.id!==id||updated.run.companyId!==scope)throw Error("Lingkup rincian tidak cocok.");
                    setDetail(previous=>previous?.run.id===id&&previous.run.companyId===scope?updated:previous);
                    setRuns(previous=>previous.map(r=>r.id===id&&r.companyId===scope?updated.run:r));
                  }}/>}
                {detail.run.status==="reviewed"&&!canPostAccounting&&<p role="status" className="rounded-md border border-amber-500/40 p-3 text-sm text-amber-700">Runtime jurnal akrual khusus belum siap. Tidak ada jurnal atau pembayaran yang dibuat.</p>}
                {draft && canReviewComponents && detail.run.companyId === companyId && <>
                  <PayrollLegacySalaryComparison companyId={companyId} runId={detail.run.id}/>
                  <PayrollDailySourceReference key={`${companyId}:${detail.run.id}`} year={detail.run.year} month={detail.run.month}/>
                </>}
                <div className="overflow-x-auto"><table className="w-full text-left text-sm">
                  <thead><tr className="border-b"><th className="p-2">Karyawan</th><th className="p-2 text-right">Gaji Pokok</th><th className="p-2 text-right">Tunjangan</th><th className="p-2 text-right">Kasbon</th><th className="p-2 text-right">Bersih</th>{draft && canEditItems && <th className="p-2 text-right">Tindakan</th>}</tr></thead>
                  <tbody>{detail.items.map(({ item, employee }) =>
                    <React.Fragment key={item.id}><tr className="border-b"><td className="p-2"><div className="flex flex-wrap items-center gap-2"><span>{employee ? `${employee.firstName} ${employee.lastName}` : `ID ${item.employeeId}`}</span>{item.isPaid===true&&item.paidAt&&<Button size="sm" variant="outline" onClick={()=>setSelectedPayslip({item,employee})}>Slip Gaji</Button>}</div></td>
                      <td className="p-2 text-right">{money(item.baseSalary)}</td><td className="p-2 text-right">{money(item.allowance)}</td>
                      <td className="p-2 text-right">{money(item.kasbonDeduction)}</td><td className="p-2 text-right font-medium">{money(item.netSalary)}</td>
                      {draft && canEditItems && <td className="p-2 text-right"><Button size="sm" variant="outline" disabled={busy} onClick={() => beginEditing(item)}>Edit</Button></td>}
                    </tr>
                    {draft && canEditItems && editingItemId === item.id && <tr className="border-b"><td colSpan={6} className="p-3">
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {editableFields.map(([field, label]) => <label key={field} className="text-xs">{label}
                          <input className="mt-1 block w-full rounded border bg-background p-2" type="number" min="0" max="1000000000000" step="0.01" value={editValues[field] ?? ""} onChange={(event) => setEditValues((previous) => ({ ...previous, [field]: event.target.value }))}/>
                        </label>)}
                      </div>
                      <div className="mt-3 flex gap-2"><Button size="sm" disabled={busy} onClick={() => saveEditedItem(item.id)}>Simpan Draft</Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditingItemId(null)}>Batal</Button></div>
                    </td></tr>}</React.Fragment>)}</tbody>
                </table></div>
                {selectedPayslip&&selectedPayslip.item.isPaid===true&&selectedPayslip.item.paidAt&&<PayrollPayslip
                  companyName={activeCompany?.companyName??"Perusahaan"}
                  employeeName={selectedPayslip.employee?`${selectedPayslip.employee.firstName} ${selectedPayslip.employee.lastName}`:`ID ${selectedPayslip.item.employeeId}`}
                  period={`${String(detail.run.month).padStart(2,"0")}/${detail.run.year}`}
                  item={selectedPayslip.item} onClose={()=>setSelectedPayslip(null)}/>}
                <p className="flex items-center gap-2 text-xs text-muted-foreground"><FileText className="h-4 w-4" />Persetujuan satu kali dilakukan oleh Owner/Super Admin yang ditetapkan melalui OTP. Jurnal akrual tidak melakukan transfer bank. Slip gaji hanya tersedia setelah pembayaran karyawan tercatat melalui rekonsiliasi bank.</p>
              </>}
            </CardContent>
          </Card>
        </div>
      </>}
    </div>
  </AppShell>;
}
