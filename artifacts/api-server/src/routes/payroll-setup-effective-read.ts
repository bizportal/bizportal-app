import {loadAutoKasbonSources,type ScopedQuery} from "./payroll-kasbon-draft-db";
import {attendanceIsPayrollEligible} from "./payroll-attendance";
import {overlayAutomaticKasbon,finalizeAutomaticKasbonPreview} from "./payroll-kasbon-draft-overlay";
import {buildEffectiveSetupPreview,periodEnd,type EffectiveSalaryRow,type EffectiveDeductionRow} from "./payroll-setup-effective-preview";

/** Shared original effective-dated projection for preview and gated Draft apply.
 * The caller owns a single company-scoped transaction; this loader never writes. */
export type PayrollSetupProjectionProfile="development"|"production";
export async function loadEffectivePayrollSetupPreview(query:ScopedQuery,companyId:number,runId:number,
 profile:PayrollSetupProjectionProfile="development"){
  if(!Number.isSafeInteger(companyId)||companyId<1||!Number.isSafeInteger(runId)||runId<1)
    throw Error("INVALID_PAYROLL_PREVIEW_SCOPE");
  const run=await query("SELECT id,month,year,status FROM public.payroll_runs WHERE company_id=$1 AND id=$2 LIMIT 1",[companyId,runId]);
  if(run.rows.length!==1)return {kind:"missing" as const};
  if(run.rows[0].status!=="draft")return {kind:"not_draft" as const};
  const year=Number(run.rows[0].year),month=Number(run.rows[0].month);
  const effectiveThrough=periodEnd(year,month);
  const employees=await query(
    'SELECT e.id AS "employeeId",e.first_name AS "firstName",e.last_name AS "lastName", '+
    'p.base_salary::text AS "baseSalary",p.allowance::text AS "allowance",p.effective_from::text AS "salaryEffectiveFrom" '+
    "FROM public.employees e LEFT JOIN LATERAL ("+
    " SELECT s.base_salary,s.allowance,s.effective_from FROM public.payroll_salary_profiles s"+
    " WHERE s.company_id=$1::bigint AND s.employee_id=e.id AND s.effective_from<=$2::date"+
    " ORDER BY s.effective_from DESC,s.id DESC LIMIT 1"+
    ") p ON TRUE WHERE e.company_id=$1::bigint AND e.status='active' AND e.deleted_at IS NULL"+
    (profile==="development"?" AND NOT (lower(btrim(coalesce(e.first_name,'') || ' ' || coalesce(e.last_name,''))) = 'test kasbon')":"")+
    " ORDER BY e.first_name,e.last_name,e.id",[companyId,effectiveThrough]);
  const deductions=await query(
    'SELECT DISTINCT ON (d.employee_id,d.code) d.employee_id AS "employeeId",d.code,'+
    'd.amount::text AS amount,d.effective_from::text AS "effectiveFrom",d.notes '+
    "FROM public.payroll_deduction_settings d JOIN public.employees e ON e.id=d.employee_id AND e.company_id=$1::bigint"+
    " WHERE d.company_id=$1::bigint AND d.effective_from<=$2::date AND e.status='active' AND e.deleted_at IS NULL"+
    " ORDER BY d.employee_id,d.code,d.effective_from DESC,d.id DESC",[companyId,effectiveThrough]);
  const roster=employees.rows as unknown as EffectiveSalaryRow[];
  const sources=await loadAutoKasbonSources(query,companyId,roster.map(r=>Number(r.employeeId)));
  const auto=overlayAutomaticKasbon(roster,deductions.rows as unknown as EffectiveDeductionRow[],
    sources.advances,sources.plans,sources.reservations,companyId,runId,year,month);
  const preview=finalizeAutomaticKasbonPreview(buildEffectiveSetupPreview(roster,auto.deductions,year,month),auto);
  // Attendance is contextual evidence only. It is deliberately excluded from
  // salary, allowance, deductions and net-pay arithmetic until an approved
  // work-calendar/proration policy exists.
  const periodStart=`${year}-${String(month).padStart(2,"0")}-01`;
  let attendanceRows: Array<Record<string, unknown>> = [];
  // The existing PROD draft role cannot read the optional attendance table.
  // Keep DEV behavior, but never interpret unavailable PROD attendance as
  // zero attendance or fabricate records. Attendance never changes pay.
  if(profile==="development")try {
    const attendance=await query(
      `SELECT a.employee_id AS "employeeId",
              count(*) FILTER (WHERE a.status='present')::integer AS "presentDays",
              count(*) FILTER (WHERE a.status='late')::integer AS "lateDays",
              count(*) FILTER (WHERE a.status='sick')::integer AS "sickDays",
              count(*) FILTER (WHERE a.status='permitted')::integer AS "permittedDays",
              count(*) FILTER (WHERE a.status='leave')::integer AS "leaveDays",
              count(*) FILTER (WHERE a.status='absent')::integer AS "absentDays",
              count(*)::integer AS "recordedDays",
              count(*) FILTER (WHERE a.notes LIKE 'SIMULASI DEV:%')::integer AS "simulatedDays",
              count(*) FILTER (WHERE a.check_in IS NULL AND a.check_out IS NULL)::integer AS "withoutClockTimes"
         FROM public.payroll_attendance_days a
         JOIN public.employees e ON e.id=a.employee_id AND e.company_id=a.company_id
        WHERE a.company_id=$1 AND a.attendance_date >= $2::date
          AND a.attendance_date <= $3::date
          AND e.status='active' AND e.deleted_at IS NULL
        GROUP BY a.employee_id`,
      [companyId,periodStart,effectiveThrough]);
    attendanceRows=attendance.rows;
  } catch (error) {
    // Attendance is optional, read-only context. A not-yet-applied DEV migration
    // must not make the authoritative salary/deduction preview unavailable.
    const code=error && typeof error==="object" && "code" in error
      ? String((error as {code?:unknown}).code) : "";
    if (code!=="42P01") throw error;

  }
  const attendanceByEmployee=new Map(attendanceRows.map(row=>[Number(row.employeeId),row]));
  const previewRows=preview.rows.map(row=>{
    const summary=attendanceByEmployee.get(Number(row.employeeId));
    return {
      ...row,
      attendanceIncludedInPayrollTotals:profile==="development"&&attendanceIsPayrollEligible({firstName:row.employeeName,lastName:""}),
      attendanceSummary:{
        presentDays:Number(summary?.presentDays??0),
        lateDays:Number(summary?.lateDays??0),
        sickDays:Number(summary?.sickDays??0),
        permittedDays:Number(summary?.permittedDays??0),
        leaveDays:Number(summary?.leaveDays??0),
        absentDays:Number(summary?.absentDays??0),
        recordedDays:Number(summary?.recordedDays??0),
        simulatedDays:Number(summary?.simulatedDays??0),
        withoutClockTimes:Number(summary?.withoutClockTimes??0),
      },
    };
  });
  const attendanceTotals=previewRows.reduce((total,row)=>({
    recordedDays:total.recordedDays+row.attendanceSummary.recordedDays,
    simulatedDays:total.simulatedDays+row.attendanceSummary.simulatedDays,
    employeesWithRecords:total.employeesWithRecords+(row.attendanceSummary.recordedDays>0?1:0),
    attendanceIncludedRecordedDays:total.attendanceIncludedRecordedDays+
      (row.attendanceIncludedInPayrollTotals?row.attendanceSummary.recordedDays:0),
  }),{recordedDays:0,simulatedDays:0,employeesWithRecords:0,attendanceIncludedRecordedDays:0});
  return {kind:"ok" as const,allocations:auto.allocations,preview:{companyId,runId,year,month,...preview,
    rows:previewRows,attendanceTotals,...(profile==="production"?{attendanceContextAvailable:false as const}:{}),attendanceIsPayEvidence:false as const,
    attendanceAffectsSalaryCalculation:false as const,readOnly:true as const,
    persisted:false as const,canMaterialize:false as const,readyForPayment:false as const}};
}
