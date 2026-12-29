// Reconciles local order status against Gemini, which now does all real
// matching. Resting orders are placed once (orderEngine.placeOrder) and
// then only Gemini's own book decides when/if they fill; this poller is
// how that state makes it back into MongoDB for the dashboard to read.

import { trusted } from "mongoose";
import { OrdersModel } from "../model/OrdersModel";
import {
  GeminiOrderResponse,
  getGeminiActiveOrders,
  getGeminiOrderStatus,
  getGeminiOrderByClientId,
  clearBalancesCache,
} from "./geminiPrivate";
import { snapshotNow } from "./snapshots";
import { applyObservation, NO_FILL_REASON, RESTING_STATUSES } from "./orderState";
import { exchangeAmount, exchangePrice } from "../util/money";
import { log } from "../util/logger";
import { appendOrderEvent } from "../schemas/OrderEvent";
import { beginReconciliation, finishReconciliation, reconciliationCode } from "./reconciliationDiagnostics";
import { usableExchangeObservation } from "./exchangeObservation";

export const DEFAULT_SYNC_MS = 5_000;
// Orders that have left Gemini's book need a status lookup of their own. Cap
// how many we resolve per pass so a burst of fills can't spike the private API;
// whatever is left over is picked up on the next tick a few seconds later.
export const MAX_STATUS_LOOKUPS_PER_TICK = 25;
// How many resting orders one pass will look at. Bounded so a large book can't
// make a single tick unbounded work.
export const RESTING_SCAN_LIMIT = 500;

let timer: ReturnType<typeof setInterval> | null = null;
let syncing = false;

/** One sync pass over locally-resting orders. Exported for tests. */
export async function tick(): Promise<void> {
  const pass = beginReconciliation();
  try { await runPass(pass); }
  catch (error) { pass.failureCode = "database_error"; throw error; }
  finally { finishReconciliation(pass); }
}

