import { renderHook, act } from "@testing-library/react";
import axios from "axios";
import type { Mock } from "vitest";

import { marketOrderWarning, useSandboxQuote } from "./useSandboxQuote";

vi.mock("axios", () => ({ __esModule: true, default: { get: vi.fn() } }));
const get = axios.get as Mock;

beforeEach(() => { vi.useFakeTimers(); get.mockReset(); });
afterEach(() => { vi.useRealTimers(); });
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("useSandboxQuote", () => {
  test("loads, then refreshes", async () => {
    get.mockResolvedValue({ data: { bid: 99, ask: 101 } });
    const { result } = renderHook(() => useSandboxQuote("BTCUSD"));
    expect(result.current).toBeUndefined();
    await tick();
    expect(result.current).toEqual({ bid: 99, ask: 101 });
    get.mockResolvedValue({ data: { bid: 98, ask: null } });
    await tick(5_000);
    expect(result.current).toEqual({ bid: 98, ask: null });
  });

  test("a failed refresh drops the old price, and recovers", async () => {
    get.mockResolvedValueOnce({ data: { bid: 99, ask: 101 } })
      .mockRejectedValueOnce(new Error("502"))
      .mockResolvedValue({ data: { bid: 97, ask: 103 } });
    const { result } = renderHook(() => useSandboxQuote("BTCUSD"));
    await tick();
    await tick(5_000);
    expect(result.current).toBeNull();
    await tick(5_000);
    expect(result.current).toEqual({ bid: 97, ask: 103 });
  });

  test("a malformed reply is unavailable, not an empty market", async () => {
    get.mockResolvedValue({ data: { balance: 1 } });
    const { result } = renderHook(() => useSandboxQuote("BTCUSD"));
    await tick();
    expect(result.current).toBeNull();
  });

  test("never shows one pair's price for another, and stops on close", async () => {
    get.mockResolvedValue({ data: { bid: 99, ask: 101 } });
    const { result, rerender, unmount } = renderHook(({ s }) => useSandboxQuote(s), { initialProps: { s: "BTCUSD" } });
    await tick();
    get.mockReturnValue(new Promise(() => {}));
    rerender({ s: "ETHUSD" });
    expect(result.current).toBeUndefined();
    unmount();
    const calls = get.mock.calls.length;
    await tick(20_000);
    expect(get).toHaveBeenCalledTimes(calls);
  });
});

describe("marketOrderWarning", () => {
  const q = (bid: number | null, ask: number | null) => ({ bid, ask });
  test.each([
    ["buy exactly 1% above", q(99, 101), true, null],
    ["buy past 1%", q(99, 101.01), true, /seller is more than 1% above/],
    ["buy below the live price", q(80, 90), true, null],
    ["sell exactly 1% below", q(99, 101), false, null],
    ["sell past 1%", q(98.99, 101), false, /buyer is more than 1% below/],
    ["sell above the live price", q(120, 130), false, null],
    ["buy with no sellers", q(99, null), true, /Nobody is selling BTC/],
    ["sell with no buyers", q(null, 101), false, /Nobody is buying BTC/],
  ] as const)("%s", (_name, quote, isBuy, expected) => {
    const text = marketOrderWarning(quote, 100, isBuy, "BTC");
    if (expected === null) expect(text).toBeNull();
    else expect(text).toMatch(expected);
  });

  test("says nothing without both prices to compare", () => {
    expect(marketOrderWarning(null, 100, true, "BTC")).toBeNull();
    expect(marketOrderWarning(undefined, 100, true, "BTC")).toBeNull();
    expect(marketOrderWarning(q(1, 500), undefined, true, "BTC")).toBeNull();
  });
});
