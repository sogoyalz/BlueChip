import React from "react";
import axios from "axios";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "react-toastify";

import WatchList from "./WatchList";
import PricesContext from "./PricesContext";
import GeneralContext from "./GeneralContext";

// react-router v7's entrypoint doesn't resolve under CRA's jest config, and
// WatchList only needs useNavigate (for the chart action).
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));

vi.mock("axios", () => ({ default: { get: vi.fn(), put: vi.fn(), delete: vi.fn() } }));
vi.mock("react-toastify", () => ({ toast: { error: vi.fn() } }));
const http = vi.mocked(axios);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  http.get.mockResolvedValue({ data: { symbols: [] } });
  http.put.mockResolvedValue({ data: {} });
  http.delete.mockResolvedValue({ data: {} });
});

// Chart.js needs a real canvas; the doughnut isn't under test here.
vi.mock("./DoughnoutChart", () => ({
  DoughnutChart: () => <div data-testid="doughnut" />,
}));

const symbols = [
  { symbol: "BTCUSD", base: "BTC", name: "Bitcoin" },
  { symbol: "ETHUSD", base: "ETH", name: "Ethereum" },
];
const prices = {
  BTCUSD: { price: 50000, changePct24h: 1.2, updatedAt: Date.now(), source: "ws" as const },
  ETHUSD: { price: 2500, changePct24h: -0.4, updatedAt: Date.now(), source: "ws" as const },
};

const renderWatchList = (priceOverride: Record<string, unknown> = prices) =>
  render(
    <GeneralContext.Provider
      value={{
        openTradeWindow: vi.fn(),
        closeTradeWindow: vi.fn(),
        openBuyWindow: vi.fn(),
        closeBuyWindow: vi.fn(),
        orderVersion: 0,
        notifyOrderPlaced: vi.fn(),
      }}
    >
      <PricesContext.Provider
        value={{ prices: priceOverride as typeof prices, symbols, isStale: false }}
      >
        <WatchList />
      </PricesContext.Provider>
    </GeneralContext.Provider>
  );

describe("WatchList trade actions", () => {
  test("Buy, Sell and Chart are present without any hover", () => {
    // These used to mount only on mouseenter. A touch tap fires
    // touchstart/touchend/click and never mouseenter, so on a phone the actions
    // never rendered at all — and because the chart link is one of them, there
    // was no route to the market page either. Trading was impossible on mobile.
    renderWatchList();

    expect(screen.getAllByRole("button", { name: /^buy\b/i })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: /^sell\b/i })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: /chart/i })).toHaveLength(2);
  });

  test("the actions are reachable by keyboard", () => {
    // Same root cause: a control that only exists while hovered can never be
    // tabbed to.
    renderWatchList();
    const buy = screen.getAllByRole("button", { name: /^buy\b/i })[0];
    buy.focus();
    expect(document.activeElement).toBe(buy);
  });

  test("a symbol with no price shows no direction at all", () => {
    // `(undefined ?? 0) < 0` is false, so a missing tick rendered the green
    // "up" class and an up arrow beside the "—" placeholder — asserting a rise
    // for a value we do not have.
    renderWatchList({});

    const pct = document.querySelector(".percent")!;
    expect(pct).toHaveTextContent("—");
    expect(pct).not.toHaveClass("up");
    expect(pct).not.toHaveClass("down");
    expect(document.querySelector(".item-info svg")).toBeNull();
  });

  test("every action button says which asset it acts on", () => {
    // MUI's Tooltip title becomes the button's accessible name. Buy and Chart
    // named the asset; Sell said only "Sell", so all eight rows produced the
    // same name and a screen-reader user could not tell which one they were
    // about to sell. axe cannot catch this — the button HAS a name, it is just
    // not a distinguishing one — and the existing count assertions passed
    // happily with the ambiguous version.
    renderWatchList();
    const names = screen
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") || b.textContent || "");

    expect(new Set(names).size).toBe(names.length); // all distinct
    for (const name of names) {
      expect(name).toMatch(/BTC|ETH/);
    }
  });

  test("each row's actions target that row's symbol", () => {
    renderWatchList();
    const charts = screen.getAllByRole("button", { name: /chart/i });
    expect(charts[0]).toHaveAccessibleName(/BTC/i);
    expect(charts[1]).toHaveAccessibleName(/ETH/i);
  });
});

