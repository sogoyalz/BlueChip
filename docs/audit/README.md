# Engineering audit, December 2026

| Report | Contents |
|---|---|
| [Findings](FINDINGS.md) | Fixed problems from both passes, and what is still open |
| [Evidence](EVIDENCE.md) | Order, money, performance and failure results |
| [Deployment and cost](DEPLOYMENT_AND_COST.md) | Live checks, Render and AWS options |

**Verdict:** good for a public sandbox demo and strong as a portfolio project.
Not suitable for real money. The main weakness is that prices on screen come from
Gemini's live market while orders fill on its sandbox.

**Live site, December 29, 2026: trading does not work.** The exchange refuses the
server's API key, so balances and orders fail there. Prices, charts, sign-up and
order history work. See finding 21.

**Not verified:** no order was sent to the real Gemini sandbox during this audit.
Order results come from a local exchange simulator through the real signed client.
Physical phones and long browser sessions were not tested.

**Second pass:** the whole project was reviewed again on December 29, 2026, after
the first fixes went live. It found 19 more problems. 18 are fixed; the live
key is the other.

**After the audit:** password recovery by one-time code, password change, CSV
export of orders, saved watchlists, a linter, and a 27% smaller first load of the dashboard's code
(222 to 163 kB compressed). The browser tests now also pass in Firefox and WebKit on
GitHub, and the flagged test packages are updated. Outdated reasons in the scorecard were
corrected, but the scores and page speeds are from the audit and were not redone.

## Tests

| Component | Executed | Passed | Failed |
|---|---|---|---|
| Backend | 521 | 521 | 0 |
| Dashboard | 260 | 260 | 0 |
| Landing site | 39 | 39 | 0 |
| Browser journeys, Chromium | 41 | 41 | 0 |
| Browser journeys, WebKit | 41 | 41 | 0 |
| Browser journeys, Firefox (on GitHub, before the test package update) | 41 | 41 | 0 |
| Production image over HTTPS | 2 | 2 | 0 |
| Backup and restore rehearsal | 1 | 1 | 0 |
| Layout, 2 browsers (first pass) | 288 | 288 | 0 |

No tests were skipped. The audited version also passed from a clean clone. Firefox
cannot start on the test machine, so it runs on GitHub only.

## Features

| Feature | Status |
|---|---|
| Sign up, log in, log out, session revocation | PASS |
| Session ended elsewhere, or server unreachable | FIXED AND VERIFIED |
| Market and limit orders, cancel | SIMULATOR VERIFIED. FAIL on the live site: key refused |
| Duplicate prevention | SIMULATOR VERIFIED |
| Recovery of unconfirmed orders | SIMULATOR VERIFIED. An operator can close orders the exchange never received |
| Order history, filters, paging, ownership | FIXED AND VERIFIED |
| Balances, holds and valuation | SIMULATOR VERIFIED. FAIL on the live site: key refused |
| Live prices and delay warnings | FIXED AND VERIFIED |
| Candles | FIXED AND VERIFIED |
| Tabs left open during a deploy | FIXED AND VERIFIED |
| Order book | PASS: all ten live books sorted and not crossed |
| Staying up during a database outage | PASS |
| Phone and tablet layouts | FIXED AND VERIFIED, emulated sizes only |
| Current behaviour against the real sandbox | BLOCKED until the key is replaced |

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
| Authentication | 80 | No reset by email; addresses are not verified |
| Gemini integration | 70 | The live key is refused |
| Order execution | 80 | Market orders often cannot fill |
| Idempotency | 95 | Not rechecked against the real sandbox |
| Reconciliation | 86 | Pauses while asleep |
| Financial accuracy | 94 | Valuation uses live prices for sandbox holdings |
| Market data streaming | 91 | Single process |
| Order book | 90 | Live market, not the sandbox |
| Candles | 92 | Not compared with a second source |
| Portfolio | 82 | Shared between users; gaps while asleep |
| User experience | 84 | Screen and fill prices differ |
| Mobile | 85 | No physical device tested |
| Accessibility | 90 | Automated scans only |
| Performance | 82 | Large first load on slow networks |
| Reliability | 68 | A refused key went unnoticed for days; no alert delivery |
| Privacy and defensive controls | 88 | Inline styles are still allowed |
| Automated testing | 94 | No physical devices; nothing run against the real sandbox |
| CI/CD | 88 | Deploys are started by hand; no image scanning |
| Render deployment | 60 | Trading is down; 17s cold start |
| AWS readiness | 60 | Container is ready; nothing is provisioned |
| Documentation | 88 | The project guide was only partly rechecked |
| Maintainability | 86 | Two test packages are pinned until Jest updates |
| Sandbox production readiness | 60 | Needs a working key and alerts |
| Internship portfolio value | 92 | Fix the live key before showing it |

## Direct answers

1. **Works end to end?** Yes, against the simulator. On the live site, no: the
   exchange key is refused.
2. **Cloneable from scratch?** Yes.
3. **Docker reliable?** Yes, in every failure tried.
4. **MongoDB preserves everything?** Orders are saved before they are sent, and a
   test restore matched. The production backup was not tested.
5. **Authentication reliable?** Yes. Passwords are recovered with a saved code, not by
   email.
6. **Website works?** Yes.
7. **Dashboard works?** Yes, but on the live site balances and orders fail.
8. **Live data reliable?** Yes. The false delay warnings are fixed here.
9. **Candles accurate?** They are consistent and match the feed's rules. They
   were not compared with a second source.
10. **Order book accurate?** Sorted and not crossed for all ten markets. It shows the live
    market, not the sandbox where orders fill.
11. **Trading calculations accurate?** Yes, no differences in 40,000 random cases.
12. **Duplicates prevented?** Yes. 20 simultaneous copies made one order.
13. **Unknown orders recovered?** Yes. If the exchange never received one, an
    operator can close it.
14. **Reconciled after restarts?** Yes, once the server is awake.
15. **Available balances correct?** Yes, holds are subtracted.
16. **Portfolio valuations accurate?** The arithmetic is. Prices are live market
    prices, so sandbox proceeds may differ.
17. **Shared account explained honestly?** Yes, after copy corrections.
18. **Handles exchange outages?** Yes, in simulation.
19. **Mobile works?** Yes at emulated sizes.
20. **Render reliable?** The host is, when awake. The app's exchange key is not
    working.
21. **AWS justified?** No.
22. **Ready for public sandbox users?** Not until the key is replaced. Then as a
    demo.
23. **What would a fintech engineer criticise?** Two price sources, one shared
    account, no ledger, no alerting, and one process holding critical state.
24. **What would a senior engineer improve?** Alert delivery, an always-on
    instance and a ledger, before any new feature.
25. **Strong internship project?** Yes. Safe retries and recovery from lost
    replies are the parts to talk about.
26. **Ten most important improvements?** Below.

## Next ten improvements

1. Replace the live exchange key.
2. Send alerts somewhere a person will see them.
3. Repeat the sandbox order check with authorised test funds.
4. Move to an always-on instance once people keep resting orders.
5. Run backups somewhere other than one laptop.
6. Add password reset. Done with recovery codes; email needs a provider.
7. Reduce the dashboard's first load. Done in part.
8. Add a linter. Done.
9. Test on a physical phone.
10. Test in Firefox. Done on GitHub.
