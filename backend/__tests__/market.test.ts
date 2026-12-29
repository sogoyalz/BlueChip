/**
 * Public market-data route tests: symbols, prices, and the candle proxy
 * with its TTL cache.
 */
jest.mock("../model/UserModel", () => ({ UserModel: {} }));
jest.mock("../model/OrdersModel", () => ({ OrdersModel: {} }));
jest.mock("../services/geminiPrivate", () => ({ getGeminiBalances: jest.fn() }));
jest.mock("../services/gemini", () => ({
  ...jest.requireActual("../services/gemini"),
  fetchCandles: jest.fn(),
  fetchTickerV2: jest.fn(),
}));

import request from "supertest";
import { app } from "../index";
import { fetchCandles } from "../services/gemini";
import { setPrice, clearCache } from "../services/priceFeed";

const mockedFetchCandles = fetchCandles as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  clearCache();
});

describe("GET /api/symbols", () => {
  test("lists the curated symbols publicly", async () => {
    const res = await request(app).get("/api/symbols");
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);
    expect(res.body[0]).toHaveProperty("symbol");
    expect(res.body[0]).toHaveProperty("base");
    expect(res.body[0]).toHaveProperty("name");
  });
});

describe("GET /api/prices", () => {
  test("returns the shared price cache publicly", async () => {
    setPrice("BTCUSD", { price: 50000, changePct24h: 2.5 });
    const res = await request(app).get("/api/prices");
    expect(res.status).toBe(200);
    expect(res.body.prices.BTCUSD.price).toBe(50000);
    expect(res.body).toHaveProperty("updatedAt");
  });
});

describe("GET /api/book/:symbol", () => {
  test("rejects an unsupported symbol with 400", async () => {
    const res = await request(app).get("/api/book/AAPL");
    expect(res.status).toBe(400);
  });

  test("serves the top of the live book", async () => {
    const { applyChanges, clearBooks } = jest.requireActual("../services/orderBook");
    clearBooks();
    applyChanges("BTCUSD", [
      ["buy", "64000", "0.5"],
      ["sell", "64010", "0.7"],
    ]);
    const res = await request(app).get("/api/book/BTCUSD");
    expect(res.status).toBe(200);
    expect(res.body.symbol).toBe("BTCUSD");
    expect(res.body.bids).toEqual([[64000, 0.5]]);
    expect(res.body.asks).toEqual([[64010, 0.7]]);
  });
});

describe("GET /api/candles/:symbol", () => {
  const geminiCandles = [
    [3000, 11, 12, 10, 11.5, 100], // newest first, as Gemini sends
    [2000, 10, 11, 9, 11, 90],
    [1000, 9, 10, 8, 10, 80],
  ];

  test("rejects an unsupported symbol with 400", async () => {
    const res = await request(app).get("/api/candles/AAPL?timeframe=1hr");
    expect(res.status).toBe(400);
    expect(mockedFetchCandles).not.toHaveBeenCalled();
  });

  test("rejects a bad timeframe with 400", async () => {
    const res = await request(app).get("/api/candles/BTCUSD?timeframe=2weeks");
    expect(res.status).toBe(400);
    expect(mockedFetchCandles).not.toHaveBeenCalled();
  });

  test("proxies Gemini candles reversed to ascending time", async () => {
    mockedFetchCandles.mockResolvedValue(geminiCandles);
    const res = await request(app).get("/api/candles/BTCUSD?timeframe=1hr");
    expect(res.status).toBe(200);
    expect(res.body.symbol).toBe("BTCUSD");
    expect(res.body.candles.map((c: number[]) => c[0])).toEqual([1000, 2000, 3000]);
  });

  test("serves the second request from cache (no extra Gemini call)", async () => {
    mockedFetchCandles.mockResolvedValue(geminiCandles);
    await request(app).get("/api/candles/ETHUSD?timeframe=1hr");
    await request(app).get("/api/candles/ETHUSD?timeframe=1hr");
    expect(mockedFetchCandles).toHaveBeenCalledTimes(1);
  });

  test("serves stale cache when Gemini errors, 502 when nothing cached", async () => {
    mockedFetchCandles.mockResolvedValueOnce(geminiCandles);
    await request(app).get("/api/candles/SOLUSD?timeframe=1m");
    // Bust the short TTL by faking time forward
    const realNow = Date.now;
    Date.now = () => realNow() + 120_000;
    try {
      mockedFetchCandles.mockRejectedValue(new Error("gemini down"));
      const stale = await request(app).get("/api/candles/SOLUSD?timeframe=1m");
      expect(stale.status).toBe(200);
      expect(stale.body.candles.length).toBe(3);

      const cold = await request(app).get("/api/candles/DOGEUSD?timeframe=1m");
      expect(cold.status).toBe(502);
    } finally {
      Date.now = realNow;
    }
  });
});

