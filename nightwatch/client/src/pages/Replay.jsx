import { useState } from 'react';
import { getJSON } from '../api.js';
import { replayNight } from '../replay.js';
import { FixturePicker, Outcome } from '../components.jsx';

export default function Replay({ onUnauthorized, go }) {
  const [fixture, setFixture] = useState(null);
  const [rows, setRows] = useState([]);
  const [summary, setSummary] = useState(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true); setRows([]); setSummary(null);
    try {
      const night = await getJSON(`/api/fixtures/${encodeURIComponent(fixture)}`);
      const res = await replayNight(night, (r) => setRows((prev) => [...prev, r]));
      setSummary(res);
    } catch (e) { setSummary({ error: e.message }); }
    setBusy(false);
  };

  return (
    <section className="card">
      <h2>Replay a night</h2>
      <p className="sub">Sends every delivery of the fixture to <code>/decide</code> under a fresh session id, out-of-order blocks together, and compares each answer with the expected one.</p>
      <div className="row">
        <FixturePicker value={fixture} onChange={setFixture} onUnauthorized={onUnauthorized} />
        <button className="primary" onClick={run} disabled={busy || !fixture}>{busy ? 'Running…' : 'Run'}</button>
        {summary && !summary.error && (
          <>
            <span className={summary.fail ? 'bad-text' : 'ok-text'}>{summary.pass} passed, {summary.fail} failed</span>
            <button onClick={() => go(`/history?night=${encodeURIComponent(summary.sid)}`)}>Open in history</button>
          </>
        )}
        {summary && summary.error && <span className="bad-text">{summary.error}</span>}
      </div>
      {rows.length > 0 && (
        <table>
          <thead><tr><th>Seq</th><th>Type</th><th>Got</th><th>Expected</th><th>Result</th></tr></thead>
          <tbody>
            {rows.map(({ delivery: d, got, problems }, i) => (
              <tr key={i}>
                <td>{d.event.seq}</td><td>{d.event.type}</td>
                <td><Outcome value={got.body.decision || got.body.error || '?'} status={got.status} /></td>
                <td><Outcome value={d.body.decision || d.body.error || '?'} status={d.status} /></td>
                <td className={problems.length ? 'bad-text' : 'ok-text'}>{problems.length ? '✗ ' + problems.join('; ') : '✓ matches'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
