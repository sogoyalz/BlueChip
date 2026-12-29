/**
 * Signed Gemini private-API client: header/signature shape, nonce
 * monotonicity, and the boot-time sandbox guard.
 */
const originalFetch = global.fetch;

beforeEach(() => {
  jest.resetModules();
  process.env.GEMINI_API_KEY = "test-key";
  process.env.GEMINI_API_SECRET = "test-secret";
  delete process.env.GEMINI_PRIVATE_API_URL;
});

afterEach(() => {
  global.fetch = originalFetch;
});

describe("client-ID status lookup", () => {
  const order = { order_id: "73798699170496038", client_order_id: "original-client", executed_amount: "0",
    remaining_amount: "0.00001", is_live: true, is_cancelled: false };
  test("normalizes the array returned by the live sandbox", async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => [order] });
    const { getGeminiOrderByClientId } = require("../services/geminiPrivate");
    expect(await getGeminiOrderByClientId("original-client")).toEqual(order);
  });
  test("selects only the matching client ID from an array", async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => [{ ...order, client_order_id: "different" }, order] });
    const { getGeminiOrderByClientId } = require("../services/geminiPrivate");
    expect(await getGeminiOrderByClientId("original-client")).toEqual(order);
  });
  test.each([{ response: [] }, { response: [order, order] }, { response: [{ ...order, client_order_id: "different" }] }])("refuses missing or ambiguous matches %p", async ({ response }) => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => response });
    const { getGeminiOrderByClientId } = require("../services/geminiPrivate");
    await expect(getGeminiOrderByClientId("original-client")).rejects.toThrow(/unique order/);
  });
});

describe("boot-time sandbox guard", () => {
  test("refuses to load if GEMINI_PRIVATE_API_URL is not sandbox", () => {
    process.env.GEMINI_PRIVATE_API_URL = "https://api.gemini.com";
    expect(() => require("../services/geminiPrivate")).toThrow(/sandbox/i);
  });

  test("loads fine with the default sandbox URL", () => {
    expect(() => require("../services/geminiPrivate")).not.toThrow();
  });

  test("loads fine with an explicit sandbox URL", () => {
    process.env.GEMINI_PRIVATE_API_URL = "https://api.sandbox.gemini.com";
    expect(() => require("../services/geminiPrivate")).not.toThrow();
  });
});

describe("signed requests", () => {
  test("sends X-GEMINI-* headers with a base64 payload and hex HMAC-SHA384 signature", async () => {
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ order_id: "1" }),
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    const { placeGeminiOrder } = require("../services/geminiPrivate");
    await placeGeminiOrder({
      symbol: "BTCUSD",
      amount: "0.1",
      price: "50000",
      side: "buy",
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, opts] = mockFetch.mock.calls[0];
    expect(url).toBe("https://api.sandbox.gemini.com/v1/order/new");
    expect(opts.method).toBe("POST");

    const headers = opts.headers as Record<string, string>;
    expect(headers["X-GEMINI-APIKEY"]).toBe("test-key");
    expect(headers["Content-Type"]).toBe("text/plain");

    const payloadJson = JSON.parse(
      Buffer.from(headers["X-GEMINI-PAYLOAD"], "base64").toString("utf8")
    );
    expect(payloadJson.request).toBe("/v1/order/new");
    expect(payloadJson.symbol).toBe("btcusd");
    expect(typeof payloadJson.nonce).toBe("number");

    expect(headers["X-GEMINI-SIGNATURE"]).toMatch(/^[0-9a-f]{96}$/);
  });

  test("nonce strictly increases across consecutive calls", async () => {
    const seen: number[] = [];
    global.fetch = jest.fn().mockImplementation(async (_url, opts) => {
      const headers = opts.headers as Record<string, string>;
      const payload = JSON.parse(
        Buffer.from(headers["X-GEMINI-PAYLOAD"], "base64").toString("utf8")
      );
      seen.push(payload.nonce);
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;

    // Use an uncached endpoint: getGeminiBalances() coalesces/caches, which
    // would (correctly) collapse repeat calls into one fetch. cancelGeminiOrder
    // hits the same signed geminiPrivatePost/nonce path without caching.
    const { cancelGeminiOrder } = require("../services/geminiPrivate");
    await cancelGeminiOrder("1");
    await cancelGeminiOrder("2");
    await cancelGeminiOrder("3");

    expect(seen[1]).toBeGreaterThan(seen[0]);
    expect(seen[2]).toBeGreaterThan(seen[1]);
  });

  test("throws on a non-ok response", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: false, status: 400 }) as unknown as typeof fetch;

    const { cancelGeminiOrder } = require("../services/geminiPrivate");
    await expect(cancelGeminiOrder("123")).rejects.toThrow(/responded 400/);
  });

  test("throws if API key/secret are missing", async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_SECRET;
    const { getGeminiBalances } = require("../services/geminiPrivate");
    await expect(getGeminiBalances()).rejects.toThrow(/not configured/);
  });
});

