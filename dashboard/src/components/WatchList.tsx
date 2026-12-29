import React, { Suspense, lazy, useCallback, useMemo, useRef, useState, useContext } from "react";
import { useNavigate } from "react-router-dom";

import GeneralContext from "./GeneralContext";
import { usePrices } from "./PricesContext";

import { Tooltip, Grow } from "@mui/material";

import {
  BarChartOutlined,
  KeyboardArrowDown,
  KeyboardArrowUp,
  Star,
  StarBorder,
} from "@mui/icons-material";

import { SymbolInfo, TickerPrice } from "../types";
import PageBoundary from "./PageBoundary";
import { pct, price } from "./shared/format";
import { useWatchlist } from "./shared/useWatchlist";

type View = "all" | "saved";
const VIEW_KEY = "bluechip.watchlist-view";

// Storage can be blocked by the browser; the choice then lasts until a reload.
const readView = (): View => {
  try { return localStorage.getItem(VIEW_KEY) === "saved" ? "saved" : "all"; } catch { return "all"; }
};
const rememberView = (view: View) => {
  try { localStorage.setItem(VIEW_KEY, view); } catch { /* not essential */ }
};

// The charting library is about a third of the dashboard's code and prices don't
// need it, so the list appears first and the chart follows.
const DoughnutChart = lazy(() => import("./DoughnoutChart").then((m) => ({ default: m.DoughnutChart })));

// Brand ramp: accent reds first, then warm/neutral steps that stay legible on
// the dark surface; entries beyond the eight slots fold to a muted gray.
const CATEGORICAL = [
  "#e50914",
  "#ff5252",
  "#a1050d",
  "#ff8a80",
  "#d9d9d9",
  "#a0a0a0",
  "#666666",
  "#7a2e2e",
];
const sliceColor = (i: number) => (i < CATEGORICAL.length ? CATEGORICAL[i] : "#4a4a4a");


