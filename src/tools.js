import {tool} from 'ai';
import {z} from 'zod';
import {quoteBrief, freeSample, createOneShotBuyer, BRIEF_URL} from './guard.js';

const empty = z.object({}).strict();

/** Vercel AI SDK tool set. Host—not the model—supplies payment signer,
 * approval callback and optional additional authorization check. */
export function createBiqTools(options = {}) {
  const usePaidOnce = createOneShotBuyer(options);
  return {
    biqQuote: tool({
      description:'Read the exact Blockchain IQ one-cent Base USDC market-brief quote without signing or paying.',
      inputSchema:empty,
      execute:()=>quoteBrief(options),
    }),
    biqFreeSample: tool({
      description:'Fetch an unpaid Bitcoin activity sample. It is not the paid market briefing.',
      inputSchema:empty,
      execute:()=>freeSample(options),
    }),
    biqPaidBrief: tool({
      description:'Purchase one BIQ market brief only after independent owner approval; returns timestamped source data and a payment receipt, never trading advice.',
      inputSchema:empty,
      needsApproval:true,
      execute:()=>usePaidOnce(),
    }),
  };
}

/** Optional adapter for the published Vizier SDK. The caller provides an
 * already configured SDK client and genuine independent principal grant.
 * Only the SDK's request-bound, signed ALLOW is accepted. This does NOT
 * sign or obtain a grant and never replaces the separate local owner gate. */
export function createVizierAuthorize({vizier,principalId,agentId,grant}){
  if(!vizier||typeof vizier.authorize!=='function'||!principalId||!agentId||!grant) throw new TypeError('Configured Vizier SDK, IDs and signed grant required');
  return async quote=>{
    const decision=await vizier.authorize({
      agent:{id:agentId,owner:principalId},principal:{id:principalId},
      action:{type:'purchase',target:BRIEF_URL,parameters:{amount:0.01,currency:'USDC',network:quote.network,asset:quote.asset,recipient:quote.recipient,atomic_amount:quote.amountAtomic,quote_id:quote.id}},
      authority:{allowed_actions:['purchase'],constraints:{max_amount:0.01,currency:'USDC',allowed_targets:[BRIEF_URL]}},
      grant,context:{request_id:quote.id,timestamp:new Date().toISOString(),source:'rest'}
    },{requireReceiptJws:true});
    return decision.decision==='ALLOW'&&decision.receipt?.authority_provenance==='principal_signed'&&typeof decision.receipt_jws==='string';
  };
}
