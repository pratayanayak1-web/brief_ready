const test = require('node:test');
const assert = require('node:assert');
const B = require('../src/engine.js');
const R = require('../src/replies.js');

const base = (i) => B.analyze(B.SAMPLES[i].text);
const known = (r) => r.items.filter((x) => x.kind === 'feature').map((x) => x.label);
const keys = (a) => a.resolved.map((x) => x.key).sort();

test('a reply that answers questions resolves exactly those fields, each with a quote from the reply', () => {
  const r = base(0);
  const reply = 'Budget is $1,500 and we need it by 20 March. I already have a domain on GoDaddy. Two rounds of revisions please.';
  const a = R.analyseReply(reply, r.questions, { knownLabels: known(r) });
  assert.deepStrictEqual(keys(a), ['budget', 'deadline', 'hosting', 'revisions']);
  a.resolved.forEach((x) => assert.ok(reply.indexOf(x.quote) >= 0, 'quote not in reply: ' + x.quote));
});

test('numbered answers map to the questions in the order they were sent, and content wins over position', () => {
  const r = base(0);
  const reply = '1. We need it live by 20 March.\n2. Pages: Home, Menu, Order and Contact.\n3. Budget is $1,500.\n6. Up to you on the colours.';
  const a = R.analyseReply(reply, r.questions, { knownLabels: known(r) });
  assert.deepStrictEqual(keys(a), ['budget', 'deadline', 'design', 'pages']);
  assert.strictEqual(a.resolved.find((x) => x.key === 'design').how, 'delegated');
  assert.strictEqual(a.resolved.find((x) => x.key === 'pages').value, 'Home, Menu, Order, Contact');
});

test('replies that do not answer resolve nothing', () => {
  const r = base(0);
  [
    'Thanks! I will get back to you in 3 days.',
    'Sounds good, thank you',
    'Let me discuss with my partner and revert next week.',
    'Which option do you recommend?',
    'Thanks, I\u2019ll check and let you know by Friday.',
    'Great, looking forward to it. I am travelling for 3 weeks in July.',
    '',
    '   \n  '
  ].forEach((t) => {
    const a = R.analyseReply(t, r.questions, { knownLabels: known(r) });
    assert.deepStrictEqual(a.resolved, [], 'resolved something for: ' + t);
    assert.ok(a.nothing || a.deferred.length, 'should be a non-answer: ' + t);
  });
});

test('"not sure" and "up to you" are handled differently: deferral keeps the question open', () => {
  const r = base(0);
  const a = R.analyseReply('Not sure about the budget yet, will discuss with my partner.', r.questions, {});
  assert.deepStrictEqual(a.resolved, []);
  assert.strictEqual(a.deferred[0].key, 'budget');
  const b = R.analyseReply('Up to you on the budget.', r.questions, {});
  assert.deepStrictEqual(b.resolved, []);
  assert.strictEqual(b.deferred[0].key, 'budget');
  const c = R.analyseReply('Up to you on the hosting.', r.questions, {});
  assert.strictEqual(c.resolved[0].key, 'hosting');
  assert.strictEqual(c.resolved[0].how, 'delegated');
});

test('completeness phrase closes the feature list; new features are added with a quote', () => {
  const r = base(2);
  const a = R.analyseReply('We need the booking and a login for members. That is everything.', r.questions, { knownLabels: known(r) });
  assert.ok(a.resolved.some((x) => x.key === 'features'));
  assert.ok(!a.resolved.some((x) => x.key === 'audience'));
  assert.ok(a.newFeatures.length >= 1);
  a.newFeatures.forEach((f) => assert.ok(a.text.indexOf(f.quote) >= 0));
});

test('an answer on a closed question changes nothing', () => {
  const r = base(1); // gym already has a budget and a deadline
  const a = R.analyseReply('Budget is $9,000 and we need it by 1 April.', r.questions, { knownLabels: known(r) });
  assert.ok(!keys(a).includes('budget'));
  assert.ok(!keys(a).includes('deadline'));
});

test('applying a reply fills only To-be-confirmed lines and never overwrites user edits', () => {
  const r = base(0);
  const a = R.analyseReply('Budget is $1,500 and we need it by 20 March.', r.questions, {});
  const edited = JSON.parse(JSON.stringify(r.brief));
  const scope = edited.find((s) => s.id === 'scope');
  scope.body = scope.body.replace('- Budget: ' + B.TBC, '- Budget: I typed this myself');
  const out = R.applyToBrief(edited, a, 1);
  const s2 = out.sections.find((s) => s.id === 'scope');
  assert.ok(s2.body.includes('I typed this myself'), 'user edit kept');
  const tl = out.sections.find((s) => s.id === 'timeline').body;
  assert.ok(/20 March/.test(tl) && /client reply 1/.test(tl));
  assert.ok(!/- Deadline: To be confirmed/.test(tl));
  assert.ok(/\(client reply 1: \u201c/.test(out.changes.map((c) => c.after).join('\n')));
});

test('checklist rows become confirmed with the answer; edited rows are left alone', () => {
  const r = base(0);
  const a = R.analyseReply('Budget is $1,500.', r.questions, {});
  const list = JSON.parse(JSON.stringify(r.checklist));
  const out = R.applyToChecklist(list, a);
  const row = out.find((c) => c.source === 'budget');
  assert.strictEqual(row.status, 'confirmed');
  assert.ok(/1,500/.test(row.text));
  list.find((c) => c.source === 'budget').text = 'My own note about budget';
  const out2 = R.applyToChecklist(list, a);
  assert.strictEqual(out2.find((c) => c.source === 'budget').text, 'My own note about budget');
});

test('conflict questions are touched, not auto-resolved', () => {
  const qs = [{ id: 'qx1', key: 'conflict:urgency-scope', conflictId: 'x1', dims: ['deadline', 'features'], text: 'q', quotes: [] }, { id: 'q2', key: 'deadline', text: 'when', quotes: [] }];
  const a = R.analyseReply('We can wait until 30 April, the shop goes first.', qs, {});
  assert.ok(a.resolved.some((x) => x.key === 'deadline'));
  assert.strictEqual(a.touchedConflicts.length, 1);
});

test('line diff', () => {
  const d = R.lineDiff('a\nb\nc', 'a\nc\nd');
  assert.deepStrictEqual(d.map((x) => x.t + ':' + x.s), ['same:a', 'del:b', 'same:c', 'add:d']);
});

test('odd and hostile input never throws and stays bounded', () => {
  const r = base(0);
  ['<img src=x onerror=alert(1)>', '1. 2. 3. 4.', '99. nine', 'a'.repeat(200000), '\u0000', '1) \n2) \n3) '].forEach((t) => {
    const t0 = Date.now();
    assert.doesNotThrow(() => R.analyseReply(t, r.questions, {}));
    assert.ok(Date.now() - t0 < 3000);
  });
  assert.strictEqual(R.analyseReply('a'.repeat(200000), r.questions, {}).truncated, true);
});
