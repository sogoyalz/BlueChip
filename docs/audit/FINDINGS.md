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

## Known, not fixed

| Sev | Issue | Suggested next step |
|---|---|---|
| P2 | Displayed prices are Gemini's live market but orders fill on its sandbox. The order ticket now shows the sandbox prices and warns when a market order can't fill, but the gap itself remains | None: it comes from the sandbox |
| P2 | An order the exchange never received stays UNKNOWN forever | Let an operator close it, with a recorded reason |
| P2 | Resting orders are not reconciled while the free host sleeps | Always-on instance |
| P2 | Alerts reach only the server log | Set `MONITORING_WEBHOOK_URL` |
| P2 | No content security policy | Add one in report-only mode first |
| P3 | No password reset or email verification | Needs an email provider |
| P3 | A quiet but correct order book is called delayed after 30s without a change | Track the feed's heartbeat instead |
| P3 | Expired candles are refetched once per request rather than once in total | Share the in-flight request |
| P3 | After a definite exchange refusal, the first retry replays the refusal | Issue a new key after a definite answer |
| P3 | Test tooling has moderate advisories, and the browser suite's bundled database driver has critical ones; both only talk to local test servers | Upgrade `mongodb-memory-server` in `e2e/` to a new major version |
| P3 | One browser test fails on WebKit, which reports requests cancelled by navigation as page errors. CI runs Chromium only | Ignore cancelled requests, then add WebKit to CI |
