// A small matching engine that speaks the subset of Gemini's private REST API
// this backend uses. It exists so execution, holds and failure handling can be
// tested through the real signed HTTP client, with no network and no shared
// sandbox account involved.
//
// Prices and quantities are kept as scaled integers, so its arithmetic is an
// independent check on the application's rather than a copy of it.

import http from "http";
import { createHmac } from "crypto";
import { AddressInfo } from "net";

const SCALE = 100_000_000n;
export const units = (value: string | number): bigint => {
  const [whole, fraction = ""] = String(value).split(".");
  return BigInt(whole) * SCALE + BigInt((fraction + "00000000").slice(0, 8));
};
export const text = (value: bigint): string => {
  const digits = value.toString().padStart(9, "0");
  return `${digits.slice(0, -8)}.${digits.slice(-8)}`.replace(/\.?0+$/, "");
};
const times = (a: bigint, b: bigint) => (a * b) / SCALE;

interface SimOrder {
  id: string; clientId?: string; symbol: string; side: "buy" | "sell";
  price: bigint; amount: bigint; executed: bigint; cost: bigint; cancelled: boolean;
}

/** What happens to the next matching request, instead of a normal reply. */
export type Fault =
  | { kind: "drop-after-accept" }  // the order is live, the reply is lost
  | { kind: "drop-before-accept" } // the order never reached the book
  | { kind: "status"; status: number; body?: unknown }
  | { kind: "raw"; body: string };

export class ExchangeSimulator {
  asks: Array<[bigint, bigint]> = [];
  bids: Array<[bigint, bigint]> = [];
  cash = units("1000");
  coins = units("0");
  orders: SimOrder[] = [];
  submissions = 0;
  calls: string[] = [];
  /** Milliseconds a request spends "in transit" before the exchange reads it. */
  transit: () => number = () => 0;
  url = "";
  private lastNonce = 0;
  private faults: Array<{ path: string; fault: Fault }> = [];
  private server: http.Server;

