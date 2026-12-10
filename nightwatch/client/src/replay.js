import { postDecide } from './api.js';

// Same delivery model as test/replay.js: deliveries in one out-of-order block are sent together (20 ms apart).
export function groupDeliveries(deliveries) {
  const groups = [];
  for (const d of deliveries) {
    const last = groups[groups.length - 1];
    const key = d.wave === 'seq' ? null : `${d.wave}:${d.block}`;
    if (key && last && last.key === key) last.items.push(d);
    else groups.push({ key, items: [d] });
  }
  return groups;
}

/** Differences between an expected {status, body} and the answer we got. `explanation` is not compared. */
export function diff(exp, got) {
  const out = [];
  if (exp.status !== got.status) out.push(`status ${got.status} ≠ ${exp.status}`);
  const gb = got.body && typeof got.body === 'object' ? got.body : {};
  for (const k of Object.keys(exp.body || {})) {
    if (k === 'explanation') continue;
    if (k === 'facts') {
      for (const f of Object.keys(exp.body.facts)) {
        const g = gb.facts ? gb.facts[f] : undefined;
        if (JSON.stringify(g) !== JSON.stringify(exp.body.facts[f])) out.push(`facts.${f}: ${JSON.stringify(g)} ≠ ${JSON.stringify(exp.body.facts[f])}`);
      }
    } else if (JSON.stringify(gb[k]) !== JSON.stringify(exp.body[k])) out.push(`${k}: ${JSON.stringify(gb[k])} ≠ ${JSON.stringify(exp.body[k])}`);
  }
  return out;
}

/** Replay a night under a fresh session id; onResult is called for every delivery as it is answered. */
export async function replayNight(night, onResult) {
  const sid = `ui-${Date.now()}`;
  let pass = 0;
  let fail = 0;
  for (const g of groupDeliveries(night.deliveries)) {
    const results = await Promise.all(g.items.map((d, i) =>
      new Promise((r) => setTimeout(r, i * 20)).then(() => postDecide({ ...d.event, session_id: sid }))));
    g.items.forEach((d, i) => {
      const problems = diff({ status: d.status, body: d.body }, results[i]);
      if (problems.length) fail++; else pass++;
      onResult({ delivery: d, got: results[i], problems });
    });
  }
  return { sid, pass, fail };
}
