import React, { useState, useEffect, useContext, useMemo } from "react";
import { useParams, useNavigate } from "react-router-dom";
import axios from "axios";
import { toast } from "react-toastify";

import GeneralContext from "./GeneralContext";
import { usePrices } from "./PricesContext";
import CandleChart from "./shared/CandleChart";
import DepthPanel from "./shared/DepthPanel";
import PnLValue from "./shared/PnLValue";
import Skeleton from "./shared/Skeleton";
import { Candle, CandleTimeframe } from "../types";
import { API_URL } from "../config";
import { pct, usd } from "./shared/format";

const TIMEFRAMES: { value: CandleTimeframe; label: string }[] = [
  { value: "15m", label: "15m" },
  { value: "1hr", label: "1H" },
  { value: "6hr", label: "6H" },
  { value: "1day", label: "1D" },
];


/** Candles drawn at once — five days of hourly bars, which is what the chart
 *  width can show without the wicks collapsing into each other. */
const VISIBLE_CANDLES = 120;

const MarketDetail = () => {
  const { symbol = "" } = useParams();
  const navigate = useNavigate();
  const { prices, symbols } = usePrices();
  const generalContext = useContext(GeneralContext);

  const [timeframe, setTimeframe] = useState<CandleTimeframe>("1hr");
  const [candles, setCandles] = useState<Candle[]>([]);
  const [loading, setLoading] = useState(true);
  const [chartError, setChartError] = useState(false);
  const [chartStale, setChartStale] = useState(false);

  // Sliced once per candle change rather than on every render: a fresh array
  // here would defeat the memo on CandleChart, since the prop identity is what
  // it compares.
  const visibleCandles = useMemo(
    () => candles.slice(-VISIBLE_CANDLES),
    [candles],
  );

  const pair = symbol.toUpperCase();
  const info = symbols.find((s) => s.symbol === pair);
  const tick = prices[pair];

  useEffect(() => {
    let cancelled = false;
    setCandles([]);
    setChartError(false);
    setChartStale(false);
    setLoading(true);
    const load = () => {
    axios
      .get<{ candles: Candle[]; stale?: boolean }>(`${API_URL}/api/candles/${pair}`, {
        params: { timeframe },
      })
      .then((res) => {
        if (!cancelled) { setCandles(res.data.candles); setChartError(false); setChartStale(res.data.stale === true); }
      })
      .catch((err) => {
        console.error("Failed to load candles:", err);
        if (!cancelled) { setChartError(true); toast.error("Could not load chart data.", { toastId: "chart" }); }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [pair, timeframe]);

  // Symbols are still loading, or the pair genuinely doesn't exist.
  if (symbols.length > 0 && !info) {
    return (
      <>
        <h1 className="title">Unknown market “{pair}”</h1>
        <button className="btn btn-grey" onClick={() => navigate("/")}>
          Back to dashboard
        </button>
      </>
    );
  }

  return (
    <>
      <div className="dash-header">
        <div>
          {/* h1, like every other route: this is the page's own heading, and
              the market page is reachable directly from the watchlist. */}
          <h1 className="dash-title">
            {info ? `${info.name} (${info.base}/USD)` : pair}
          </h1>
          <p className="dash-date">
            {tick ? (
              <>
                {usd(tick.price)}{" "}
                <PnLValue
                  text={tick.changePct24h === undefined ? "—" : `${pct(tick.changePct24h)} (24h)`}
                  showArrow
                />
              </>
            ) : (
              "Loading price…"
            )}
          </p>
        </div>
        <div>
          <button
            className="btn btn-red"
            onClick={() => generalContext.openTradeWindow(pair, "BUY")}
          >
            Buy
          </button>{" "}
          <button
            className="btn btn-outline"
            onClick={() => generalContext.openTradeWindow(pair, "SELL")}
          >
            Sell
          </button>
        </div>
      </div>

      <div className="panel chart-card">
        <div className="chart-head">
          <p className="chart-label">Price history · Gemini</p>
          <div className="range-tabs" role="tablist" aria-label="Timeframe">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf.value}
                role="tab"
                aria-selected={timeframe === tf.value}
                className={timeframe === tf.value ? "range-tab selected" : "range-tab"}
                onClick={() => setTimeframe(tf.value)}
              >
                {tf.label}
              </button>
            ))}
          </div>
        </div>
        <div className="chart-body candle-body">
          {loading ? (
            <Skeleton label="Loading chart…" />
          ) : chartError && candles.length === 0 ? <p role="status">Chart data unavailable. Retrying automatically.</p> : (
            <CandleChart candles={visibleCandles} label={info?.base ?? pair} />
          )}
        </div>
        {candles.length > 0 && (chartError || chartStale) && (
          <p role="status">This chart is out of date. Retrying automatically.</p>
        )}
      </div>

      <DepthPanel symbol={pair} />
    </>
  );
};

export default MarketDetail;
