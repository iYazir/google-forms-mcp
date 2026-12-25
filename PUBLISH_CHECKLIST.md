# Publishing checklist

Work through the sections in order. Marketplace rules change, so follow the linked page if it differs. Last checked: 24 December 2026.

## 1. GitHub, website and npm

- [x] Push to `https://github.com/iYazir/google-forms-mcp` (public). Check that `.env`, `client_secret*.json` and `sessions.enc*` are not included.
- [ ] In **Settings > Pages**, publish from `main`, folder `/docs`. This gives the pages Google needs:
  - Home: `https://iyazir.github.io/google-forms-mcp/`
  - Privacy: `https://iyazir.github.io/google-forms-mcp/PRIVACY.html`
  - Terms: `https://iyazir.github.io/google-forms-mcp/TERMS.html`
- [x] Run `npm login`, then `npm publish --access public`. Lint, build and tests run first. Versions 1.2.0 and 1.3.0 were published on 24 December 2026, and 1.3.1 on 25 December. For the next one, raise the version first. npm asks for two-factor approval in the browser each time, and shows a `0.0.0-stage` placeholder while it processes a new package.

## 2. Host the remote server

- [ ] Deploy to Cloudflare for free (see the README), or the `Dockerfile` to another host with a fixed HTTPS address.
- [ ] Set `PUBLIC_BASE_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `TOKEN_ENCRYPTION_KEY`. Outside Cloudflare, use Firestore, or sign-ins are lost on every restart.
- [ ] In Google Cloud, add `<PUBLIC_BASE_URL>/oauth/callback` as an authorised redirect URI, and remove temporary tunnel addresses.
- [x] Check that `/health` returns 200 and that `/mcp` returns 401 without sign-in.

## 3. Google OAuth verification

The two Forms scopes are treated here as **sensitive**, and `drive.file` as **non-sensitive**. None is restricted. Google's [verification page](https://support.google.com/cloud/answer/13464321) applies the security assessment (CASA) to restricted scopes only. In the console's **Data Access** page, confirm that nothing appears under "restricted" before submitting. Never add `drive` or `drive.readonly`: they are restricted.

- [x] **Branding:** app name `Forms MCP`, logo `assets/logo-120.png`, support email, and the home, privacy and terms links from step 1. Do not use "Google" in the app name. Google rejected an earlier logo that looked like a form page, because it "does not uniquely identify your brand". The current one passed.
- [x] **Domain:** on 24 December 2026 Google verified the branding with the free `workers.dev` address, after a Search Console **URL prefix** check with an HTML tag. Keep that tag live: every deploy must set `GOOGLE_SITE_VERIFICATION`. The later data access review may still ask for a [Domain property proved with a DNS record](https://support.google.com/cloud/answer/13804266), which a `workers.dev` address cannot provide. Only then would you need your own domain.
- [x] **Data Access:** add only the three scopes below, with these justifications.
- [x] **Old domains:** remove unused entries, such as temporary tunnel addresses, from **Branding > Authorized domains**.
- [x] **Audience:** the app is in production and its branding is published.
- [x] **Submission:** submitted in the **Verification Center** on 24 December 2026 with the demo video. Google shows the data access as under review. It says to expect a first email within 3 to 5 days, and that the review can take up to 4 to 6 weeks.
- [ ] **During the review:** answer Google's emails promptly. Do not change the publishing status or the user type, because Google warns that this can delay the review.

Before approval, a published app shows Google's "unverified app" warning and accepts [100 users in total](https://support.google.com/cloud/answer/13463817). That count covers the project's whole life and cannot be reset.

### Scope justifications

`https://www.googleapis.com/auth/forms.body`

> Forms MCP lets users create and edit Google Forms by describing them to an AI app. This scope is needed to create a form, add and change its questions and settings, publish it, and read its structure so that responses can be shown under the right questions. forms.body.readonly is not enough because it cannot create, edit or publish forms.

`https://www.googleapis.com/auth/forms.responses.readonly`

> Users ask the app to list, summarise or export the responses to their own forms. This scope is needed to read those responses. It is read-only and is the narrowest scope that gives access to responses. Responses are returned to the user's connected AI app and are not stored by our server.

`https://www.googleapis.com/auth/drive.file`

> Users ask the app to list, copy, share and delete the forms they made with it. The Forms API has no methods for this, so the Drive API is needed. drive.file is the narrowest scope that works: it reaches only files made with our app. Deleting moves a form to the trash and never erases it.

### Answers for likely review questions

