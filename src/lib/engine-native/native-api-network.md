# Native API and network Actions (v1)

These are new engine-native Actions, not replacements for the historical 127
stock definitions. Review-time preparation emits direct named functions plus
literal validated inputs in the ordinary Playwright Test or Node/WebDriver
source. Managed Run, portable Export and CI use those same bytes. There is no
request-time compiler, generic executable dispatch, or Playwright/Selenium
fallback.

## Precise contracts

- **GET, HEAD, POST, PUT, PATCH, DELETE:** one request to the user-selected
  anonymous independent test environment at an exact canonical origin-relative
  path. Query scalars and explicit non-sensitive headers are bounded JSON
  fields. POST/PUT/PATCH have explicitly reviewed JSON payloads. Requests have
  an eight-second deadline; redirects are not followed; only explicitly
  allowed request headers are accepted; no ambient auth, cookie state, arbitrary
  external origin or protected credential field is admitted. The selected
  environment is still bound by the actual application run/CI review. Writes
  require explicit `APPRAISE_ALLOW_CHANGES=true`.
- **Status, header, JSON equality, JSON existence, typed extraction:** each API
  response is retained in a private case-local opaque `apiResponse`, not
  printed or written into a report. JSON-pointer comparison is type-sensitive;
  non-JSON bodies cannot accidentally count as missing JSON fields. Extracted
  string/number/boolean/string[] values are bounded and marked observed;
  protected field names and recognizable secret values are refused. A report
  carries ordinary step identity and pass/fail status, not actual payloads.
- **Browser mocks:** exact selected-origin URL and method, active page or top
  browsing context only, with bounded synthetic JSON final response or native
  network failure. Exact expected hit count (1 to 16), optional deterministic
  delay (0 to 2000 milliseconds), explicit hit assertion, and explicit remove.
  Wrong-method, duplicate/excess or navigational matches are refused, never
  forwarded by the reviewed intercept. Case failure/cancellation aborts pending
  delays and tears down the case's native subscriptions/routes.
- Playwright uses a private native `APIRequestContext` and `page.route`.
  Selenium uses Node's standard `http/https.request` with an AbortSignal and
  WebDriver BiDi `network.addIntercept/provideResponse/failRequest/removeIntercept`.
  No browser cookies enter API clients in this first anonymous slice. Selenium
  streams responses into a 1 MiB cap. Playwright's native context buffers its
  response internally; oversized or encoded completed responses are refused,
  but this is not a streaming memory quota.
- Current advanced native scope is anonymous independent only. Managed
  Journey transport/permission broker, configured or generated passwords, and
  reviewed/custom extensions cannot be mixed with these Actions. Do not treat
  a successful independent test as proof of managed Journey, authenticated API
  sessions, or unrestricted cross-origin API support.

## Registry and integration

`nativeApiNetworkCatalogDescriptors` supplies named published inputs, defaults,
constraints, safe examples, runtime and outputs. `nativeApiNetworkImplementationMaterial(id)`
binds actual common helper sources, engine-specific named functions and
engine dependency locks to the source-owned native Action identity. Do not
manufacture Cucumber handlers for these definitions or mutate legacy hashes.

The typed scenario/resource model can later use explicit session-auth resource
references and native setup/teardown. API-first standalone artifact preparation
is supported by both engines. The coordinating integration must wire the
source-owned native registry, saved scenario/Chat/authoring discovery, proper
review-time permission classification and exact retained artifacts into the
ordinary application paths. This isolated branch does not independently claim
those app paths have been integrated.

## Qualification

The independent qualification workflow tests every advanced Action ID on
an actual owned HTTP/browser fixture for each engine. It verifies method/body,
typed extraction consumed in a real browser field, synthetic response and
native request failure, expected delays, unmock restoration of real upstream
requests, unchanged reviewed/exported copies, actual mismatching fixture,
mutation refusal and managed-policy refusal. A separate installed native
transport probe verifies redirect refusal, bounded and invalid responses, and
the connection actually closes when the owned portable process is cancelled.

## Scoped API client identity (separate qualification)

A credential-protected case may declare named `apiClients` with an identity ref and explicit method/path/query scopes. A request selects its client with `clientRef`; credentials are passed privately at invocation, never as Action literals, exported files, logs or browser-child environment. Bearer and Basic are independently implemented on the two native transports. The first credential qualification is deliberately limited to exact owned HTTP loopback fixtures, API-only flat cases, explicit mutation approval, no redirects, no cookie/session reuse, no managed Journey/custom/flow/capture combination. The manifest and approval hash bind project, exact artifact, exact selected origin, references and request scope; the invocation must obtain separate explicit approval and a matching complete grant. The runtime refuses unexpected credentials and unapproved origin or scope, and rejects a response echo of the supplied credential rather than publishing it. This is not qualification of arbitrary external credential transmission, OAuth/SSO, browser identity sharing, or authenticated production environments. App-level credential authoring and launch grant integration must be qualified separately before advertising in-app support.

### Optional CI reference review

An authenticated native API artifact can propose deterministic, value-free GitHub secret aliases only from a previously verified independent owned-loopback target review. The separate CI mapping approval binds the complete artifact hash, project, exact base URL, target review hash, manifest and resource references. The mapping produces only literal GitHub secret references for private env keys; actual values must be supplied by the owner via the CI secret facility, not AppraiseJS or retained export. The workflow wrapper must require the exact reviewed loopback base URL and explicit data-change dispatch; this mapping is neither a credential grant nor a mutation approval. No OAuth, external HTTPS, managed Journey or session-auth combination is admitted. A synthetic runner-local fixture qualifies provider-reference substitution; no real GitHub secrets are created or read.
