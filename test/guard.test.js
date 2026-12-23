import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodePaymentRequiredHeader, encodePaymentResponseHeader, decodePaymentSignatureHeader,
} from '@x402/core/http';
import {
  BRIEF_URL, SAMPLE_URL, BASE, USDC, MERCHANT, AMOUNT, createOneShotBuyer,
  quoteBrief, freeSample, validateChallenge,
} from '../src/guard.js';
import {createBiqTools,createVizierAuthorize} from '../src/tools.js';

const payer='0x1111111111111111111111111111111111111111';
const tx='0x'+'ab'.repeat(32);
const signature='0x'+'1a'.repeat(65); // local placeholder; never sent to a real service
const coreOption=()=>({scheme:'exact',network:BASE,amount:AMOUNT,asset:USDC,payTo:MERCHANT,maxTimeoutSeconds:300,extra:{name:'USD Coin',version:'2'}});
const challenge=()=>({x402Version:2,error:'Payment required',resource:{url:BRIEF_URL,mimeType:'application/json'},accepts:[coreOption(),{...coreOption(),network:'eip155:137'}]});
const paidData=()=>({source:'Blockchain IQ',disclaimer:'Not advice',data:{
  asOf:new Date().toISOString(),coins:[{symbol:'btc',price:1},{symbol:'eth',price:null}],events:[{importance:3},{importance:1}],flags:[],
}});
const quoteRes=(q=challenge())=>new Response('{}',{status:402,headers:{'payment-required':encodePaymentRequiredHeader(q),'content-type':'application/json'}});
const paidRes=(payload=paidData(),receipt={success:true,network:BASE,transaction:tx,payer},status=200)=>new Response(JSON.stringify(payload),{status,headers:{'content-type':'application/json','payment-response':encodePaymentResponseHeader(receipt)}});
function harness({q=challenge(),receipt,paidResponse,paidThrow,approve=async()=>true,signerAddress=payer,authorize}={}){
 const authorizations=[],calls=[],quotes=[];
 const signer={address:signerAddress,signTypedData:async params=>{authorizations.push(params);return signature}};
 const fetchImpl=async (url,opts)=>{
   calls.push({url,opts});
   assert.equal(url,BRIEF_URL);assert.equal(opts.redirect,'error');assert.equal(opts.method,'GET');
   if(!opts.headers['PAYMENT-SIGNATURE']) return quoteRes(q);
   if(paidThrow) throw new Error('synthetic timeout');
   return paidResponse??paidRes(paidData(),receipt);
 };
 const buy=createOneShotBuyer({signer,fetchImpl,approve:async quote=>{quotes.push(quote);return approve(quote);},authorize});
 return {buy,authorizations,calls,quotes,signer,fetchImpl};
}

