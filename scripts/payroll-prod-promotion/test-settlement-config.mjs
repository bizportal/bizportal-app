import assert from "node:assert/strict";
import { test } from "node:test";
import {
  readProdSettlementConfig, validateProdSettlementDsn,
  PROD_SETTLEMENT_PROJECT, PROD_SETTLEMENT_ROLE,
  PROD_SETTLEMENT_NATIVE_PIN, PROD_SETTLEMENT_ORIGIN,
} from "../../artifacts/api-server/src/routes/payroll-prod-settlement-config.ts";

// Every credential here is a synthetic string. This suite makes no network calls.
const valid = Object.freeze({
  APP_ENV: "production",
  PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED: "true",
  PAYROLL_PROD_ATOMIC_POSTING_ENABLED: "true",
  PAYROLL_SETTLEMENT_GCP_SECRET_NAME_PROD: "bizportal-payroll-settlement-prod",
  PAYROLL_PROD_ATOMIC_NATIVE_ARTIFACT_PATH: "/fixture/native-accrual.mjs",
  PAYROLL_PROD_ATOMIC_NATIVE_SHA256: PROD_SETTLEMENT_NATIVE_PIN,
  PAYROLL_PROD_ATOMIC_ALLOWED_ORIGIN: PROD_SETTLEMENT_ORIGIN,
});
const cfgError = /^PAYROLL_PROD_SETTLEMENT_CONFIG_REJECTED$/;
const dsnError = /^PAYROLL_PROD_SETTLEMENT_DSN_REJECTED$/;
const host = "db." + PROD_SETTLEMENT_PROJECT + ".supabase.co";
const pooler = "aws-0-ap-southeast-2.pooler.supabase.com";
const direct = "postgresql://" + PROD_SETTLEMENT_ROLE + ":fixture@" + host + ":5432/postgres?sslmode=verify-full";
const pooled = "postgresql://" + PROD_SETTLEMENT_ROLE + "." + PROD_SETTLEMENT_PROJECT + ":fixture@" + pooler + ":5432/postgres?sslmode=verify-full";

test("default off; unrelated DEV config does not enable PROD", () => {
  assert.equal(readProdSettlementConfig({}), null);
  assert.equal(readProdSettlementConfig({APP_ENV:"development",PAYROLL_DEV_ATOMIC_POSTING_ENABLED:"true"}),null);
  assert.equal(readProdSettlementConfig({...valid,PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED:"false",PAYROLL_PROD_ATOMIC_POSTING_ENABLED:"false"}),null);
});
test("valid staged config is frozen, contains no raw DSN or credentials", () => {
  const cfg = readProdSettlementConfig(valid);
  assert.deepEqual(cfg, {
    secretName:"bizportal-payroll-settlement-prod",
    allowedOrigin:PROD_SETTLEMENT_ORIGIN,
    artifactPath:"/fixture/native-accrual.mjs",
    expectedSha256:PROD_SETTLEMENT_NATIVE_PIN,
    role:PROD_SETTLEMENT_ROLE,
    projectRef:PROD_SETTLEMENT_PROJECT,
  });
  assert.ok(Object.isFrozen(cfg));
});
for (const [label,overrides] of [
  ["development environment",{APP_ENV:"development"}],
  ["missing environment",{APP_ENV:undefined}],
  ["partial mount",{PAYROLL_PROD_ATOMIC_POSTING_ENABLED:"false"}],
  ["partial posting",{PAYROLL_PROD_ATOMIC_ROUTE_MOUNT_ENABLED:undefined}],
  ["malformed flag",{PAYROLL_PROD_ATOMIC_POSTING_ENABLED:"TRUE"}],
  ["DEV mount enabled",{PAYROLL_DEV_ATOMIC_ROUTE_MOUNT_ENABLED:"true"}],
  ["DEV posting enabled",{PAYROLL_DEV_ATOMIC_POSTING_ENABLED:"true"}],
  ["raw PROD URL",{PAYROLL_SETTLEMENT_DATABASE_URL_PROD:direct}],
  ["DEV secret name",{PAYROLL_SETTLEMENT_GCP_SECRET_NAME_PROD:"bizportal-payroll-settlement-dev"}],
  ["shared application secret",{PAYROLL_SETTLEMENT_GCP_SECRET_NAME_PROD:"cst-super-app-production"}],
  ["wrong native hash",{PAYROLL_PROD_ATOMIC_NATIVE_SHA256:"0".repeat(64)}],
  ["missing native hash",{PAYROLL_PROD_ATOMIC_NATIVE_SHA256:undefined}],
  ["relative artifact",{PAYROLL_PROD_ATOMIC_NATIVE_ARTIFACT_PATH:"native-accrual.mjs"}],
  ["traversal",{PAYROLL_PROD_ATOMIC_NATIVE_ARTIFACT_PATH:"/tmp/../native-accrual.mjs"}],
  ["wrong artifact",{PAYROLL_PROD_ATOMIC_NATIVE_ARTIFACT_PATH:"/tmp/payload.mjs"}],
  ["DEV origin",{PAYROLL_PROD_ATOMIC_ALLOWED_ORIGIN:"https://dev-bizportal.cstlogistic.co.id"}],
  ["origin path",{PAYROLL_PROD_ATOMIC_ALLOWED_ORIGIN:PROD_SETTLEMENT_ORIGIN+"/"}],
  ["insecure origin",{PAYROLL_PROD_ATOMIC_ALLOWED_ORIGIN:"http://bizportal.cstlogistic.co.id"}],
]) {
  test("config rejects "+label, () => assert.throws(
    ()=>readProdSettlementConfig({...valid,...overrides}),{message:cfgError}));
}

