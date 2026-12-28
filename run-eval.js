// Evaluation harness for the AI pass (improvement 1).
//
//   node eval/run-eval.js prompts            write eval/prompts/NN.txt (the exact prompt the app sends)
//   node eval/run-eval.js score [dir]        score model replies in eval/responses/NN.json (or dir)
//
// "score" runs every reply through the same gate the app uses and reports, per request and in total:
//   rule points, AI points proposed, accepted (quote found), rejected by reason, hybrid total,
//   and whether any quote in the merged brief section is missing from the request (must be 0).
const fs = require('fs');
const path = require('path');
const B = require('../src/engine.js');
const AI = require('../src/ai.js');

const requests = JSON.parse(fs.readFileSync(path.join(__dirname, 'requests.json'), 'utf8'));
const pad = (n) => String(n + 1).padStart(2, '0');

if (process.argv[2] === 'prompts') {
  requests.forEach((t, i) => fs.writeFileSync(path.join(__dirname, 'prompts', pad(i) + '.txt'), AI.buildPrompt(t)));
  console.log('Wrote ' + requests.length + ' prompts');
} else {
  const dir = process.argv[3] || path.join(__dirname, 'responses');
  let rows = [], reasons = {}, tot = { rules: 0, proposed: 0, accepted: 0, rejected: 0, unverified: 0, missing: 0 };
  const detail = [];
  requests.forEach((t, i) => {
    const f = path.join(dir, pad(i) + '.json');
    const base = B.analyze(t);
    const rules = base.items.filter((x) => x.start != null).length;
    let raw = null;
    try { raw = fs.readFileSync(f, 'utf8'); } catch (e) { tot.missing++; }
    const points = raw ? AI.parse(raw) : null;
    const g = points ? AI.gate(base.text, points, base.items) : { accepted: [], rejected: [] };
    const merged = AI.merge(base, g.accepted, B.TBC);
    const sec = merged.brief.find((s) => s.id === 'aipoints');
    const bad = g.accepted.filter((a) => base.text.indexOf(a.quote) < 0).length;
    g.rejected.forEach((r) => { reasons[r.reason] = (reasons[r.reason] || 0) + 1; });
    tot.rules += rules; tot.proposed += points ? points.length : 0; tot.accepted += g.accepted.length; tot.rejected += g.rejected.length; tot.unverified += bad;
    rows.push([pad(i), rules, points ? points.length : 'n/a', g.accepted.length, g.rejected.length, rules + g.accepted.length, bad]);
    detail.push({ n: pad(i), accepted: g.accepted.map((a) => ({ kind: a.kind, status: a.status, label: a.label, quote: a.quote })), rejected: g.rejected });
  });
  console.log('req  rules  proposed  accepted  rejected  hybrid  unverified-in-brief');
  rows.forEach((r) => console.log(r.map((x, k) => String(x).padEnd(k ? 9 : 5)).join('')));
  console.log('\nTOTAL rule points: ' + tot.rules + ', AI proposed: ' + tot.proposed + ', accepted: ' + tot.accepted + ', rejected: ' + tot.rejected);
  console.log('Hybrid finds ' + (tot.rules ? Math.round(100 * tot.accepted / tot.rules) : 0) + '% more points than rules alone (' + (tot.rules + tot.accepted) + ' vs ' + tot.rules + ').');
  console.log('Unverified items that reached the brief: ' + tot.unverified);
  console.log('Replies missing: ' + tot.missing);
  console.log('Rejection reasons: ' + JSON.stringify(reasons));
  fs.writeFileSync(path.join(__dirname, 'last-run.json'), JSON.stringify({ totals: tot, reasons, detail }, null, 1));
}
