import { createHash, randomUUID } from 'node:crypto';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader, readLimitedText } from '@x402/core/http';
import { getAddress, isAddress } from 'viem';

export const BRIEF_URL = 'https://www.blockchainiq.co/api/x402/v1/brief';
export const SAMPLE_URL = 'https://www.blockchainiq.co/api/x402/v1/sample';
export const BASE = 'eip155:8453';
export const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const MERCHANT = '0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e';
export const AMOUNT = '10000';
export const QUOTE_TTL_MS = 60_000;
const TREASURY = '0x5b5296A3a7bAc0F5F096F93b60C1c121f2e5c663';
const TX_HASH = /^0x[0-9a-f]{64}$/i;
const HEX_SIGNATURE = /^0x[0-9a-f]{130}$/i;
const sameAddress = (a,b) => typeof a === 'string' && isAddress(a,{strict:false}) && a.toLowerCase() === b.toLowerCase();
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const sha256 = value => createHash('sha256').update(value).digest('hex');

export class GuardError extends Error {
  constructor(code, message, info) { super(message); this.name = 'GuardError'; this.code = code; if (info) this.info = info; }
}
const fail = (code, message, info) => { throw new GuardError(code,message,info); };

function decodeHeader(response, name, decoder) {
  const raw = response.headers.get(name);
  if (!raw || raw.length > 65536 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) fail('HEADER_INVALID', 'Missing or malformed '+name);
  try { return decoder(raw); } catch { fail('HEADER_INVALID', 'Cannot decode '+name); }
}

function assertResponseOrigin(res, url) {
  if (res.redirected || (res.url && res.url !== url)) fail('ORIGIN_CHANGED','Redirect or mismatched response URL refused.');
}
async function get(fetchImpl, url, headers = {}) {
  const res = await fetchImpl(url, {
    method:'GET', redirect:'error', cache:'no-store', credentials:'omit', headers:{Accept:'application/json', ...headers},
    signal: AbortSignal.timeout(35_000),
  });
  assertResponseOrigin(res,url);
  return res;
}

// Only the pinned, one-cent EIP-3009 option is eligible. Unknown fields on
// the payable option are intentionally rejected: never opt in to a permit or
// a new signing method because the merchant or a model asked for it.
export function validateChallenge(challenge) {
  if (!object(challenge) || challenge.x402Version !== 2 || challenge.resource?.url !== BRIEF_URL || challenge.resource?.mimeType !== 'application/json' || !Array.isArray(challenge.accepts)) {
    fail('QUOTE_INVALID','Expected x402 v2 and exact JSON resource URL.');
  }
  const baseOptions = challenge.accepts.filter(v => object(v) && v.network === BASE);
  if (baseOptions.length !== 1) fail('QUOTE_AMBIGUOUS','Exactly one Base option must be advertised.');
  const r = baseOptions[0];
  if (r.scheme !== 'exact' || r.amount !== AMOUNT || !sameAddress(r.asset,USDC) || !sameAddress(r.payTo,MERCHANT) ||
      !Number.isInteger(r.maxTimeoutSeconds) || r.maxTimeoutSeconds < 1 || r.maxTimeoutSeconds > 300 ||
      !object(r.extra) || r.extra.name !== 'USD Coin' || r.extra.version !== '2' ||
      Object.keys(r.extra).some(k=>!['name','version','assetTransferMethod'].includes(k)) ||
      (r.extra.assetTransferMethod !== undefined && r.extra.assetTransferMethod !== 'eip3009')) {
    fail('POLICY_BLOCK','The chain, token, payee, price, scheme, TTL or signing method does not match the pinned policy.');
  }
  const allowed = ['scheme','network','amount','asset','payTo','maxTimeoutSeconds','extra'];
  if (Object.keys(r).some(k=>!allowed.includes(k))) fail('POLICY_BLOCK','Unreviewed payment option field.');
  // Preserve accepted merchant choice; do not forward any alternative rails.
  return Object.freeze({...r, extra:Object.freeze({...r.extra})});
}

