import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { packageHostingerPayrollNative, DEV_NATIVE_RELEASE_SHA256 } from "./package-hostinger.mjs";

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

test("Hostinger DEV release pin matches the current verified mapped-deduction artifact", () => {
  assert.equal(DEV_NATIVE_RELEASE_SHA256,
    "a3f15c81fcd845b42d86b9258762adb7f006589cee3baef78813f9e5acdb562b");
});
