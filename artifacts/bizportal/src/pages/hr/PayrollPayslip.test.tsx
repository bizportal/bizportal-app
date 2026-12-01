// @vitest-environment jsdom
import React from "react";
import {afterEach,describe,expect,it,vi} from "vitest";
import {cleanup,fireEvent,render,screen} from "@testing-library/react";
import {PayrollPayslip,type PayslipItem} from "./PayrollPayslip";
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const item:PayslipItem={id:1,employeeId:21,baseSalary:"5000000.00",allowance:"500000.00",grossSalary:"5500000.00",
  kasbonDeduction:"100000.00",bpjsJhtEmployee:"100000.00",bpjsKesEmployee:"50000.00",pph21:"50000.00",
  otherDeductions:"0.00",totalDeductions:"300000.00",netSalary:"5200000.00",
  isPaid:true,paidAt:"2026-11-28T10:00:00.000Z",paidBy:"owner@example.test"};
describe("PayrollPayslip",()=>{
  it("does not render before payment is recorded",()=>{
    const {container}=render(<PayrollPayslip companyName="PT CST" employeeName="QA" period="11/2026"
      item={{...item,isPaid:false}} onClose={()=>{}}/>);
    expect(container.firstChild).toBeNull();
  });
  it("prints a paid slip with exact persisted amounts",()=>{
    const print=vi.fn();vi.stubGlobal("print",print);
    render(<PayrollPayslip companyName="PT CST" employeeName="QA Employee" period="11/2026" item={item} onClose={()=>{}}/>);
    expect(screen.getByText("Slip Gaji")).toBeTruthy();
    expect(screen.getByText("QA Employee")).toBeTruthy();
    expect(screen.getByText(/5\.200\.000,00/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"Cetak / Simpan PDF"}));
    expect(print).toHaveBeenCalledTimes(1);
  });
});
