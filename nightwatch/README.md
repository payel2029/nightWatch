# Night Watch: real-time rule engine (BYTE CITY AI Hackathon, Mission 01)

Plain Node.js (18+), with no dependencies. `GET /health` and `POST /decide`.

```
npm start          # PORT env var, default 8080
npm test           # infrastructure smoke test
```

## Layout
| File | What it does |
|---|---|
| `server.js` | HTTP layer, MALFORMED_JSON, routing |
| `src/validate.js` | Envelope and per-type schema checks → MISSING_FIELD / INVALID_FIELD / UNKNOWN_TYPE |
| `src/engine.js` | Per-session state, re-ordering buffer, gap timeout and give-up, idempotency (duplicate → stored answer, PAYLOAD_MISMATCH, STALE_SEQ), the 7-step decision pipeline, ledger, holds and hourly capacity, analyst verdicts, freezes, confirmed-fraud payees |
| `src/rules.js` | Ruleset compile (priority, then id) + evaluation of condition trees with the strict operator semantics of Rule Language §1.4 |
| `src/parser.js` | Hand-written English → rule translator following the desk's conventions (§1.7) and the keyword table |
| `src/llm.js` | Optional AI translator (Anthropic or any OpenAI-compatible API) for rules the hand parser is unsure about |
| `src/features.js` | Every built-in fact and feature of the keyword table, computed from the night's history (§1.6) |

## Optional AI translator
Set one of these on your host:
- `ANTHROPIC_API_KEY` (model: `NW_LLM_MODEL`, default `claude-haiku-5-5`)
- `OPENAI_API_KEY`, plus `OPENAI_BASE_URL` for any OpenAI-compatible provider (default model `gpt-4o-mini`)

`NW_LLM_MODE=hybrid` (the default) sends only the rules the hand parser couldn't fully link to keywords. `llm-first` sends every rule. `off` disables it.
`NW_LLM_TIMEOUT_MS` defaults to 5500. If the call fails or times out, the hand parser's result is used. Results are cached per rule text.

## Tests
`node test/parser_cases.js`, `node test/parser_cases2.js`, `node test/features.js`, `node test/smoke.js`, and `node test/replay.js fixtures/Night_Watch_Night_0.json http://localhost:8080`.

## Concurrency
Node runs on one thread and each event is processed synchronously in seq order, so a rush of requests
on one account can't race. Events that arrive early wait (as pending promises) until their turn comes or
until the missing seq is given up after `gap_timeout_ms`.

## Deploy
Any Node host (Render, Railway, Fly, a VPS) works, as does the included Dockerfile. Run it as a single
instance, because state is in memory.
