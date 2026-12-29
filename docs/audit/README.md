# Engineering audit, December 2026

| Report | Contents |
|---|---|
| [Findings](FINDINGS.md) | 20 fixed problems, and what is still open |
| [Evidence](EVIDENCE.md) | Order, money, performance and failure results |
| [Deployment and cost](DEPLOYMENT_AND_COST.md) | Live checks, Render and AWS options |

**Verdict:** good for a public sandbox demo and strong as a portfolio project.
Not suitable for real money. The main weakness is that prices on screen come from
Gemini's live market while orders fill on its sandbox.

**Not verified:** no order was sent to the real Gemini sandbox during this audit.
Order results come from a local exchange simulator through the real signed client.
Firefox, physical
phones and long browser sessions were not tested.

**After the audit:** the fixes were deployed on December 29, 2026. The order ticket
was then changed to show sandbox prices and warn when a market order can't fill.
The test counts and scores below are from the audit itself.

## Tests

| Component | Executed | Passed | Failed | Blocked |
|---|---|---|---|---|
| Backend | 456 | 456 | 0 | 0 |
| Dashboard | 220 | 220 | 0 | 0 |
| Landing site | 35 | 35 | 0 | 0 |
| Browser journeys, Chromium | 32 | 32 | 0 | 0 |
| Browser journeys, WebKit | 32 | 31 | 1 | 0 |
| Browser journeys, Firefox | 0 | 0 | 0 | 32 |
| Container over HTTPS | 1 | 1 | 0 | 0 |
| Layout, 2 browsers | 288 | 288 | 0 | 0 |

No tests were skipped. The WebKit failure is explained in the findings. A clean
clone of the code fixes installed in 27 seconds and passed every suite; the
dependency updates came afterwards and were tested in the working copy.
Backend coverage before the fixes was 87% of statements and 83% of branches.

## Features

| Feature | Status |
|---|---|
| Sign up, log in, log out, session revocation | PASS |
| Session ended elsewhere, or server unreachable | FIXED AND VERIFIED |
| Market and limit orders, cancel | SIMULATOR VERIFIED |
| Duplicate prevention | SIMULATOR VERIFIED |
| Recovery of unconfirmed orders | SIMULATOR VERIFIED. Orders the exchange never received stay unresolved |
| Order history, filters, paging, ownership | PASS |
| Balances, holds and valuation | PASS |
| Live prices and delay warnings | FIXED AND VERIFIED |
| Candles | PASS |
| Order book | PARTIALLY VERIFIED: live BTC only |
| Staying up during a database outage | PASS |
| Phone and tablet layouts | FIXED AND VERIFIED, emulated sizes only |
| Current behaviour against the real sandbox | EXTERNAL VERIFICATION REQUIRED |

## Scorecard

Scores are judgements based on the evidence, out of 100.

| Area | Score | Main deduction |
|---|---|---|
| Overall engineering | 85 | Screen and fill prices come from different markets |
| Architecture | 84 | Single instance only |
| Development environment | 92 | Exchange features need your own sandbox key |
| Docker | 90 | No image scanning |
| MongoDB | 87 | Free tier; backups depend on one laptop |
| Backend | 88 | Some state lives only in memory |
| Landing site | 84 | 2.9s to main content on slow phones |
| Dashboard | 84 | 4.1s on slow phones |
| Authentication | 80 | No password reset or email verification |
| Gemini integration | 82 | Not rechecked against the real sandbox |
| Order execution | 80 | Market orders often cannot fill |
| Idempotency | 93 | First retry replays a definite refusal |
| Reconciliation | 80 | Pauses while asleep; no manual resolution |
| Financial accuracy | 94 | Valuation uses live prices for sandbox holdings |
| Market data streaming | 88 | A quiet book reads as delayed |
| Order book | 84 | Only BTC checked live |
| Candles | 90 | Duplicate refetches when the cache expires |
| Portfolio | 82 | Shared between users; gaps while asleep |
| User experience | 80 | Price difference needs showing in the ticket |
| Mobile | 85 | No physical device tested |
| Accessibility | 90 | Automated scans only |
| Performance | 82 | Large first load on slow networks |
| Reliability | 76 | Free host sleeps; no alert delivery |
| Privacy and defensive controls | 84 | No content security policy |
| Automated testing | 93 | Chromium only in CI |
| CI/CD | 86 | New image job has not run on GitHub yet |
| Render deployment | 78 | 17s cold start |
| AWS readiness | 60 | Container is ready; nothing is provisioned |
| Documentation | 88 | The project guide was only partly rechecked |
| Maintainability | 86 | No linter |
| Sandbox production readiness | 78 | Sleep, alerts and unresolved orders |
| Internship portfolio value | 92 | Fix the price difference before showing it |

## Direct answers

1. **Works end to end?** Yes, against the simulator. The real sandbox was last
   checked in October.
2. **Cloneable from scratch?** Yes.
3. **Docker reliable?** Yes, in every failure tried.
4. **MongoDB preserves everything?** Orders are saved before they are sent, and a
   test restore matched. The production backup was not tested.
5. **Authentication reliable?** Yes, without password recovery.
6. **Website works?** Yes.
7. **Dashboard works?** Yes.
8. **Live data reliable?** Yes. The false delay warnings are fixed here.
9. **Candles accurate?** They are consistent and match the feed's rules. They
   were not compared with a second source.
10. **Order book accurate?** Sorted and not crossed for BTC. It shows the live
    market, not the sandbox where orders fill.
11. **Trading calculations accurate?** Yes, no differences in 40,000 random cases.
12. **Duplicates prevented?** Yes. 20 simultaneous copies made one order.
13. **Unknown orders recovered?** Yes, if the exchange received them.
14. **Reconciled after restarts?** Yes, once the server is awake.
15. **Available balances correct?** Yes, holds are subtracted.
16. **Portfolio valuations accurate?** The arithmetic is. Prices are live market
    prices, so sandbox proceeds may differ.
17. **Shared account explained honestly?** Yes, after copy corrections.
18. **Handles exchange outages?** Yes, in simulation.
19. **Mobile works?** Yes at emulated sizes.
20. **Render reliable?** Yes when awake.
21. **AWS justified?** No.
22. **Ready for public sandbox users?** As a demo.
23. **What would a fintech engineer criticise?** Two price sources, one shared
    account, no ledger, no alerting, and one process holding critical state.
24. **What would a senior engineer improve?** Manual order resolution, alerting
    and a content security policy, before any new feature.
25. **Strong internship project?** Yes. Safe retries and recovery from lost
    replies are the parts to talk about.
26. **Ten most important improvements?** Below.

## Next ten improvements

1. Show the sandbox bid and ask in the order ticket. Done after the audit.
2. Let an operator close orders the exchange never received.
3. Send alerts somewhere a person will see them.
4. Move to an always-on instance once people keep resting orders.
5. Add a content security policy.
6. Run backups somewhere other than one laptop.
7. Repeat the sandbox order check with authorised test funds.
8. Add password reset.
9. Reduce the dashboard's first load.
10. Run WebKit in CI and add a linter.