| Question | Answer |
| --- | --- |
| What is stored? | Encrypted Google tokens, connected app registrations and short links. Not form content or responses. |
| Who receives Google data? | The user, through the AI app they connected. Cloudflare hosts the service. |
| Is data used to train AI? | Not by Forms MCP. The privacy policy says so. The connected AI app follows its own policy, and the user chooses that app. |
| How does a user agree? | Our page names the app that is asking and lists the access. Google's consent screen follows. |
| How does a user stop? | They remove access at `myaccount.google.com/connections`. |

### Demo video

Upload to YouTube as **Unlisted**. Use English on screen, and forms with made-up data only. The submitted video runs for 2 minutes. It shows real screens step by step, with the page address and client ID written beside them. If Google asks for a new one, record it continuously with the address bar visible.

- [x] Show the home page and say what the app does.
- [x] Connect the server in an AI app and show our "Allow access to Google Forms?" page.
- [x] Show Google's consent screen with the app name and all three permissions. Set its language to **English**. The address bar must show the **OAuth client ID** (the submitted video shows it as text instead).
- [x] `forms.body`: ask for a form, then open the published form.
- [x] `forms.responses.readonly`: ask for a summary of its responses.
- [x] `drive.file`: copy the form, then move the copy to the trash.
- [ ] Optional: show how to remove access at `myaccount.google.com/connections`. The submitted video does not include this.

## 4. Free directories

### Official MCP Registry

- [x] Publish to npm first. The registry checks `mcpName` in the published package.
- [ ] Optional, once hosted: add the remote address to `server.json`, after `packages`:
  ```json
  "remotes": [{ "type": "streamable-http", "url": "https://<YOUR-SERVER>/mcp" }]
  ```
- [x] Published versions 1.2.0 and 1.3.0 on 24 December 2026, and 1.3.1 on 25 December. For the next version, publish to npm first, then run the **Publish to MCP Registry** workflow in GitHub Actions. It needs no secret or sign-in.

### Google Antigravity Marketplace

- [x] Add `.antigravity-plugin/plugin.json` and `mcp_config.json`, following Google's [plugin guide](https://antigravity.google/docs/build-plugins).
- [x] Run `agy plugin validate --strict .` with the Antigravity command line. It passed on 24 December 2026.
- [x] Submitted the Antigravity Plugin Interest Form linked at the end of that guide on 24 December 2026. Google has not replied yet.
- [x] Tested sign-in and one tool call with the live server: Claude Code and Codex on 24 December 2026, Antigravity on 25 December.

### Gemini CLI extension gallery

- [x] Add `gemini-extension.json`. `gemini extensions validate .` passes.
- [ ] After Google approves the app, add the `gemini-cli-extension` topic to the repository. Google's crawler then lists it by itself. Waiting avoids using up the 100 early sign-ins.

### mcp.so and PulseMCP

- mcp.so now charges $69 or more for a listing, so it is skipped.
- PulseMCP has paused submissions. It takes entries from the official registry, so publish there and check back.

### Glama

- [ ] Glama indexes GitHub and the official registry, so the listing may appear by itself. Otherwise, use **Add Server** at <https://glama.ai/mcp/servers>.
- [ ] Claim the listing from its admin page. `glama.json` already names `iYazir` as maintainer.

### Smithery: no longer accepts servers this way

Smithery joined Arcade. Its accounts, API, command-line tool and hosting [closed on 31 October 2026](https://smithery.ai), and it is now a curated directory. A `smithery.yaml` would have no effect, so this repository does not include one.

## 5. Paid marketplaces

Finish Google verification first. Until then, everyone who signs in sees a Google warning, and at most 100 people can ever do so.

### MCPize

- Submit the hosted server in the dashboard (manual review), or deploy it with `npx mcpize init` and `mcpize deploy`.
- It advertises 80% of revenue for the developer. Payouts need a Stripe account.
- [ ] Read the [publishing guide](https://mcpize.com/developers/publish-mcp-server), then set prices in the dashboard.
- [ ] Before launch, check that Google sign-in works through its gateway.

### Apify

- Apify does not list an external address: the server must be packaged as a [Server Actor](https://docs.apify.com/actors/development/programming-interface/server-actors.md), which is extra work and is not included here.
- Income comes from [pay-per-event pricing](https://docs.apify.com/actors/monetize/server-actors.md), less Apify's share and platform costs. Requests from users on its free plan earn nothing.
- [ ] Decide after MCPize whether this is worth building.
