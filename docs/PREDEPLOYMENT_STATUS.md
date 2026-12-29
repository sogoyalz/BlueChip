# Deployment status

The landing page, dashboard and API run at [bluechip-hn6y.onrender.com](https://bluechip-hn6y.onrender.com/) as one Docker service on Render Free, with MongoDB Atlas Free. Automatic deploys are off.

## Verified before launch (October 29, 2026)

| Item | Result |
| --- | --- |
| Database indexes | All required order indexes present, including the partial unique ones |
| Sandbox placement and cancellation | A low-price BTC limit order was accepted as OPEN, then cancelled through the API |
| Sandbox recovery | One successful exchange reply was deliberately discarded. The order became UNKNOWN, a retry with the same key returned the original, and the reconciler recovered it |
| Cleanup | All three test orders were cancelled with nothing filled. No other orders were touched |
| Local HTTPS check | Secure, HttpOnly, SameSite=Lax cookies, `/app/` routing, a nested reload and logout all passed in a production-mode container |
| Public HTTPS check | Pages, nested routes, readiness, prices and symbols answered; private endpoints refused anonymous requests with 401; a temporary account verified signup and logout, then was deleted |

The recovery test found a real difference in the sandbox contract: order status by client ID returns an array, while order status by order ID returns an object. The client accepts exactly one matching order and never picks an unrelated one.

## Known limits of this deployment

- Render Free sleeps after 15 minutes without traffic. Reconciliation and snapshots pause until the next visit.
- No external alert destination is configured. Alerts go to the server log.
- Only one backend instance may use the Gemini API key at a time.

Later findings and fixes are in the [engineering audit](audit/README.md).
