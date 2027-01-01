# Managed native Selenium network policy

Every newly prepared native Selenium artifact carries the exact reviewed
`managed-policy.cjs` capability (`APPRAISE_NATIVE_SELENIUM_POLICY_V1`).
The same bytes are exported. Ordinary execution/export without the explicit
`APPRAISE_NATIVE_POLICY=1` supervisor flag does not create a network proxy or
enable this policy.

## Qualified HTTP scope

The distinct, explicitly owned [HTTPS synthetic fixture relay](./selenium-owned-https.md) does not change these HTTP guarantees or broaden ordinary HTTPS managed authorization.

- Explicit selected `APPRAISE_BASE_URL` with HTTP, numeric IPv4 loopback
  `127.0.0.1` and a port. HTTPS without separately configured owned relay material, other origins as target, unrestricted reviewed
  custom driver handlers and `APPRAISE_NATIVE_ALLOW_MUTATIONS=true` all fail
  before browser creation. `APPRAISE_ALLOW_CHANGES` is only artifact-level opt-in,
  not network mutation permission.
- Native Selenium WebDriver BiDi `network.beforeRequestSent` interception is
  installed before the target navigation. Same-origin GET/HEAD only, with
  matching native interception identity, may continue. Navigation in this
  managed lane is native WebDriver BiDi complete-readiness navigation; this
  avoids the classic ChromeDriver navigation/request-decision command queue
  deadlock. Ordinary export retains native classic WebDriver navigation.
- A managed-only owned HTTP loopback forward proxy additionally enforces the
  same destination/method at the wire, including requests lacking a page
  browsing context. No TLS interception, no CONNECT tunnel, no WebSocket
  upgrade, no request-body forwarding, no arbitrary filesystem access.
  Chrome is configured to use the proxy even for loopback. Unscoped non-loopback
  browser-internal attempts are physically denied and counted, not falsely
  attributed to an action. Native attributable unsafe events and loopback
  unsafe proxy attempts fail the case.
- Positive terminal policy receipt contains exact case ID, scope
  `http-loopback-get-head-v1`, continued native read request count, forwarded
  proxy read-attempt count and denied unscoped wire count. A consumer must
  require the exact policy-capable artifact, the explicit managed flag, terminal
  native pass, valid receipt, actual browser close acknowledgement and owned
  process drain. No receipt is fabricated for a denied/aborted case or ordinary
  export.

The owned fixture uses independent selected and external loopback servers.
It requires real GET/HEAD hits on the selected endpoint, actual service worker
readiness, and zero hits for external redirect/image/worker fetches, same-origin
POSTs and WebSocket upgrades. It also exercises the same bytes with policy off
for the positive export and policy-on cancellation while a native navigation
response body remains held open.

This is a bounded HTTP-loopback read policy, **not** a general authorization
system or a claim that arbitrary real-site Journeys are safe. GET can have
application-level side effects. General HTTPS, broader dynamic mutations, reviewed
custom code under the policy, arbitrary local file/artifact access, external
site qualification, non-HTTP browser channels beyond the tested blocked
requests and full Journey-specific action/route approval remain separate gates.
