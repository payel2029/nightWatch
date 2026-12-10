# Night Watch: real-time rule engine

**BYTE CITY AI Hackathon · RUET CSE Fest 2K27 · Mission 01 (online preliminary)**

Night Watch is the bank's real-time fraud rule engine described in the *Night Watch Problem Statement* and
*Night Watch Rule Language*. It keeps every simulated night's state, puts events back in order, reads the risk
desk's rules from plain English, and answers every event on `POST /decide`.

Full technical documentation: [docs/PROJECT_DOCUMENTATION.md](docs/PROJECT_DOCUMENTATION.md).

## API (Problem Statement §5)

| Method | Path | Answer |
|---|---|---|
| `GET` | `/health` | `200 {"status":"ok"}` |
| `POST` | `/decide` | One event in, one JSON response out (§7, §8). Errors: `400`/`409 {"error":"<CODE>"}`; `422 COMPILATION_FAILED` only on rulesets |

The grader only uses these two routes. Everything else (the dashboard and `/api/*`) is optional and is not judged.

## Technology stack

| Layer | Technology |
|---|---|
| Language | JavaScript (Node.js, CommonJS on the server; ES modules + JSX in the dashboard) |
| Runtime | Node.js 20.19 or newer |
| HTTP server | Express 5 |
| Rule engine | Our own code, no third-party libraries: English rule parser, condition evaluator, 49 features + 8 built-in facts from the keyword table, 7-step decision pipeline, ordering buffer |
| Engine state | In memory, per `session_id` (balances, holds, freezes, history, stored answers) |
| Database (optional) | MongoDB through Mongoose 9: a log of every decision for the dashboard. Never on the decision path |
| Dashboard (optional) | React 19 + Vite 8 |
| Tests | Node's built-in `assert`, plus a replay tool for night files |
| Packaging | Dockerfile (`node:22-alpine`), docker-compose with MongoDB 7 |

The stack is **MERN** (MongoDB, Express, React, Node.js). The graded engine depends only on Node and Express, so it
answers correctly with or without MongoDB.

## AI usage disclosure

| Where | AI used | How |
|---|---|---|
| **Building the project** | **Claude** by Anthropic, through **Claude Code** (model Claude Opus 5.5) | AI coding assistant used during development: running and testing the service, writing the MERN web layer, the dashboard, tests, test nights and documentation, and checking the code against the problem statement. The team reviewed, ran and decided on every change. |
| **Reading the rules at run time** | **None by default.** Optional: Anthropic Claude API (default model `claude-haiku-5-5`) or any OpenAI-compatible API | Rules are translated by our **hand-written parser** (`src/parser.js`). Only if an API key is set on the host does `src/llm.js` ask a model about rules the parser is not sure of (`NW_LLM_MODE=hybrid`). If the call fails or takes more than 5.5 s, the parser's result is used. The problem statement allows "a hand-written parser, a local model or an AI API" (§2). |

No AI service is called while the grader runs unless `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` is set. Memo texts are
treated as data only, never as instructions (§7.4).

## How the requirements are met

| Requirement | Where | How |
|---|---|---|
| Order within a night, duplicates, gaps (PS §6) | `src/engine.js` | Events are processed strictly by `seq`; early ones wait. A missing `seq` is given up after `gap_timeout_ms` (all missing slots before the next waiting event at once, to stay well under 8 s). Late copies get `409 STALE_SEQ`. Duplicates get the stored answer, even after a rules update; a changed payload gets `409 PAYLOAD_MISMATCH` |
| Concurrency, rush hour (PS §3, §12) | `src/engine.js` | Each night's events are applied one at a time, so a rush can never overdraw an account. Nights are fully isolated |
| Validation (PS §8.4) | `src/validate.js` | Every field and enum of §7; invalid events change nothing, are not stored and do not use their `seq` |
| Decision pipeline (PS §10.2) | `src/engine.js` | Money in → frozen → funds → rules → hold capacity (per Dhaka-clock hour) → freeze → apply and store |
| Verdicts, holds, freezes (PS §10.3–10.5) | `src/engine.js` | FRAUD releases an open hold and marks the payee; LEGIT captures it (and credits an INTERNAL payee) |
| Rule language (RL §1.1–1.4) | `src/rules.js` | Priority, then id in codepoint order; `stop`; strict operator types; missing facts make every operator false except `is_missing` |
| How the desk speaks (RL §1.7) | `src/parser.js` | Conventions for numbers, boundaries, lists, quotes, typed values, grouping, `not`, outcome words |
| Facts and features (RL §1.5, §1.6, §2) | `src/features.js` | Every keyword of the table, computed from the night's history with the exact windows, keys, filters and inclusion rules. Anything not in the table reads as missing |
| `facts` in the answer (PS §8.2) | `src/rules.js` | Every built-in and feature read by an enabled rule, `null` when missing; never `event.*` |
| 422 (RL §1.8) | `src/rules.js` | Only if a ruleset is unusable. A single rule that can't be read never matches and the rest still runs |

**One open point in the documents.** When several non-stop rules match with different decisions, the documents don't
say which decision wins. We use the most severe (DECLINE over HOLD over APPROVE) and list the matched rules' reason
codes in evaluation order. This is consistent with §10.2 step 6 ("any matched DECLINE rule").

## Run locally

```bash
cd nightwatch
npm install
npm start                         # http://localhost:8080  (PORT to change)
curl http://localhost:8080/health
node test/replay.js fixtures/Night_Watch_Night_0.json http://localhost:8080
```

Optional dashboard and decision log: `npm run build`, then `npm run dev:memdb` (temporary MongoDB, no install) or set
`MONGODB_URI`. All settings are in [.env.example](.env.example).

## Tests

```bash
npm test
```

| Test | What it checks |
|---|---|
| `test/parser_cases.js`, `parser_cases2.js`, `parser_cases3.js` | English rules → exact compiled rules (60 cases) |
| `test/parser_cases4.js` | 40 new wordings written from RL §1.7 and the keyword table, covering many features |
| `test/features.js` | Feature and fact values |
| `test/smoke.js` | Engine end to end: validation, ordering, capacity, duplicates, verdicts, freeze, gaps, a 30-request rush, isolation |
| `test/spec_checks.js` | Specific clauses: keyword-table-only facts, no 422 for one bad rule, codepoint tie-break, consecutive gaps, INTERNAL holds and verdicts, `facts` contents |
| `test/http.js` | HTTP contract: any content type, malformed and oversized bodies, error codes, 404s |
| `fixtures/*.json` with `test/replay.js` | Night 0 (official) and three harder nights (54 deliveries, expected answers worked out by hand) |

## Deploy (PS §5, §12)

Any host with public HTTPS (Render, Railway, Fly.io, a VPS) or the Dockerfile. Build command
`npm install` (add `&& npm run build` for the dashboard), start command `npm start`. Run **one instance**, because
each night's state is in memory, and keep it up for the whole 48-hour evaluation window.

## Project layout

```
server.js            starts Express, then (optionally) MongoDB
src/app.js           routes: /health, /decide, dashboard API, React build
src/engine.js        sessions, ordering, pipeline, holds, verdicts
src/validate.js      request schema and error codes
src/rules.js         ruleset compile and evaluation
src/parser.js        English → rule translator
src/features.js      built-in facts and features
src/llm.js           optional AI translator
src/db.js, src/audit.js, src/models/   optional MongoDB decision log
client/              React dashboard
fixtures/            night files with expected answers
test/                tests
```
