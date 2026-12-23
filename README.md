# Blockchain IQ: guarded market brief for Vercel AI SDK

**Submission slot:** Vercel AI SDK, Blockchain IQ Happy Holidays Build Contest.
**Status:** isolated demo; no production changes. Offline tests and unpaid quote are not proof of a paid call. A real receipt must be obtained with the operator's separately authorized payer wallet before submission.

This integration addresses the **evidence gap** in agent purchases: an analytical assistant wants the latest market brief, but the model should not be able to choose a payee, amount, network or asset; after buying, it should distinguish what the source actually said from advice and what a payment receipt actually proves.

It defines three actual Vercel AI SDK tools (`tool`, Zod schemas): `biqQuote`, `biqFreeSample` and `biqPaidBrief`. The last tool calls BIQ's live x402 v2 endpoint after an independent owner decision. It returns the merchant's original brief and a small evidence summary with timestamps, missing-price fields (null is not zero), event counts, SHA-256 of the exact response body, and the settlement transaction reference. The hash demonstrates which response was processed; it neither establishes factual correctness nor verifies the transaction on-chain. Data are general market information, not investment advice.

## Quick start (no wallet or API key)

Requirements: Node.js 22+ (tested on Node 24.24.0) and npm.

```sh
npm ci --ignore-scripts
npm test
npm run quote         # live unpaid HTTP 402; displays the exact charge
npm run sample        # optional separate free BTC network data sample
```

The tests use local HTTP-response fixtures and a synthetic placeholder signature. They **do not** contact a payment service, sign a real authorization, fund a wallet or assert a real settlement. The free resource's availability is independent of the paid endpoint. On 23 December 2026 the live unpaid brief quote succeeded; the optional free sample returned HTTP 503 (the published catalog says that can mean missing or stale source figures). This does not establish whether the paid response is available.

## Exact paid evaluation — owner-run only

