# Night Watch: Project Documentation

Night Watch is a real-time fraud rule engine built for the BYTE CITY AI Hackathon (Mission 01). A bank sends it
a stream of events through the night: logins, SIM swaps, transfers, card payments, rule updates and analyst
verdicts. For every money-moving event, Night Watch answers within milliseconds with a decision: **APPROVE**,
**HOLD** for an analyst, or **DECLINE**, optionally freezing the account. The fraud rules are written in plain
English and translated into executable conditions when the night starts.

This document covers what the project does, the technologies and languages it uses, how each part works, how to
set it up and run it, how it is tested and deployed, and the steps taken to get it to its current MERN form.

---

## Contents

1. [Technology stack](#1-technology-stack)
2. [Languages used](#2-languages-used)
3. [Architecture](#3-architecture)
4. [The graded API](#4-the-graded-api)
5. [How a decision is made](#5-how-a-decision-is-made)
6. [The rule language](#6-the-rule-language)
7. [Facts and features](#7-facts-and-features)
8. [Event ordering, duplicates and gaps](#8-event-ordering-duplicates-and-gaps)
9. [The optional AI rule translator](#9-the-optional-ai-rule-translator)
10. [MongoDB decision log](#10-mongodb-decision-log)
11. [Dashboard API](#11-dashboard-api)
12. [React dashboard](#12-react-dashboard)
13. [Project layout](#13-project-layout)
14. [Setup on Windows](#14-setup-on-windows)
15. [Running the project](#15-running-the-project)
16. [Configuration](#16-configuration)
17. [Testing](#17-testing)
18. [Deployment](#18-deployment)
19. [Git and GitHub workflow](#19-git-and-github-workflow)
20. [Development timeline](#20-development-timeline)
21. [Troubleshooting](#21-troubleshooting)
22. [Known limits and next steps](#22-known-limits-and-next-steps)

---

## 1. Technology stack

The project is a **MERN** application: MongoDB, Express, React and Node.js.

| Layer | Technology | Version | Role |
|---|---|---|---|
| Runtime | Node.js | 20.19 or newer (developed on 26.15.0) | Runs the server, tests and build tools |
| Package manager | npm | 11.21 | Installs packages, runs scripts |
| Web framework | Express | 5.3.0 | HTTP routes, body parsing, serving the dashboard |
| Database | MongoDB | 7 (Docker) or in-memory dev server | Stores the decision log |
| Database library | Mongoose | 9.13.4 (MongoDB driver 7.9.1) | Schema, model and queries for the decision log |
| Dev database | mongodb-memory-server | 12.0.0 | Starts a throwaway local MongoDB, no install needed |
| Front-end library | React | 19.3.1 | Dashboard user interface |
| Front-end build tool | Vite | 8.4.2, with @vitejs/plugin-react 6.3.1 | Dev server with hot reload; production build |
| Containers | Docker, Docker Compose | `node:22-alpine`, `mongo:7` | Packaging and a full local stack |
| Optional AI | Anthropic Messages API or any OpenAI-compatible API | default model `claude-haiku-5-5` / `gpt-4o-mini` | Translates rules the hand-written parser is unsure about |
| Version control | Git, GitHub, Git Credential Manager | Git 2.56 | Source history, collaboration, sign-in |
| Node version manager | fnm (Fast Node Manager) | 1.39.0 | Installs and switches Node versions on Windows |
| Editor and shells | VS Code, PowerShell 5.1, MSYS2 (UCRT64 bash) | | Development environment |

**Built-in Node modules used:** `http` (through Express), `fs`, `path`, `assert` (tests), and global `fetch` (AI
calls and HTTP tests). `process.loadEnvFile` reads the `.env` file, so no `dotenv` package is needed.

The rule engine itself (parser, rule evaluator, feature calculator and decision pipeline) has **no third-party
dependencies**. Express, Mongoose and React only wrap it.

---

## 2. Languages used

| Language | Where | Approximate size |
|---|---|---|
| JavaScript (CommonJS, `require`) | Server: `server.js`, `src/`, `test/` | about 2,000 lines |
| JavaScript (ES modules, `import`) | Dashboard helpers: `client/src/api.js`, `client/src/replay.js`, `client/vite.config.js` | about 100 lines |
| JSX (JavaScript + HTML-like markup for React) | Dashboard components: `client/src/**/*.jsx` | about 380 lines |
| CSS | Dashboard styling: `client/src/styles.css` | about 70 lines |
| HTML | Dashboard entry page: `client/index.html` | 12 lines |
| JSON | `package.json` files, test nights in `fixtures/` | about 2,400 lines, mostly fixtures |
| YAML | `docker-compose.yml` | 23 lines |
| Dockerfile syntax | `Dockerfile` | 20 lines |
| Markdown | `README.md`, this document | |
| Shell commands (bash and PowerShell) | Running, testing and deploying | |
| Plain English (domain-specific rule language) | The `text` of each fraud rule, translated by `src/parser.js` | |

No TypeScript and no CSS framework are used. The dashboard uses plain CSS with variables for its dark theme.

---

## 3. Architecture

```mermaid
flowchart LR
    Bank["Bank / grader<br/>(event stream)"] -->|POST /decide| Express
    Browser["Browser<br/>React dashboard"] -->|GET /api/*| Express
    Browser -->|POST /decide<br/>Send event, Replay| Express

    subgraph Node["Node.js process"]
        Express["Express app<br/>src/app.js"]
        Engine["Rule engine<br/>src/engine.js<br/>(in-memory state)"]
        Parser["English rule parser<br/>src/parser.js"]
        LLM["Optional AI translator<br/>src/llm.js"]
        Audit["Decision log<br/>src/audit.js"]
        Express --> Engine
        Engine --> Parser
        Parser -. unsure .-> LLM
        Express -->|after answering| Audit
    end

    Audit -->|if connected| Mongo[("MongoDB<br/>decisions collection")]
    Audit -->|otherwise| Mem[("In-memory<br/>ring buffer")]
    LLM -.->|HTTPS| AI["Anthropic or<br/>OpenAI-compatible API"]
```

**The key design rule:** the engine decides from its own in-memory state. MongoDB is only written *after* the
answer has been sent, so a slow, missing or broken database can never delay or change a decision. If MongoDB
is down, the log falls back to memory and the graded API keeps working.

### Request flow for `POST /decide`

```mermaid
sequenceDiagram
    participant C as Client
    participant X as Express (app.js)
    participant E as Engine (engine.js)
    participant A as Audit (audit.js)
    participant M as MongoDB
    C->>X: POST /decide (JSON event)
    X->>X: read body as text, JSON.parse
    alt bad JSON
        X-->>C: 400 MALFORMED_JSON
    else valid JSON
        X->>E: engine.handle(event)
        E->>E: validate, order by seq, decide
        E-->>X: {status, body}
        X-->>C: HTTP status + decision JSON
    end
    X->>A: record(event, answer, latency)
    A-)M: insert (fire and forget)
```

---

## 4. The graded API

These two routes are what the hackathon grader calls. Their behaviour did not change when the project moved to Express.

### `GET /health`

Returns `200 {"status":"ok"}`. It never depends on MongoDB or on a dashboard token.

### `POST /decide`

Takes **one event** as JSON and returns the decision. The body is read as text whatever the `Content-Type`
header says, then parsed. This matches the original plain-`http` server, so clients that send no content type
still work. The largest accepted body is 2 MiB.

**Envelope fields (every event):** `session_id`, `seq` (integer ≥ 1), `type`, `ts` and `received_at` (both
`YYYY-MM-DDTHH:MM:SS+06:00`, Dhaka time; `received_at` may not be earlier than `ts`).

**Event types (15):**

| Group | Types |
|---|---|
| Session control | `SESSION_START` (carries the config, accounts and first ruleset), `RULES_UPDATE`, `SESSION_END` |
| Money in (always credited) | `SALARY_CREDIT`, `REMITTANCE_IN` |
| Money out (decided by the rules) | `TRANSFER`, `MFS_CASHOUT`, `CARD_TXN`, `BILL_PAY` |
| Signals (acknowledged, used as history) | `LOGIN`, `SIM_SWAP`, `DEVICE_CHANGE`, `PASSWORD_RESET`, `BENEFICIARY_ADD` |
| Analyst feedback | `ANALYST_VERDICT` (`ref_seq`, `verdict`: `FRAUD` or `LEGIT`) |

**Example answer for a money-out event:**

```json
{
  "decision": "HOLD",
  "reason_codes": ["ACCOUNT_TAKEOVER"],
  "matched_rules": ["R-ATO-03"],
  "actions": [],
  "balance_after": 65000,
  "facts": {
    "f.mins_since_sim_swap": 15,
    "counterparty.is_new": true,
    "f.out_count_10m": 0,
    "f.failed_logins_45m": 2
  },
  "explanation": "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: f.mins_since_sim_swap=15, ..."
}
```

Non-money events return `{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}`.

**Decisions:** `APPROVE`, `HOLD`, `DECLINE`, `ACK`.
**Reason codes seen in the tests:** `NONE`, `ACCOUNT_TAKEOVER`, `MULE_ACTIVITY`, `CARD_TESTING`,
`SOCIAL_ENGINEERING_SCAM`, `DORMANT_REACTIVATION`, `ACCOUNT_FROZEN`, `INSUFFICIENT_FUNDS`, `HOLD_CAPACITY_EXCEEDED`.
**Actions:** `{"type":"FREEZE","account_id":"..."}`.

### Error answers

| HTTP | `error` | When |
|---|---|---|
| 400 | `MALFORMED_JSON` | Body isn't valid JSON, isn't a JSON object, or is over 2 MiB |
| 400 | `MISSING_FIELD` | A required field is absent or `null` |
| 400 | `INVALID_FIELD` | Wrong type or format (for example a negative amount, a `Z` timestamp, an unknown enum value) |
| 400 | `UNKNOWN_TYPE` | `type` isn't one of the 15 event types |
| 400 | `UNKNOWN_SESSION` | First event of a session isn't `SESSION_START` |
| 400 | `UNKNOWN_ACCOUNT` | Money event for an account not in the session's config |
| 409 | `PAYLOAD_MISMATCH` | Same `seq` sent again with different content |
| 409 | `STALE_SEQ` | `seq` already processed or given up |
| 422 | `COMPILATION_FAILED` | The ruleset couldn't be translated |
| 404 | `NOT_FOUND` | Unknown route (for example `GET /decide`) |

Rejected requests (400 errors) do not use up a `seq` number.

---

## 5. How a decision is made

Every money-out event goes through a fixed **seven-step pipeline** (`src/engine.js`, `money()`):

```mermaid
flowchart TD
    A[Money event] --> B{1. Money in?}
    B -->|yes| B1[APPROVE, credit balance]
    B -->|no| C{2. Account frozen?}
    C -->|yes| C1[DECLINE ACCOUNT_FROZEN]
    C -->|no| D{3. Balance ≥ amount?}
    D -->|no| D1[DECLINE INSUFFICIENT_FUNDS]
    D -->|yes| E[4. Evaluate rules]
    E --> F{5. HOLD and this hour's<br/>analyst capacity used up?}
    F -->|yes| F1[APPROVE HOLD_CAPACITY_EXCEEDED]
    F -->|no| G{6. DECLINE by a rule<br/>that freezes?}
    G -->|yes| G1[Add FREEZE action,<br/>freeze account]
    G -->|no| H
    G1 --> H[7. Apply to balances]
    F1 --> H
```

**Step details:**

1. **Money in** (`SALARY_CREDIT`, `REMITTANCE_IN`) is always approved and credited, even to a frozen account.
2. **Frozen accounts** decline every money-out event.
3. **Insufficient funds** declines before any rule runs.
4. **Rules** are evaluated as described in [section 6](#6-the-rule-language).
5. **Hold capacity:** each session sets `hold_capacity_per_hour`. Hours are counted on the Dhaka clock (from `ts`).
   Once the hour's holds are used up, a further HOLD becomes APPROVE with reason `HOLD_CAPACITY_EXCEEDED`.
6. **Freeze:** if the final decision is DECLINE and a matching DECLINE rule says "freeze the account", the account
   is frozen and a `FREEZE` action is returned.
7. **Apply:** APPROVE takes the money out, crediting the payee if it's an `INTERNAL` transfer to a known account.
   HOLD also takes the money out but keeps it as an open hold. DECLINE changes nothing.

**Analyst verdicts** settle holds:

- `FRAUD`: the held amount goes back to the account, and the transfer's payee is marked as a **confirmed
  fraudster** (`counterparty.confirmed_fraud` becomes true for later transfers to it).
- `LEGIT`: the hold is captured. For an internal payee, the money is credited to them.

Each session's state is dropped 6 hours after its last event.

---

## 6. The rule language

### Ruleset shape

```json
{
  "version": "R-1",
  "default": { "decision": "APPROVE", "reason": "NONE" },
  "rules": [
    { "id": "R-ATO-03", "priority": 20, "enabled": true,
      "text": "If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest." }
  ]
}
```

### Translation

`src/parser.js` is a hand-written English parser. It turns each rule's `text` into:

- **`when`**: a condition tree of `all` (and), `any` (or) and `not` nodes, with leaves `{fact, op, value}`
- **`then`**: `{decision, reason, freeze}`
- **`stop`**: whether to stop checking later rules ("don't check any further rules") or continue ("keep checking the rest")
- **`confident`**: whether every phrase was linked to a known fact. If not, the AI translator can be asked ([section 9](#9-the-optional-ai-rule-translator)).

Example translation of the rule above:

```json
{
  "when": { "all": [
    { "fact": "f.failed_logins_45m", "op": "gte", "value": 2 },
    { "fact": "f.mins_since_sim_swap", "op": "lte", "value": 60 }
  ] },
  "then": { "decision": "HOLD", "reason": "ACCOUNT_TAKEOVER", "freeze": false },
  "stop": false
}
```

### Operators

| Operator | Meaning |
|---|---|
| `eq`, `neq` | Equal / not equal, with the same type on both sides |
| `gt`, `gte`, `lt`, `lte` | Numeric comparisons, numbers only |
| `in`, `not_in` | Value is / isn't in a list |
| `contains_any` | Text contains any of the listed words, ignoring case (Unicode NFC) |
| `is_missing` | The fact has no value |

A fact with no value makes every operator **false** except `is_missing`.

### Evaluation

1. Enabled rules are sorted by `priority` (lowest first), then by `id`.
2. Each rule's condition is checked in that order. Every matching rule is recorded. A matching rule with `stop` ends the check.
3. If no rule matched, the ruleset's `default` applies.
4. If rules matched, the **most severe** decision wins (DECLINE over HOLD over APPROVE). The reason codes of the
   matched rules are listed in evaluation order, without duplicates.
5. Every graded fact used by any enabled rule is returned in `facts`.

If a `RULES_UPDATE` fails to compile, the previous ruleset stays in force. If the `SESSION_START` ruleset fails,
only the default applies. Disabled rules never fail a ruleset.

---

## 7. Facts and features

Rules refer to **facts** (`src/features.js`). There are three kinds.

**Event fields** (`event.*`): any field of the current event, for example `event.amount`, `event.rail`,
`event.memo`, `event.customer.age_band`, `event.merchant.country`.

**Built-in facts:**

| Fact | Meaning |
|---|---|
| `account.balance` | Current balance of the paying account |
| `txn.hour` | Hour on the Dhaka clock |
| `txn.geo_is_home` | Whether the event's place equals the customer's home city |
| `txn.amount_pct_of_monthly_avg` | Amount as a whole percentage of the customer's average monthly outgoing amount |
| `counterparty.is_new` | Payee never paid before (`first_seen` is null) |
| `counterparty.first_seen_days` | Days since the payee was first paid |
| `counterparty.confirmed_fraud` | Payee confirmed as a fraudster by an analyst tonight |
| `counterparty.mins_since_beneficiary_add` | Minutes since this customer added this payee as a beneficiary |

**History features** (`f.*`): 49 windowed measures computed from the events earlier in the night. Each is
defined by a measure, the event kinds counted, a key, an optional filter, a time window and whether the current
event counts. Some examples:

| Feature | Meaning |
|---|---|
| `f.failed_logins_45m` | Failed logins by this customer in the previous 45 minutes |
| `f.mins_since_sim_swap` | Minutes since this customer's latest SIM swap |
| `f.out_count_10m` | Outgoing payments from this account in the previous 10 minutes |
| `f.out_sum_30m` | Total outgoing amount from this account in the previous 30 minutes |
| `f.senders_15m` | Different accounts that sent to this payee in 15 minutes, including this one |
| `f.small_card_10m` | Earlier card payments of 100 Taka or less on this card in 10 minutes |
| `f.card_max_30m` | Largest earlier card payment on this card in 30 minutes |
| `f.agents_90m` | Different MFS agents used by this account in 90 minutes, including this one |

Measures available: count, sum, max, distinct count, minutes since, and last value.

---

## 8. Event ordering, duplicates and gaps

Events can arrive late, early, twice, or not at all. The engine processes each session strictly in `seq` order:

- **Out of order:** an event that arrives early waits until all earlier `seq` numbers have been processed.
- **Gaps:** if a `seq` is missing, the engine waits `gap_timeout_ms` (from the session config, default 1500 ms),
  then gives that `seq` up and continues. If the missing event arrives later, it gets `409 STALE_SEQ`.
- **Duplicates:** an event with an already-processed `seq` and the same content (ignoring `received_at`) gets the
  **stored answer** again. Different content gets `409 PAYLOAD_MISMATCH`.
- **Concurrency:** Node runs JavaScript on one thread, and each session processes events one at a time, so a rush
  of requests on one account can't race. (The smoke test sends 30 simultaneous withdrawals against a balance that
  covers 10, and exactly 10 are approved.)
- **Rule compilation** for `SESSION_START` and `RULES_UPDATE` runs off the ordering path. The event's slot is held
  while it compiles, so the gap timer never gives it up.

---

## 9. The optional AI rule translator

`src/llm.js` can send rule texts to a language model when the hand parser isn't confident.

| Setting | Effect |
|---|---|
| `ANTHROPIC_API_KEY` | Uses the Anthropic Messages API (`claude-haiku-5-5` unless `NW_LLM_MODEL` is set) |
| `OPENAI_API_KEY` (+ `OPENAI_BASE_URL`) | Uses any OpenAI-compatible API (`gpt-4o-mini` by default) |
| `NW_LLM_MODE=hybrid` (default) | Only rules the hand parser couldn't fully link are sent |
| `NW_LLM_MODE=llm-first` | Every rule is sent |
| `NW_LLM_MODE=off` | Never call a model |
| `NW_LLM_TIMEOUT_MS` | Time limit per call, default 5500 ms |

If the call fails or times out, the hand parser's result is used. Results are cached per rule text. With no API
key set, which is the default, the project runs entirely on the hand parser.

---

## 10. MongoDB decision log

Every `/decide` answer, including errors, is recorded **after** it has been sent (`src/audit.js`).

### Storage modes (`src/db.js`)

| Mode | How to start | Data kept |
|---|---|---|
| MongoDB from a URI | Set `MONGODB_URI` (local, Docker or MongoDB Atlas) | Permanently |
| In-memory MongoDB | `npm run dev:memdb` (`--memdb` flag or `NW_MONGO_MEMORY=1`) | Until the server stops |
| No MongoDB | Neither set | Last 5,000 decisions in memory, until the server stops |

If a configured MongoDB is unreachable, the server logs decisions in memory and retries the connection every 15
seconds. Mongoose command buffering is turned off, so nothing queues up waiting for the database.

### `Decision` model (`src/models/Decision.js`)

| Field | Type | Content |
|---|---|---|
| `sessionId` | String | The event's `session_id` (null for unparseable bodies) |
| `seq` | Number | The event's `seq` |
| `type` | String | Event type |
| `ts` | String | Event time |
| `httpStatus` | Number | Status code of the answer |
| `outcome` | String | Decision (`APPROVE`, `HOLD`, `DECLINE`, `ACK`) or error code |
| `reasonCodes`, `matchedRules`, `actions` | [String] | From the answer |
| `balanceAfter` | Number | From the answer |
| `latencyMs` | Number | Time spent inside the server |
| `eventJson`, `responseJson` | String | Full event and answer, stored as JSON text |
| `createdAt` | Date | When it was logged |

Indexes: `{sessionId, createdAt}` and `{createdAt: -1}`.

The full event and answer are stored as **text**, not as nested documents. Their keys come from outside, and
`facts` keys contain dots (such as `f.out_sum_30m`), which MongoDB field names don't always accept.

---

## 11. Dashboard API

Read-only JSON routes used by the React app:

| Route | Returns |
|---|---|
| `GET /api/status` | Uptime, live nights in the engine, database status, Node version, whether a token is required |
| `GET /api/stats` | Total decisions, nights, average answer time, count per outcome, 25 latest decisions |
| `GET /api/nights` | Every night in the log with event, approve, hold, decline and error counts |
| `GET /api/nights/:id` | Every decision of one night in `seq` order, with full event and answer |
| `GET /api/fixtures` | The test nights in `fixtures/` |
| `GET /api/fixtures/:name` | One test night (only names from the list, so no path tricks) |

**Security:** the log contains customer data. If `NW_DASHBOARD_TOKEN` is set, every `/api/*` route except
`/api/status` requires the header `x-dashboard-token`, and returns `401 UNAUTHORIZED` without it. The dashboard
asks for the token and keeps it in the browser's local storage. The graded routes never need it. There is
deliberately no route that deletes or changes data.

---

## 12. React dashboard

Built with React 19 and Vite (`client/`), served by Express from `client/dist` at `http://localhost:8080`.

| Page | Path | What it does |
|---|---|---|
| Dashboard | `/` | Decisions logged, nights seen, average answer time, uptime, outcome bar chart, storage status, latest decisions (click one to open its night) |
| Send event | `/send` | Pick a test night and an event, or paste any JSON, send it to `/decide`, and see the answer beside the expected one. Steps to the next event automatically |
| Replay | `/replay` | Runs a whole test night, with out-of-order blocks sent together, and shows each answer against the expected one |
| History | `/history` | List of nights; click one to see every decision, and click a decision to see its full event and answer |

The header shows whether the API is up and whether the log is stored in MongoDB or memory, refreshed every 5
seconds. Navigation uses the browser History API without a router library. Express returns the React app for any
page address it doesn't otherwise handle, so reloading `/history` works.

**Component files:** `App.jsx` (layout, navigation, token form), `components.jsx` (`useApi` polling hook,
outcome tags, stat cards, test-night picker), `pages/*.jsx` (the four pages), `api.js` (fetch helpers),
`replay.js` (delivery grouping and answer comparison, shared logic with `test/replay.js`).

---

## 13. Project layout

```
night-watch/
└── nightwatch/
    ├── server.js                 starts Express, then connects MongoDB in the background
    ├── package.json              server packages and scripts
    ├── Dockerfile                two-stage build: React dashboard, then server
    ├── docker-compose.yml        app + MongoDB 7
    ├── .env.example              every setting, documented
    ├── README.md                 short guide
    ├── docs/
    │   └── PROJECT_DOCUMENTATION.md   this document
    ├── src/
    │   ├── app.js                Express routes (graded API, dashboard API, React build)
    │   ├── engine.js             sessions, ordering, decision pipeline, holds, verdicts
    │   ├── validate.js           event schema checks and error codes
    │   ├── rules.js              ruleset compile and evaluation
    │   ├── parser.js             English → rule translator (largest file, about 590 lines)
    │   ├── features.js           built-in facts and history features
    │   ├── llm.js                optional AI translator
    │   ├── errors.js             CompilationError
    │   ├── db.js                 optional MongoDB connection
    │   ├── audit.js              decision log (MongoDB or memory)
    │   └── models/Decision.js    Mongoose model
    ├── client/                   React + Vite dashboard
    │   ├── index.html
    │   ├── vite.config.js        dev server on 5173, proxies API calls to 8080
    │   └── src/                  main.jsx, App.jsx, components.jsx, api.js, replay.js, styles.css, pages/
    ├── fixtures/                 test nights with expected answers
    └── test/                     parser, feature, engine, HTTP and replay tests
```

---

## 14. Setup on Windows

These are the steps that worked on the development machine (Windows 11).

### 1. Node.js through fnm

Node was installed with **fnm** (`winget install Schniz.fnm`), but winget didn't add fnm to `PATH`, so `node`,
`npm` and `fnm` were "not found" at first.

**PowerShell / VS Code terminal** (run once, then reopen all terminals and VS Code):

```powershell
$fnmDir = "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\Schniz.fnm_Microsoft.Winget.Source_8wekyb3d8bbwe"
[Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path','User').TrimEnd(';') + ";$fnmDir", 'User')
New-Item -ItemType Directory -Force (Split-Path $PROFILE) | Out-Null
Add-Content $PROFILE 'fnm env --use-on-cd --shell powershell | Out-String | Invoke-Expression'
```

Then `fnm default 26.15.0`. If PowerShell says running scripts is disabled:
`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

**MSYS2 (UCRT64 bash)** has its own `PATH`. Add Node directly (forward slashes; bash treats `\` as an escape):

```bash
echo 'export PATH="/c/Users/<you>/AppData/Roaming/fnm/node-versions/v26.15.0/installation:$PATH"' >> ~/.bashrc
```

Check with `node -v` (should print `v26.15.0`) and `npm -v`.

### 2. Packages

```bash
cd nightwatch
npm install          # Express, Mongoose, mongodb-memory-server
npm run build        # installs React + Vite in client/ and builds client/dist
```

### 3. MongoDB

No MongoDB install is needed for development: `npm run dev:memdb` downloads and starts a temporary one. The
first start can take longer than usual while Windows Defender scans the new binary, so the start timeout is 60
seconds. For permanent data, set `MONGODB_URI` (MongoDB Community Server, Docker, or a free MongoDB Atlas cluster).

---

## 15. Running the project

| Command (from `nightwatch/`) | What starts |
|---|---|
| `npm start` | Server on port 8080; MongoDB if `MONGODB_URI` is set, otherwise memory |
| `npm run dev` | Same, restarting automatically when server files change |
| `npm run dev:memdb` | Same as `dev`, with a temporary in-memory MongoDB |
| `npm run client:dev` | Vite dev server on http://localhost:5173 with hot reload (run the server too) |
| `npm run build` | Builds the dashboard into `client/dist` |
| `docker compose up --build` | App and MongoDB 7 in containers |

Then open **http://localhost:8080**. Quick checks:

```bash
curl http://localhost:8080/health                       # {"status":"ok"}
node test/replay.js fixtures/Night_Watch_Night_0.json http://localhost:8080
```

`http://localhost:8080/` used to show `{"error":"NOT_FOUND"}`, which was correct for the original API-only
server. It now shows the dashboard.

---

## 16. Configuration

All settings are optional. Set them in the environment, or in `nightwatch/.env` (read on start; never commit it).

| Variable | Default | Use |
|---|---|---|
| `PORT` | `8080` | HTTP port |
| `MONGODB_URI` | not set | MongoDB connection string for the decision log |
| `NW_MONGO_MEMORY` | not set | `1` starts the in-memory dev MongoDB (same as `--memdb`) |
| `NW_DASHBOARD_TOKEN` | not set | Protects `/api/*` on a shared or public host |
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | not set | Turns on the AI translator |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | Any OpenAI-compatible provider |
| `NW_LLM_MODE` | `hybrid` | `hybrid`, `llm-first` or `off` |
| `NW_LLM_MODEL` | `claude-haiku-5-5` / `gpt-4o-mini` | Model name |
| `NW_LLM_TIMEOUT_MS` | `5500` | AI call time limit |
| `NW_BACKEND` | `http://localhost:8080` | Where the Vite dev server sends API calls |

Per-night settings come in the `SESSION_START` event's `config`: `night_start`, `night_end`,
`hold_capacity_per_hour`, `gap_timeout_ms`, `accounts` (id, customer, opening balance) and `rules`.

---

## 17. Testing

### Automated tests: `npm test`

| File | What it checks | Cases |
|---|---|---|
| `test/parser_cases.js` | English rule texts translate to the expected conditions | 19 |
| `test/parser_cases2.js` | Variations of wording that follow the same conventions | 31 |
| `test/parser_cases3.js` | Former wrong translations that were marked confident; unclear rules are *not* marked confident | 10 |
| `test/features.js` | Fact and feature calculations | |
| `test/smoke.js` | Engine end to end: validation errors, out-of-order delivery, hold capacity, duplicates, payload mismatch, verdicts, freezes, gaps, a 30-request rush, internal transfers, session isolation | |
| `test/http.js` | The Express layer: `/health`, any content type, malformed and oversized bodies, 404s, dashboard API, path-trick protection, dashboard token | |

Tests use Node's built-in `assert`; there is no test framework.

### Test nights: `test/replay.js`

A test night (`fixtures/*.json`) lists deliveries, each with an `event` and the expected `status` and `body`.
`wave: "ooo"` deliveries in the same `block` are sent together, 20 ms apart, in the listed order, to test
out-of-order handling. The replay tool gives every run a fresh `session_id` and compares each answer with the
expected one, ignoring `explanation`.

| Test night | Deliveries | Covers |
|---|---|---|
| `Night_Watch_Night_0.json` | 7 | The official sample: failed logins, SIM swap, rules update, account-takeover HOLD |
| `Night_Watch_Hard_1.json` | 19 | Mule ring decline and freeze, frozen account, money in to a frozen account, duplicate and mismatch, hourly hold capacity, insufficient funds, 30-minute spending total, FRAUD and LEGIT verdicts, confirmed-fraud payee, disabling a rule |
| `Night_Watch_Hard_2.json` | 14 | Card testing (small foreign payments, then a big jump), dormant account at 90% and exactly 80%, elderly customer and new beneficiary, memo keywords ignoring case |
| `Night_Watch_Hard_3.json` | 21 | Account takeover with three events in reverse order, duplicates, gap give-up and `STALE_SEQ`, five kinds of bad request |

The three hard nights are written by `test/gen_hard_nights.js`. Their expected answers were worked out **by hand**
from the rules, not copied from the engine's output, so they can catch real mistakes. Each event's reasoning is a
comment in that file. Where the rules leave something open (for example, which decision wins when two rules
match), the expected answer follows the engine's documented choice.

**Current results:** all automated tests pass, and all four test nights replay 61 of 61 deliveries as expected.

### Manual checks performed

- Dashboard and History pages screenshotted with headless Microsoft Edge and inspected.
- Server started with an unreachable `MONGODB_URI`: `/health` and `/decide` kept working and the log fell back to memory.

---

## 18. Deployment

- **Docker:** the `Dockerfile` builds the dashboard in a first stage, then installs only production packages on
  `node:22-alpine` and runs as the non-root `node` user. `docker compose up --build` adds MongoDB 7 with a data volume.
- **Any Node host** (Render, Railway, Fly.io, a VPS): build command `npm install && npm run build`, start command
  `npm start`, Node 20.19 or newer. Set `MONGODB_URI` (for example MongoDB Atlas) and `NW_DASHBOARD_TOKEN`.
- **Run a single instance.** Each night's engine state lives in memory, so two instances would split a night's events.
- The process shuts down cleanly on `SIGINT` / `SIGTERM`, closing the server and the database connection.

---

## 19. Git and GitHub workflow

- **Repository:** `github.com/payel2029/nightWatch`, branch `main`.
- **Ignored files** (`.gitignore`): `node_modules`, `client/node_modules`, `client/dist`, `.env`, logs.
- **Signing in:** GitHub does not accept account passwords for git. Pushing from PowerShell or VS Code uses Git
  Credential Manager, which opens a browser sign-in. MSYS2 git doesn't find Git Credential Manager by itself:
  either point it there with
  `git config --global credential.helper "/c/Program\ Files/Git/mingw64/bin/git-credential-manager.exe"`, or use a
  fine-grained personal access token (Contents: read and write) as the password.
- **Collaboration:** a teammate's parser fix arrived through pull request #1 (branch `fix/parser-confidence`)
  while the MERN work was in progress. It was merged into the local work, not overwritten. The only conflict was in
  `package.json`, resolved by keeping both the new scripts and the new `parser_cases3.js` test. The full test
  suite and all test nights were run on the merged code before pushing.

Commit history at the time of writing:

| Commit | Content |
|---|---|
| `73fcdab`, `98afed1` | First commits: rule engine, parser, tests, sample night |
| `212c875`, `90b306c` | Parser fix for wrong translations marked confident (pull request #1) |
| `86cfc93` | Move to MERN: Express, React dashboard, MongoDB log, Docker, HTTP test, hard test nights |
| `23b3129` | Merge of the MERN work with the parser fix |

---

## 20. Development timeline

| Step | What happened | Result |
|---|---|---|
| 1. First run | `npm start` failed: `node: command not found`. Node v26.15.0 was installed through fnm, but not on `PATH`. The server was started with fnm's `node.exe` directly. | Server running; sample night replayed 7/7 |
| 2. Fixing `PATH` | `fnm` itself wasn't on `PATH` either. Found it in winget's package folder and documented the PowerShell profile and MSYS2 `~/.bashrc` fixes. | `node -v` and `npm test` working in MSYS2 |
| 3. "NOT_FOUND" at `/` | Opening `http://localhost:8080/` showed `{"error":"NOT_FOUND"}`. This was correct: the server only had `/health` and `/decide`. | Explained the API routes |
| 4. Simple page | Added a single HTML page at `/` (status, send an event, replay the sample night) and a `/sample` route. | Page confirmed working in the browser |
| 5. Showing `/decide` output | Printed every answer of the sample night; seq 6 is a HOLD for account takeover. | |
| 6. Harder test nights | Wrote three nights (54 deliveries) with hand-derived expected answers, covering mule rings, capacity, verdicts, card testing, dormant accounts, scams, delivery chaos and bad requests. | 54/54 passed |
| 7. Move to MERN | Replaced the plain `http` server with Express, added the MongoDB decision log with in-memory fallback, built the React dashboard (replacing the single page), added the dashboard token, `.env` support, Docker files and the HTTP contract test. Raised minimum Node to 20.19 (required by Mongoose 9). | All tests pass; 61/61 deliveries; screenshots checked |
| 8. MongoDB start timeout | The in-memory MongoDB failed its first start after 10 seconds (antivirus scanning the new binary). Raised the start timeout to 60 seconds. | MongoDB connected |
| 9. Push to GitHub | The first push from MSYS2 failed (password sign-in not supported). Later, the remote had a teammate's new commits; merged them, fixed the `package.json` conflict, re-tested, pushed. | `main` up to date on GitHub |

---

## 21. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `node: command not found` / `npm: command not found` | Node installed by fnm but not on `PATH` | See [section 14](#14-setup-on-windows) |
| `fnm : The term 'fnm' is not recognized` | winget didn't add fnm to `PATH` | Add the fnm package folder to the user `PATH` |
| MSYS2: Windows paths like `C:\Users\...` fail | bash treats `\` as an escape | Use `/c/Users/...` |
| `{"error":"NOT_FOUND"}` | Unknown route, or the dashboard isn't built | Use `/health` or `/decide`; run `npm run build` for the dashboard |
| `MISSING_FIELD` when posting a test-night file | `/decide` takes one event, not a whole night file | Send the `event` objects one at a time, or use `test/replay.js` / the Replay page |
| Same answer every time you resend an event | Duplicate `seq` gets the stored answer | Use a new `session_id` |
| `npm start` fails: port in use | Another server is already on 8080 | Stop it, or set `PORT` |
| `Instance failed to start within 10000ms` | First start of the downloaded MongoDB is slow | Already fixed (60 s timeout); just retry |
| Dashboard shows "Memory only" | `MONGODB_URI` not set or unreachable | Set it, or use `npm run dev:memdb`; hover the badge for the error |
| `Invalid username or token. Password authentication is not supported` | GitHub needs browser sign-in or a token | Push from PowerShell/VS Code, or use a personal access token |
| `Merge conflict in nightwatch/package.json` | Teammate changed the same file | Keep both changes, run `npm test`, commit the merge |
| PowerShell: `git commit -F -` with a here-string fails | PowerShell 5.1 doesn't pipe here-strings into native programs as expected | Write the message to a file and use `git commit -F <file>` |

---

## 22. Known limits and next steps

- **Single instance:** engine state is in memory; a restart loses live nights (the MongoDB log stays).
- **Rule translation coverage:** most test rules use wording the parser was built around. Unfamiliar wording in
  hidden test nights is the most likely place for mistakes; the AI translator (with an API key) is the fallback.
- **Ambiguous rules:** where the rule language leaves something open, the engine documents its choice (for
  example, the most severe matched decision wins). The official grader may decide differently.
- **Facts are not checked by the hard nights:** they check decisions, reasons, matched rules, actions and balances.
- **Docker files are untested here:** Docker wasn't installed on the development machine.
- **Not yet clicked through in a browser:** the Send event and Replay pages; their logic matches `test/replay.js`.
- **Possible next steps:** persist engine state to MongoDB to survive restarts; more test nights with new rule
  wording; a browser test (for example Playwright) for the dashboard; CI running `npm test` on every push.
