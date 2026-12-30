# Evidence

Everything here ran on a development Mac with Node 22.22.2, a disposable
database and a local exchange simulator, unless marked live.

## Order lifecycle

Source: `backend/__tests__/exchangeLifecycle.integration.test.ts`, through the
real signed HTTP client. Book: asks 100×1, 101×2, 102×3; bids 99×3, 98×5, 97×4.

| Scenario | Exchange | Database | User sees | Result |
|---|---|---|---|---|
| Market buy 2 | Filled 1@100, 1@101 | FILLED, average 100.5 | Bought | Simulator verified |
| Market buy 5 | Filled 3, rest cancelled | CANCELLED, 3 filled | "3 of 5" | Simulator verified |
| Market buy, nothing within 1% | Cancelled | REJECTED | Reason and advice | Fixed and verified |
| Limit buy 5 @ 101 | 3 filled, 2 resting | PARTIALLY_FILLED | Filled part and resting part | Simulator verified |
| Reply lost after acceptance | Filled | UNKNOWN, then FILLED | Confirmation pending | Simulator verified |
| Request lost before acceptance | No order | UNKNOWN | Confirmation pending | Never resent; an operator can close it |
| Exchange 503, HTML, null or partial reply | Not placed | UNKNOWN | Confirmation pending | Simulator verified |
| Outage during reconciliation | Fills continue | Unchanged, then caught up | Last known state | Simulator verified |
| 20 simultaneous identical submissions | One order | One record | Same order each time | Simulator verified |
| Cancel reply lost | Cancelled | OPEN, then CANCELLED | "Not confirmed" | Fixed and verified |
| Another user's cancel | Not contacted | Unchanged | Refused | Simulator verified |

## Money

| Calculation | Expected | Actual | Difference |
|---|---|---|---|
| Buy 2 from the book, cost | 201 | 201 | 0 |
| Average fill price | 100.5 | 100.5 | 0 |
| Cash after that buy, from $1,000 | $799 | $799 | 0 |
| Available with $300 held of $1,000 | $700 | $700 | 0 |
| Limit 5 @ 101, 3 filled: cash and available | $698, $496 | $698, $496 | 0 |
| Sell 4 at 98 or better: proceeds and average | 395, 98.75 | 395, 98.75 | 0 |
| $5,000 + 0.1 BTC @ $60,000 + 1 ETH @ $3,000 | $14,000 | $14,000 | 0 |
| Best bid 99, best ask 101: spread | 2 | 2 | 0 |
| Market limit prices, 20,000 cases against exact decimals | match | match | 0 |
| Cent valuations, 20,000 cases against exact decimals | match | match | 0 |

Zero, negative, NaN, Infinity, hexadecimal, blank, comma, object and
over-precise quantities are all refused before the exchange is contacted.

## Performance

Local production builds. Load was one machine acting as client and server, with
rate limits raised, so read these as relative figures.

| Page | LCP, fast | LCP, slow 4G and 4× slower CPU | CLS | Transfer |
|---|---|---|---|---|
| Landing | 68 ms | 2.9 s | 0.000 | 446 KB |
| Dashboard | 72 ms | 4.1 s | 0.095 | 680 KB |
| Market | 60 ms | 4.0 s | 0.037 | 738 KB |

| Request (p50 / p95 / p99 ms) | 1 user | 10 users | 25 users | 50 users |
|---|---|---|---|---|
| Prices | 0.2 / 0.6 / 3.2 | 0.7 / 2.5 / 3.1 | 0.9 / 6.4 / 9.8 | 2.1 / 12.9 / 15.3 |
| Order list | 0.8 / 1.1 / 1.9 | 24 / 30 / 44 | 59 / 80 / 102 | 107 / 144 / 222 |
| Account | 0.6 / 0.9 / 1.9 | 2.2 / 3.0 / 4.3 | 4.8 / 9.3 / 12.3 | 7.6 / 9.7 / 14.6 |
| Place an order | 1.7 / 2.6 / 3.7 | 10 / 14 / 20 | 21 / 23 / 25 | 41 / 47 / 58 |

No request failed. Browser memory went from 4.7 to 4.9 MB over 40 seconds of
streaming; longer sessions were not measured. The live price stream averaged one
frame every 1.97s, with a longest gap of 2.08s.

The local test server does not compress files, so real transfers are smaller.

## Candles and order book, live and read-only

BTC and DOGE at all seven timeframes, 14 series and 16,852 bars: no bar with an
impossible high or low, no duplicates, no gaps, always in time order. The newest
bar is the last completed one. All ten order books were sorted on both sides and
not crossed, and at most 1.4s old. The BTC book was empty for a few seconds after
the server woke up.

## Container failures

Run against the image with the fixes and updated dependencies.

| Scenario | Result |
|---|---|
| Missing or short secret, or a production exchange address | Refuses to start, with a clear reason |
| Database missing at start | Pages answer 200, readiness 503 |
| Database arrives late | Ready about 2s later |
| Database lost, then restored | Pages stay up; ready about 4s after it returns |
| Network cut for 8s | Process survives |
| Port already in use | Clear error |
| Shutdown | Within 1s, exit code 0 |

## Screens

12 pages at 12 sizes from 320×568 to 2560×1440: no layout problems in Chromium or
WebKit after the fixes. Accessibility scans found no violations in either.
Firefox could not be started on the test machine, so these layouts were not checked in
it. The 41 browser journeys do pass in Firefox on GitHub. No physical phone was used.

## Second pass

- The new tests were run against the earlier code first. The first 9 in the
  backend, 16 in the dashboard and 2 in the landing site failed there and pass now.
- A connection that is accepted but never answered: no error after 20s before,
  closed after 10s now.
- Production image in a browser: old page code answered 404, the page offered a
  reload, the reload worked, and the security policy blocked nothing the app uses.
- A server started with a refused key raised an alert and reported `rejected`
  within 9 seconds. The same fault on the live site took 15 minutes to log a warning.
