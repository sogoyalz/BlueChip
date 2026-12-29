// Password recovery and the order export, over HTTP against a real MongoDB.

import request from "supertest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { connectTestDatabase } from "./support/mongo";
import type { IOrder } from "../schemas/OrdersSchema";

jest.setTimeout(60_000);

Object.assign(process.env, {
  NODE_ENV: "test", TOKEN_KEY: "integration-only-key-that-is-long-enough-32ch",
  GEMINI_API_KEY: "", GEMINI_API_SECRET: "", MONITORING_WEBHOOK_URL: "", OPERATOR_USER_IDS: "",
  ORDER_RATE_MAX: "10000", GENERAL_RATE_MAX: "10000", AUTH_RATE_MAX: "10000",
});

let mongod: MongoMemoryServer;
let app: import("express").Express;
let UserModel: typeof import("../model/UserModel").UserModel;
let OrdersModel: typeof import("../model/OrdersModel").OrdersModel;
let count = 0;

const OLD = "old-password-1", NEW = "new-password-2";
const post = (path: string, body: object, cookie = "") =>
  request(app).post(path).set("X-Requested-With", "XMLHttpRequest").set("Cookie", cookie).send(body);
const cookieOf = (res: request.Response) => res.headers["set-cookie"][0].split(";")[0];
const session = (cookie: string) => request(app).get("/api/session").set("Cookie", cookie);
async function newUser() {
  const email = `person${++count}@example.com`;
  const res = await post("/signup", { email, username: "person", password: OLD });
  return { email, id: res.body.user.id as string, cookie: cookieOf(res) };
}
const makeCode = async (cookie: string, password = OLD) =>
  (await post("/account/recovery-code", { password }, cookie)).body.code as string;

beforeAll(async () => {
  ({ app } = require("../index"));
  ({ UserModel } = require("../model/UserModel"));
  ({ OrdersModel } = require("../model/OrdersModel"));
  mongod = await MongoMemoryServer.create();
  await connectTestDatabase(mongod.getUri("recovery"));
});
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });

describe("recovery code", () => {
  test("is shown once and only its hash is stored", async () => {
    const { cookie, id } = await newUser();
    expect((await session(cookie)).body.hasRecoveryCode).toBe(false);
    const code = await makeCode(cookie);
    expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{6}-){3}[0-9A-HJKMNP-TV-Z]{6}$/);
    expect((await session(cookie)).body.hasRecoveryCode).toBe(true);
    const stored = JSON.stringify(await UserModel.collection.findOne({ _id: new mongoose.Types.ObjectId(id) }));
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(code.replace(/-/g, ""));
    // An ordinary lookup never loads the hash.
    expect((await UserModel.findById(id))!.recoveryCodeHash).toBeUndefined();
  });

  test("needs a session and the current password", async () => {
    const { cookie } = await newUser();
    expect((await post("/account/recovery-code", { password: OLD })).status).toBe(401);
    expect((await post("/account/recovery-code", { password: "wrong-password" }, cookie)).status).toBe(403);
    expect((await post("/account/recovery-code", { password: { $gt: "" } }, cookie)).status).toBe(400);
  });

  test("sets a new password, ends every session, and works once", async () => {
    const { email, cookie } = await newUser();
    const code = await makeCode(cookie);
    expect((await post("/reset-password", { email, code, newPassword: NEW })).status).toBe(200);
    expect((await session(cookie)).status).toBe(401);
    expect((await post("/login", { email, password: OLD })).status).toBe(401);
    expect((await post("/login", { email, password: NEW })).status).toBe(200);
    expect((await post("/reset-password", { email, code, newPassword: OLD })).status).toBe(400);
  });

  test("two resets at once with one code: exactly one succeeds", async () => {
    const { email, cookie } = await newUser();
    const code = await makeCode(cookie);
    const results = await Promise.all([NEW, "another-password-3"].map((newPassword) =>
      post("/reset-password", { email, code, newPassword })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
  });

  test("accepts lower case, spaces and look-alike letters", async () => {
    const { email, cookie } = await newUser();
    const code = await makeCode(cookie);
    const typed = code.toLowerCase().replace(/-/g, " ").replace(/0/g, "o").replace(/1/g, "l");
    expect((await post("/reset-password", { email, code: typed, newPassword: NEW })).status).toBe(200);
  });

  test("a new code replaces the old one", async () => {
    const { email, cookie } = await newUser();
    const first = await makeCode(cookie);
    await makeCode(cookie);
    expect((await post("/reset-password", { email, code: first, newPassword: NEW })).status).toBe(400);
  });

  test("answers the same for a wrong code, another user's code, no code and no account", async () => {
    const a = await newUser(), b = await newUser();
    const code = await makeCode(a.cookie);
    const answers = await Promise.all([
      { email: a.email, code: "AAAAAA-AAAAAA-AAAAAA-AAAAAA" },
      { email: b.email, code },
      { email: "nobody@example.com", code },
    ].map((body) => post("/reset-password", { ...body, newPassword: NEW })));
    for (const res of answers) {
      expect(res.status).toBe(400);
      expect(res.body.message).toBe("Email or recovery code is incorrect");
    }
  });

  test("refuses query operators and weak passwords", async () => {
    const { email, cookie } = await newUser();
    const code = await makeCode(cookie);
    expect((await post("/reset-password", { email: { $gt: "" }, code, newPassword: NEW })).status).toBe(400);
    expect((await post("/reset-password", { email, code: { $gt: "" }, newPassword: NEW })).status).toBe(400);
    expect((await post("/reset-password", { email, code, newPassword: "short" })).body.message).toMatch(/at least 8/);
    // None of that used the code up.
    expect((await post("/reset-password", { email, code, newPassword: NEW })).status).toBe(200);
  });
});

