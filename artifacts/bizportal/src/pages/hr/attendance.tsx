import React, { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { useCompany } from "@/contexts/CompanyContext";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CalendarDays, Clock3, Loader2, RefreshCcw, Save, ShieldCheck, Users } from "lucide-react";

type AttendanceStatus = "present" | "late" | "sick" | "permitted" | "leave" | "absent";
type MonthlySummary = {
  attendedDays: number; lateDays: number; sickDays: number;
  permittedDays: number; leaveDays: number; absentDays: number; recordedDays: number;
};
type AttendanceRow = {
  id: number; firstName: string; lastName: string; position: string | null;
  hireDate: string | null; isTestAccount: boolean; payrollEligible: boolean;
  attendance: { status: AttendanceStatus; checkIn: string | null; checkOut: string | null; notes: string | null } | null;
  monthly: MonthlySummary;
};
type AttendanceResponse = { companyId: number; date: string; employees: AttendanceRow[]; canSave: boolean };
type EditRow = {
  status: AttendanceStatus | "";
  checkIn: string;
  checkOut: string;
  notes: string;
  saving: boolean;
};
const STATUS_OPTIONS: Array<{value: AttendanceStatus; label: string}> = [
  { value: "present", label: "Hadir" },
  { value: "late", label: "Terlambat" },
  { value: "sick", label: "Sakit" },
  { value: "permitted", label: "Izin" },
  { value: "leave", label: "Cuti" },
  { value: "absent", label: "Tidak hadir" },
];
const STATUS_LABEL: Record<AttendanceStatus, string> = {
  present: "Hadir", late: "Terlambat", sick: "Sakit",
  permitted: "Izin", leave: "Cuti", absent: "Tidak hadir",
};
const STATUS_CLASS: Record<AttendanceStatus, string> = {
  present: "bg-emerald-100 text-emerald-800",
  late: "bg-amber-100 text-amber-800",
  sick: "bg-sky-100 text-sky-800",
  permitted: "bg-slate-100 text-slate-700",
  leave: "bg-violet-100 text-violet-800",
  absent: "bg-rose-100 text-rose-800",
};
const todayJakarta = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date());
async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init, credentials: "include", cache: "no-store",
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message || payload.error || `HTTP ${response.status}`);
  return payload as T;
}
function emptyEdit(row: AttendanceRow): EditRow {
  return {
    status: row.attendance?.status ?? "",
    checkIn: row.attendance?.checkIn ?? "",
    checkOut: row.attendance?.checkOut ?? "",
    notes: row.attendance?.notes ?? "",
    saving: false,
  };
}

