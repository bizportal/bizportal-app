/**
 * DEV-only bulk configuration input validator for BizPortal Payroll.
 * No implicit zero, no bank or accounting operations, and integer cents only.
 */
export const bulkPayrollKeys = [
  "baseSalary", "allowance", "kasbonDeduction", "bpjsJhtEmployee",
  "bpjsKesEmployee", "pph21", "otherDeductions",
] as const;
export type BulkPayrollKey = typeof bulkPayrollKeys[number];
export type BulkPayrollRow = {
  employeeId: number;
  notes: string;
} & Record<BulkPayrollKey, string>;

export type ValidatedPayrollBulk = {
  effectiveFrom: string;
  employeeIds: number[];
  rows: BulkPayrollRow[];
  grossSalary: string;
  totalDeductions: string;
  netSalary: string;
};

const MONEY = /^(0|[1-9][0-9]{0,11})(?:\.([0-9]{1,2}))?$/;
const DATE = /^20[2-9][0-9]-(0[1-9]|1[0-2])-([0-2][0-9]|3[01])$/;
function cents(value: string): bigint {
  const [whole, fractional = ""] = value.split(".");
  return BigInt(whole) * 100n + BigInt(fractional.padEnd(2, "0"));
}
function amount(value: bigint): string {
  return `${value / 100n}.${(value % 100n).toString().padStart(2, "0")}`;
}
function isId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
}
function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function validatePayrollBulkInput(raw: unknown): ValidatedPayrollBulk {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error("FORMULIR_MASSAL_TIDAK_VALID");
  const form = raw as Record<string, unknown>;
  if(Object.keys(form).some(k=>!["confirm","effectiveFrom","expectedEmployeeIds","employees","dryRun"].includes(k)) || (form.dryRun!==undefined&&typeof form.dryRun!=="boolean"))throw Error("FORMULIR_MASSAL_TIDAK_VALID");
  if (form.confirm !== true) throw Error("KONFIRMASI_WAJIB");
  if (!isDate(form.effectiveFrom)) throw Error("TANGGAL_BERLAKU_TIDAK_VALID");
  const expected = form.expectedEmployeeIds;
  const submitted = form.employees;
  if (!Array.isArray(expected) || !Array.isArray(submitted) ||
      expected.length < 1 || expected.length > 50 ||
      submitted.length !== expected.length ||
      expected.some(v => !isId(v)) || new Set(expected).size !== expected.length)
    throw Error("DAFTAR_KARYAWAN_TIDAK_LENGKAP");

  const expectedIds = [...(expected as number[])].sort((a, b) => a - b);
  const rows: BulkPayrollRow[] = [];
  let gross = 0n, deductions = 0n;
  const seen = new Set<number>();

  for (const item of submitted) {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw Error("BARIS_KARYAWAN_TIDAK_VALID");
    const row = item as Record<string, unknown>;
    if(Object.keys(row).some(k=>!["employeeId","notes",...bulkPayrollKeys].includes(k)))throw Error("BARIS_KARYAWAN_TIDAK_VALID");
    if (!isId(row.employeeId) || seen.has(row.employeeId)) throw Error("DUPLIKAT_ATAU_ID_TIDAK_VALID");
    seen.add(row.employeeId);
    if (typeof row.notes !== "string" || row.notes.trim().length < 5 || row.notes.length > 500)
      throw Error("CATATAN_SUMBER_GAJI_WAJIB");
    for (const key of bulkPayrollKeys) {
      if (typeof row[key] !== "string" || !MONEY.test(row[key] as string))
        throw Error("NOMINAL_BELUM_DIKONFIRMASI:" + key);
    }
    const values = Object.fromEntries(bulkPayrollKeys.map(key => [key, cents(row[key] as string)])) as Record<BulkPayrollKey, bigint>;
    const oneGross = values.baseSalary + values.allowance;
    const oneDeductions = values.kasbonDeduction + values.bpjsJhtEmployee +
      values.bpjsKesEmployee + values.pph21 + values.otherDeductions;
    if(values.kasbonDeduction!==0n)throw Error("KASBON_MANUAL_DILARANG");
    if (values.baseSalary <= 0n) throw Error("GAJI_POKOK_WAJIB_POSITIF");
    if (oneDeductions > oneGross) throw Error("POTONGAN_MELEBIHI_GAJI");
    gross += oneGross;
    deductions += oneDeductions;
    rows.push({
      employeeId: row.employeeId,
      notes: row.notes.trim(),
      ...Object.fromEntries(bulkPayrollKeys.map(key => [key, amount(values[key])])) as Record<BulkPayrollKey, string>,
    });
  }
  const actualIds = [...seen].sort((a,b) => a-b);
  if (actualIds.some((id,i) => id !== expectedIds[i]))
    throw Error("DAFTAR_KARYAWAN_BERBEDA");
  rows.sort((a,b) => a.employeeId-b.employeeId);
  return {
    effectiveFrom: form.effectiveFrom as string,
    employeeIds: expectedIds,
    rows,
    grossSalary: amount(gross),
    totalDeductions: amount(deductions),
    netSalary: amount(gross-deductions),
  };
}
