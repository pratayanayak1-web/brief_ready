/*
 * BriefReady analysis engine.
 *
 * Input: one pasted project request (plain text).
 * Output: labelled items (Confirmed / Unclear), decisions that are still missing,
 * a draft brief, a deliverables checklist and prioritised client questions.
 *
 * Design rule: nothing is labelled Confirmed or Unclear unless it carries a quote
 * that is a literal slice of the original text. verifyItems() enforces this and
 * demotes anything it cannot prove to Missing. The brief generator only reads
 * Confirmed items and writes "To be confirmed" for everything else.
 *
 * Runs in the browser and in Node (no dependencies, no network).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BriefReady = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TBC = 'To be confirmed';
  var MAX_CHARS = 30000;

  /* ------------------------------------------------------------------ */
  /* Text helpers                                                        */
  /* ------------------------------------------------------------------ */

  // All matches of a regex inside `text`, as absolute offsets (+offset),
  // with surrounding whitespace and trailing punctuation trimmed.
  function matchAll(text, re, offset) {
    offset = offset || 0;
    var flags = re.flags.indexOf('g') >= 0 ? re.flags : re.flags + 'g';
    var r = new RegExp(re.source, flags);
    var out = [];
    var m;
    while ((m = r.exec(text)) !== null) {
      if (m[0].length === 0) { r.lastIndex++; continue; }
      var s = m.index;
      var e = m.index + m[0].length;
      while (s < e && /\s/.test(text.charAt(s))) s++;
      while (e > s && /[\s,;:.!?]/.test(text.charAt(e - 1))) e--;
      if (e <= s) continue;
      out.push({ start: s + offset, end: e + offset, text: text.slice(s, e), groups: m });
    }
    return out;
  }

  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function norm(s) { return String(s).toLowerCase().replace(/\s+/g, ' ').trim(); }
  function q(s) { return '\u201c' + s + '\u201d'; }
  function list(arr) {
    if (arr.length <= 1) return arr.join('');
    if (arr.length === 2) return arr[0] + ' and ' + arr[1];
    return arr.slice(0, -1).join(', ') + ' and ' + arr[arr.length - 1];
  }
  function uniq(arr) {
    var seen = {};
    return arr.filter(function (x) { var k = norm(x); if (seen[k]) return false; seen[k] = 1; return true; });
  }

  function sentencesOf(text) {
    var re = /(?:[^.!?\n]|[.!?](?!\s|$))+[.!?]*/g;
    var out = [];
    var m;
    while ((m = re.exec(text)) !== null) {
      if (/\S/.test(m[0])) out.push({ start: m.index, end: m.index + m[0].length, text: m[0] });
    }
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Lexicons                                                            */
  /* ------------------------------------------------------------------ */

  var NUM = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty';
  var MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
  var WEEKDAYS = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun';

  var REQUEST_VERBS = /\b(?:build|make|create|design|develop|need|needs|needed|want|wants|wanted|looking for|looking to get|require|requires|set ?up|redesign|re-design|revamp|rebuild|redo|re-do|launch|write|produce|code|program|prototype|implement|deliver|order|commission|help(?: me)? (?:with|build|make|create|design)|update|upgrade|fix|improve|migrate|convert|refresh|revise)\b/gi;
  var EXISTING_VERBS = /^(?:redesign|re-design|revamp|rebuild|redo|re-do|update|upgrade|fix|improve|migrate|convert|refresh|revise)$/i;

  // [pattern, label (null = use matched text), type, generic?]
  var DELIVERABLES = [
    ['web ?app(?:lication)?s?|web-based (?:app|tool|platform)s?', 'Web application', 'web', false],
    ['mobile app(?:lication)?s?', 'Mobile app', 'app', false],
    ['(?:ios|iphone) apps?', 'iOS app', 'app', false],
    ['android apps?', 'Android app', 'app', false],
    ['landing ?pages?|one[- ]?pager|microsite', 'Landing page', 'web', false],
    ['web ?sites?|web ?pages?|online presence', 'Website', 'web', false],
    ['e-?commerce(?: web ?sites?| sites?| stores?| shops?| platforms?)?|online (?:stores?|shops?)|web ?shops?|webstores?', 'Online store', 'web', false],
    ['portfolio(?: web ?sites?| sites?)?', 'Portfolio site', 'web', false],
    ['blogs?', 'Blog', 'web', false],
    ['dashboards?', 'Dashboard', 'web', false],
    ['portals?|crm|saas|marketplaces?', null, 'web', false],
    ['chat ?bots?|bots?', 'Chatbot', 'software', false],
    ['(?:browser|chrome|firefox) extensions?|plug-?ins?', 'Plugin or extension', 'software', false],
    ['apis?|back-?ends?', 'API or backend', 'software', false],
    ['games?', 'Game', 'software', false],
    ['apps?(?:lication)?s?', 'App', 'app', true],
    ['software|systems?|tools?|platforms?|solutions?|programs?|scripts?|automations?', null, 'software', true],
    ['logos?', 'Logo', 'design', false],
    ['brand(?:ing)?(?: identity| kit| guidelines)?', 'Branding', 'design', false],
    ['posters?|flyers?|brochures?|banners?|business cards?|packaging|menus?|invitations?|leaflets?|catalogu?es?|stickers?', null, 'design', false],
    ['ui ?/ ?ux(?: design)?|ui design|ux design|mock-?ups?|wire-?frames?|prototypes?', 'UI/UX design', 'design', false],
    ['videos?|animations?|explainer videos?|reels?|motion graphics', 'Video or animation', 'content', false],
    ['newsletters?|e-?books?|white ?papers?|presentations?|pitch decks?|slide decks?|reports?|articles?|blog posts?|copy ?writing|case studies?', null, 'content', false]
  ];

  // label, pattern, follow-up question for the client
  var FEATURES = [
    ['Online ordering', 'online ordering|order(?:ing)? online|ordering (?:page|system|form|feature)|take orders|place orders?|orders? (?:online|through)',
      'How should orders work: pickup or delivery, payment online or on collection, and who is notified of a new order?'],
    ['Payments', 'payments?|pay(?:ing)? (?:online|monthly|fees?|for)|checkout|shopping cart|cart|stripe|paypal|razorpay|upi|credit cards?',
      'Which payment provider and currencies do you want, and do you need invoices, refunds or discount codes?'],
    ['User accounts and login', 'log ?in|sign ?(?:up|in)|registration|user accounts?|authentication|user profiles?|members?(?:\'s)? area',
      'How should people sign in (email and password, Google, phone code), and are there different kinds of user?'],
    ['Product catalogue', 'product (?:catalogue|catalog|listings?|pages?)|products?|inventory|stock management',
      'Roughly how many products are there, and will you add and edit them yourself?'],
    ['Booking', 'bookings?|book(?:ing)? (?:classes|class|sessions?|appointments?|tables?|rooms?|slots?)|appointments?|reservations?|scheduling',
      'Who can book, what can they choose (time, staff, class), and do they pay when booking?'],
    ['Admin panel', 'admin(?:istrator)? (?:panel|dashboard|area|section|page)|cms|content management|manage (?:content|products|users|orders)',
      'Who will manage content, and what should they be able to edit themselves?'],
    ['Search and filters', 'search(?! engine)(?: bar| function(?:ality)?| feature)?|filters?|filtering',
      'What should people be able to search or filter by?'],
    ['Contact form', 'contact (?:forms?|us page|page)|enquiry forms?|inquiry forms?|lead (?:capture|forms?)',
      'Where should form messages go (which email address), and which fields are needed?'],
    ['Blog or news section', 'blog|news section|articles? section',
      'Who will write the posts, and do you need categories or comments?'],
    ['Image gallery', '(?:photo |image |video )?gallery|slideshow|carousel',
      'Roughly how many images will there be, and will you supply them?'],
    ['Notifications and reminders', '(?:push |email |sms )?notifications?|reminders?|email alerts?|sms|automated emails?|email confirmations?',
      'Which events should trigger a message, and by which channel (email, SMS, push)?'],
    ['Chat or messaging', 'live chat|in-app chat|messaging|whatsapp(?: button| integration| chat)?',
      'Is this a simple chat button, or a messaging system someone must monitor?'],
    ['Reviews and testimonials', 'reviews?|ratings?|testimonials?|comments?',
      'Who can post them, and should someone approve them before they appear?'],
    ['Newsletter signup', 'newsletters?|email (?:sign ?up|subscription|marketing|list)|mailing list|subscribe',
      'Which email service should the signup connect to, if any?'],
    ['Multiple languages', 'multi-?lingual|multiple languages|multi-?language|(?:two|2|three|3|several) languages|translations?|(?:english|hindi|bengali|spanish|french|german|arabic)(?: and | & |, )(?:english|hindi|bengali|spanish|french|german|arabic)',
      'Which languages are needed, and who will provide the translations?'],
    ['Analytics', 'analytics|google analytics|usage tracking|statistics|insights',
      'What do you want to measure, and who needs to see it?'],
    ['Maps and location', 'google maps?|store locators?|maps?(?: integration| embed)?|geolocation|location (?:finder|tracking)',
      'Just an embedded map with your address, or searching by location?'],
    ['File uploads', 'file uploads?|upload(?:s|ing)?(?: (?:files?|photos?|documents?|images?|videos?))?',
      'Which file types and sizes, and who is allowed to upload?'],
    ['SEO', 'seo|search engine optimi[sz]ation',
      'Is this a basic on-page SEO setup or ongoing work, and are there target keywords or locations?'],
    ['Social media', 'social media|instagram(?: feed)?|facebook(?: page)?|linkedin|twitter|youtube|tiktok',
      'Just links to your profiles, or live feeds, share buttons or social sign-in?'],
    ['Subscriptions or memberships', 'subscriptions?|memberships?|recurring (?:payments?|billing)',
      'Which plans and prices are there, and how should renewals and cancellations work?'],
    ['Exports and invoices', 'export(?:s|ing)? (?:to |as )?(?:pdf|csv|excel|xlsx)|(?:pdf|csv|excel) export|downloadable reports?|invoices?',
      'Which reports or exports are needed, and in what format?'],
    ['Surveys or quizzes', 'surveys?|quiz(?:zes)?|questionnaires?',
      'How many questions, and where should the answers go?']
  ];

  var TECH = 'wordpress|woocommerce|shopify|wix|squarespace|webflow|react ?native|react(?:\\.?js)?|next\\.?js|vue(?:\\.?js)?|angular|svelte|flutter|swift(?:ui)?|kotlin|node(?:\\.?js)?|django|flask|laravel|php|python|javascript|java|typescript|ruby on rails|rails|firebase|supabase|mongodb|mysql|postgres(?:ql)?|aws|azure|google cloud|figma|tailwind|bootstrap|html|css|ios|android|windows|macos|linux';
  var TECH_LABEL = { ios: 'iOS', android: 'Android', php: 'PHP', html: 'HTML', css: 'CSS', aws: 'AWS', wordpress: 'WordPress', woocommerce: 'WooCommerce', javascript: 'JavaScript', typescript: 'TypeScript', mysql: 'MySQL', mongodb: 'MongoDB', macos: 'macOS', nextjs: 'Next.js', 'next.js': 'Next.js', 'node.js': 'Node.js', nodejs: 'Node.js', 'react native': 'React Native', reactnative: 'React Native' };

  var MONEY = [
    '[\\u20b9$\\u20ac\\u00a3]\\s?\\d[\\d,]*(?:\\.\\d+)?\\s?(?:k|lakhs?|lacs?|crores?|thousand|million)?',
    '\\b(?:rs\\.?|inr|usd|eur|gbp)\\s?\\d[\\d,]*(?:\\.\\d+)?\\s?(?:k|lakhs?|lacs?|crores?|thousand|million)?',
    '\\b\\d[\\d,]*(?:\\.\\d+)?\\s?(?:k|lakhs?|lacs?|crores?|thousand|million)?\\s?(?:rupees|rs|inr|dollars|usd|euros|eur|pounds|gbp|bucks)\\b',
    '\\bbudget(?:\\s+(?:of|is|around|about|up to|upto|max(?:imum)?|:))?\\s*(?:[\\u20b9$\\u20ac\\u00a3]|rs\\.?|inr|usd)?\\s?\\d[\\d,]*(?:\\.\\d+)?\\s?(?:k|lakhs?|lacs?|crores?|thousand|million)?'
  ].join('|');

  // Vague wording. Each topic carries the reason it is unclear.
  var VAGUE = [
    { topic: 'design', why: 'A taste word with no reference. Different people picture different looks.',
      p: 'modern|clean|sleek|minimal(?:ist|istic)?|simple|professional|nice(?!\\s+to\\s+have)(?:[- ]looking)?|beautiful|attractive|good[- ]looking|stylish|elegant|classy|eye[- ]catching|catchy|trendy|fresh|creative|unique|premium|polished|cool|awesome|pretty|make it pop|wow(?: factor)?|aesthetic|colou?rful|vibrant|bold|friendly' },
    { topic: 'usability', why: 'Cannot be tested until it says who finds what easy.',
      p: 'user[- ]friendly|easy(?:[- ]to[- ](?:use|navigate|manage|update|maintain))?|simple to (?:use|navigate|manage)|intuitive|seamless|smooth(?:ly)?|hassle[- ]free|straightforward|self[- ]explanatory' },
    { topic: 'timeline', why: 'No date or duration, so it cannot be scheduled.',
      p: 'asap|as soon as possible|urgent(?:ly)?|quick(?:ly)?|fast|immediately|right away|soon|shortly|in a hurry|rush(?:ed)?|tight deadline|at the earliest|earliest possible|yesterday|no (?:big )?rush|no hurry|flexible (?:on )?(?:timeline|deadline|timing)' },
    { topic: 'quality', why: 'A quality claim with no measurable target.',
      p: 'scalable|robust|secure|reliable|flexible|powerful|enterprise[- ]grade|high[- ]quality|top[- ]notch|best|world[- ]class|state[- ]of[- ]the[- ]art|latest|cutting[- ]edge|innovative|advanced|smart|intelligent|future[- ]proof|high[- ]performance|fast[- ]loading|loads? (?:very |really )?fast|optimi[sz]ed|lightweight|stable|safe' },
    { topic: 'scope', why: 'An open-ended amount or size, so the scope cannot be sized.',
      p: 'a few|a couple(?: of)?|some(?=\\s+\\w)|several|many|lots of|a lot of|multiple|various|numerous|a bunch of|etc\\.?|and so on|and more|and stuff|things like|kind of|sort of|whatever|anything|everything|all (?:the )?(?:features|functions|usual)|the usual|standard features|full[- ]fledged|complex|huge|basic|standard|typical' },
    { topic: 'budget', why: 'No figure given, so the work cannot be priced.',
      p: 'cheap(?:ly|est)?|affordable|low[- ]cost|low budget|inexpensive|reasonabl[ye](?: price[sd]?| budget| rates?)?|(?:not|n\'t) (?:too |very |that )?expensive|tight budget|small budget|limited budget|budget[^.!?\\n]{0,25}?(?:not|n\'t) (?:very |too |that )?(?:high|big|large)|flexible budget|not sure (?:about|of) (?:the )?budget|no budget|budget (?:is )?(?:flexible|open|tbd)|free of cost|for free' },
    { topic: 'hedge', why: 'Unclear whether this is required or optional.',
      p: 'maybe|perhaps|possibly|if possible|ideally|optional(?:ly)?|nice to have|would be nice|might|we could|could also|if time permits|if budget permits|not sure|not certain|unsure|i think|probably|somehow|or something|or so' },
    { topic: 'ai', why: 'AI covers many things. The task, the data and the output are not stated.',
      p: 'ai[- ]powered|ai[- ]based|ai[- ]driven|with ai|using ai|artificial intelligence|machine learning|chat ?gpt|gpt|llm|ai' }
  ];

  var DESIGN_INPUT = [
    ['Colour', '(?:red|blue|green|yellow|orange|purple|pink|black|white|grey|gray|teal|navy|gold|golden|brown|beige|maroon|turquoise)'],
    ['Brand guide', 'brand (?:guide(?:lines)?|colou?rs?|kit|book)|style ?guide'],
    ['Design file', 'figma|design files?|designs? (?:ready|provided)'],
    ['Reference site', 'reference (?:sites?|websites?|examples?)']
  ];

  var RESP = [
    { who: 'client', label: function (m) { return 'Client provides: ' + (/(?:provide|supply|send|share|give|write|prepare|handle|take care of|source|arrange)\s+(.*)$/i.exec(m)||[0,m])[1]; }, p: '\\b(?:i|we)(?:\'ll|\\s+will|\\s+can|\\s+shall|\\s+am going to|\\s+are going to)\\s+(?:provide|supply|send|share|give|write|prepare|handle|take care of|source|arrange)\\b(?:(?!\\s(?:by|before|until|on|within)\\b)[^.!?\\n;,]){0,40}' },
    { who: 'client', label: function (m) { return 'Client already has: ' + (/(?:have|got|own)\s+(?:a|an|the|our|my|all)?\s*(?:own\s+)?(.*)$/i.exec(m)||[0,m])[1]; }, p: '\\b(?:i|we)\\s+(?:already\\s+)?(?:have|got|own)\\s+(?:a|an|the|our|my|all)?\\s*(?:own\\s+)?(?:logo|content|domain|hosting|photos?|images?|videos?|copy|text|brand\\w*|designs?|mockups?|wireframes?|figma|assets|graphics|data|product (?:photos|descriptions|list))\\b(?:(?!\\s(?:by|before|until|on|within)\\b)[^.!?\\n;,]){0,30}' },
    { who: 'builder', label: function (m) { return 'Builder handles: ' + (/(?:provide|handle|take care of|manage|host|write|source|arrange|set ?up|maintain)\s+(.*)$/i.exec(m)||[0,m])[1]; }, p: '\\b(?:you(?:\'ll|\\s+will|\\s+should|\\s+need to|\\s+have to|\\s+must|\\s+can)?|builder|developer|freelancer)\\s+(?:provide|handle|take care of|manage|host|write|source|arrange|set ?up|maintain)\\b(?:(?!\\s(?:by|before|until|on|within)\\b)[^.!?\\n;,]){0,40}' },
    { who: 'builder', label: function (m) { return 'Included in the work: ' + m.replace(/\s+(?:is |are )?included$/i, ''); }, p: '\\b(?:hosting|domain|content|copy|photos?|images?)\\s+(?:is |are )?included\\b' },
    { who: 'client', label: function (m) { return 'Client provides: ' + m; }, p: '\\b(?:content|copy|photos?|images?|logo|text)\\s+(?:is|are|will be)\\s+(?:provided|supplied|ready|available)\\b(?:(?!\\s(?:by|before|until|on|within)\\b)[^.!?\\n;,]){0,25}' },
    { who: 'gap', label: function (m) { return 'Client lacks: ' + m.replace(/^(?:no|don't have|do not have|dont have|without)\s+(?:a\s+|any\s+)?/i, ''); }, p: '\\b(?:no|don\'t have|do not have|dont have|without)\\s+(?:a\\s+|any\\s+)?(?:logo|content|domain|hosting|photos?|images?|copy|brand\\w*)\\b' }
  ];

  var AUDIENCE_NOUNS = 'customers?|clients?|users?|students?|patients?|members?|visitors?|employees?|staff|parents?|teachers?|shoppers?|subscribers?|readers?|fans?|donors?|farmers?|kids|children|investors?|tourists?|travell?ers?|artists?|developers?|freelancers?|businesses|startups?|restaurants?|doctors?|drivers?|riders?|sellers?|buyers?|vendors?|tenants?|landlords?';

  var KIND_RANK = { deliverable: 1, responsibility: 2, date: 3, constraint: 4, feature: 5, audience: 6, goal: 7, vague: 9 };

  /* ------------------------------------------------------------------ */
  /* Item builders                                                       */
  /* ------------------------------------------------------------------ */

  function Builder() {
    this.items = [];
    this.n = 0;
  }
  Builder.prototype.add = function (kind, status, label, m, extra) {
    var it = {
      id: 'i' + (++this.n), kind: kind, status: status, label: label,
      quote: m ? m.text : null, start: m ? m.start : null, end: m ? m.end : null
    };
    if (extra) for (var k in extra) it[k] = extra[k];
    this.items.push(it);
    return it;
  };

  function shouldDrop(i, j) {
    if (i === j || i.start == null || j.start == null) return false;
    var contains = j.start <= i.start && j.end >= i.end;
    if (!contains) return false;
    var longer = (j.end - j.start) > (i.end - i.start);
    var equal = !longer && j.start === i.start && j.end === i.end;
    if (i.kind === 'vague' && j.kind !== 'vague') return true;
    if (i.kind === j.kind && longer) return true;
    if (i.kind === 'deliverable' && j.kind === 'responsibility') return true;
    if (i.kind === 'feature' && j.kind === 'deliverable') return true;
    if (equal && i.kind !== j.kind && KIND_RANK[j.kind] < KIND_RANK[i.kind] && i.kind !== 'deliverable') return true;
    if (equal && i.kind === j.kind && j.id < i.id) return true;
    return false;
  }

  function dropContained(items) {
    return items.filter(function (i) {
      for (var a = 0; a < items.length; a++) if (shouldDrop(i, items[a])) return false;
      return true;
    });
  }

  // The evidence rule: every quote must be a literal slice of the request.
  function verifyItems(items, text) {
    var demoted = 0;
    items.forEach(function (it) {
      if (it.quote == null) return;
      var ok = typeof it.start === 'number' && it.quote.length > 0 && text.slice(it.start, it.end) === it.quote;
      if (!ok) {
        it.status = 'missing';
        it.quote = null; it.start = null; it.end = null;
        it.demoted = true;
        demoted++;
      }
    });
    return demoted;
  }

  /* ------------------------------------------------------------------ */
  /* Extraction                                                          */
  /* ------------------------------------------------------------------ */

  function extract(text) {
    var b = new Builder();
    var ctx = { types: {}, existing: false, genericOnly: false };
    var sents = sentencesOf(text);

    /* Deliverables: nouns that follow a request verb in the same sentence. */
    var found = [];
    sents.forEach(function (s, si) {
      var verbs = matchAll(s.text, REQUEST_VERBS, 0);
      if (!verbs.length) return;
      var v0 = verbs[0];
      DELIVERABLES.forEach(function (d) {
        matchAll(s.text, new RegExp('\\b(?:' + d[0] + ')\\b', 'i'), 0).forEach(function (m) {
          if (m.start < v0.start) return;
          var abs = { start: m.start + s.start, end: m.end + s.start, text: m.text };
          if (d[2] === 'content' || d[2] === 'design') {
            var before = text.slice(Math.max(0, abs.start - 45), abs.start);
            if (/\b(?:provide|supply|send|share|give|already have|already got|own|existing|current|ready|prepare)\b[^,.;\n]*$/i.test(before)) return;
          }
          found.push({ m: abs, d: d, existing: EXISTING_VERBS.test(v0.text), si: si });
        });
      });
    });
    if (!found.length) {
      // Fallback: a strong noun in the first two sentences, e.g. "Website for my bakery".
      sents.slice(0, 2).forEach(function (s, si) {
        DELIVERABLES.forEach(function (d) {
          if (d[3]) return;
          matchAll(s.text, new RegExp('\\b(?:' + d[0] + ')\\b', 'i'), 0).forEach(function (m) {
            found.push({ m: { start: m.start + s.start, end: m.end + s.start, text: m.text }, d: d, existing: false, si: si });
          });
        });
      });
    }
    // keep the longest match where spans overlap
    found = found.filter(function (f) {
      return !found.some(function (g) {
        return g !== f && g.m.start <= f.m.start && g.m.end >= f.m.end &&
          ((g.m.end - g.m.start) > (f.m.end - f.m.start) || (g.m.start === f.m.start && g.m.end === f.m.end && !g.d[3] && f.d[3]));
      });
    });
    var seenDel = {};
    found.forEach(function (f) {
      var label = f.d[1] || cap(norm(f.m.text));
      var key = norm(label);
      if (seenDel[key]) return;
      seenDel[key] = 1;
      var generic = !!f.d[3];
      ctx.types[f.d[2]] = true;
      if (f.existing) ctx.existing = true;
      b.add('deliverable', generic ? 'unclear' : 'confirmed', label, f.m, {
        type: f.d[2], generic: generic, existing: f.existing,
        note: generic ? 'Too general: which kind of ' + norm(f.m.text) + '?' : (f.existing ? 'Existing work to be updated or redesigned.' : 'Stated directly in the request.')
      });
    });

    /* Features. */
    var delivSpans = b.items.filter(function (i) { return i.kind === 'deliverable'; });
    FEATURES.forEach(function (f) {
      var ms = matchAll(text, new RegExp('\\b(?:' + f[1] + ')\\b', 'i'), 0);
      if (!ms.length) return;
      var m = ms[0];
      var clash = delivSpans.some(function (d) { return d.start <= m.start && d.end >= m.end; });
      if (clash) return;
      b.add('feature', 'confirmed', f[0], m, { ask: f[2], note: 'Asked for in the request.' });
    });

    /* Integrations: confirmed only when a target system is named. */
    matchAll(text, /\bintegrat\w*|\bconnect(?:ed)? (?:to|with)\b|\bsync(?:s|ed)? with\b/i, 0).forEach(function (m) {
      var tail = text.slice(m.end, m.end + 50);
      var t = /^\s*(?:with|to|into)\s+([^,.;\n]{2,40})/i.exec(tail);
      if (t && /\b[A-Za-z]/.test(t[1]) && !/^(?:the|a|an|our|my|other|any)\s*$/i.test(t[1].trim())) {
        var end = m.end + t[0].length;
        var mm = { start: m.start, end: end, text: text.slice(m.start, end).replace(/[\s,;:.!?]+$/, '') };
        mm.end = mm.start + mm.text.length;
        b.add('feature', 'confirmed', 'Integration: ' + t[1].trim().replace(/[\s,;:.!?]+$/, ''), mm, { note: 'A system is named.' });
      } else {
        b.add('vague', 'unclear', m.text, m, { topic: 'integration', why: 'No system is named, so the work cannot be sized.' });
      }
    });

    /* Constraints. */
    var seenTech = {};
    matchAll(text, new RegExp('\\b(?:' + TECH + ')\\b', 'i'), 0).forEach(function (m) {
      var k = norm(m.text);
      if (seenTech[k]) return;
      seenTech[k] = 1;
      var label = TECH_LABEL[k] || (k.length <= 3 ? k.toUpperCase() : cap(k));
      var isPlatform = /^(?:ios|android|windows|macos|linux)$/.test(k);
      b.add('constraint', 'confirmed', (isPlatform ? 'Platform: ' : 'Technology: ') + label, m, { sub: isPlatform ? 'platform' : 'tech', note: 'Named in the request.' });
    });

    var money = matchAll(text, new RegExp(MONEY, 'i'), 0);
    // drop money matches contained in a longer money match
    money = money.filter(function (m) {
      return !money.some(function (o) { return o !== m && o.start <= m.start && o.end >= m.end && (o.end - o.start) > (m.end - m.start); });
    });
    money.forEach(function (m) {
      b.add('constraint', 'confirmed', 'Budget: ' + m.text.replace(/^budget\s*(?:of|is|around|about|up to|upto|max(?:imum)?|:)?\s*/i, ''), m, { sub: 'budget', note: 'A figure is given.' });
    });

    matchAll(text, new RegExp('\\b(?:\\d{1,3}|' + NUM + ')(?:\\s|-)(?:pages?|screens?|sections?)\\b|\\bsingle[- ]page\\b|\\bone[- ]page(?:r)?\\b', 'i'), 0).slice(0, 1).forEach(function (m) {
      b.add('constraint', 'confirmed', 'Size: ' + m.text, m, { sub: 'pages', note: 'A page or screen count is given.' });
    });
    matchAll(text, /\bresponsive\b|\bmobile[- ]friendly\b|\bmobile[- ]first\b|\bworks? (?:well )?on (?:mobile|phones?|all devices|tablets?)\b|\bcross[- ](?:browser|platform)\b/i, 0).slice(0, 1).forEach(function (m) {
      b.add('constraint', 'confirmed', 'Must work on mobile and other devices', m, { sub: 'responsive', note: 'Stated directly.' });
    });
    matchAll(text, /\b(?:gdpr|hipaa|pci(?:[- ]dss)?|wcag|ada[- ]compliant|accessibility)\b/i, 0).slice(0, 1).forEach(function (m) {
      b.add('constraint', 'confirmed', 'Compliance: ' + m.text.toUpperCase().replace('ACCESSIBILITY', 'Accessibility'), m, { sub: 'compliance', note: 'Stated directly.' });
    });
    matchAll(text, /\b(?:hosting|hosted|domain(?: name)?|deploy(?:ed|ment)?|go(?:es)? live|publish(?:ed)?|vps|vercel|netlify|heroku)\b/i, 0).slice(0, 1).forEach(function (m) {
      b.add('constraint', 'confirmed', 'Hosting or domain mentioned', m, { sub: 'hosting', note: 'Mentioned, details still to confirm.' });
    });
    matchAll(text, /\b(?:revisions?|rounds? of (?:changes|edits|feedback|revisions)|iterations?|feedback rounds?|unlimited changes)\b/i, 0).slice(0, 1).forEach(function (m) {
      b.add('constraint', 'confirmed', 'Revisions mentioned', m, { sub: 'revisions', note: 'Mentioned in the request.' });
    });
    matchAll(text, /\b(?:maintenance|after[- ]launch|post[- ]launch|hand ?over|training|warranty|bug fixes?|ongoing support|support (?:after|plan|contract))\b/i, 0).slice(0, 1).forEach(function (m) {
      b.add('constraint', 'confirmed', 'Support after launch mentioned', m, { sub: 'support', note: 'Mentioned in the request.' });
    });
    var seenDI = {};
    DESIGN_INPUT.forEach(function (d) {
      matchAll(text, new RegExp('\\b(?:' + d[1] + ')\\b', 'i'), 0).slice(0, d[0] === 'Colour' ? 2 : 1).forEach(function (m) {
        var k = norm(m.text);
        if (seenDI[k]) return;
        // "Blue Bottle Coffee" is a name, not a colour
        if (d[0] === 'Colour' && /^[A-Z]/.test(m.text) && /^\s+[A-Z]/.test(text.slice(m.end, m.end + 3))) return;
        seenDI[k] = 1;
        b.add('constraint', 'confirmed', 'Design input: ' + m.text, m, { sub: 'design', note: 'A style input is given.' });
      });
    });
    var urlRe = /\bhttps?:\/\/\S+|\bwww\.\S+|\b[a-z0-9-]+\.(?:com|in|org|net|io|co|app|dev|store|shop)\b(?:\/\S*)?/i;
    matchAll(text, urlRe, 0).slice(0, 1).forEach(function (m) {
      b.add('constraint', 'confirmed', 'Link provided: ' + m.text, m, { sub: 'url', note: 'A link is given.' });
    });

    /* Dates. */
    var dateDefs = [
      { cls: 'exact', p: '\\b\\d{4}-\\d{2}-\\d{2}\\b' },
      { cls: 'exact', p: '\\b(?:by |before |on |until |till |due )?(?:the )?\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:' + MONTHS + ')\\b(?:\\s*,?\\s*\\d{4})?' },
      { cls: 'exact', p: '\\b(?:by |before |on |until |till |due )?(?:' + MONTHS + ')\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?:\\s*,?\\s*\\d{4})?' },
      { cls: 'exact', p: '\\b\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?\\b' },
      { cls: 'exact', p: '\\b(?:by|before|on|this|next|until|till)\\s+(?:coming\\s+)?(?:' + WEEKDAYS + ')\\b' },
      { cls: 'duration', p: '\\b(?:within|in|over|inside|under)\\s+(?:the next\\s+)?(?:about\\s+|around\\s+|roughly\\s+)?(?:\\d+|a|an|' + NUM + ')(?:\\s*-\\s*\\d+)?\\s+(?:business\\s+|working\\s+)?(?:hours?|days?|weeks?|months?)\\b' },
      { cls: 'day', p: '\\b(?:by |before |until )?(?:today|tomorrow|tonight)\\b' },
      { cls: 'period', p: '\\b(?:by |before )?(?:the )?end of (?:the )?(?:this |next )?(?:day|week|month|quarter|year)\\b' },
      { cls: 'period', p: '\\b(?:by |before |in )?(?:next|this) (?:few )?(?:week|month|quarter|year|weekend)s?\\b' }
    ];
    var dateHits = [];
    dateDefs.forEach(function (d) {
      matchAll(text, new RegExp(d.p, 'i'), 0).forEach(function (m) {
        if (m.text === '24/7') return;
        dateHits.push({ m: m, cls: d.cls });
      });
    });
    dateHits = dateHits.filter(function (h) {
      return !dateHits.some(function (o) {
        return o !== h && o.m.start <= h.m.start && o.m.end >= h.m.end &&
          ((o.m.end - o.m.start) > (h.m.end - h.m.start) || (o.m.start === h.m.start && o.m.end === h.m.end && dateHits.indexOf(o) < dateHits.indexOf(h)));
      });
    });
    dateHits.forEach(function (h) {
      if (h.cls === 'period') {
        b.add('date', 'unclear', 'Timing: ' + h.m.text, h.m, { cls: h.cls, note: 'A period, not a day. Which exact date?' });
      } else {
        b.add('date', 'confirmed', 'Timing: ' + h.m.text, h.m, { cls: h.cls, note: h.cls === 'duration' ? 'A duration. Confirm the start date.' : 'A date is given.' });
      }
    });

    /* Responsibilities. */
    RESP.forEach(function (r) {
      matchAll(text, new RegExp(r.p, 'i'), 0).forEach(function (m) {
        var label = r.label(m.text);
        b.add('responsibility', 'confirmed', label, m, { who: r.who, note: r.who === 'gap' ? 'The client says they do not have this.' : 'Who does what is stated.' });
      });
    });

    /* Audience, goal, definition of done. */
    var audRes = [
      new RegExp('\\bfor\\s+(?:our\\s+|my\\s+|the\\s+|local\\s+|new\\s+|existing\\s+|potential\\s+)?(' + AUDIENCE_NOUNS + ')\\b', 'i'),
      new RegExp('\\b(?:our|my)\\s+(' + AUDIENCE_NOUNS + ')\\b', 'i'),
      new RegExp('\\b(' + AUDIENCE_NOUNS + ')\\s+(?:can|should|will|must|need)\\b', 'i')
    ];
    for (var ai = 0; ai < audRes.length; ai++) {
      var am = matchAll(text, audRes[ai], 0)[0];
      if (am) {
        b.add('audience', 'confirmed', 'Audience: ' + norm(am.groups[1]), am, { note: 'A user group is named.' });
        break;
      }
    }
    var goalRe = /\b(?:so that|in order to|goal|objective|aims?(?: is)?|purpose|to (?:increase|grow|boost|improve|reduce|generate|attract|sell|showcase|promote|track|automate|streamline|get more|bring in|collect))\b(?:[^.!?\n;]){0,50}/i;
    matchAll(text, goalRe, 0).slice(0, 1).forEach(function (m) {
      b.add('goal', 'confirmed', 'Goal: ' + m.text, m, { sub: 'goal', note: 'A purpose is stated.' });
    });
    var doneRe = /\b(?:done when|complete when|completed when|accepted when|acceptance criteria|success (?:means|criteria|is|looks like)|will be (?:done|complete|considered)|sign[- ]?off|go(?:es)? live when|definition of done)\b(?:[^.!?\n;]){0,60}/i;
    matchAll(text, doneRe, 0).slice(0, 1).forEach(function (m) {
      b.add('goal', 'confirmed', 'Definition of done: ' + m.text, m, { sub: 'done', note: 'A finish line is stated.' });
    });

    /* Vague wording (Unclear). */
    VAGUE.forEach(function (v) {
      var seen = {};
      matchAll(text, new RegExp('\\b(?:' + v.p + ')(?![\\w-])', 'i'), 0).forEach(function (m) {
        var k = norm(m.text);
        if (seen[k]) return;
        seen[k] = 1;
        b.add('vague', 'unclear', norm(m.text), m, { topic: v.topic, why: v.why, note: v.why });
      });
    });
    // "like Airbnb": a reference with no stated parts to copy
    matchAll(text, /\b(?:[Ll]ike|[Ss]imilar to|[Ss]ame as|[Ii]nspired by|[Ll]ooks? like|[Cc]opy of)\s+(?:the\s+)?[A-Z][\w.&'-]*(?:\s+[A-Z][\w.&'-]*){0,2}/, 0).forEach(function (m) {
      b.add('vague', 'unclear', m.text, m, { topic: 'reference', why: 'A reference with no stated parts to copy.', note: 'A reference with no stated parts to copy.' });
    });
    // "budget" mentioned with no figure
    var hasBudgetVague = b.items.some(function (i) { return i.topic === 'budget'; });
    var hasMoney = b.items.some(function (i) { return i.sub === 'budget'; });
    if (!hasMoney && !hasBudgetVague) {
      matchAll(text, /\bbudget\b/i, 0).slice(0, 1).forEach(function (m) {
        b.add('vague', 'unclear', 'budget', m, { topic: 'budget', why: 'Mentioned without a figure.', note: 'Mentioned without a figure.' });
      });
    }

    // "an app" is clear enough once iOS or Android is named elsewhere
    var named = b.items.some(function (i) { return i.sub === 'platform' && /^Platform: (?:iOS|Android)$/.test(i.label); });
    if (named) {
      b.items.forEach(function (i) {
        if (i.kind === 'deliverable' && i.generic && i.label === 'App') {
          i.generic = false; i.status = 'confirmed'; i.label = 'Mobile app';
          i.note = 'Platform is named elsewhere in the request.';
        }
      });
    }

    var items = dropContained(b.items);
    items.sort(function (x, y) { return (x.start - y.start) || (x.end - y.end); });
    return { items: items, ctx: ctx, sentences: sents };
  }

  /* ------------------------------------------------------------------ */
  /* Decisions: what a complete brief needs, and whether the request    */
  /* settles it                                                          */
  /* ------------------------------------------------------------------ */

  var WEB = ['web'], APPS = ['app'];
  function hasType(ctx, types) {
    if (types === null) return true;
    return types.some(function (t) { return ctx.types[t]; });
  }

  function evaluate(items, ctx, text) {
    function ofKind(k) { return items.filter(function (i) { return i.kind === k; }); }
    function sub(s) { return items.filter(function (i) { return i.sub === s; }); }
    function topic(t) { return items.filter(function (i) { return i.topic === t; }); }
    var anyType = Object.keys(ctx.types).length > 0;
    var delivs = ofKind('deliverable');
    var feats = ofKind('feature');
    var dates = ofKind('date');
    var resp = ofKind('responsibility');
    var decisions = [];

    function D(key, short, weight, impact, applies, status, evidence, extra) {
      var d = { key: key, short: short, weight: weight, impact: impact, applies: applies, status: status, evidence: evidence || [] };
      if (extra) for (var k in extra) d[k] = extra[k];
      decisions.push(d);
      return d;
    }
    var ids = function (arr) { return arr.map(function (i) { return i.id; }); };

    // What to deliver
    var gen = delivs.filter(function (d) { return d.generic; });
    var solid = delivs.filter(function (d) { return !d.generic; });
    D('deliverable', 'What to deliver', 10, 'Nothing can be scoped until this is known.', true,
      solid.length ? 'confirmed' : (gen.length ? 'unclear' : 'missing'), ids(delivs));

    // Pages / screens
    var pagesC = sub('pages');
    var scopeV = topic('scope');
    D('pages', 'Pages or screens', 8, 'Sets how much design and build work there is.', anyType && hasType(ctx, ['web', 'app']),
      pagesC.length ? 'confirmed' : (scopeV.length ? 'unclear' : 'missing'), ids(pagesC.concat(pagesC.length ? [] : scopeV)));

    // Features
    var openEnded = scopeV.filter(function (v) { return /^(?:etc|and so on|and more|and stuff|things like|lots of|a lot of|a bunch of|whatever|anything|everything|a few|a couple|a couple of|several|many|multiple|various|numerous|some)/.test(v.label); });
    var fstat = !feats.length ? 'missing' : (feats.length >= 3 && !openEnded.length ? 'confirmed' : 'unclear');
    D('features', 'Complete feature list', 9, 'Drives effort and price more than anything else.', (anyType && hasType(ctx, ['web', 'app', 'software'])) || openEnded.length > 0,
      fstat, ids(feats.concat(fstat === 'confirmed' ? [] : openEnded)), { count: feats.length, openEnded: openEnded });

    // Content owner
    var ownerResp = resp.filter(function (r) { return r.who === 'client' || r.who === 'builder'; });
    var gapResp = resp.filter(function (r) { return r.who === 'gap'; });
    var contentMention = matchAll(text, /\b(?:content|copy|images?|photos?|logo|videos?|graphics|branding|product descriptions?)\b/i, 0).slice(0, 1);
    D('content', 'Content owner (text, images, logo)', 7, 'Late content is the most common cause of delay.', anyType && hasType(ctx, ['web', 'design', 'content', 'app']),
      ownerResp.length ? 'confirmed' : (gapResp.length ? 'unclear' : 'missing'), ids(ownerResp.length ? ownerResp : gapResp),
      { mention: contentMention[0] || null });

    // Design references
    var designIn = sub('design');
    var designV = topic('design').concat(topic('reference'));
    D('design', 'Brand and design examples', 6, 'Decides how much design iteration to expect.', (anyType && hasType(ctx, ['web', 'app', 'design'])) || designV.length > 0,
      designIn.length && !topic('reference').length ? 'confirmed' : (designV.length || designIn.length ? 'unclear' : 'missing'), ids(designIn.concat(designV)));

    // Audience
    var aud = ofKind('audience');
    var useV = topic('usability');
    D('audience', 'Audience', 6, 'Shapes the design and which features matter.', true,
      aud.length && !useV.length ? 'confirmed' : (aud.length || useV.length ? 'unclear' : 'missing'), ids(aud.concat(useV)));

    // Deadline
    var dConf = dates.filter(function (d) { return d.status === 'confirmed'; });
    var dUnc = dates.filter(function (d) { return d.status === 'unclear'; });
    var tV = topic('timeline');
    D('deadline', 'Deadline', 9, 'Sets the schedule and whether the work fits.', true,
      dConf.length ? 'confirmed' : (dUnc.length || tV.length ? 'unclear' : 'missing'), ids(dConf.length ? dConf : dUnc.concat(tV)));

    // Budget
    var bConf = sub('budget');
    var bV = topic('budget');
    D('budget', 'Budget', 8, 'Decides what can be built.', true,
      bConf.length ? 'confirmed' : (bV.length ? 'unclear' : 'missing'), ids(bConf.length ? bConf : bV));

    // Goal and definition of done
    var goal = sub('goal');
    var hasDone = goal.some(function (g) { return g.sub === 'done'; });
    var hasGoal = goal.some(function (g) { return g.sub === 'goal'; });
    D('goal', 'Goal and definition of done', 8, 'Defines when the work counts as finished and accepted.', true,
      hasDone ? 'confirmed' : (hasGoal ? 'unclear' : 'missing'), ids(goal), { hasGoal: hasGoal, hasDone: hasDone });

    // Technology / platform
    var tech = sub('tech').concat(sub('platform'));
    var appNeedsPlatform = ctx.types.app && !sub('platform').length && !tech.length;
    D('tech', 'Technology or platform', 6, 'Affects cost, hosting and who can maintain it.', anyType && hasType(ctx, ['web', 'app', 'software']),
      tech.length ? (ctx.types.app && !sub('platform').length && !delivs.some(function (d) { return /iOS|Android|web/i.test(d.label); }) ? 'unclear' : 'confirmed') : (appNeedsPlatform ? 'missing' : 'missing'), ids(tech));

    // Hosting
    var host = sub('hosting');
    D('hosting', 'Domain and hosting', 4, 'Decides who sets up and pays for the live site.', anyType && hasType(ctx, ['web']),
      host.length ? 'confirmed' : 'missing', ids(host));

    // Existing assets
    var url = sub('url');
    D('existing', 'Access to the current version', 6, 'Cannot update or migrate something nobody can open.', ctx.existing,
      url.length ? 'confirmed' : 'missing', ids(url));

    // Revisions
    var rev = sub('revisions');
    D('revisions', 'Rounds of revisions', 4, 'Prevents unpaid rework later.', true, rev.length ? 'confirmed' : 'missing', ids(rev));

    // Support
    var sup = sub('support');
    D('support', 'Support after launch', 3, 'Sets who fixes problems after handover.', anyType && hasType(ctx, ['web', 'app', 'software']),
      sup.length ? 'confirmed' : 'missing', ids(sup));

    // Extra gaps that come from unclear wording
    var hedge = topic('hedge');
    if (hedge.length) D('priority', 'Must-have or optional', 6, 'Separates launch scope from wishes.', true, 'unclear', ids(hedge));
    var qual = topic('quality');
    if (qual.length) D('quality', 'What "' + qual[0].label + '" means in numbers', 5, 'Quality claims cannot be tested until they are measurable.', true, 'unclear', ids(qual));
    var ai = topic('ai');
    if (ai.length) D('ai', 'What the AI should do', 7, 'AI is a big cost and risk driver.', true, 'unclear', ids(ai));
    var integ = topic('integration');
    if (integ.length) D('integration', 'Systems to integrate with', 7, 'Integrations are hard to size and often fail late.', true, 'unclear', ids(integ));

    return decisions.filter(function (d) { return d.applies; });
  }

  /* ------------------------------------------------------------------ */
  /* Client questions                                                    */
  /* ------------------------------------------------------------------ */

  function quotesOf(items, ids) {
    var set = {};
    ids.forEach(function (i) { set[i] = 1; });
    return uniq(items.filter(function (i) { return set[i.id] && i.quote; }).map(function (i) { return i.quote; }));
  }

  function questionFor(d, items, ctx) {
    var qs = quotesOf(items, d.evidence).map(q);
    var first = qs[0];
    var L = qs.length ? list(qs) : '';
    var ref = items.filter(function (i) { return i.topic === 'reference'; })[0];
    switch (d.key) {
      case 'deliverable':
        if (d.status === 'unclear') {
          var g = items.filter(function (i) { return i.kind === 'deliverable' && i.generic; })[0];
          return /app/i.test(g.label)
            ? 'You mentioned ' + q(g.quote) + '. Is that a website, a mobile app (iOS, Android or both), or something else?'
            : 'You mentioned ' + q(g.quote) + '. Can you describe what it should do and who will use it?';
        }
        return 'What exactly would you like me to make? For example a website, a mobile app, a logo or something else.';
      case 'pages':
        if (d.status === 'unclear') return 'You described it as ' + L + '. How many pages or screens does that mean, and which ones?';
        return ctx.types.app && !ctx.types.web
          ? 'Roughly how many screens do you expect, and which ones? For example Sign in, Home, Booking and Profile.'
          : 'Roughly how many pages do you expect, and which ones? For example Home, About, Services and Contact.';
      case 'features':
        if (d.openEnded && d.openEnded.length) return 'You wrote ' + list(uniq(d.openEnded.map(function (o) { return q(o.quote); }))) + '. What exactly should be included at launch? Please list the features.';
        if (d.status === 'missing') return 'What should people be able to do on it? Please list the must-have features for launch.';
        return 'You listed ' + d.count + (d.count === 1 ? ' feature' : ' features') + ' (' + list(items.filter(function (i) { return i.kind === 'feature'; }).map(function (i) { return i.label.toLowerCase(); })) + '). Is that the complete list for launch, or should anything else be included?';
      case 'content':
        if (d.status === 'unclear') return 'You said you do not have some of the material. Should I write or source it, and what should it cover?';
        return 'Who will provide the text, images and logo? If you do not have them yet, should I write or source them?';
      case 'design':
        if (d.status === 'unclear') {
          var dq = uniq(items.filter(function (i) { return i.topic === 'design'; }).map(function (i) { return q(i.quote); }));
          var base = dq.length ? 'You described the style as ' + list(dq) + '. ' : '';
          if (ref) return (base || '') + 'You mentioned ' + q(ref.quote) + ' as a reference. Which parts of it should this copy, and which should be different? Links to two or three examples you like also help.';
          return base + 'Could you share two or three examples you like (links are ideal), or your brand guidelines?';
        }
        return 'Do you have brand colours, a logo or a few websites you like that I should follow?';
      case 'audience':
        var uq = uniq(items.filter(function (i) { return i.topic === 'usability'; }).map(function (i) { return q(i.quote); }));
        if (uq.length) return 'You said it should be ' + list(uq) + '. Who exactly are the users, and what is the main task that must be easy for them?';
        return 'Who will use this (customers, staff, the public), and what is the main thing they need to do?';
      case 'deadline':
        if (d.status === 'unclear') return 'You said ' + L + '. Which exact date do you need it by, and is a launch, event or campaign behind it?';
        return 'When do you need this to be live? Is there a fixed date (a launch, event or campaign) behind it?';
      case 'budget':
        return d.status === 'unclear'
          ? 'You said ' + L + '. What is the actual budget or range you can work with?'
          : 'What budget do you have in mind for this project?';
      case 'goal':
        return d.status === 'unclear'
          ? 'You described the goal, but how will we know the work is finished and accepted? For example a list of pages that must be live, or a number of orders it must handle.'
          : 'What is the main goal, and how will we know it has worked? For example more enquiries, online sales or fewer manual tasks.';
      case 'tech':
        return d.status === 'unclear'
          ? 'Should the app run on iOS, Android or both, or as a web app?'
          : 'Do you have a technology or platform preference (for example WordPress, Shopify or React), or is that up to me?';
      case 'hosting': return 'Do you already have a domain and hosting, or should I arrange them?';
      case 'existing': return 'Can you share the link and admin access to the current version so I can see what exists?';
      case 'revisions': return 'How many rounds of changes are included, and who gives the final approval?';
      case 'support': return 'Do you need support or maintenance after launch, and for how long?';
      case 'priority': return 'You used ' + L + '. Which items are must-haves for launch, and which are optional?';
      case 'quality': return 'You described it as ' + L + '. What does that mean in practice, for example number of users, uptime or security needs?';
      case 'ai': return 'You mentioned ' + first + '. What should it do exactly, what information does it use, and what should it return?';
      case 'integration': return 'You mentioned ' + first + '. Which systems should it connect to, and what information should move between them?';
    }
    return 'Can you clarify: ' + d.short.toLowerCase() + '?';
  }

  function buildQuestions(decisions, items, ctx) {
    var out = [];
    var n = 0;
    decisions.forEach(function (d) {
      if (d.status === 'confirmed') return;
      out.push({
        id: 'q' + (++n), key: d.key, status: d.status, weight: d.weight,
        text: questionFor(d, items, ctx), why: d.impact, quotes: quotesOf(items, d.evidence)
      });
    });
    // Follow-ups: a feature is asked for, but its details are not given.
    items.filter(function (i) { return i.kind === 'feature' && i.ask; }).forEach(function (f) {
      out.push({ id: 'q' + (++n), key: 'feature:' + f.label, status: 'unclear', weight: 5, text: f.ask, why: 'Asked for as ' + q(f.quote) + ' but the details are not stated.', quotes: [f.quote] });
    });
    out.sort(function (a, b) { return b.weight - a.weight; });
    out.forEach(function (x) { x.priority = x.weight >= 8 ? 'high' : x.weight >= 5 ? 'medium' : 'low'; });
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Brief and checklist: built only from Confirmed items               */
  /* ------------------------------------------------------------------ */

  function line(label, quote) { return '- ' + label + (quote ? ' (' + q(quote) + ')' : ''); }
  function tbc(text) { return '- ' + text + ': ' + TBC; }
  function tbcNote(prefix, note) { return prefix + ': ' + TBC + ' (' + note + ')'; }

  function buildBrief(text, items, decisions, ctx, sents) {
    var by = function (k) { return items.filter(function (i) { return i.kind === k; }); };
    var sub = function (s) { return items.filter(function (i) { return i.sub === s; }); };
    var dec = {};
    decisions.forEach(function (d) { dec[d.key] = d; });
    var applies = function (k) { return !!dec[k]; };
    var settled = function (k) { return dec[k] && dec[k].status === 'confirmed'; };
    var sections = [];
    function S(id, title, lines) {
      var body = lines.join('\n');
      var n = lines.length;
      var t = lines.filter(function (l) { return l.indexOf(TBC) >= 0; }).length;
      sections.push({ id: id, title: title, body: body, status: t === 0 ? 'confirmed' : (t === n ? 'tbc' : 'partial') });
    }

    var first = sents.length ? sents[0].text.trim() : '';
    if (first.length > 220) first = first.slice(0, 217).replace(/\s+\S*$/, '') + '...';
    var delivs = by('deliverable');
    var solid = delivs.filter(function (d) { return !d.generic; });
    S('summary', 'Summary', [
      '- Client request: ' + q(first),
      solid.length ? '- Requested: ' + list(solid.map(function (d) { return d.label; })) : '- Requested: ' + TBC,
      '- Anything not confirmed in the request is marked ' + TBC + ' until the client answers.'
    ]);

    var dl = [];
    delivs.forEach(function (d) { dl.push(d.generic ? tbcNote('- ' + d.label + ' ' + q(d.quote), 'which kind') : line(d.label + (d.existing ? ' (update or redesign of an existing one)' : ''), d.quote)); });
    if (!delivs.length) dl.push(tbc('What should be delivered'));
    S('deliverables', 'Deliverables', dl);

    if (applies('features')) {
      var fl = by('feature').map(function (f) { return line(f.label, f.quote); });
      if (!settled('features')) fl.push(tbc('Complete feature list for launch'));
      S('features', 'Features', fl);
    }

    var sc = [];
    var pg = sub('pages')[0];
    if (applies('pages')) sc.push(pg ? line(pg.label, pg.quote) : tbc('Pages or screens'));
    var tch = sub('tech').concat(sub('platform'));
    tch.forEach(function (t) { sc.push(line(t.label, t.quote)); });
    if (applies('tech') && !settled('tech') && !tch.length) sc.push(tbc('Technology or platform'));
    else if (applies('tech') && dec.tech.status === 'unclear') sc.push(tbc('Which platforms (iOS, Android, web)'));
    var rs = sub('responsive')[0]; if (rs) sc.push(line(rs.label, rs.quote));
    var cp = sub('compliance')[0]; if (cp) sc.push(line(cp.label, cp.quote));
    var bg = sub('budget')[0];
    sc.push(bg ? line(bg.label, bg.quote) : tbc('Budget'));
    var hs = sub('hosting')[0];
    if (applies('hosting')) sc.push(hs ? tbcNote(line(hs.label, hs.quote), 'who arranges it') : tbc('Domain and hosting'));
    var rv = sub('revisions')[0];
    sc.push(rv ? tbcNote(line(rv.label, rv.quote), 'how many rounds') : tbc('Rounds of revisions'));
    var sp = sub('support')[0];
    if (applies('support')) sc.push(sp ? tbcNote(line(sp.label, sp.quote), 'terms') : tbc('Support after launch'));
    var ur = sub('url')[0]; if (ur) sc.push(line(ur.label, ur.quote));
    if (applies('existing') && !ur) sc.push(tbc('Link and access to the current version'));
    S('scope', 'Scope and constraints', sc);

    var tl = [];
    by('date').forEach(function (d) {
      if (d.status !== 'confirmed') tl.push(tbcNote('- Timing ' + q(d.quote), 'exact date'));
      else if (d.cls === 'duration') tl.push(tbcNote(line(d.label, d.quote), 'start date'));
      else tl.push(line(d.label, d.quote));
    });
    if (!by('date').length) tl.push(tbc('Deadline'));
    S('timeline', 'Timeline', tl);

    var rl = [];
    by('responsibility').forEach(function (r) {
      rl.push(r.who === 'gap' ? tbcNote(line(r.label, r.quote), 'who creates it') : line(r.label, r.quote));
    });
    if (applies('content') && !settled('content') && !by('responsibility').length) rl.push(tbc('Who provides text, images and logo'));
    else if (applies('content') && !settled('content')) rl.push(tbc('Who provides the remaining material'));
    if (!rl.length) rl.push(tbc('Who does what'));
    S('responsibilities', 'Responsibilities', rl);

    var al = [];
    var au = by('audience')[0];
    al.push(au ? line(au.label, au.quote) : tbc('Audience'));
    var gl = sub('goal');
    var g1 = gl.filter(function (g) { return g.sub === 'goal'; })[0];
    var g2 = gl.filter(function (g) { return g.sub === 'done'; })[0];
    al.push(g1 ? line(g1.label, g1.quote) : tbc('Goal'));
    al.push(g2 ? line(g2.label, g2.quote) : tbc('Definition of done'));
    S('audience', 'Audience, goal and definition of done', al);

    if (applies('design')) {
      var sl = [];
      sub('design').forEach(function (d) { sl.push(line(d.label, d.quote)); });
      var dv = items.filter(function (i) { return i.topic === 'design'; });
      var rf = items.filter(function (i) { return i.topic === 'reference'; });
      if (dv.length) sl.push(tbcNote('- Described only as ' + list(dv.map(function (i) { return q(i.quote); })), 'examples or brand guide'));
      rf.forEach(function (r) { sl.push(tbcNote('- Reference ' + q(r.quote), 'which parts to follow')); });
      if (!sl.length) sl.push(tbc('Brand colours, logo and examples'));
      S('style', 'Style and references', sl);
    }

    var vg = items.filter(function (i) { return i.kind === 'vague'; });
    if (vg.length) {
      S('wording', 'Wording to clarify', vg.map(function (v) { return '- ' + q(v.quote) + ': ' + v.why; }));
    }
    return sections;
  }

  function buildChecklist(items, decisions) {
    var out = [];
    var n = 0;
    function add(text, status, group, src) { out.push({ id: 'c' + (++n), text: text, status: status, group: group, done: false, source: src || null }); }
    items.filter(function (i) { return i.kind === 'deliverable' && !i.generic; }).forEach(function (i) { add('Deliver: ' + i.label, 'confirmed', 'Confirmed in the request', i.id); });
    items.filter(function (i) { return i.kind === 'feature'; }).forEach(function (i) { add('Build: ' + i.label, 'confirmed', 'Confirmed in the request', i.id); });
    items.filter(function (i) { return i.kind === 'constraint' && ['tech', 'platform', 'responsive', 'compliance', 'pages'].indexOf(i.sub) >= 0; }).forEach(function (i) { add('Meet: ' + i.label.replace(/^(?:Technology|Platform|Size): /, ''), 'confirmed', 'Confirmed in the request', i.id); });
    items.filter(function (i) { return i.kind === 'date' && i.status === 'confirmed'; }).forEach(function (i) { add('Deadline: ' + i.label.replace(/^Timing: /, ''), 'confirmed', 'Confirmed in the request', i.id); });
    items.filter(function (i) { return i.kind === 'constraint' && i.sub === 'budget'; }).forEach(function (i) { add(i.label, 'confirmed', 'Confirmed in the request', i.id); });
    decisions.filter(function (d) { return d.status !== 'confirmed'; }).sort(function (a, b) { return b.weight - a.weight; }).forEach(function (d) {
      add(d.short + ': ' + TBC, d.status, 'To be confirmed with the client', d.key);
    });
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                          */
  /* ------------------------------------------------------------------ */

  function analyze(raw) {
    var text = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n');
    var truncated = false;
    if (text.length > MAX_CHARS) { text = text.slice(0, MAX_CHARS); truncated = true; }
    if (!text.trim()) {
      return { text: text, empty: true, items: [], decisions: [], questions: [], brief: [], checklist: [], cards: [], stats: { confirmed: 0, unclear: 0, missing: 0 }, demoted: 0, truncated: truncated };
    }
    var ex = extract(text);
    var items = ex.items;
    var demoted = verifyItems(items, text);
    items = items.filter(function (i) { return !i.demoted; });
    var decisions = evaluate(items, ex.ctx, text);
    var questions = buildQuestions(decisions, items, ex.ctx);
    var brief = buildBrief(text, items, decisions, ex.ctx, ex.sentences);
    var checklist = buildChecklist(items, decisions);

    // Review cards: every item, plus decisions that no item represents.
    var cards = items.map(function (i) {
      return { id: i.id, kind: i.kind, status: i.status, label: i.label, quote: i.quote, note: i.note || '', itemId: i.id };
    });
    decisions.forEach(function (d) {
      if (d.status === 'missing') {
        cards.push({ id: 'd:' + d.key, kind: 'decision', status: 'missing', label: d.short, quote: null, note: 'Not mentioned in the request. ' + d.impact, itemId: null });
      } else if (d.status === 'unclear' && !d.evidence.length) {
        cards.push({ id: 'd:' + d.key, kind: 'decision', status: 'unclear', label: d.short, quote: null, note: d.impact, itemId: null });
      } else if (d.status === 'unclear' && d.key === 'features' && d.count) {
        cards.push({ id: 'd:' + d.key, kind: 'decision', status: 'unclear', label: 'Feature list may be incomplete', quote: null, note: 'Only ' + d.count + (d.count === 1 ? ' feature is' : ' features are') + ' stated. ' + d.impact, itemId: null });
      }
    });
    var stats = { confirmed: 0, unclear: 0, missing: 0 };
    cards.forEach(function (c) { stats[c.status]++; });

    return { text: text, empty: false, items: items, decisions: decisions, questions: questions, brief: brief, checklist: checklist, cards: cards, stats: stats, demoted: demoted, truncated: truncated, ctx: ex.ctx };
  }

  function briefToMarkdown(sections, title) {
    var out = ['# ' + (title || 'Project brief'), ''];
    sections.forEach(function (s) {
      out.push('## ' + s.title, '', s.body.trim(), '');
    });
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }

  function checklistToMarkdown(list_) {
    var out = ['# Deliverables checklist', ''];
    var group = null;
    list_.forEach(function (c) {
      if (c.group !== group) { group = c.group; out.push('', '## ' + group, ''); }
      out.push('- [' + (c.done ? 'x' : ' ') + '] ' + c.text);
    });
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }

  function questionsToMessage(qs) {
    var out = ['Hi,', '', 'Thanks for your request. Before I start, could you confirm a few things?', ''];
    qs.forEach(function (x, i) { out.push((i + 1) + '. ' + x.text.trim()); });
    out.push('', 'Thanks!');
    return out.join('\n');
  }

  var SAMPLES = [
    { id: 'bakery', title: 'Bakery website', text: 'Build a modern website quickly for my bakery. It should look clean and professional, with an online ordering page, a contact form and an Instagram feed. I need it by next month and my budget is not very high. Something like the Blue Bottle Coffee site.' },
    { id: 'gym', title: 'Gym app', text: 'Hi, we run a small gym and want an app for our members. Members should be able to book classes, pay monthly fees and get reminders. It needs to be user-friendly and secure. We have our logo and photos ready. Launch before 15 March. Budget around \u20b980,000. iOS and Android.' },
    { id: 'vague', title: 'Very vague', text: 'Need something for my business online ASAP. Make it cool, like Airbnb but simpler, with AI and lots of features etc. Not sure about budget, maybe cheap.' }
  ];

  return {
    version: '0.3.0',
    TBC: TBC,
    analyze: analyze,
    verifyItems: verifyItems,
    briefToMarkdown: briefToMarkdown,
    checklistToMarkdown: checklistToMarkdown,
    questionsToMessage: questionsToMessage,
    SAMPLES: SAMPLES,
    _internal: { matchAll: matchAll, sentencesOf: sentencesOf }
  };
}));
