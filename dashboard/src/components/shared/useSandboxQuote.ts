import { useEffect, useState } from "react";
import axios from "axios";

import { API_URL } from "../../config";

/** Best prices on the sandbox book, where orders fill. null: nobody on that side. */
export interface SandboxQuote {
  bid: number | null;
  ask: number | null;
}

const POLL_MS = 5_000;

const isSide = (value: unknown): value is number | null =>
  value === null || (typeof value === "number" && Number.isFinite(value) && value > 0);

/** undefined while loading, null when the sandbox prices can't be read. */
export function useSandboxQuote(symbol: string): SandboxQuote | null | undefined {
  const [state, setState] = useState<{ symbol: string; quote: SandboxQuote | null }>();

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      let quote: SandboxQuote | null = null;
      try {
        const { data } = await axios.get<SandboxQuote>(`${API_URL}/api/sandbox-quote/${symbol}`);
        if (isSide(data?.bid) && isSide(data?.ask)) quote = { bid: data.bid, ask: data.ask };
      } catch {
        // Fall through: an old price would be worse than none.
      }
      if (stopped) return;
      setState({ symbol, quote });
      timer = setTimeout(load, POLL_MS);
    };
    load();
    return () => { stopped = true; clearTimeout(timer); };
  }, [symbol]);

  return state?.symbol === symbol ? state.quote : undefined;
}

// Mirrors MARKET_IOC_SLIPPAGE in backend/services/orderEngine.ts. The server
// makes the real decision; this only warns before the click.
const MARKET_CAP = 0.01;

/** Why a market order can't fill at these prices, or null if it may. */
export function marketOrderWarning(
  quote: SandboxQuote | null | undefined,
  livePrice: number | undefined,
  isBuy: boolean,
  base: string,
): string | null {
  if (!quote) return null;
  const price = isBuy ? quote.ask : quote.bid;
  if (price === null) {
    return `Nobody is ${isBuy ? "selling" : "buying"} ${base} on the sandbox right now, so a market order won't fill. ` +
      "A limit order can wait for a match.";
  }
  if (!livePrice) return null;
  const outside = isBuy
    ? price > livePrice * (1 + MARKET_CAP)
    : price < livePrice * (1 - MARKET_CAP);
  return outside
    ? `The best sandbox ${isBuy ? "seller" : "buyer"} is more than 1% ${isBuy ? "above" : "below"} the live price, ` +
      "so a market order won't fill. Use a limit order to set your own price."
    : null;
}
