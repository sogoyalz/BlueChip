# Findings and fixes

Exchange behaviour was tested against a local matching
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
| 17 | P2 | Runtime packages had published advisories, including a MongoDB driver bug that could return another request's reply after a timeout | Updated within existing version ranges; no known advisories in production dependencies. The new database driver could not connect under Jest, so test connections pass it the `os` module |
| 18 | P3 | CI had no token limits, timeouts or check of the deployed image, and its database cache never refreshed | Read-only token, timeouts, cache keyed on lockfiles, image job |
| 19 | P3 | README contradicted the live demo and set production mode for local setup; other docs were out of date | Corrected |
| 20 | Test | Accessibility scans on WebKit measured colours halfway through a fade | Scans wait for fades to finish; the rules are unchanged |

Each code fix in 1 to 16 has a regression test, except the copy changes and
small layout spacing. Tests for 3 to 9, 11, 12, 14 and 15 were also run against
the original code and failed there.

## Second pass

A second full review on December 29, 2026 found these. All are fixed
except 21, which needs a new key.

| ID | Sev | Problem | Fix |
|---|---|---|---|
| 21 | P0 | On the live site the exchange refuses the server's API key (`InvalidApiKey`), so nobody can see a balance or place an order. Every account check in the logs, from December 25 on, failed. The first audit missed it: it surfaced only as a warning 15 minutes after each start | **Open: needs a valid sandbox key.** The server now checks the key at start, raises an alert, and reports it in `/readyz` and on the operations page |
| 22 | P1 | A tab open during a deploy went blank on the market page. The server answered requests for the old build's code with a page and a 200 | Missing files are 404; a failed page shows a reload button and leaves the rest working |
| 23 | P1 | Placement and reconciliation decided an order's status with different rules. A market order still live on the exchange was closed as REJECTED, and a reply with nothing filled and nothing left counted as FILLED | One shared rule; the impossible reply is treated as unconfirmed |
| 24 | P2 | A price connection that was accepted but never answered hung forever, leaving the order book empty | 10 second limit, then the normal retry |
| 25 | P2 | Orders that failed to load read as "You haven't placed any orders yet", as did an empty filter | Separate messages; old rows are cleared |
| 26 | P2 | An order the exchange never received stayed UNKNOWN forever | An operator can close it with a reason, 10 minutes on, after the exchange confirms again that it has no such order |
| 27 | P2 | After a definite refusal, the first retry replayed the old refusal | The ticket starts a new order; anything uncertain still reuses the key |
| 28 | P2 | On desktop, error messages covered the navigation, for as long as the pointer rested on them | Shown below the top bar |
| 29 | P2 | No content security policy | Added to the hosted pages |
| 30 | P2 | One failed request for the market list left the watchlist empty until a reload | Retries every 5 seconds |
| 31 | P2 | The landing page called prices live while the server was repeating old ones | Judged by the age of the prices |
| 32 | P2 | Watching one market used up most of the limit shared with charts | The order book, served from memory, has only the general limit |
| 33 | P3 | A quiet but correct order book was called delayed | Any later message on the feed confirms it |
| 34 | P3 | Each visitor refetched an expired chart, and old charts looked current | One shared request; old charts say so |
| 35 | P3 | An unknown 24-hour change showed as +0.00% | Shows a dash |
| 36 | P3 | Very small quantities printed as `1e-8` | Printed in full |
| 37 | P3 | A username of spaces was accepted; `range=constructor` gave a 500 | Both 400 |
| 38 | P3 | Desktop pages were 26px too tall, and scrolling hid the paper-trading notice | Height corrected |
| 39 | Test | WebKit failed one browser test, CI ran Chromium only, and the browser suite's database driver had critical advisories | Test waits for the page; WebKit added to CI; driver updated |

Each code fix in 22 to 38 has a regression test. 24 was also measured against a
local server that never answers.

## Known, not fixed

| Sev | Issue | Suggested next step |
|---|---|---|
| P0 | The live site's exchange key is refused (21) | Save a working sandbox key in the host's settings and let it redeploy. The host's event history shows only one settings change, on October 29, so newer keys may never have reached it |
| P2 | Displayed prices are Gemini's live market but orders fill on its sandbox. The order ticket now shows the sandbox prices and warns when a market order can't fill, but the gap itself remains | None: it comes from the sandbox |
| P2 | Resting orders are not reconciled while the free host sleeps | Always-on instance |
| P2 | Alerts reach only the server log | Set `MONITORING_WEBHOOK_URL` |
| P3 | Passwords can be reset with a saved recovery code, but not by email, and email addresses are not verified | Needs an email provider |
| P3 | Jest still asks for `glob` and `minimatch` versions with advisories, so the backend pins patched ones. Tests only; neither ships to users | Remove the `overrides` in `backend/package.json` once Jest moves on |
| P3 | 13 dashboard tests fail on Node 26, where `localStorage` is missing in the test environment. All pass on Node 22, which CI uses | Use the version in `.nvmrc` |
