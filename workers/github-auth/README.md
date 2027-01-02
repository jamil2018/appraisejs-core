# AppraiseJS GitHub authorization service

Only the operator deploys this Worker. End users choose **Connect GitHub** in Repository.

## One-time setup

1. Verify that the Workers & Pages account subdomain is `hasnatjamil2018.workers.dev`.
   The Worker uses its standard workers.dev address and requires no custom DNS records.
2. [Register a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app)
   called **AppraiseJS Automation**. Choose **Any account**. Use `https://appraisejs.dev/` for the homepage,
   `https://appraisejs-github-auth.hasnatjamil2018.workers.dev/github/callback` for the exact OAuth callback and
   `https://appraisejs-github-auth.hasnatjamil2018.workers.dev/github/setup` for the setup URL. Enable redirect on update and token expiration.
   Disable wildcards, OAuth during installation, device flow and webhooks. Request **Contents** and **Workflows**
   read and write, with the required read-only **Metadata**. Leave other permissions off.
3. In General, note the public URL slug and Client ID. Under **Credentials → New secret**, generate a client secret and save it securely.
   No App private key or personal access token is needed. Never paste credentials into chat or the local app.
4. From the repository root with Node 22.12+ or 24, run these commands.

```sh
npm --prefix workers/github-auth ci
npm --prefix workers/github-auth test
npm --prefix workers/github-auth run check
npm --prefix workers/github-auth run setup
```

The setup command signs in through Wrangler, displays accounts and asks for the Workers account ID.
Verify the slug and domain before confirming deployment. Enter the client secret only at the hidden prompt.
The script passes four secrets to Wrangler in a restricted temporary file and removes it on exit.
It generates a random 256-bit handoff key. Use **setup only for initial provisioning**.
For subsequent code updates, run `npm --prefix workers/github-auth run deploy` in the same account.
Rotate the client secret with `npx wrangler secret put GITHUB_CLIENT_SECRET` inside this directory before
revoking the previous secret. Replacing HANDOFF_KEY invalidates pending flows and saved refresh credentials.

## Verify and operate

Check `https://appraisejs-github-auth.hasnatjamil2018.workers.dev/health` for service `appraisejs-github-auth` and version 1 after TLS activation.
Health verifies configuration presence only. Use Connect GitHub from a local test project, select just a disposable
repository, authorize and verify the picker shows the granted repository. Cancel a second flow and check the
original destination is preserved. A connection alone must leave Git untouched.

The Worker uses separate installation and OAuth state, encrypted browser cookies and a 90-second encrypted
ticket bound to a local PKCE verifier. GitHub consumes the single-use authorization code. The Worker processes
tokens in memory and encrypts refresh tokens before returning them. No persistent token database is used.
Keep request logging, query capture and tracing disabled. Apply Cloudflare rate limits to the start and token
endpoints before public rollout. Never log codes, cookies, tickets, request bodies or token responses.