describe("balances cache invalidation", () => {
  const okJson = (body: unknown) => ({ ok: true, json: async () => body });
  const balances = [{ currency: "USD", amount: "100", available: "100", availableForWithdrawal: "100" }];

  test("zero TTL disables caching rather than falling back to the default", async () => {
    const previous = process.env.GEMINI_BALANCES_TTL_MS;
    process.env.GEMINI_BALANCES_TTL_MS = "0";
    try {
      const mockFetch = jest.fn().mockResolvedValue(okJson(balances));
      global.fetch = mockFetch as unknown as typeof fetch;
      const { getGeminiBalances } = require("../services/geminiPrivate");
      await getGeminiBalances(); await getGeminiBalances();
      expect(mockFetch).toHaveBeenCalledTimes(2);
    } finally {
      if (previous === undefined) delete process.env.GEMINI_BALANCES_TTL_MS;
      else process.env.GEMINI_BALANCES_TTL_MS = previous;
    }
  });

  test("serves a second read from cache when nothing invalidated it", async () => {
    const mockFetch = jest.fn().mockResolvedValue(okJson(balances));
    global.fetch = mockFetch as unknown as typeof fetch;

    const { getGeminiBalances } = require("../services/geminiPrivate");
    await getGeminiBalances();
    await getGeminiBalances();

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  test("a fetch that was in flight when the cache was cleared does not repopulate it", async () => {
    // Exactly the post-fill race: /v1/balances is already in flight when an
    // order fills and clears the cache. Its result is pre-fill, so caching it
    // would serve stale balances for the whole TTL right when they matter.
    const resolvers: Array<(v: unknown) => void> = [];
    const mockFetch = jest
      .fn()
      .mockImplementation(() => new Promise((resolve) => resolvers.push(resolve)));
    global.fetch = mockFetch as unknown as typeof fetch;

    const { getGeminiBalances, clearBalancesCache } = require("../services/geminiPrivate");

    const inFlight = getGeminiBalances();
    clearBalancesCache(); // a fill landed mid-fetch
    resolvers[0](okJson(balances));
    await inFlight;

    void getGeminiBalances();
    expect(mockFetch).toHaveBeenCalledTimes(2); // went back to Gemini, not the cache
  });
});

describe("request timeouts", () => {
  test("every signed request carries an abort signal", async () => {
    // fetch() has no default timeout. Without one, a hung connection holds the
    // handler open forever — and for an order placement the caller cannot tell
    // whether it reached the exchange.
    const mockFetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    global.fetch = mockFetch as unknown as typeof fetch;

    const { getGeminiBalances } = require("../services/geminiPrivate");
    await getGeminiBalances();

    const [, opts] = mockFetch.mock.calls[0];
    expect(opts.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("retry policy", () => {
  const okJson = (body: unknown) => ({ ok: true, json: async () => body });
  const fail = (status: number) => ({ ok: false, status, json: async () => ({}) });
  const balances = [
    { currency: "USD", amount: "100", available: "100", availableForWithdrawal: "100" },
  ];

  test("a read retries once past a 5xx and succeeds", async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(fail(503))
      .mockResolvedValueOnce(okJson(balances));
    global.fetch = mockFetch as unknown as typeof fetch;

    const { getGeminiBalances } = require("../services/geminiPrivate");
    await expect(getGeminiBalances()).resolves.toEqual(balances);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  test("a read retries once past a refused connection", async () => {
    const mockFetch = jest
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(okJson([{ order_id: "1" }]));
    global.fetch = mockFetch as unknown as typeof fetch;

    const { getGeminiActiveOrders } = require("../services/geminiPrivate");
    await expect(getGeminiActiveOrders()).resolves.toEqual([{ order_id: "1" }]);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  test("a read does NOT retry a timeout — the second attempt is not cheap", async () => {
    // /v1/balances coalesces concurrent callers, so retrying an 8s timeout
    // would hold every one of them for sixteen seconds.
    const mockFetch = jest
      .fn()
      .mockRejectedValue(
        Object.assign(new Error("timed out"), { name: "TimeoutError" }),
      );
    global.fetch = mockFetch as unknown as typeof fetch;

    const { getGeminiBalances } = require("../services/geminiPrivate");
    await expect(getGeminiBalances()).rejects.toThrow(/timed out/);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  test("a read gives up after one retry rather than hammering", async () => {
    const mockFetch = jest.fn().mockResolvedValue(fail(503));
    global.fetch = mockFetch as unknown as typeof fetch;

    const { getGeminiBalances } = require("../services/geminiPrivate");
    await expect(getGeminiBalances()).rejects.toThrow(/responded 503/);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  test("a read does NOT retry rejected credentials", async () => {
    // A bad API key will not be good again in 250ms. Gemini names the cause in
    // its reason field; the status alone cannot tell this from a bad order.
    const mockFetch = jest.fn().mockResolvedValue({
      ok: false, status: 400, json: async () => ({ reason: "InvalidSignature" }),
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    const { getGeminiBalances } = require("../services/geminiPrivate");
    await expect(getGeminiBalances()).rejects.toThrow(/rejected our credentials/);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  test("a read does NOT retry a 4xx — it is a decision, not a blip", async () => {
    const mockFetch = jest.fn().mockResolvedValue(fail(400));
    global.fetch = mockFetch as unknown as typeof fetch;

    const { getGeminiBalances } = require("../services/geminiPrivate");
    await expect(getGeminiBalances()).rejects.toThrow(/responded 400/);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  test("each attempt re-signs with a fresh nonce", async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce(fail(503))
      .mockResolvedValueOnce(okJson(balances));
    global.fetch = mockFetch as unknown as typeof fetch;

    const { getGeminiBalances } = require("../services/geminiPrivate");
    await getGeminiBalances();

    const nonceOf = (call: number) =>
      JSON.parse(
        Buffer.from(
          mockFetch.mock.calls[call][1].headers["X-GEMINI-PAYLOAD"],
          "base64",
        ).toString(),
      ).nonce;
    // Gemini rejects a reused nonce, so a retry that replayed the first
    // payload would fail for a second, more confusing reason.
    expect(nonceOf(1)).toBeGreaterThan(nonceOf(0));
    expect(mockFetch.mock.calls[1][1].headers["X-GEMINI-SIGNATURE"]).not.toBe(
      mockFetch.mock.calls[0][1].headers["X-GEMINI-SIGNATURE"],
    );
  });

  test("placing an order is NEVER retried — a repeat risks a second fill", async () => {
    const mockFetch = jest.fn().mockResolvedValue(fail(503));
    global.fetch = mockFetch as unknown as typeof fetch;

    const { placeGeminiOrder } = require("../services/geminiPrivate");
    await expect(
      placeGeminiOrder({ symbol: "btcusd", amount: "1", price: "100", side: "buy" }),
    ).rejects.toThrow(/responded 503/);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  test("cancelling an order is NEVER retried", async () => {
    const mockFetch = jest.fn().mockResolvedValue(fail(503));
    global.fetch = mockFetch as unknown as typeof fetch;

    const { cancelGeminiOrder } = require("../services/geminiPrivate");
    await expect(cancelGeminiOrder("123")).rejects.toThrow(/responded 503/);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe("whether the exchange accepts our key", () => {
  const reply = (status: number, body: object) => ({ ok: status < 400, status, json: async () => body });
  const load = (fetchMock: jest.Mock) => {
    global.fetch = fetchMock as unknown as typeof fetch;
    return require("../services/geminiPrivate") as typeof import("../services/geminiPrivate");
  };

  test("a refused key is reported once, not once per request, and clears when a request succeeds", async () => {
    const errors = jest.spyOn(console, "error").mockImplementation(() => {});
    const mock = jest.fn().mockResolvedValue(reply(400, { reason: "InvalidApiKey" }));
    const gemini = load(mock);
    expect(gemini.exchangeAccountStatus()).toBe("unchecked");
    await expect(gemini.getGeminiActiveOrders()).rejects.toThrow(/credentials/);
    await expect(gemini.getGeminiActiveOrders()).rejects.toThrow(/credentials/);
    expect(gemini.exchangeAccountStatus()).toBe("rejected");
    expect(errors.mock.calls.filter(([line]) => String(line).includes("exchange.credentials_rejected"))).toHaveLength(1);
    mock.mockResolvedValue(reply(200, []));
    await gemini.getGeminiActiveOrders();
    expect(gemini.exchangeAccountStatus()).toBe("ok");
    errors.mockRestore();
  });

  test("a pasted key is cleaned up, and a refusal describes it without revealing it", async () => {
    const errors = jest.spyOn(console, "error").mockImplementation(() => {});
    process.env.GEMINI_API_KEY = ' "account-abc123"\n';
    const mock = jest.fn().mockResolvedValue(reply(400, { reason: "InvalidApiKey" }));
    await expect(load(mock).getGeminiActiveOrders()).rejects.toThrow(/credentials/);
    expect(mock.mock.calls[0][1].headers["X-GEMINI-APIKEY"]).toBe("account-abc123");
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toMatch(/keyKind[^a-z]+account/);
    expect(logged).not.toContain("abc123");
    errors.mockRestore();
  });

  test("a refused order says nothing about the key", async () => {
    const gemini = load(jest.fn().mockResolvedValue(reply(406, { reason: "InsufficientFunds" })));
    await expect(gemini.getGeminiActiveOrders()).rejects.toThrow();
    expect(gemini.exchangeAccountStatus()).toBe("unchecked");
  });

  test("no key at all is its own state", () => {
    process.env.GEMINI_API_KEY = "";
    expect(load(jest.fn()).exchangeAccountStatus()).toBe("not_configured");
  });
});
