# Privacy Policy

Last updated: 24 December 2026

This policy covers the hosted Forms MCP service, whose source code is published as google-forms-mcp. If you run your own copy, you are responsible for its data.

## What the service accesses

With your permission, the service uses three Google permissions:

- `forms.body`: see, create, edit, publish and delete your Google Forms.
- `forms.responses.readonly`: read the responses to your Google Forms.
- `drive.file`: list, copy, rename, share and move to the trash the forms made with this service. You can refuse this one and still use the rest.

It cannot see any other files in your Google Drive, and never asks for Gmail or other permissions. It uses these three only to carry out the requests you make through the AI app you connected. Form content and responses pass through the service to that app. Apart from the short links described below, the service does not store them. If you share a form, the email addresses you give are sent to Google, which adds those people and, if you ask, emails them. The service does not store the addresses. What the app does with them is covered by that app's own privacy policy.

## What the service stores

- **Google access and refresh tokens**, encrypted with AES-256-GCM. A sign-in expires after 30 days without use.
- **Connected app registrations**: the app's name and return addresses, for up to one year.
- **Short links**: the short name, the form's public link, its form ID and the creation time. They are kept until you ask for their removal. Anyone with a short link can open the form it leads to.
- **Activity logs**: time, tool name, a shortened random identifier, success or failure, and duration. Logs written by the service do not contain tokens, form content, responses or email addresses. The hosting provider also records standard request logs, which include IP addresses.

Expired records stop working immediately and are then deleted by an automatic database process.

## How data is protected

All connections use HTTPS. Google tokens are encrypted before they are stored, and the encryption key is kept apart from the database. AI apps never receive your Google tokens: each app gets its own separate key, which works only with this service.

## Sharing

Data is not sold, used for advertising, or used to train AI models. It is shared only with Google, which provides the Forms and Drive APIs, with the AI app you connected, and with Cloudflare, the hosting provider that runs the service. If the operator turns on an outside link shortener (is.gd or TinyURL), new forms' public links are also sent to it.

## Google API Services: Limited Use

Forms MCP's use and transfer to any other app of information received from Google APIs will adhere to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.

In practice, for data received from Google APIs, the service:

- uses it only to provide the Google Forms features you ask for;
- transfers it only to provide those features to you, to keep the service secure, or to comply with the law;
- never uses or transfers it for advertising, credit decisions, or sale to data brokers;
- never uses data from Google Workspace APIs, including Google Forms and Google Drive, to develop, improve or train generalised or non-personalised AI or machine learning models;
- does not let people read it, unless you agree for specific data, it is needed for security, or the law requires it.

## Your choices

Remove access at any time at <https://myaccount.google.com/connections>. After that, stored tokens no longer work, and they are deleted when they expire. To ask for earlier deletion, or with any question, open an issue on [GitHub Issues](https://github.com/iYazir/google-forms-mcp/issues). Issues are public, so do not include personal data.

## Changes

Changes to this policy are published on this page with a new date.
