# Native Selenium protected credentials on owned HTTPS

This is a separate managed **synthetic owned TLS fixture qualification**,
building on the independently qualified [verified two-boundary TLS relay](./selenium-owned-https.md).
It does not enable generic production login, require user-owned website keys,
or weaken browser certificate validation.

- Explicit runtime mode `APPRAISE_NATIVE_CREDENTIAL_MODE=brokered-https-loopback-v1`
  requires the matching owned HTTPS relay mode, exact admitted trust digest and
  private CA/leaf/key directory. HTTP credential modes cannot be selected on
  HTTPS, HTTPS credential mode cannot be selected on HTTP, and ambient or
  portable username/password inputs are refused in this HTTPS scope.
- The same one-use private broker protocol issues a credential only after
  actual trusted selected-origin navigation and native/wire network drain.
  One request binds version, opaque request/case/environment IDs, the exact
  HTTPS origin and private socket authorization. Browser child processes get
  neither fixture TLS paths nor credential tokens or ambient credentials.
- DOM-only mode activates the native request and independent decrypted wire
  shield before filling a real top-level configured username/password input.
  All post-fill network attempts are rejected, including same-origin reads,
  form/beacon/fetch writes, WSS and outside-origin requests. Protected source
  cannot capture screenshots, store values or otherwise export secrets.
- The separately reviewed auth source binds *one* exact submission path and
  two native credential fills before one click. It accepts only canonical
  bounded JSON username/password bytes, requires a separate one-use approval
  for the exact POST, validates the private body hash at the wire, and strips
  browser request headers down to fixed upstream HTTP headers. No credential
  values appear in consent metadata, source, native report, stdout/stderr or
  staged files. Redirects, replays, concurrent/late attempts, altered paths,
  query values, extra fields or headers and oversized/noncanonical bodies
  fail closed. The peer target fixture observes at most one authorized POST.
- Native policy receipts are distinct:
  `https-loopback-credential-dom-v1` and
  `https-loopback-credential-auth-v1`. Both require
  `credentialMode=brokered-https-loopback-v1`,
  `tlsTrustHash`, exact credential request UUID, actual fill count,
  positive native/verified-proxy read evidence. The auth receipt independently
  requires the exact one-use permission request and consumption UUIDs and
  coherent counters. Wrong credentials may establish a failed assertion with
  valid scope evidence; refusal, cancellation, egress or invalid TLS trust
  cannot be projected as a product verdict.
- AppraiseJS coordinator integration requires a separate exact selected
  environment/trust-scope/credential-issue and permission ledger check; this
  engine-specific scope alone is not shared application admission. The same
  reviewed native source bytes are portable, but ordinary exported HTTPS
  credential execution must not silently activate ambient/managed credentials.

The owned fixture covers correct/wrong credential DOM and auth, actual
WebDriver closure, malformed broker response, pending and post-fill cancellation,
exact one-use approved POST, forbidden redirects, replay and egress attempts,
missing or rotated trust, untrusted browser CA and mismatched upstream leaf.
