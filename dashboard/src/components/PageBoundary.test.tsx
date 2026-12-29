import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import Dashboard from "./Dashboard";

// What a tab opened before a deploy sees: the old build's page code is gone.
vi.mock("./MarketDetail", () => {
  throw new TypeError("Failed to fetch dynamically imported module");
});
vi.mock("./WatchList", () => ({ default: () => <p>watchlist</p> }));
vi.mock("./Summary", () => ({ default: () => <p>summary</p> }));

test("a page whose code can't be fetched offers a reload and leaves the rest standing", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  render(<MemoryRouter initialEntries={["/market/BTCUSD"]}><Dashboard /></MemoryRouter>);
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("This page couldn't load"));
  expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
  expect(screen.getByText("watchlist")).toBeInTheDocument();
  quiet.mockRestore();
});