export default function PayrollAttendancePage() {
  const { activeCompanyId, isConsolidated, isLoading: companyLoading } = useCompany();
  const companyId = !isConsolidated && Number.isSafeInteger(Number(activeCompanyId)) && Number(activeCompanyId) > 0
    ? Number(activeCompanyId) : null;
  const [date, setDate] = useState(todayJakarta());
  const [data, setData] = useState<AttendanceResponse | null>(null);
  const [edits, setEdits] = useState<Record<number, EditRow>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    if (companyId === null) return;
    setLoading(true); setError(""); setNotice("");
    try {
      const result = await api<AttendanceResponse>(`/api/payroll/attendance?companyId=${companyId}&date=${date}`);
      if (result.companyId !== companyId) throw new Error("Perusahaan pada respons tidak sesuai.");
      setData(result);
      setEdits(Object.fromEntries(result.employees.map(row => [row.id, emptyEdit(row)])));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Register absensi tidak dapat dimuat.");
      setData(null);
    } finally { setLoading(false); }
  }, [companyId, date]);

  useEffect(() => { void load(); }, [load]);

  function update(id: number, patch: Partial<EditRow>) {
    setEdits(current => ({ ...current, [id]: { ...current[id], ...patch } }));
  }

  async function save(row: AttendanceRow) {
    const edit = edits[row.id];
    if (!edit || !edit.status || edit.saving || row.isTestAccount) return;
    update(row.id, { saving: true });
    setError(""); setNotice("");
    try {
      await api(`/api/payroll/attendance/${row.id}/${date}?companyId=${companyId}`, {
        method: "PUT",
        body: JSON.stringify({
          status: edit.status,
          checkIn: edit.checkIn,
          checkOut: edit.checkOut,
          notes: edit.notes,
        }),
      });
      setNotice(`Absensi ${row.firstName} ${row.lastName} tersimpan.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Absensi gagal disimpan.");
      update(row.id, { saving: false });
    }
  }

  const rows = data?.employees ?? [];
  const summaries = rows.reduce((sum, row) => ({
    entered: sum.entered + row.monthly.recordedDays,
    attended: sum.attended + row.monthly.attendedDays,
    late: sum.late + row.monthly.lateDays,
    absent: sum.absent + row.monthly.absentDays,
  }), { entered: 0, attended: 0, late: 0, absent: 0 });
  const payrollRoster = rows.filter(row => row.payrollEligible).length;
  const unmarked = rows.filter(row => !row.isTestAccount && !row.attendance).length;

  return (
    <AppShell>
      <div className="space-y-6 p-4 md:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-primary/10 p-3 text-primary"><CalendarDays className="h-7 w-7" /></div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight">Absensi Karyawan</h1>
              <p className="text-sm text-muted-foreground">Register kehadiran harian untuk persiapan Payroll DEV</p>
            </div>
          </div>
          <Badge variant="outline">DEV · Company {companyId ?? "—"}</Badge>
        </div>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2"><ShieldCheck className="h-4 w-4" /> Aturan pencatatan</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-muted-foreground">
            <p>Catatan tidak dibuat otomatis. Karyawan tanpa catatan akan tetap berstatus <strong>Belum diisi</strong>, bukan dianggap hadir.</p>
            <p>Hadir dan Terlambat wajib memiliki jam masuk serta jam pulang. Sakit, Izin, Cuti, dan Tidak hadir tidak menerima jam kerja.</p>
            <p>Absensi hanya menyimpan catatan kehadiran. Tidak menghitung atau mengubah gaji, jurnal, dan pembayaran.</p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex flex-wrap items-end gap-3 p-4">
            <label className="space-y-1 text-sm">
              <span className="font-medium">Tanggal absensi</span>
              <input type="date" value={date} max={todayJakarta()} onChange={e => setDate(e.target.value)}
                className="block h-10 rounded-md border bg-background px-3" />
            </label>
            <Button variant="outline" onClick={() => void load()} disabled={loading || companyLoading}>
              {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCcw className="mr-2 h-4 w-4" />}
              Muat ulang
            </Button>
            <div className="ml-auto text-xs text-muted-foreground">Belum diisi: {unmarked} · Roster Payroll: {payrollRoster}</div>
          </CardContent>
        </Card>

        {error && <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">{error}</div>}
        {notice && <div role="status" className="rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {[
            ["Catatan tercatat bulan ini", summaries.entered],
            ["Hadir", summaries.attended],
            ["Terlambat", summaries.late],
            ["Tidak hadir", summaries.absent],
          ].map(([label, value]) => (
            <Card key={label}><CardContent className="p-4">
              <p className="text-xs text-muted-foreground">{label}</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
            </CardContent></Card>
          ))}
        </div>

        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Daftar karyawan · {date}</h2>
          <Badge variant="secondary"><Users className="mr-1 h-3 w-3" /> {rows.length} orang</Badge>
        </div>

        {loading && !data ? (
          <div className="flex items-center gap-2 p-8 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Memuat absensi…</div>
        ) : (
          <div className="space-y-3">
            {rows.map(row => {
              const edit = edits[row.id] ?? emptyEdit(row);
              const recorded = Boolean(row.attendance);
              return (
                <Card key={row.id} className={row.isTestAccount ? "border-dashed opacity-70" : ""}>
                  <CardContent className="space-y-3 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="font-semibold">{row.firstName} {row.lastName}</p>
                        <p className="text-xs text-muted-foreground">{row.position ?? "—"} · ID {row.id} · Masuk {row.hireDate ?? "—"}</p>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {row.isTestAccount
                          ? <Badge variant="outline">Akun uji · tidak masuk Payroll</Badge>
                          : <Badge variant="outline">{row.monthly.recordedDays} catatan bulan ini</Badge>}
                        {recorded && edit.status && <Badge className={STATUS_CLASS[edit.status]}>{STATUS_LABEL[edit.status]}</Badge>}
                        {!recorded && !row.isTestAccount && <Badge variant="secondary">Belum diisi</Badge>}
                      </div>
                    </div>

                    {row.isTestAccount ? (
                      <p className="text-sm text-muted-foreground">Akun pengujian dikecualikan dari roster Payroll.</p>
                    ) : (
                      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
                        <label className="space-y-1 text-sm">
                          <span className="font-medium">Status</span>
                          <select value={edit.status} onChange={e => update(row.id, { status: e.target.value as AttendanceStatus | "" })}
                            className="h-10 w-full rounded-md border bg-background px-3">
                            <option value="">Belum diisi</option>
                            {STATUS_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                          </select>
                        </label>
                        <label className="space-y-1 text-sm">
                          <span className="font-medium flex items-center gap-1"><Clock3 className="h-3 w-3" /> Jam masuk</span>
                          <input type="time" value={edit.checkIn} disabled={edit.status !== "present" && edit.status !== "late"}
                            onChange={e => update(row.id, { checkIn: e.target.value })} className="h-10 w-full rounded-md border bg-background px-3" />
                        </label>
                        <label className="space-y-1 text-sm">
                          <span className="font-medium">Jam pulang</span>
                          <input type="time" value={edit.checkOut} disabled={edit.status !== "present" && edit.status !== "late"}
                            onChange={e => update(row.id, { checkOut: e.target.value })} className="h-10 w-full rounded-md border bg-background px-3" />
                        </label>
                        <label className="space-y-1 text-sm xl:col-span-1">
                          <span className="font-medium">Catatan</span>
                          <input type="text" maxLength={500} value={edit.notes}
                            onChange={e => update(row.id, { notes: e.target.value })} placeholder="Opsional"
                            className="h-10 w-full rounded-md border bg-background px-3" />
                        </label>
                        <div className="flex items-end">
                          <Button className="w-full" disabled={!edit.status || edit.saving} onClick={() => void save(row)}>
                            {edit.saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                            Simpan
                          </Button>
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </AppShell>
  );
}
