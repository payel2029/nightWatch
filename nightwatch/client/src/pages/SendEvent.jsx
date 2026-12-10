import { useEffect, useState } from 'react';
import { getJSON, postDecide } from '../api.js';
import { FixturePicker, Json, Outcome } from '../components.jsx';

export default function SendEvent({ onUnauthorized }) {
  const [fixture, setFixture] = useState(null);
  const [night, setNight] = useState(null);
  const [idx, setIdx] = useState(0);
  const [sid, setSid] = useState(() => `ui-${Date.now()}`);
  const [text, setText] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!fixture) return;
    getJSON(`/api/fixtures/${encodeURIComponent(fixture)}`).then((n) => { setNight(n); setIdx(0); }).catch(() => setNight(null));
  }, [fixture]);

  const load = (i) => {
    const d = night && night.deliveries[i];
    if (!d) return;
    setText(JSON.stringify({ ...d.event, session_id: sid }, null, 2));
    setIdx(i);
  };
  const send = async () => {
    setBusy(true);
    const sent = night && night.deliveries[idx];
    const fromFixture = sent && text === JSON.stringify({ ...sent.event, session_id: sid }, null, 2);
    try { setResult({ ...(await postDecide(text)), expected: fromFixture ? sent : null }); } catch (e) { setResult({ status: 0, body: String(e), ms: 0 }); }
    setBusy(false);
    if (fromFixture && idx < night.deliveries.length - 1) load(idx + 1); // ready the next sample event
  };
  const expected = result && result.expected;

  return (
    <div className="grid">
      <section className="card">
        <h2>Event</h2>
        <div className="row">
          <FixturePicker value={fixture} onChange={setFixture} onUnauthorized={onUnauthorized} />
          <select value={idx} onChange={(e) => load(Number(e.target.value))} disabled={!night}>
            {(night ? night.deliveries : []).map((d, i) => (
              <option key={i} value={i}>{i + 1}. seq {d.event.seq} {d.event.type}</option>
            ))}
          </select>
          <button onClick={() => load(idx)} disabled={!night}>Load</button>
        </div>
        <div className="row">
          <label className="sub">session_id</label>
          <input value={sid} onChange={(e) => setSid(e.target.value)} />
          <button onClick={() => { setSid(`ui-${Date.now()}`); setIdx(0); setText(''); setResult(null); }}>New night</button>
        </div>
        <textarea value={text} onChange={(e) => setText(e.target.value)} spellCheck={false}
          placeholder="Paste an event JSON, or load one from a fixture. Start a night with its SESSION_START (seq 1)." />
        <div className="row">
          <button className="primary" onClick={send} disabled={busy || !text.trim()}>{busy ? 'Sending…' : 'Send to /decide'}</button>
          <span className="sub">Sending advances to the next event of the fixture.</span>
        </div>
      </section>
      <section className="card">
        <h2>Response {result && <span className="sub">HTTP {result.status} · {result.ms} ms</span>}</h2>
        {result ? (
          <>
            {result.body && result.body.decision && <p><Outcome value={result.body.decision} status={result.status} /> {result.body.explanation}</p>}
            <Json value={result.body} />
            {expected && <details><summary className="sub">Expected answer in the fixture</summary><Json value={expected.body} /></details>}
          </>
        ) : <p className="sub">No request sent yet.</p>}
      </section>
    </div>
  );
}