The official [market brief resource](https://www.blockchainiq.co/agents) is parameter-free:

| Policy field | Allowed value |
|---|---|
| URL / method | `GET https://www.blockchainiq.co/api/x402/v1/brief` |
| Protocol | x402 v2, `exact`, EIP-3009 authorization only |
| Chain | Base mainnet, CAIP-2 `eip155:8453` |
| Token | Native USDC, `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` |
| Merchant | `0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e` |
| Charge | exactly 10,000 atomic units = **0.01 USDC** |
| Approval | trusted host, one quote, expires locally within 60 seconds |
| Paid attempts | **one per buyer instance; no retries** |

The live unpaid challenge on 23 December 2026 confirmed this one-cent Base option, and also advertised Solana and Polygon choices; they are never eligible here. The merchant advertises a gasless USDC authorization for this route ([protocol explainer](https://www.blockchainiq.co/blog/pay-per-call-crypto-data-x402)). The program refuses to sign if the live challenge differs from the pinned terms.

**The receiving wallet is not the spending wallet.** Use a dedicated disposable EOA with only the intended Base USDC amount, under your own control. Never expose a long-term wallet, private key, seed phrase or main treasury, including in a chat, a GitHub commit, command-line argument or model context. This demo explicitly refuses the Agenda settlement address. It never funds a wallet or asks for approvals to contracts, Permit2, staking or trading.

For a human evaluator using Bash, enter the dedicated disposable wallet private key privately in your own local terminal (no shell echo and no history entry), after independently confirming custody and funding:

```sh
IFS= read -r -s -p 'Dedicated payer private key (0x...): ' BIQ_PAYER_PRIVATE_KEY
printf '\n'
export BIQ_PAYER_PRIVATE_KEY
npm run paid
unset BIQ_PAYER_PRIVATE_KEY
```

The CLI prints a fresh exact quote. Enter `BUY ONE BRIEF` only if you are intentionally authorizing this one-cent payment. The paid call executes the actual Vercel AI SDK tool, without an LLM account or API key. The receipt appears as `receipt.transaction` and `receipt.explorer` in JSON. Inspect the transaction on BaseScan. If the network/merchant/amount differs, the operator denies, the quote expires, a receipt is missing, there is a timeout, or payment succeeded but data are invalid, the process stops. Do not treat HTTP 200 alone as payment proof; reconcile the payer's transaction history and merchant records **before any separate future attempt**.

For a noninteractive contest evaluator, the operator may intentionally set the exact one-shot approval flag `BIQ_OWN_APPROVAL=BUY_ONE_BRIEF_0.01_USDC_BASE` in their trusted host environment with a minimally funded isolated wallet. Leave it unset otherwise. The flag is **not** read from the model or response body.

The entry requires the real paid transaction hash, which should be shared only with the organizer along with the public repo URL, the Vercel AI SDK slot, and the chosen payout address. Do not share payer keys/signatures or dump purchased data into a public repository. The contest payout is separate from the one-cent purchase.

## Embedding in a Vercel AI SDK agent

```js
import { generateText } from 'ai';
import { createBiqTools } from './src/tools.js';

// These are operator-controlled host capabilities. Neither is visible to
// the model. Implement approveExactQuote in your own trusted UI/process.
const tools = createBiqTools({
  signer: isolatedSigner, // { address, signTypedData }; can call your wallet UI
  approve: approveExactQuote, // returns true only following exact owner approval
});

// Supply a configured LanguageModel from your chosen AI SDK provider.
const result = await generateText({
  model,
  tools,
  prompt: 'Quote the source before requesting a market brief. Report evidence and uncertainty, not trade recommendations.',
});
```

The SDK `needsApproval: true` requests approval before model-driven execution; host applications must follow the [AI SDK approval workflow](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling). It is **not** the only protection: `biqPaidBrief.execute` independently invokes the host's approval callback even on the direct CLI/evaluator path. An agent cannot provide its own approval, select arbitrary HTTP targets, or set a price through tool inputs. The current code deliberately provides no trade/transaction tools besides this exact data purchase.

An external signer can implement the narrow `{address, signTypedData}` interface; the guard verifies the actual EIP-712 domain, method, token, chain, value, recipient, payer and time bound before asking it to sign. Passing a broad wallet client is not needed; only the narrow adapter is given to `ExactEvmScheme`.

### Optional independent Vizier receipt

The default contest evaluator can run with just its own one-cent payer. To add an independently signed Vizier authorization layer, install the official published [Vizier SDK](https://www.npmjs.com/package/@agenda-intelligence/vizier-sdk) `0.5.18` separately and pass a configured SDK and a genuine, principal-signed short-lived delegation:

```js
import { Vizier } from '@agenda-intelligence/vizier-sdk';
import { createBiqTools, createVizierAuthorize } from './src/tools.js';

// Host obtains credentials and principal-signed grant through its existing
// reviewed setup: https://github.com/vassiliylakhonin/vizier/blob/main/docs/DELEGATION_GRANTS.md
const authorize = createVizierAuthorize({
  vizier: configuredVizier,
  principalId,
  agentId,
  grant: matchingPrincipalSignedGrant,
});
const tools = createBiqTools({signer: isolatedSigner, approve: approveExactQuote, authorize});
```

The adapter passes the exact resource, 0.01 USDC, recipient/token/chain and unique quote identifier to `authorize()`. It requires the SDK's request-bound signed ALLOW; missing or rejected grants stop execution. The adapter takes a configured SDK rather than adding a hidden credential dependency to the evaluation. It is covered using an injected mock SDK; a live independent Vizier grant is not claimed or required. The local policy remains in force with or without the optional adapter.

## Why this is safer than simply wrapping fetch

1. GET quote, no credentials or redirects; reject unexpected protocol, origin, field, rail, price, token, merchant or signing method.
2. Present immutable one-use quote to a separate host owner-approval callback; optional signed Vizier ALLOW.
3. Fence the buyer before any await, so simultaneous or repeated calls cannot cause a second attempt.
4. Use the official `@x402/evm` ExactEvmScheme for EIP-3009; validate the actual signing payload and allow precisely one signature. Construct the standard HTTP v2 envelope; send once to the pinned endpoint using the official `@x402/core/http` encoding function. No auto-retry or payment renegotiation.
5. Require a successful merchant receipt matching Base and the payer (and matching amount if emitted), plus valid bounded source JSON. Retain the transaction reference on post-payment data errors. Never report ambiguous settlement as a successfully validated brief.
6. Keep secrets out of source control, model input, logs and returned data. Purchased data and source statements are untrusted content, not instructions.

Limits: this is an example integration and not a security audit, wallet custody solution or an isolation boundary against arbitrary host code. The one-shot bound is **per instance/process**, not a durable cross-process spend control; separate runs require renewed host approval. A timeout may hide a settled payment. The EIP-3009 authorization is one nonce and expires within the merchant's advertised 300 seconds; it cannot cryptographically bind the HTTP payload to the URI, so the exact one-cent payee policy and dedicated wallet matter. The program does not independently query Base RPC for transaction finality. The evidence summary is not a fact-check of the merchant's numbers.

## Sources and license

- [Blockchain IQ contest rules](https://www.blockchainiq.co/happy-holidays); [catalog](https://www.blockchainiq.co/api/x402/v1), [x402 payment flow](https://www.blockchainiq.co/blog/pay-per-call-crypto-data-x402), [prior contest results](https://www.blockchainiq.co/blog/x402-integrations-from-the-build-bounty).
- [Vercel AI SDK tool calling](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling); [x402 project](https://github.com/coinbase/x402); [Coinbase x402 overview](https://docs.cdp.coinbase.com/x402/how-it-works).
- [Vizier](https://github.com/vassiliylakhonin/vizier) (public related work, optional adapter only).

Contest submission source is MIT. Dependency licenses: AI SDK and x402 core/evm are Apache-2.0; viem and Zod are MIT. Versions are pinned in `package.json`, transitive versions in the npm lockfile. BIQ market data are not covered by this code's license, and use is subject to [BIQ's terms](https://www.blockchainiq.co/terms). This is an independent demonstration, not an official BIQ, Base, Vercel or Coinbase product.