async function openQuote(fetchImpl) {
  const received = await get(fetchImpl,BRIEF_URL);
  if (received.status !== 402) fail('QUOTE_STATUS','Expected unpaid HTTP 402; refusing to sign.');
  const challenge = decodeHeader(received,'payment-required',decodePaymentRequiredHeader);
  const accepted = validateChallenge(challenge);
  // Mirror the merchant resource and its passive Bazaar metadata as the
  // standard x402 client does. Neither is passed to the signer. No other
  // extension is executed, negotiated or forwarded.
  const resource = JSON.parse(JSON.stringify(challenge.resource));
  const extensions = object(challenge.extensions?.bazaar)
    ? {bazaar:JSON.parse(JSON.stringify(challenge.extensions.bazaar))} : undefined;
  const quote = Object.freeze({id:randomUUID(), resource:BRIEF_URL, method:'GET', network:BASE, asset:USDC, recipient:MERCHANT,
    amountAtomic:AMOUNT, amountUSDC:'0.01', validUntil:new Date(Date.now()+Math.min(QUOTE_TTL_MS,accepted.maxTimeoutSeconds*1000)).toISOString()});
  // We never need the 402 body; release it.
  await received.body?.cancel();
  return {quote, accepted, resource, extensions};
}

export async function quoteBrief({ fetchImpl = fetch } = {}) {
  return (await openQuote(fetchImpl)).quote;
}

async function parseJson(response) {
  if (!response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) fail('DATA_TYPE','Expected JSON response.');
  const raw = await readLimitedText(response,256*1024);
  try { return {raw,json:JSON.parse(raw)}; } catch { fail('DATA_TYPE','Invalid JSON response.'); }
}

export async function freeSample({ fetchImpl = fetch } = {}) {
  const response = await get(fetchImpl,SAMPLE_URL);
  if (!response.ok) fail('SAMPLE_UNAVAILABLE','Free sample unavailable: HTTP '+response.status);
  return (await parseJson(response)).json;
}

function evidenceBrief(json, raw, receipt) {
  if (!object(json) || json.source !== 'Blockchain IQ' || !object(json.data) || !Array.isArray(json.data.coins) ||
      !Array.isArray(json.data.events) || !Array.isArray(json.data.flags) || typeof json.data.asOf !== 'string' ||
      !Number.isFinite(Date.parse(json.data.asOf))) fail('DATA_SHAPE','Unexpected market brief response schema.');
  // Evidence, not advice. Distinguish source timestamp from retrieval;
  // never convert missing values to zero or fabricate a finding.
  const timestamp = Date.parse(json.data.asOf);
  return {
    source: json.source, sourceUrl:BRIEF_URL,
    sourceAsOf:json.data.asOf, fetchedAt:new Date().toISOString(),
    responseSha256:sha256(raw),
    ageSeconds:Math.floor((Date.now()-timestamp)/1000),
    qualityWarning:timestamp > Date.now()+60_000 ? 'source timestamp in future' :
      Date.now()-timestamp > 60*60_000 ? 'source snapshot over one hour old' : null,
    coinCount:json.data.coins.length,
    missingPriceSymbols:json.data.coins.filter(x=>!object(x)||typeof x.price!=='number'||!Number.isFinite(x.price))
      .map(x=>typeof x?.symbol ==='string'? x.symbol : '[unknown]'),
    scheduledEventCount:json.data.events.length,
    highImportanceEventCount:json.data.events.filter(x=>x?.importance===3).length,
    receipt,
    disclaimer:typeof json.disclaimer==='string'?json.disclaimer:'Market data, not investment advice.',
  };
}

function checkedSigner(signer, accepted, quote) {
  if (!signer || !isAddress(signer.address,{strict:false}) || typeof signer.signTypedData !== 'function') fail('SIGNER_REQUIRED','An isolated EVM signer is required.');
  if (sameAddress(signer.address,TREASURY)) fail('TREASURY_REFUSED','Do not use the main Agenda settlement wallet to pay.');
  let signed = false;
  const address = getAddress(signer.address);
  return {
    address,
    async signTypedData(args) {
      if (signed) fail('SIGNATURE_LIMIT','Only one signature is allowed.');
      if (Date.now()>=Date.parse(quote.validUntil)) fail('QUOTE_EXPIRED','Owner approval has expired.');
      const {domain,primaryType,message,types} = args;
      const now = BigInt(Math.floor(Date.now()/1000));
      if (primaryType !== 'TransferWithAuthorization' || domain?.name!=='USD Coin' || domain.version!=='2' ||
          domain.chainId!==8453 || !sameAddress(domain.verifyingContract,USDC) ||
          !sameAddress(message?.from,address) || !sameAddress(message.to,MERCHANT) ||
          message.value!==BigInt(AMOUNT) || message.validAfter!==0n ||
          typeof message.validBefore!=='bigint' || message.validBefore <= now || message.validBefore > now+BigInt(accepted.maxTimeoutSeconds) ||
          !TX_HASH.test(message.nonce ?? '') ||
          JSON.stringify(types?.TransferWithAuthorization) !== JSON.stringify([
            {name:'from',type:'address'},{name:'to',type:'address'},{name:'value',type:'uint256'},
            {name:'validAfter',type:'uint256'},{name:'validBefore',type:'uint256'},{name:'nonce',type:'bytes32'}])) {
        fail('SIGNATURE_POLICY','The SDK requested typed data outside the approved EIP-3009 transfer.');
      }
      signed = true;  // burn before invoking wallet, including if the wallet throws
      const sig = await signer.signTypedData(args);
      if (typeof sig!=='string'||!HEX_SIGNATURE.test(sig)) fail('SIGNATURE_INVALID','Expected 65-byte EOA signature.');
      return sig;
    }
  };
}

