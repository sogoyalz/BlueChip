import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import axios from "axios";

import DepthPanel from "./DepthPanel";

vi.mock("axios", () => ({ __esModule: true, default: { get: vi.fn() } }));
const mockedGet = axios.get as unknown as ReturnType<typeof vi.fn>;

const book = (over: Record<string, unknown> = {}) => ({
  data: {
    symbol: "BTCUSD",
    bids: [[50000, 1.5]],
    asks: [[50010, 2]],
    updatedAt: Date.now(),
    ...over,
  },
});

beforeEach(() => vi.clearAllMocks());

describe("DepthPanel", () => {
  test("does not present old depth as live", async () => {
    mockedGet.mockResolvedValue(book({ updatedAt: Date.now() - 60_000 }));
    render(<DepthPanel symbol="BTCUSD" />);
    expect(await screen.findByRole("status")).toHaveTextContent(/delayed/i);
    expect(screen.queryByText("50,000.00")).not.toBeInTheDocument();
  });
  test.each([-3_600_000, 3_600_000])("a browser clock %i ms off does not make a live book look delayed", async (skew) => {
    const server = Date.now() + skew;
    mockedGet.mockResolvedValue(book({ updatedAt: server - 1_000, sentAt: server }));
    render(<DepthPanel symbol="BTCUSD" />);
    expect(await screen.findByText("50,000.00")).toBeInTheDocument();
  });

  test("a skewed clock does not hide a genuinely old book either", async () => {
    const server = Date.now() + 3_600_000;
    mockedGet.mockResolvedValue(book({ updatedAt: server - 60_000, sentAt: server }));
    render(<DepthPanel symbol="BTCUSD" />);
    expect(await screen.findByRole("status")).toHaveTextContent(/delayed/i);
  });

  test("neighbouring levels of a sub-cent market stay distinguishable", async () => {
    mockedGet.mockResolvedValue(book({ bids: [[0.04758, 1], [0.04757, 1]], asks: [[0.04761, 1]] }));
    render(<DepthPanel symbol="DOGEUSD" />);
    expect(await screen.findByText("0.04758")).toBeInTheDocument();
    expect(screen.getByText("0.04757")).toBeInTheDocument();
    expect(screen.getByText(/Spread 0\.00003/)).toBeInTheDocument();
  });

  test("known book: best 99/101 gives spread 2", async () => {
    mockedGet.mockResolvedValue(book({ bids: [[99, 3], [98, 5], [97, 4]], asks: [[101, 2], [102, 6], [103, 7]] }));
    render(<DepthPanel symbol="BTCUSD" />);
    expect(await screen.findByText(/Spread 2\.00/)).toBeInTheDocument();
  });

  test("renders nothing until the book has levels", async () => {
    mockedGet.mockResolvedValue(book({ bids: [], asks: [] }));
    const { container } = render(<DepthPanel symbol="BTCUSD" />);
    await waitFor(() => expect(mockedGet).toHaveBeenCalled());
    expect(container.querySelector(".depth-panel")).toBeNull();
  });

  test("shows both sides and the spread", async () => {
    mockedGet.mockResolvedValue(book());
    render(<DepthPanel symbol="BTCUSD" />);
    expect(await screen.findByText("50,000.00")).toBeInTheDocument();
    expect(screen.getByText("50,010.00")).toBeInTheDocument();
    expect(screen.getByText(/Spread 10\.00/)).toBeInTheDocument();
  });

  test("updates the existing DOM instead of rebuilding it", async () => {
    // Side used to be declared inside DepthPanel's render body, which makes it
    // a new component TYPE every render — React then unmounts and recreates
    // the whole subtree rather than updating it, on every 2.5s poll. Node
    // identity across a re-render is what tells the two apart.
    mockedGet.mockResolvedValue(book());
    const { rerender } = render(<DepthPanel symbol="BTCUSD" />);
    const first = await screen.findByText("50,000.00");

    rerender(<DepthPanel symbol="BTCUSD" />);
    const second = screen.getByText("50,000.00");

    expect(second).toBe(first);
  });

  test("prices a sub-$1 asset with more decimals than a large one", async () => {
    mockedGet.mockResolvedValue(book({ bids: [[0.0899, 1]], asks: [[0.09, 1]] }));
    render(<DepthPanel symbol="DOGEUSD" />);
    expect(await screen.findByText("0.0899")).toBeInTheDocument();
  });
});
