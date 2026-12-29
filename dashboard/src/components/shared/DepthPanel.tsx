import React, { useEffect, useState } from "react";
import axios from "axios";

import { API_URL } from "../../config";
import { num } from "./format";

// Top-of-book depth (bids/asks) streamed from Gemini's l2 feed via the
// backend. Renders nothing until the book has data, so a cold backend or
// dropped WebSocket never breaks the page.

type Level = [number, number]; // [price, qty]

interface BookResponse {
  symbol: string;
  bids: Level[];
  asks: Level[];
  updatedAt: number; // server clock, when the book last changed
  sentAt?: number; // server clock, when this reply was built
}

const POLL_MS = 2500;

const STALE_AFTER_MS = 30_000;

const fmtQty = (n: number) => num(n, 4);

/** Decimals needed to tell these prices apart: at least 2, at most 8. */
const decimalsFor = (prices: number[]) =>
  Math.max(2, ...prices.map((p) => (p.toFixed(8).split(".")[1] ?? "").replace(/0+$/, "").length));

/**
 * One side of the book.
 *
 * Module scope, not nested inside DepthPanel: a component declared in the
 * render body is a brand-new component TYPE on every render, so React
 * unmounts and rebuilds the entire subtree instead of updating it — measured
 * as fresh DOM nodes on each of the 2.5s polls.
 */
const Side = ({
  levels,
  kind,
  maxQty,
  decimals,
}: {
  levels: Level[];
  kind: "bid" | "ask";
  maxQty: number;
  decimals: number;
}) => (
  <div className="depth-side">
    <div className="depth-row depth-head">
      <span>Price</span>
      <span>Qty</span>
    </div>
    {levels.map(([price, qty]) => (
      <div className="depth-row" key={`${kind}-${price}`}>
        <span
          className="depth-bar"
          style={{ width: `${Math.min((qty / maxQty) * 100, 100)}%` }}
          data-kind={kind}
          aria-hidden="true"
        />
        <span className={kind === "bid" ? "depth-price up" : "depth-price down"}>
          {num(price, decimals)}
        </span>
        <span className="depth-qty">{fmtQty(qty)}</span>
      </div>
    ))}
  </div>
);

const DepthPanel = ({ symbol }: { symbol: string }) => {
  const [book, setBook] = useState<BookResponse | null>(null);
  // This browser's clock when the book as received would have been brand new.
  // Its age on arrival comes from the server's two timestamps, so a computer
  // whose clock is wrong doesn't see a live book reported as delayed.
  const [freshAsOf, setFreshAsOf] = useState(0);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    let cancelled = false;
    setBook(null);
    const load = () => {
      setNow(Date.now());
      axios
        .get<BookResponse>(`${API_URL}/api/book/${symbol}`)
        .then((res) => {
          if (cancelled) return;
          const { updatedAt, sentAt = Date.now() } = res.data;
          setBook(res.data);
          setFreshAsOf(updatedAt ? Date.now() - (sentAt - updatedAt) : 0);
          setNow(Date.now());
        })
        .catch(() => {
          // keep last book; panel stays hidden if we never got one
        });
    };
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [symbol]);

  if (!book || (book.bids.length === 0 && book.asks.length === 0)) return null;
  if (!freshAsOf || now - freshAsOf > STALE_AFTER_MS) {
    return <p role="status">Order book delayed. Waiting for fresh exchange data.</p>;
  }

  const bestBid = book.bids[0]?.[0];
  const bestAsk = book.asks[0]?.[0];
  const spread =
    bestBid !== undefined && bestAsk !== undefined ? bestAsk - bestBid : null;

  const decimals = decimalsFor([...book.bids, ...book.asks].map(([p]) => p));

  // Bar widths are relative to the largest resting qty on screen.
  const maxQty = Math.max(
    ...book.bids.map(([, q]) => q),
    ...book.asks.map(([, q]) => q),
    1e-9
  );

  return (
    <div className="panel depth-panel">
      <div className="depth-title-row">
        <p className="chart-label">Order book · live from Gemini</p>
        {spread !== null && (
          <p className="chart-label">
            Spread {num(spread, decimals)}
          </p>
        )}
      </div>
      <div className="depth-grid">
        <div>
          <p className="depth-side-label up">Bids</p>
          <Side levels={book.bids} kind="bid" maxQty={maxQty} decimals={decimals} />
        </div>
        <div>
          <p className="depth-side-label down">Asks</p>
          <Side levels={book.asks} kind="ask" maxQty={maxQty} decimals={decimals} />
        </div>
      </div>
    </div>
  );
};

export default DepthPanel;
