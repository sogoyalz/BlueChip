// Signed wrappers around Gemini's PRIVATE (authenticated) REST API.
// Docs: https://docs.gemini.com/rest-api/#private-api-invocation
//
// This client talks to Gemini's SANDBOX exchange only — a separate test
// account with fake funds, not production. It places real orders that
// really fill against a real matching engine, just not with real money.

import { alert } from "../util/logger";
import { createHmac } from "crypto";
import { envCredential, envInteger, sandboxBase } from "../config/runtime";

const PRIVATE_BASE = sandboxBase(process.env.GEMINI_PRIVATE_API_URL);

// Same bound as the public client. An order placement that never returns is
// worse than one that fails: the caller cannot tell whether it reached the
// exchange, and nothing else will reconcile it.
const REQUEST_TIMEOUT_MS = envInteger("GEMINI_TIMEOUT_MS", 8_000, 1, 60_000);

const API_KEY = envCredential("GEMINI_API_KEY");
const API_SECRET = envCredential("GEMINI_API_SECRET");

/**
 * What a refused key looks like, never the key itself. Gemini's keys start with
 * "account-" or "master-", so "other" usually means the wrong value was pasted,
 * such as the secret in the key's place.
 */
const keyKind = (): string => /^(account|master)-/.exec(API_KEY ?? "")?.[1] ?? "other";

export type GeminiOrderSide = "buy" | "sell";
export type GeminiOrderOption =
  | "maker-or-cancel"
  | "immediate-or-cancel"
  | "fill-or-kill";

export interface GeminiOrderResponse {
  order_id: string;
  client_order_id?: string;
  symbol: string;
  side: GeminiOrderSide;
  type: string;
  price: string;
  avg_execution_price: string;
  executed_amount: string;
  remaining_amount: string;
  is_live: boolean;
  is_cancelled: boolean;
  timestampms: number;
}

export interface GeminiBalance {
  currency: string;
  amount: string;
  available: string;
  availableForWithdrawal: string;
}

// Nonce must strictly increase per API key. The local counter also guards
// clock rollback; this assumes a single backend instance holds the key.
let lastNonce = 0;
function nextNonce(): number {
  const nonce = Math.max(Date.now(), lastNonce + 1);
  lastNonce = nonce;
  return nonce;
}

/**
 * The exchange cannot be reached ON OUR ACCOUNT: credentials are absent, or
 * Gemini rejected them. Distinct from a genuine failure because it is a known,
 * expected state — a fresh clone has no sandbox key — and the caller should
 * say "not configured", not "something went wrong".
 */
export class GeminiUnavailableError extends Error {
  constructor(readonly reason: "not_configured" | "rejected", message: string, readonly exchangeReason?: string) {
    super(message);
    this.name = "GeminiUnavailableError";
  }
}

/** Whether the exchange accepts this server's key, as of its last answer. */
export type ExchangeAccountStatus = "not_configured" | "unchecked" | "ok" | "rejected";
let accountStatus: ExchangeAccountStatus = API_KEY && API_SECRET ? "unchecked" : "not_configured";
export const exchangeAccountStatus = (): ExchangeAccountStatus => accountStatus;

/** Gemini's own reason codes that mean the key, signature or nonce is wrong. */
const CREDENTIAL_REASONS =
  /^(Invalid(Apikey|Signature|Nonce)|Missing(Apikey|Payload|Signature)Header|AuthenticationError)$/i;

/** The exchange answered, and it has no order under this client ID. */
export class GeminiOrderNotFoundError extends Error {
  constructor() {
    super("Client-ID lookup did not identify a unique order: none found");
    this.name = "GeminiOrderNotFoundError";
  }
}

/** Carries the HTTP status so the retry policy can tell a transient failure from a refusal. */
export class GeminiHttpError extends Error {
  constructor(readonly status: number, path: string, readonly reason?: string) {
    super(`Gemini ${path} responded ${status}`);
    this.name = "GeminiHttpError";
  }
}

