import { describe, expect, it } from "vitest";
import { payrollStartupDiagnostic, payrollStartupReason } from "./payroll-startup-diagnostic";

describe("bounded PostgreSQL startup diagnostics", () => {
  it.each(["42P01", "42704", "22023", "0A000", "25P02", "3F000"])("classifies SQLSTATE %s without exposing details", code => {
    expect(payrollStartupReason({ code, detail: "private sql and credentials" })).toBe("sql_failed");
    expect(payrollStartupDiagnostic({ code, detail: "private sql and credentials" }, "db_catalog"))
      .toEqual({ stage: "db_catalog", reason: "sql_failed" });
  });
  it("keeps authorization and network errors distinct", () => {
    expect(payrollStartupReason({ code: "42501" })).toBe("permission_denied");
    expect(payrollStartupReason({ code: "28P01" })).toBe("auth_failed");
    expect(payrollStartupReason({ code: "08006" })).toBe("database_unavailable");
    expect(payrollStartupReason({ code: "XX000" })).toBe("unexpected");
  });
});