describe("GET /api/sandbox-quote/:symbol", () => {
  const realFetch = global.fetch;
  const upstream = jest.fn();
  // Each test uses its own pair: quotes are cached for a few seconds.
  const book = (bids: unknown, asks: unknown) =>
    upstream.mockResolvedValue({ ok: true, status: 200, json: async () => ({ bids, asks }) });
  const level = (price: string) => [{ price, amount: "0.1" }];

  beforeEach(() => { upstream.mockReset(); global.fetch = upstream as unknown as typeof fetch; });
  afterEach(() => { global.fetch = realFetch; });

  test("returns the best sandbox prices, from the sandbox host", async () => {
    book(level("50318.0"), level("64590.92"));
    const res = await request(app).get("/api/sandbox-quote/btcusd");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ symbol: "BTCUSD", bid: 50318, ask: 64590.92 });
    expect(upstream.mock.calls[0][0]).toBe("https://api.sandbox.gemini.com/v1/book/btcusd?limit_bids=1&limit_asks=1");
  });

  test("an empty side is null, not zero", async () => {
    book(level("61.79"), []);
    const res = await request(app).get("/api/sandbox-quote/SOLUSD");
    expect(res.body).toEqual({ symbol: "SOLUSD", bid: 61.79, ask: null });
  });

  test("simultaneous and repeated requests share one upstream call", async () => {
    book(level("1535.35"), level("1553.4"));
    await Promise.all(Array.from({ length: 5 }, () => request(app).get("/api/sandbox-quote/ETHUSD")));
    await request(app).get("/api/sandbox-quote/ETHUSD");
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  test("an expired quote is not served when the sandbox stops answering", async () => {
    book(level("0.09416"), level("0.0947"));
    expect((await request(app).get("/api/sandbox-quote/DOGEUSD")).status).toBe(200);
    const now = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(now + 6_000);
    upstream.mockRejectedValue(new Error("timeout"));
    const res = await request(app).get("/api/sandbox-quote/DOGEUSD");
    clock.mockRestore();
    expect(res.status).toBe(502);
    expect(res.body.bid).toBeUndefined();
  });

  test.each([
    ["an error status", { ok: false, status: 503, json: async () => ({}) }],
    ["a null body", { ok: true, status: 200, json: async () => null }],
    ["a missing side", { ok: true, status: 200, json: async () => ({ bids: [] }) }],
    ["a bad price", { ok: true, status: 200, json: async () => ({ bids: level("0"), asks: [] }) }],
  ])("%s is a 502", async (_name, reply) => {
    upstream.mockResolvedValue(reply);
    expect((await request(app).get("/api/sandbox-quote/LTCUSD")).status).toBe(502);
  });

  test("rejects an unsupported symbol without calling the sandbox", async () => {
    expect((await request(app).get("/api/sandbox-quote/AAPL")).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe("market data limits", () => {
  test("polling the in-memory order book does not use up the exchange allowance", async () => {
    mockedFetchCandles.mockResolvedValue([[1, 1, 1, 1, 1, 1]]);
    for (let i = 0; i < 70; i++) {
      expect((await request(app).get("/api/book/BTCUSD")).status).toBe(200);
    }
    expect((await request(app).get("/api/candles/XRPUSD?timeframe=1day")).status).toBe(200);
  });
});

describe("candle fetching", () => {
  test("simultaneous requests for one chart share a single exchange call", async () => {
    mockedFetchCandles.mockImplementation(() => new Promise((r) => setTimeout(() => r([[1, 1, 1, 1, 1, 1]]), 50)));
    const all = await Promise.all(Array.from({ length: 5 }, () => request(app).get("/api/candles/LTCUSD?timeframe=1day")));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(mockedFetchCandles).toHaveBeenCalledTimes(1);
  });

  test("candles served because the exchange failed are marked as old", async () => {
    const now = jest.spyOn(Date, "now");
    const start = 1_800_000_000_000;
    try {
      now.mockReturnValue(start);
      mockedFetchCandles.mockResolvedValueOnce([[1, 1, 1, 1, 1, 1]]);
      const fresh = await request(app).get("/api/candles/LINKUSD?timeframe=1day");
      expect(fresh.body.stale).toBe(false);
      now.mockReturnValue(start + 3_600_000);
      mockedFetchCandles.mockRejectedValueOnce(new Error("down"));
      const old = await request(app).get("/api/candles/LINKUSD?timeframe=1day");
      expect(old.status).toBe(200);
      expect(old.body.stale).toBe(true);
    } finally { now.mockRestore(); }
  });
});
