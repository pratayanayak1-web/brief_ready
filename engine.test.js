'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const B = require('../src/engine.js');

const byKind = (r, k) => r.items.filter((i) => i.kind === k);
const labels = (r, k) => byKind(r, k).map((i) => i.label);
const cardsBy = (r, status) => r.cards.filter((c) => c.status === status).map((c) => c.label);

test('evidence rule: every quote is a literal slice of the request', () => {
  for (const s of B.SAMPLES) {
    const r = B.analyze(s.text);
    assert.equal(r.demoted, 0);
    for (const it of r.items) {
      assert.ok(it.quote && it.quote.length > 0, 'item without quote: ' + it.label);
      assert.equal(r.text.slice(it.start, it.end), it.quote);
    }
  }
});

test('evidence rule: an item whose quote cannot be found is demoted to missing', () => {
  const r = B.analyze(B.SAMPLES[0].text);
  const items = JSON.parse(JSON.stringify(r.items));
  items[0].quote = 'words that are not in the request';
  items[1].start = 9999; items[1].end = 10005;
  const demoted = B.verifyItems(items, r.text);
  assert.equal(demoted, 2);
  assert.equal(items[0].status, 'missing');
  assert.equal(items[0].quote, null);
  assert.equal(items[1].status, 'missing');
});

test('sample 1: the bakery request is split into confirmed, unclear and missing', () => {
  const r = B.analyze(B.SAMPLES[0].text);
  assert.deepEqual(labels(r, 'deliverable'), ['Website']);
  assert.ok(labels(r, 'feature').includes('Online ordering'));
  assert.ok(labels(r, 'feature').includes('Contact form'));
  assert.ok(labels(r, 'feature').includes('Social media'));
  const vague = byKind(r, 'vague').map((i) => i.quote.toLowerCase());
  for (const w of ['modern', 'quickly', 'clean', 'professional']) assert.ok(vague.includes(w), w);
  assert.ok(vague.some((v) => v.includes('blue bottle')), 'reference flagged');
  const missing = cardsBy(r, 'missing');
  for (const m of ['Pages or screens', 'Audience', 'Domain and hosting']) assert.ok(missing.includes(m), m);
  // "Blue" in "Blue Bottle Coffee" is a name, not a colour
  assert.equal(r.items.filter((i) => i.sub === 'design').length, 0);
});

test('sample 2: a detailed request is mostly confirmed', () => {
  const r = B.analyze(B.SAMPLES[1].text);
  assert.deepEqual(labels(r, 'deliverable'), ['Mobile app']);
  assert.equal(r.items.find((i) => i.sub === 'budget').label, 'Budget: \u20b980,000');
  assert.ok(r.items.some((i) => i.kind === 'date' && i.status === 'confirmed'));
  assert.ok(r.stats.confirmed > r.stats.unclear);
  const q = r.questions.map((x) => x.text).join(' ');
  assert.ok(!/budget do you have/i.test(q), 'budget is not asked again');
});

test('sample 3: a very vague request leads with what to deliver', () => {
  const r = B.analyze(B.SAMPLES[2].text);
  assert.equal(r.stats.confirmed, 0);
  assert.equal(r.questions[0].key, 'deliverable');
  assert.equal(r.questions[0].priority, 'high');
  assert.ok(byKind(r, 'vague').some((i) => i.topic === 'ai'));
});

test('the brief states only confirmed facts: vague wording never appears as a fact', () => {
  for (const s of B.SAMPLES) {
    const r = B.analyze(s.text);
    const vague = byKind(r, 'vague').map((i) => i.quote);
    for (const sec of r.brief) {
      if (sec.id === 'wording') continue;
      for (const ln of sec.body.split('\n')) {
        if (/^- Client request:/.test(ln)) continue; // verbatim quote of the first sentence
        for (const v of vague) {
          if (ln.includes('\u201c' + v + '\u201d')) {
            assert.ok(ln.includes(B.TBC), 'vague wording stated as fact: ' + ln);
          }
        }
      }
    }
  }
});

test('every unresolved brief field says To be confirmed', () => {
  const r = B.analyze('I need a website.');
  const text = B.briefToMarkdown(r.brief);
  assert.ok((text.match(/To be confirmed/g) || []).length >= 6);
  const timeline = r.brief.find((s) => s.id === 'timeline');
  assert.match(timeline.body, /Deadline: To be confirmed/);
});

test('questions are prioritised and phrased for the client', () => {
  const r = B.analyze(B.SAMPLES[0].text);
  const order = { high: 0, medium: 1, low: 2 };
  for (let i = 1; i < r.questions.length; i++) {
    assert.ok(order[r.questions[i - 1].priority] <= order[r.questions[i].priority]);
  }
  const deadline = r.questions.find((x) => x.key === 'deadline');
  assert.match(deadline.text, /\u201cquickly\u201d/);
  const msg = B.questionsToMessage(r.questions.slice(0, 3));
  assert.match(msg, /^Hi,/);
  assert.match(msg, /1\. /);
  assert.match(msg, /Thanks!$/);
});

