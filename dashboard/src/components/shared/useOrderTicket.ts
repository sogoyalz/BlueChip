import { useState, useContext, useEffect, useRef, useCallback } from "react";
import axios from "axios";
import { toast } from "react-toastify";

import GeneralContext from "../GeneralContext";
import { usePrices } from "../PricesContext";
import { Account, Order, OrderType, TradeMode } from "../../types";
import { API_URL } from "../../config";
import { quantity, quoteUsd } from "./format";

/**
 * Everything about placing an order, separated from everything about drawing
 * the ticket.
 *
 * The interesting behaviour here is not the form — it is the idempotency key
 * lifecycle and the mapping from a server outcome to what the user is told.
 * Both are trading correctness, and both were previously reachable only by
 * rendering a modal and clicking through it.
 */
export function useOrderTicket(uid: string, initialMode: TradeMode) {
  const [mode, setMode] = useState<TradeMode>(initialMode);
  const [orderType, setOrderType] = useState<OrderType>("MARKET");
  const [qty, setQty] = useState("");
  const [limitPrice, setLimitPrice] = useState("");
  const [balance, setBalance] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const generalContext = useContext(GeneralContext);
  const { prices, symbols } = usePrices();

  // Idempotency key for the in-flight submission. Generated on first submit,
  // reused across retries (so a retry after a slow-but-successful request
  // doesn't place a second order), cleared once an order is accepted.
  const clientOrderIdRef = useRef<string | null>(null);
  const submitLock = useRef(false);

  // Reusing the key across a retry is the point — it's what stops a
  // slow-but-successful first attempt from double-filling. But the moment any
  // order parameter changes this is a *different* order: keeping the key would
  // make the server return the previous order and silently drop the edit.
  useEffect(() => {
    clientOrderIdRef.current = null;
  }, [qty, limitPrice, mode, orderType]);

  const isBuy = mode === "BUY";
  const livePrice = prices[uid]?.price;
  const base = symbols.find((s) => s.symbol === uid)?.base ?? uid;

  // Show available cash so the user knows what they can afford.
  useEffect(() => {
    axios
      .get<Account>(`${API_URL}/api/account`, { withCredentials: true })
      .then((res) => setBalance(res.data.availableBalance ?? res.data.balance))
      .catch((err) => console.error("Failed to load balance:", err));
  }, []);

  const numQty = Number(qty);
  const numLimit = Number(limitPrice);
  const effectivePrice = orderType === "LIMIT" ? numLimit : livePrice ?? 0;
  const estimated =
    Number.isFinite(numQty) && numQty > 0 && Number.isFinite(effectivePrice)
      ? numQty * effectivePrice
      : 0;

  const switchToLimit = useCallback(() => {
    setOrderType("LIMIT");
    // Prefill with the live price so the user tweaks, not types from scratch.
    if (!limitPrice && livePrice) setLimitPrice(String(livePrice));
  }, [limitPrice, livePrice]);

  const submit = async () => {
    // A second click while the first request is still in flight would place a
    // second order; the button is disabled, but the guard belongs here too.
    if (submitLock.current) return;

    // Mirror the server's validation so bad input fails fast with a clear
    // message instead of a generic request error.
    if (!Number.isFinite(numQty) || numQty <= 0) {
      toast.error("Quantity must be a number greater than 0.");
      return;
    }
    if (orderType === "LIMIT" && (!Number.isFinite(numLimit) || numLimit <= 0)) {
      toast.error("Limit price must be a number greater than 0.");
      return;
    }
    setSubmitting(true);
    submitLock.current = true;
    // One key per submission, stable across retries of that submission.
    if (!clientOrderIdRef.current) {
      clientOrderIdRef.current =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
    try {
      const { data } = await axios.post<{ order: Order }>(
        `${API_URL}/api/orders`,
        {
          symbol: uid,
          side: mode,
          type: orderType,
          // Preserve the entered decimal; the server validates pair increments.
          qty,
          clientOrderId: clientOrderIdRef.current,
          ...(orderType === "LIMIT" ? { limitPrice } : {}),
        },
        { withCredentials: true }
      );
      // The server responded with an order outcome — this attempt is done, so
      // the next submission is a genuinely new order and needs a fresh key.
      const order = data.order;
      if (order.status !== "PENDING" && order.status !== "UNKNOWN") clientOrderIdRef.current = null;
      // Announce before the toasts: whatever the outcome, the server has
      // recorded it and the orders list should stop showing a stale view.
      generalContext.notifyOrderPlaced();
      if (order.status === "PENDING" || order.status === "UNKNOWN") {
        toast.info("Exchange confirmation pending. Track this order in Orders; do not place a replacement.");
        generalContext.closeTradeWindow();
      } else if (order.status === "FILLED") {
        toast.success(
          `${isBuy ? "Bought" : "Sold"} ${quantity(order.qty)} ${base} at ${quoteUsd(order.fillPrice)}`
        );
        generalContext.closeTradeWindow();
      } else if (order.status === "PARTIALLY_FILLED" || order.status === "CANCELLED" && (order.filledQty ?? 0) > 0) {
        const filled = order.filledQty ?? order.qty;
        const restIsLive = order.status === "PARTIALLY_FILLED" && (order.type ?? orderType) === "LIMIT";
        if (restIsLive) {
          toast.info(`Limit ${mode.toLowerCase()}: ${quantity(filled)} of ${quantity(order.qty)} ${base} filled at ` +
            `${quoteUsd(order.fillPrice)}, the rest resting @ ${quoteUsd(order.limitPrice)}`);
        } else {
          toast.success(`${isBuy ? "Bought" : "Sold"} ${quantity(filled)} of ${quantity(order.qty)} ${base} at ` +
            `${quoteUsd(order.fillPrice)} — the rest didn't fill.`);
        }
        generalContext.closeTradeWindow();
      } else if (order.status === "OPEN") {
        // A limit order that partly crossed on the way in comes back OPEN with
        // a filledQty: the remainder is resting, but part of it has already
        // traded. Reporting only the requested quantity would say nothing
        // executed, which is the same falsehood the orders table takes care to
        // avoid.
        const alreadyFilled = order.filledQty ?? 0;
        toast.info(
          alreadyFilled > 0
            ? `Limit ${mode.toLowerCase()}: ${quantity(alreadyFilled)} of ${quantity(order.qty)} ${base} ` +
              `filled at ${quoteUsd(order.fillPrice)}, the rest resting @ ${quoteUsd(order.limitPrice)}`
            : `Limit ${mode.toLowerCase()} placed: ${quantity(order.qty)} ${base} @ ${quoteUsd(order.limitPrice)}`
        );
        generalContext.closeTradeWindow();
      } else if (order.status === "CANCELLED") {
        toast.info("Order cancelled without a fill.");
        generalContext.closeTradeWindow();
      } else {
        // REJECTED — an order outcome, not a request error
        toast.error(order.reason || "Order rejected.");
      }
    } catch (err) {
      console.error("Failed to place order:", err);
      const answer = axios.isAxiosError(err) ? err.response?.data : undefined;
      const message = answer?.message;
      // These two say this attempt is over and nothing is on the exchange. Its
      // key would only get the same refusal back; anything less certain keeps it.
      if (answer?.code === "order_refused" || answer?.code === "exchange_unavailable") clientOrderIdRef.current = null;
      // No explanation from the server means the outcome is unknown, not that
      // the order failed: it may already be live.
      toast.error(message ||
        "We couldn't confirm whether this order was placed. Check Orders first. Submitting this same ticket again is safe and won't duplicate it.");
      // Keep the window open AND otherwise keep clientOrderIdRef so a retry
      // reuses the same key — if the first attempt actually reached the exchange, the
      // retry dedupes instead of placing a second order.
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  };

  return {
    mode, setMode,
    orderType, setOrderType, switchToLimit,
    qty, setQty,
    limitPrice, setLimitPrice,
    balance, submitting,
    isBuy, livePrice, base, estimated,
    submit,
    close: () => generalContext.closeTradeWindow(),
  };
}