  constructor(private readonly secret: string) {
    this.server = http.createServer((req, res) => {
      setTimeout(() => this.handle(req, res), this.transit());
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/sandbox`;
  }
  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
  reset(): void {
    this.asks = [["100", "1"], ["101", "2"], ["102", "3"]].map(([p, q]) => [units(p), units(q)]);
    this.bids = [["99", "3"], ["98", "5"], ["97", "4"]].map(([p, q]) => [units(p), units(q)]);
    this.cash = units("1000"); this.coins = units("10");
    this.orders = []; this.submissions = 0; this.calls = []; this.faults = []; this.transit = () => 0;
  }
  failNext(path: string, fault: Fault): void { this.faults.push({ path, fault }); }

  /** Trade against a resting order, as another participant would. */
  fillResting(id: string, quantity: string): void {
    const order = this.orders.find((o) => o.id === id)!;
    this.execute(order, order.price, units(quantity));
  }

  private execute(order: SimOrder, price: bigint, quantity: bigint): void {
    const cost = times(price, quantity);
    order.executed += quantity; order.cost += cost;
    this.cash += order.side === "buy" ? -cost : cost;
    this.coins += order.side === "buy" ? quantity : -quantity;
  }
  private remaining = (o: SimOrder) => o.amount - o.executed;
  private live = (o: SimOrder) => !o.cancelled && this.remaining(o) > 0n;
  private held(side: "buy" | "sell"): bigint {
    return this.orders.filter((o) => this.live(o) && o.side === side)
      .reduce((sum, o) => sum + (side === "buy" ? times(o.price, this.remaining(o)) : this.remaining(o)), 0n);
  }
  private view(o: SimOrder) {
    return {
      order_id: o.id, client_order_id: o.clientId, symbol: o.symbol, side: o.side, type: "exchange limit",
      price: text(o.price), avg_execution_price: o.executed ? text((o.cost * SCALE) / o.executed) : "0",
      original_amount: text(o.amount), executed_amount: text(o.executed), remaining_amount: text(this.remaining(o)),
      is_live: this.live(o), is_cancelled: o.cancelled, timestampms: Date.now(),
    };
  }

  private place(payload: Record<string, any>): { status: number; body: unknown } {
    this.submissions += 1;
    const order: SimOrder = {
      id: String(9000 + this.orders.length), clientId: payload.client_order_id, symbol: payload.symbol,
      side: payload.side, price: units(payload.price), amount: units(payload.amount),
      executed: 0n, cost: 0n, cancelled: false,
    };
    const affordable = order.side === "buy"
      ? this.cash - this.held("buy") >= times(order.price, order.amount)
      : this.coins - this.held("sell") >= order.amount;
    if (!affordable) return { status: 406, body: { result: "error", reason: "InsufficientFunds" } };
    this.orders.push(order);
    const book = order.side === "buy" ? this.asks : this.bids;
    while (book.length && this.remaining(order) > 0n) {
      const [price, available] = book[0];
      if (order.side === "buy" ? price > order.price : price < order.price) break;
      const quantity = available < this.remaining(order) ? available : this.remaining(order);
      this.execute(order, price, quantity);
      if (quantity === available) book.shift(); else book[0] = [price, available - quantity];
    }
    if (payload.options?.includes("immediate-or-cancel") && this.remaining(order) > 0n) order.cancelled = true;
    return { status: 200, body: this.view(order) };
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const path = (req.url ?? "").replace(/^\/sandbox/, "");
    const send = (body: unknown, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body));
    };
    this.calls.push(path);
    if (path.startsWith("/v1/symbols/details/")) {
      return send({ symbol: path.split("/").pop(), tick_size: 0.00000001, quote_increment: 0.01, min_order_size: "0.00001", status: "open" });
    }
    const encoded = String(req.headers["x-gemini-payload"]);
    const signature = createHmac("sha384", this.secret).update(encoded).digest("hex");
    if (signature !== req.headers["x-gemini-signature"]) return send({ result: "error", reason: "InvalidSignature" }, 400);
    const payload = JSON.parse(Buffer.from(encoded, "base64").toString());
    if (payload.nonce <= this.lastNonce) return send({ result: "error", reason: "InvalidNonce" }, 400);
    this.lastNonce = payload.nonce;

    const planned = this.faults.findIndex((f) => f.path === path);
    const fault = planned >= 0 ? this.faults.splice(planned, 1)[0].fault : undefined;
    if (fault?.kind === "status") return send(fault.body ?? { result: "error", reason: "System" }, fault.status);
    if (fault?.kind === "raw") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(fault.body); return; }
    if (fault?.kind === "drop-before-accept") { req.socket.destroy(); return; }

    if (path === "/v1/order/new") {
      const { status, body } = this.place(payload);
      if (fault?.kind === "drop-after-accept") { req.socket.destroy(); return; }
      return send(body, status);
    }
    if (path === "/v1/orders") return send(this.orders.filter(this.live).map((o) => this.view(o)));
    if (path === "/v1/balances") {
      return send([
        { currency: "USD", amount: text(this.cash), available: text(this.cash - this.held("buy")) },
        { currency: "BTC", amount: text(this.coins), available: text(this.coins - this.held("sell")) },
      ]);
    }
    if (path === "/v1/order/status") {
      if (payload.client_order_id) return send(this.orders.filter((o) => o.clientId === payload.client_order_id).map((o) => this.view(o)));
      const order = this.orders.find((o) => o.id === payload.order_id);
      return order ? send(this.view(order)) : send({ result: "error", reason: "OrderNotFound" }, 404);
    }
    if (path === "/v1/order/cancel") {
      const order = this.orders.find((o) => o.id === payload.order_id);
      if (!order) return send({ result: "error", reason: "OrderNotFound" }, 404);
      if (this.live(order)) order.cancelled = true;
      if (fault?.kind === "drop-after-accept") { req.socket.destroy(); return; }
      return send(this.view(order));
    }
    return send({ result: "error", reason: "EndpointNotFound" }, 404);
  }
}
