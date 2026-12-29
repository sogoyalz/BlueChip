// Orders end to end through the REAL signed HTTP client, engine, reconciler and
// database, against a local matching engine. Expected figures are worked out by
// hand in the comments, not read back from the code under test.

import request from "supertest";
import mongoose from "mongoose";
import { connectTestDatabase } from "./support/mongo";
import { MongoMemoryServer } from "mongodb-memory-server";
import { ExchangeSimulator, units } from "./support/exchangeSimulator";

jest.setTimeout(60_000);

const SECRET = "simulator-secret";
const exchange = new ExchangeSimulator(SECRET);
const csrf = (r: request.Test) => r.set("X-Requested-With", "XMLHttpRequest");

let mongod: MongoMemoryServer;
let app: import("express").Express;
let OrdersModel: typeof import("../model/OrdersModel").OrdersModel;
let tick: typeof import("../services/orderSync").tick;
let setPrice: typeof import("../services/priceFeed").setPrice;
let clearBalancesCache: typeof import("../services/geminiPrivate").clearBalancesCache;
let getGeminiBalances: typeof import("../services/geminiPrivate").getGeminiBalances;
let cookieA: string, cookieB: string;

beforeAll(async () => {
  await exchange.start();
  Object.assign(process.env, {
    NODE_ENV: "test", TOKEN_KEY: "integration-only-key-that-is-long-enough-32ch",
    GEMINI_ALLOW_TEST_URL: "true", GEMINI_PRIVATE_API_URL: exchange.url,
    GEMINI_API_KEY: "simulator-key", GEMINI_API_SECRET: SECRET, GEMINI_BALANCES_TTL_MS: "0",
    MONITORING_WEBHOOK_URL: "", OPERATOR_USER_IDS: "",
    ORDER_RATE_MAX: "10000", GENERAL_RATE_MAX: "10000", AUTH_RATE_MAX: "10000",
  });
  // After the environment is set: the client reads its URL and key at import.
  ({ app } = require("../index"));
  ({ OrdersModel } = require("../model/OrdersModel"));
  ({ tick } = require("../services/orderSync"));
  ({ setPrice } = require("../services/priceFeed"));
  ({ clearBalancesCache, getGeminiBalances } = require("../services/geminiPrivate"));
  mongod = await MongoMemoryServer.create();
  await connectTestDatabase(mongod.getUri("lifecycle"));
  await OrdersModel.createIndexes();
  const signup = async (name: string) => {
    const res = await csrf(request(app).post("/signup")).send({ email: `${name}@example.com`, username: name, password: "simulator-password" });
    return res.headers["set-cookie"][0].split(";")[0];
  };
  cookieA = await signup("alice"); cookieB = await signup("bob");
});
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); await exchange.stop(); });
beforeEach(async () => {
  exchange.reset(); clearBalancesCache(); await OrdersModel.deleteMany({});
  setPrice("BTCUSD", { price: 100, source: "ws" });
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { jest.restoreAllMocks(); });

const place = (body: Record<string, unknown>, cookie = cookieA) =>
  csrf(request(app).post("/api/orders")).set("Cookie", cookie).send({ symbol: "BTCUSD", side: "BUY", type: "LIMIT", ...body });
const cancel = (id: string, cookie = cookieA) => csrf(request(app).post(`/api/orders/${id}/cancel`)).set("Cookie", cookie).send({});
const account = async () => (await request(app).get("/api/account").set("Cookie", cookieA)).body;
/** Let the reconciler look at everything now, including fresh PENDING rows. */
const reconcile = async () => {
  await OrdersModel.collection.updateMany({}, { $set: { nextCheckAt: new Date(0), createdAt: new Date(Date.now() - 60_000) } });
  await tick();
};

describe("execution against a known book (asks 100x1, 101x2, 102x3)", () => {
  test("buying 2 costs 201 at an average of 100.5", async () => {
    const res = await place({ type: "MARKET", qty: "2" });
    // 1 x 100 + 1 x 101 = 201; 201 / 2 = 100.5
    expect(res.status).toBe(201);
    expect(res.body.order).toMatchObject({ status: "FILLED", filledQty: 2, fillPrice: 100.5 });
    expect((await account()).balance).toBe(799); // 1000 - 201
  });

  test("a market order never pays past its 1% bound, and the remainder is not shown as filled", async () => {
    const res = await place({ type: "MARKET", qty: "5" });
    // Bound is 101, so 1 @ 100 + 2 @ 101 = 302 for 3; the 102 level is refused.
    expect(res.body.order).toMatchObject({ status: "CANCELLED", qty: 5, filledQty: 3 });
    expect(res.body.order.fillPrice).toBeCloseTo(302 / 3, 6);
    expect((await account()).balance).toBe(698);
  });

  test("a market order that finds no price inside the bound says why", async () => {
    exchange.asks = [[units("130"), units("5")]];
    const res = await place({ type: "MARKET", qty: "1" });
    expect(res.body.order.status).toBe("REJECTED");
    expect(res.body.order.reason).toMatch(/sandbox/i);
    expect(res.body.order.reason).toMatch(/1%/);
    expect((await account()).balance).toBe(1000);
  });

  test("a crossing limit fills what it can, rests the rest, and holds only the remainder", async () => {
    const res = await place({ qty: "5", limitPrice: "101" });
    expect(res.body.order).toMatchObject({ status: "PARTIALLY_FILLED", filledQty: 3 });
    // cash 1000 - 302 = 698; held 2 x 101 = 202; available 496
    expect(await account()).toMatchObject({ balance: 698, availableBalance: 496 });
    const done = await cancel(res.body.order._id);
    expect(done.body.order).toMatchObject({ status: "CANCELLED", filledQty: 3 });
    expect(await account()).toMatchObject({ balance: 698, availableBalance: 698 });
  });

  test("a $300 hold on $1000 leaves $700 to spend, and total cash unchanged", async () => {
    await place({ qty: "6", limitPrice: "50" });
    expect(await account()).toMatchObject({ balance: 1000, availableBalance: 700 });
  });

  test("a sell takes the best bid first and raises cash by the proceeds", async () => {
    const res = await place({ side: "SELL", qty: "4", limitPrice: "98" });
    // 3 x 99 + 1 x 98 = 395; 395 / 4 = 98.75
    expect(res.body.order).toMatchObject({ status: "FILLED", filledQty: 4, fillPrice: 98.75 });
    expect((await account()).balance).toBe(1395);
  });

  test("an unaffordable order is a refusal, not an unknown", async () => {
    const res = await place({ qty: "50", limitPrice: "90" });
    expect(res.status).toBe(502);
    expect(res.body.message).toMatch(/not enough available funds/i);
    expect((await OrdersModel.findOne({}))!.status).toBe("REJECTED");
  });
});

describe("lost, late and failed exchange replies", () => {
  test.each(["drop-after-accept", "drop-before-accept"] as const)("%s: 202, tracked, and never sent twice", async (kind) => {
    exchange.failNext("/v1/order/new", { kind });
    const body = { qty: "1", limitPrice: "100", clientOrderId: "one-intent" };
    const first = await place(body);
    expect(first.status).toBe(202);
    expect(first.body.order.status).toBe("UNKNOWN");
    const sent = exchange.submissions;
    for (let i = 0; i < 3; i++) expect((await place(body)).body.order._id).toBe(first.body.order._id);
    await reconcile();
    const stored = (await OrdersModel.findById(first.body.order._id))!;
    expect(exchange.submissions).toBe(sent);
    if (kind === "drop-after-accept") {
      expect(stored).toMatchObject({ status: "FILLED", filledQty: 1, fillPrice: 100 });
    } else {
      expect(stored.status).toBe("UNKNOWN");
      // "Not found" is what happened, so an operator must not read "lookup failed".
      expect(stored.lastReconciliationCode).toBe("not_found");
    }
  });

  test.each([
    ["an exchange 5xx", { kind: "status", status: 503 }],
    ["an HTML error page", { kind: "raw", body: "<html>bad gateway</html>" }],
    ["a null body", { kind: "raw", body: "null" }],
    ["missing amounts", { kind: "raw", body: '{"order_id":"1","is_live":false,"is_cancelled":false}' }],
  ] as const)("%s is unknown, not failed and not filled", async (_name, fault) => {
    exchange.failNext("/v1/order/new", fault);
    const res = await place({ qty: "1", limitPrice: "100" });
    expect(res.status).toBe(202);
    expect(res.body.order.status).toBe("UNKNOWN");
  });

  test("an outage during reconciliation changes nothing, and recovery picks up later fills", async () => {
    const order = (await place({ qty: "2", limitPrice: "90" })).body.order;
    exchange.failNext("/v1/orders", { kind: "status", status: 503 });
    exchange.failNext("/v1/orders", { kind: "status", status: 503 });
    await reconcile();
    expect((await OrdersModel.findById(order._id))!.status).toBe("OPEN");
    exchange.fillResting(exchange.orders[0].id, "0.5");
    await reconcile();
    expect(await OrdersModel.findById(order._id)).toMatchObject({ status: "PARTIALLY_FILLED", filledQty: 0.5 });
    exchange.fillResting(exchange.orders[0].id, "1.5");
    await reconcile(); await reconcile();
    const final = (await OrdersModel.findById(order._id))!;
    expect(final).toMatchObject({ status: "FILLED", filledQty: 2, fillPrice: 90 });
    // One event per change: repeated passes must not append duplicates.
    expect(final.recentEvents!.filter((e) => e.kind === "EXCHANGE_OBSERVED").map((e) => e.filledQty)).toEqual([0, 0.5, 2]);
  });
});

describe("duplicates and ownership", () => {
  test("20 concurrent submissions of one intent reach the exchange once", async () => {
    const all = await Promise.all(Array.from({ length: 20 }, () => place({ qty: "1", limitPrice: "90", clientOrderId: "same" })));
    expect(new Set(all.map((r) => r.body.order._id)).size).toBe(1);
    expect(exchange.submissions).toBe(1);
  });

  test("the same key is independent for two users, and neither can see or cancel the other's", async () => {
    const a = await place({ qty: "1", limitPrice: "90", clientOrderId: "shared" });
    const b = await place({ qty: "1", limitPrice: "90", clientOrderId: "shared" }, cookieB);
    expect(a.body.order._id).not.toBe(b.body.order._id);
    expect((await cancel(a.body.order._id, cookieB)).status).toBe(409);
    expect(exchange.calls).not.toContain("/v1/order/cancel");
    const listed = (await request(app).get("/api/orders").set("Cookie", cookieB)).body;
    expect(listed.map((o: { _id: string }) => o._id)).toEqual([b.body.order._id]);
  });
});

describe("signed requests that overtake one another in transit", () => {
  test("concurrent orders and balance reads all succeed", async () => {
    // The first request sent is the slowest to arrive, so nonces land reversed.
    let delay = 60;
    exchange.transit = () => { delay = Math.max(0, delay - 10); return delay; };
    const results = await Promise.all([
      ...Array.from({ length: 4 }, (_, i) => place({ qty: "1", limitPrice: "50", clientOrderId: `burst-${i}` })),
      getGeminiBalances(),
    ]);
    expect(results.slice(0, 4).map((r) => (r as request.Response).status)).toEqual([201, 201, 201, 201]);
    expect(exchange.submissions).toBe(4);
  });
});

describe("cancelling", () => {
  test("an unconfirmed cancel says so and leaves the order tracked", async () => {
    const order = (await place({ qty: "1", limitPrice: "90" })).body.order;
    exchange.failNext("/v1/order/cancel", { kind: "raw", body: "null" });
    const res = await cancel(order._id);
    expect(res.status).toBe(502);
    expect(res.body.message).toMatch(/not confirmed/i);
    expect((await OrdersModel.findById(order._id))!.status).toBe("OPEN");
  });

  test("a cancel whose reply is lost is reported as unconfirmed, then reconciled", async () => {
    const order = (await place({ qty: "1", limitPrice: "90" })).body.order;
    exchange.failNext("/v1/order/cancel", { kind: "drop-after-accept" });
    const res = await cancel(order._id);
    expect(res.status).toBe(502);
    expect(res.body.message).toMatch(/not confirmed/i);
    await reconcile();
    expect((await OrdersModel.findById(order._id))!.status).toBe("CANCELLED");
  });

  test("rejected credentials are reported as an exchange problem", async () => {
    const order = (await place({ qty: "1", limitPrice: "90" })).body.order;
    exchange.failNext("/v1/order/cancel", { kind: "status", status: 403 });
    const res = await cancel(order._id);
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("exchange_unavailable");
  });
});

describe("malformed requests get a 4xx, never a 500", () => {
  test.each(["/api/orders", "/signup", "/login"])("POST %s with no body", async (path) => {
    const res = await csrf(request(app).post(path)).set("Cookie", cookieA);
    expect(res.status).toBe(400);
  });

  test("invalid JSON is a JSON 400 without a stack trace", async () => {
    const res = await csrf(request(app).post("/login")).set("Content-Type", "application/json").send('{"email":');
    expect(res.status).toBe(400);
    expect(res.headers["content-type"]).toMatch(/json/);
    expect(JSON.stringify(res.body) + res.text).not.toMatch(/node_modules|at /);
  });

  test.each([0, -1, -0, "NaN", "Infinity", "-Infinity", "0x10", " ", "", "1e-20", "1e400", null, true, [1], { $gt: 0 }, "1,5", "0.000000001"])(
    "quantity %p is refused before the exchange is contacted", async (qty) => {
      const res = await place({ qty, limitPrice: "90" });
      expect(res.status).toBe(400);
      expect(exchange.submissions).toBe(0);
    });

  test("scientific notation keeps its exact value", async () => {
    const res = await place({ qty: "1e-2", limitPrice: "9e1" });
    expect(res.status).toBe(201);
    expect(await OrdersModel.findById(res.body.order._id)).toMatchObject({ submittedAmount: "0.01", submittedPrice: "90" });
  });
});

describe("price streams", () => {
  test("a stream over the per-IP limit gets a 429, not a stream that ends at once", async () => {
    const { MAX_STREAMS_PER_IP, stopSseBroadcast } = require("../services/sse") as typeof import("../services/sse");
    const http = require("http") as typeof import("http");
    const server = http.createServer(app).listen(0, "::1");
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as import("net").AddressInfo;
    const open = () => new Promise<import("http").IncomingMessage>((resolve, reject) =>
      http.get({ host: "::1", port, path: "/api/stream" }, resolve).on("error", reject));
    try {
      for (let i = 0; i < MAX_STREAMS_PER_IP; i++) expect((await open()).statusCode).toBe(200);
      const refused = await open();
      expect(refused.statusCode).toBe(429);
      expect(refused.headers["content-type"]).toMatch(/json/);
    } finally {
      stopSseBroadcast();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