test("DSN accepts only project-pinned direct and session pooler with verify-full",()=>{
  assert.equal(validateProdSettlementDsn(direct),undefined);
  assert.equal(validateProdSettlementDsn(pooled),undefined);
});
for (const [label,dsn] of [
  ["missing",undefined],["object",{}],["oversized","x".repeat(16385)],
  ["malformed","fixture secret text"],
  ["DEV direct",direct.replace(PROD_SETTLEMENT_PROJECT,"xssrfshdrtdfupgqwfdw")],
  ["DEV pooler",pooled.replace(PROD_SETTLEMENT_PROJECT,"xssrfshdrtdfupgqwfdw")],
  ["reader role",direct.replace(PROD_SETTLEMENT_ROLE,"bizportal_payroll_prod_login")],
  ["DEV role",direct.replace(PROD_SETTLEMENT_ROLE,"bizportal_payroll_settlement_dev")],
  ["postgres superuser",direct.replace(PROD_SETTLEMENT_ROLE,"postgres")],
  ["wrong host",direct.replace(host,"example.test")],
  ["wrong pooler region",pooled.replace("ap-southeast-2","us-east-1")],
  ["transaction pooler",pooled.replace(":5432",":6543")],
  ["pooler missing project",pooled.replace("."+PROD_SETTLEMENT_PROJECT+":fixture",":fixture")],
  ["direct unexpected suffix",direct.replace(PROD_SETTLEMENT_ROLE+":fixture",PROD_SETTLEMENT_ROLE+"."+PROD_SETTLEMENT_PROJECT+":fixture")],
  ["missing password",direct.replace(":fixture@","@")],
  ["missing TLS",direct.split("?")[0]],
  ["weak TLS",direct.replace("verify-full","require")],
  ["duplicate TLS",direct+"&sslmode=verify-full"],
  ["TLS override",direct+"&sslrootcert=/tmp/fixture"],
  ["query override",direct+"&options=-c%20role%3Dpostgres"],
  ["fragment",direct+"#fixture"],
  ["wrong database",direct.replace("/postgres?","/other?")],
  ["wrong protocol",direct.replace("postgresql:","https:")],
  ["trailing whitespace",direct+" "],
  ["encoded invalid login",direct.replace(PROD_SETTLEMENT_ROLE,"%ZZ")],
]) {
  test("DSN rejects "+label+" without leaking input",()=>assert.throws(
    ()=>validateProdSettlementDsn(dsn),{message:dsnError}));
}
