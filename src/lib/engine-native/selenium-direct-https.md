# Direct verified HTTPS transport for native Selenium

An explicitly selected independent request transport, not the owned TLS relay
and not a claim that Chromium connected to the real HTTPS server. Tests still
execute native WebDriver Actions in a real browser; a protected Node HTTPS
request supplies each approved response through native WebDriver BiDi
`network.provideResponse`. No target leaf certificate or server private key
is required in the native test worker.

- Selection requires `APPRAISE_NATIVE_POLICY=1` and
  `APPRAISE_NATIVE_DIRECT_HTTPS_POLICY=authorized-request-v1` plus
  exact admitted `APPRAISE_NATIVE_DIRECT_HTTPS_TRUST_HASH`. A supplied
  `APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE` is only bounded public CA PEM from
  a private-owned no-follow file, not a target private key. With no supplied
  file, the explicit ordered Node builtin CA certificates are used, not
  augmented ambient trust. Digest: `sha256:` + lowercase hex SHA-256 of UTF-8
  prefix `appraise-native-direct-https-ca-v1\n` then ordered raw 32-byte
  SHA-256(CA X.509 DER) for each selected root certificate.
- Exact selected HTTPS origin, normal CA chain/hostname or IP verification
  in Node, isolated explicit agent, no redirects or automatic retries. DNS
  host resolution is pinned to a validated public IPv4 address for the case;
  private/mixed/reserved or IPv6 answers fail closed. A literal 127.0.0.1
  fixture requires explicit port, a custom public CA and separate
  `APPRAISE_NATIVE_DIRECT_HTTPS_OWNED_LOOPBACK=1`. The owned flag is
  refused for any other hostname (including localhost). The actual native
  qualification exercises only the disposable loopback fixture, not arbitrary
  real websites.
- Before any browser navigation, install global native network interception
  and a deny-all browser wire proxy (no CONNECT or WebSocket forwarder),
  disable direct DNS/QUIC and non-proxied WebRTC, and bypass native cache.
  Every approved top-level-context request is forwarded independently by
  verified Node HTTPS; unknown/background/worker/frame requests are not
  forwarded. The pinned native Selenium CDP channel additionally observes
  WebSocket/WebTransport creation and selected-origin service/worker targets
  so unsupported attempts count as policy failures, not product assertions.
  It is observational only, never a request-forwarding fallback. Browser
  traffic without interception cannot use the proxy to escape. No browser certificate bypass flags.
- GET/HEAD only, or exactly one explicitly reviewed, separately consented
  bounded POST. The actual native request body comes from BiDi, the exact
  selected origin/method/path scope is approved by the authenticated broker,
  and a verified upstream response, not a UI decision or replay, establishes
  actual one-use consumption. The retained shared native pointer activation
  helper binds browser request initiation timestamps to the reviewed native
  dispatch interval (original 50ms tail) and separately bounds callback
  delivery drain; it never trusts a page clock or grants late initiation.
  No raw grant header is forwarded.
- Bounded response: maximum 2 MiB per response, 16 MiB / 128 requests per case,
  explicit identity encoding, bounded headers, no redirects, no cookies or
  credential-bearing request headers, no custom Actions or managed credential
  mode. Browser responses are fulfilled only after certificate verification and
  response validation. A cookie-bearing or compressed/oversized response is
  rejected, not silently translated. Browser timing, server TLS security
  details, cookie/session/authentication behavior, cross-frame/worker network,
  streaming, downloads, and browser security protocol equivalence are outside
  this bounded response-fulfillment qualification.

Distinct evidence scopes `https-direct-authorized-read-v1` and
`https-direct-authorized-per-request-v1` carry `directTrustHash`,
`directTrustMode`, authorized/actual upstream/fulfilled response counts,
`tlsVerifiedRequests`, response bounds and opaque permission request and
consumed IDs for the separately approved write. Legacy browser relay
continued/proxied counters remain zero. A failed assertion is valid only when
all required direct trust evidence agrees; an infrastructure or policy
denial cannot become a product pass. No claim of general production
authorization or implicit application admission follows from this engine
qualification.

## Explicit ephemeral session scope

Anonymous direct mode stays cookie-denying. Separately admitting
`APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY=ephemeral-exact-origin-cookie-v1`
allows exactly one opaque, host-only session cookie created by the selected
origin's independently verified, bounded HTTPS response. Secure, HttpOnly
and explicit Path=/ are mandatory; Domain, expiry, rotation, duplicates and
unsupported attributes fail closed. The cookie is retained only in the worker
for this case, never browser storage, child environment, source, export,
permission metadata or receipt. Session upstream dispatch is serialized.
Subsequent exact-origin requests may carry this private cookie; browser
Cookie/Set-Cookie input remains forbidden. Header stripping and exact
known raw/URI token checks refuse a reflected value before browser fulfillment
or upstream/browser-supplied request authorization. A hostile origin may
transform its own token in arbitrary ways: this is not generic information-flow
protection against a hostile origin. No credential filling, general login,
SSO, cookie rotation, browser-cookie equivalence or cross-origin session
propagation is qualified. The one-write-per-case permission and no-redirect
boundary remains unchanged.

Distinct `https-direct-session-authorized-read-v1` and
`https-direct-session-authorized-per-request-v1` receipts add only bounded
`directSessionPolicy`, `directSessionAcceptedCookies`,
`directSessionCookieRequests`, `directSessionStrippedCookieResponses` and
`directSessionRejectedCookies` counters. Explicit admitted mode and trust hash
are checked by the parser; no raw cookie/token or header appears in evidence.
Any validation failure closes the ephemeral jar and fails the case.
Managed direct-only ChromeDriver uses page-load strategy `none` to avoid a
classic element command holding the driver queue while native BiDi must fulfill
a paused navigation request. This does not admit incomplete navigation: the
worker binds each bounded top-context navigation ID to its actual native start,
exact verified document response fulfillment, native load, and current context
URL; mismatched, duplicate, aborted or incomplete navigation fails closed.
A bounded post-pointer settlement barrier handles immediate script navigation,
and a read assertion/wait crossing a new navigation epoch is not treated as
valid evidence of the new document. A browser-originated request still never
uses direct network access. This scope does not promise that a future delayed
script will initiate navigation after the bounded observation window.
