/** Build/integrity checks only; explicitly supplied source, no database/network. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {buildNativePayrollArtifact} from './build-artifact.mjs';
import {PROD_NATIVE_RELEASE_SHA256} from './package-hostinger.mjs';
const legacy=process.argv[2];
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
let passed=0;
const ok=name=>{passed++;console.log('PASS NATIVE_PACKAGE',name);};
const first=await buildNativePayrollArtifact(legacy);
const second=await buildNativePayrollArtifact(legacy);
assert.equal(first.manifest.sha256,second.manifest.sha256);
assert.deepEqual(first.bytes,second.bytes);ok('same pinned inputs produce identical self-contained bytes');
const production=await buildNativePayrollArtifact(legacy,'production');
const productionAgain=await buildNativePayrollArtifact(legacy,'production');
// An independently recorded release pin, never the builder's own manifest,
// decides whether the frozen profile still reproduces the existing release.
assert.equal(PROD_NATIVE_RELEASE_SHA256,'3517da378f41cc7d583f0979db26dffc107a880eefd775f5f15f4359e591f279');
assert.equal(production.manifest.sha256,PROD_NATIVE_RELEASE_SHA256);
assert.deepEqual(production.bytes,productionAgain.bytes);
assert.notEqual(first.manifest.sha256,production.manifest.sha256);
ok('frozen production inputs reproduce the unchanged independent release pin twice');
assert.equal(production.manifest.profileInputs.kind,'frozen-production-release');
assert.equal(production.manifest.profileInputs.sourceCommit,'3f4799fb0137ae64fc24e58bb3939ae58c1cdae8');
assert.equal(production.manifest.canonicalInputs['lib/db/src/schema/accounting.ts'],
 'ad3bc724b6c61ed9aee5d20bed220bc300fa745657e09efd2fb03fe183191744');
assert.equal(production.manifest.patchSha256,
 'd7ab5fbadd1e8c9478842c941cc2e02cdfd6a0ecbf8a55b238d2729c5a043179');
assert.equal(first.manifest.profileInputs.kind,'current-development-worktree');
ok('profile manifest reports actual frozen production schema and patch inputs');
assert.ok(first.manifest.imports.every(i=>i.external&&i.path==='node:crypto'));
assert.deepEqual(first.manifest.exports,['PayrollJournalService','nativeArtifactContract']);
assert.equal(first.manifest.financialBodies,'verbatim-AST-slices-of-pinned-patched-source');
assert.equal(first.manifest.globalCapabilities,'throw-only');ok('only approved builtin import and accrual exports');
assert.equal(Buffer.from(first.bytes).includes(Buffer.from('__nativePayrollDb')),false);
assert.equal(Buffer.from(first.bytes).includes(Buffer.from('POSTGRES_PASSWORD')),false);
ok('no fixture global database or synthetic credential is embedded');
const native=await import('data:text/javascript;base64,'+Buffer.from(first.bytes).toString('base64'));
assert.equal(native.nativeArtifactContract,'payroll-native-accrual-artifact-v1');
assert.equal(Object.isFrozen(native.PayrollJournalService),true);
assert.deepEqual(Object.keys(native.PayrollJournalService).sort(),['postAccrualJournal','transactionalAccrualVersion']);
ok('actual generated artifact imports without initializing any pool');
const original={APP_ENV:process.env.APP_ENV,PAYROLL_DEV_ATOMIC_POSTING_ENABLED:process.env.PAYROLL_DEV_ATOMIC_POSTING_ENABLED};
try{
 process.env.APP_ENV='production';process.env.PAYROLL_DEV_ATOMIC_POSTING_ENABLED='true';
 await assert.rejects(native.PayrollJournalService.postAccrualJournal({},{}),/DEV_DISABLED/);ok('actual artifact is unavailable in production');
 process.env.APP_ENV='development';process.env.PAYROLL_DEV_ATOMIC_POSTING_ENABLED='false';
 await assert.rejects(native.PayrollJournalService.postAccrualJournal({},{}),/DEV_DISABLED/);ok('posting flag off prevents native invocation');
 process.env.PAYROLL_DEV_ATOMIC_POSTING_ENABLED='true';
 await assert.rejects(native.PayrollJournalService.postAccrualJournal({},{}),/EXPLICIT_TRANSACTION_REQUIRED/);
 await assert.rejects(native.PayrollJournalService.postAccrualJournal({},{},{}),/EXPLICIT_TRANSACTION_REQUIRED/);ok('missing caller transaction cannot select global fallback');
 let queries=0;
 const fake={execute(){queries++;throw Error('SYNTHETIC_TRANSACTION_FAILURE');},select(){throw Error('UNEXPECTED');},insert(){throw Error('UNEXPECTED');},update(){throw Error('UNEXPECTED');}};
 await assert.rejects(native.PayrollJournalService.postAccrualJournal({},{companyId:1},fake),/SYNTHETIC_TRANSACTION_FAILURE/);
 assert.equal(queries,1);ok('transaction failure propagates without another pool or retry');
 queries=0;
 await assert.rejects(native.PayrollJournalService.postAccrualJournal({},{companyId:1,totalOtherDeductions:1},fake),/OTHER_DEDUCTION_MAPPING_REQUIRED/);
 assert.equal(queries,0);ok('nonzero other deduction without explicit mapping rejected before SQL');
 await assert.rejects(native.PayrollJournalService.postAccrualJournal({otherDeductionPayableAccountId:15},{companyId:1,totalOtherDeductions:-1},fake),/OTHER_DEDUCTION_MAPPING_REQUIRED/);
 assert.equal(queries,0);ok('negative other deduction rejected before SQL');

}finally{for(const [key,value] of Object.entries(original)){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
await assert.rejects(buildNativePayrollArtifact('relative-source'),/EXPLICIT_LEGACY_SOURCE_REQUIRED/);ok('unqualified source roots rejected');
const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'payroll-native-build-negative-'));
try{
 for(const rel of Object.keys(first.manifest.sourceHashes)){
  const file=path.join(scratch,rel);fs.mkdirSync(path.dirname(file),{recursive:true});fs.copyFileSync(path.join(legacy,rel),file);
 }
 const target=path.join(scratch,'artifacts/api-server/src/lib/accounting.ts');
 fs.appendFileSync(target,'\n// altered synthetic source\n');
 await assert.rejects(buildNativePayrollArtifact(scratch),/NATIVE_SOURCE_HASH_MISMATCH/);ok('changed legacy source rejected before artifact creation');
 await assert.rejects(buildNativePayrollArtifact(scratch,'production'),/NATIVE_SOURCE_HASH_MISMATCH/);ok('frozen production profile still rejects changed legacy source');
 fs.unlinkSync(target);fs.symlinkSync(path.join(legacy,'artifacts/api-server/src/lib/accounting.ts'),target);
 await assert.rejects(buildNativePayrollArtifact(scratch),/NATIVE_SOURCE_FILE_REJECTED/);ok('source-file symlink rejected before copying');
 await assert.rejects(buildNativePayrollArtifact(scratch,'production'),/NATIVE_SOURCE_FILE_REJECTED/);ok('frozen production profile still rejects source-file symlinks');

 // Mutate only an isolated copy. The production builder must reject each
 // stale/tampered release input before bundling; never alter the worktree.
 const mirror=path.join(scratch,'release-input-negative');
 const copy=rel=>{
  const output=path.join(mirror,rel);fs.mkdirSync(path.dirname(output),{recursive:true});
  fs.copyFileSync(path.join(root,rel),output);
 };
 for(const rel of ['package.json','artifacts/api-server/package.json',
  'scripts/payroll-native-runtime/build-artifact.mjs','scripts/payroll-atomic-rehearsal/provenance.json',
  'lib/db/src/schema/companies.ts','pnpm-lock.yaml'])copy(rel);
 fs.cpSync(root+'/scripts/payroll-native-runtime/production-v1',mirror+'/scripts/payroll-native-runtime/production-v1',{recursive:true});
 for(const rel of ['node_modules','artifacts/api-server/node_modules'])
  fs.symlinkSync(path.join(root,rel),path.join(mirror,rel),'dir');
 const isolated=await import(pathToFileURL(mirror+'/scripts/payroll-native-runtime/build-artifact.mjs').href);
 for(const [rel,expected] of [
  ['scripts/payroll-native-runtime/production-v1/accounting-schema.ts',/NATIVE_PRODUCTION_FROZEN_INPUT_MISMATCH/],
  ['scripts/payroll-native-runtime/production-v1/legacy-transaction-bound.patch',/NATIVE_PRODUCTION_FROZEN_INPUT_MISMATCH/],
  ['lib/db/src/schema/companies.ts',/NATIVE_PRODUCTION_CANONICAL_INPUT_MISMATCH/],
  ['pnpm-lock.yaml',/NATIVE_PRODUCTION_CANONICAL_INPUT_MISMATCH/],
 ]){
  const file=path.join(mirror,rel),bytes=fs.readFileSync(file);
  fs.appendFileSync(file,'\n');
  await assert.rejects(isolated.buildNativePayrollArtifact(legacy,'production'),expected);
  fs.writeFileSync(file,bytes);
  ok('frozen production input drift rejected: '+rel);
 }
}finally{fs.rmSync(scratch,{recursive:true,force:true});}
console.log('FROZEN_PRODUCTION_BUILD_CHECKS_PASS','ARTIFACT_SHA256',production.manifest.sha256,'BYTES',production.bytes.length,'LIVE_DATABASE_USED',false);
console.log('NATIVE_PACKAGE_BUILD_CHECKS_PASS',passed,'ARTIFACT_SHA256',first.manifest.sha256,'BYTES',first.bytes.length,'LIVE_DATABASE_USED',false);
