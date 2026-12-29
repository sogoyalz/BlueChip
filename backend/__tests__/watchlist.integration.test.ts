// Saved watchlists, over HTTP against a real MongoDB.

import request from "supertest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { connectTestDatabase } from "./support/mongo";

jest.setTimeout(60_000);

Object.assign(process.env, {
  NODE_ENV: "test", TOKEN_KEY: "integration-only-key-that-is-long-enough-32ch",
  GEMINI_API_KEY: "", GEMINI_API_SECRET: "", MONITORING_WEBHOOK_URL: "", OPERATOR_USER_IDS: "",
  GENERAL_RATE_MAX: "10000", AUTH_RATE_MAX: "10000",
});

let mongod: MongoMemoryServer;
let app: import("express").Express;
let UserModel: typeof import("../model/UserModel").UserModel;
let count = 0;

const send = (method: "get" | "put" | "delete", path: string, cookie = "") =>
  request(app)[method](path).set("X-Requested-With", "XMLHttpRequest").set("Cookie", cookie);
const saved = async (cookie: string) => (await send("get", "/api/watchlist", cookie)).body.symbols;
async function newUser() {
  const res = await request(app).post("/signup").set("X-Requested-With", "XMLHttpRequest")
    .send({ email: `watch${++count}@example.com`, username: "watch", password: "a-password-1" });
  return { id: res.body.user.id as string, cookie: res.headers["set-cookie"][0].split(";")[0] };
}

beforeAll(async () => {
  ({ app } = require("../index"));
  ({ UserModel } = require("../model/UserModel"));
  mongod = await MongoMemoryServer.create();
  await connectTestDatabase(mongod.getUri("watchlist"));
});
afterAll(async () => { await mongoose.disconnect(); await mongod.stop(); });

test("pairs are added and removed, and repeating either changes nothing", async () => {
  const { cookie } = await newUser();
  expect(await saved(cookie)).toEqual([]);
  expect((await send("put", "/api/watchlist/BTCUSD", cookie)).body).toEqual({ symbols: ["BTCUSD"] });
  await send("put", "/api/watchlist/btcusd", cookie);
  await send("put", "/api/watchlist/ETHUSD", cookie);
  expect(await saved(cookie)).toEqual(["BTCUSD", "ETHUSD"]);
  for (let i = 0; i < 2; i++) {
    expect((await send("delete", "/api/watchlist/BTCUSD", cookie)).body).toEqual({ symbols: ["ETHUSD"] });
  }
});

test("each user has their own", async () => {
  const [one, two] = [await newUser(), await newUser()];
  await send("put", "/api/watchlist/BTCUSD", one.cookie);
  expect(await saved(two.cookie)).toEqual([]);
});

test("changes made at the same moment are all kept", async () => {
  const { cookie } = await newUser();
  const pairs = ["BTCUSD", "ETHUSD", "SOLUSD", "XRPUSD", "LTCUSD"];
  await Promise.all(pairs.map((pair) => send("put", `/api/watchlist/${pair}`, cookie)));
  expect((await saved(cookie)).sort()).toEqual([...pairs].sort());
});

test("only known markets can be saved", async () => {
  const { id, cookie } = await newUser();
  for (const pair of ["NOPEUSD", "$where", "x".repeat(500)]) {
    expect((await send("put", `/api/watchlist/${pair}`, cookie)).status).toBe(404);
  }
  expect((await UserModel.findById(id))!.watchlist).toEqual([]);
});

test("needs a login, and the header that stops cross-site requests", async () => {
  const { cookie } = await newUser();
  expect((await send("get", "/api/watchlist")).status).toBe(401);
  expect((await send("put", "/api/watchlist/BTCUSD")).status).toBe(401);
  expect((await send("delete", "/api/watchlist/BTCUSD")).status).toBe(401);
  expect((await request(app).put("/api/watchlist/BTCUSD").set("Cookie", cookie)).status).toBe(403);
  expect(await saved(cookie)).toEqual([]);
});

test("accounts from before watchlists work, and a delisted pair isn't shown", async () => {
  const { id, cookie } = await newUser();
  const _id = new mongoose.Types.ObjectId(id);
  await UserModel.collection.updateOne({ _id }, { $unset: { watchlist: "" } });
  expect(await saved(cookie)).toEqual([]);
  await send("put", "/api/watchlist/BTCUSD", cookie);
  await UserModel.collection.updateOne({ _id }, { $set: { watchlist: ["GONEUSD", "BTCUSD"] } });
  expect(await saved(cookie)).toEqual(["BTCUSD"]);
});

test("a database failure is reported, not swallowed", async () => {
  const { cookie } = await newUser();
  const update = jest.spyOn(UserModel, "findByIdAndUpdate").mockRejectedValueOnce(new Error("db down"));
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  expect((await send("put", "/api/watchlist/BTCUSD", cookie)).status).toBe(500);
  update.mockRestore(); error.mockRestore();
});