test('dates: exact, duration and vague periods are told apart', () => {
  const t = (s) => byKind(B.analyze(s), 'date').map((d) => d.status + ':' + d.quote);
  assert.deepEqual(t('Need it by 15 March.'), ['confirmed:by 15 March']);
  assert.deepEqual(t('Please finish within 2 weeks.'), ['confirmed:within 2 weeks']);
  assert.deepEqual(t('We want it by Friday.'), ['confirmed:by Friday']);
  assert.deepEqual(t('Launch on 2026-03-01.'), ['confirmed:2026-03-01']);
  assert.deepEqual(t('Ready by end of the month please.'), ['unclear:by end of the month']);
  assert.deepEqual(t('We need 24/7 support.'), []);
});

test('budget: a figure is confirmed, a feeling is not', () => {
  const money = (s) => byKind(B.analyze(s), 'constraint').filter((i) => i.sub === 'budget').map((i) => i.label);
  assert.deepEqual(money('Budget is $500.'), ['Budget: $500']);
  assert.deepEqual(money('We can pay Rs. 20,000 for it.'), ['Budget: Rs. 20,000']);
  assert.deepEqual(money('about 5k dollars'), ['Budget: 5k dollars']);
  assert.deepEqual(money('Something cheap please'), []);
  const r = B.analyze('I need a logo. Something cheap please.');
  assert.ok(r.decisions.find((d) => d.key === 'budget').status === 'unclear');
});

test('a noun that the client supplies is not a deliverable', () => {
  const r = B.analyze('We need a website. I will provide the content and I already have a logo.');
  assert.deepEqual(labels(r, 'deliverable'), ['Website']);
  assert.ok(r.items.some((i) => i.kind === 'responsibility' && i.who === 'client'));
  assert.equal(r.decisions.find((d) => d.key === 'content').status, 'confirmed');
});

test('existing sites: asks for access when no link is given', () => {
  const a = B.analyze('Please redesign our website, it looks old.');
  assert.ok(a.questions.some((x) => x.key === 'existing'));
  const b = B.analyze('Please redesign our website at www.example.com, it looks old.');
  assert.ok(!b.questions.some((x) => x.key === 'existing'));
});

test('feature follow-ups appear as questions', () => {
  const r = B.analyze('Build an online store with payments and user login.');
  const keys = r.questions.map((x) => x.key);
  assert.ok(keys.includes('feature:Payments'));
  assert.ok(keys.includes('feature:User accounts and login'));
});

test('integrations: confirmed only when a target is named', () => {
  const named = B.analyze('Build an app that integrates with Stripe.');
  assert.ok(labels(named, 'feature').some((l) => /Integration: Stripe/.test(l)));
  const bare = B.analyze('Build an app with some integration.');
  assert.ok(byKind(bare, 'vague').some((i) => i.topic === 'integration'));
});

test('odd input never throws', () => {
  const inputs = ['', '   ', '\n\n', 'a', '???', '<script>alert(1)</script> Build a website', '\u0000\u0001', 'x'.repeat(5000),
    '\ud83d\ude00 need an app \ud83d\ude00', 'Need a website\r\nwith blog\r\n', null, undefined, 42];
  for (const i of inputs) {
    const r = B.analyze(i);
    assert.ok(Array.isArray(r.items));
    assert.equal(r.demoted, 0);
  }
  assert.equal(B.analyze('').empty, true);
});

test('HTML in the request stays plain text', () => {
  const r = B.analyze('<img src=x onerror=alert(1)> Build a website');
  assert.ok(r.text.includes('<img'));
  assert.equal(labels(r, 'deliverable')[0], 'Website');
});

test('large input is handled quickly and truncated safely', () => {
  const big = (B.SAMPLES[0].text + ' ').repeat(400); // ~100k characters
  const t0 = Date.now();
  const r = B.analyze(big);
  assert.ok(Date.now() - t0 < 2000, 'took ' + (Date.now() - t0) + 'ms');
  assert.equal(r.truncated, true);
  assert.equal(r.demoted, 0);
});

test('random sentences: no crash, evidence rule always holds', () => {
  const parts = ['Build a website', 'make an app', 'we need a logo', 'by 5 May', 'within 3 days', 'budget is $200', 'modern and clean',
    'ASAP', 'etc.', 'like Airbnb', 'with login', 'and payments', 'I will provide the photos', 'for our customers', 'in order to sell more',
    'React', 'iOS', 'maybe', '24/7', '3-5 pages', 'WordPress', 'Instagram', 'a few things', 'integration'];
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let n = 0; n < 300; n++) {
    const k = 1 + Math.floor(rnd() * 8);
    const s = Array.from({ length: k }, () => parts[Math.floor(rnd() * parts.length)]).join(rnd() < 0.5 ? '. ' : ', ');
    const r = B.analyze(s);
    assert.equal(r.demoted, 0, s);
    for (const it of r.items) assert.equal(r.text.slice(it.start, it.end), it.quote, s);
    assert.ok(r.stats.confirmed + r.stats.unclear + r.stats.missing === r.cards.length);
  }
});

test('markdown exports', () => {
  const r = B.analyze(B.SAMPLES[1].text);
  const md = B.briefToMarkdown(r.brief, 'Gym app');
  assert.match(md, /^# Gym app/);
  assert.match(md, /## Timeline/);
  const cl = r.checklist.map((c, i) => Object.assign({}, c, { done: i === 0 }));
  assert.match(B.checklistToMarkdown(cl), /- \[x\] /);
});