describe("saved watchlist", () => {
  const star = (base: string) => screen.getByRole("button", { name: `Save ${base} to my watchlist` });
  const showSaved = () => fireEvent.click(screen.getByRole("radio", { name: "My watchlist" }));
  const rows = () => screen.queryAllByRole("listitem").map((row) => row.querySelector(".symbol-name")!.textContent);
  const loaded = () => waitFor(() => expect(star("BTC")).toBeEnabled());

  test("shows what the server has saved, and only that in My watchlist", async () => {
    http.get.mockResolvedValue({ data: { symbols: ["ETHUSD"] } });
    renderWatchList();
    expect(star("ETH")).toBeDisabled(); // not known yet, so it can't claim either way
    await loaded();
    expect(star("ETH")).toHaveAttribute("aria-pressed", "true");
    expect(star("BTC")).toHaveAttribute("aria-pressed", "false");
    expect(rows()).toEqual(["BTC", "ETH"]);
    showSaved();
    expect(rows()).toEqual(["ETH"]);
  });

  test("starring and unstarring are saved", async () => {
    renderWatchList();
    await loaded();
    fireEvent.click(star("BTC"));
    expect(star("BTC")).toHaveAttribute("aria-pressed", "true"); // before the server answers
    expect(http.put.mock.calls[0][0]).toMatch(/\/api\/watchlist\/BTCUSD$/);
    await act(async () => {});
    fireEvent.click(star("BTC"));
    expect(star("BTC")).toHaveAttribute("aria-pressed", "false");
    expect(http.delete.mock.calls[0][0]).toMatch(/\/api\/watchlist\/BTCUSD$/);
    await act(async () => {});
  });

  test("a change the server refuses is taken back and reported", async () => {
    http.put.mockRejectedValue(new Error("offline"));
    renderWatchList();
    await loaded();
    fireEvent.click(star("BTC"));
    await waitFor(() => expect(star("BTC")).toHaveAttribute("aria-pressed", "false"));
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  test("a second press waits for the first to be answered", async () => {
    let answer = (_: unknown) => {};
    http.put.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    renderWatchList();
    await loaded();
    fireEvent.click(star("BTC"));
    fireEvent.click(star("BTC"));
    expect(http.put).toHaveBeenCalledTimes(1);
    expect(http.delete).not.toHaveBeenCalled();
    await act(async () => answer({ data: {} }));
    expect(star("BTC")).toHaveAttribute("aria-pressed", "true");
  });

  test("removing a coin from My watchlist keeps the keyboard's place", async () => {
    http.get.mockResolvedValue({ data: { symbols: ["BTCUSD"] } });
    renderWatchList();
    await loaded();
    showSaved();
    star("BTC").focus();
    fireEvent.click(star("BTC"));
    expect(rows()).toEqual([]);
    expect(screen.getByRole("radio", { name: "My watchlist" })).toHaveFocus();
    expect(screen.getByText(/no coins saved yet/i)).toBeInTheDocument();
    await act(async () => {});
  });

  test("search works inside My watchlist", async () => {
    http.get.mockResolvedValue({ data: { symbols: ["ETHUSD"] } });
    renderWatchList();
    await loaded();
    showSaved();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "btc" } });
    expect(rows()).toEqual([]);
    expect(screen.getByText(/no coin in your watchlist matches/i)).toBeInTheDocument();
  });

  test("the chosen view is remembered, and a slow load doesn't look empty", async () => {
    const first = renderWatchList();
    await loaded();
    showSaved();
    first.unmount();
    http.get.mockReturnValue(new Promise(() => {}));
    renderWatchList();
    expect(screen.getByRole("radio", { name: "My watchlist" })).toBeChecked();
    expect(screen.getByText(/loading your watchlist/i)).toBeInTheDocument();
  });

  test("a failed load is tried again", async () => {
    vi.useFakeTimers();
    try {
      http.get.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ data: { symbols: ["BTCUSD"] } });
      renderWatchList();
      await act(async () => {});
      expect(star("BTC")).toBeDisabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(star("BTC")).toHaveAttribute("aria-pressed", "true");
    } finally {
      vi.useRealTimers();
    }
  });
});
