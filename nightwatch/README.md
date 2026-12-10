# Night Watch: real-time rule engine (BYTE CITY AI Hackathon, Mission 01)

A MERN app: **M**ongoDB keeps the decision log, **E**xpress serves the API, **R**eact is the dashboard, **N**ode runs it all.

The graded API is unchanged and never depends on MongoDB:

| Route | Answer |
|---|---|
| `GET /health` | `{"status":"ok"}` |
| `POST /decide` | the engine's decision for one event (any Content-Type; bad JSON → `400 MALFORMED_JSON`) |

The rule engine keeps each night's state in memory and answers from it. Every answer is then written to the decision
log (MongoDB if connected, otherwise memory), so a slow or missing database can never delay or change a decision.

## Run it locally

Needs Node 20.19 or newer.

```
npm install                # server packages
npm run build              # installs and builds the React dashboard into client/dist
npm run dev:memdb          # server + a throwaway local MongoDB (no install needed; first run downloads it)
```

Open http://localhost:8080. Other ways to start:

| Command | MongoDB |
|---|---|
| `npm start` | `MONGODB_URI` if set (in `.env` or the environment), otherwise decisions stay in memory |
| `npm run dev:memdb` | temporary in-memory MongoDB, gone when the server stops |
| `docker compose up --build` | real MongoDB 7 in a container, data kept in a volume |

To work on the dashboard with hot reload, run the server (`npm run dev:memdb`) and in a second terminal
`npm run client:dev`, then open http://localhost:5173 (API calls are proxied to 8080).

## Dashboard

| Page | What it shows |
|---|---|
| Dashboard | decisions logged, outcome breakdown, average answer time, storage status, latest decisions |
| Send event | send any event to `/decide`, or step through a fixture event by event, with the expected answer |
| Replay | run a whole fixture night and compare every answer with the expected one |
| History | every night in the log, each decision with its full event and response |

Dashboard API (read-only): `GET /api/status`, `/api/stats`, `/api/nights`, `/api/nights/:id`, `/api/fixtures`, `/api/fixtures/:name`.
The log holds customer data: on a public host set `NW_DASHBOARD_TOKEN`, and the dashboard will ask for it.

## Configuration (all optional; see `.env.example`)

| Variable | Use |
|---|---|
| `PORT` | default 8080 |
| `MONGODB_URI` | MongoDB for the decision log (local, Docker or Atlas) |
| `NW_DASHBOARD_TOKEN` | require this token (header `x-dashboard-token`) for `/api/*` except `/api/status` |
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | optional AI translator for rules the hand parser is unsure about |
| `NW_LLM_MODE` | `hybrid` (default), `llm-first` or `off` |
| `NW_LLM_MODEL`, `OPENAI_BASE_URL`, `NW_LLM_TIMEOUT_MS` | AI translator settings (default timeout 5500 ms; on failure the hand parser's result is used) |

## Layout

| Path | What it does |
|---|---|
| `server.js` | starts Express, then connects MongoDB in the background |
| `src/app.js` | Express routes: graded API, dashboard API, React build |
| `src/db.js` | optional MongoDB connection (URI, in-memory dev server, or none) with retry |
| `src/audit.js`, `src/models/Decision.js` | decision log: Mongoose model, with an in-memory fallback |
| `src/engine.js` | per-night state, re-ordering buffer, gap timeout, idempotency, the 7-step decision pipeline, holds, freezes, verdicts |
| `src/rules.js` | ruleset compile (priority, then id) and evaluation of condition trees |
| `src/parser.js` | hand-written English → rule translator |
| `src/llm.js` | optional AI translator |
| `src/features.js` | built-in facts and keyword-table features computed from the night's history |
| `client/` | React + Vite dashboard |
| `fixtures/` | sample nights with expected answers (`Night_Watch_Hard_*` come from `test/gen_hard_nights.js`) |

## Tests

```
npm test                                            # parser, features, engine smoke test, HTTP contract test
node test/replay.js fixtures/Night_Watch_Night_0.json http://localhost:8080
```

## Deploy

Use the Dockerfile (it builds the dashboard and runs as a non-root user), or any Node host with
build command `npm install && npm run build` and start command `npm start`. Set `MONGODB_URI` (for example MongoDB Atlas).
Run a **single instance**: each night's engine state lives in memory.