async function runPass(pass: ReturnType<typeof beginReconciliation>): Promise<void> {
  const resting = await OrdersModel.find({
    // trusted(): this $in is ours, not user input — sanitizeFilter is on globally.
    status: trusted({ $in: [...RESTING_STATUSES, "PENDING", "UNKNOWN"] }),
    $or: [{ nextCheckAt: trusted({ $exists: false }) }, { nextCheckAt: trusted({ $lte: new Date() }) }],
  })
    // Least recently observed first; creation order must not starve later rows.
    .sort({ lastCheckedAt: 1, _id: 1 })
    .limit(RESTING_SCAN_LIMIT);
  if (resting.length === 0) return;

  if (resting.length === RESTING_SCAN_LIMIT) {
    // At the cap the newest resting orders are not being looked at. Bounded
    // work per tick is deliberate, but it must not be silent: this is the
    // signal that orders are outliving the reconciler.
    log.warn("orderSync.scan_capped", {
      limit: RESTING_SCAN_LIMIT,
      detail: "more orders are resting than one pass reconciles",
    });
  }

  // One request covers every order that is still resting — the steady state,
  // and by far the common case. Only orders that have LEFT the book cost a
  // lookup of their own. (This used to be one status call per resting order per
  // tick, which walks straight into Gemini's private rate limit as orders pile
  // up: 100 resting orders meant 100 calls every 5 seconds.)
  //
  // The account is shared, so this list also carries orders placed by other
  // users (and anything placed on the sandbox account outside this app). We
  // only ever look up ids we already stored against a local order, so nothing
  // from another user's order can leak into a response.
  let active: Map<string, GeminiOrderResponse>;
  try {
    const live = await getGeminiActiveOrders();
    active = new Map(live.map((o) => [String(o.order_id), o]));
  } catch (err) {
    // Without the active list we can't tell "still resting" from "gone", and
    // guessing would mean N lookups again. Leave it for the next tick.
    pass.failureCode = reconciliationCode(err);
    log.error("orderSync.active_list_failed", { err: err as Error });
    return;
  }

  let lookups = 0;
  let unlinked = 0;
  for (const order of resting) {
    const uncertain = order.status === "PENDING" || order.status === "UNKNOWN";
    // Give the original request its bounded response window. A restart can
    // then recover the durable record without ever submitting it a second time.
    if (order.status === "PENDING" && Date.now() - order.createdAt.getTime() < 30_000) continue;
    if (!order.geminiOrderId && !order.exchangeClientOrderId) {
      // Legacy records cannot be looked up automatically. Quarantine them
      // for review so an entire capped page cannot block recoverable orders.
      await OrdersModel.updateOne({
        _id: order._id, status: order.status,
        geminiOrderId: trusted({ $in: [null, ""] }),
        exchangeClientOrderId: trusted({ $in: [null, ""] }),
      }, { $set: {
        status: "UNKNOWN", reason: "Exchange identifier missing. Manual review required.",
        lastCheckedAt: new Date(), nextCheckAt: new Date(Date.now() + 24 * 60 * 60_000),
        lastReconciliationCode: "missing_identifier", lastReconciliationErrorAt: new Date(),
      }, ...(order.lastReconciliationCode !== "missing_identifier" ? { $push: { recentEvents: appendOrderEvent("MANUAL_REVIEW_REQUIRED", { status: "UNKNOWN", note: "missing_identifier" }) } } : {}) });
      pass.manualReview += 1;
      unlinked += 1;
      continue;
    }
    if (lookups >= MAX_STATUS_LOOKUPS_PER_TICK && (uncertain || !active.has(order.geminiOrderId!))) continue;
    let retryDelay = 0;
    let failureCode: string | undefined;
    pass.checked += 1;
    try {
      let result = active.get(order.geminiOrderId!);
      if (!result) {
        // Off the book: filled or cancelled. Only these need resolving.
        if (lookups >= MAX_STATUS_LOOKUPS_PER_TICK) continue;
        lookups += 1;
        result = order.geminiOrderId ? await getGeminiOrderStatus(order.geminiOrderId)
          : await getGeminiOrderByClientId(order.exchangeClientOrderId!);
      }
      // Never turn an incomplete upstream payload into a terminal observation.
      if (!usableExchangeObservation(result)) { retryDelay = 30_000; failureCode = "invalid_response"; continue; }
      if (uncertain) {
        await OrdersModel.updateOne({ _id: order._id }, { $set: { geminiOrderId: String(result.order_id) } });
      }
      const executed = exchangeAmount(result.executed_amount);
      // remaining stays a raw Number() on purpose: NaN === 0 is false, so an
      // unparseable remaining can never satisfy the FILLED test below — which is
      // the safe direction, since FILLED is terminal and never re-reconciled.
      const remaining = Number(result.remaining_amount);

      const status = order.type === "MARKET" && executed === 0 && !result.is_live ? "REJECTED" : result.is_cancelled
        ? "CANCELLED"
        : remaining === 0
        ? "FILLED"
        : executed > 0
        ? "PARTIALLY_FILLED"
        : "OPEN";

      // A resting order can also fill *more* without changing status (still
      // PARTIALLY_FILLED, just a larger executed amount). Sync when the status
      // changed OR more of it executed than we have recorded.
      const nextFillPrice =
        executed > 0 ? exchangePrice(result.avg_execution_price) : order.fillPrice;
      const statusChanged = status !== order.status;
      const fillAdvanced = executed > 0 && executed !== (order.filledQty ?? 0);
      if (!statusChanged && !fillAdvanced) continue; // nothing changed

      // Conditional + atomic: a cancel racing this tick may already have
      // written a NEWER observation, and last-write-wins would clobber it.
      const updated = await applyObservation(order._id, {
        status,
        filledQty: executed,
        fillPrice: executed > 0 ? nextFillPrice : undefined,
        reason: status === "REJECTED" ? NO_FILL_REASON : uncertain ? "" : undefined,
      });
      if (!updated) continue; // a fresher observation won; nothing to do
      pass.changed += 1;
      // Only a NEW execution moves the shared account's balances — including
      // one on a CANCELLED order that partially filled before the cancel
      // landed. A cancel that executed nothing new leaves balances alone.
      if (fillAdvanced) {
        clearBalancesCache();
        void snapshotNow();
      }
    } catch (err) {
      retryDelay = 30_000;
      failureCode = reconciliationCode(err);
      log.error("orderSync.order_failed", { orderId: String(order._id), err: err as Error });
    } finally {
      // Fair scheduling: successful and failed observations both yield their
      // turn. Orders skipped for the API budget keep their older position.
      if (failureCode) { pass.failed += 1; pass.failureCode = failureCode; }
      await OrdersModel.updateOne({ _id: order._id }, { $set: {
        lastCheckedAt: new Date(), nextCheckAt: new Date(Date.now() + retryDelay),
        ...(failureCode ? { lastReconciliationCode: failureCode, lastReconciliationErrorAt: new Date() } : {}),
      }, $inc: { reconciliationAttempts: 1 },
        ...(!failureCode ? { $unset: { lastReconciliationCode: "", lastReconciliationErrorAt: "" } } : {}),
        ...(failureCode && failureCode !== order.lastReconciliationCode ? { $push: { recentEvents: appendOrderEvent("LOOKUP_FAILED", { note: failureCode }) } } : {}),
      });
    }
  }
  if (unlinked) log.warn("orderSync.unlinked_records", { count: unlinked });
}

export function startOrderSync(intervalMs: number = DEFAULT_SYNC_MS): void {
  if (timer) return;
  timer = setInterval(() => {
    if (syncing) return; // never overlap slow passes
    syncing = true;
    void tick()
      .catch((err) => log.error("orderSync.tick_failed", { err: err as Error }))
      .finally(() => {
        syncing = false;
      });
  }, intervalMs);
}

export function stopOrderSync(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
