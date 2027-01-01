# BajajCapital — Backend

Express + SQLite backend that powers the site: AI chat proxy with logging, lead capture, newsletter, answer feedback, and an admin dashboard.

## Run

```bash
npm install
npm start          # http://localhost:8080
```

One process does everything:

| Route | Purpose |
|---|---|
| `POST /api/chat` | Proxies to the ZenithAI workspace (adds CORS), logs every Q&A to SQLite, returns the log `id` |
| `POST /api/leads` | Callback-form leads (validated: name, 10-digit Indian mobile, optional email) |
| `POST /api/newsletter` | Email signup (deduplicated) |
| `POST /api/feedback` | 👍/👎 votes on chat answers |
| `GET /api/stats` | Public counters (leads, chats, errors, feedback, newsletter) |
| `GET /api/admin/{leads,chats,feedback,newsletter}` | Admin data — requires `X-Admin-Key` header |
| `GET /admin` | Dashboard UI (stat cards + tables) |
| `/` (static) | Serves the site itself, so `http://localhost:8080/index.html` works with no CORS issues |

## Configuration (env vars)

| Var | Default | Purpose |
|---|---|---|
| `PORT` | `8080` | Listen port |
| `BC_ADMIN_KEY` | `bajaj-admin` | Admin key — **change in any real deployment** |
| `ZENITH_API_KEY` | *(none)* | Server-side workspace key; clients can still send their own `X-API-Key` |
| `ZENITH_URL` | `https://zenithai.dil.in/workspace` | Upstream AI endpoint |
| `ZENITH_WORKSPACE_ID` | `8c19d1c8…` | Workspace |
| `BC_DATA_DIR` | `backend/data` | Where `bajaj.db` (SQLite) lives |

## Frontend wiring

- `assets/js/site.js` sends chat questions to `BC_CONFIG.apiUrl` (default `http://localhost:8080/api/chat`) and shows 👍/👎 under AI answers → `POST /api/feedback`.
- The `invest.html` lead form POSTs to `/api/leads`.
- `assets/js/config.js` may define `window.BC_CONFIG = { apiUrl: '...' }` to point at a remote backend.

## Notes

- The SQLite database (`backend/data/bajaj.db`) is gitignored.
- The old `local-proxy.js` (plain CORS proxy) is superseded by this server; it no longer needs to run.