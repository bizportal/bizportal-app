// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { PayrollRunAttendancePreview } from "./PayrollRunAttendancePreview";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const props = { companyId: 1, runId: 8, year: 2026, month: 11 };
const zero = { recordedDays: 0, attendedDays: 0, lateDays: 0, sickDays: 0,
  permittedDays: 0, leaveDays: 0, absentDays: 0, simulatedDays: 0 };
function payload() {
  return { ...props, runStatus: "approved", postingStatus: "posted", readOnly: true,
    attendanceIsPayEvidence: false, attendanceAffectsSalaryCalculation: false, isApprovalSnapshot: false,
    rows: [
      { ...zero, employeeId: 21, employeeName: "Karyawan Satu", recordedDays: 3,
        attendedDays: 2, lateDays: 1, sickDays: 1, simulatedDays: 2 },
      { ...zero, employeeId: 22, employeeName: "Karyawan Tanpa Catatan" },
    ],
    totals: { ...zero, employeeCount: 2, employeesWithRecords: 1, recordedDays: 3,
      attendedDays: 2, lateDays: 1, sickDays: 1, simulatedDays: 2 },
  };
}
const response = (data: unknown, status = 200) => ({ ok: status === 200, status, json: async () => data });
const load = () => fireEvent.click(screen.getByRole("button", { name: "Tampilkan rekap absensi" }));

describe("existing Payroll run attendance reference", () => {
  it("loads approved/posted attendance only on demand through authenticated GET without write controls", async () => {
    const request = vi.fn(async () => response(payload()));
    vi.stubGlobal("fetch", request);
    render(<PayrollRunAttendancePreview {...props} />);
    expect(request).not.toHaveBeenCalled();
    load();
    await screen.findByText("Karyawan Satu");
    expect(screen.getByText("3 catatan absensi · 1/2 karyawan memiliki catatan.")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Hadir (termasuk terlambat)" })).toBeTruthy();
    const row = screen.getByRole("rowheader", { name: "Karyawan Satu" }).closest("tr")!;
    expect(within(row).getAllByRole("cell").map(cell => cell.textContent)).toEqual(["2", "1", "1", "0", "0", "0", "3", "2"]);
    expect(screen.getByText(/Rekap tidak dibekukan pada saat persetujuan/)).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(request).toHaveBeenCalledWith("/api/payroll/runs/8/attendance-preview?companyId=1",
      expect.objectContaining({ method: "GET", credentials: "include", cache: "no-store", signal: expect.any(AbortSignal) }));
    expect(request.mock.calls).toHaveLength(1);
  });

  it.each([
    { companyId: 2 }, { runId: 9 }, { year: 2025 }, { month: 10 },
    { readOnly: false }, { attendanceIsPayEvidence: true },
    { attendanceAffectsSalaryCalculation: true }, { isApprovalSnapshot: true },
  ])("rejects an incompatible scope or evidence contract %j", async change => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ ...payload(), ...change })));
    render(<PayrollRunAttendancePreview {...props} />);
    load();
    await screen.findByRole("alert");
    expect(screen.queryByText("Karyawan Satu")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("refuses a total that includes employees outside the returned run roster", async () => {
    const data = payload();
    data.totals.recordedDays += 1; data.totals.attendedDays += 1;
    vi.stubGlobal("fetch", vi.fn(async () => response(data)));
    render(<PayrollRunAttendancePreview {...props} />);
    load();
    await screen.findByRole("alert");
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("distinguishes available empty attendance from an unavailable reader", async () => {
    const data = payload();
    data.rows = data.rows.map(row => ({ ...row, ...zero }));
    data.totals = { ...zero, employeeCount: 2, employeesWithRecords: 0 };
    const request = vi.fn().mockResolvedValueOnce(response(data)).mockResolvedValueOnce(response({}, 503));
    vi.stubGlobal("fetch", request);
    render(<PayrollRunAttendancePreview {...props} />);
    load();
    await screen.findByText("Belum ada catatan absensi untuk karyawan dalam periode Payroll ini.");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Muat ulang rekap absensi" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Rekap absensi belum tersedia");
    expect(screen.queryByText("0 catatan absensi · 0/2 karyawan memiliki catatan.")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows an expired-session error without submitting any write or replacing it with zero attendance", async () => {
    const request = vi.fn(async () => response({}, 401));
    vi.stubGlobal("fetch", request);
    render(<PayrollRunAttendancePreview {...props} />);
    load();
    expect((await screen.findByRole("alert")).textContent).toContain("Masuk kembali dengan OTP email");
    expect(screen.queryByRole("table")).toBeNull();
    expect(request).toHaveBeenCalledExactlyOnceWith("/api/payroll/runs/8/attendance-preview?companyId=1",
      expect.objectContaining({ method: "GET", credentials: "include", cache: "no-store" }));
  });

  it("aborts a previous company/run request and ignores its late response", async () => {
    let finishOld!: (value: ReturnType<typeof response>) => void;
    const oldRequest = new Promise<ReturnType<typeof response>>(resolve => { finishOld = resolve; });
    const newer = payload();
    newer.companyId = 2; newer.runId = 9;
    newer.rows[0].employeeName = "Karyawan Perusahaan Dua";
    const request = vi.fn().mockReturnValueOnce(oldRequest).mockResolvedValueOnce(response(newer));
    vi.stubGlobal("fetch", request);
    const view = render(<PayrollRunAttendancePreview {...props} />);
    load();
    const oldSignal = request.mock.calls[0][1].signal as AbortSignal;
    view.rerender(<PayrollRunAttendancePreview {...props} companyId={2} runId={9} />);
    expect(oldSignal.aborted).toBe(true);
    load();
    await screen.findByText("Karyawan Perusahaan Dua");
    await act(async () => { finishOld(response(payload())); await oldRequest; });
    expect(screen.queryByText("Karyawan Satu")).toBeNull();
    expect(screen.getByText("Karyawan Perusahaan Dua")).toBeTruthy();
    expect(request).toHaveBeenLastCalledWith("/api/payroll/runs/9/attendance-preview?companyId=2",
      expect.objectContaining({ method: "GET" }));
  });

  it("clears an already displayed preview when the selected period changes", async () => {
    const request = vi.fn(async () => response(payload()));
    vi.stubGlobal("fetch", request);
    const view = render(<PayrollRunAttendancePreview {...props} />);
    load(); await screen.findByText("Karyawan Satu");
    view.rerender(<PayrollRunAttendancePreview {...props} runId={9} month={12} />);
    expect(screen.queryByText("Karyawan Satu")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("button", { name: "Tampilkan rekap absensi" })).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
  });
});
