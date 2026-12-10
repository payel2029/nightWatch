'use strict';
// Replay a Night file against a running service: node test/replay.js <night.json> [baseUrl]
// Deliveries in the same out-of-order block are sent concurrently in the listed order (small stagger).
const fs = require('fs');
const file = process.argv[2] || 'fixtures/Night_Watch_Night_0.json';
const base = process.argv[3] || 'http://localhost:8080';
const night = JSON.parse(fs.readFileSync(file, 'utf8'));
const sid = 'replay-' + Date.now();

async function post(ev) {
  const r = await fetch(base + '/decide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...ev, session_id: sid }) });
  return { status: r.status, body: await r.json() };
}
function diff(exp, got) {
  const out = [];
  if (exp.status !== got.status) out.push(`status ${got.status} != ${exp.status}`);
  for (const k of Object.keys(exp.body)) {
    if (k === 'explanation') continue;
    if (k === 'facts') {
      for (const f of Object.keys(exp.body.facts)) {
        const g = got.body.facts ? got.body.facts[f] : undefined;
        if (JSON.stringify(g) !== JSON.stringify(exp.body.facts[f])) out.push(`facts.${f}: ${JSON.stringify(g)} != ${JSON.stringify(exp.body.facts[f])}`);
      }
    } else if (JSON.stringify(got.body[k]) !== JSON.stringify(exp.body[k])) out.push(`${k}: ${JSON.stringify(got.body[k])} != ${JSON.stringify(exp.body[k])}`);
  }
  return out;
}
(async () => {
  const groups = [];
  for (const d of night.deliveries) {
    const last = groups[groups.length - 1];
    if (d.wave !== 'seq' && last && last.key === `${d.wave}:${d.block}`) last.items.push(d);
    else groups.push({ key: d.wave === 'seq' ? null : `${d.wave}:${d.block}`, items: [d] });
  }
  let pass = 0, fail = 0;
  for (const g of groups) {
    const results = await Promise.all(g.items.map((d, i) => new Promise((r) => setTimeout(r, i * 20)).then(() => post(d.event))));
    g.items.forEach((d, i) => {
      const dd = diff({ status: d.status, body: d.body }, results[i]);
      if (dd.length) { fail++; console.log(`seq ${d.event.seq} ${d.event.type} FAIL: ${dd.join('; ')}`); }
      else { pass++; console.log(`seq ${d.event.seq} ${d.event.type} ok`); }
    });
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
