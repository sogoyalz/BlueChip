// Public market-data endpoints — no auth, these serve the same shared
// Gemini-sourced data to every visitor.

import { Router } from "express";
import { SYMBOLS, isSupported } from "../config/symbols";
import { getAllPrices } from "../services/priceFeed";
import { getDepth } from "../services/orderBook";
import { getSandboxQuote } from "../services/sandboxQuote";
import { feedAliveAt } from "../services/geminiWs";
import { addClient, hasCapacity, removeClient } from "../services/sse";
import { marketLimiter } from "../middlewares/rateLimit";
import { log } from "../util/logger";
import {
  CANDLE_TIMEFRAMES,
  Candle,
  CandleTimeframe,
  fetchCandles,
} from "../services/gemini";

const router = Router();

router.get("/api/symbols", (_req, res) => {
  res.json(SYMBOLS);
});

router.get("/api/prices", (_req, res) => {
  res.json({ prices: getAllPrices(), updatedAt: Date.now() });
});

// Live price stream (Server-Sent Events). The dashboard prefers this and
// falls back to polling /api/prices if the stream can't connect.
router.get("/api/stream", (req, res) => {
  // Cap concurrent streams per IP so one client can't exhaust server sockets.
  // Answered before the stream opens: EventSource treats a 429 as final and the
  // dashboard polls instead, where an accepted-then-ended stream makes it
  // reconnect every few seconds for as long as the tab is open.
  if (!hasCapacity(req.ip)) {
    res.status(429).json({ message: "Too many open price streams" });
    return;
  }
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no", // don't let reverse proxies buffer the stream
  });
  res.flushHeaders();
  res.write("retry: 5000\n\n"); // EventSource reconnect hint
  req.on("close", () => removeClient(res));
  addClient(res, req.ip);
});

// Top of the live order book, maintained from Gemini's l2 WebSocket feed.
// Empty sides simply mean the WS hasn't (re)connected yet — the dashboard
// hides the panel rather than erroring.
// Served from memory, so only the app-wide limit applies: the tighter one is for
// routes that call the exchange, and polling this used up most of it.
router.get("/api/book/:symbol", (req, res) => {
  const symbol = String(req.params.symbol).toUpperCase();
  if (!isSupported(symbol)) {
    res.status(400).json({ message: "Unknown or unsupported symbol" });
    return;
  }
  // sentAt lets the browser age the book by this server's clock, not its own.
  // Changes arrive in order on one socket, so any later message (a heartbeat, or
  // another market's trade) confirms that a quiet book still stands.
  const depth = getDepth(symbol, 10);
  const updatedAt = depth.updatedAt && Math.max(depth.updatedAt, feedAliveAt());
  res.json({ symbol, ...depth, updatedAt, sentAt: Date.now() });
});

// Orders fill on Gemini's sandbox, whose prices can be far from the live market
// shown everywhere else. The order ticket shows these next to the live price.
router.get("/api/sandbox-quote/:symbol", marketLimiter, async (req, res) => {
  const symbol = String(req.params.symbol).toUpperCase();
  if (!isSupported(symbol)) {
    res.status(400).json({ message: "Unknown or unsupported symbol" });
    return;
  }
  try {
    res.json({ symbol, ...(await getSandboxQuote(symbol)) });
  } catch (err) {
    log.warn("market.sandbox_quote_failed", { symbol, err: err as Error });
    res.status(502).json({ message: "Sandbox prices are unavailable right now" });
  }
});

// Candle cache: short timeframes change often, long ones barely move —
// TTLs keep us polite to Gemini no matter how many visitors load charts.
const SHORT_TTL_MS = 60_000; // <= 30m candles
const LONG_TTL_MS = 300_000; // 1hr+ candles
const candleCache = new Map<string, { candles: Candle[]; fetchedAt: number }>();
const candlesInFlight = new Map<string, Promise<Candle[]>>();

/** Everyone waiting for the same expired chart shares one exchange call. */
function loadCandles(key: string, symbol: string, timeframe: CandleTimeframe): Promise<Candle[]> {
  let pending = candlesInFlight.get(key);
  if (!pending) {
    pending = fetchCandles(symbol, timeframe)
      .then((newestFirst) => {
        const candles = newestFirst.slice().reverse(); // charts want ascending time
        candleCache.set(key, { candles, fetchedAt: Date.now() });
        return candles;
      })
      .finally(() => candlesInFlight.delete(key));
    candlesInFlight.set(key, pending);
  }
  return pending;
}

router.get("/api/candles/:symbol", marketLimiter, async (req, res) => {
  const symbol = String(req.params.symbol).toUpperCase();
  const timeframe = String(req.query.timeframe || "1hr") as CandleTimeframe;

  if (!isSupported(symbol)) {
    res.status(400).json({ message: "Unknown or unsupported symbol" });
    return;
  }
  if (!CANDLE_TIMEFRAMES.includes(timeframe)) {
    res.status(400).json({ message: `timeframe must be one of ${CANDLE_TIMEFRAMES.join(", ")}` });
    return;
  }

  const key = `${symbol}:${timeframe}`;
  const ttl = ["1m", "5m", "15m", "30m"].includes(timeframe)
    ? SHORT_TTL_MS
    : LONG_TTL_MS;
  const cached = candleCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < ttl) {
    res.json({ symbol, timeframe, candles: cached.candles, stale: false });
    return;
  }

  try {
    res.json({ symbol, timeframe, candles: await loadCandles(key, symbol, timeframe), stale: false });
  } catch (err) {
    log.error("market.candles_failed", { symbol, timeframe, servedStale: Boolean(cached), err: err as Error });
    if (cached) {
      // Old data beats an error page, as long as it says it is old.
      res.json({ symbol, timeframe, candles: cached.candles, stale: true });
      return;
    }
    res.status(502).json({ message: "Could not fetch candle data — try again shortly" });
  }
});

export default router;
