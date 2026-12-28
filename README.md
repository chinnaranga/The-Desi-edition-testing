# The Desi Edition

The Desi Edition is an English and Telugu news site for Indians in the United States. It covers U.S. immigration, Indian American communities, Andhra Pradesh, and Telangana. Readers can choose their language, location, and topics, save stories, and play a briefing using their browser’s available voices. [Production site](https://desiedition.site/)

The site uses plain JavaScript, HTML, and CSS and runs as a Cloudflare Worker through ChatGPT Sites. An optional Python model gateway supports drafting and narration in the Editorial Desk.

## Run locally

Install Node.js 22 or newer. From the repository root, build the Worker and check that Node can parse it.

```sh
node scripts/build.mjs
node --check dist/server/index.js
```

The build uses Node’s standard library and writes `dist/server/index.js`. To preview the public pages with Cloudflare Wrangler, run the following command and open `http://localhost:8787`.

```sh
npx wrangler@4 dev dist/server/index.js --port 8787
```

The preview can show the bundled edition and assets with no production credentials. Live articles, uploads, and analytics need the database and bucket bindings. Admin pages require an authorized editor identity. Configure Google sign-in or use a trusted platform proxy as described below. Audio language availability depends on the voices installed on the reader’s device.

## Repository layout

| Path | Contents |
| --- | --- |
| `public/` | Reader UI, Editorial Desk UI, styles, geographic data, and bundled photos |
| `worker/` | Worker entry point, account and editorial routes, archive, publishing, and analytics |
| `drizzle/` | SQL migrations for analytics, published articles, and hourly task tracking |
| `scripts/build.mjs` | Worker build script that embeds the browser assets |
| `model-gateway/` | Optional Python HTTP gateway for Qwen drafting and Indic Parler-TTS narration |
| `.openai/hosting.json` | ChatGPT Sites project and storage binding configuration |

## Hosting and configuration

1. Build the Worker from the commit you intend to deploy.
2. Configure the ChatGPT Sites project. The checked-in manifest points to the existing project. Use the target project’s own ID if deploying a separate copy.
3. Bind a Cloudflare D1 database as `DB` and an R2 bucket as `BUCKET`. Apply the files in `drizzle/` in numerical order. D1 stores indexed articles, page views, and publication attempts. R2 stores uploaded photos, X imports, and legacy editorial data.
4. Configure the needed server-side environment values in the hosting settings.
5. Package `.openai/hosting.json`, `dist/server/index.js`, and `drizzle/` for Sites. Upload the build for the matching Git commit as a site version, then deploy that version.

| Runtime value | Use |
| --- | --- |
| `DESI_EDITOR_EMAIL` | Lowercase email address of the verified editor allowed into `/editorial` and `/admin/analytics` |
| `DESI_EDITOR_SERVICE_PROOF` | Private authorization value for the unattended publishing client |
| `X_BEARER_TOKEN` | Optional X API token for editorial discovery and imports |
| `DESI_AUTOMATION_KEY` | Base64-encoded AES key for the X token saved through the Editorial Desk |
| `DESI_MODEL_URL` | HTTPS base URL of the optional model gateway |
| `DESI_MODEL_TOKEN` | Shared secret used by the Worker and the model gateway |

To run the optional model gateway, follow its [setup guide](model-gateway/README.md). Store credentials in the host’s secret settings.

## Release checks and identity configuration

Run `node scripts/build.mjs` followed by `node --test scripts/release.test.mjs` on Node 22.13+.
The tests use an in-memory SQLite database and a simulated OTP provider. Check live sign-in and the provider's CAPTCHA on staging with the response security policy enabled.

- Reading is public. Bird posting requires sign-in. Password registration and login are retired. Legacy password sessions stop working. The first successful OTP for a legacy number clears its password and previous sessions. Review legacy profile names and posts before launch.
- Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` and register the production origin plus `/api/auth/google/callback` with Google. Use the verified editor email above. With trusted Sites identity enabled, the reader also offers Continue with ChatGPT and uses the hosted sign-out route. Platform identity headers are ignored unless `DESI_TRUST_PLATFORM_AUTH=true`. Enable this only behind a proxy that removes external identity headers, supplies verified values and prevents direct access.
- For Indian phone access, set the server-only `MSG91_AUTHKEY` and browser widget settings `MSG91_WIDGET_ID` and `MSG91_TOKEN_AUTH`. The widget values are public. Replace previously exposed credentials at the provider and in hosting. Keep local credentials in ignored `.dev.vars`.
- The scheduler must treat `queued` as successful submission. The publish endpoints return an empty `published` array until human review happens separately. The hourly limit counts submissions. Automated verification leaves drafts for review. Verify the external primary and recovery jobs handle this before deployment.
- In `/editorial/review`, check both versions, citations and image rights. Enter a review note before publishing. Confirm the public URL and test unpublishing on staging. Keep editor access configured before turning on the scheduled jobs.

## Editorial and publishing

- `/editorial` is the private drafting and model-audio workspace. The editorial review queue is available at `/editorial/review`.
- `/api/published-stories` serves the public feed. Andhra Pradesh and Telangana have separate archive views at `/ap-ts?state=ap` and `/ap-ts?state=ts`.
- Authorized publishing tasks use the `/api/automation/` endpoints to submit bilingual stories. Hourly publishing enforces a shared 30-story cap. The private `/admin/analytics` page shows traffic and hourly publishing counts.
- The main hourly task, its recovery task, and the editorial verification task are managed separately in ChatGPT Sites. A Git clone or Worker deployment does not create or start those tasks.

The source includes bundled content and photo credits. Live articles, uploaded photos, analytics records, and scheduler settings are stored in the hosting services. Move that data separately when cloning a production installation.

### Local phone login preview

Build with `node scripts/build.mjs`, then run `node scripts/preview.mjs /path/to/feed.json --otp` on Node 24. Open http://127.0.0.1:8494/login. The preview reads MSG91 settings from ignored .dev.vars and uses temporary SQLite storage. Requesting an OTP can send a real SMS. Omit --otp for a read-only preview on port 8493.

### Render OTP staging only

Create a Render Web Service from a fresh private repository containing the extracted staging archive. Use Node 24, build with `npm run build`, start with `npm start`, and use `/healthz` for health checks. Set MSG91_WIDGET_ID, MSG91_TOKEN_AUTH and a rotated MSG91_AUTHKEY in Render. Render supplies RENDER_EXTERNAL_HOSTNAME and PORT. Use the assigned HTTPS hostname at /login. Check any provider domain restrictions before sending SMS. The widget ID and widget token are browser-visible. The server key must stay private.

Only OTP verification and logout accept POST requests. All testers share one verification rate limit. SQLite is in memory and resets on restart. This staging service has no production feed import, durable accounts, media storage or publishing jobs. Remove it after testing.

### Persistent Render storage

For persistent accounts and sessions, upgrade the Render web service to a paid instance and attach a persistent disk mounted at `/var/data`. Set `DATABASE_PATH=/var/data/desi.sqlite` in the service environment and redeploy. The service applies database migrations once and retains its data across restarts while the disk remains attached. The previous in-memory test accounts cannot be recovered after restart. Configure disk backups and test restoration before public use.

Without DATABASE_PATH the service uses temporary storage. The Render entry point remains an OTP staging service with a shared verification rate limit, no Bird writes, no production feed import, no media storage, and no publishing scheduler. It is not ready for public launch.
