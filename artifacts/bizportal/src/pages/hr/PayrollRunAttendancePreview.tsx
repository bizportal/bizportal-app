import React, { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

const countFields = ["recordedDays", "attendedDays", "lateDays", "sickDays", "permittedDays",
  "leaveDays", "absentDays", "simulatedDays"] as const;
type AttendanceCounts = Record<typeof countFields[number], number>;
type AttendanceRow = AttendanceCounts & { employeeId: number; employeeName: string };
type AttendancePreview = {
  companyId: number; runId: number; year: number; month: number;
  runStatus: string; postingStatus: string; rows: AttendanceRow[];
  totals: AttendanceCounts & { employeeCount: number; employeesWithRecords: number };
  readOnly: true; attendanceIsPayEvidence: false; attendanceAffectsSalaryCalculation: false;
  isApprovalSnapshot: false;
};
type Props = { companyId: number; runId: number; year: number; month: number };

function validCounts(value: unknown): value is AttendanceCounts {
  if (!value || typeof value !== "object") return false;
  const counts = value as AttendanceCounts;
  return countFields.every(field => Number.isSafeInteger(counts[field]) && counts[field] >= 0) &&
    counts.lateDays <= counts.attendedDays && counts.simulatedDays <= counts.recordedDays &&
    counts.recordedDays === counts.attendedDays + counts.sickDays + counts.permittedDays +
      counts.leaveDays + counts.absentDays;
}

function validPreview(value: unknown, props: Props): value is AttendancePreview {
  if (!value || typeof value !== "object") return false;
  const preview = value as AttendancePreview;
  if (preview.companyId !== props.companyId || preview.runId !== props.runId ||
      preview.year !== props.year || preview.month !== props.month ||
      typeof preview.runStatus !== "string" || !preview.runStatus ||
      typeof preview.postingStatus !== "string" || !preview.postingStatus ||
      preview.readOnly !== true || preview.attendanceIsPayEvidence !== false ||
      preview.attendanceAffectsSalaryCalculation !== false || preview.isApprovalSnapshot !== false ||
      !Array.isArray(preview.rows) || !preview.rows.every(row => validCounts(row) &&
        Number.isSafeInteger(row.employeeId) && row.employeeId > 0 &&
        typeof row.employeeName === "string" && row.employeeName.trim().length > 0) ||
      new Set(preview.rows.map(row => row.employeeId)).size !== preview.rows.length ||
      !validCounts(preview.totals) || preview.totals.employeeCount !== preview.rows.length ||
      preview.totals.employeesWithRecords !== preview.rows.filter(row => row.recordedDays > 0).length) return false;
  return countFields.every(field => preview.totals[field] ===
    preview.rows.reduce((total, row) => total + row[field], 0));
}

/** The parent mounts this only for the server-granted DEV read capability. */
export function PayrollRunAttendancePreview(props: Props) {
  return <RunAttendancePreview key={`${props.companyId}:${props.runId}:${props.year}:${props.month}`} {...props} />;
}

function RunAttendancePreview(props: Props) {
  const { companyId, runId, year, month } = props;
  const [preview, setPreview] = useState<AttendancePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; controller.current?.abort(); };
  }, []);

  async function load() {
    if (loading) return;
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    const current = () => mounted.current && !request.signal.aborted && controller.current === request;
    setLoading(true); setError(""); setPreview(null);
    try {
      const response = await fetch(`/api/payroll/runs/${runId}/attendance-preview?companyId=${companyId}`, {
        method: "GET", credentials: "include", cache: "no-store", signal: request.signal,
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status === 401) throw Error("Sesi tidak tersedia. Masuk kembali dengan OTP email untuk membaca rekap absensi.");
        if (response.status === 403) throw Error("Sesi ini tidak memiliki akses ke rekap absensi perusahaan yang dipilih.");
        throw Error("Rekap absensi belum tersedia. Coba muat ulang.");
      }
      if (!validPreview(body, props)) throw Error("Lingkup atau ringkasan rekap absensi tidak sesuai. Muat ulang periode Payroll.");
      if (current()) setPreview(body);
    } catch (e) {
      if (current()) setError(e instanceof Error ? e.message : "Rekap absensi belum tersedia.");
    } finally {
      if (current()) setLoading(false);
    }
  }

  return <section aria-label="Rekap absensi periode Payroll" className="space-y-3 rounded-md border p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 className="font-semibold">Rekap Absensi</h3>
        <p className="text-xs text-muted-foreground">Periode {String(month).padStart(2, "0")}/{year} · Payroll #{runId} · Baca-saja</p>
      </div>
      <Button type="button" variant="outline" disabled={loading} onClick={() => void load()}>
        {loading ? "Memuat rekap absensi…" : preview ? "Muat ulang rekap absensi" : "Tampilkan rekap absensi"}
      </Button>
    </div>
    <p className="text-xs text-muted-foreground">Referensi catatan absensi terbaru untuk karyawan dalam Payroll ini. Rekap tidak dibekukan pada saat persetujuan. Absensi belum memengaruhi perhitungan gaji dan tidak membuktikan pembayaran.</p>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {preview && <>
      <p role="status" className="text-sm">{preview.totals.recordedDays} catatan absensi · {preview.totals.employeesWithRecords}/{preview.totals.employeeCount} karyawan memiliki catatan.</p>
      <p className="text-sm">Hadir termasuk terlambat: <strong>{preview.totals.attendedDays}</strong> · Terlambat: <strong>{preview.totals.lateDays}</strong> · Catatan simulasi DEV: <strong>{preview.totals.simulatedDays}</strong>.</p>
      {preview.totals.recordedDays === 0 && <p className="text-sm text-muted-foreground">Belum ada catatan absensi untuk karyawan dalam periode Payroll ini.</p>}
      <div className="max-h-96 overflow-auto">
        <table aria-label="Absensi karyawan Payroll" className="min-w-[900px] w-full text-left text-sm">
          <thead><tr className="border-b">
            <th scope="col" className="p-2">Karyawan</th>
            <th scope="col" className="p-2 text-right">Hadir (termasuk terlambat)</th>
            <th scope="col" className="p-2 text-right">Terlambat</th>
            <th scope="col" className="p-2 text-right">Sakit</th>
            <th scope="col" className="p-2 text-right">Izin</th>
            <th scope="col" className="p-2 text-right">Cuti</th>
            <th scope="col" className="p-2 text-right">Absen</th>
            <th scope="col" className="p-2 text-right">Total Catatan</th>
            <th scope="col" className="p-2 text-right">Simulasi DEV</th>
          </tr></thead>
          <tbody>{preview.rows.map(row => <tr key={row.employeeId} className="border-b">
            <th scope="row" className="p-2 font-normal">{row.employeeName}
              {row.recordedDays === 0 && <span className="block text-xs text-muted-foreground">Belum ada catatan</span>}
            </th>
            {[row.attendedDays, row.lateDays, row.sickDays, row.permittedDays, row.leaveDays,
              row.absentDays, row.recordedDays, row.simulatedDays].map((value, index) =>
              <td key={index} className="p-2 text-right tabular-nums">{value}</td>)}
          </tr>)}</tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">Terlambat sudah termasuk jumlah hadir. Catatan simulasi DEV diberi label terpisah; karyawan tanpa catatan belum dapat dinyatakan absen.</p>
    </>}
  </section>;
}
