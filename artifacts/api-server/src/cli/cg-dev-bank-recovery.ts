import {pool} from "@workspace/db";
import {recoverExistingDevBankSheet} from "../lib/bank-sheet-sync";
async function main(){
 const args=process.argv.slice(2);
 if(!(args.length===2&&args[0]==="--preview")&&!(args.length===3&&args[0]==="--apply"))throw new Error("Usage: --preview CONFIG_ID | --apply CONFIG_ID EXPECTED_MANIFEST_SHA256");
 const result=await recoverExistingDevBankSheet(Number(args[1]),args[0]==="--apply"?args[2]:undefined);
 console.log(JSON.stringify(result));
}
main().catch(error=>{console.error(error instanceof Error&&error.message.startsWith("CG_RECOVERY_")?error.message:"CG_RECOVERY_FAILED");process.exitCode=1;}).finally(()=>pool.end());
