/* BriefReady client reply loop (improvement 2).
 *
 * The freelancer pastes the client's answer. This module matches it to the
 * open questions and fills a "To be confirmed" field only when a sentence of
 * the reply really answers it. Every filled field keeps a quote taken from
 * the reply. Replies that do not answer anything ("thanks, will get back to
 * you in 3 days") resolve nothing.
 *
 * Everything here is pure: it takes data and returns data. The app owns state.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'));
  else root.BRReplies = factory(root.BriefReady);
}(typeof self !== 'undefined' ? self : this, function (B) {
  'use strict';

  var TBC = B.TBC;
  var MAX_REPLY = 10000;

  var DEFER_RE = /\b(?:get back to you|let you know|will (?:revert|check|confirm|discuss|ask|find out|think|decide later)|i(?:'ll| will) (?:check|confirm|discuss|ask|find out|think|revert|come back|reply|respond|send)|need to (?:check|discuss|ask|think|confirm|talk)|discuss(?:ing)? (?:it |this |that )?with|talk(?:ing)? to my|check with my|not (?:sure|decided|certain)|don'?t know(?: yet)?|no idea|haven'?t (?:decided|thought)|tbd|to be decided|to be confirmed|still (?:deciding|thinking|working)|decide later|maybe later|come back to (?:you|this) |later this week|next week i|will update you|(?:reply|respond|answer) (?:to you )?(?:soon|later|by|in|tomorrow)|revert (?:to you )?(?:soon|later|by|in|tomorrow)|in touch|which (?:option )?do you (?:recommend|suggest|think)|what do you (?:recommend|suggest|think)|what would you (?:recommend|suggest))/i;
  var DELEG_RE = /\b(?:up to you|your call|you (?:decide|choose|pick)|i(?:'ll| will)? (?:leave|trust) (?:it|that|this) (?:to|with) you|whatever you (?:think|prefer|recommend|suggest|like)|you (?:can|may) (?:decide|choose)|i don'?t mind|no preference|anything works|surprise me|you know best|your choice|as you see fit|use your judg(?:e)?ment|(?:i'?m|we'?re) (?:open|flexible)(?: to| on| about| with)?)\b/i;
  var COMPLETE_RE = /\b(?:that'?s (?:all|everything|it|the (?:full |complete )?list)|that is (?:all|everything|the (?:full |complete )?list)|nothing else|no other(?: features?)?|nothing more|those are (?:all|the only)|(?:the )?list is complete|just (?:these|those|that)\b|no(?:thing)? (?:more|additional))/i;
  var DEADLINE_CTX = /\b(?:need|needs|needed|want|deadline|launch|launching|live|ready|by|before|due|deliver|delivered|finish|finished|complete|completed|open|opening|event|wedding|go live|start|starts|until|latest)\b/i;

  var TOPIC = {
    budget: /\b(?:budget|price|cost|pay|paying|spend|afford|fee|fees)\b/i,
    deadline: /\b(?:deadline|date|when|launch|timeline|timing|time frame|timeframe|live|ready)\b/i,
    pages: /\b(?:pages?|screens?|sections?|menu)\b/i,
    features: /\b(?:features?|functionality|functions?|list|include|included)\b/i,
    content: /\b(?:content|text|copy|images?|photos?|logo|material|writing|videos?)\b/i,
    design: /\b(?:design|style|look|colou?rs?|brand|theme|layout|examples?|reference|references|inspiration|fonts?)\b/i,
    audience: /\b(?:audience|users?|customers?|who will use|visitors|members|clients?)\b/i,
    goal: /\b(?:goal|success|objective|purpose|measure|accept(?:ed|ance)?|finished|done)\b/i,
    tech: /\b(?:tech|technology|platform|stack|ios|android|wordpress|shopify|framework|language|builder|web app|mobile)\b/i,
    hosting: /\b(?:domain|hosting|host|server)\b/i,
    existing: /\b(?:existing|current|link|access|old (?:site|website|app)|admin|login)\b/i,
    revisions: /\b(?:revisions?|rounds?|changes|approval|approve|sign[- ]?off)\b/i,
    support: /\b(?:support|maintenance|after launch|updates)\b/i
  };
  var DELEGABLE = { design: 1, tech: 1, hosting: 1, content: 1, pages: 1, support: 1, revisions: 1, priority: 1, quality: 1 };
  var LABEL = { budget: 'Budget', deadline: 'Deadline', pages: 'Pages or screens', features: 'Feature list', content: 'Content', design: 'Design', audience: 'Audience', goal: 'Goal', tech: 'Technology', hosting: 'Domain and hosting', existing: 'Current version', revisions: 'Rounds of revisions', support: 'Support after launch', deliverable: 'Deliverable' };

  // Which To-be-confirmed lines of the brief each answer may replace.
  var FILL = {
    budget: { sec: 'scope', m: ['- Budget:'] },
    deadline: { sec: 'timeline', m: ['- Deadline:', '- Timing \u201c'] },
    pages: { sec: 'scope', m: ['- Pages or screens:'] },
    tech: { sec: 'scope', m: ['- Technology or platform:', '- Which platforms'] },
    hosting: { sec: 'scope', m: ['- Domain and hosting:', 'osting'] },
    revisions: { sec: 'scope', m: ['- Rounds of revisions:', 'evision'] },
    support: { sec: 'scope', m: ['- Support after launch:', 'upport'] },
    existing: { sec: 'scope', m: ['- Link and access to the current version:'] },
    content: { sec: 'responsibilities', m: ['Who provides text, images and logo', 'Who provides the remaining material', '(who creates it)', '- Who does what:'] },
    audience: { sec: 'audience', m: ['- Audience:'] },
    goal: { sec: 'audience', m: ['- Goal:'] },
    design: { sec: 'style', m: ['- Brand colours, logo and examples:', '(examples or brand guide)', '(which parts to follow)'] },
    features: { sec: 'features', m: ['- Complete feature list for launch:'] },
    deliverable: { sec: 'deliverables', m: ['- What should be delivered:'] }
  };

  function sentences(text, base) {
    return B._internal.sentencesOf(text).map(function (s) {
      var lead = s.text.length - s.text.replace(/^\s+/, '').length;
      var t = s.text.trim();
      return { text: t, start: base + s.start + lead, end: base + s.start + lead + t.length };
    });
  }

  function segmentsOf(text, nQuestions) {
    var re = /(?:^|\n)[ \t]*(?:q\.?\s*)?(\d{1,2})[.):][ \t]+/gi;
    var marks = [], m;
    while ((m = re.exec(text))) marks.push({ num: parseInt(m[1], 10), at: m.index, body: re.lastIndex });
    var ok = marks.length >= 1 && marks[0].num <= 2;
    for (var i = 1; ok && i < marks.length; i++) if (marks[i].num <= marks[i - 1].num) ok = false;
    if (ok && marks.length === 1 && nQuestions > 1 && text.slice(0, marks[0].at).trim().split(/\s+/).length > 12) ok = false;
    if (!ok) return [{ num: null, start: 0, end: text.length, text: text }];
    var segs = [];
    var pre = text.slice(0, marks[0].at);
    if (pre.trim()) segs.push({ num: null, start: 0, end: marks[0].at, text: pre });
    marks.forEach(function (k, idx) {
      var end = idx + 1 < marks.length ? marks[idx + 1].at : text.length;
      segs.push({ num: k.num, start: k.body, end: end, text: text.slice(k.body, end) });
    });
    return segs;
  }

  function words(s) { return (String(s).match(/[A-Za-z\u00c0-\u024f\u0900-\u097f]{2,}/g) || []).length; }
  function shortQuote(sentence, itemQuote) { return sentence.length <= 220 ? sentence : (itemQuote || sentence.slice(0, 217).replace(/\s+\S*$/, '')); }
  function keyWords(s) { return (String(s).toLowerCase().match(/[a-z]{5,}/g) || []).filter(function (w) { return ['about', 'should', 'would', 'which', 'there', 'their', 'these', 'those', 'could', 'other', 'please', 'features', 'feature', 'include', 'included'].indexOf(w) < 0; }); }

  /* ---------- the matcher ---------- */

  // openQs: the open questions, in the order they were sent: [{id,key,text,quotes,label?}]
  function analyseReply(replyRaw, openQs, opts) {
    opts = opts || {};
    var reply = String(replyRaw == null ? '' : replyRaw).replace(/\r\n?/g, '\n');
    var out = { text: reply, resolved: [], deferred: [], review: [], newFeatures: [], touchedConflicts: [], nothing: false, truncated: false, empty: false, segments: 0 };
    if (reply.length > MAX_REPLY) { reply = reply.slice(0, MAX_REPLY); out.text = reply; out.truncated = true; }
    if (!reply.trim()) { out.empty = true; out.nothing = true; return out; }
    openQs = openQs || [];
    var byKey = {}; openQs.forEach(function (x) { if (!byKey[x.key]) byKey[x.key] = x; });
    var byId = {}; openQs.forEach(function (x) { byId[x.id] = x; });
    var positional = opts.sent && opts.sent.length ? opts.sent : openQs;
    var resolvedKeys = {}, resolvedQ = {};
    var deferKeys = {};
    var known = {}; (opts.knownLabels || []).forEach(function (l) { known[String(l).toLowerCase()] = 1; });

    function resolve(key, q, value, quote, how, label) {
      if (key && resolvedKeys[key]) return;
      if (q && resolvedQ[q.id]) return;
      if (key) resolvedKeys[key] = 1;
      if (q) resolvedQ[q.id] = 1;
      out.resolved.push({ key: key, qid: q ? q.id : null, label: label || LABEL[key] || key, value: value, quote: quote, how: how });
    }
    function defer(key, q, quote, note) {
      var id = q ? q.id : key;
      if (deferKeys[id]) return;
      deferKeys[id] = 1;
      out.deferred.push({ key: key, qid: q ? q.id : null, label: LABEL[key] || (q && q.label) || key, quote: quote, note: note || 'Not sure yet' });
    }

    var segs = segmentsOf(reply, positional.length);
    out.segments = segs.length;
    segs.forEach(function (seg) {
      var cand = seg.num != null ? positional[seg.num - 1] || null : null;
      var target = cand && byId[cand.id] ? cand : null;
      var sents = sentences(seg.text, seg.start);
      var segAnswered = false, segSaid = false;
      sents.forEach(function (s) {
        var text = s.text;
        if (words(text) < 1) return;
        var topics = Object.keys(TOPIC).filter(function (k) { return TOPIC[k].test(text); });
        var topicOpen = topics.filter(function (k) { return byKey[k]; });
        var isDefer = DEFER_RE.test(text);
        var isDeleg = DELEG_RE.test(text);

        if (isDefer || isDeleg) {
          var keys = topicOpen.length ? topicOpen : (target ? [target.key] : []);
          if (!keys.length) return;
          keys.forEach(function (k) {
            var q = byKey[k] || target;
            if (isDeleg && !isDefer && DELEGABLE[k] && q && !resolvedQ[q.id]) { resolve(k, q, 'Left to you', text, 'delegated'); segAnswered = true; }
            else defer(k, q, text, isDeleg && !DELEGABLE[k] ? 'The client left this to you, but it needs their answer' : 'Not sure yet');
          });
          segSaid = true;
          return;
        }

        segSaid = segSaid || words(text) >= 3;
        var an = B.analyze(text);
        var before = out.resolved.length;
        var items = an.items || [];
        function ev(pred) { return items.filter(pred)[0] || null; }
        var strong = function (k) { return !!byKey[k] && !resolvedKeys[k]; };
        var bound = function (k) { return (target && target.key === k) || TOPIC[k].test(text); };
        var it;

        if (strong('budget') && (it = ev(function (i) { return i.sub === 'budget' && i.status === 'confirmed'; }))) {
          resolve('budget', byKey.budget, it.label.replace(/^Budget:\s*/i, ''), shortQuote(text, it.quote), 'extracted', 'Budget'); segAnswered = true;
        }
        if (strong('deadline') && DEADLINE_CTX.test(text) && (it = ev(function (i) { return i.kind === 'date' && i.status === 'confirmed'; }))) {
          resolve('deadline', byKey.deadline, it.label.replace(/^(?:Deadline|Timing):\s*/i, ''), shortQuote(text, it.quote), 'extracted', 'Deadline'); segAnswered = true;
        }
        if (strong('pages')) {
          it = ev(function (i) { return i.sub === 'pages'; });
          var lst = text.match(/\b(?:pages?|screens?|sections?|menu)\s*(?:are|will be|should be|include|includes|:)\s*([^.\n]+)/i);
          var names = lst ? lst[1].split(/\s*(?:,|&|\band\b|\+)\s*/).filter(function (x) { return x.trim().length > 1; }) : [];
          if (it) { resolve('pages', byKey.pages, it.label.replace(/^Size:\s*/i, ''), shortQuote(text, it.quote), 'extracted', 'Pages or screens'); segAnswered = true; }
          else if (names.length >= 2 && (bound('pages') || /home|about|contact/i.test(text))) { resolve('pages', byKey.pages, names.map(function (x) { return x.trim(); }).join(', '), shortQuote(text, lst[0]), 'extracted', 'Pages or screens'); segAnswered = true; }
          else if (/^\s*(?:home|about|contact|services?|menu|shop|blog)\b[^.]*,[^.]*(?:,| and )/i.test(text) && target && target.key === 'pages') { resolve('pages', byKey.pages, text.replace(/[.\s]+$/, ''), text, 'extracted', 'Pages or screens'); segAnswered = true; }
        }
        if (strong('tech') && (it = ev(function (i) { return (i.sub === 'tech' || i.sub === 'platform') && i.status === 'confirmed'; }))) {
          resolve('tech', byKey.tech, it.label.replace(/^(?:Technology|Platform):\s*/i, ''), shortQuote(text, it.quote), 'extracted', 'Technology'); segAnswered = true;
        }
        if (strong('revisions')) {
          var rv = text.match(/\b(\d+|one|two|three|four|five|unlimited)\s+(?:rounds?|revisions?|iterations?)\b|\bunlimited (?:revisions|changes)\b/i);
          if (rv) { resolve('revisions', byKey.revisions, rv[0], shortQuote(text, rv[0]), 'extracted', 'Rounds of revisions'); segAnswered = true; }
        }
        if (strong('support')) {
          var sp = text.match(/\bno (?:support|maintenance)(?: needed| required)?\b|\b(?:\d+|one|two|three|six|twelve)[- ](?:months?|weeks?|years?)(?: of)? (?:support|maintenance)\b|\b(?:monthly|ongoing|annual|yearly) (?:support|maintenance)\b|\b(?:support|maintenance) (?:plan|contract|package|for (?:\d+|one|two|three|six|twelve) (?:months?|years?))\b/i);
          if (sp) { resolve('support', byKey.support, sp[0], shortQuote(text, sp[0]), 'extracted', 'Support after launch'); segAnswered = true; }
        }
        if (strong('hosting') && (bound('hosting') || /\b(?:domain|hosting)\b/i.test(text))) {
          var hs = text.match(/\b(?:i|we)\s+(?:already\s+)?(?:have|own|bought|got)\b[^.!?\n]{0,30}\b(?:domain|hosting|host)\b[^.!?\n]{0,30}|\b(?:please\s+|can you\s+|you can\s+|you should\s+)?(?:arrange|buy|get|set up|handle|take care of|sort out)\b[^.!?\n]{0,30}\b(?:domain|hosting)\b[^.!?\n]{0,20}|\b(?:domain|hosting)\b[^.!?\n]{0,25}\b(?:is|are) (?:ready|sorted|done|with|on|at)\b[^.!?\n]{0,20}/i);
          if (hs) { resolve('hosting', byKey.hosting, hs[0].trim(), shortQuote(text, hs[0]), 'extracted', 'Domain and hosting'); segAnswered = true; }
        }
        if (strong('existing')) {
          var url = text.match(/\b(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|net|org|io|in|co|app|shop|store)\b(?:\/\S*)?/i);
          if (url && (bound('existing') || /site|website|app|page|link|admin/i.test(text))) { resolve('existing', byKey.existing, url[0].replace(/[.,;]+$/, ''), shortQuote(text, url[0]), 'extracted', 'Current version'); segAnswered = true; }
        }
        var hasFeat = items.some(function (i) { return i.kind === 'feature'; });
        if (strong('audience') && bound('audience') && (!hasFeat || (target && target.key === 'audience')) && (it = ev(function (i) { return i.kind === 'audience'; }))) {
          resolve('audience', byKey.audience, text.replace(/[.\s]+$/, ''), text, 'extracted', 'Audience'); segAnswered = true;
        }
        if (strong('goal') && bound('goal') && (it = ev(function (i) { return i.sub === 'goal' || i.sub === 'done'; }))) {
          resolve('goal', byKey.goal, text.replace(/[.\s]+$/, ''), text, 'extracted', 'Goal'); segAnswered = true;
        }
        if (strong('content') && bound('content') && (it = ev(function (i) { return i.kind === 'responsibility' && (i.who === 'client' || i.who === 'builder'); }))) {
          resolve('content', byKey.content, text.replace(/[.\s]+$/, ''), text, 'extracted', 'Content'); segAnswered = true;
        }
        if (strong('design') && (target && target.key === 'design' || TOPIC.design.test(text))) {
          var du = text.match(/\b(?:https?:\/\/|www\.)\S+/i) || text.match(/#[0-9a-f]{6}\b/i) || text.match(/\bbrand (?:guide|guidelines|book)\b/i) || text.match(/\b(?:our|my) (?:logo|brand colou?rs?)\b/i);
          if (du) { resolve('design', byKey.design, du[0].replace(/[.,;]+$/, ''), shortQuote(text, du[0]), 'extracted', 'Design'); segAnswered = true; }
        }
        if (strong('features') && COMPLETE_RE.test(text) && (target ? target.key === 'features' : true)) {
          resolve('features', byKey.features, 'List confirmed complete by the client', text, 'complete', 'Feature list'); segAnswered = true;
        }
        if (strong('deliverable') && (it = ev(function (i) { return i.kind === 'deliverable' && !i.generic; })) && (target ? target.key === 'deliverable' : bound('deliverable') || /\b(?:website|app|logo|site)\b/i.test(text))) {
          resolve('deliverable', byKey.deliverable, it.label, shortQuote(text, it.quote), 'extracted', 'Deliverable'); segAnswered = true;
        }
        // New features mentioned in the reply
        items.filter(function (i) { return i.kind === 'feature'; }).forEach(function (f) {
          var k = f.label.toLowerCase();
          if (known[k]) return;
          known[k] = 1;
          out.newFeatures.push({ label: f.label, quote: shortQuote(text, f.quote) });
          segAnswered = true;
        });
        // Feature follow-ups, AI and custom questions: the sentence must be about the same thing
        openQs.forEach(function (q) {
          if (resolvedQ[q.id]) return;
          var m = /^(?:feature|ai):/.test(q.key);
          if (!m) return;
          if (out.resolved.length > before && !(target && target.id === q.id)) return;
          var on = (target && target.id === q.id) || (function () {
            var kw = keyWords((q.quotes || []).join(' ') + ' ' + q.key.replace(/^(?:feature|ai):/, ''));
            var low = text.toLowerCase();
            return kw.some(function (w) { return low.indexOf(w) >= 0; });
          }());
          if (on && words(text) >= 4) { resolve(q.key, q, text.replace(/[.\s]+$/, ''), text, 'extracted', q.key.indexOf('feature:') === 0 ? q.key.slice(8) : 'Detail'); segAnswered = true; }
        });
        // Conflict questions: a real answer to the numbered question, or an answer about one of its dimensions
        openQs.forEach(function (q) {
          if (!/^conflict:/.test(q.key) || !q.conflictId) return;
          var hit = (target && target.id === q.id && words(text) >= 4) || (q.dims || []).some(function (d) { return out.resolved.some(function (r) { return r.key === d; }); });
          if (hit && !out.touchedConflicts.some(function (t) { return t.conflictId === q.conflictId; })) {
            out.touchedConflicts.push({ conflictId: q.conflictId, qid: q.id, quote: text });
            segAnswered = true;
          }
        });
      });
      // A numbered answer that matched nothing is shown for review, not guessed.
      if (target && !segAnswered && segSaid && !resolvedQ[target.id] && !deferKeys[target.id]) {
        out.review.push({ qid: target.id, key: target.key, label: LABEL[target.key] || target.label || target.key, quote: seg.text.trim().length <= 240 ? seg.text.trim() : sents[0] ? sents[0].text : seg.text.trim().slice(0, 200) });
      }
    });

    out.nothing = !out.resolved.length && !out.deferred.length && !out.review.length && !out.newFeatures.length && !out.touchedConflicts.length;
    return out;
  }

  /* ---------- applying a reply to the working brief and checklist ---------- */

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function q(s) { return '\u201c' + s + '\u201d'; }
  function sectionStatus(body) {
    var lines = body.split('\n').filter(function (l) { return l.trim(); });
    if (!lines.length) return 'tbc';
    var t = lines.filter(function (l) { return l.indexOf(TBC) >= 0; }).length;
    return t === 0 ? 'confirmed' : (t === lines.length ? 'tbc' : 'partial');
  }
  function ensureSection(sections, id, title) {
    var s = sections.filter(function (x) { return x.id === id; })[0];
    if (!s) { s = { id: id, title: title, body: '', status: 'tbc' }; sections.push(s); }
    return s;
  }
  function addLine(sec, line) { sec.body = sec.body.trim() ? sec.body.replace(/\s+$/, '') + '\n' + line : line; sec.status = sectionStatus(sec.body); }

  // Returns { sections, changes: [{ section, before, after }] }. Only lines that still read "To be confirmed" are replaced,
  // so text the user has edited is never overwritten.
  function applyToBrief(sections, analysis, replyNo) {
    var out = clone(sections), changes = [];
    var tag = 'client reply' + (replyNo ? ' ' + replyNo : '');
    analysis.resolved.forEach(function (r) {
      var f = FILL[r.key];
      var line = '- ' + r.label + ': ' + (r.how === 'delegated' ? 'left to you' : r.value) + ' (' + tag + ': ' + q(r.quote) + ')';
      if (!f) { // feature follow-ups, AI and custom questions
        var sec0 = ensureSection(out, 'replies', 'Client replies');
        addLine(sec0, line); changes.push({ section: sec0.title, before: '', after: line });
        return;
      }
      var sec = out.filter(function (x) { return x.id === f.sec; })[0];
      if (!sec) sec = ensureSection(out, 'replies', 'Client replies');
      var lines = sec.body.split('\n'), idx = -1;
      for (var i = 0; i < lines.length && idx < 0; i++) {
        if (lines[i].indexOf(TBC) < 0) continue;
        if (f.m.some(function (m) { return lines[i].indexOf(m) >= 0; })) idx = i;
      }
      if (idx >= 0) { changes.push({ section: sec.title, before: lines[idx], after: line }); lines[idx] = line; sec.body = lines.join('\n'); sec.status = sectionStatus(sec.body); }
      else { addLine(sec, line); changes.push({ section: sec.title, before: '', after: line }); }
    });
    analysis.newFeatures.forEach(function (f) {
      var sec = ensureSection(out, 'features', 'Features');
      var line = '- ' + f.label + ' (' + tag + ': ' + q(f.quote) + ')';
      var lines = sec.body.split('\n');
      var at = -1;
      lines.forEach(function (l, i) { if (l.indexOf(TBC) >= 0) at = at < 0 ? i : at; });
      if (at >= 0) lines.splice(at, 0, line); else lines.push(line);
      sec.body = lines.join('\n').replace(/^\n+/, ''); sec.status = sectionStatus(sec.body);
      changes.push({ section: sec.title, before: '', after: line });
    });
    analysis.deferred.forEach(function (d) {
      var sec = ensureSection(out, 'replies', 'Client replies');
      var line = '- ' + d.label + ': ' + d.note.toLowerCase() + ' (' + tag + ': ' + q(d.quote) + '): ' + TBC;
      addLine(sec, line); changes.push({ section: sec.title, before: '', after: line });
    });
    return { sections: out, changes: changes };
  }

  // Marks matching "To be confirmed" checklist rows as answered. Rows the user edited are left alone.
  function applyToChecklist(list, analysis) {
    var out = clone(list);
    analysis.resolved.forEach(function (r) {
      var row = out.filter(function (c) { return c.source === r.key && c.status !== 'confirmed' && c.text.indexOf(TBC) >= 0; })[0];
      if (!row) return;
      var head = row.text.split(': ')[0];
      row.text = head + ': ' + (r.how === 'delegated' ? 'left to you' : r.value) + ' (client reply)';
      row.status = 'confirmed'; row.group = 'Answered by the client';
    });
    analysis.newFeatures.forEach(function (f, i) {
      out.push({ id: 'cr' + Date.now().toString(36) + i, text: 'Build: ' + f.label, status: 'confirmed', group: 'Answered by the client', done: false, source: null });
    });
    return out;
  }

  /* ---------- history ---------- */

  function lineDiff(a, b) {
    var A = String(a).split('\n'), Bm = String(b).split('\n');
    var n = A.length, m = Bm.length;
    if (n * m > 250000) return [{ t: 'del', s: '(too long to compare line by line)' }];
    var L = [];
    for (var i = 0; i <= n; i++) { L.push(new Array(m + 1).fill(0)); }
    for (i = n - 1; i >= 0; i--) for (var j = m - 1; j >= 0; j--) L[i][j] = A[i] === Bm[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    var out = [], x = 0, y = 0;
    while (x < n && y < m) {
      if (A[x] === Bm[y]) { out.push({ t: 'same', s: A[x] }); x++; y++; }
      else if (L[x + 1][y] >= L[x][y + 1]) out.push({ t: 'del', s: A[x++] });
      else out.push({ t: 'add', s: Bm[y++] });
    }
    while (x < n) out.push({ t: 'del', s: A[x++] });
    while (y < m) out.push({ t: 'add', s: Bm[y++] });
    return out;
  }

  return { analyseReply: analyseReply, applyToBrief: applyToBrief, applyToChecklist: applyToChecklist, lineDiff: lineDiff, segmentsOf: segmentsOf, FILL: FILL, MAX_REPLY: MAX_REPLY };
}));
