import { describe, expect, it } from "vitest";
import {
  attendanceIsPayrollEligible,
  payrollAttendanceFeatureFlagEnabled,
  validAttendanceDate,
  validateAttendanceInput,
} from "./payroll-attendance";

describe("DEV Payroll attendance input contract", () => {
  it("defaults the attendance feature on for DEV deployments and keeps an explicit kill switch", () => {
    expect(payrollAttendanceFeatureFlagEnabled({})).toBe(true);
    expect(payrollAttendanceFeatureFlagEnabled({ PAYROLL_DEV_ATTENDANCE_ENABLED: "true" })).toBe(true);
    expect(payrollAttendanceFeatureFlagEnabled({ PAYROLL_DEV_ATTENDANCE_ENABLED: "false" })).toBe(false);
    expect(payrollAttendanceFeatureFlagEnabled({ PAYROLL_DEV_ATTENDANCE_ENABLED: " FALSE " })).toBe(false);
  });

  it("accepts calendar-valid dates and rejects impossible dates", () => {
    expect(validAttendanceDate("2026-11-29")).toBe(true);
    expect(validAttendanceDate("2026-02-29")).toBe(false);
    expect(validAttendanceDate("2026-11-31")).toBe(false);
    expect(validAttendanceDate("2026-1-09")).toBe(false);
  });

  it("requires both check-in and check-out for attended statuses", () => {
    expect(validateAttendanceInput({
      status: "present", checkIn: "08:00", checkOut: "17:00", notes: "",
    })).toMatchObject({ status: "present", checkIn: "08:00", checkOut: "17:00" });
    expect(validateAttendanceInput({
      status: "late", checkIn: "09:05", checkOut: "17:00",
    })).not.toBeNull();
    expect(validateAttendanceInput({
      status: "present", checkIn: "08:00", checkOut: "",
    })).toBeNull();
  });

  it("rejects reversed and invalid time ranges", () => {
    expect(validateAttendanceInput({
      status: "present", checkIn: "17:00", checkOut: "08:00",
    })).toBeNull();
    expect(validateAttendanceInput({
      status: "present", checkIn: "25:00", checkOut: "26:00",
    })).toBeNull();
    expect(validateAttendanceInput({
      status: "present", checkIn: "08:00", checkOut: "08:00",
    })).toBeNull();
  });

  it("requires no clock time for non-attendance statuses", () => {
    for (const status of ["sick", "permitted", "leave", "absent"]) {
      expect(validateAttendanceInput({ status, checkIn: "", checkOut: "" }))
        .toMatchObject({ status, checkIn: null, checkOut: null });
      expect(validateAttendanceInput({ status, checkIn: "08:00", checkOut: "17:00" })).toBeNull();
    }
  });

  it("rejects unknown fields and oversized notes", () => {
    expect(validateAttendanceInput({
      status: "sick", notes: "Sakit", payrollAmount: "100000",
    })).toBeNull();
    expect(validateAttendanceInput({ status: "sick", notes: "x".repeat(501) })).toBeNull();
  });

  it("keeps the Test Kasbon account out of payroll eligibility", () => {
    expect(attendanceIsPayrollEligible({ firstName: "Test", lastName: "Kasbon" })).toBe(false);
    expect(attendanceIsPayrollEligible({ firstName: "Dede", lastName: "Saefulah" })).toBe(true);
  });
});
