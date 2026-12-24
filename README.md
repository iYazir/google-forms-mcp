<!-- mcp-name: io.github.iYazir/google-forms-mcp -->

<img src="assets/logo.svg" alt="google-forms-mcp logo" width="96">

# google-forms-mcp

An MCP server that lets AI apps create, publish, edit and read Google Forms. It runs remotely over Streamable HTTP with OAuth sign-in, or locally over stdio.

This is an independent project, not affiliated with or endorsed by Google.

## Tools

| Tool | What it does |
| --- | --- |
| `create_google_form` | Creates a form with your questions and settings, and publishes it by default |
| `create_form_from_template` | Creates a ready-made form in English, Arabic, French, Spanish or German: `beta_testers`, `event_rsvp`, `feedback_survey` or `intake_form` |
| `get_google_form` | Reads a form's questions, settings and links |
| `set_form_publish_settings` | Publishes or unpublishes a form, or opens and closes it to responses |
| `update_google_form` | Changes the title, description and settings, or adds questions anywhere in the form |
| `edit_form_items` | Changes, moves or deletes questions and other items that are already in the form |
| `list_my_forms` | Lists the forms made with this app, including those in the trash |
| `copy_google_form` | Copies a form made with this app |
| `delete_google_form` | Moves a form to the Google Drive trash, or restores it |
| `share_google_form` | Adds or removes co-editors, and chooses who can answer |
| `get_share_links` | Gives WhatsApp, Telegram, email and embed links, with answers filled in if you like |
| `list_form_responses` | Lists individual responses by question title, one page at a time |
| `summarize_responses` | Gives counts, percentages, averages and written answers for each question |
| `analyze_responses` | Shows trends by day, the most skipped questions, Net Promoter Score, and how groups of people differ |
| `grade_quiz` | Gives quiz results: scores, pass or fail, class average, and the questions people got wrong |
| `shorten_form_link` | Makes a short link to an existing form, with an optional ending of your choice |
| `verify_form_link` | Checks a form link as a signed-out visitor: opens, title, and whether it accepts responses |
| `export_responses_csv` | Exports up to 50,000 responses as CSV that opens correctly in Excel, including Arabic |

**Question types:** short text, paragraph, multiple choice, checkbox, dropdown, scale, star rating, date, time, duration, and multiple-choice or checkbox grids. Choices can have pictures, an "Other" option, random order, and can lead to different sections.

**Other items:** sections, text, pictures and YouTube videos. Pictures need a public `https` address.

**Settings:** quiz mode with points, correct answers and feedback, and email collection.

**Languages:** your own forms can be in any language. The ready-made ones come in English, Arabic, French, Spanish and German.

### Short links

New forms come with a `shortUrl` such as `https://<YOUR-SERVER>/f/aB3xY9`. Add `customSlug` to choose the ending, or set `createShortLink: false` to skip it.

- **Links depend on the server.** They stop working if its address changes or it goes offline, and `localhost` links work only on your computer. `responderUri` always works.
- They can lead only to Google Forms, and need the remote (HTTP) server.
- To use is.gd or TinyURL instead, set `SHORTENER_PROVIDER`. That sends the form's public link to the service.

### Settings that need one extra step

Google's Forms API cannot set these:

- answer validation (`email`, `url`, `number_range`, `min_length`, `max_length`, `regex`)
- the confirmation message
- the limit of one response per person
- the progress bar, random question order, editing after submitting, the "submit another response" link, the results summary and the message on a closed form
- sending responses to a Google Sheet

