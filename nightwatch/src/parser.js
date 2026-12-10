'use strict';
/**
 * Hand-written English → compiled rule translator, following "How the desk speaks"
 * (Rule Language §1.7) and the keyword table (§2).
 *
 * parseRuleText(text) -> { when, then: {decision, reason, freeze}, stop, confident }
 * `confident` is false when some phrase could not be linked to a keyword (it then reads a
 * missing fact, which is also what the spec wants for undefined things) — the LLM, if
 * configured, gets a second look at those rules.
 */
const { CompilationError } = require('./errors');
const { FEATURE_DESCS, K_OUT4 } = require('./features');

// ================================================================ normalisation / protection
const KIND_WORDS = [
  ['cashout', '(?:an? )?(?:mfs )?cash[- ]?outs?(?: through (?:an? )?(?:mfs )?agents?)?'],
  ['card', '(?:an? )?card (?:payments?|transactions?|txns?)'],
  ['bill', '(?:an? )?bill payments?'],
  ['transfer', '(?:an? )?transfers?'],
  ['login', '(?:an? )?log-?ins?(?: attempts?)?'],
];
const KIND_ALT = KIND_WORDS.map(([, re]) => `(?:${re})`).join('|');
const KIND_SEP = '(?:\\s*,\\s*(?:or |and )?|\\s+(?:or|and)\\s+)';
const KIND_RUN = new RegExp(`(?:${KIND_ALT})(?:${KIND_SEP}(?:${KIND_ALT}))+`, 'g');
function kindsIn(s) {
  const out = new Set();
  for (const [k, re] of KIND_WORDS) if (new RegExp(`\\b${re}\\b`).test(s)) out.add(k);
  return [...out].sort();
}

// published enum values said in plain words → [fact, value]
const ENUMS = [
  [/\bnpsb\b/, 'event.rail', 'NPSB'], [/\bbeftn\b/, 'event.rail', 'BEFTN'], [/\brtgs\b/, 'event.rail', 'RTGS'],
  [/\binternal(?: transfer)?\b|\bwithin the bank\b|\binside the bank\b/, 'event.rail', 'INTERNAL'],
  [/\bstudents?\b/, 'event.customer.segment', 'STUDENT'], [/\bsalaried\b/, 'event.customer.segment', 'SALARIED'],
  [/\bbusiness(?:es)?\b/, 'event.customer.segment', 'BUSINESS'], [/\belderly\b/, 'event.customer.segment', 'ELDERLY'],
  [/\bexpat[ _-]famil(?:y|ies)\b/, 'event.customer.segment', 'EXPAT_FAMILY'], [/\bgeneral\b/, 'event.customer.segment', 'GENERAL'],
  [/\bonline\b/, 'event.entry_mode', 'ONLINE'], [/\b(?:pos|point[- ]of[- ]sale)\b/, 'event.entry_mode', 'POS'],
  [/\bfraud\b/, 'event.verdict', 'FRAUD'], [/\blegit(?:imate)?\b/, 'event.verdict', 'LEGIT'],
];
const AGE_VALUES = { '18': '18-25', '26': '26-35', '36': '36-45', '46': '46-59' };
const TYPE_WORDS = [
  [/^(?:an? )?mfs cash-?outs?$|^(?:an? )?cash-?outs?$/, 'MFS_CASHOUT'], [/^(?:an? )?card payments?$/, 'CARD_TXN'],
  [/^(?:an? )?bill payments?$/, 'BILL_PAY'], [/^(?:an? )?transfers?$/, 'TRANSFER'], [/^(?:an? )?log-?ins?$/, 'LOGIN'],
  [/^(?:an? )?sim swaps?$/, 'SIM_SWAP'], [/^(?:an? )?device changes?$/, 'DEVICE_CHANGE'], [/^(?:an? )?password resets?$/, 'PASSWORD_RESET'],
  [/^(?:an? )?beneficiary adds?$/, 'BENEFICIARY_ADD'], [/^(?:an? )?salary credits?$/, 'SALARY_CREDIT'],
  [/^(?:an? )?incoming remittances?$/, 'REMITTANCE_IN'], [/^(?:an? )?analyst verdicts?$/, 'ANALYST_VERDICT'],
];
const KIND_TO_TYPE = { transfer: 'TRANSFER', cashout: 'MFS_CASHOUT', card: 'CARD_TXN', bill: 'BILL_PAY', login: 'LOGIN' };

