# Engineering audit: findings so far

Status: in progress. Fixes are local on `audit/bluechip-full-engineering-review`
and are not deployed. Exchange behaviour was tested against a local matching
engine, not the real Gemini sandbox.

## Fixed, with regression tests

| ID | Sev | Problem | Fix |
|---|---|---|---|
| 1 | P1 | A healthy live feed read "Delayed" in 18 of 39 sampled frames. Prices polled every 30s against a 15s display limit and a 30s trading limit | Poll every 12s; one 30s limit on both sides |
| 2 | P1 | No delayed-price warning at all below 1025px | Notice shown on small screens |
| 3 | P1 | Signed requests arriving out of order were refused (`InvalidNonce`) and the order recorded as rejected | Re-sign and retry that refusal only, up to 3 times |
| 4 | P2 | Market orders with no sandbox price within 1% were rejected without a useful reason | Reason explains the cap and suggests a limit order |
| 5 | P2 | Unconfirmed cancels returned a generic 500 | 502 "not confirmed" or 503, order stays tracked |
| 6 | P2 | An ended session left the dashboard open with old data; an outage looked like a logout | Redirect on 401, recheck on tab focus, retry screen |
| 7 | P2 | A wrong browser clock marked a live order book as delayed | Book aged by server timestamps |
| 8 | P2 | Sub-cent order book levels rounded to identical prices | Up to 8 decimals |
| 9 | P2 | A lost order response said "Failed to place order" | Says the outcome is unknown and how to retry safely |
| 10 | P2 | Pages claimed live-price fills and personal portfolios | Copy corrected |
| 11 | P3 | Missing body gave 500; invalid JSON gave an HTML error | JSON 400 |
| 12 | P3 | Streams over the limit reconnected forever | 429 before the stream opens |
| 13 | P3 | Orders page scrolled sideways on phones; logo covered the Live indicator | Layout fixed |
| 14 | P3 | A failed refresh hid a good chart; the landing ticker called old prices live | Keeps the chart; relabels the ticker |
| 15 | P3 | Orders the exchange never received were logged as `lookup_failed` | `not_found` |
| 16 | Test | Backend tests failed at random on macOS (port shared with another process) | Tests connect over IPv6 loopback |

## Checked

- Lifecycle, partial fills, holds, lost replies, outages, idempotency and
  ownership: `backend/__tests__/exchangeLifecycle.integration.test.ts`.
- Market limits and cent valuation: 40,000 cases against exact decimals, no mismatch.
- Containers: missing config, late or lost database, network cut, restart, shutdown.
- Database backup and restore rehearsal.
- Layout: 12 pages at 12 sizes in Chromium. Before the last layout changes, WebKit too.
- Live site, read-only: a cold start took 17.3s.

## Not done

- Firefox (could not start in the test environment).
- Clean-clone validation; Docker re-run after these fixes.
- AWS readiness and cost; full security review; CI hardening.
- README and `PREDEPLOYMENT_STATUS.md` corrections; `PROJECT_GUIDE.md` still says 30s poll.
- Real sandbox order placement; signed-in checks on the live site.

## Known, not fixed

- Displayed prices are Gemini's live market but orders fill on its sandbox.
  Showing the sandbox quote in the order ticket is the most useful next change.
- An order the exchange never received stays UNKNOWN; there is no operator action to close it.
- A quiet but correct order book is called delayed after 30s without a change.
- Two WebKit suite failures come from test timing (hover fade, cancelled requests).
