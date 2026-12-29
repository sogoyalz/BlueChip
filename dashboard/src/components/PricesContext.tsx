import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import axios from "axios";

import { API_URL } from "../config";
import { SymbolInfo, TickerPrice } from "../types";

// One shared feed of the backend's Gemini price cache drives every
// component (watchlist, top bar, trade modal, charts). Prices arrive over
// Server-Sent Events — streaming end to end: Gemini WebSocket -> backend
// cache -> SSE -> here. If the stream can't connect (old proxy, backend
// mid-restart), we quietly fall back to polling /api/prices.

const POLL_MS = 5000;
// If we haven't heard from the backend in this long, flag prices as stale.
const STALE_AFTER_MS = 15000;
// Prices older than this when sent are too old to trade on. Same limit as the
// backend's order check: quiet markets go many seconds without a trade, so
// anything tighter reports a healthy feed as delayed.
const MAX_PRICE_AGE_MS = 30_000;
// How often we re-check that. EventSource retries a dropped stream silently,
// so without a clock-based check the UI would keep showing frozen prices as
// live for as long as the backend stays down.
const STALE_CHECK_MS = 5000;

interface PricesPayload {
  prices: Record<string, TickerPrice>;
  updatedAt?: number; // server clock when the frame was built
}

/**
 * Are the prices themselves fresh — as distinct from "did a frame just arrive"?
 *
 * The backend broadcasts its whole price cache on a timer whether or not
 * anything changed, so during a Gemini outage frames keep landing on schedule
 * carrying frozen prices. Judging freshness by arrival would leave the pill
 * reading "Live" over minutes-old numbers, which is the one case it exists for.
 *
 * Both timestamps are the server's own, so the comparison carries no dependency
 * on the browser's clock agreeing with the backend's.
 */
export function isPayloadFresh(
  payload: PricesPayload,
  maxAgeMs: number = MAX_PRICE_AGE_MS
): boolean {
  const entries = Object.values(payload.prices ?? {});
  if (entries.length === 0) return false;
  const oldest = Math.min(...entries.map((e) => e.updatedAt ?? 0));
  if (!oldest) return false;
  const sentAt = payload.updatedAt ?? Math.max(...entries.map(e => e.updatedAt));
  return sentAt - oldest <= maxAgeMs;
}

interface PricesContextValue {
  prices: Record<string, TickerPrice>;
  symbols: SymbolInfo[];
  isStale: boolean;
}

const PricesContext = createContext<PricesContextValue>({
  prices: {},
  symbols: [],
  isStale: true,
});

export const usePrices = () => useContext(PricesContext);

export const PricesProvider = ({ children }: { children: React.ReactNode }) => {
  const [prices, setPrices] = useState<Record<string, TickerPrice>>({});
  const [symbols, setSymbols] = useState<SymbolInfo[]>([]);
  const [isStale, setIsStale] = useState(true);
  const lastSuccess = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let es: EventSource | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let streamGeneration = 0;

    // The list never changes while the page is open, but without it there is no
    // watchlist at all, so one failed request must not be the last.
    let symbolsTimer: ReturnType<typeof setTimeout> | undefined;
    const loadSymbols = () => {
      axios
        .get<SymbolInfo[]>(`${API_URL}/api/symbols`)
        .then((res) => {
          if (!cancelled) setSymbols(res.data);
        })
        .catch((err) => {
          console.error("Failed to load symbols:", err);
          if (!cancelled) symbolsTimer = setTimeout(loadSymbols, POLL_MS);
        });
    };
    loadSymbols();

    const apply = (payload: PricesPayload) => {
      if (cancelled) return;
      lastSuccess.current = Date.now();
      setPrices(payload.prices);
      // Freshness of the DATA, not of the delivery.
      setIsStale(!isPayloadFresh(payload));
    };

    const fetchPrices = () => {
      const generation = streamGeneration;
      axios
        .get<PricesPayload>(`${API_URL}/api/prices`)
        .then((res) => { if (generation === streamGeneration) apply(res.data); })
        .catch(() => {
          if (cancelled) return;
          if (Date.now() - lastSuccess.current > STALE_AFTER_MS) setIsStale(true);
        });
    };

    const startPolling = () => {
      if (pollTimer || cancelled) return;
      fetchPrices();
      pollTimer = setInterval(fetchPrices, POLL_MS);
    };

    // Prefer the SSE stream; EventSource reconnects on its own, but if the
    // stream errors before ever delivering data we fall back to polling.
    if (typeof EventSource !== "undefined") {
      try {
        es = new EventSource(`${API_URL}/api/stream`);
        es.addEventListener("prices", (e) => {
          try {
            const payload = JSON.parse((e as MessageEvent).data) as PricesPayload;
            if (!payload.prices || typeof payload.prices !== "object" || Array.isArray(payload.prices)) return;
            streamGeneration++;
            if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
            apply(payload);
          } catch {
            // malformed frame — ignore, next one is 2s away
          }
        });
        es.onerror = () => {
          // Keep polling while EventSource reconnects, even after a prior
          // successful frame. A recovered stream stops the fallback again.
          startPolling();
        };
      } catch {
        startPolling();
      }
    } else {
      startPolling();
    }

    const staleTimer = setInterval(() => {
      if (cancelled) return;
      if (Date.now() - lastSuccess.current > STALE_AFTER_MS) setIsStale(true);
    }, STALE_CHECK_MS);

    return () => {
      cancelled = true;
      es?.close();
      if (pollTimer) clearInterval(pollTimer);
      clearInterval(staleTimer);
      clearTimeout(symbolsTimer);
    };
  }, []);

  return (
    <PricesContext.Provider value={{ prices, symbols, isStale }}>
      {children}
    </PricesContext.Provider>
  );
};

export default PricesContext;