describe("changing the password", () => {
  test("keeps this session, ends the others, and drops the recovery code", async () => {
    const { email, cookie } = await newUser();
    const code = await makeCode(cookie);
    const res = await post("/account/password", { currentPassword: OLD, newPassword: NEW }, cookie);
    expect(res.status).toBe(200);
    expect((await session(cookie)).status).toBe(401);
    expect((await session(cookieOf(res))).body.hasRecoveryCode).toBe(false);
    expect((await post("/reset-password", { email, code, newPassword: OLD })).status).toBe(400);
    expect((await post("/login", { email, password: NEW })).status).toBe(200);
  });

  test("needs the current password", async () => {
    const { email, cookie } = await newUser();
    expect((await post("/account/password", { currentPassword: "wrong-password", newPassword: NEW }, cookie)).status).toBe(403);
    expect((await post("/login", { email, password: OLD })).status).toBe(200);
  });
});

describe("GET /api/orders/export.csv", () => {
  const order = (userId: string, over: Partial<IOrder> = {}) => ({
    userId, symbol: "BTCUSD", side: "BUY" as const, type: "LIMIT" as const, status: "OPEN" as const, qty: 1, limitPrice: 100,
    createdAt: new Date("2026-01-02T03:04:05Z"), ...over,
  });
  const csv = (cookie: string, query = "") => request(app).get(`/api/orders/export.csv${query}`).set("Cookie", cookie);

  test("holds only the caller's orders, newest first, in plain numbers", async () => {
    const me = await newUser(), other = await newUser();
    await OrdersModel.create([
      order(me.id, { status: "FILLED", qty: 1e-8, filledQty: 1e-8, fillPrice: 99.5, filledAt: new Date("2026-01-02T03:05:00Z") }),
      order(me.id, { symbol: "ETHUSD", createdAt: new Date("2026-01-03T00:00:00Z") }),
      order(other.id, { symbol: "SOLUSD" }),
    ]);
    const res = await csv(me.cookie);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.headers["content-disposition"]).toContain("bluechip-orders.csv");
    expect(res.headers["x-export-truncated"]).toBe("false");
    const lines = res.text.trimEnd().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('"ETHUSD"');
    expect(lines[2]).toContain('"2026-01-02T03:04:05.000Z","2026-01-02T03:05:00.000Z","BTCUSD","BUY","LIMIT","FILLED","0.00000001","0.00000001","100","99.5"');
  });

  test("follows the filters and rejects bad ones", async () => {
    const { id, cookie } = await newUser();
    await OrdersModel.create([order(id), order(id, { status: "CANCELLED", symbol: "ETHUSD" })]);
    expect((await csv(cookie, "?status=open")).text.trimEnd().split("\r\n")).toHaveLength(2);
    expect((await csv(cookie, "?symbol=ethusd")).text).not.toContain("BTCUSD");
    expect((await csv(cookie, "?status=nope")).status).toBe(400);
    expect((await request(app).get("/api/orders/export.csv")).status).toBe(401);
  });

  test("text can't break out of its cell or run as a formula", async () => {
    const { id, cookie } = await newUser();
    await OrdersModel.create(order(id, { status: "REJECTED", reason: '=HYPERLINK("x"),1' }));
    expect((await csv(cookie)).text).toContain(`"'=HYPERLINK(""x""),1"`);
  });

  test("says when older orders were left out", async () => {
    const { id, cookie } = await newUser();
    await OrdersModel.insertMany(Array.from({ length: 10_001 }, () => order(id)));
    const res = await csv(cookie);
    expect(res.headers["x-export-truncated"]).toBe("true");
    expect(res.text.trimEnd().split("\r\n")).toHaveLength(10_001);
  });
});
