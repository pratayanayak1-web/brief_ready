const test = require('node:test');
const assert = require('node:assert');
const B = require('../src/engine.js');
const C = require('../src/conflicts.js');

const run = (t) => { const r = B.analyze(t); return { r, c: C.detect(r.text, r) }; };

// Known conflicts: [text, expected type]
const CONFLICTS = [
  ['I need a full online shop with payments, user accounts, admin dashboard and inventory in 5 days.', 'urgency-scope'],
  ['Build a booking app with online payments, chat and AI recommendations. Budget is $200.', 'budget-scope'],
  ['I want a simple website with a shop, blog, member login, booking system, live chat and multi-language support.', 'simple-many'],
  ['I want a one-page website with 8 pages: home, about, shop, blog, contact, FAQ, gallery and careers.', 'one-page-many'],
  ['We want the site on WordPress but maybe Shopify would be better for the store.', 'two-platforms'],
  ['Make an app like Uber for dog walkers. Budget is $2,000.', 'big-reference'],
  ['The launch must be by 1 March. Actually we need it ready by 15 April.', 'two-deadlines'],
  ['Budget is \u20b950,000. Our total budget is \u20b95,00,000 for the site.', 'two-budgets'],
  ['Need an iOS only app, and it must also work on Android. Login, payments, chat.', 'platform-only'],
  ['ASAP! Like Airbnb with AI, lots of features etc.', 'big-reference'],
  ['Cheap website with online ordering, payments, user accounts, admin panel, and AI chatbot.', 'budget-scope'],
  ['Build a no-code tool but with custom-built backend development.', 'nocode-custom'],
  ['A single page website. It needs a blog, an online shop and a member login.', 'one-page-many'],
  ['I need a simple app with login, payments, booking, notifications, chat and maps.', 'simple-many']
];

const CLEAN = [
  'I need a 5-page website for my dental clinic: Home, About, Services, Team and Contact. Budget $3,000. Launch by 30 June. Use WordPress.',
  'Design a logo for my coffee shop. Two concepts, three rounds of revisions. Budget $300. Due in 3 weeks.',
  'We run a gym and want an app where members can book classes. iOS and Android. Budget \u20b98,00,000. Launch before 15 March.',
  'Please write 4 blog posts about gardening, 800 words each, by 10 May for $200 total.',
  'I need a landing page for my webinar with a signup form. Budget $500, ready in 2 weeks.',
  'Update my existing Shopify store: new banner, fix the checkout button colour, add a size chart. Budget $400 by Friday next week.',
  'A portfolio site, five pages, simple design, with a contact form. Budget around $1500.',
  'Build a simple one-page website for my bakery with a menu, address and a contact form.',
  'Make a mobile game prototype. Unity, 2D, three levels. About $4,000, 8 weeks.',
  'Redesign our company website. We like the clean look of Stripe\'s homepage. Budget $12,000, 3 months.',
  'Need a data dashboard in Power BI with 4 charts from our Excel file. Deadline 20 July.',
  'I want a website for my wedding photography business with a gallery and contact form. Need it in a month.',
  'Create an online store on Shopify for handmade candles: 20 products, Stripe payments, shipping rates. Budget $2,500, launch 1 October.',
  'Translate our brochure into Spanish and French, 12 pages, due next Monday. Budget $250.',
  'Hi, we run a small gym and want an app for our members. Members should be able to book classes, pay monthly fees and get reminders. We have our logo and photos ready. Launch before 15 March. Budget around \u20b980,000. iOS and Android.'
];

test('every known conflict is flagged with the expected type', () => {
  CONFLICTS.forEach(([t, type]) => {
    const { c } = run(t);
    assert.ok(c.some((x) => x.type === type), 'expected ' + type + ' for: ' + t + ' got ' + JSON.stringify(c.map((x) => x.type)));
  });
});

test('clean requests are not flagged', () => {
  CLEAN.forEach((t) => {
    const { c } = run(t);
    assert.deepStrictEqual(c.map((x) => x.type), [], 'false positive for: ' + t);
  });
});

test('every conflict quote is a literal slice of the request, and each conflict has a question', () => {
  CONFLICTS.forEach(([t]) => {
    const { r, c } = run(t);
    c.forEach((x) => {
      assert.ok(x.quotes.length >= 1);
      x.quotes.forEach((s) => assert.ok(r.text.indexOf(s) >= 0, 'quote not in text: ' + s));
      assert.ok(x.question.length > 20);
      assert.ok(['high', 'medium'].includes(x.severity));
    });
    const qs = C.conflictQuestions(c);
    assert.strictEqual(qs.length, c.length);
    qs.forEach((q) => { assert.strictEqual(q.priority, 'high'); assert.ok(q.key.startsWith('conflict:')); });
  });
});

test('risk: clean requests are lower than conflicting ones, and levels follow the documented thresholds', () => {
  const avg = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const rc = CONFLICTS.map(([t]) => { const { r, c } = run(t); return C.risk(r, c, r.text).points; });
  const rn = CLEAN.map((t) => { const { r, c } = run(t); return C.risk(r, c, r.text).points; });
  assert.ok(avg(rc) > avg(rn) + 20, 'conflict avg ' + avg(rc) + ' vs clean avg ' + avg(rn));
  const fake = { decisions: [], items: [] };
  assert.strictEqual(C.risk(fake, [], '').level, 'low');
  assert.strictEqual(C.risk(fake, [{ severity: 'high', title: 'a' }, { severity: 'medium', title: 'b' }], '').level, 'medium');
  assert.strictEqual(C.risk(fake, [{ severity: 'high', title: 'a' }, { severity: 'high', title: 'b' }], '').level, 'high');
});

test('negated or compatible mentions are not conflicts', () => {
  assert.deepStrictEqual(run('Use WordPress, not Shopify. 5 pages, $2,000, launch by 1 June.').c.map((x) => x.type), []);
  assert.deepStrictEqual(run('WooCommerce store on WordPress for my farm shop, budget $3,000, due 1 June.').c.map((x) => x.type), []);
  assert.deepStrictEqual(run('Hosting costs $20 per month. Total budget $3,000. Website for my firm, ready by 1 June.').c.map((x) => x.type), []);
});

test('odd input never throws', () => {
  ['', ' ', '\u0000\u0001', 'a'.repeat(50000), '<script>alert(1)</script> urgent', '😀😀😀 ASAP like Uber cheap'].forEach((t) => {
    const r = B.analyze(t);
    assert.doesNotThrow(() => { C.detect(r.text, r); C.risk(r, [], r.text); });
  });
});
