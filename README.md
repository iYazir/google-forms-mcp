<!-- mcp-name: io.github.iYazir/google-forms-mcp -->

<img src="assets/logo.svg" alt="google-forms-mcp logo" width="96">

# google-forms-mcp

An MCP server that lets AI apps create, publish, edit and read Google Forms. It runs remotely over Streamable HTTP with OAuth sign-in, or locally over stdio.

This is an independent project, not affiliated with or endorsed by Google.

## Tools

| Tool | What it does |
| --- | --- |
| `create_google_form` | Creates a form with your questions and settings, and publishes it by default |
| `create_form_from_template` | Creates a ready-made form in English or Arabic: `beta_testers`, `event_rsvp`, `feedback_survey` or `intake_form` |
| `get_google_form` | Reads a form's questions, settings and links |
| `set_form_publish_settings` | Publishes or unpublishes a form, or opens and closes it to responses |
| `update_google_form` | Adds questions, changes settings, or applies raw Forms API `batchUpdate` requests |
| `list_form_responses` | Lists individual responses by question title, one page at a time |
| `summarize_responses` | Gives counts, percentages, averages and written answers for each question |
| `shorten_form_link` | Makes a short link to an existing form, with an optional ending of your choice |
| `verify_form_link` | Checks a form link as a signed-out visitor: opens, title, and whether it accepts responses |
| `export_responses_csv` | Exports up to 50,000 responses as CSV that opens correctly in Excel, including Arabic |

**Question types:** short text, paragraph, multiple choice, checkbox, dropdown, scale, date and time.

**Settings:** quiz mode with points, correct answers and feedback, and email collection.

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

You can still ask for them. The result then includes an `ownerStep` with a short [Google Apps Script](https://script.google.com/create) for the form's owner to run once. **The settings are not active until then.** To collect valid email addresses without a script, use `emailCollection: "responder_input"`.

## Examples

> Create an RSVP form for our team dinner on Thursday and give me the link.

> Make a three-question quiz about planets, one point each, with the correct answers.

> Is my form link working, and can people still respond? Then make it shorter.

> Summarise the responses to my feedback form. What should we improve first?

> أنشئ نموذجاً بالعربية لتسجيل مختبري تطبيق LensScan وأعطني الرابط.

> لخّص ردود استبيان الرأي، وكم نسبة الراضين عن الخدمة؟

> صدّر الردود إلى ملف CSV يفتح بشكل صحيح في Excel.

## Connect

### Remote (Streamable HTTP)

The endpoint is `https://<YOUR-SERVER>/mcp`. In Gemini, Claude, ChatGPT or another app that supports custom remote MCP servers, add that URL and sign in with Google when asked. Command-line examples:

```sh
claude mcp add --transport http google-forms https://<YOUR-SERVER>/mcp
gemini mcp add --transport http google-forms https://<YOUR-SERVER>/mcp
```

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

The token needs the `forms.body` and `forms.responses.readonly` scopes. Google access tokens last about an hour, so use the remote server for everyday work.

## Run your own server

1. In Google Cloud, enable the Google Forms API and create an OAuth client of type **Web application**.
2. Add `<PUBLIC_BASE_URL>/oauth/callback` as an authorised redirect URI.
3. Copy `.env.example` to `.env` and fill it in.
4. Run `npm ci`, `npm run build`, then `node --env-file=.env dist/index.js`.

Or with Docker:

```sh
docker build -t google-forms-mcp .
docker run -p 8080:8080 --env-file .env google-forms-mcp
```

In Docker, use `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, because the container cannot see a file on your computer. `GET /health` reports whether the server is up.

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
| `TOKEN_ENCRYPTION_KEY` | 64 hex characters. Required with Firestore or `TOKEN_STORE_FILE` |

With Firestore, add a TTL policy on `expiresAt` in the `oauth_records` collection so that expired records are deleted.

## Security

- Only two Google permissions are requested, both limited to Google Forms. A test fails if any other Google scope is added.
- Every OAuth client must be registered, use PKCE (S256), and match its redirect URI exactly.
- People approve each app on a consent page before going to Google, and sign-in is tied to their browser.
- AI apps receive this server's own tokens, never Google's. Refresh tokens are replaced on every use, except for Gemini, where Google asks servers to keep them.
- Firestore records are encrypted with AES-256-GCM, and tokens are looked up by hash.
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
