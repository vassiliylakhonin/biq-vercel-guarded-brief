import { createBiqTools } from './tools.js';
import { privateKeyToAccount } from 'viem/accounts';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

async function main() {
  const mode = process.argv[2];
  if (!['quote','sample','paid'].includes(mode)) throw new Error('Usage: npm run quote | npm run sample | npm run paid');
  if (mode !== 'paid') {
    const tools = createBiqTools();
    const result = await (mode==='quote'? tools.biqQuote:tools.biqFreeSample).execute({});
    console.log(JSON.stringify(result,null,2));
    return;
  }
  // The contest evaluator supplies their OWN ephemeral, minimally funded
  // EOA through a protected environment, never through this tool or a model.
  const key = process.env.BIQ_PAYER_PRIVATE_KEY;
  delete process.env.BIQ_PAYER_PRIVATE_KEY;
  if (!key || !/^0x[0-9a-f]{64}$/i.test(key)) throw new Error('Set BIQ_PAYER_PRIVATE_KEY locally for a dedicated disposable wallet; never use the settlement wallet.');
  const signer=privateKeyToAccount(key);
  const approve = async quote => {
    console.error('Exact one-time charge, no retries:');
    console.error(JSON.stringify(quote,null,2));
    if (process.env.BIQ_OWN_APPROVAL === 'BUY_ONE_BRIEF_0.01_USDC_BASE') return true;
    if (!stdin.isTTY) return false;
    const rl=createInterface({input:stdin,output:stdout});
    try {return (await rl.question('Type BUY ONE BRIEF to authorize 0.01 USDC exactly: '))==='BUY ONE BRIEF';}
    finally {rl.close();}
  };
  const tools=createBiqTools({signer,approve});
  // A direct evaluator run through the actual Vercel AI SDK tool.execute does
  // not require a model account. For model-driven calls, SDK approval and
  // the independent host callback both apply.
  const result=await tools.biqPaidBrief.execute({});
  console.log(JSON.stringify(result,null,2));
}
main().catch(err=>{
  // Only expose our bounded errors and validated transaction reference.
  const code=err?.name==='GuardError'?err.code:'EXECUTION_STOPPED';
  console.error(JSON.stringify({error:code,message:err?.name==='GuardError'?err.message:'Stopped. Check the selected command and prerequisites; no paid retry.',...(err?.name==='GuardError'&&err.info?{info:err.info}:{})}));
  process.exitCode=1;
});
