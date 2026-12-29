import React, { Suspense, lazy } from "react";
import { Route, Routes, useLocation } from "react-router-dom";

import Funds from "./Funds";
import Orders from "./Orders";
import PageBoundary from "./PageBoundary";
import Summary from "./Summary";
import WatchList from "./WatchList";
import Skeleton from "./shared/Skeleton";
import { GeneralContextProvider } from "./GeneralContext";

// Pages most visits never open, or that bring a charting library with them, are
// split into their own chunks and fetched when the route is actually visited.
const Operations = lazy(() => import("./Operations"));
const OrderDiagnostics = lazy(() => import("./OrderDiagnostics"));
const Holdings = lazy(() => import("./Holdings"));
const AccountSettings = lazy(() => import("./AccountSettings"));
const MarketDetail = lazy(() => import("./MarketDetail"));

const Dashboard = () => {
  const { pathname } = useLocation();
  return (
    // GeneralContextProvider wraps the whole dashboard (not just the
    // watchlist) so any page — charts, holdings — can open the trade modal.
    <GeneralContextProvider>
      <div className="dashboard-container">
        {/* Landmarks: without these the whole dashboard is anonymous <div>s and
            a screen reader can only read it linearly from the top. */}
        <aside aria-label="Watchlist">
          <WatchList />
        </aside>
        {/* tabIndex=0 because .content is the page's scroll container: a
            scrollable region that nothing can focus cannot be scrolled by
            keyboard alone. */}
        <main className="content" tabIndex={0}>
          <a className="mobile-market-shortcut" href="#markets">Trade: browse markets ↓</a>
          {/* Keyed so that moving to another page clears a failure. */}
          <PageBoundary key={pathname}>
          <Suspense fallback={<Skeleton label="Loading…" />}>
            <Routes>
              <Route path="/" element={<Summary />} />
              <Route path="/orders" element={<Orders />} />
              <Route path="/orders/:id" element={<OrderDiagnostics />} />
              <Route path="/operations" element={<Operations />} />
              <Route path="/holdings" element={<Holdings />} />
              <Route path="/funds" element={<Funds />} />
              <Route path="/account" element={<AccountSettings />} />
              <Route path="/market/:symbol" element={<MarketDetail />} />
            </Routes>
          </Suspense>
          </PageBoundary>
        </main>
      </div>
    </GeneralContextProvider>
  );
};

export default Dashboard;