function protect(text) {
  const st = { q: [], p: [], l: [] };
  let t = String(text).replace(/[“”„‟″]/g, '"').replace(/[‘’‛`´]/g, "'").replace(/\s+/g, ' ').trim();
  t = t.replace(/"([^"]*)"/g, (_, s) => `⟦q${st.q.push(s) - 1}⟧`);
  t = t.toLowerCase();
  // "hold" used as a verb in a condition header ("when both of these hold:") is not the HOLD outcome
  t = t.replace(/\b(these|those|the following|(?:the )?conditions|things|of them)\s+(all\s+)?holds?\b/g, '$1 $2are true');
  // event kinds lists → ⟦k:a+b⟧
  t = t.replace(KIND_RUN, (m) => `⟦k:${kindsIn(m).join('+')}⟧`);
  // typed values
  t = t.replace(/\bthe string ⟦q(\d+)⟧/g, '⟦q$1⟧');
  t = t.replace(/\bthe (?:boolean|value) (true|false)\b/g, '$1');
  // age bands
  t = t.replace(/\b(?:aged? |age band (?:is )?|age (?:group )?(?:is )?)?(?:of )?60 (?:or (?:more|older|over)|and (?:over|older|above))|\b60\+/g, '⟦age:60+⟧');
  t = t.replace(/\b(?:aged? (?:band )?|age band (?:is )?|age group (?:is )?)?(?:between )?(18|26|36|46) ?(?:-|–|to|through|and) ?(25|35|45|59)\b/g, (m, a, b) => (AGE_VALUES[a] && AGE_VALUES[a].endsWith(b) ? `⟦age:${a}-${b}⟧` : m));
  t = t.replace(/,?\s*which is (?:never|always) true/g, '');
  // contains_any operator
  t = t.replace(/\bcontains? any of (?:these|the following)(?: (?:words|values|strings|texts|phrases))?,? ignoring case:?\s*/g, '⟦op:contains⟧ ');
  // comparator boundaries
  t = t.replace(/\bat least (?:the number )?(-?\d+)/g, '⟦c:gte:$1⟧');
  t = t.replace(/\b(?:no|not) more than (?:the number )?(-?\d+)/g, '⟦c:lte:$1⟧');
  t = t.replace(/(?<![\w-])(-?\d+)((?: taka| tk| minutes?(?: ago)?| times?| days?(?: ago)?| percent| per cent|%| hours?| (?:outgoing )?payments?| (?:failed )?log-?ins?)?) or (more|less|fewer)\b/g,
    (_, n, unit, w) => `⟦c:${w === 'more' ? 'gte' : 'lte'}:${n}⟧${unit}`);
  t = t.replace(/\bmore than (?:the number )?(-?\d+)/g, '⟦c:gt:$1⟧');
  t = t.replace(/\b(?:less|fewer) than (?:the number )?(-?\d+)/g, '⟦c:lt:$1⟧');
  t = t.replace(/\bthe number (-?\d+)/g, '⟦n:$1⟧');
  t = t.replace(/\bthe number ⟦c:/g, '⟦c:');
  // inclusion phrases (often set off by commas)
  t = t.replace(/,?\s*\b(?:not counting|excluding|leaving out|without counting) (?:this|the current) (?:one|event|payment|transfer|cash-?out|card payment|transaction)(?: itself)?\b\s*,?/g, ' ⟦exc⟧ ');
  t = t.replace(/,?\s*\b(?:including|counting|together with|along with|plus) (?:this|the current|the present) (?:one|event|payment|transfer|cash-?out|card payment|transaction)(?: (?:too|as well|itself))?\b\s*,?/g, ' ⟦inc⟧ ');
  t = t.replace(/,?\s*\b(?:this|the current) (?:one|event|payment|transfer|cash-?out|card payment|transaction) (?:included|also counts|counts too|counts as well|is (?:also )?(?:included|counted))\b\s*,?/g, ' ⟦inc⟧ ');
  // a time window set off by commas ("the total ..., in the 90 minutes before this one, is ...") belongs to its
  // own condition: drop the leading comma, and the trailing one only when the condition's verb follows
  t = t.replace(/,\s*(in the (?:last |past |previous )?\d+ minutes? (?:before|leading up to|prior to) (?:this|the current) (?:one|event|payment|transfer|cash-?out|card payment|transaction))(\s*⟦(?:inc|exc)⟧)?\s*(?:,\s*(?=(?:is|are|was|were|equals|numbers?|comes? to|adds? up|totals?)\b))?/g, ' $1$2 ');
  // parentheticals
  for (let i = 0; i < 3; i++) t = t.replace(/\(([^()]*)\)/g, (_, s) => `⟦p${st.p.push(s.trim()) - 1}⟧`);
  // value lists after one of / none of / contains
  t = protectLists(t, st);
  return { t, st };
}

const ENUM_WORD_RE = '(?:npsb|beftn|rtgs|internal|students?|salaried|business|elderly|expat[ _-]family|general|online|pos|point[- ]of[- ]sale|fraud|legit|⟦age:[^⟧]+⟧|⟦k:[^⟧]+⟧|(?:an? )?(?:mfs )?cash-?outs?|(?:an? )?card payments?|(?:an? )?bill payments?|(?:an? )?transfers?|(?:an? )?log-?ins?|(?:an? )?sim swaps?|(?:an? )?device changes?|(?:an? )?password resets?|(?:an? )?beneficiary adds?|(?:an? )?salary credits?|(?:an? )?incoming remittances?)';
const ITEM_RE = `(?:⟦q\\d+⟧|⟦n:-?\\d+⟧|-?\\d+|true|false|null|${ENUM_WORD_RE})`;
const LIST_SEP = '(?:\\s*,\\s*(?:or |and )?|\\s+(?:or|and)\\s+)';
function protectLists(t, st) {
  const head = /(\b(?:is |are |was )?(?:one|none) of(?: (?:these|the following))?(?: (?:values|strings|numbers|words|places|cities|categories|countries|methods|merchants|names))?:?\s*|⟦op:contains⟧\s*)/g;
  const itemsRe = new RegExp(`^${ITEM_RE}(?:${LIST_SEP}${ITEM_RE})*`);
  let out = '', last = 0, m;
  while ((m = head.exec(t))) {
    const start = m.index + m[0].length;
    const rest = t.slice(start);
    if (/^an empty list/.test(rest)) continue;
    const im = rest.match(itemsRe);
    if (!im) continue;
    const raw = im[0];
    const items = raw.split(new RegExp(LIST_SEP)).map((s) => s.trim()).filter(Boolean);
    out += t.slice(last, start) + `⟦l${st.l.push(items) - 1}⟧`;
    last = start + raw.length;
    head.lastIndex = last;
  }
  return out + t.slice(last);
}

// ================================================================ outcome
const REASONS = [
  [/\bas (?:an? )?account takeovers?\b/, 'ACCOUNT_TAKEOVER'],
  [/\bas (?:an? )?mule activit(?:y|ies)\b/, 'MULE_ACTIVITY'],
  [/\bas (?:an? )?social engineering scams?\b/, 'SOCIAL_ENGINEERING_SCAM'],
  [/\bas (?:an? )?card testing\b/, 'CARD_TESTING'],
  [/\bas (?:an? )?dormant reactivations?\b/, 'DORMANT_REACTIVATION'],
  [/\bwith no fraud reason\b|\bwith(?:out)? (?:any|a) fraud reason\b|\bno fraud reason\b/, 'NONE'],
];

function extractOutcome(t) {
  let decision = null;
  const dm = t.match(/\b(approve|hold|decline)\b/);
  if (dm) decision = dm[1].toUpperCase();
  if (!decision) throw new CompilationError('no outcome');

  let reason = null;
  for (const [re, code] of REASONS) if (re.test(t)) { reason = code; break; }
  const freeze = /\bfreez(?:e|ing) (?:the|their|this|its) account\b/.test(t) && decision === 'DECLINE';
  const stopYes = /\b(?:don't|do not|dont|never|no need to) (?:check|evaluate|look at|run|consider) any (?:further|more|other|later|remaining) rules?\b/.test(t);
  const stopNo = /\bkeep checking(?: the rest)?\b|\bcontinue checking\b|\bcarry on checking\b/.test(t);
  const stop = stopYes && !stopNo ? true : stopYes;

  // strip outcome words to leave the condition
  let c = t;
  c = c.replace(/(?:,?\s*(?:and\s+)?(?:then\s+|in that case,?\s+)?)\b(?:approve|hold|decline)\b(?: (?:it|this|the (?:payment|event|transaction|transfer)))?(?:\s+⟦p\d+⟧|\s+for (?:the )?analysts?(?: to (?:review|look at))?(?: it)?)?/g, ' ⟦OUT⟧ ');
  for (const [re] of REASONS) c = c.replace(new RegExp(`,?\\s*${re.source}`, 'g'), ' ');
  c = c.replace(/,?\s*(?:and\s+)?(?:also\s+)?\bfreez(?:e|ing) (?:the|their|this|its) account\b/g, ' ');
  c = c.replace(/,?\s*(?:and\s+)?(?:then\s+)?\b(?:don't|do not|dont|never|no need to) (?:check|evaluate|look at|run|consider) any (?:further|more|other|later|remaining) rules?\b(?: after (?:it|this|that))?/g, ' ');
  c = c.replace(/,?\s*(?:and\s+)?(?:then\s+)?\b(?:keep|continue|carry on) checking(?: the rest(?: of the rules)?)?\b/g, ' ');
  c = c.replace(/\b(?:once|if|when|after|whenever) (?:that|this|it|the rule|these|those|all that|all this)(?: rule)? (?:matches|match|applies|apply|happens|is the case|are true|is true|hold|holds|fires)\b,?/g, ' ');
  return { decision, reason, freeze, stop, stopSaid: stopYes || stopNo, cond: c };
}

function cleanCond(c) {
  // the condition is what is left around ⟦OUT⟧; join pieces
  let parts = c.split('⟦OUT⟧').map((s) => s.trim());
  parts = parts.map(stripEdges).filter((s) => s && !/^[,.;:\s]*$/.test(s));
  let s = parts.join(', ');
  s = s.replace(/\.\s+/g, ', ').replace(/\s*,\s*,/g, ',');
  return stripEdges(s);
}
function stripEdges(s) {
  let prev;
  do {
    prev = s;
    s = s.trim()
      .replace(/^[,.;:]+/, '').replace(/[,.;:]+$/, '').trim()
      .replace(/^(?:and|then|so|also|but)\b\s*/, '')
      .replace(/\s*\b(?:and|then|so|but)$/, '')
      .replace(/^(?:only )?(?:if|when|whenever|where|in case|provided that|as soon as|for (?:any|every|each) (?:event|payment|transaction)s? (?:where|in which|when))\b\s*/, '')
      .replace(/^(?:it should be|you should)\b\s*/, '');
  } while (s !== prev);
  return s;
}

// ================================================================ condition structure
const HEADER_ALL = /^(?:all (?:of )?(?:these|the following|this)|(?:every|each) one of these|both of these|(?:two|three|four|five|six|seven|eight|\d+) (?:things|conditions)|the following)\b(?:[^:⟦]|⟦[^⟧]*⟧)*?:\s*(.*)$/;
const HEADER_ANY = /^(?:any (?:one )?of (?:these|the following)|at least one of (?:these|the following)|one or more of (?:these|the following)|(?:either )?one of (?:these|the following))\b(?:[^:⟦]|⟦[^⟧]*⟧)*?:\s*(.*)$/;
const LEAD = /^(?:,\s*)?(?:and|or|plus|also|as well as)?\s*(?:,\s*)?(?:on top of (?:both|all|each|either|any)? ?(?:of )?(?:those|these|that|them)(?: (?:two|three|four|things|conditions))?|in addition(?: to (?:those|that|these|both))?|on top of that|besides (?:that|those)|as well|additionally|finally|lastly)?\s*,?\s*/;

function splitTop(s, sepRe) {
  // split on separators outside of nothing (all nesting already protected); returns raw pieces
  return s.split(sepRe).map((x) => x.trim()).filter((x) => x.length);
}

const MEMO = new Map();
function parseCond(s, depth = 0) {
  s = stripEdges(s);
  const key = s;
  if (MEMO.has(key)) return MEMO.get(key);
  const r = parseCondInner(s, depth);
  MEMO.set(key, r);
  return r;
}
function parseCondInner(s, depth) {
  if (depth > 12) return unknownLeaf(s);
  if (!s) return { node: { all: [] }, unk: 1 };

  if (/^all of an empty (?:list|group|set) of conditions/.test(s)) return { node: { all: [] }, unk: 0 };
  if (/^(?:any|at least one|one) of an empty (?:list|group|set) of conditions/.test(s)) return { node: { any: [] }, unk: 0 };

  let m = s.match(HEADER_ANY);
  if (m) return group('any', listItems(m[1]), depth);
  m = s.match(HEADER_ALL);
  if (m) return group('all', listItems(m[1]), depth);

  // spoken list: "A, B, and C" / "A; B; or C"
  const items = listItems(s);
  if (items.length > 1) {
    const ors = items.filter((x) => /^,?\s*or\b/.test(x.raw)).length;
    const ands = items.filter((x) => /^,?\s*and\b/.test(x.raw)).length;
    return group(ors > ands ? 'any' : 'all', items, depth);
  }

  m = s.match(/^it is not the case that\s+(.*)$/);
  if (m) { const r = parseCond(m[1], depth + 1); return { node: { not: r.node }, unk: r.unk }; }

  if (/^both\b/.test(s)) { const r = binary(s.replace(/^both\s+/, ''), 'and', depth); if (r) return { node: { all: r.nodes }, unk: r.unk }; }
  if (/^either\b/.test(s)) { const r = binary(s.replace(/^either\s+/, ''), 'or', depth); if (r) return { node: { any: r.nodes }, unk: r.unk }; }
  s = s.replace(/^(?:both|either)\s+/, '');

  // bare "A and B" / "A or B" (never mixed, per §1.7)
  const leafTry = parseLeaf(s);
  let best = null;
  for (const conj of ['and', 'or']) {
    const r = binary(s, conj, depth);
    if (r && r.unk <= leafTry.unk && (!best || r.unk < best.r.unk)) best = { conj, r };
  }
  if (best) return { node: best.conj === 'and' ? { all: best.r.nodes } : { any: best.r.nodes }, unk: best.r.unk };
  return leafTry;
}

function listItems(s) {
  const sep = s.includes(';') ? /\s*;\s*/ : /\s*,\s*/;
  const raw = splitTop(s, sep);
  const items = [];
  for (let i = 0; i < raw.length; i++) {
    let r = raw[i];
    // a nested header with a colon swallows the rest
    if (sep.source.includes(',') && r.replace(/⟦[^⟧]*⟧/g, '').includes(':') && i + 1 < raw.length) {
      items.push({ raw: r, text: [r, ...raw.slice(i + 1)].join(', ').replace(LEAD, '') });
      break;
    }
    // pure connector piece ("and on top of both of those") merges into the next one
    if (!r.replace(LEAD, '').trim() && i + 1 < raw.length) { raw[i + 1] = r + ' ' + raw[i + 1]; continue; }
    items.push({ raw: r, text: r.replace(LEAD, '') });
  }
  return items;
}

function group(kind, items, depth) {
  const nodes = [];
  let unk = 0;
  for (const it of items) { const r = parseCond(it.text, depth + 1); nodes.push(r.node); unk += r.unk; }
  return { node: { [kind]: nodes }, unk };
}

function binary(s, conj, depth) {
  const re = new RegExp(`\\s(?:,\\s*)?${conj}\\s`, 'g');
  const cuts = [];
  let m;
  while ((m = re.exec(s))) cuts.push([m.index, m.index + m[0].length]);
  if (!cuts.length) return null;
  let best = null;
  for (const [a, b] of cuts) {
    const left = s.slice(0, a);
    let right = s.slice(b);
    // shared subject: "the hour is at least 1 and less than 5" → right side reuses the left subject
    const bare = right.trim().match(/^(⟦c:[^⟧]+⟧)(?:\s+[a-z]+)?$/);
    const leftComps = [...left.matchAll(/⟦c:[^⟧]+⟧/g)];
    if (bare && leftComps.length) {
      const lc = leftComps[leftComps.length - 1];
      right = left.slice(0, lc.index) + bare[1] + left.slice(lc.index + lc[0].length);
    }
    const L = parseCond(left, depth + 1), R = parseCond(right, depth + 1);
    const unk = L.unk + R.unk;
    if (!best || unk < best.unk) best = { nodes: [L.node, R.node], unk };
  }
  // flatten same-kind children
  const key = conj === 'and' ? 'all' : 'any';
  best.nodes = best.nodes.flatMap((n) => (n[key] && Object.keys(n).length === 1 ? n[key] : [n]));
  return best;
}

// ================================================================ leaves
let ST = null; // protected-token store of the text being parsed

function expandP(s) { return s.replace(/⟦p(\d+)⟧/g, (_, i) => ' ' + ST.p[+i] + ' ').replace(/\s+/g, ' ').trim(); }

function parseValue(tok, fact) {
  tok = tok.trim().replace(/[.,;]+$/, '');
  let m;
  if ((m = tok.match(/^⟦q(\d+)⟧$/))) return { ok: true, v: ST.q[+m[1]] };
  if ((m = tok.match(/^⟦n:(-?\d+)⟧$/))) return { ok: true, v: Number(m[1]) };
  if ((m = tok.match(/^⟦age:([^⟧]+)⟧$/))) return { ok: true, v: m[1], enumFact: 'event.customer.age_band' };
  if (/^-?\d+$/.test(tok)) return { ok: true, v: Number(tok) };
  if (tok === 'true' || tok === 'false') return { ok: true, v: tok === 'true' };
  if (tok === 'null') return { ok: true, v: null };
  if ((m = tok.match(/^⟦k:([^⟧]+)⟧$/))) return { ok: true, multi: m[1].split('+').map((k) => KIND_TO_TYPE[k]) };
  for (const [re, t] of TYPE_WORDS) if (re.test(tok)) return { ok: true, v: t, enumFact: 'event.type' };
  for (const [re, f, v] of ENUMS) if (new RegExp(`^(?:an? )?${re.source}$`).test(tok)) return { ok: true, v, enumFact: f };
  return { ok: false };
}

function parseList(idx, fact) {
  const vals = [];
  for (const it of ST.l[idx]) {
    const p = parseValue(it, fact);
    if (!p.ok) return null;
    if (p.multi) vals.push(...p.multi); else vals.push(p.v);
  }
  return vals;
}

const VALUE_TAIL = `(⟦q\\d+⟧|⟦n:-?\\d+⟧|⟦age:[^⟧]+⟧|-?\\d+|true|false|null|${ENUM_WORD_RE})`;

function parseLeaf(raw) {
  const s0 = stripEdges(raw);
  const s = expandP(s0);
  let m;

  // is_missing
  if ((m = s.match(/^(.*?)\s+(?:is|are|was)\s+(?:missing or null|null or missing|missing|absent or null)$/))) {
    return mkLeaf(m[1], 'is_missing', null, s);
  }
  // empty lists
  if ((m = s.match(/^(.*?)\s+(?:is |are )?(one|none) of an empty list(?: of values)?/))) {
    return mkLeaf(m[1], m[2] === 'one' ? 'in' : 'not_in', [], s);
  }
  // contains_any
  if ((m = s.match(/^(.*?)\s*⟦op:contains⟧\s*⟦l(\d+)⟧/))) {
    const vals = parseList(+m[2]); if (vals) return mkLeaf(m[1], 'contains_any', vals.map(String), s);
  }
  if ((m = s.match(/^(.*?)\s*⟦op:contains⟧\s*an empty list/))) return mkLeaf(m[1], 'contains_any', [], s);
  // in / not_in
  if ((m = s.match(/^(.*?)\s+(?:is |are |was )?(one|none) of(?: (?:these|the following))?(?: \w+)?:?\s*⟦l(\d+)⟧/))) {
    const vals = parseList(+m[3]);
    if (vals) return mkLeaf(m[1], m[2] === 'one' ? 'in' : 'not_in', vals, s);
  }
  // neq
  if ((m = s.match(new RegExp(`^(.*?)\\s+(?:is not equal to|isn't equal to|does not equal|doesn't equal|is something other than|is anything other than|is other than)\\s+${VALUE_TAIL}$`)))) {
    const p = parseValue(m[2]); if (p.ok && !p.multi) return mkLeaf(m[1], 'neq', p.v, s, p.enumFact);
  }
  // comparators
  const comps = [...s.matchAll(/⟦c:(gte|lte|gt|lt):(-?\d+)⟧/g)];
  if (comps.length) {
    let main = comps[comps.length - 1], filter = null;
    if (comps.length > 1) {
      // An amount filter ("transfers of at least 10000 Taka") is a Taka value that is not the
      // leaf's own comparison ("... is 3 or more"). A count ("used for 3 or more card payments")
      // is never a filter, whatever word precedes it.
      const isFilter = (c) => {
        const before = s.slice(0, c.index), after = s.slice(c.index + c[0].length);
        return /^\s*(?:taka|tk)\b/.test(after) && !/\b(?:is|are|was|were)\s*$/.test(before);
      };
      const f = comps.find(isFilter);
      if (f) { filter = f; main = comps.find((c) => c !== f) || main; }
    }
    const subject = (s.slice(0, main.index) + ' ⟦V⟧ ' + s.slice(main.index + main[0].length)).replace(/\s+/g, ' ');
    return mkLeaf(subject, main[1], Number(main[2]), s, null, filter ? { op: filter[1], v: Number(filter[2]) } : null);
  }
  // eq with a quoted value after a verb phrase: "the latest password reset was done by "CALL_CENTER""
  if ((m = s.match(/^(.*?)\s+(?:is|are|was|were)\s+(?:done |made |carried out |performed )?(?:by|via|through|using|with)\s+(⟦q\d+⟧)$/))) {
    const p = parseValue(m[2]);
    if (p.ok) return mkLeaf(m[1], 'eq', p.v, s);
  }
  // eq with explicit value at the end
  if ((m = s.match(new RegExp(`^(.*?)\\s+(?:is equal to|is exactly|equals|is|are|was|were)\\s+${VALUE_TAIL}$`)))) {
    const p = parseValue(m[2]);
    if (p.ok && !p.multi) return mkLeaf(m[1], 'eq', p.v, s, p.enumFact);
  }
  // statement forms
  return statement(s);
}

// boolean / enum statements without an explicit operator
function statement(s) {
  const neg = false;
  if (/never (?:paid|sent|transferred)|not (?:paid|sent) (?:to )?(?:them |it )?before|new payee|payee (?:is|was) new|first time (?:paying|sending)/.test(s)) return ok('counterparty.is_new', 'eq', true);
  if (/confirmed/.test(s) && /fraud/.test(s)) return ok('counterparty.confirmed_fraud', 'eq', true);
  if (/\b(?:home|usual) (?:city|district|area|place|geo|location)\b|\bhome geo\b/.test(s) && /\b(?:made|from|in|at|where|place|geo|city|district)\b/.test(s)) {
    if (/\b(?:not|outside|away from|other than)\b/.test(s)) return ok('txn.geo_is_home', 'eq', false);
    return ok('txn.geo_is_home', 'eq', true);
  }
  if (/\blog-?in\b/.test(s) && /\b(?:succeeded|worked|was successful|went through)\b/.test(s)) return ok('event.success', 'eq', true);
  if (/\blog-?in\b/.test(s) && /\b(?:failed|did not work|didn't work|was unsuccessful)\b/.test(s)) return ok('event.success', 'eq', false);
  // event type: "it's a card payment", "the event is an MFS cash-out"
  let m = s.match(/^(?:it(?:'s| is| was)|this is|the event is|the event was|the payment is)\s+(.*)$/);
  if (m) {
    for (const [re, t] of TYPE_WORDS) if (re.test(m[1].trim())) return ok('event.type', 'eq', t);
  }
  if ((m = s.match(/⟦age:([^⟧]+)⟧/))) return ok('event.customer.age_band', 'eq', m[1]);
  for (const [re, f, v] of ENUMS) {
    if (f === 'event.verdict') continue;
    if (re.test(s)) return ok(f, 'eq', v);
  }
  return unknownLeaf(s);
}

function ok(fact, op, value) { return { node: { fact, op, value }, unk: 0 }; }
function unknownLeaf(s) { return { node: { fact: 'unknown:' + s.slice(0, 60), op: 'eq', value: true }, unk: 1 }; }

// A leaf must consume exactly the comparisons it represents. Extra comparator tokens mean
// another condition was swallowed (e.g. "is at least 1 and less than 5" read as just "< 5").
function swallowedComparisons(op, full, filter) {
  const own = ['gt', 'gte', 'lt', 'lte'].includes(op) ? 1 : 0;
  return Math.max(0, (full.match(/⟦c:/g) || []).length - own - (filter ? 1 : 0));
}
// A bare connector left inside an undefined leaf means a split on "and"/"or" was skipped.
// Phrases that legitimately contain "or" are removed first.
const hasBareConnector = (full) => /\s(?:and|or)\s/.test(
  full.replace(/⟦[^⟧]*⟧/g, ' ').replace(/\b(?:missing or null|null or missing|absent or null)\b/g, ' '));

function mkLeaf(subject, op, value, full, enumFact, filter) {
  const fact = identify(subject, { op, value, full, enumFact, filter });
  const extra = swallowedComparisons(op, full, filter);
  if (!fact) return { node: { fact: 'unknown:' + full.slice(0, 60), op, value }, unk: 1 + extra };
  if (fact === '__undefined__') {
    // Undefined facts are allowed on purpose (they read as missing), but they must not be a free
    // way to swallow several conditions: that is what made wrong parses look confident.
    const unk = extra + (hasBareConnector(full) ? 1 : 0);
    return { node: { fact: 'undefined:' + full.slice(0, 60), op, value }, unk, undef: true };
  }
  if (extra) return { node: { fact, op, value }, unk: extra };
  // enum words compared with a plain-word value: canonicalise to the fact's own enum
  if (typeof value === 'string' && enumFact && enumFact !== fact) {
    const hit = ENUMS.find(([, f, v]) => f === fact && v.toLowerCase().replace(/_/g, ' ') === value.toLowerCase().replace(/_/g, ' '));
    if (hit) value = hit[2];
  }
  return { node: { fact, op, value }, unk: 0 };
}

// ================================================================ fact identification
function featureProps(s, extra) {
  const p = {};
  const s0 = s;
  // window
  let m = s.match(/(\d+)(?:-| )minutes? (?:before|leading up to|prior to|up to)|(?:last|past|previous|preceding) (\d+) minutes|(\d+)-minute window/);
  if (m) p.win = Number(m[1] || m[2] || m[3]);
  // inclusion
  if (/⟦inc⟧/.test(s) || /\b(?:including|counting|plus|together with|along with|as well as) (?:this|the current|the present)\b|\b(?:this|the current) (?:one|event|payment|transfer|cash-?out|card payment) (?:included|also counts|counts too|counts as well|is (?:also )?(?:included|counted))\b|\bthis one included\b/.test(s)) p.inc = true;
  else if (/⟦exc⟧/.test(s) || /\b(?:not counting|excluding|leaving out|without counting|apart from|other than) (?:this|the current)\b|\b(?:this|the current) (?:one|event|payment|transfer) (?:does not|doesn't|is not|isn't) (?:count|counted|included)\b/.test(s)) p.inc = false;
  // kinds
  const ks = new Set();
  for (const km of s.matchAll(/⟦k:([^⟧]+)⟧/g)) km[1].split('+').forEach((k) => ks.add(k));
  if (/\boutgoing payments?\b|\bpayments? out\b|\bmoney[- ]out\b/.test(s) && !ks.size) K_OUT4.forEach((k) => ks.add(k));
  if (!ks.size) {
    const s = s0.replace(/\b(?:this|the current|the present) (?:[a-z-]+ )?(?:transfer|payment|cash-?out|event|one|transaction)s?\b/g, ' ');
    for (const k of kindsIn(s)) ks.add(k);
    if (/\bcash(?:ed)?[- ]?out\b|\bcash-?outs?\b/.test(s)) ks.add('cashout');
    if (/\bfailed to log ?in\b|\blog(?:ged)? ?in(?:to)?\b|\blog-?ins?\b/.test(s)) ks.add('login');
    if (/\bsim\b/.test(s)) ks.add('sim');
    if (/\bdevice changes?\b|\bchanged? (?:their |the |his |her )?device\b|\bmoved (?:the |their )?account\b|\bswitched (?:to a new )?device\b/.test(s)) ks.add('devchange');
    if (/\bpassword\b|\breset\b/.test(s)) ks.add('reset');
    if (/\bbeneficiar|\b(?:saved|added) (?:this |the )?payee\b/.test(s)) ks.add('benadd');
    if (/\bcard payments?\b|\bpayments? (?:with|on|using) (?:the|this) card\b|\bcharges? on (?:the|this) card\b|\bcard (?:was )?used\b/.test(s)) ks.add('card');
    if (/\bbills?\b/.test(s) && /\bpa(?:y|id|yments?)\b/.test(s)) ks.add('bill');
    if (/\btransfers?\b|\btransferred\b|\bsent money\b/.test(s)) ks.add('transfer');
    if (ks.has('card') && ks.has('transfer') && !/\btransfers?\b/.test(s.replace(/card/g, ''))) ks.delete('transfer');
  }
  // the device-change kinds win when "new device" appears with a device change
  if (ks.size) p.kinds = [...ks].sort();
  // key
  const keyRes = [
    ['device', /\b(?:same|this|that|the) device\b|\bfrom (?:this|the same) device\b|\bon (?:this|the same|that) device\b/],
    ['card', /\b(?:same|this|that) card\b|\bthe card\b(?! payment)/],
    ['payee', /\b(?:same|this|that|the) (?:payee|recipient|beneficiary account|receiving account|counterparty)(?: account)?\b|\bpayee account\b|\bto (?:this|the same) (?:payee|account)\b/],
    ['account', /\b(?:same|this|that|the|their|the customer's|its|own) account\b/],
    ['customer', /\b(?:same|this|that|the) customer\b|\bcustomer's\b|\bcustomer has\b|\bthey\b|\btheir\b/],
  ];
  for (const [k, re] of keyRes) if (re.test(s)) { p.key = k; break; }
  // measure
  if (/\bminutes?\b/.test(s) && (/\bago\b|\bsince\b|\bhave passed\b|\bhad passed\b|\bpassed since\b|\bhow long\b|\belapsed\b/.test(s))) p.measure = 'since';
  else if (/\b(?:different|distinct|unique|separate)\b/.test(s)) {
    const noun = (s.match(/\b(?:different|distinct|unique|separate) ((?:mfs |sending |paying |payer |payee )?[a-z]+)/) || [])[1] || '';
    if (/agent/.test(noun)) p.measure = 'distinct:agent';
    else if (/device/.test(noun)) p.measure = 'distinct:device';
    else if (/customer|people|person|user/.test(noun)) p.measure = 'distinct:customer';
    else if (/account|sender|payer/.test(noun)) p.measure = 'distinct:account';
    else if (/\bagents?\b/.test(s)) p.measure = 'distinct:agent';
    else if (/\bdevices?\b/.test(s)) p.measure = 'distinct:device';
    else if (/\b(?:customers?|people|persons?|users?)\b/.test(s)) p.measure = 'distinct:customer';
    else if (/\b(?:accounts?|senders?|payers?)\b/.test(s)) p.measure = 'distinct:account';
    else p.measure = 'distinct:?';
  } else if (/\b(?:largest|biggest|highest|maximum|max|single largest|top)\b/.test(s)) p.measure = 'max';
  else if (/\b(?:total|sum|added up|add up|combined|altogether|in total|summed)\b/.test(s)) p.measure = 'sum';
  else if (/\bmemo\b/.test(s) && /\b(?:latest|last|most recent|previous|prior)\b/.test(s)) p.measure = 'last:memo';
  else if ((/\bmethod\b|\bhow (?:the|their) password was reset\b|\bhow .* reset\b/.test(s)
            || /\breset (?:was|is) (?:done |made |carried out |performed )?(?:by|via|through|using|with)\b/.test(s))
           && /\b(?:latest|last|most recent|previous|prior)\b/.test(s)) p.measure = 'last:method';
  else if (/\bnew device\b/.test(s) && /\b(?:latest|last|most recent|previous|prior)\b/.test(s) && /device change|moved|changed|switched/.test(s)) p.measure = 'last:new_device_id';
  else if (p.win) p.measure = 'count';
  // filter
  if (/\bfail(?:ed|ure|ing)?\b|\bunsuccessful\b|\bdid not work\b|\bdidn't work\b|\bwrong\b/.test(s)) p.filter = 'fail';
  else if (/\bsucce(?:ss|ssful|ssfully|eded)\b|\bworked\b/.test(s)) p.filter = 'success';
  else if (/\bnever (?:paid|sent)|\bnew payees?\b|\bfirst[- ]time payees?\b|\bno first|\bpayees? (?:they|the customer|this customer) (?:had|has) never\b/.test(s)) p.filter = 'newpayee';
  if (extra.filter) {
    if (extra.filter.op === 'gte' && extra.filter.v === 10000) p.filter = 'big';
    else if (extra.filter.op === 'lte' && extra.filter.v === 100) p.filter = 'small';
    else p.filter = 'other';
  }
  return p;
}

function matchFeature(p) {
  let cands = FEATURE_DESCS.filter((d) => {
    if (p.measure && p.measure !== 'distinct:?' && d.measure !== p.measure) return false;
    if (p.measure === 'distinct:?' && !d.measure.startsWith('distinct:')) return false;
    if (!p.measure && d.measure !== 'count') return false;
    if (p.kinds && p.kinds.join('+') !== d.kinds.join('+')) {
      // "the account's outgoing transfers" vs four kinds etc must be exact
      return false;
    }
    if ((p.filter || null) !== d.filter) {
      // a new-payee mention inside a feature that has no such filter (rare) — be strict
      return false;
    }
    if (d.win !== null) { if (p.win !== d.win) return false; } else if (p.win) return false;
    return true;
  });
  if (p.key) {
    const k = cands.filter((d) => d.key === p.key);
    // "the customer's account" etc: weak customer key → accept account features too
    if (k.length) cands = k;
    else if (p.key !== 'customer' && p.key !== 'account') cands = [];
  }
  if (cands.length > 1 && p.inc !== undefined) cands = cands.filter((d) => d.inc === p.inc);
  if (cands.length > 1) { const exc = cands.filter((d) => !d.inc); if (exc.length === 1) cands = exc; }
  return cands.length === 1 ? cands[0].name : null;
}

const looksFeature = (s) => /\bminutes?\b/.test(s) || /\b(?:number of|how many|count of|different|distinct|largest|biggest|highest|maximum|total|sum|latest|most recent|last)\b/.test(s)
  || /⟦k:/.test(s) || /\boutgoing payments?\b/.test(s) || /\btimes\b/.test(s);

function identify(subject, x) {
  const s = subject.replace(/\s+/g, ' ').trim();
  const full = x.full;
  const strVal = typeof x.value === 'string';

  // ---- built-ins with clear wording first
  if (/\bper ?cent|%|\bpercentage\b/.test(full) && /\bmonthly\b/.test(full)) return 'txn.amount_pct_of_monthly_avg';
  if (/\bminutes?\b/.test(full) && /\bbeneficiar|\b(?:saved|added) (?:this |the )?payee\b|\badded (?:this |the )?(?:payee|account) as\b/.test(full)) return 'counterparty.mins_since_beneficiary_add';
  if (/\bdays?\b/.test(full) && /\bfirst (?:paid|sent|seen|paying|payment)\b/.test(full)) return 'counterparty.first_seen_days';
  if (/\bconfirmed\b/.test(full) && /\bfraud/.test(full)) return 'counterparty.confirmed_fraud';
  if (/\bnever (?:paid|sent)|\bpayee (?:is|was) new\b|\bnew payee\b|\bwhether the payee is new\b|\bpayee .* is new\b/.test(s) && !/\b(?:sum|total|added up|minutes)\b/.test(full)) return 'counterparty.is_new';
  if (/\b(?:available )?balance\b|\bcould still spend\b|\bcan still spend\b|\bleft to spend\b|\bavailable to spend\b|\bstill (?:has|have) available\b/.test(s)) return 'account.balance';
  if (/\bhour\b|\bo'clock\b|\bclock\b/.test(s)) return 'txn.hour';

  // ---- features
  if (looksFeature(full)) {
    const p = featureProps(full, x);
    const isFeatureish = p.measure || p.win;
    if (isFeatureish) {
      const f = matchFeature(p);
      if (f) return f;
      if (p.win || p.measure) {
        // described a feature the table doesn't define → missing on purpose
        if (p.measure && p.measure !== 'count' && !/\bamount\b/.test(s)) return '__undefined__';
        if (p.win) return '__undefined__';
      }
    }
  }

  // ---- geo / home
  if (/\bhome\b|\busual (?:city|district|place|area|location)\b/.test(s)) {
    if (strVal) return /\bmade\b|\bwhere\b|\bfrom\b(?! the customer)/.test(s) && !/customer'?s? (?:home|usual)/.test(s) ? 'event.geo' : 'event.customer.home_geo';
    return 'txn.geo_is_home';
  }
  // ---- customer profile
  if (/\bavg|\baverage\b.*\bmonth|\bmonthly\b.*\b(?:average|out|outgoing|spend)/.test(s)) return 'event.customer.avg_monthly_out';
  if (/\baccount\b.*\b(?:opened|old|age)\b|\bdays since .* opened\b|\bage of (?:the|their) account\b/.test(s)) return 'event.customer.account_age_days';
  if (/\blast active\b|\binactive\b|\bsince .* (?:was |were )?(?:last )?active\b|\bdays since .* activity\b|\blast (?:activity|used)\b/.test(s)) return 'event.customer.last_active_days';
  if (/\bsegment\b/.test(s)) return 'event.customer.segment';
  if (/\bage band\b|\bage group\b|\baged?\b|⟦age:/.test(s)) return 'event.customer.age_band';
  if (/\bcustomer(?:'s)? (?:id|identifier)\b/.test(s)) return 'event.customer.id';
  // ---- money event fields
  if (/\bamount\b/.test(s)) return 'event.amount';
  if (/\brail\b|\bsent (?:by|over|via|through|on|using)\b|\bpayment network\b/.test(s)) return 'event.rail';
  if (/\bmemo\b|\bnote\b|\bdescription\b/.test(s)) return 'event.memo';
  if (/\bmerchant\b/.test(s)) {
    if (/\bcountry\b/.test(s)) return 'event.merchant.country';
    if (/\bcategory\b|\bsells?\b|\bkind\b|\btype\b/.test(s)) return 'event.merchant.category';
    return 'event.merchant.id';
  }
  if (/\bentry mode\b|\bhow the card was used\b|\bcard was used\b/.test(s)) return 'event.entry_mode';
  if (/\bbill(?:er)?\b/.test(s)) return 'event.biller_category';
  if (/\bsalary\b|\bemployer\b|\bwho paid\b/.test(s)) return 'event.source';
  if (/\bremittance\b|\bsource country\b|\bcame from\b|\bsent from\b/.test(s)) return 'event.source_country';
  if (/\bagent\b/.test(s)) return 'event.agent_id';
  if (/\bcard\b/.test(s)) return 'event.card_id';
  if (/\bold device\b|\bdevice before\b/.test(s)) return 'event.old_device_id';
  if (/\bnew device\b|\bdevice after\b/.test(s)) return 'event.new_device_id';
  if (/\bdevice\b/.test(s)) return 'event.device_id';
  if (/\bbeneficiary\b/.test(s)) {
    if (/\bname\b/.test(s)) return 'event.beneficiary.name';
    if (/\bbank\b/.test(s)) return 'event.beneficiary.bank';
    return 'event.beneficiary.account_id';
  }
  if (/\bpayee\b|\bcounterparty\b|\brecipient\b/.test(s)) {
    if (/\bname\b|\bcalled\b/.test(s)) return 'event.counterparty.name';
    if (/\bbank\b/.test(s)) return 'event.counterparty.bank';
    if (/\bfirst (?:paid|seen)\b|\bdate\b/.test(s)) return 'event.counterparty.first_seen';
    return 'event.counterparty.account_id';
  }
  if (/\bmethod\b|\bhow .* reset\b|\breset (?:by|via|through|using)\b/.test(s)) return 'event.method';
  if (/\b(?:city|district|place|location|geo|where)\b/.test(s)) return 'event.geo';
  if (/\bsuccess\b|\bsucceeded\b|\bworked\b/.test(s)) return 'event.success';
  if (/\bverdict\b/.test(s)) return 'event.verdict';
  if (/\bref(?:erenced)? seq\b|\bwhich event\b/.test(s)) return 'event.ref_seq';
  if (/\bevent type\b|\btype of (?:the )?event\b|\bkind of event\b|^(?:it|the event|this)$/.test(s)) return 'event.type';
  if (/\b(?:own )?account(?: id)?\b/.test(s) && strVal) return 'event.account_id';
  if (x.enumFact) return x.enumFact;
  return null;
}

// ================================================================ entry point
function parseRuleText(text) {
  if (typeof text !== 'string' || !text.trim()) throw new CompilationError('empty rule text');
  const { t, st } = protect(text);
  ST = st;
  MEMO.clear();
  const out = extractOutcome(t);
  const condText = cleanCond(out.cond);
  const r = parseCond(condText);
  let when = r.node;
  if (!when.all && !when.any && !when.not) when = { all: [when] };
  const confident = r.unk === 0 && !!out.reason && out.stopSaid;
  return {
    when,
    then: { decision: out.decision, reason: out.reason || 'NONE', freeze: out.freeze },
    stop: out.stop,
    confident,
    _debug: { protected: t, cond: condText, unknown: r.unk },
  };
}

module.exports = { parseRuleText };
