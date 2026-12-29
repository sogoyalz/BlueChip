import React, { useState, useEffect, useCallback, useContext, useRef } from "react";
import { Link, useNavigate } from "react-router-dom";
import axios from "axios";
import { toast } from "react-toastify";

import DataTable, { Column } from "./shared/DataTable";
import EmptyState from "./shared/EmptyState";
import ConfirmDialog from "./shared/ConfirmDialog";
import GeneralContext from "./GeneralContext";
import { Order, OrderStatus, isResting } from "../types";
import { API_URL } from "../config";
import { price as formatPrice, quantity } from "./shared/format";


const STATUS_CLASS: Record<OrderStatus, string> = {
  PENDING: "open",
  UNKNOWN: "open",
  FILLED: "filled",
  PARTIALLY_FILLED: "filled",
  OPEN: "open",
  CANCELLED: "cancelled",
  REJECTED: "rejected",
};

const EMPTY_MESSAGE: Record<string, string> = {
  all: "You haven't placed any orders yet",
  open: "No open orders",
  pending: "No orders are awaiting confirmation",
};

const Orders = () => {
  const [allOrders, setAllOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [totalOrders, setTotalOrders] = useState<number | null>(null);
  // An empty list is "no orders"; a failed request is "we don't know".
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState("all");
  const [cursor, setCursor] = useState("");
  const [previousCursors, setPreviousCursors] = useState<string[]>([]);
  const [nextCursor, setNextCursor] = useState("");
  const requestVersion = useRef(0);
  const navigate = useNavigate();

  const fetchOrders = useCallback((showSpinner: boolean) => {
    const version = ++requestVersion.current;
    if (showSpinner) setLoading(true);
    axios
      .get<Order[]>(`${API_URL}/api/orders`, {
        withCredentials: true,
        params: { status: filter, ...(cursor ? { cursor } : {}) },
      })
      .then((res) => {
        if (version !== requestVersion.current) return;
        setAllOrders(res.data);
        setFailed(false);
        setNextCursor(res.headers?.["x-next-cursor"] ?? "");
        // The list is one capped page, so its length is a lower bound on the
        // user's order count. The backend sends the real total; fall back to
        // the page length only when the header is absent.
        const total = Number(res.headers?.["x-total-count"]);
        setTotalOrders(Number.isFinite(total) ? total : res.data.length);
      })
      .catch((err) => {
        if (version !== requestVersion.current) return;
        console.error("Failed to load orders:", err);
        if (showSpinner) {
          // These rows belong to the previous filter or page.
          setAllOrders([]);
          setNextCursor("");
          setTotalOrders(null);
          setFailed(true);
          toast.error("Could not load orders.", { toastId: "orders-error" });
        }
      })
      .finally(() => {
        if (version === requestVersion.current) setLoading(false);
      });
  }, [cursor, filter]);

  // Refetch as soon as an order is accepted, rather than waiting up to 10s for
  // the next poll and leaving the user wondering where it went.
  const { orderVersion, notifyOrderPlaced } = useContext(GeneralContext);
  useEffect(() => {
    if (orderVersion > 0) fetchOrders(false);
  }, [orderVersion, fetchOrders]);

  useEffect(() => {
    // Auth rides the httpOnly cookie; this component only mounts once the
    // session is verified, so no per-render token guard is needed.
    fetchOrders(true);
    // Quiet refresh so limit fills show up while watching.
    const timer = setInterval(() => fetchOrders(false), 10000);
    return () => { clearInterval(timer); requestVersion.current += 1; };
  }, [fetchOrders]);

  // The order awaiting confirmation, and the one currently being cancelled.
  // Separate, because the dialog stays open and disabled while in flight.
  const [pendingCancel, setPendingCancel] = useState<Order | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const handleCancel = async (order: Order) => {
    setCancelling(true);
    try {
      const { data } = await axios.post<{ order: Order }>(
        `${API_URL}/api/orders/${order._id}/cancel`,
        {},
        { withCredentials: true }
      );
      notifyOrderPlaced();
      // The exchange is the source of truth: an order can fill in the moment
      // before the cancel lands, and the route returns 200 saying so. Reporting
      // that as "Cancelled" would tell the user the opposite of what happened.
      if (data.order?.status === "FILLED") {
        toast.info(`${order.symbol} filled before the cancel reached the exchange`);
      } else {
        toast.success(`Cancelled ${order.symbol} limit order`);
      }
    } catch (err) {
      const message = axios.isAxiosError(err)
        ? err.response?.data?.message
        : undefined;
      toast.error(message || "Could not cancel order.");
    } finally {
      setCancelling(false);
      setPendingCancel(null);
    }
    fetchOrders(false);
  };

  const [exporting, setExporting] = useState(false);
  const handleExport = async () => {
    setExporting(true);
    try {
      const res = await axios.get<Blob>(`${API_URL}/api/orders/export.csv`, {
        withCredentials: true,
        params: { status: filter },
        responseType: "blob",
      });
      const url = URL.createObjectURL(res.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = "bluechip-orders.csv";
      link.click();
      // Safari reads the file after click() returns.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      if (res.headers?.["x-export-truncated"] === "true") {
        toast.info("Only your 10,000 newest orders were exported.");
      }
    } catch {
      toast.error("Could not export orders.");
    } finally {
      setExporting(false);
    }
  };

  const columns: Column<Order>[] = [
    { key: "symbol", label: "Asset" },
    { key: "type", label: "Type" },
    {
      key: "side",
      label: "Side",
      render: (o) => (
        <span className={`mode-chip ${o.side === "BUY" ? "buy" : "sell"}`}>
          {o.side}
        </span>
      ),
    },
    {
      key: "qty",
      label: "Qty.",
      // Keyed off what actually executed rather than the status label: an order
      // can carry a partial fill under PARTIALLY_FILLED, under CANCELLED (the
      // cancel landed after part of it traded), or under OPEN (a resting limit
      // that partly crossed). In every one of those the requested amount alone
      // hides a real trade.
      render: (o) =>
        o.status !== "FILLED" &&
        typeof o.filledQty === "number" &&
        o.filledQty < o.qty
          ? `${quantity(o.filledQty)} / ${quantity(o.qty)}`
          : quantity(o.qty),
    },
    {
      key: "price",
      label: "Price",
      render: (o) => {
        // Only an untouched resting order shows its own price. The moment any
        // of it trades, the traded price is the fact — showing the limit price
        // for a partially-filled order would say nothing executed, which is
        // false. The qty column carries the resting remainder.
        if (o.status === "OPEN") {
          return o.type === "LIMIT" ? `${formatPrice(o.limitPrice, 18)} (limit)` : "—";
        }
        // Otherwise, if any of it traded, the price it traded at is the fact.
        if (typeof o.fillPrice === "number") return formatPrice(o.fillPrice, 18);
        return o.type === "LIMIT" ? `${formatPrice(o.limitPrice, 18)} (limit)` : "—";
      },
    },
    {
      key: "status",
      label: "Status",
      render: (o) => (
        <span
          className={`status-chip ${STATUS_CLASS[o.status]}`}
          title={o.reason}
        >
          {o.status === "UNKNOWN" ? "Awaiting confirmation" : o.status === "PENDING" ? "Submitting" : o.status}
        </span>
      ),
    },
    {
      key: "time",
      label: "Time",
      render: (o) =>
        new Date(o.filledAt ?? o.createdAt).toLocaleString("en-US", {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }),
    },
    { key: "details", label: "Details", render: (o) => <Link className="order-detail-link" to={`/orders/${o._id}`} aria-label={`View ${o.symbol} order ${o._id}`}>Details</Link> },
    {
      key: "actions",
      label: "Actions",
      labelHidden: true,
      // LIMIT as well as resting: a MARKET order is immediate-or-cancel and can
      // wear PARTIALLY_FILLED for the few seconds before orderSync resolves it,
      // but there is nothing on the book to cancel.
      render: (o) =>
        isResting(o.status) && o.type === "LIMIT" ? (
          <button
            className="btn btn-grey btn-small"
            aria-label={`Cancel ${o.side.toLowerCase()} order for ${quantity(o.qty)} ${o.symbol}`}
            onClick={() => setPendingCancel(o)}
          >
            Cancel
          </button>
        ) : null,
    },
  ];

  const openCount = allOrders.filter((o) => isResting(o.status)).length;

  return (
    <>
      <h1 className="title">
        Orders{totalOrders !== null && ` (${totalOrders})`}
        {openCount > 0 && ` · ${openCount} open`}
      </h1>

      <label className="order-filter">
        Show orders{" "}
        <select aria-label="Order status filter" value={filter} onChange={event => {
          setFilter(event.target.value); setCursor(""); setPreviousCursors([]);
        }}>
          <option value="all">All orders</option>
          <option value="open">Open orders</option>
          <option value="pending">Awaiting confirmation</option>
        </select>
      </label>
      <button className="btn btn-grey btn-small order-export" disabled={exporting || !totalOrders} onClick={handleExport}>
        {exporting ? "Exporting…" : "Export CSV"}
      </button>
      {allOrders.some(order => order.status === "UNKNOWN" || order.status === "PENDING") && (
        <p role="status">Some orders are awaiting exchange confirmation. They remain tracked; do not place replacements.</p>
      )}

      <DataTable
        label="Your orders"
        columns={columns}
        rows={allOrders}
        rowKey={(o) => o._id}
        loading={loading}
        loadingLabel="Loading orders…"
        emptyContent={
          failed ? (
            <EmptyState message="Couldn't load orders. Retrying…" />
          ) : (
            <EmptyState
              message={EMPTY_MESSAGE[filter]}
              actionLabel={filter === "all" ? "Get started" : undefined}
              onAction={() => navigate("/")}
            />
          )
        }
      />

      <nav aria-label="Order history pages" style={{ display: "flex", gap: 12, marginTop: 16 }}>
        <button className="btn btn-grey" disabled={loading || previousCursors.length === 0} onClick={() => {
          setCursor(previousCursors[previousCursors.length - 1]);
          setPreviousCursors(previousCursors.slice(0, -1));
        }}>Newer orders</button>
        <button className="btn btn-grey" disabled={loading || !nextCursor} onClick={() => {
          setPreviousCursors([...previousCursors, cursor]); setCursor(nextCursor);
        }}>Older orders</button>
      </nav>

      {pendingCancel && (
        <ConfirmDialog
          title="Cancel this order?"
          destructive
          pending={cancelling}
          confirmLabel="Cancel order"
          pendingLabel="Cancelling…"
          cancelLabel="Keep it"
          body={
            <>
              This cannot be undone. The order is resting on the exchange and may
              still fill before the cancellation reaches it.
              <span className="confirm-detail">
                {pendingCancel.side} {quantity(pendingCancel.qty)} {pendingCancel.symbol}
                {typeof pendingCancel.limitPrice === "number"
                  ? ` at ${formatPrice(pendingCancel.limitPrice, 18)}`
                  : ""}
              </span>
            </>
          }
          onConfirm={() => handleCancel(pendingCancel)}
          onDismiss={() => setPendingCancel(null)}
        />
      )}
    </>
  );
};

export default Orders;
