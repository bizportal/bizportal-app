import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { packageHostingerPayrollNative, DEV_NATIVE_RELEASE_SHA256, PROD_NATIVE_RELEASE_SHA256 } from "./package-hostinger.mjs";

test("PROD and unspecified environment never acquire source or package a DEV writer", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "payroll-hostinger-test-"));
  try {
    assert.deepEqual(await packageHostingerPayrollNative(dir, "production"), { packaged: false });
    assert.deepEqual(await packageHostingerPayrollNative(dir, ""), { packaged: false });
    assert.deepEqual(await readdir(dir), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("DEV rejects a wrong release pin before acquiring source or writing files", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "payroll-hostinger-test-"));
  const old = process.env.PAYROLL_DEV_ATOMIC_NATIVE_SHA256;
  try {
    process.env.PAYROLL_DEV_ATOMIC_NATIVE_SHA256 = "0".repeat(64);
    await assert.rejects(packageHostingerPayrollNative(dir, "development"), /RELEASE_PIN_MISMATCH/);
    assert.deepEqual(await readdir(dir), []);
    assert.match(DEV_NATIVE_RELEASE_SHA256, /^[0-9a-f]{64}$/);
  } finally {
    if (old === undefined) delete process.env.PAYROLL_DEV_ATOMIC_NATIVE_SHA256;
    else process.env.PAYROLL_DEV_ATOMIC_NATIVE_SHA256 = old;
    await rm(dir, { recursive: true, force: true });
  }
});

test("Hostinger DEV release pin matches the verified Hostinger build artifact", () => {
  assert.equal(DEV_NATIVE_RELEASE_SHA256,
    "6eb65bc8f90562f3536787bc198b4c38ac090d23247377f1b52c61d071799ef3");
});

test("PROD packaging requires explicit opt-in and independent release pin", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "payroll-prod-package-test-"));
  const old = Object.fromEntries(["PAYROLL_PROD_NATIVE_PACKAGE_ENABLED","PAYROLL_PROD_ATOMIC_NATIVE_SHA256"].map(k=>[k,process.env[k]]));
  try {
    delete process.env.PAYROLL_PROD_NATIVE_PACKAGE_ENABLED;
    assert.deepEqual(await packageHostingerPayrollNative(dir, "production"), {packaged:false});
    process.env.PAYROLL_PROD_NATIVE_PACKAGE_ENABLED = "yes";
    await assert.rejects(packageHostingerPayrollNative(dir, "production"), /PROD_PACKAGE_FLAG_INVALID/);
    process.env.PAYROLL_PROD_NATIVE_PACKAGE_ENABLED = "true";
    delete process.env.PAYROLL_PROD_ATOMIC_NATIVE_SHA256;
    await assert.rejects(packageHostingerPayrollNative(dir, "production"), /RELEASE_PIN_MISMATCH/);
    process.env.PAYROLL_PROD_ATOMIC_NATIVE_SHA256 = DEV_NATIVE_RELEASE_SHA256;
    await assert.rejects(packageHostingerPayrollNative(dir, "production"), /RELEASE_PIN_MISMATCH/);
    assert.deepEqual(await readdir(dir), []);
    assert.notEqual(PROD_NATIVE_RELEASE_SHA256, DEV_NATIVE_RELEASE_SHA256);
    assert.equal(PROD_NATIVE_RELEASE_SHA256,"3517da378f41cc7d583f0979db26dffc107a880eefd775f5f15f4359e591f279");
  } finally {
    for (const [k,v] of Object.entries(old)) { if (v===undefined)delete process.env[k];else process.env[k]=v; }
    await rm(dir,{recursive:true,force:true});
  }
});
