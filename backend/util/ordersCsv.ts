import { IOrder } from "../schemas/OrdersSchema";

/** Plain digits: a spreadsheet may read 1e-8 as text. */
function decimal(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  const text = String(value);
  return /e/i.test(text) ? value.toFixed(18).replace(/\.?0+$/, "") : text;
}

/** Quoted, and never run as a formula when a spreadsheet opens it. */
function cell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

const COLUMNS: [string, (order: IOrder & { _id: unknown }) => string][] = [
  ["Placed (UTC)", (o) => o.createdAt.toISOString()],
  ["Filled (UTC)", (o) => o.filledAt?.toISOString() ?? ""],
  ["Symbol", (o) => o.symbol],
  ["Side", (o) => o.side],
  ["Type", (o) => o.type],
  ["Status", (o) => o.status],
  ["Quantity", (o) => decimal(o.qty)],
  ["Filled quantity", (o) => decimal(o.filledQty)],
  ["Limit price (USD)", (o) => decimal(o.limitPrice)],
  ["Average fill price (USD)", (o) => decimal(o.fillPrice)],
  ["Reason", (o) => o.reason ?? ""],
  ["Order ID", (o) => String(o._id)],
  ["Exchange order ID", (o) => o.geminiOrderId ?? ""],
];

export function ordersCsv(orders: (IOrder & { _id: unknown })[]): string {
  const rows = [COLUMNS.map(([name]) => name), ...orders.map((order) => COLUMNS.map(([, read]) => read(order)))];
  return rows.map((row) => row.map(cell).join(",") + "\r\n").join("");
}
