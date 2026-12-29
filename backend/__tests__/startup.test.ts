import request from "supertest";
import { app } from "../index";
import { connectWithRetry, isConfigurationError, setApiReady } from "../startup";

const dnsFailure = () => Object.assign(new Error("querySrv ENOTFOUND"), { code: "ENOTFOUND" });

beforeEach(() => { jest.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { setApiReady(true); jest.restoreAllMocks(); });

test("an unreachable database is retried with capped backoff until it connects", async () => {
  const delays: number[] = [];
  let calls = 0;
  const connect = async () => { if (++calls <= 7) throw dnsFailure(); };
  await expect(connectWithRetry(connect, { sleep: async (ms) => { delays.push(ms); } })).resolves.toBe(true);
  expect(calls).toBe(8);
  expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
});

test("a configuration error is not retried", async () => {
  const badAuth = Object.assign(new Error("bad auth"), { code: 8000 });
  const connect = jest.fn().mockRejectedValue(badAuth);
  await expect(connectWithRetry(connect)).rejects.toBe(badAuth);
  expect(connect).toHaveBeenCalledTimes(1);
  expect(isConfigurationError(Object.assign(new Error("x"), { name: "MongoParseError" }))).toBe(true);
  expect(isConfigurationError(dnsFailure())).toBe(false);
});

test("shutdown ends the retry loop", async () => {
  let stopping = false;
  const connect = jest.fn().mockRejectedValue(dnsFailure());
  const sleep = async () => { stopping = true; };
  await expect(connectWithRetry(connect, { sleep, shouldStop: () => stopping })).resolves.toBe(false);
  expect(connect).toHaveBeenCalledTimes(1);
});

test("until the database is ready the API answers 503 but stays live", async () => {
  setApiReady(false);
  const origin = "http://localhost:3000";
  const blocked = await request(app).get("/api/symbols").set("Origin", origin);
  expect(blocked.status).toBe(503);
  expect(blocked.headers["retry-after"]).toBe("30");
  expect(blocked.headers["access-control-allow-origin"]).toBe(origin);
  expect((await request(app).get("/healthz")).status).toBe(503);
  expect((await request(app).get("/livez")).status).toBe(200);
  const readiness = await request(app).get("/readyz");
  expect(readiness.status).toBe(503);
  expect(readiness.body.ready).toBe(false);
  expect(["not_configured", "unchecked"]).toContain(readiness.body.exchangeAccount);
  setApiReady(true);
  expect((await request(app).get("/api/symbols")).status).toBe(200);
});