You can still ask for them. The result then includes an `ownerStep` with a short [Google Apps Script](https://script.google.com/create) for the form's owner to run once. **The settings are not active until then.** To collect valid email addresses without a script, use `emailCollection: "responder_input"`.

### What only Google's own editor can do

Google offers no way for apps to do these, so use the form's `editUrl`:

- change the theme, colours, fonts or header picture
- add a file upload question
- delete individual responses

**Prepare it once, then reuse it.** Style a form made with this app, or add an upload question to it, in Google's editor. Then ask for a copy: the copy keeps both. If it has an upload question, open the copy once and choose **Restore**, because Google does not copy the upload folder.

Listing, copying, deleting and sharing work only for forms made with this app. Forms you made elsewhere can still be read and edited by their ID.

## Examples

> Create an RSVP form for our team dinner on Thursday and give me the link.

> Make a three-question quiz about planets, one point each, with the correct answers.

> Is my form link working, and can people still respond? Then make it shorter.

> Summarise the responses to my feedback form. What should we improve first?

> Who passed my quiz, and which question was the hardest?

> Compare satisfaction by city for this month's responses.

> أنشئ نموذجاً بالعربية لتسجيل مختبري تطبيق LensScan وأعطني الرابط.

> لخّص ردود استبيان الرأي، وكم نسبة الراضين عن الخدمة؟

> صدّر الردود إلى ملف CSV يفتح بشكل صحيح في Excel.

## Connect

### Hosted server: sign in with Google

Free, with nothing to install and no Google Cloud project of your own. The address is:

```text
https://forms-mcp.iyazir.workers.dev/mcp
```

> **Early access:** Google is reviewing the app. Until it finishes, you will see a "Google hasn't verified this app" screen, and only 100 people in total can sign in. To avoid both, [run your own server](#run-your-own-server).

**Claude (web and desktop):** open the connector settings, add a custom connector, and paste the address.

**Claude Code**

```sh
claude mcp add --transport http google-forms https://forms-mcp.iyazir.workers.dev/mcp
```

**Cursor:** add this to `~/.cursor/mcp.json`

```json
{ "mcpServers": { "google-forms": { "url": "https://forms-mcp.iyazir.workers.dev/mcp" } } }
```

**Gemini app:** where custom apps are available, add one with the address above.

**Gemini CLI**

```sh
gemini extensions install https://github.com/iYazir/google-forms-mcp
```

**Google Antigravity:** add this to `~/.gemini/config/mcp_config.json`

```json
{ "mcpServers": { "google-forms": { "serverUrl": "https://forms-mcp.iyazir.workers.dev/mcp" } } }
```

**Codex**

```sh
codex mcp add google-forms --url https://forms-mcp.iyazir.workers.dev/mcp
codex mcp login google-forms
```

Any other app that supports remote MCP servers (Streamable HTTP with OAuth) can use the same address. See the [privacy policy](docs/PRIVACY.md) for what is stored.

### Local (stdio)

```json
{
  "mcpServers": {
    "google-forms": {
      "command": "npx",
      "args": ["-y", "google-forms-mcp-server"],
      "env": { "GOOGLE_ACCESS_TOKEN": "<token>" }
    }
  }
}
```

The token needs the `forms.body` and `forms.responses.readonly` scopes. Add `drive.file` to list, copy, delete and share forms. Google access tokens last about an hour, so use the remote server for everyday work.

## Run your own server

1. In Google Cloud, enable the Google Forms API and the Google Drive API, and create an OAuth client of type **Web application**.
2. Add `<PUBLIC_BASE_URL>/oauth/callback` as an authorised redirect URI.
3. Copy `.env.example` to `.env` and fill it in.
4. Run `npm ci`, `npm run build`, then `node --env-file=.env dist/index.js`.

Or with Docker:

```sh
docker build -t google-forms-mcp .
docker run -p 8080:8080 --env-file .env google-forms-mcp
```

In Docker, use `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, because the container cannot see a file on your computer. `GET /health` reports whether the server is up.

### Host it free on Cloudflare

This gives the server a permanent address on Cloudflare's free plan, with sign-ins and short links kept in its built-in database. It needs Node.js 22.19 or later.

1. Run `npm ci`, then `npx wrangler login`.
2. Run `npx wrangler deploy --var PUBLIC_BASE_URL:https://forms-mcp.<YOUR-SUBDOMAIN>.workers.dev`. Use the same command for later updates.
3. Run `npx wrangler secret put <NAME>` for `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `TOKEN_ENCRYPTION_KEY`.
4. Add `https://forms-mcp.<YOUR-SUBDOMAIN>.workers.dev/oauth/callback` as a redirect URI in Google Cloud.

| Variable | Purpose |
| --- | --- |
| `PUBLIC_BASE_URL` | Public URL of the service. HTTPS is required when hosted |
| `HOST`, `PORT` | Address and port to listen on. Defaults: this computer only, and 8080 |
| `SHORTENER_PROVIDER` | `builtin` (default), `isgd` or `tinyurl` |
| `TRUSTED_PROXIES` | Number of proxies in front of the server. Default: 1 on Cloud Run and Render, otherwise 0 |
| `GOOGLE_CLIENT_FILE` | Path of the JSON file Google provides for your OAuth web client |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | The same client as separate values, if you do not use the file |
| `FIRESTORE_ENABLED` | `true` to share sign-ins between instances. Otherwise they live in memory |
| `TOKEN_STORE_FILE` | For local use: an encrypted file that keeps sign-ins across restarts |
| `TOKEN_ENCRYPTION_KEY` | 64 hex characters. Required with Firestore, `TOKEN_STORE_FILE` or Cloudflare |
| `SITE_PAGES` | Cloudflare only. `true` shows `docs/` as the home, `/privacy` and `/terms` pages. They describe the public service, so edit them first if you run your own |
| `GOOGLE_SITE_VERIFICATION` | Cloudflare only. Search Console token for the home page |
| `GOOGLE_CONNECTED_APPS_FILE` | Contents to serve at `/.well-known/google-connected-apps`, to verify the address with Google |

With Firestore, add a TTL policy on `expiresAt` in the `oauth_records` collection so that expired records are deleted.

## Security

- Three narrow Google permissions are requested: edit forms, read responses, and `drive.file`, which reaches only the files made with this app. The last one is optional when signing in. Broader Google Drive permissions are rejected, and a test fails if any other Google scope is added.
- Deleting a form only moves it to the trash, where it can be restored for 30 days.
- Every OAuth client must be registered, use PKCE (S256), and match its redirect URI exactly.
- People approve each app on a consent page before going to Google, and sign-in is tied to their browser.
- AI apps receive this server's own tokens, never Google's. Refresh tokens are replaced on every use, except for Gemini, where Google asks servers to keep them.
- Stored sign-ins are encrypted with AES-256-GCM, and tokens are looked up by hash.
- Audit logs hold no tokens, form content or respondent data.
- CSV cells that look like spreadsheet formulas are neutralised.

## Develop

```sh
npm ci
npm run lint
npm run build
npm test
```

[Privacy](docs/PRIVACY.md) · [Terms](docs/TERMS.md) · [Publishing checklist](PUBLISH_CHECKLIST.md) · [MIT License](LICENSE)
