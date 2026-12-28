/* BriefReady conflict and risk detection (improvement 3).
 *
 * Finds places where a request pulls in two directions (urgent but large,
 * cheap but payments, "simple" but many features, one page but many sections,
 * two site builders, a famous platform as the reference on a tiny budget,
 * two different deadlines or budgets).
 *
 * Rules of the module:
 *  - Every conflict carries quotes that are literal slices of the request text.
 *  - Every conflict becomes one high-priority question for the client.
 *  - Everything is deterministic and runs offline. The thresholds are plain
 *    numbers at the top of the file so they can be read and argued with.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BRConflicts = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var T = {
    scoreMediumUrgent: 8,   // scope score at which "urgent" (no number) is a conflict
    daysHigh1: 3, scoreHigh1: 3,   // 3 days or less with scope >= 3
    daysHigh2: 7, scoreHigh2: 6,   // 7 days or less with scope >= 6
    daysMed: 14, scoreMed: 9,      // 14 days or less with scope >= 9
    budgetTinyUSD: 300, budgetTinyScore: 6,
    budgetSmallUSD: 1000, budgetSmallScore: 10,
    budgetWordsScore: 8,
    simpleScore: 7,
    refDays: 56, refBudgetUSD: 5000
  };

  var NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, 'a couple of': 2, 'couple of': 2, 'a few': 3 };
  function toNum(s) {
    s = String(s).toLowerCase();
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    return NUM[s] != null ? NUM[s] : null;
  }

  function all(text, re) {
    var r = new RegExp(re.source, re.flags.indexOf('g') >= 0 ? re.flags : re.flags + 'g');
    var out = [], m;
    while ((m = r.exec(text))) {
      out.push({ text: m[0], start: m.index, end: m.index + m[0].length, m: m });
      if (m[0].length === 0) r.lastIndex++;
    }
    return out;
  }
  function first(text, re) { return all(text, re)[0] || null; }
  function qt(text, hit) { return text.slice(hit.start, hit.end); }

  /* ---------- signals ---------- */

  function urgency(text) {
    var best = null; // { days, hit, soft }
    function take(days, hit, soft) {
      if (!best || days < best.days) best = { days: days, hit: hit, soft: !!soft };
    }
    all(text, /\b(?:in|within|under|inside|just|only|next|less than|no more than|over the next|for the next)\s+(?:the\s+next\s+)?(\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|a couple of|couple of|a few)\s*[-\s]?(hours?|days?|weeks?)\b/gi).forEach(function (h) {
      var n = toNum(h.m[1]); if (n == null) return;
      var u = h.m[2].toLowerCase();
      take(u.indexOf('hour') === 0 ? 0.2 : u.indexOf('day') === 0 ? n : n * 7, h, false);
    });
    all(text, /\b(?:tomorrow|tonight|today|overnight|by (?:end of (?:the )?day|eod)|this weekend|this week|by (?:the )?end of (?:the )?week)\b/gi).forEach(function (h) {
      var t = h.text.toLowerCase();
      take(/weekend/.test(t) ? 3 : /week/.test(t) ? 5 : 1, h, false);
    });
    all(text, /\b(?:asap|urgent(?:ly)?|immediately|right away|as soon as possible|rush(?:ed)?|yesterday)\b/gi).forEach(function (h) { take(7, h, true); });
    return best;
  }

  var BIG = 'uber|airbnb|amazon|facebook|instagram|netflix|whatsapp|tiktok|zomato|swiggy|flipkart|paypal|spotify|youtube|linkedin|twitter|tinder|doordash|booking\\.com|olx|ola|myntra|paytm|phonepe|google|apple|shopify|etsy|ebay|alibaba|zoom|slack|notion|figma|canva|stripe|coursera|udemy|duolingo|bumble|snapchat|pinterest|reddit|discord';
  function bigRef(text) {
    var re = new RegExp('\\b(?:like|similar to|clone of|a clone of|as good as|just like|same as|copy of|the next|another)\\s+(?:the\\s+)?(?:' + BIG + ')\\b', 'gi');
    return first(text, re);
  }

  function aiHit(text) { return first(text, /\b(?:artificial intelligence|machine learning|chat ?bot|gpt|llm|recommendation engine|ai)\b/i); }

  var HEAVY = /pay|checkout|order|shop|store|cart|billing|subscri|book|reserv|log ?in|sign ?in|sign ?up|account|member|admin|dashboard|chat|messag|notif|integrat|multi|language|inventory|real-time|live|map|search|video|recommend|social|upload|booking/i;

  function scopeOf(text, result) {
    var parts = [];
    var score = 0;
    var feats = (result.items || []).filter(function (i) { return i.kind === 'feature'; });
    feats.forEach(function (f) {
      var w = HEAVY.test(f.label + ' ' + (f.quote || '')) ? 3 : 1;
      score += w; parts.push({ label: f.label, quote: f.quote, w: w });
    });
    var solid = (result.items || []).filter(function (i) { return i.kind === 'deliverable' && !i.generic; });
    if (solid.length > 1) { score += 2 * (solid.length - 1); parts.push({ label: solid.length + ' deliverables', quote: solid[1].quote, w: 2 * (solid.length - 1) }); }
    var ai = aiHit(text);
    if (ai) { score += 3; parts.push({ label: 'AI', quote: qt(text, ai), w: 3 }); }
    var lots = first(text, /\b(?:lots of features|many features|all the features|every feature|loaded with features|full[- ]featured|feature[- ]rich)\b/i);
    if (lots) { score += 3; parts.push({ label: 'Large feature set', quote: qt(text, lots), w: 3 }); }
    var big = first(text, /\b(?:complex|huge|large[- ]scale|enterprise|marketplace|social network|super app)\b/i);
    if (big) { score += 2; parts.push({ label: 'Large system', quote: qt(text, big), w: 2 }); }
    var ref = bigRef(text);
    if (ref) { score += 3; parts.push({ label: 'Reference to a large platform', quote: qt(text, ref), w: 3 }); }
    return { score: score, parts: parts, features: feats, heavy: feats.filter(function (f) { return HEAVY.test(f.label + ' ' + (f.quote || '')); }) };
  }

  var RATE = { '₹': 1 / 83, rs: 1 / 83, inr: 1 / 83, rupees: 1 / 83, '$': 1, usd: 1, 'us$': 1, dollars: 1, '€': 1.08, eur: 1.08, euros: 1.08, '£': 1.27, gbp: 1.27, pounds: 1.27 };
  var MULT = { k: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, crore: 1e7, crores: 1e7, m: 1e6, million: 1e6 };
  function budgets(text) {
    var out = [];
    var re = /(₹|rs\.?\s?|inr\s?|us\$|\$|usd\s?|€|eur\s?|£|gbp\s?)\s?(\d[\d,]*(?:\.\d+)?)\s*(k|lakhs?|lacs?|crores?|million|m)?\b|(\d[\d,]*(?:\.\d+)?)\s*(k|lakhs?|lacs?|crores?|million|m)?\s*(rupees|inr|usd|dollars|euros|eur|pounds|gbp)\b/gi;
    all(text, re).forEach(function (h) {
      var cur = (h.m[1] || h.m[6] || '').toLowerCase().replace(/[.\s]/g, '');
      var num = parseFloat((h.m[2] || h.m[4]).replace(/,/g, ''));
      var mult = (h.m[3] || h.m[5] || '').toLowerCase();
      if (isNaN(num)) return;
      var value = num * (MULT[mult] || 1);
      var rate = RATE[cur]; if (rate == null) return;
      var before = text.slice(Math.max(0, h.start - 45), h.start);
      var ctx = /budget|pay|spend|cost|price|afford|up to|around|about|max|maximum|limit|total|only|under|within|can give|can offer|offer|invest|worth/i.test(before + ' ' + h.text);
      if (!ctx) return;
      if (value < 20) return;
      out.push({ usd: value * rate, hit: h, key: Math.round(value) + cur });
    });
    return out;
  }
  function lowBudgetWords(text) {
    return first(text, /\b(?:cheap(?:ly|est)?|low[- ]budget|tight budget|small budget|shoestring|minimal budget|limited budget|very limited|budget (?:is|are) (?:very |really |quite )?(?:low|small|tight|limited)|budget (?:is )?not (?:very |too |that )?high|not (?:much|a lot of) (?:money|budget)|as cheap as possible|don'?t have (?:much|a big) budget|affordable)\b/i);
  }
  function simpleWord(text) {
    return first(text, /\b(?:simple|basic|minimal|lightweight|bare[- ]bones|quick and easy)\b(?=(?:\s+[\w-]+){0,3}\s+(?:website|site|app|application|platform|system|tool|portal|store|shop|page|version)\b)/i)
      || first(text, /\b(?:just|only) a (?:simple |basic |small )?(?:website|site|app|page|landing page)\b/i);
  }

  /* ---------- conflicts ---------- */

  var SEVERITY_RANK = { high: 0, medium: 1 };
  var BUILDERS = ['wordpress', 'shopify', 'wix', 'squarespace', 'webflow', 'woocommerce', 'magento'];

  function detect(text, result) {
    var out = [];
    var scope = scopeOf(text, result);
    var urg = urgency(text);
    var buds = budgets(text);
    var lowW = lowBudgetWords(text);
    var ref = bigRef(text);
    var simple = simpleWord(text);

    function scopeQuotes(n) {
      var seen = {}, qs = [];
      scope.parts.slice().sort(function (a, b) { return b.w - a.w; }).forEach(function (p) {
        if (p.quote && !seen[p.quote] && qs.length < n) { seen[p.quote] = 1; qs.push(p.quote); }
      });
      return qs;
    }
    function add(c) { c.id = 'x' + (out.length + 1); out.push(c); }
    function listQ(arr) { return arr.map(function (s) { return '\u201c' + s + '\u201d'; }).join(' and '); }

    // 1. Urgent versus large
    if (urg) {
      var d = urg.days, s = scope.score, sev = null;
      if (!urg.soft) {
        if (d <= T.daysHigh1 && s >= T.scoreHigh1) sev = 'high';
        else if (d <= T.daysHigh2 && s >= T.scoreHigh2) sev = 'high';
        else if (d <= T.daysMed && s >= T.scoreMed) sev = 'medium';
      } else if (s >= T.scoreMediumUrgent) sev = 'medium';
      if (sev) {
        var uq = qt(text, urg.hit);
        var sq = scopeQuotes(3);
        add({
          type: 'urgency-scope', severity: sev, title: 'Tight timing for the amount of work',
          explain: 'The request is urgent (' + (urg.soft ? 'no date given' : 'about ' + (d < 1 ? 'a few hours' : d + (d === 1 ? ' day' : ' days'))) + ') but asks for ' + (s >= 9 ? 'a large' : 'a sizeable') + ' amount of work.',
          quotes: [uq].concat(sq),
          question: 'You wrote ' + listQ([uq]) + ' and also asked for ' + listQ(sq.length ? sq : ['all of the above']) + '. Both together are hard to deliver. What is the real deadline, and which features must be ready for it, with the rest coming later?',
          dims: ['deadline', 'features']
        });
      }
    }

    // 2. Low budget versus large scope
    var money = buds.length ? buds.slice().sort(function (a, b) { return a.usd - b.usd; })[0] : null;
    var heavyNames = scope.heavy.map(function (f) { return f.label.toLowerCase(); });
    var bsev = null, bq = null;
    if (money) {
      if (money.usd <= T.budgetTinyUSD && scope.score >= T.budgetTinyScore) bsev = 'high';
      else if (money.usd <= T.budgetSmallUSD && scope.score >= T.budgetSmallScore) bsev = 'medium';
      if (bsev) bq = qt(text, money.hit);
    }
    if (!bsev && lowW && scope.score >= T.budgetWordsScore) { bsev = 'medium'; bq = qt(text, lowW); }
    if (bsev) {
      var sq2 = scopeQuotes(3);
      add({
        type: 'budget-scope', severity: bsev, title: 'Budget looks small for the scope',
        explain: 'A low budget is stated while the request includes ' + (heavyNames.length ? list(heavyNames.slice(0, 3)) : 'a large amount of work') + '.',
        quotes: [bq].concat(sq2),
        question: 'You mentioned ' + listQ([bq]) + ' and also asked for ' + listQ(sq2.length ? sq2 : ['a large feature set']) + '. Which matters more: the full list or the budget? If the budget is fixed, which features should come first?',
        dims: ['budget', 'features']
      });
    }

    // 3. "Simple" but many features
    if (simple && scope.score >= T.simpleScore) {
      var sq3 = scopeQuotes(3);
      add({
        type: 'simple-many', severity: 'medium', title: '"Simple" next to a long feature list',
        explain: 'The request calls the work simple, but the list of things to build is long (' + scope.features.length + ' features' + (scope.heavy.length ? ', ' + scope.heavy.length + ' of them heavy' : '') + ').',
        quotes: [qt(text, simple)].concat(sq3),
        question: 'You described it as ' + listQ([qt(text, simple)]) + ' but also asked for ' + listQ(sq3.length ? sq3 : ['several features']) + '. Which of these is the "simple" version you have in mind, and which could wait for a second phase?',
        dims: ['features']
      });
    }

    // 4. One page versus several sections
    var one = first(text, /\b(?:one|single|1)[- ]page\b|\bsingle[- ]page\b|\bone[- ]pager\b/i);
    if (one) {
      var many = first(text, /\b(?:\d{1,2}|three|four|five|six|seven|eight|nine|ten)\s+(?:different\s+)?(?:pages|screens|sections)\b/i);
      var multi = scope.features.filter(function (f) { return /blog|shop|store|order|log ?in|sign ?in|account|member|dashboard|admin|booking|book|portfolio|gallery/i.test(f.label + ' ' + f.quote); })[0];
      var manyN = many ? (toNum(many.m[0].split(/\s+/)[0]) || 0) : 0;
      if ((many && manyN >= 3) || multi) {
        var other = many ? qt(text, many) : multi.quote;
        add({
          type: 'one-page-many', severity: many ? 'high' : 'medium', title: 'One page, but more than one page of content',
          explain: 'The request asks for a single page and also for content or functions that normally need several pages.',
          quotes: [qt(text, one), other],
          question: 'You asked for ' + listQ([qt(text, one)]) + ' and also for ' + listQ([other]) + '. Should everything sit on one long page, or is a small multi-page site acceptable?',
          dims: ['pages']
        });
      }
    }

    // 5. Two site builders or platforms
    var found = {};
    BUILDERS.forEach(function (b) {
      var h = first(text, new RegExp('\\b' + b + '\\b', 'i'));
      if (h) found[b] = h;
    });
    var names = Object.keys(found);
    // WooCommerce runs on WordPress, so that pair is not a conflict
    var distinct = names.filter(function (n) { return !(n === 'woocommerce' && found.wordpress); });
    if (distinct.length >= 2) {
      var a = found[distinct[0]], b2 = found[distinct[1]];
      var pair = [qt(text, a), qt(text, b2)];
      // "not X" or "instead of X" is a decision, not a conflict
      var negated = distinct.some(function (n) { return new RegExp('(?:not|instead of|rather than|no|avoid|without)\\s+(?:using\\s+)?' + n, 'i').test(text); });
      if (!negated) {
        add({
          type: 'two-platforms', severity: 'medium', title: 'Two different platforms named',
          explain: 'Both ' + distinct[0] + ' and ' + distinct[1] + ' are mentioned, and a site is normally built on one.',
          quotes: pair,
          question: 'You mentioned ' + listQ(pair) + '. Which one should the project use, or is one only an example of what you like?',
          dims: ['tech']
        });
      }
    }
    var onlyIos = first(text, /\b(?:only|just|exclusively)\s+(?:for\s+)?(?:ios|iphone)\b|\bios only\b/i);
    var droid = first(text, /\bandroid\b/i);
    if (onlyIos && droid && !/\bios only\b/i.test(droid.text)) {
      add({
        type: 'platform-only', severity: 'medium', title: 'iOS only, but Android is also mentioned',
        explain: 'The request limits the app to iOS and also names Android.',
        quotes: [qt(text, onlyIos), qt(text, droid)],
        question: 'You wrote ' + listQ([qt(text, onlyIos)]) + ' and also mentioned ' + listQ([qt(text, droid)]) + '. Should the first release be iOS only, Android only, or both?',
        dims: ['tech']
      });
    }
    var noCode = first(text, /\bno[- ]code\b/i), custom = first(text, /\bcustom[- ](?:built|code|coded|developed|backend|development|software)\b|\bfully custom\b|\bbuilt from scratch\b/i);
    if (noCode && custom) {
      add({
        type: 'nocode-custom', severity: 'medium', title: 'No-code and custom-built together',
        explain: 'The request asks for a no-code tool and also for custom development.',
        quotes: [qt(text, noCode), qt(text, custom)],
        question: 'You mentioned ' + listQ([qt(text, noCode)]) + ' and also ' + listQ([qt(text, custom)]) + '. Which approach do you want? No-code is faster and cheaper, custom allows more but costs more to build and maintain.',
        dims: ['tech']
      });
    }

    // 6. Famous platform as reference against small budget, short time or "simple"
    if (ref) {
      var rq = qt(text, ref);
      var why = null, wq = null;
      if (money && money.usd <= T.refBudgetUSD) { why = 'a small budget'; wq = qt(text, money.hit); }
      else if (lowW) { why = 'a low budget'; wq = qt(text, lowW); }
      else if (urg && urg.days <= T.refDays) { why = 'a short deadline'; wq = qt(text, urg.hit); }
      else if (simple) { why = 'a simple version'; wq = qt(text, simple); }
      if (why) {
        add({
          type: 'big-reference', severity: 'high', title: 'Large platform used as the model',
          explain: 'The request points to a large platform as the model and also asks for ' + why + '. Products like that took large teams years to build.',
          quotes: [rq, wq],
          question: 'You said ' + listQ([rq]) + ' and also ' + listQ([wq]) + '. Which two or three things about that platform matter most to you, so we can build only those first?',
          dims: ['design', 'features']
        });
      }
    }

    // 7. The request disagrees with itself
    var dl = all(text, /\b(?:by|before|until|due|deadline(?: is| of)?|launch(?:ing)?(?: on| by)?|live (?:by|on)|ready (?:by|on)|deliver(?:ed)?(?: by| on)?)\s+(?:the\s+)?(\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*(?:\s+\d{4})?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?|\d{4}-\d{2}-\d{2})\b/gi);
    var dls = [], dseen = {};
    dl.forEach(function (h) { var k = h.m[1].toLowerCase().replace(/(st|nd|rd|th)\b/g, '').replace(/[\s,.]+/g, ' ').trim(); if (!dseen[k]) { dseen[k] = 1; dls.push(h); } });
    if (dls.length >= 2) {
      var dq = [qt(text, dls[0]), qt(text, dls[1])];
      add({
        type: 'two-deadlines', severity: 'medium', title: 'Two different deadlines',
        explain: 'Two different dates are given as deadlines.',
        quotes: dq,
        question: 'The request gives two dates: ' + listQ(dq) + '. Which one is the real deadline, and what is the other date for?',
        dims: ['deadline']
      });
    }
    var bseen = {}, bd = [];
    buds.forEach(function (b) { if (!bseen[b.key]) { bseen[b.key] = 1; bd.push(b); } });
    var budgetCtx = bd.filter(function (b) { return /budget|pay|spend|cost|price|afford/i.test(text.slice(Math.max(0, b.hit.start - 45), b.hit.start)); });
    if (budgetCtx.length >= 2 && Math.abs(Math.log(budgetCtx[0].usd / budgetCtx[1].usd)) > 0.05 && !/\b(?:per|a|each|every|monthly|annual|yearly|\/)\s*(?:month|year|hour|mo|yr|hr)\b/i.test(text.slice(budgetCtx[0].hit.end, budgetCtx[0].hit.end + 14) + ' ' + text.slice(budgetCtx[1].hit.end, budgetCtx[1].hit.end + 14))) {
      var bq2 = [qt(text, budgetCtx[0].hit), qt(text, budgetCtx[1].hit)];
      add({
        type: 'two-budgets', severity: 'medium', title: 'Two different budget figures',
        explain: 'Two different amounts are given as the budget.',
        quotes: bq2,
        question: 'The request mentions ' + listQ(bq2) + ' as the budget. Which figure is correct, and does it include hosting, content and ongoing costs?',
        dims: ['budget']
      });
    }
    var pg = all(text, /\b(\d{1,3})\s+(?:different\s+)?(?:pages|screens)\b/gi);
    var pn = {};
    pg.forEach(function (h) { pn[h.m[1]] = h; });
    var pk = Object.keys(pn);
    if (pk.length >= 2) {
      var pq = [qt(text, pn[pk[0]]), qt(text, pn[pk[1]])];
      add({
        type: 'two-page-counts', severity: 'medium', title: 'Two different page counts',
        explain: 'The request gives different numbers of pages or screens.',
        quotes: pq,
        question: 'The request says ' + listQ(pq) + '. How many pages or screens do you want, and which ones?',
        dims: ['pages']
      });
    }

    out.sort(function (x, y) { return SEVERITY_RANK[x.severity] - SEVERITY_RANK[y.severity]; });
    out.forEach(function (c, i) { c.id = 'x' + (i + 1); c.quotes = c.quotes.filter(Boolean); });
    // Safety net: every quote must be a literal slice of the request.
    return out.filter(function (c) { return c.quotes.length && c.quotes.every(function (s) { return text.indexOf(s) >= 0; }); });
  }

  function list(arr) {
    if (arr.length <= 1) return arr.join('');
    return arr.slice(0, -1).join(', ') + ' and ' + arr[arr.length - 1];
  }

  /* ---------- risk ---------- */

  // Documented formula, shown in the README and in the app:
  //   points = 30 per high conflict + 15 per medium conflict
  //          + 8 per high-weight decision (weight 8 or more) still not confirmed
  //          + 10 if the scope score is 10 or more (5 if 7 to 9)
  //          + 2 per vague phrase, at most 10
  //   level  = low below 25, medium below 55, high from 55
  function risk(result, conflicts, text) {
    var pts = 0, reasons = [];
    conflicts.forEach(function (c) { var p = c.severity === 'high' ? 30 : 15; pts += p; reasons.push({ points: p, text: c.title }); });
    var open = (result.decisions || []).filter(function (d) { return d.applies !== false && d.status !== 'confirmed' && d.weight >= 8; });
    if (open.length) { pts += 8 * open.length; reasons.push({ points: 8 * open.length, text: open.length + ' key decision' + (open.length === 1 ? '' : 's') + ' still open (' + open.map(function (d) { return d.short.toLowerCase(); }).join(', ') + ')' }); }
    var sc = scopeOf(text, result).score;
    if (sc >= 10) { pts += 10; reasons.push({ points: 10, text: 'Large scope' }); }
    else if (sc >= 7) { pts += 5; reasons.push({ points: 5, text: 'Sizeable scope' }); }
    var vague = (result.items || []).filter(function (i) { return i.kind === 'vague'; }).length;
    if (vague) { var vp = Math.min(10, vague * 2); pts += vp; reasons.push({ points: vp, text: vague + ' vague phrase' + (vague === 1 ? '' : 's') }); }
    var level = pts < 25 ? 'low' : pts < 55 ? 'medium' : 'high';
    return { level: level, points: pts, reasons: reasons, scope: sc };
  }

  function conflictQuestions(conflicts) {
    return conflicts.map(function (c, i) {
      return { id: 'qx' + (i + 1), key: 'conflict:' + c.type, status: 'unclear', weight: 10, priority: 'high', text: c.question, why: c.explain, quotes: c.quotes.slice(), conflictId: c.id, dims: (c.dims || []).slice() };
    });
  }

  return { detect: detect, risk: risk, conflictQuestions: conflictQuestions, thresholds: T, scopeOf: scopeOf };
}));
