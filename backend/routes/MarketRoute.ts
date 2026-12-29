// Public market-data endpoints — no auth, these serve the same shared
// Gemini-sourced data to every visitor.

import { Router } from "express";
import { SYMBOLS, isSupported } from "../config/symbols";
import { getAllPrices } from "../services/priceFeed";
import { getDepth } from "../services/orderBook";
import { getSandboxQuote } from "../services/sandboxQuote";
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
router.get("/api/book/:symbol", marketLimiter, (req, res) => {
  const symbol = String(req.params.symbol).toUpperCase();
  if (!isSupported(symbol)) {
    res.status(400).json({ message: "Unknown or unsupported symbol" });
    return;
  }
  // sentAt lets the browser age the book by this server's clock, not its own.
  res.json({ symbol, ...getDepth(symbol, 10), sentAt: Date.now() });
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
    res.json({ symbol, timeframe, candles: cached.candles });
    return;
  }

  try {
    // Gemini returns newest-first; charts want ascending time.
    const candles = (await fetchCandles(symbol, timeframe)).slice().reverse();
    candleCache.set(key, { candles, fetchedAt: Date.now() });
    res.json({ symbol, timeframe, candles });
  } catch (err) {
    log.error("market.candles_failed", { symbol, timeframe, servedStale: Boolean(cached), err: err as Error });
    if (cached) {
      // Serve stale data over an error page.
      res.json({ symbol, timeframe, candles: cached.candles });
      return;
    }
    res.status(502).json({ message: "Could not fetch candle data — try again shortly" });
  }
});

export default router;
