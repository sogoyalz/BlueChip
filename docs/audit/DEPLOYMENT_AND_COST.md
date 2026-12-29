# Deployment and cost

Prices are from the providers' pages on December 29, 2026, for US East, before
tax. Check them again before buying anything.

| Option | Monthly | Always on | Notes |
|---|---|---|---|
| Render Free + Atlas Free (current) | $0 | No | Sleeps after 15 minutes. 17.3s cold start measured |
| Render Starter + Atlas Free | $7 | Yes | Same setup, no code change |
| Render Starter + Atlas Flex | $15 to $37 | Yes | 5 GB storage. Flex is $8, capped at $30 |
| Lightsail server, 512 MB to 1 GB | $5 to $7 | Yes | You patch the server and run Caddy |
| Lightsail container, 512 MB | $7 | Yes | Long-lived streams not confirmed in the documentation |
| ECS Fargate + load balancer | about $36 plus usage | Yes | Estimate below |

Fargate estimate, 730 hours: 0.25 vCPU at $0.04048 and 0.5 GB at $0.004445 is
$9.01. The load balancer is $16.43 before usage charges. Three public IPv4
addresses at $0.005 are $10.95; that rate is from an older AWS post. App Runner
is closed to new customers.

**Recommendation:** stay on Render. Move to Starter when real users have resting
orders, because the free host cannot reconcile while asleep. AWS is not
justified: it costs more or needs more upkeep, and the app can only run one
instance anyway.

## Before running more than one instance

Exchange nonces, the price cache, rate limits, the balance cache and stream
counts are all held in process memory. Two instances would send conflicting
nonces and double the rate limits. That state would need a shared store and a
single elected worker first.

## Live site, read-only

- Routes returned the expected status, including 401 for private endpoints
  and 404 for unknown API routes.
- Warm responses took 117 to 378 ms.
- Memory was 53 to 67 MB of a 512 MB limit.
- These checks were made before the audit fixes were deployed on December 29, 2026.
- They did not cover the exchange account. Its key is refused; see finding 21.

## Sources

[Render pricing](https://render.com/pricing) ·
[Render Node hosting](https://render.com/hosting/nodejs) ·
[Lightsail bundles](https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-bundles.html) ·
[Lightsail pricing](https://aws.amazon.com/lightsail/pricing/) ·
[Fargate pricing](https://aws.amazon.com/fargate/pricing/) ·
[Load balancer pricing](https://aws.amazon.com/elasticloadbalancing/pricing/) ·
[IPv4 charges](https://aws.amazon.com/blogs/networking-and-content-delivery/identify-and-optimize-public-ipv4-address-usage-on-aws/) ·
[App Runner](https://docs.aws.amazon.com/apprunner/latest/dg/what-is-apprunner.html) ·
[Atlas pricing](https://www.mongodb.com/pricing) ·
[Atlas Flex costs](https://www.mongodb.com/docs/atlas/billing/atlas-flex-costs/)
