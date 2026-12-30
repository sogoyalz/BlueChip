# BlueChip — Crypto Trading Platform (Gemini Sandbox)

![CI](https://github.com/sogoyalz/BlueChip/actions/workflows/ci.yml/badge.svg)

**Live demo:** [bluechip-hn6y.onrender.com](https://bluechip-hn6y.onrender.com/) · [Trading dashboard](https://bluechip-hn6y.onrender.com/app/)

Hosted on Render Free with MongoDB Atlas Free. The service sleeps when idle, so the first visit can take about a minute to wake it. Background reconciliation and snapshots pause while asleep.

A full-stack **crypto trading platform** built with the **MERN stack** (MongoDB, Express, React, Node.js). Anyone can sign up and trade Bitcoin, Ethereum, Solana and more — orders are placed for real against **Gemini's sandbox exchange** (real order matching, real fills, real order lifecycle) using a single shared sandbox account with test funds.

> No real money is ever deposited, withdrawn, or at risk — every order settles on Gemini's **sandbox** (`api.sandbox.gemini.com`), a separate test environment from Gemini's production exchange. "BlueChip" is a fictional brand, not affiliated with Gemini or any real broker. Every trader shares one sandbox account, so balances and holdings are shared across all users; local order history is scoped to its owner.

📖 **New here? Read [docs/PROJECT_GUIDE.md](docs/PROJECT_GUIDE.md)** — a complete walkthrough of every technology choice (and why), the architecture, and what every file in the repo does.

![BlueChip landing page](docs/screenshots/landing-home.png)

## 📸 See it in action

Placing a limit order and watching the sandbox matching engine fill it:

![Demo — sandbox limit order journey](docs/screenshots/demo.gif)

| Trading dashboard | Real Gemini candles |
|---|---|
| ![Dashboard](docs/screenshots/dashboard-summary.png) | ![Candlestick chart](docs/screenshots/market-candles.png) |

---

## ✨ Features

- **Live Gemini market data** — one shared backend feed (WebSocket streaming + REST fallback, no API key needed) serves every user: live watchlist, tickers, and real OHLC candlestick charts
- **Streaming end to end** — prices flow Gemini WebSocket → backend cache → **Server-Sent Events** → browser, with automatic fallback to polling
- **Live order book depth** — real bids and asks maintained from Gemini's l2 feed, top-of-book with spread on every market page
- **Real order execution** — market orders place as immediate-or-cancel limit orders crossed through Gemini's sandbox book; limit orders rest as real resting orders on the exchange. HMAC-SHA384-signed private API calls, a background sync loop reconciles local order status against Gemini's
- **One shared sandbox account** — every signed-in user trades against the same Gemini sandbox account; balances and holdings are shared; local orders are scoped to their owner
- **Saved watchlist** — star the coins you follow and show only those; saved to your account, so it is there on every device
- **Portfolio history** — periodic + per-fill snapshots of the shared account's value power a real performance chart
- **Authentication** — signup & login with bcrypt-hashed passwords and JWT, gating who can place orders
- **Public-ready hardening** — rate limiting (auth, orders, global), body-size caps, `/healthz`, always-visible sandbox disclaimer

---

### Displayed prices and fill prices differ

Watchlist, charts and order book show Gemini's **live** market. Orders fill on Gemini's **sandbox**, which has its own thin order book. The two can be far apart, so a fill may not match the price on screen. The order ticket shows the sandbox's best buy and sell prices next to the live price, and warns when a market order can't fill. A market order is capped at 1% from the displayed price and is rejected, with a reason, when the sandbox has nothing inside that range. A limit order lets you choose your own price.

---

## 🏗️ Architecture

This is a monorepo with three independent applications:

```
BlueChip/
├── frontend/     # Landing site (React + Vite)          → http://localhost:3000
├── dashboard/    # Trading dashboard (React + Vite)     → http://localhost:3001
└── backend/      # REST API + exchange engine (Express) → http://localhost:3002
```

| App | Tech | Port |
|-----|------|------|
| **frontend** | React 19 + TypeScript, React Router, Bootstrap, Axios | 3000 |
| **dashboard** | React 19 + TypeScript, Material UI, Chart.js (+ financial charts), Axios | 3001 |
| **backend** | Express 5, Mongoose, JWT, bcrypt, ws (Gemini WebSocket) | 3002 |

**How prices flow:** the backend keeps one in-memory price cache. Gemini's public v2 market-data WebSocket streams trades into it (with heartbeat watchdog + exponential-backoff reconnect); a REST poller runs underneath as permanent fallback and supplies the 24h-change figure. The dashboard receives cached prices over SSE, with polling fallback — no user ever hits Gemini directly, so rate limits never scale with user count.

**How trades settle:** for real, on Gemini's **sandbox** exchange. Placing an order signs an HMAC-SHA384 request (`X-GEMINI-APIKEY` / `X-GEMINI-PAYLOAD` / `X-GEMINI-SIGNATURE`) against `api.sandbox.gemini.com` using one shared API key for the whole app. MARKET orders are emulated as `immediate-or-cancel` limit orders priced to cross the book; LIMIT orders rest as real resting orders. A background sync loop (`services/orderSync.ts`) polls Gemini's order status every ~5s and reconciles local MongoDB order records (`OPEN` → `FILLED` / `PARTIALLY_FILLED` / `CANCELLED`) — Gemini itself is the source of truth for fills, matching, and balances. The backend refuses to boot if the private API base URL isn't pointed at the sandbox.

---

## Order safety and current behavior

Orders are recorded as `PENDING` **before** submission. A request ID identifies one set of instructions per user; reusing it with different instructions returns 409. Concurrent retries return the existing record. A lost or ambiguous exchange response becomes `UNKNOWN` (HTTP 202), and the background reconciler looks up the persisted exchange client ID. Unknown orders are never blindly resubmitted. Requests without a client ID are distinct new orders; clients should provide a stable ID for retries.

Pair increments/minimums come from the sandbox symbol metadata. Valid decimal instructions are preserved; incompatible precision is rejected. Cash balance includes held funds; `availableBalance` is spendable. Stale prices make portfolio valuation incomplete and prevent misleading snapshots. Use the Orders filters and Newer/Older controls for complete history.

## Root commands

After configuring `backend/.env`:

```bash
nvm use
npm run setup             # npm ci at the root and in all four app directories
npm run setup:browsers    # install Chromium and WebKit for browser tests
npm run dev               # start the three applications
npm run build             # typecheck/build all three apps
npm test                  # unit and database integration suites
npm run test:e2e          # compile backend and run browser journeys
npm run lint              # check all TypeScript for likely bugs
npm run check             # lint, builds, all tests, and browser journeys
```

Each app retains its own lockfile. The root runner adds no runtime dependencies. See [operations](docs/OPERATIONS.md) for environment settings, startup indexes, unresolved orders, and rollout precautions.

## 🚀 Getting Started

### Prerequisites
- [Node.js](https://nodejs.org/) v22.22.2+ (see `.nvmrc`)
- A [MongoDB](https://www.mongodb.com/atlas) database (Atlas or local)

### 1. Clone the repo
```bash
git clone https://github.com/sogoyalz/BlueChip.git
cd BlueChip
```

### 2. Set up the backend
```bash
cd backend
npm install
cp .env.example .env      # then fill in your real values (see below)
npm start                 # starts on http://localhost:3002
```

### 3. Set up the frontend (landing site)
```bash
cd frontend
npm install
npm start                 # starts on http://localhost:3000
```

### 4. Set up the dashboard
```bash
cd dashboard
npm install
npm start                 # starts on http://localhost:3001
```

> Run each in its own terminal tab. Start the backend first so the dashboard gets prices and data.

---

## 🔑 Environment Variables

Each app uses a `.env` file (never committed — see `.env.example` for the template).

**`backend/.env`**
```env
MONGO_URL=your_mongodb_connection_string
TOKEN_KEY=your_jwt_secret
PORT=3002
# Leave blank for local development. Set to production when deployed.
NODE_ENV=
# Production only: comma-separated allowed browser origins
# CORS_ORIGINS=https://your-landing.netlify.app,https://your-dashboard.netlify.app
#
# NOTE: the auth cookie defaults to sameSite:"lax", which requires the backend
# and both frontends to share ONE registrable domain (e.g. api./app./www.
# yoursite.com). If you deploy to the default *.onrender.com / *.netlify.app
# domains instead, the cookie won't be sent cross-site and login will silently
# fail. Either set up custom subdomains on one domain, or set
# COOKIE_SAMESITE=none (which also needs NODE_ENV=production, since that is
# what sets Secure — the backend refuses to boot on the wrong combination).
# COOKIE_SAMESITE=

# Gemini SANDBOX trading credentials — register at
# https://exchange.sandbox.gemini.com/ and create an API key with Trading
# permission. One shared key for the whole app.
GEMINI_API_KEY=your_sandbox_api_key
GEMINI_API_SECRET=your_sandbox_api_secret
# Must stay pointed at the sandbox — the app refuses to boot otherwise.
# Defaults to https://api.sandbox.gemini.com if unset.
# GEMINI_PRIVATE_API_URL=
```

**`frontend/.env`**
```env
# Optional — override backend origins for deployed environments.
# The dev-server port lives in vite.config.ts, not here.
# VITE_API_URL=https://your-backend.example.com
# VITE_DASHBOARD_URL=https://your-dashboard.example.com
```

**`dashboard/.env`**
```env
# Optional — override backend/login origins for deployed environments.
# The dev-server port lives in vite.config.ts, not here.
# VITE_API_URL=https://your-backend.example.com
# VITE_LOGIN_URL=https://your-landing.example.com/login
```

---

## 📡 API Endpoints

Base URL: `http://localhost:3002`

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| `POST` | `/signup` | — | Register a login; shared sandbox funds are unchanged |
| `POST` | `/login` | — | Log in and receive a JWT |
| `POST` | `/reset-password` | — | Set a new password with a one-time recovery code |
| `POST` | `/account/recovery-code` | ✅ | Create that code (needs the current password) |
| `POST` | `/account/password` | ✅ | Change the password; ends every other session |
| `POST` | `/` | — | Verify the current auth token |
| `GET` | `/healthz` | — | Health: WebSocket + price freshness |
| `GET` | `/api/symbols` | — | Supported Gemini pairs |
| `GET` | `/api/prices` | — | Live price cache (all symbols) |
| `GET` | `/api/stream` | — | Live prices over Server-Sent Events |
| `GET` | `/api/book/:symbol` | — | Top 10 bids/asks from the live order book |
| `GET` | `/api/sandbox-quote/:symbol` | — | Best sandbox bid and ask, where orders fill (`null` for an empty side) |
| `GET` | `/api/candles/:symbol?timeframe=1hr` | — | OHLCV history (cached proxy) |
| `GET` | `/api/holdings` | ✅ | The shared account's holdings, enriched with live prices |
| `GET` | `/api/account` | ✅ | Shared cash balance + portfolio value |
| `POST` | `/api/orders` | ✅ | Place a MARKET or LIMIT order (real Gemini sandbox order) |
| `GET` | `/api/orders` | ✅ | Your orders (`?status=open` for resting) |
| `GET` | `/api/orders/export.csv` | ✅ | Your orders as a spreadsheet file, newest 10,000 |
| `GET` | `/api/watchlist` | ✅ | The markets you starred |
| `PUT` / `DELETE` | `/api/watchlist/:symbol` | ✅ | Star or unstar one market |
| `POST` | `/api/orders/:id/cancel` | ✅ | Cancel a resting order (cancels on Gemini first) |
| `GET` | `/api/portfolio/history?range=1W` | ✅ | Shared portfolio value snapshots |

✅ = requires a valid JWT, sent as the httpOnly `token` cookie or an
`Authorization: Bearer` header. Tokens are deliberately **not** accepted from the
query string or the request body — both leak into access logs, proxy logs, browser
history and error reports.

`GET /api/orders` accepts `status=all|open|pending`, an optional `symbol`, and a `cursor`. `X-Next-Cursor` carries the next page; `X-Total-Count` is the total for the selected filter. The body remains an array. `/livez` checks process liveness; `/readyz` returns 503 when the database is disconnected.

Orders now link to a details page with up to 50 recent local events and reconciliation diagnostics. Explicitly allowlisted operators can inspect the unresolved queue and schedule original-order status lookups; see [operator setup](docs/OPERATIONS.md#order-diagnostics-and-operator-access). `npm run validate:live` runs read-only public sandbox/database checks; `npm run rehearse:restore` verifies fixture dump/restore on temporary databases. [Recorded validation](docs/LIVE_VALIDATION_2026-10-29.md) records the original inspection and later live sandbox verification; [deployment status](docs/PREDEPLOYMENT_STATUS.md) records what is deployed and what was verified, and the [engineering audit](docs/audit/README.md) lists known limitations.


**Place an order** (include `X-Requested-With: XMLHttpRequest` and authentication):
```json
POST /api/orders
{ "symbol": "BTCUSD", "side": "BUY", "type": "LIMIT", "qty": 0.05, "limitPrice": 64000, "clientOrderId": "one-stable-id-per-order" }
```

---

## 🧪 Testing

```bash
cd backend && npx jest      # unit and integration tests; temporary MongoDB is downloaded on first run
cd dashboard && npm test    # dashboard component tests
cd frontend && npm test     # landing-site component tests
```

Backend unit tests mock exchange/network boundaries. Persistence and recovery integration suites use a real temporary MongoDB, including concurrent submissions, response loss, restart recovery, and stable pagination. First use may download a MongoDB binary. The browser suite builds both apps and uses a local exchange stub; no live trades are submitted.

---

## ☁️ Deploying (when you're ready)

The live demo runs all three apps as one Docker service on Render Free, defined by [`render.yaml`](render.yaml) and [`deploy/Dockerfile`](deploy/Dockerfile), with MongoDB Atlas Free. One origin means the login cookie needs no cross-site setup. [deploy/README.md](deploy/README.md) covers the steps and [docs/OPERATIONS.md](docs/OPERATIONS.md) covers running it.

- Set `MONGO_URL`, `TOKEN_KEY`, `GEMINI_API_KEY` and `GEMINI_API_SECRET` in the host's private settings.
- Run **one** backend instance. Request nonces, prices and rate limits live in process memory.
- The free service sleeps after 15 minutes without traffic, which pauses order reconciliation and snapshots. They resume on the next visit. An always-on instance removes the pause.

---

## 📂 Project Structure

```
backend/
├── config/         # curated symbols, runtime settings
├── controllers/    # request handlers (auth)
├── middlewares/    # JWT verification, rate limits
├── model/          # Mongoose models
├── schemas/        # Mongoose schemas (User, Order, Snapshot)
├── routes/         # auth, market data, orders, portfolio
├── services/       # the interesting bits:
│   ├── gemini.ts        # public Gemini REST wrappers (market data)
│   ├── geminiWs.ts      # WebSocket feed (watchdog + backoff reconnect)
│   ├── geminiPrivate.ts # HMAC-signed Gemini sandbox trading client
│   ├── priceFeed.ts     # shared in-memory price cache
│   ├── orderEngine.ts   # validation + real order placement/cancel
│   ├── orderSync.ts     # reconciles local order status against Gemini
│   ├── orderState.ts    # one-way order state transitions
│   ├── orderBook.ts     # live depth from the WebSocket feed
│   ├── account.ts       # shared balances and valuation
│   └── snapshots.ts     # shared portfolio history
├── util/           # exact decimals, money, logging
├── hosting.ts      # serves both sites and the API from one origin
├── startup.ts      # retries the database without taking the pages down
└── index.ts        # app entry point

frontend/src/landing_page/
├── home/  about/  products/  pricing/  support/
├── login/  signup/
└── Navbar.tsx  Footer.tsx  ...

dashboard/src/components/
├── Dashboard.tsx  Holdings.tsx  Orders.tsx
├── Funds.tsx  WatchList.tsx  Summary.tsx  MarketDetail.tsx
├── PricesContext.tsx  (SSE prices with polling fallback)
└── shared/  (BuySellModal, CandleChart, DataTable, ...)
```

---

## 📝 License

This project is for educational purposes. Not for commercial use.

Deployment packaging and its opt-in local HTTPS browser check are documented in [deploy/README.md](deploy/README.md). Run `npm run test:deployment` with Docker running to verify the `/app/` dashboard and shared-origin authentication.