const WatchList = () => {
  const { prices, symbols } = usePrices();
  const [query, setQuery] = useState("");
  const [view, setView] = useState<View>(readView);
  const { saved, setInWatchlist } = useWatchlist();
  const savedTab = useRef<HTMLInputElement>(null);

  const chooseView = (next: View) => {
    setView(next);
    rememberView(next);
  };

  const toggle = useCallback((symbol: string, wanted: boolean) => {
    // The pressed star leaves the page with its row, which would drop a
    // keyboard user back at the top of it.
    if (view === "saved" && !wanted) savedTab.current?.focus({ preventScroll: true });
    void setInWatchlist(symbol, wanted);
  }, [view, setInWatchlist]);

  const listed = view === "saved" ? symbols.filter((s) => saved?.has(s.symbol)) : symbols;
  const q = query.trim().toUpperCase();
  const visible = listed.filter(
    (s) =>
      !q ||
      s.symbol.includes(q) ||
      s.base.includes(q) ||
      s.name.toUpperCase().includes(q)
  );

  // Doughnut compares each asset's 24h movement — raw prices would let BTC
  // dwarf every other slice.
  const movers = visible.filter((s) => prices[s.symbol]?.changePct24h !== undefined);

  // Chart.js decides whether to repaint by comparing the dataset it was given,
  // so a fresh object every render means a full redraw every render — and this
  // component re-renders on every SSE frame. The candlestick chart was fixed
  // this way after it was measured repainting 4,524 times a minute; the
  // doughnut was never given the same treatment.
  //
  // The key changes only when a slice would actually look different. Depending
  // on `prices` directly would defeat the memo, because every frame rewrites
  // updatedAt even when no price moved.
  const sliceKey = movers
    .map((s) => `${s.symbol}:${prices[s.symbol]?.changePct24h ?? ""}`)
    .join("|");

  const data = useMemo(
    () => ({
      labels: movers.map((s) => s.base),
      datasets: [
        {
          label: "24h move (%)",
          data: movers.map((s) => Math.abs(prices[s.symbol]?.changePct24h ?? 0)),
          backgroundColor: movers.map((_, i) => sliceColor(i)),
          // 2px surface-colored gap between slices (canvas can't resolve CSS
          // vars, so this mirrors --surface from index.css)
          borderColor: "#131316",
          borderWidth: 2,
        },
      ],
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sliceKey],
  );

  return (
    <div className="watchlist-container" id="markets" tabIndex={-1}>
      <div className="search-container">
        <input
          type="text"
          name="search"
          id="search"
          placeholder="Search e.g. BTC, ETH, SOL"
          className="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <span className="counts">
          {visible.length} / {listed.length}
        </span>
      </div>

      <fieldset className="watchlist-views">
        <legend className="sr-only">Coins to show</legend>
        <label>
          <input type="radio" name="watchlist-view" checked={view === "all"} onChange={() => chooseView("all")} />
          <span>All coins</span>
        </label>
        <label>
          <input ref={savedTab} type="radio" name="watchlist-view" checked={view === "saved"} onChange={() => chooseView("saved")} />
          <span>My watchlist</span>
        </label>
      </fieldset>

      <ul className="list">
        {visible.map((s) => (
          <WatchListItem
            info={s}
            tick={prices[s.symbol]}
            saved={saved ? saved.has(s.symbol) : null}
            onToggle={toggle}
            key={s.symbol}
          />
        ))}
      </ul>

      {view === "saved" && visible.length === 0 && (
        <p className="watchlist-empty">
          {!saved || symbols.length === 0
            ? "Loading your watchlist…"
            : listed.length === 0
              ? "No coins saved yet. Press the star next to a coin under All coins to add it."
              : "No coin in your watchlist matches that search."}
        </p>
      )}

      {visible.length > 0 && (
        <div className="watchlist-chart">
          <PageBoundary fallback={null}>
            <Suspense fallback={null}>
              <DoughnutChart data={data} />
            </Suspense>
          </PageBoundary>
        </div>
      )}
    </div>
  );
};

export default WatchList;

const WatchListItem = React.memo(({
  info,
  tick,
  saved,
  onToggle,
}: {
  info: SymbolInfo;
  tick?: TickerPrice;
  /** null while the saved list is still loading. */
  saved: boolean | null;
  onToggle: (symbol: string, wanted: boolean) => void;
}) => {
  // Three states, not two. With no tick we do not know the direction, and
  // `(undefined ?? 0) < 0` is false — which rendered a green up arrow beside
  // the "—" placeholder, asserting a rise we have no data for.
  const change = tick?.changePct24h;
  const known = typeof change === "number" && Number.isFinite(change);
  const isDown = known && change < 0;

  return (
    <li>
      <div className="item">
        <div className="item-symbol">
          {/* The name stays the same and aria-pressed carries the state. */}
          <button
            type="button"
            className="star"
            aria-label={`Save ${info.base} to my watchlist`}
            aria-pressed={saved === true}
            disabled={saved === null}
            onClick={() => onToggle(info.symbol, !saved)}
          >
            {saved ? <Star /> : <StarBorder />}
          </button>
          <div className="symbol-badge">{info.base.slice(0, 3)}</div>
          <p className="symbol-name">{info.base}</p>
        </div>
        <div className="item-info">
          <span className={known ? `percent ${isDown ? "down" : "up"}` : "percent"}>
            {pct(change)}
          </span>
          {known &&
            (isDown ? (
              <KeyboardArrowDown className="down" />
            ) : (
              <KeyboardArrowUp className="up" />
            ))}
          <span className="price">{tick ? price(tick.price) : "…"}</span>
        </div>
      </div>
      {/* Always rendered. Mounting these on mouseenter meant they never
          existed on a touch device (a tap fires no mouseenter) and could never
          be tabbed to. The hover reveal is now purely a fine-pointer refinement
          in CSS. */}
      <WatchListActions symbol={info.symbol} base={info.base} />
    </li>
  );
}, (previous, next) =>
  previous.info === next.info &&
  previous.saved === next.saved &&
  previous.onToggle === next.onToggle &&
  previous.tick?.price === next.tick?.price &&
  previous.tick?.changePct24h === next.tick?.changePct24h &&
  Boolean(previous.tick) === Boolean(next.tick)
);

const WatchListActions = ({ symbol, base }: { symbol: string; base: string }) => {
  const generalContext = useContext(GeneralContext);
  const navigate = useNavigate();

  return (
    <span className="actions">
      <span>
        <Tooltip
          title={`Buy ${base}`}
          placement="top"
          arrow
          slots={{ transition: Grow }}
        >
          <button
            className="buy"
            onClick={() => generalContext.openTradeWindow(symbol, "BUY")}
          >
            Buy
          </button>
        </Tooltip>
        <Tooltip
          title={`Sell ${base}`}
          placement="top"
          arrow
          slots={{ transition: Grow }}
        >
          <button
            className="sell"
            onClick={() => generalContext.openTradeWindow(symbol, "SELL")}
          >
            Sell
          </button>
        </Tooltip>
        <Tooltip
          title="Chart"
          placement="top"
          arrow
          slots={{ transition: Grow }}
        >
          <button
            className="action"
            aria-label={`${base} chart`}
            onClick={() => navigate(`/market/${symbol}`)}
          >
            <BarChartOutlined className="icon" />
          </button>
        </Tooltip>
      </span>
    </span>
  );
};