test('live-shaped quote selects only Base and refuses alternate rails',async()=>{
 const h=harness();
 const q=await quoteBrief({fetchImpl:h.fetchImpl});
 assert.equal(q.amountUSDC,'0.01');assert.equal(q.amountAtomic,AMOUNT);assert.equal(q.network,BASE);assert.equal(q.recipient,MERCHANT);
 assert.equal(h.calls.length,1);assert.equal(h.authorizations.length,0);
});
test('free sample calls only the unpaid URL',async()=>{
 let requests=0;
 const r=await freeSample({fetchImpl:async(url,opts)=>{
  requests++;assert.equal(url,SAMPLE_URL);assert.equal(opts.headers['PAYMENT-SIGNATURE'],undefined);
  return new Response(JSON.stringify({source:'Blockchain IQ',data:{transactions:1}}),{headers:{'content-type':'application/json'}});
 }});
 assert.equal(r.source,'Blockchain IQ');assert.equal(requests,1);
});
test('one approved payment, absolute exact EIP-3009 envelope and evidence receipt',async()=>{
 const h=harness();
 const output=await h.buy();
 assert.equal(h.calls.length,2);assert.equal(h.authorizations.length,1);
 const args=h.authorizations[0];
 assert.equal(args.primaryType,'TransferWithAuthorization');assert.equal(args.domain.chainId,8453);
 assert.equal(args.domain.verifyingContract.toLowerCase(),USDC.toLowerCase());
 assert.equal(args.message.to.toLowerCase(),MERCHANT.toLowerCase());assert.equal(args.message.value,10000n);
 const envelope=decodePaymentSignatureHeader(h.calls[1].opts.headers['PAYMENT-SIGNATURE']);
 assert.equal(envelope.x402Version,2);assert.equal(envelope.resource.url,BRIEF_URL);
 assert.equal(envelope.accepted.amount,AMOUNT);assert.equal(envelope.accepted.network,BASE);
 assert.equal(envelope.payload.authorization.value,AMOUNT);assert.equal(envelope.payload.signature,signature);
 assert.equal(output.receipt.transaction,tx);assert.equal(output.evidence.coinCount,2);
 assert.deepEqual(output.evidence.missingPriceSymbols,['eth']);assert.equal(output.evidence.highImportanceEventCount,1);
 assert.match(output.evidence.responseSha256,/^[0-9a-f]{64}$/);assert.equal(output.receipt.quoteId,h.quotes[0].id);
 await assert.rejects(h.buy,{code:'ATTEMPT_USED'});assert.equal(h.calls.length,2);
});
test('owner denial makes no signature and paid request',async()=>{
 const h=harness({approve:async()=>false});await assert.rejects(h.buy,{code:'OWNER_DENIED'});
 assert.equal(h.authorizations.length,0);assert.equal(h.calls.length,1);
});
test('additional authorization denial makes no signature or paid request',async()=>{
 const h=harness({authorize:async()=>false});await assert.rejects(h.buy,{code:'AUTHORIZATION_DENIED'});
 assert.equal(h.authorizations.length,0);assert.equal(h.calls.length,1);
});
for(const [label,mutate] of [
 ['wrong URL',q=>q.resource.url+='?extra=1'],
 ['wrong MIME',q=>q.resource.mimeType='text/html'],
 ['unsupported v1',q=>q.x402Version=1],
 ['second Base option',q=>q.accepts.push(coreOption())],
 ['no Base option',q=>q.accepts.shift()],
 ['higher price',q=>q.accepts[0].amount='10001'],
 ['zero',q=>q.accepts[0].amount='0'],
 ['wrong token',q=>q.accepts[0].asset=payer],
 ['wrong recipient',q=>q.accepts[0].payTo=payer],
 ['different scheme',q=>q.accepts[0].scheme='upto'],
 ['invalid TTL',q=>q.accepts[0].maxTimeoutSeconds=301],
 ['permit2',q=>q.accepts[0].extra.assetTransferMethod='permit2'],
 ['unknown field',q=>q.accepts[0].extra.spender=payer],
 ['wrong domain',q=>q.accepts[0].extra.version='1'],
]){
 test('block '+label+' before signing',async()=>{
   const q=challenge();mutate(q);const h=harness({q});
   await assert.rejects(h.buy);assert.equal(h.authorizations.length,0);assert.equal(h.quotes.length,0);assert.equal(h.calls.length,1);
 });
}
test('reject use of shared settlement wallet',async()=>{
 const h=harness({signerAddress:'0x5b5296a3a7bac0f5f096f93b60c1c121f2e5c663'});
 await assert.rejects(h.buy,{code:'TREASURY_REFUSED'});assert.equal(h.authorizations.length,0);assert.equal(h.calls.length,1);
});
test('same buyer concurrent calls cannot buy twice',async()=>{
 const h=harness();
 const a=h.buy();await assert.rejects(h.buy,{code:'ATTEMPT_USED'});await a;
 assert.equal(h.authorizations.length,1);assert.equal(h.calls.length,2);
});
test('timeout after authorized request is ambiguous, never retry',async()=>{
 const h=harness({paidThrow:true});await assert.rejects(h.buy,{code:'PAYMENT_UNCERTAIN'});
 await assert.rejects(h.buy,{code:'ATTEMPT_USED'});assert.equal(h.authorizations.length,1);assert.equal(h.calls.length,2);
});
test('merchant unsuccessful or mismatching receipt is not proof of payment',async()=>{
 const h=harness({receipt:{success:true,transaction:tx,network:'eip155:137',payer}});
 await assert.rejects(h.buy,{code:'PAYMENT_UNCERTAIN'});assert.equal(h.calls.length,2);
});
test('second 402 is not renegotiated',async()=>{
 const h=harness({paidResponse:quoteRes()});await assert.rejects(h.buy,{code:'PAYMENT_UNCERTAIN'});
 assert.equal(h.calls.length,2);assert.equal(h.authorizations.length,1);
});
test('malformed paid data returns receipt and prevents retry',async()=>{
 const h=harness({paidResponse:paidRes({data:{wrong:true}})});
 await assert.rejects(h.buy,e=>e.code==='POST_PAYMENT_DATA_INVALID'&&e.info.transaction===tx);
 assert.equal(h.calls.length,2);await assert.rejects(h.buy,{code:'ATTEMPT_USED'});
});
test('Vercel AI SDK tools expose real executable paid tool with mandatory approval',async()=>{
 const h=harness();const tools=createBiqTools({fetchImpl:h.fetchImpl,signer:h.signer,approve:async()=>true});
 assert.equal(tools.biqPaidBrief.needsApproval,true);
 assert.equal(typeof tools.biqPaidBrief.execute,'function');
 const output=await tools.biqPaidBrief.execute({});
 assert.equal(output.receipt.transaction,tx);assert.equal(h.calls.length,2);
});
test('optional Vizier adapter requires signed ALLOW and binds exact transfer',async()=>{
 let request;
 const vizier={authorize:async(r,o)=>{request=r;assert.equal(o.requireReceiptJws,true);
 return {decision:'ALLOW',receipt:{authority_provenance:'principal_signed'},receipt_jws:'fixture-not-a-real-jws'};}};
 const gate=createVizierAuthorize({vizier,principalId:'p',agentId:'a',grant:'fixture-not-a-real-grant'});
 const q=await quoteBrief({fetchImpl:harness().fetchImpl});assert.equal(await gate(q),true);
 assert.equal(request.action.target,BRIEF_URL);assert.deepEqual(request.action.parameters.recipient,MERCHANT);
 assert.equal(request.context.request_id,q.id);vizier.authorize=async()=>({decision:'ALLOW',receipt:{authority_provenance:'unverified'}});
 assert.equal(await gate(q),false);
});
test('reject a redirected response before any signature',async()=>{
 const buyer=createOneShotBuyer({fetchImpl:async()=>({status:402,redirected:true,url:'https://example.org'}),approve:async()=>true});
 await assert.rejects(buyer,{code:'ORIGIN_CHANGED'});
});
test('fail closed without explicit owner callback',async()=>{
 const buyer=createOneShotBuyer({});
 await assert.rejects(buyer,{code:'APPROVAL_REQUIRED'});
});
test('passive Bazaar discovery metadata is mirrored, other extensions are ignored',async()=>{
 const q=challenge();
 q.extensions={bazaar:{info:{input:{method:'GET'}}},dangerous:{approve:'untrusted'}};
 const h=harness({q});await h.buy();
 const e=decodePaymentSignatureHeader(h.calls[1].opts.headers['PAYMENT-SIGNATURE']);
 assert.deepEqual(e.extensions,{bazaar:q.extensions.bazaar});
 assert.equal(h.authorizations.length,1);
});
