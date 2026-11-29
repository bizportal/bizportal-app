import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";

// Release pin for the reproducible mapped-deduction native artifact.
// Independently recorded by the packaged PostgreSQL/integrity rehearsal in
// scripts/payroll-other-deductions/README.md. The builder still verifies
// source provenance and exact bytes; never derive the expected digest from
// the artifact or a manifest supplied beside the artifact.
export const DEV_NATIVE_RELEASE_SHA256 =
  "5c4b8f6df052edce841f22c152d2a333d03f76f8bde3260be586ddaaafc41972";

export async function packageHostingerPayrollNative(outputDir, appEnv = process.env.APP_ENV) {
  if (appEnv !== "development") return { packaged: false };
  if (!path.isAbsolute(outputDir)) throw Error("PAYROLL_HOSTINGER_ABSOLUTE_OUTPUT_REQUIRED");
  const configured = process.env.PAYROLL_DEV_ATOMIC_NATIVE_SHA256?.trim();
  if (configured && configured !== DEV_NATIVE_RELEASE_SHA256)
    throw Error("PAYROLL_HOSTINGER_RELEASE_PIN_MISMATCH");

  const scratch = await mkdtemp(path.join(tmpdir(), "payroll-hostinger-native-"));
  try {
    const source = path.join(scratch, "source");
    // The original public, SHA-pinned files only. No GCP or database credentials.
    const { fetchPinnedPayrollSource } = await import("./fetch-pinned-source.mjs");
    const { buildNativePayrollArtifact } = await import("./build-artifact.mjs");
    await fetchPinnedPayrollSource(source);
    const { bytes, manifest } = await buildNativePayrollArtifact(source);
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== DEV_NATIVE_RELEASE_SHA256 || manifest.sha256 !== actual)
      throw Error("PAYROLL_HOSTINGER_NATIVE_BYTES_MISMATCH");
    // Server-only sibling of index.mjs, never inside dist/public.
    const target = path.join(outputDir, "payroll-native");
    await mkdir(target, { mode: 0o700 });
    try {
      const file = path.join(target, "native-accrual.mjs");
      await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
      if (createHash("sha256").update(await readFile(file)).digest("hex") !== DEV_NATIVE_RELEASE_SHA256)
        throw Error("PAYROLL_HOSTINGER_NATIVE_READBACK_MISMATCH");
      await writeFile(path.join(target, "native-accrual.manifest.json"),
        JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    } catch (error) {
      await rm(target, { recursive: true, force: true });
      throw error;
    }
    return { packaged: true, sha256: actual, bytes: bytes.length };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
