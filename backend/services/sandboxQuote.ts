import { envInteger, sandboxBase } from "../config/runtime";

/** Best prices on the sandbox book, where orders fill. null: nobody on that side. */
export interface SandboxQuote { bid: number | null; ask: number | null }

const TTL_MS = 5_000;
const cache = new Map<string, { quote: SandboxQuote; expires: number }>();
const inFlight = new Map<string, Promise<SandboxQuote>>();

function best(side: unknown): number | null {
  if (!Array.isArray(side)) throw new Error("Sandbox book is malformed");
  if (side.length === 0) return null;
  const price = Number(side[0]?.price);
  if (!Number.isFinite(price) || price <= 0) throw new Error("Sandbox book is malformed");
  return price;
}

/** Shared by every open ticket. An expired quote is never served. */
export async function getSandboxQuote(symbol: string): Promise<SandboxQuote> {
  const cached = cache.get(symbol);
  if (cached && cached.expires > Date.now()) return cached.quote;
  const pending = inFlight.get(symbol);
  if (pending) return pending;
  const request = (async () => {
    const base = sandboxBase(process.env.GEMINI_PRIVATE_API_URL);
    const response = await fetch(`${base}/v1/book/${symbol.toLowerCase()}?limit_bids=1&limit_asks=1`, {
      signal: AbortSignal.timeout(envInteger("GEMINI_TIMEOUT_MS", 8_000, 1, 60_000)),
    });
    if (!response.ok) throw new Error(`Sandbox book returned ${response.status}`);
    const raw = await response.json() as { bids?: unknown; asks?: unknown } | null;
    const quote = { bid: best(raw?.bids), ask: best(raw?.asks) };
    cache.set(symbol, { quote, expires: Date.now() + TTL_MS });
    return quote;
  })();
  inFlight.set(symbol, request);
  try { return await request; } finally { inFlight.delete(symbol); }
}
