// Shared domain types for the dashboard. Shapes mirror the backend schemas
// (backend/schemas/*.ts) and API responses.

export type OrderSide = "BUY" | "SELL";
export type OrderType = "MARKET" | "LIMIT";
export type OrderStatus =
  | "PENDING"
  | "UNKNOWN"
  | "OPEN"
  | "PARTIALLY_FILLED"
  | "FILLED"
  | "CANCELLED"
  | "REJECTED";

// Legacy alias — BuySellModal and GeneralContext predate the side/type split.
export type TradeMode = OrderSide;

/**
 * Still live on the exchange's book — the statuses a Cancel makes sense for.
 * PARTIALLY_FILLED counts: a resting limit that partly crossed keeps its
 * remainder on the book. Mirrors RESTING_STATUSES in backend/services/
 * orderState.ts.
 */
export const isResting = (status: OrderStatus): boolean =>
  status === "OPEN" || status === "PARTIALLY_FILLED";

// The shared Gemini sandbox account's holding in one asset — no per-user
// cost basis, since every user trades against the same account.
export interface Holding {
  symbol: string;
  qty: number;
  // Live enrichment added by the backend from its Gemini price cache.
  price?: number;
  dayChangePct?: number;
}

export interface Order {
  _id: string;
  symbol: string;
  side: OrderSide;
  type: OrderType;
  status: OrderStatus;
  qty: number; // requested amount
  filledQty?: number; // executed amount — less than qty on a partial fill
  limitPrice?: number;
  fillPrice?: number;
  geminiOrderId?: string;
  reason?: string;
  createdAt: string;
  filledAt?: string;
}

export interface Account {
  username: string;
  email: string;
  balance: number;
  availableBalance?: number;
  portfolioValue?: number;
  createdAt?: string;
  /** False when a holding could not be priced, so portfolioValue omits it. */
  portfolioValueComplete?: boolean;
}

// One entry in the backend's shared Gemini price cache (GET /api/prices).
export interface TickerPrice {
  price: number;
  /** Absent until the backend knows it. */
  changePct24h?: number;
  updatedAt: number;
  source?: "ws" | "rest";
}

export interface SymbolInfo {
  symbol: string; // Gemini pair id, e.g. "BTCUSD"
  base: string; // asset ticker, e.g. "BTC"
  name: string; // display name, e.g. "Bitcoin"
}

// Gemini OHLCV candle: [timestamp_ms, open, high, low, close, volume]
export type Candle = [number, number, number, number, number, number];

export type CandleTimeframe = "1m" | "5m" | "15m" | "30m" | "1hr" | "6hr" | "1day";