// One paid attempt per factory instance. The owner approval callback is
// supplied by trusted host code, never by a model; no user-controlled URL,
// amount, chain or recipient and no retries even after ambiguous settlement.
export function createOneShotBuyer({fetchImpl = fetch, signer, approve, authorize = async()=>true} = {}) {
  let consumed = false;
  return async function buyBrief() {
    if (consumed) fail('ATTEMPT_USED','This buyer is single-use. Reconcile before authorizing any new payment.');
    consumed = true; // race-safe, immediately, before awaiting anything
    if (typeof approve!=='function') fail('APPROVAL_REQUIRED','Trusted owner approval callback is required.');
    const {quote,accepted,resource,extensions} = await openQuote(fetchImpl);
    if (await approve(quote)!==true) fail('OWNER_DENIED','Owner did not approve the exact quote.');
    if (await authorize(quote)!==true) fail('AUTHORIZATION_DENIED','Additional authorization did not return ALLOW.');
    if (Date.now()>=Date.parse(quote.validUntil)) fail('QUOTE_EXPIRED','Owner approval has expired.');
    const limitedSigner = checkedSigner(signer,accepted,quote);
    let res;
    try {
      const {payload,x402Version} = await new ExactEvmScheme(limitedSigner).createPaymentPayload(2,accepted);
      const a = payload?.authorization;
      if (x402Version!==2 || !sameAddress(a?.from,limitedSigner.address) || !sameAddress(a?.to,MERCHANT) ||
          a?.value!==AMOUNT || !TX_HASH.test(a?.nonce ?? '') || !HEX_SIGNATURE.test(payload?.signature ?? '')) {
        fail('PAYLOAD_POLICY','Generated payment did not match the approved transfer.');
      }
      // A real EIP-3009 signature may already exist. Never retry even if the
      // request times out or settlement is ambiguous; the user reconciles.
      if (Date.now()>=Date.parse(quote.validUntil)) fail('QUOTE_EXPIRED','Approval expired while obtaining signature; not sending it.');
      const envelope = {x402Version,resource,accepted,payload,...(extensions?{extensions}:{})};
      res = await get(fetchImpl,BRIEF_URL,{'PAYMENT-SIGNATURE':encodePaymentSignatureHeader(envelope)});
    } catch(e) {
      // Do not expose underlying signing transport errors, which can contain
      // secrets or authorization. A failed network request can still settle.
      if (e instanceof GuardError) throw e;
      fail('PAYMENT_UNCERTAIN','Payment attempt stopped; do not retry. Check the payer wallet and merchant records.');
    }
    let settlement;
    try { settlement = decodeHeader(res,'payment-response',decodePaymentResponseHeader); }
    catch { fail('PAYMENT_UNCERTAIN','Missing or malformed settlement receipt; no retry. Reconcile with the payer wallet.',{status:res.status}); }
    const info = {status:res.status, transaction: TX_HASH.test(settlement?.transaction ?? '')? settlement.transaction : null,
      network:settlement?.network===BASE? BASE:null};
    if (res.status!==200 || settlement?.success!==true || settlement.network!==BASE || !info.transaction ||
        !sameAddress(settlement.payer,limitedSigner.address) || (settlement.amount!==undefined && settlement.amount!==AMOUNT)) {
      fail('PAYMENT_UNCERTAIN','Settlement did not match the expected payer/network/amount; no retry.',info);
    }
    const receipt = {transaction:info.transaction, network:BASE, payer:limitedSigner.address, amountAtomic:AMOUNT,
      amountUSDC:'0.01', recipient:MERCHANT, quoteId:quote.id, explorer:'https://basescan.org/tx/'+info.transaction,
      verification:'merchant x402 settlement receipt; confirm on chain'};
    try {
      const {raw,json} = await parseJson(res);
      return {receipt, evidence:evidenceBrief(json,raw,receipt), brief:json.data};
    } catch {
      fail('POST_PAYMENT_DATA_INVALID','A receipt was returned but data could not be validated; do not retry.',receipt);
    }
  };
}
