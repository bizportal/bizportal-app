import { describe, expect, it } from "vitest";
import { validatePayrollBulkInput } from "./payroll-bulk-input";

const employee = (employeeId:number, changes:Record<string,unknown>={}) => ({
  employeeId, baseSalary:"6000000.00", allowance:"500000.00",
  kasbonDeduction:"0.00", bpjsJhtEmployee:"100000.00",
  bpjsKesEmployee:"50000.00", pph21:"0",
  otherDeductions:"25000.00", notes:"Synthetic source confirmation",
  ...changes,
});
const batch = (rows:unknown[], overrides:Record<string,unknown>={}) => ({
  confirm:true, effectiveFrom:"2026-10-01",
  expectedEmployeeIds:[1,2], employees:rows, ...overrides,
});

describe("Payroll DEV batch configuration validation", () => {
  it("accepts exact active-employee roster, explicit money values and bigint cents", () => {
    const result = validatePayrollBulkInput(batch([employee(2),employee(1)]));
    expect(result.employeeIds).toEqual([1,2]);
    expect(result.rows.map(x=>x.employeeId)).toEqual([1,2]);
    expect(result.grossSalary).toBe("13000000.00");
    expect(result.totalDeductions).toBe("350000.00");
    expect(result.netSalary).toBe("12650000.00");
  });

  it("never treats missing deductions as approved zero", () => {
    const row = employee(1);
    delete (row as Record<string,unknown>).pph21;
    expect(() => validatePayrollBulkInput(batch([row,employee(2)])))
      .toThrow("NOMINAL_BELUM_DIKONFIRMASI:pph21");
  });

  it("requires positive salary and explicit confirmation", () => {
    expect(() => validatePayrollBulkInput(batch([employee(1),employee(2)],{confirm:false})))
      .toThrow("KONFIRMASI_WAJIB");
    expect(() => validatePayrollBulkInput(batch([employee(1,{baseSalary:"0"}),employee(2)])))
      .toThrow("GAJI_POKOK_WAJIB_POSITIF");
  });

  it("rejects over-deduction rather than producing a negative net salary", () => {
    expect(() => validatePayrollBulkInput(batch([
      employee(1,{otherDeductions:"9000000"}),employee(2),
    ]))).toThrow("POTONGAN_MELEBIHI_GAJI");
  });

  it("requires zero manual kasbon, rejects unexpected fields and invalid dry-run",()=>{
    expect(()=>validatePayrollBulkInput(batch([employee(1,{kasbonDeduction:"1"}),employee(2)]))).toThrow("KASBON_MANUAL_DILARANG");
    expect(()=>validatePayrollBulkInput(batch([employee(1,{companyId:2}),employee(2)]))).toThrow("BARIS_KARYAWAN_TIDAK_VALID");
    expect(()=>validatePayrollBulkInput(batch([employee(1),employee(2)],{dryRun:"false"}))).toThrow("FORMULIR_MASSAL_TIDAK_VALID");
  });
  it("rejects duplicate, stale or incomplete rosters", () => {
    expect(() => validatePayrollBulkInput(batch([employee(1),employee(1)])))
      .toThrow("DUPLIKAT_ATAU_ID_TIDAK_VALID");
    expect(() => validatePayrollBulkInput(batch([employee(1),employee(3)])))
      .toThrow("DAFTAR_KARYAWAN_BERBEDA");
    expect(() => validatePayrollBulkInput(batch([employee(1)])))
      .toThrow("DAFTAR_KARYAWAN_TIDAK_LENGKAP");
  });

  it("rejects invalid dates, monetary strings and missing source notes", () => {
    expect(() => validatePayrollBulkInput(batch([employee(1),employee(2)],{effectiveFrom:"2026-02-30"})))
      .toThrow("TANGGAL_BERLAKU_TIDAK_VALID");
    expect(() => validatePayrollBulkInput(batch([employee(1,{allowance:"NaN"}),employee(2)])))
      .toThrow("NOMINAL_BELUM_DIKONFIRMASI:allowance");
    expect(() => validatePayrollBulkInput(batch([employee(1,{notes:"kas"}),employee(2)])))
      .toThrow("CATATAN_SUMBER_GAJI_WAJIB");
  });

  it("handles rounding precisely without floating-point math", () => {
    const r = validatePayrollBulkInput(batch([
      employee(1,{baseSalary:"0.01",allowance:"0",kasbonDeduction:"0.00",bpjsJhtEmployee:"0",bpjsKesEmployee:"0",pph21:"0",otherDeductions:"0"}),
      employee(2,{baseSalary:"0.02",allowance:"0",kasbonDeduction:"0",bpjsJhtEmployee:"0",bpjsKesEmployee:"0",pph21:"0",otherDeductions:"0"}),
    ]));
    expect(r.grossSalary).toBe("0.03");
    expect(r.totalDeductions).toBe("0.00");
    expect(r.netSalary).toBe("0.03");
  });
});