/** One signed attempt. Every call mints a new nonce — Gemini rejects reuse. */
async function signedPost<T>(
  path: string,
  params: Record<string, unknown> = {}
): Promise<T> {
  if (!API_KEY || !API_SECRET) {
    throw new GeminiUnavailableError(
      "not_configured",
      "GEMINI_API_KEY / GEMINI_API_SECRET are not configured"
    );
  }

  const payload = { request: path, nonce: nextNonce(), ...params };
  const payloadBase64 = Buffer.from(JSON.stringify(payload)).toString(
    "base64"
  );
  const signature = createHmac("sha384", API_SECRET)
    .update(payloadBase64)
    .digest("hex");

  const res = await fetch(`${PRIVATE_BASE}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "text/plain",
      "Content-Length": "0",
      "X-GEMINI-APIKEY": API_KEY,
      "X-GEMINI-PAYLOAD": payloadBase64,
      "X-GEMINI-SIGNATURE": signature,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    // 401/403 is unambiguously our key. A 400 is NOT: Gemini answers a
    // malformed or unfillable ORDER with 400 too, so the reason field has to
    // decide. Treating every 400 as a credential problem would report an
    // insufficient-funds rejection as a misconfigured server.
    let reason = "";
    try {
      reason = String(((await res.json()) as { reason?: unknown }).reason ?? "");
    } catch {
      /* no JSON body — fall through to the generic error */
    }
    if (res.status === 401 || res.status === 403 || CREDENTIAL_REASONS.test(reason)) {
      // Without a working key nobody can trade or see a balance, and only a new
      // key fixes that. Said once, not on every request that then fails. A nonce
      // refusal is about timing, not the key.
      if (!/nonce/i.test(reason)) {
        if (accountStatus !== "rejected") alert("exchange.credentials_rejected", { status: res.status, reason, keyKind: keyKind() });
        accountStatus = "rejected";
      }
      throw new GeminiUnavailableError(
        "rejected",
        `Gemini rejected our credentials on ${path} (${res.status}${reason ? ` ${reason}` : ""})`,
        reason
      );
    }
    throw new GeminiHttpError(res.status, path, /^[A-Za-z0-9_]{1,64}$/.test(reason) ? reason : undefined);
  }
  accountStatus = "ok";
  return (await res.json()) as T;
}

const RETRY_DELAY_MS = 250;
// Requests are signed in order but travel on separate connections, so a later
// nonce can arrive first and make the exchange refuse the earlier one.
const MAX_NONCE_RETRIES = 3;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A signed request, optionally retried.
 *
 * `retries` is opt-in and deliberately stays at 0 for /v1/order/new and
 * /v1/order/cancel: repeating a write risks a second fill, and the idempotency
 * durable intent plus an UNKNOWN outcome is the recovery path instead. Reads carry
 * no such risk — a balance or order-status fetch that fails on a transient
 * blip currently surfaces to the user as a 500 for no good reason.
 *
 * Each attempt re-signs from scratch, because the nonce cannot be reused.
 *
 * InvalidNonce is the one refusal repeated for every call, writes included. The
 * exchange rejects it while authenticating, before looking at the order, so
 * nothing was placed and a fresh nonce cannot duplicate anything.
 *
 * A timeout is NOT retried, even on a read. /v1/balances backs /api/account
 * and /api/holdings and coalesces concurrent callers onto one request, so a
 * second 8-second attempt would hold every waiting caller for sixteen seconds
 * to chase a call that has already proven slow. Retrying is for failures that
 * come back fast — a 5xx, a refused connection — where the second attempt
 * costs almost nothing.
 */
async function geminiPrivatePost<T>(
  path: string,
  params: Record<string, unknown> = {},
  { retries = 0 }: { retries?: number } = {}
): Promise<T> {
  let lastErr: unknown;
  let nonceRetries = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      return await signedPost<T>(path, params);
    } catch (err) {
      lastErr = err;
      // Absent or rejected credentials will not be different in 250ms, and a
      // 4xx is a decision rather than a blip. Repeating either changes nothing
      // and burns a nonce.
      if (err instanceof GeminiUnavailableError) {
        if (err.exchangeReason !== "InvalidNonce" || nonceRetries >= MAX_NONCE_RETRIES) throw err;
        nonceRetries += 1;
        attempt -= 1; // does not use up the caller's own retries
        continue;
      }
      const status = err instanceof GeminiHttpError ? err.status : undefined;
      if (status !== undefined && status < 500) throw err;
      // See above: a retry must be cheap, and a second timeout is not.
      if ((err as Error)?.name === "TimeoutError") throw err;
      if (attempt >= retries) break;
      await sleep(RETRY_DELAY_MS);
    }
  }
  throw lastErr;
}

export interface PlaceGeminiOrderInput {
  symbol: string;
  amount: string;
  price: string;
  side: GeminiOrderSide;
  options?: GeminiOrderOption[];
  clientOrderId?: string; // idempotency key echoed to Gemini as client_order_id
}

export async function placeGeminiOrder(
  input: PlaceGeminiOrderInput
): Promise<GeminiOrderResponse> {
  return geminiPrivatePost<GeminiOrderResponse>("/v1/order/new", {
    symbol: input.symbol.toLowerCase(),
    amount: input.amount,
    price: input.price,
    side: input.side,
    type: "exchange limit",
    options: input.options ?? [],
    ...(input.clientOrderId ? { client_order_id: input.clientOrderId } : {}),
  });
}

export async function cancelGeminiOrder(
  orderId: string
): Promise<GeminiOrderResponse> {
  return geminiPrivatePost<GeminiOrderResponse>("/v1/order/cancel", {
    order_id: orderId,
  });
}

/**
 * Every order still live on the shared account's book, in ONE request.
 * Orders that have filled or been cancelled simply aren't in the response —
 * that absence is what tells orderSync which orders need an individual lookup.
 */
export async function getGeminiActiveOrders(): Promise<GeminiOrderResponse[]> {
  return geminiPrivatePost<GeminiOrderResponse[]>("/v1/orders", {}, { retries: 1 });
}

export async function getGeminiOrderStatus(
  orderId: string
): Promise<GeminiOrderResponse> {
  return geminiPrivatePost<GeminiOrderResponse>(
    "/v1/order/status",
    { order_id: orderId },
    { retries: 1 },
  );
}

export async function getGeminiOrderByClientId(clientOrderId: string): Promise<GeminiOrderResponse> {
  // The live sandbox returns an ARRAY for client-ID lookup, even though the
  // order-ID lookup returns one object. Never guess when there is no unique match.
  const response = await geminiPrivatePost<GeminiOrderResponse | GeminiOrderResponse[]>(
    "/v1/order/status", { client_order_id: clientOrderId }, { retries: 1 });
  if (!Array.isArray(response)) return response;
  if (response.length === 0) throw new GeminiOrderNotFoundError();
  const matches = response.filter(order => order && order.client_order_id === clientOrderId);
  if (matches.length !== 1) throw new Error("Client-ID lookup did not identify a unique order");
  return matches[0];
}

// Balances change only when an order fills, but /api/account and /api/holdings
// read them on every request. Cache for a few seconds and coalesce concurrent
// callers onto one in-flight request, so a burst of dashboard loads can't blow
// through Gemini's private-API rate budget. Env-overridable; 0 disables.
const BALANCES_TTL_MS = envInteger("GEMINI_BALANCES_TTL_MS", 3_000, 0, 60_000);
let balancesCache: { data: GeminiBalance[]; fetchedAt: number } | null = null;
let balancesInFlight: Promise<GeminiBalance[]> | null = null;
// Bumped by every invalidation. A fetch that was already in flight when the
// cache was cleared carries pre-fill balances, so it must not publish them as
// current — it compares the generation it started in before caching.
let balancesGeneration = 0;

export async function getGeminiBalances(): Promise<GeminiBalance[]> {
  if (balancesCache && Date.now() - balancesCache.fetchedAt < BALANCES_TTL_MS) {
    return balancesCache.data;
  }
  if (balancesInFlight) return balancesInFlight; // fold into the in-flight fetch
  const gen = balancesGeneration;
  const inFlight: Promise<GeminiBalance[]> = geminiPrivatePost<GeminiBalance[]>("/v1/balances", {}, { retries: 1 })
    .then((data) => {
      // Stale by the time it landed (a fill cleared the cache meanwhile) —
      // hand the data to this caller but don't cache it.
      if (gen === balancesGeneration) {
        balancesCache = { data, fetchedAt: Date.now() };
      }
      return data;
    })
    .finally(() => {
      // Only clear the slot if it's still ours; a newer fetch may have claimed it.
      if (balancesInFlight === inFlight) balancesInFlight = null;
    });
  balancesInFlight = inFlight;
  return inFlight;
}

/** Invalidate the cached balances (a fill changed them) — also used by tests. */
export function clearBalancesCache(): void {
  balancesGeneration += 1;
  balancesCache = null;
  balancesInFlight = null;
}
