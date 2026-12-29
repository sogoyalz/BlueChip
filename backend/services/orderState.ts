// Reconciling an exchange observation onto a local order.
//
// Two writers touch the same order: the cancel route (one-shot, user initiated)
// and orderSync (every 5s). Both used to read the document, mutate it, and
// save() — and mongoose's default versioning only guards array paths, so two
// concurrent scalar writes were last-write-wins. A cancel that observed a
// partial fill could land after a sync that observed the order fully filled,
// overwriting FILLED/1.0 with CANCELLED/0.4. Because CANCELLED is terminal,
// orderSync's resting filter would never revisit the order and the divergence
// from the exchange became permanent.
//
// There is no need for a lock. An order's executed amount on the exchange only
// ever increases, so it doubles as a version number: the observation reporting
// MORE executed is the more recent truth, whichever write lands first. Writes
// are applied conditionally on that, in a single atomic update, so there is no
// read-modify-write window at all.

import { trusted } from "mongoose";
import { OrdersModel } from "../model/OrdersModel";
import { IOrder, OrderStatus, OrderType } from "../schemas/OrdersSchema";
import { HydratedDocument, Types } from "mongoose";
import { appendOrderEvent } from "../schemas/OrderEvent";

/** Statuses orderSync stops reconciling — nothing revisits an order once here. */
export const TERMINAL_STATUSES = new Set<OrderStatus>([
  "FILLED",
  "CANCELLED",
  "REJECTED",
]);

/**
 * Statuses that mean the order is still live on the exchange's book.
 *
 * PARTIALLY_FILLED belongs here: a resting limit that partly crossed keeps its
 * remainder on the book, and orderSync has always reconciled it as resting.
 * The cancel path and the UI used to gate on OPEN alone, which made exactly
 * those orders uncancellable — no button, and a 409 claiming "already filled
 * or cancelled" for an order the exchange still held.
 */
export const RESTING_STATUSES: OrderStatus[] = ["OPEN", "PARTIALLY_FILLED"];

/**
 * Why a market order can end with no fill. Displayed prices come from Gemini's
 * live market but orders execute on its sandbox, whose thin book can sit far
 * away from them, so "try again" is not useful advice on its own.
 */
export const NO_FILL_REASON =
  "No fill: the sandbox exchange had no price within 1% of the live price shown. " +
  "Sandbox prices can differ from the live market. A limit order lets you set your own price.";

/** What the exchange told us about an order, at some moment. */
export interface Observation {
  status: OrderStatus;
  filledQty: number; // executed_amount — monotonically non-decreasing
  fillPrice?: number;
  reason?: string;
  actorId?: Types.ObjectId | string;
}

interface ExchangeReply {
  executed_amount: string;
  remaining_amount: string;
  is_live: boolean;
  is_cancelled: boolean;
}

/**
 * The status an exchange reply describes. Placement and reconciliation both use
 * this: each once had its own copy, and they disagreed. Placement closed a
 * market order as REJECTED even if the exchange still reported it live, and a
 * REJECTED order is never looked at again.
 *
 * Check the reply with usableExchangeObservation first.
 */
export function statusFromExchange(type: OrderType, reply: ExchangeReply): OrderStatus {
  const executed = Number(reply.executed_amount);
  const remaining = Number(reply.remaining_amount);
  if (type === "MARKET" && executed === 0 && !reply.is_live) return "REJECTED";
  if (executed > 0 && remaining === 0) return "FILLED";
  if (reply.is_cancelled) return "CANCELLED";
  return executed > 0 ? "PARTIALLY_FILLED" : "OPEN";
}

interface StoredState {
  status: string;
  filledQty?: number;
}

/**
 * Should this observation replace what we have stored?
 *
 * Exported separately from the update so the rule can be reasoned about and
 * tested on its own; the database filter below encodes exactly the same thing.
 */
export function shouldApplyObservation(
  stored: StoredState,
  observed: { status: OrderStatus; filledQty: number }
): boolean {
  const storedQty = stored.filledQty ?? 0; // orders predating the field
  if (observed.filledQty > storedQty) return true; // strictly newer knowledge
  if (observed.filledQty < storedQty) return false; // strictly older knowledge
  // Same executed amount: the observation adds nothing about fills, so only let
  // it refine a status that is not already final.
  return !TERMINAL_STATUSES.has(stored.status as OrderStatus);
}

/**
 * Apply an observation atomically. Returns the updated document, or null when
 * the observation was stale and nothing was written.
 *
 * The filter is the database-side twin of shouldApplyObservation: apply when
 * strictly more executed, or when the executed amount matches and the stored
 * status is not yet terminal. Orders with no filledQty at all are treated as
 * zero, which is what they are.
 */
export async function applyObservation(
  orderId: Types.ObjectId | string,
  observed: Observation
): Promise<HydratedDocument<IOrder> | null> {
  const notTerminal = [...TERMINAL_STATUSES];

  // The database-side twin of shouldApplyObservation, branch by branch:
  //   filledQty < observed          -> strictly newer knowledge, always apply
  //   field missing, observed > 0   -> the same case: stored is 0, observed is
  //                                    more ($lt never matches a missing field,
  //                                    so this needs its own branch)
  //   qty tie (equal, or both zero) -> only refine a non-terminal status
  const newerKnowledge: Record<string, unknown>[] = [
    { filledQty: trusted({ $lt: observed.filledQty }) },
  ];
  if (observed.filledQty > 0) {
    newerKnowledge.push({ filledQty: trusted({ $exists: false }) });
  }
  const qtyTie: Record<string, unknown>[] = [
    {
      filledQty: trusted({ $exists: false }),
      status: trusted({ $nin: notTerminal }),
    },
    { filledQty: observed.filledQty, status: trusted({ $nin: notTerminal }) },
  ];

  const set: Record<string, unknown> = { status: observed.status };
  if (observed.filledQty > 0) {
    set.filledQty = observed.filledQty;
    set.filledAt = new Date();
    // Only a real price. Gemini sends amounts as strings, so a malformed
    // avg_execution_price becomes NaN — which mongoose refuses with a
    // CastError, failing the ENTIRE update. The order then never leaves a
    // resting status, so the reconciler refetches and fails on it every five
    // seconds forever while the user sees a filled order still listed as open.
    // The status is knowable even when the price is not; record what we know.
    if (typeof observed.fillPrice === "number" && Number.isFinite(observed.fillPrice) && observed.fillPrice > 0) {
      set.fillPrice = observed.fillPrice;
    }
  }
  if (observed.reason !== undefined) set.reason = observed.reason;

  // trusted() goes around each operator object individually, not the filter as
  // a whole — sanitizeFilter is global, and mongoose otherwise casts a nested
  // operator as a literal field value (a CastError at query time, invisible to
  // any test that mocks the model).
  return OrdersModel.findOneAndUpdate(
    { _id: orderId, $or: [...newerKnowledge, ...qtyTie] },
    { $set: set, $push: { recentEvents: appendOrderEvent("EXCHANGE_OBSERVED", {
      status: observed.status, filledQty: observed.filledQty, actorId: observed.actorId,
    }) } },
    { returnDocument: "after" }
  );
}
