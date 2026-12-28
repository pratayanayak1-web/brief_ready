(function () {
  'use strict';
  var B = window.BriefReady, C = window.BRConflicts, R = window.BRReplies, AI = window.BRAI;
  var STORE_KEY = 'briefready.v3';
  var $ = function (id) { return document.getElementById(id); };

  var KIND = {
    deliverable: 'Deliverable', feature: 'Feature', constraint: 'Constraint', date: 'Date',
    responsibility: 'Who does what', audience: 'Audience', goal: 'Goal', vague: 'Vague wording', decision: 'Decision', risk: 'Risk or concern'
  };
  var STATUS = { confirmed: 'Confirmed', unclear: 'Unclear', missing: 'Missing' };
  var BRIEF_STATUS = { confirmed: 'Confirmed', partial: 'Partly confirmed', tbc: 'To be confirmed' };
  var PRIORITY = { high: 'High', medium: 'Medium', low: 'Low' };
  var Q_VISIBLE = 8;

  var state = {
    result: null, base: null, analysedText: '', view: 'marked', tab: 'review', filter: 'all', activeId: null,
    briefTitle: 'Project brief', brief: [], checklist: [], questions: [], showAllQ: false, nextId: 1,
    conflicts: [], resolvedConf: {}, touched: {}, warnings: [],
    aiAccepted: [], aiDismissed: [], aiMsg: null, aiBusy: false,
    answered: [], replies: [], versions: [], sentOrder: null, deferred: {}, knownExtra: [],
    replyDraft: '', replyMsg: null, cmpA: null, cmpB: null, clearArmed: false
  };
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  /* ---------- small DOM helper ---------- */
  function h(tag, props) {
    var el = document.createElement(tag);
    if (props) Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'data') Object.keys(v).forEach(function (d) { el.dataset[d] = v[d]; });
      else if (k === 'value' || k === 'checked' || k === 'hidden' || k === 'type' || k === 'placeholder' || k === 'id' || k === 'rows') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) {
      var kids = [].concat(arguments[i]);
      for (var j = 0; j < kids.length; j++) {
        var c = kids[j];
        if (c == null || c === false) continue;
        el.appendChild(c.nodeType ? c : document.createTextNode(String(c)));
      }
    }
    return el;
  }
  function pill(cls, text) { return h('span', { class: 'pill ' + cls, text: text }); }
  function autosize(ta) { ta.style.height = 'auto'; ta.style.height = (ta.scrollHeight + 2) + 'px'; }
  function autosizeAll(root) {
    var tas = root.querySelectorAll('textarea.ta');
    requestAnimationFrame(function () { for (var i = 0; i < tas.length; i++) autosize(tas[i]); });
  }

  /* ---------- toast and copy ---------- */
  var toastTimer;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2200);
  }
  function showFallback(text) {
    $('fallbackText').value = text;
    $('fallback').hidden = false;
    $('fallbackText').focus();
    $('fallbackText').select();
  }
  function copyText(text, label) {
    function legacy() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text; ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
        document.body.appendChild(ta); ta.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) { toast(label + ' copied'); return; }
      } catch (e) { /* fall through */ }
      showFallback(text);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast(label + ' copied'); }, legacy);
    } else legacy();
  }

  /* ---------- marked-up request ---------- */
  function renderMarked() {
    var box = $('marked');
    box.textContent = '';
    var r = state.result;
    if (!r || r.empty) {
      box.appendChild(h('span', { class: 'hint', text: 'Nothing to show yet. Choose Edit or paste, add the client\u2019s message, then press Analyse request.' }));
      return;
    }
    var text = r.text;
    var cand = r.items.filter(function (i) { return i.start != null; });
    var active = state.activeId;
    cand.sort(function (a, b) {
      if (a.id === active) return -1;
      if (b.id === active) return 1;
      var ua = a.status === 'unclear' ? 0 : 1, ub = b.status === 'unclear' ? 0 : 1;
      if (ua !== ub) return ua - ub;
      return (b.end - b.start) - (a.end - a.start);
    });
    var chosen = [];
    cand.forEach(function (c) {
      if (!chosen.some(function (o) { return c.start < o.end && c.end > o.start; })) chosen.push(c);
    });
    chosen.sort(function (a, b) { return a.start - b.start; });
    var pos = 0;
    chosen.forEach(function (c) {
      if (c.start > pos) box.appendChild(document.createTextNode(text.slice(pos, c.start)));
      box.appendChild(h('mark', {
        class: (c.status === 'unclear' ? 'm-warn' : 'm-ok') + (c.id === active ? ' active' : ''),
        data: { id: c.id }, tabindex: '0', role: 'button',
        title: STATUS[c.status] + ': ' + c.label,
        text: text.slice(c.start, c.end)
      }));
      pos = c.end;
    });
    if (pos < text.length) box.appendChild(document.createTextNode(text.slice(pos)));
  }

  function setView(v) {
    state.view = v;
    $('viewMarked').setAttribute('aria-pressed', v === 'marked');
    $('viewEdit').setAttribute('aria-pressed', v === 'edit');
    $('marked').hidden = v !== 'marked';
    $('req').hidden = v !== 'edit';
    if (v === 'edit') $('req').focus();
  }


  /* ---------- derived values ---------- */
  function answeredKey(k) { return state.answered.some(function (a) { return a.key === k; }); }
  function answeredEntry(c) {
    for (var i = 0; i < state.answered.length; i++) {
      var a = state.answered[i];
      if (a.how === 'resolved-by-you') continue;
      if (a.how === 'delegated' && c.id.indexOf('d:') !== 0) continue;
      if (a.key && c.id === 'd:' + a.key) return a;
      if (a.key && a.key.indexOf('ai:') === 0 && a.key.slice(3) === c.id) return a;
      if (c.quote && a.quotes && a.quotes.indexOf(c.quote) >= 0 && a.key.indexOf('feature:') !== 0 && a.key.indexOf('conflict:') !== 0) return a;
    }
    return null;
  }
  function effCards() {
    var r = state.result;
    if (!r || r.empty) return [];
    return r.cards.map(function (c) {
      if (c.status !== 'confirmed') {
        var a = answeredEntry(c);
        if (a) { var d = {}; for (var k in c) d[k] = c[k]; d.status = 'confirmed'; d.answered = a; return d; }
      }
      return c;
    });
  }
  function effStats() {
    var s = { confirmed: 0, unclear: 0, missing: 0 };
    effCards().forEach(function (c) { s[c.status]++; });
    return s;
  }
  function openConflicts() { return state.conflicts.filter(function (c) { return !state.resolvedConf[c.id]; }); }
  function liveRisk() {
    var r = state.result;
    if (!r || r.empty) return null;
    var res = {};
    for (var k in r) res[k] = r[k];
    res.decisions = r.decisions.map(function (d) {
      if (d.status !== 'confirmed' && answeredKey(d.key)) { var x = {}; for (var j in d) x[j] = d[j]; x.status = 'confirmed'; return x; }
      return d;
    });
    return C.risk(res, openConflicts(), r.text);
  }
  var LEVEL = { low: 'Low', medium: 'Medium', high: 'High' };
  function warningsFor(r) {
    var w = [], t = r.text;
    if (t.trim().length < 25) w.push('Very short request: most points will show as missing.');
    var latin = (t.match(/[A-Za-z]/g) || []).length;
    var letters = 0;
    try { letters = (t.match(/\p{L}/gu) || []).length; } catch (e) { letters = latin; }
    if (letters > 20 && latin / letters < 0.5) w.push('This tool reads English. Other languages will show few points.');
    if (r.truncated) w.push('Only the first 30,000 characters were analysed.');
    if (!r.items.some(function (i) { return i.kind === 'deliverable'; })) w.push('No deliverable (website, app, logo and so on) was recognised. Check the wording.');
    return w;
  }
  function briefMd() { return B.briefToMarkdown(state.brief, state.briefTitle); }
  function defaultTitle(r) {
    var d = r.items.filter(function (i) { return i.kind === 'deliverable' && !i.generic; }).map(function (i) { return i.label; });
    return d.length ? d.join(' and ') + ' brief' : 'Project brief';
  }
  function sectionStatus(body) {
    var lines = body.split('\n').filter(function (l) { return l.trim(); });
    if (!lines.length) return 'tbc';
    var t = lines.filter(function (l) { return l.indexOf(B.TBC) >= 0; }).length;
    return t === 0 ? 'confirmed' : (t === lines.length ? 'tbc' : 'partial');
  }
  function when(ts) {
    try { return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; }
  }

  /* ---------- versions ---------- */
  function pushVersion(label) {
    var n = state.versions.length ? state.versions[state.versions.length - 1].no + 1 : 1;
    var rk = liveRisk();
    state.versions.push({ id: 'v' + n, no: n, at: Date.now(), label: label, stats: effStats(), risk: rk ? { level: rk.level, points: rk.points } : null, md: briefMd() });
    if (state.versions.length > 30) state.versions.shift();
    state.cmpA = null; state.cmpB = null;
  }

  /* ---------- conflicts in the brief and checklist ---------- */
  function conflictLine(c) { return '- ' + c.title + ' (' + c.quotes.map(function (q) { return '\u201c' + q + '\u201d'; }).join(', ') + '): ' + B.TBC + ' (needs a decision)'; }
  function conflictSection() {
    var open = openConflicts();
    if (!open.length) return null;
    var body = open.map(conflictLine).join('\n');
    return { id: 'risks', title: 'Conflicts and risks to settle first', body: body, status: sectionStatus(body) };
  }
  function syncConflictBrief(c, resolved) {
    var sec = state.brief.filter(function (x) { return x.id === 'risks'; })[0];
    var line = conflictLine(c);
    if (resolved) {
      if (!sec) return;
      sec.body = sec.body.split('\n').filter(function (l) { return l.indexOf('- ' + c.title + ' (') !== 0; }).join('\n');
      if (!sec.body.trim()) state.brief = state.brief.filter(function (x) { return x.id !== 'risks'; });
      else sec.status = sectionStatus(sec.body);
    } else {
      if (!sec) { var ns = conflictSection(); if (ns) state.brief.push(ns); }
      else if (sec.body.indexOf(line) < 0) { sec.body = sec.body.trim() ? sec.body + '\n' + line : line; sec.status = sectionStatus(sec.body); }
    }
  }

  /* ---------- summary and tabs ---------- */
  function renderSummary() {
    var s = $('summary');
    s.textContent = '';
    var r = state.result;
    if (!r || r.empty) { s.appendChild(h('span', { class: 'hint', text: 'Results appear here after you analyse a request.' })); return; }
    var st = effStats();
    var quoted = r.items.length;
    var open = openConflicts().length;
    var rk = liveRisk();
    s.appendChild(h('div', { class: 'stats' },
      h('span', { class: 'stat ok' }, h('b', { text: st.confirmed }), 'Confirmed'),
      h('span', { class: 'stat warn' }, h('b', { text: st.unclear }), 'Unclear'),
      h('span', { class: 'stat bad' }, h('b', { text: st.missing }), 'Missing'),
      open ? h('span', { class: 'stat bad' }, h('b', { text: open }), open === 1 ? 'Conflict' : 'Conflicts') : null));
    if (rk) s.appendChild(h('span', { class: 'risk', title: 'Project risk. Open the Review tab to see how it is worked out.' }, pill(rk.level, LEVEL[rk.level] + ' risk'), rk.points + ' points'));
    s.appendChild(h('p', { class: 'evidence' },
      h('strong', { text: 'Evidence check passed. ' }),
      quoted + (quoted === 1 ? ' quote' : ' quotes') + ' found word for word in the request' + (r.demoted ? '; ' + r.demoted + ' removed' : '') + '.'));
    s.appendChild(h('button', { type: 'button', class: 'btn small', text: 'Copy everything', onclick: copyAll }));
    var m = state.aiMsg;
    if (m) {
      var note = h('div', { class: 'ai-note' });
      if (m.ok) {
        note.appendChild(document.createTextNode('AI pass: ' + m.added + (m.added === 1 ? ' point added' : ' points added') + ', ' + m.rejected.length + ' rejected. Every added point quotes the request word for word. The rule-based results are unchanged.'));
        if (m.rejected.length) {
          var d = h('details', null, h('summary', { text: 'Why were some discarded?' }));
          var ul = h('ul');
          m.rejected.forEach(function (x) { ul.appendChild(h('li', { text: x.reason + (x.quote ? ': \u201c' + x.quote + '\u201d' : '') })); });
          d.appendChild(ul); note.appendChild(d);
        }
      } else note.appendChild(document.createTextNode(m.text));
      s.appendChild(note);
    }
  }
  function renderWarnings() {
    var w = $('warn');
    w.textContent = '';
    state.warnings.forEach(function (x) { w.appendChild(h('p', { text: x })); });
  }
  function setAiUI() {
    var b = $('ai');
    b.disabled = state.aiBusy;
    b.textContent = state.aiBusy ? 'Asking the AI\u2026' : (state.aiAccepted.length || state.aiMsg ? 'Run the AI pass again' : 'Find more with AI');
    $('aiStatus').textContent = state.aiBusy ? 'Sending the request to an AI service. This can take up to a minute. The rest of the tool keeps working.' : '';
  }

  function tabDefs() {
    var r = state.result;
    var has = r && !r.empty;
    var tbcCount = state.brief.filter(function (x) { return x.body.indexOf(B.TBC) >= 0; }).length;
    return [
      { id: 'review', label: 'Review', n: has ? effCards().length + openConflicts().length : 0 },
      { id: 'brief', label: 'Brief', n: has ? tbcCount + ' to confirm' : 0 },
      { id: 'checklist', label: 'Checklist', n: has ? state.checklist.length : 0 },
      { id: 'questions', label: 'Questions for client', n: has ? state.questions.length : 0 },
      { id: 'replies', label: 'Client reply', n: has && state.replies.length ? state.replies.length : 0 }
    ];
  }
  function renderTabs() {
    var t = $('tabs');
    t.textContent = '';
    tabDefs().forEach(function (d) {
      t.appendChild(h('button', {
        type: 'button', class: 'tab', role: 'tab', id: 'tab-' + d.id,
        'aria-selected': state.tab === d.id, 'aria-controls': 'panel', tabindex: state.tab === d.id ? '0' : '-1',
        data: { tab: d.id }
      }, d.label, d.n ? h('span', { class: 'n', text: d.n }) : null));
    });
  }
  function setTab(id) { state.tab = id; renderTabs(); renderPanel(); touch(); }

  /* ---------- panels ---------- */
  function emptyPanel() {
    return h('div', { class: 'empty' },
      h('h3', { text: 'Nothing analysed yet' }),
      h('p', { text: 'Paste a client request on the left and press Analyse request, or start with an example.' }),
      h('div', { class: 'samples' }, sampleChips()));
  }
  function renderPanel() {
    var p = $('panel');
    var keep = p.scrollTop;
    p.textContent = '';
    p.setAttribute('aria-labelledby', 'tab-' + state.tab);
    var r = state.result;
    if (!r || r.empty) { p.appendChild(emptyPanel()); return; }
    if (state.tab === 'review') renderReview(p);
    else if (state.tab === 'brief') renderBrief(p);
    else if (state.tab === 'checklist') renderChecklist(p);
    else if (state.tab === 'replies') renderReplies(p);
    else renderQuestions(p);
    autosizeAll(p);
    p.scrollTop = keep;
  }

  function questionFor(card) {
    var qs = state.questions;
    if (card.quote) {
      for (var i = 0; i < qs.length; i++) if (qs[i].quotes && qs[i].quotes.indexOf(card.quote) >= 0 && qs[i].key.indexOf('conflict:') !== 0) return qs[i];
    }
    if (card.id.indexOf('d:') === 0) {
      var key = card.id.slice(2);
      for (var k = 0; k < qs.length; k++) if (qs[k].key === key) return qs[k];
    }
    return null;
  }

  function conflictCard(c) {
    var done = !!state.resolvedConf[c.id];
    var q = state.questions.filter(function (x) { return x.conflictId === c.id; })[0];
    var t = state.touched[c.id];
    return h('div', { class: 'conf ' + c.severity + (done ? ' done' : ''), data: { conf: c.id } },
      h('div', { class: 'card-top' }, pill(c.severity, (c.severity === 'high' ? 'High' : 'Medium') + ' risk'), h('span', { class: 'kind', text: done ? 'Conflict, resolved' : 'Conflict' })),
      h('div', { class: 'card-title', text: c.title }),
      h('div', { class: 'note', text: c.explain }),
      h('div', { class: 'quotes' }, c.quotes.map(function (x) { return h('div', { class: 'quote', text: '\u201c' + x + '\u201d' }); })),
      t && !done ? h('div', { class: 'note', text: 'The client replied: \u201c' + t + '\u201d. Check whether this settles it, then mark it resolved.' }) : null,
      h('div', { class: 'row-actions' },
        q && !done ? h('button', { type: 'button', class: 'linkbtn go', text: 'See the question for the client', data: { qid: q.id } }) : null,
        h('button', { type: 'button', class: 'linkbtn', text: done ? 'Reopen' : 'Mark as resolved', data: { conflict: c.id } })));
  }

  function renderReview(p) {
    var r = state.result;
    var cards = effCards();
    var st = effStats();
    var counts = { all: cards.length, confirmed: st.confirmed, unclear: st.unclear, missing: st.missing };

    // Conflicts and risk first: they matter most
    var rk = liveRisk();
    if (state.conflicts.length || rk) {
      var g = h('div', { class: 'group' }, h('h3', { text: 'Conflicts and risks (' + openConflicts().length + ' open)' }));
      if (state.conflicts.length) {
        var wrap = h('div', { class: 'rows' });
        state.conflicts.forEach(function (c) { wrap.appendChild(conflictCard(c)); });
        g.appendChild(wrap);
      } else g.appendChild(h('p', { class: 'hint', text: 'No contradictions found in the request.' }));
      if (rk) {
        var det = h('details', { class: 'hist' }, h('summary', { text: 'Project risk: ' + LEVEL[rk.level] + ' (' + rk.points + ' points). How it is worked out' }));
        var ul = h('ul');
        rk.reasons.forEach(function (x) { ul.appendChild(h('li', { text: '+' + x.points + ' ' + x.text })); });
        if (!rk.reasons.length) ul.appendChild(h('li', { text: 'Nothing adds to the risk.' }));
        det.appendChild(ul);
        det.appendChild(h('p', { class: 'hint', text: 'A high conflict adds 30, a medium one 15. Each important decision still open adds 8. Large scope adds up to 10 and vague wording up to 10. Under 25 is low, under 55 is medium, 55 and over is high.' }));
        g.appendChild(det);
      }
      p.appendChild(g);
    }

    var filters = h('div', { class: 'filters', role: 'group', 'aria-label': 'Filter' });
    ['all', 'confirmed', 'unclear', 'missing'].forEach(function (f) {
      filters.appendChild(h('button', {
        type: 'button', class: 'chip', 'aria-pressed': state.filter === f, data: { filter: f },
        text: (f === 'all' ? 'All' : STATUS[f]) + ' ' + counts[f]
      }));
    });
    p.appendChild(filters);
    p.appendChild(h('p', { class: 'hint', text: 'Select a card to see its quote in the request. Select a highlight in the request to find its card.' }));
    var order = ['confirmed', 'unclear', 'missing'];
    var heads = { confirmed: 'Confirmed', unclear: 'Unclear: needs a clearer answer', missing: 'Missing: not mentioned' };
    order.forEach(function (stt) {
      if (state.filter !== 'all' && state.filter !== stt) return;
      var list = cards.filter(function (c) { return c.status === stt; });
      if (!list.length) return;
      var ul2 = h('ul', { class: 'cards' });
      list.forEach(function (c) {
        var q = stt === 'confirmed' ? null : questionFor(c);
        var link = !!c.quote && c.start !== undefined ? true : !!c.quote;
        var body = [
          h('div', { class: 'card-top' },
            h('span', null, pill(stt, c.answered ? 'Answered by client' : STATUS[stt]), c.src === 'ai' ? [' ', h('span', { class: 'badge', title: 'Proposed by the AI pass. The quote was checked against the request.', text: 'AI \u00b7 quote checked' })] : null),
            h('span', { class: 'kind', text: KIND[c.kind] || c.kind })),
          h('div', { class: 'card-title', text: c.label }),
          c.quote ? h('div', { class: 'quote', text: '\u201c' + c.quote + '\u201d' }) : null,
          c.answered ? h('div', { class: 'note', text: 'Client reply: \u201c' + c.answered.quote + '\u201d' }) : (c.note ? h('div', { class: 'note', text: c.note }) : null),
          q ? h('button', { type: 'button', class: 'go', text: 'See the question for the client', data: { qid: q.id } }) : null,
          c.src === 'ai' ? h('button', { type: 'button', class: 'go', text: 'Dismiss this AI point', data: { dismiss: c.id } }) : null
        ];
        ul2.appendChild(h('li', null, h('div', {
          class: 'card' + (link ? ' link' : '') + (state.activeId === c.id ? ' active' : ''),
          data: { card: c.id }, tabindex: link ? '0' : null, role: link ? 'button' : null
        }, body)));
      });
      p.appendChild(h('div', { class: 'group' }, h('h3', { text: heads[stt] + ' (' + list.length + ')' }), ul2));
    });
  }

  function renderBrief(p) {
    p.appendChild(h('div', { class: 'toolbar' },
      h('button', { type: 'button', class: 'btn primary small', text: 'Copy brief', onclick: function () { copyText(briefMd(), 'Brief'); } }),
      h('button', { type: 'button', class: 'btn small', text: 'Reset to generated', onclick: resetBrief }),
      h('span', { class: 'hint grow', text: 'Edit any section. Only confirmed details are filled in; the rest says To be confirmed. Client replies fill those lines in with a quote.' })));
    p.appendChild(h('input', {
      type: 'text', class: 'title-in', id: 'briefTitle', value: state.briefTitle, 'aria-label': 'Brief title',
      oninput: function (e) { state.briefTitle = e.target.value; touch(); }
    }));
    state.brief.forEach(function (s) {
      var chip;
      var ta = h('textarea', {
        class: 'ta' + (s.body.indexOf(B.TBC) >= 0 ? ' tbc' : ''), rows: 2, id: 'brief-' + s.id, 'aria-label': s.title, value: s.body,
        oninput: function (e) {
          s.body = e.target.value;
          e.target.classList.toggle('tbc', s.body.indexOf(B.TBC) >= 0);
          autosize(e.target);
          var stt = sectionStatus(s.body);
          chip.className = 'pill ' + stt; chip.textContent = BRIEF_STATUS[stt];
          updateBriefTabCount(); touch();
        }
      });
      chip = pill(sectionStatus(s.body), BRIEF_STATUS[sectionStatus(s.body)]);
      p.appendChild(h('div', { class: 'sec' }, h('div', { class: 'sec-head' }, h('h3', { text: s.title }), chip), ta));
    });
  }
  function updateBriefTabCount() {
    var n = state.brief.filter(function (x) { return x.body.indexOf(B.TBC) >= 0; }).length;
    var el = document.querySelector('#tab-brief .n');
    if (el) el.textContent = n + ' to confirm';
  }
  // Rebuild the brief from the request, the accepted AI points, the open conflicts and every applied reply.
  function resetBrief() {
    var b = clone(state.base.brief);
    var m = state.result;
    var ai = (m.brief || []).filter(function (x) { return x.id === 'aipoints'; })[0];
    if (ai) b.push(clone(ai));
    var cs = conflictSection(); if (cs) b.push(cs);
    state.replies.forEach(function (rp) {
      b = R.applyToBrief(b, { resolved: rp.analysis.resolved, deferred: rp.analysis.deferred, newFeatures: rp.analysis.newFeatures }, rp.no).sections;
    });
    state.brief = b;
    state.briefTitle = defaultTitle(state.base);
    renderTabs(); renderPanel(); touch(); toast('Brief reset');
  }

  function renderChecklist(p) {
    var done = state.checklist.filter(function (c) { return c.done; }).length;
    var prog = h('span', { class: 'hint grow', text: done + ' of ' + state.checklist.length + ' ticked' });
    p.appendChild(h('div', { class: 'toolbar' },
      h('button', { type: 'button', class: 'btn primary small', text: 'Copy checklist', onclick: function () { copyText(B.checklistToMarkdown(state.checklist), 'Checklist'); } }),
      prog));
    var groups = [];
    state.checklist.forEach(function (c) { if (groups.indexOf(c.group) < 0) groups.push(c.group); });
    groups.forEach(function (g) {
      var ul = h('ul', { class: 'rows' });
      state.checklist.filter(function (c) { return c.group === g; }).forEach(function (c) {
        var row = h('li', { class: 'row' + (c.done ? ' done' : ''), data: { cid: c.id } },
          h('input', { type: 'checkbox', checked: c.done, 'aria-label': 'Done: ' + c.text, data: { cid: c.id } }),
          h('input', { type: 'text', class: 'txt', value: c.text, 'aria-label': 'Checklist item', data: { cid: c.id } }),
          pill(c.status === 'confirmed' ? 'confirmed' : c.status, c.status === 'confirmed' ? 'Confirmed' : (c.status === 'missing' ? 'Missing' : 'Unclear')),
          h('button', { type: 'button', class: 'x', 'aria-label': 'Remove item', text: '\u00d7', data: { cid: c.id, del: '1' } }));
        ul.appendChild(row);
      });
      p.appendChild(h('div', { class: 'group' }, h('h3', { text: g }), ul));
    });
    var inp = h('input', { type: 'text', id: 'addItem', placeholder: 'Add your own item', 'aria-label': 'Add a checklist item' });
    function add() {
      var v = inp.value.trim();
      if (!v) return;
      state.checklist.push({ id: 'c' + (1000 + state.nextId++), text: v, status: 'unclear', group: 'Added by you', done: false, source: null });
      renderTabs(); renderPanel(); touch();
      var again = $('addItem'); if (again) again.focus();
    }
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    p.appendChild(h('div', { class: 'add' }, inp, h('button', { type: 'button', class: 'btn', text: 'Add', onclick: add })));
  }

  function sendMessage(label) {
    state.sentOrder = state.questions.map(function (x) { return x.id; });
    copyText(B.questionsToMessage(state.questions), label || 'Message');
    touch();
  }

  function renderQuestions(p) {
    var qs = state.questions;
    var shown = state.showAllQ ? qs : qs.slice(0, Q_VISIBLE);
    p.appendChild(h('div', { class: 'toolbar' },
      h('button', { type: 'button', class: 'btn primary small', text: 'Copy as message', onclick: function () { sendMessage('Message'); } }),
      h('button', { type: 'button', class: 'btn small', text: 'Copy numbered list', onclick: function () { state.sentOrder = qs.map(function (x) { return x.id; }); copyText(qs.map(function (x, i) { return (i + 1) + '. ' + x.text; }).join('\n'), 'Questions'); touch(); } }),
      h('span', { class: 'hint grow', text: 'Most important first. Conflicts come first. Edit, remove or add questions before you copy.' })));
    if (qs.length) p.appendChild(h('p', { class: 'hint' }, 'When the client answers, paste their reply in the ', h('button', { type: 'button', class: 'linkbtn', data: { tab: 'replies' }, text: 'Client reply tab' }), ' and the brief fills in.'));
    var list = h('div', { class: 'rows' });
    shown.forEach(function (x) {
      var ta = h('textarea', {
        class: 'ta', rows: 2, 'aria-label': 'Question', value: x.text, id: 'q-' + x.id,
        oninput: function (e) { x.text = e.target.value; autosize(e.target); touch(); }
      });
      list.appendChild(h('div', { class: 'q', data: { qid: x.id } },
        h('div', { class: 'q-top' }, h('span', null, pill(x.priority, PRIORITY[x.priority] + ' priority'), x.conflictId ? [' ', h('span', { class: 'badge', text: 'Conflict' })] : null, state.deferred[x.id] ? [' ', h('span', { class: 'badge defer', text: 'Client unsure' })] : null),
          h('button', { type: 'button', class: 'x', 'aria-label': 'Remove question', text: '\u00d7', data: { delq: x.id } })),
        ta,
        state.deferred[x.id] ? h('div', { class: 'note', text: 'Client said: \u201c' + state.deferred[x.id] + '\u201d. Still open.' }) : null,
        x.why ? h('div', { class: 'note', text: 'Why it matters: ' + x.why }) : null));
    });
    p.appendChild(list);
    if (!state.showAllQ && qs.length > Q_VISIBLE) {
      p.appendChild(h('button', { type: 'button', class: 'btn', id: 'moreQ', text: 'Show ' + (qs.length - Q_VISIBLE) + ' more questions' }));
    }
    var inp = h('input', { type: 'text', id: 'addQ', placeholder: 'Add your own question', 'aria-label': 'Add a question' });
    function add() {
      var v = inp.value.trim();
      if (!v) return;
      state.questions.push({ id: 'q' + (1000 + state.nextId++), key: 'custom', priority: 'medium', status: 'unclear', text: v, why: '', quotes: [] });
      state.showAllQ = true;
      renderTabs(); renderPanel(); touch();
    }
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    p.appendChild(h('div', { class: 'add' }, inp, h('button', { type: 'button', class: 'btn', text: 'Add', onclick: add })));
    if (!qs.length) p.insertBefore(h('p', { class: 'hint', text: 'Nothing left to ask. Everything the brief needs is in the request or the client\u2019s replies.' }), list);
  }

  /* ---------- client reply tab ---------- */
  var SAMPLE_REPLIES = [
    'Thanks for the questions! Budget is $1,500 and we need it live by 20 March. Pages: Home, Menu, Order and Contact. I already have a domain on GoDaddy. Two rounds of revisions please. Up to you on the colours.',
    'Our members are mostly adults aged 25 to 45. I already have a domain and hosting on GoDaddy. Two rounds of revisions is fine. Not sure about the support plan yet, I will discuss it with my partner.',
    'It is an online shop for handmade candles on Shopify. Budget is $2,000 and we need it by 1 June. That is all the features, nothing else. Up to you on the design.'
  ];
  function sampleReplyIndex() {
    for (var i = 0; i < B.SAMPLES.length; i++) if (B.SAMPLES[i].text === state.analysedText) return i;
    return -1;
  }

  function renderReplies(p) {
    var open = state.questions.length;
    p.appendChild(h('p', { class: 'hint', text: 'Paste what the client wrote back. BriefReady matches it to the open questions, fills the To be confirmed lines it can prove with a quote from the reply, and shows what changed. Replies that do not answer a question change nothing.' }));
    p.appendChild(h('div', { class: 'toolbar' },
      h('button', { type: 'button', class: 'btn small', text: 'Copy the ' + open + ' open question' + (open === 1 ? '' : 's') + ' as a message', disabled: !open, data: { sendq: '1' } }),
      h('span', { class: 'hint grow', text: 'Answers numbered like the message (1., 2., 3.) are matched by number. Anything else is matched by what it says.' })));
    var ta = h('textarea', { class: 'reply-box', id: 'replyText', 'aria-label': 'Client reply', placeholder: 'Paste the client\u2019s reply here. For example: Budget is $1,500 and we need it live by 20 March. Up to you on the colours.', value: state.replyDraft, maxlength: R.MAX_REPLY });
    ta.addEventListener('input', function () { state.replyDraft = ta.value; });
    ta.addEventListener('keydown', function (e) { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); applyReply(); } });
    p.appendChild(ta);
    var si = sampleReplyIndex();
    p.appendChild(h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn primary', id: 'applyReply', text: 'Apply reply', data: { apply: '1' } }),
      si >= 0 ? h('button', { type: 'button', class: 'btn', text: 'Insert an example reply', data: { samplereply: String(si) } }) : null,
      h('button', { type: 'button', class: 'btn ghost', text: 'Clear box', data: { clearreply: '1' } })));
    if (state.replyMsg) p.appendChild(h('p', { class: state.replyMsg.kind === 'ok' ? 'hint' : 'stale', role: 'status', text: state.replyMsg.text }));

    var last = state.replies[state.replies.length - 1];
    if (last) p.appendChild(changesCard(last));

    if (state.answered.length) {
      var ul = h('ul', { class: 'answered-list' });
      state.answered.forEach(function (a) {
        ul.appendChild(h('li', null, h('b', { text: a.label + ': ' }), a.how === 'resolved-by-you' ? 'Marked resolved by you' : (a.value || ''),
          a.quote && a.how !== 'resolved-by-you' ? h('div', { class: 'quote', text: '\u201c' + a.quote + '\u201d' }) : null,
          h('div', { class: 'hint', text: a.how === 'resolved-by-you' ? 'You' : 'Client reply ' + a.replyNo })));
      });
      p.appendChild(h('div', { class: 'group' }, h('h3', { text: 'Answered (' + state.answered.length + ')' }), ul));
    }
    if (state.replies.length > 1) {
      var det = h('details', { class: 'hist' }, h('summary', { text: 'All replies (' + state.replies.length + ')' }));
      state.replies.slice(0, -1).reverse().forEach(function (rp) { det.appendChild(changesCard(rp, true)); });
      p.appendChild(det);
    }
    renderHistory(p);
  }

  function statLine(s) { return 'Confirmed ' + s.confirmed + ', unclear ' + s.unclear + ', missing ' + s.missing; }
  function changesCard(rp, compact) {
    var a = rp.analysis;
    var box = h('div', { class: 'changes', data: { reply: rp.no } });
    box.appendChild(h('div', { class: 'card-top' }, h('strong', { text: 'Reply ' + rp.no + ' applied at ' + when(rp.at) }),
      h('span', { class: 'hint', text: a.resolved.length + ' answered, ' + a.deferred.length + ' still open, ' + a.review.length + ' to review' })));
    if (rp.before && rp.after) {
      box.appendChild(h('div', { class: 'note', text: 'Before: ' + statLine(rp.before.stats) + (rp.before.risk ? '. Risk ' + LEVEL[rp.before.risk.level] + ' (' + rp.before.risk.points + ')' : '') }));
      box.appendChild(h('div', { class: 'note', text: 'After: ' + statLine(rp.after.stats) + (rp.after.risk ? '. Risk ' + LEVEL[rp.after.risk.level] + ' (' + rp.after.risk.points + ')' : '') }));
    }
    if (a.resolved.length) {
      var ul = h('ul');
      a.resolved.forEach(function (x) {
        ul.appendChild(h('li', null, h('b', { text: x.label + ': ' }), x.how === 'delegated' ? 'left to you' : x.value, h('div', { class: 'quote', text: '\u201c' + x.quote + '\u201d' })));
      });
      box.appendChild(h('div', null, h('div', { class: 'hint', text: 'Filled in from the reply' }), ul));
    }
    if (a.newFeatures.length) {
      var uf = h('ul');
      a.newFeatures.forEach(function (f) { uf.appendChild(h('li', null, h('b', { text: 'New feature: ' }), f.label, h('div', { class: 'quote', text: '\u201c' + f.quote + '\u201d' }))); });
      box.appendChild(uf);
    }
    if (a.deferred.length) {
      var ud = h('ul');
      a.deferred.forEach(function (x) { ud.appendChild(h('li', null, h('b', { text: x.label + ': ' }), x.note + '. Still open.', h('div', { class: 'quote', text: '\u201c' + x.quote + '\u201d' }))); });
      box.appendChild(h('div', null, h('div', { class: 'hint', text: 'Not answered' }), ud));
    }
    if (a.review.length) {
      var ur = h('ul');
      a.review.forEach(function (x) {
        ur.appendChild(h('li', null, h('b', { text: x.label + ': ' }), 'I could not tell if this answers the question.', h('div', { class: 'quote', text: '\u201c' + x.quote + '\u201d' }),
          h('button', { type: 'button', class: 'linkbtn', text: 'Count it as the answer', data: { accept: rp.no + ':' + x.qid } })));
      });
      box.appendChild(h('div', null, h('div', { class: 'hint', text: 'Needs your decision' }), ur));
    }
    if (a.touched && a.touched.length) box.appendChild(h('div', { class: 'note', text: 'The reply touches ' + a.touched.length + (a.touched.length === 1 ? ' conflict' : ' conflicts') + '. Check them in the Review tab and mark them resolved if the reply settles them.' }));
    if (!compact && rp.changes && rp.changes.length) {
      var dd = h('details', null, h('summary', { text: 'Brief lines that changed (' + rp.changes.length + ')' }));
      rp.changes.forEach(function (c) {
        var d = h('div', { class: 'diff' });
        if (c.before) d.appendChild(h('div', { class: 'del', text: c.before }));
        d.appendChild(h('div', { class: 'add', text: c.after }));
        dd.appendChild(h('div', { class: 'note', text: c.section }));
        dd.appendChild(d);
      });
      box.appendChild(dd);
    }
    return box;
  }

  function renderHistory(p) {
    var vs = state.versions;
    var det = h('details', { class: 'hist' }, h('summary', { text: 'Version history and compare (' + vs.length + ')' }));
    if (vs.length < 2) {
      det.appendChild(h('p', { class: 'hint', text: 'A new version is saved each time you analyse, run the AI pass or apply a reply. Apply a reply to compare versions.' }));
    } else {
      var a = state.cmpA || vs[vs.length - 2].id, b = state.cmpB || vs[vs.length - 1].id;
      function sel(id, val) {
        var s = h('select', { 'aria-label': id === 'cmpA' ? 'Older version' : 'Newer version', data: { cmp: id } });
        vs.forEach(function (v) {
          var o = h('option', { value: v.id, text: 'v' + v.no + ' \u00b7 ' + v.label + ' \u00b7 ' + when(v.at) });
          if (v.id === val) o.selected = true;
          s.appendChild(o);
        });
        return s;
      }
      det.appendChild(h('div', { class: 'cmp' }, 'Compare', sel('cmpA', a), 'with', sel('cmpB', b)));
      var va = vs.filter(function (v) { return v.id === a; })[0], vb = vs.filter(function (v) { return v.id === b; })[0];
      if (va && vb) {
        det.appendChild(h('p', { class: 'note', text: 'v' + va.no + ': ' + statLine(va.stats) + (va.risk ? '. Risk ' + LEVEL[va.risk.level] + ' (' + va.risk.points + ')' : '') }));
        det.appendChild(h('p', { class: 'note', text: 'v' + vb.no + ': ' + statLine(vb.stats) + (vb.risk ? '. Risk ' + LEVEL[vb.risk.level] + ' (' + vb.risk.points + ')' : '') }));
        var diff = R.lineDiff(va.md, vb.md).filter(function (x) { return x.t !== 'same'; });
        var box = h('div', { class: 'diff' });
        if (!diff.length) box.appendChild(h('div', { class: 'same', text: 'No differences in the brief text.' }));
        diff.forEach(function (x) { box.appendChild(h('div', { class: x.t, text: (x.t === 'add' ? '+ ' : '\u2212 ') + x.s })); });
        det.appendChild(box);
      }
    }
    p.appendChild(det);
  }

  function moveToAnswered(q, x, no) {
    if (q) state.questions = state.questions.filter(function (o) { return o.id !== q.id; });
    if (q) delete state.deferred[q.id];
    state.answered.push({ qid: q ? q.id : null, key: x.key, label: x.label, value: x.how === 'delegated' ? 'Left to you' : x.value, quote: x.quote, replyNo: no, quotes: q ? (q.quotes || []) : [], how: x.how });
  }

  function applyReply() {
    var ta = $('replyText');
    var text = ta ? ta.value : state.replyDraft;
    state.replyDraft = text;
    function msg(kind, t) { state.replyMsg = { kind: kind, text: t }; renderPanel(); }
    if (!state.result || state.result.empty) return;
    if (!text.trim()) return msg('warn', 'Paste the client\u2019s reply first.');
    if (state.replies.some(function (r) { return r.text.trim() === text.trim(); })) return msg('warn', 'This exact reply was already applied, so nothing changed.');
    var open = state.questions;
    var sent = (state.sentOrder || open.map(function (x) { return x.id; })).map(function (id) { return open.filter(function (x) { return x.id === id; })[0] || { id: id, key: 'gone' }; });
    var known = state.result.items.filter(function (i) { return i.kind === 'feature'; }).map(function (i) { return i.label; }).concat(state.knownExtra);
    var a = R.analyseReply(text, open, { sent: sent, knownLabels: known });
    if (a.nothing) return msg('warn', 'This reply does not answer any open question, so nothing changed. If it does answer one, number the answers like the message (1., 2., 3.) or name the topic (for example \u201cBudget is $1,500\u201d).');
    var before = { stats: effStats(), risk: (function () { var x = liveRisk(); return x ? { level: x.level, points: x.points } : null; }()) };
    var no = state.replies.length ? state.replies[state.replies.length - 1].no + 1 : 1;
    var br = R.applyToBrief(state.brief, a, no);
    state.brief = br.sections;
    state.checklist = R.applyToChecklist(state.checklist, a);
    a.resolved.forEach(function (x) { moveToAnswered(open.filter(function (o) { return o.id === x.qid; })[0] || null, x, no); });
    a.deferred.forEach(function (d) { if (d.qid) state.deferred[d.qid] = d.quote; });
    a.touchedConflicts.forEach(function (t) { state.touched[t.conflictId] = t.quote; });
    a.newFeatures.forEach(function (f) { state.knownExtra.push(f.label); });
    var rec = { id: 'r' + no, no: no, at: Date.now(), text: a.text, analysis: { resolved: a.resolved, deferred: a.deferred, review: a.review, newFeatures: a.newFeatures, touched: a.touchedConflicts }, changes: br.changes, before: before, after: null };
    state.replies.push(rec);
    var rk = liveRisk();
    rec.after = { stats: effStats(), risk: rk ? { level: rk.level, points: rk.points } : null };
    pushVersion('Client reply ' + no);
    state.replyDraft = '';
    state.replyMsg = { kind: 'ok', text: 'Reply ' + no + ' applied.' };
    renderAll(); touch();
    var el = document.querySelector('.changes'); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  }

  function acceptReview(no, qid) {
    var rec = state.replies.filter(function (r) { return String(r.no) === String(no); })[0];
    if (!rec) return;
    var item = rec.analysis.review.filter(function (x) { return x.qid === qid; })[0];
    var q = state.questions.filter(function (x) { return x.id === qid; })[0];
    if (!item || !q) return;
    var x = { key: q.key, qid: q.id, label: item.label, value: item.quote, quote: item.quote, how: 'manual' };
    var br = R.applyToBrief(state.brief, { resolved: [x], deferred: [], newFeatures: [] }, no);
    state.brief = br.sections;
    state.checklist = R.applyToChecklist(state.checklist, { resolved: [x], newFeatures: [] });
    moveToAnswered(q, x, no);
    rec.analysis.review = rec.analysis.review.filter(function (y) { return y.qid !== qid; });
    rec.analysis.resolved.push(x);
    rec.changes = (rec.changes || []).concat(br.changes);
    var rk = liveRisk();
    rec.after = { stats: effStats(), risk: rk ? { level: rk.level, points: rk.points } : null };
    pushVersion('Accepted an answer from reply ' + no);
    renderAll(); touch();
  }

  /* ---------- conflicts ---------- */
  function toggleConflict(id) {
    var c = state.conflicts.filter(function (x) { return x.id === id; })[0];
    if (!c) return;
    if (!state.resolvedConf[id]) {
      state.resolvedConf[id] = true;
      var q = state.questions.filter(function (x) { return x.conflictId === id; })[0];
      if (q) state.questions = state.questions.filter(function (x) { return x.id !== q.id; });
      state.answered.push({ qid: q ? q.id : null, key: 'conflict:' + c.type, label: c.title, value: '', quote: '', replyNo: 0, quotes: [], how: 'resolved-by-you', conflictId: id, question: q || null });
      syncConflictBrief(c, true);
      var cl = state.checklist.filter(function (x) { return x.source === 'conflict:' + id; })[0];
      if (cl) { cl.done = true; cl.status = 'confirmed'; }
      pushVersion('Resolved conflict: ' + c.title);
    } else {
      delete state.resolvedConf[id];
      var rec = state.answered.filter(function (x) { return x.conflictId === id; })[0];
      state.answered = state.answered.filter(function (x) { return x.conflictId !== id; });
      var back = rec && rec.question ? rec.question : C.conflictQuestions([c])[0];
      back.conflictId = id; back.dims = c.dims;
      state.questions.unshift(back);
      syncConflictBrief(c, false);
      var cl2 = state.checklist.filter(function (x) { return x.source === 'conflict:' + id; })[0];
      if (cl2) { cl2.done = false; cl2.status = 'unclear'; }
      pushVersion('Reopened conflict: ' + c.title);
    }
    renderAll(); touch();
  }

  /* ---------- AI pass ---------- */
  var aiToken = 0;
  function aiProvider(text) {
    return function (prompt, signal) {
      return Promise.resolve().then(function () {
        if (window.claude && typeof window.claude.use === 'function') {
          return window.claude.use('sample').then(function (sample) { return sample || null; }, function () { return null; });
        }
        return null;
      }).then(function (sample) {
        if (sample) return sample(prompt, { signal: signal, cache: false, modelTier: 'default' }).then(function (out) { return out.text; });
        return fetch('api/extract', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: text }), signal: signal }).then(function (res) {
          if (!res.ok) throw { code: 'http_' + res.status };
          return res.json();
        }).then(function (j) { return j && j.text !== undefined ? j.text : j; });
      });
    };
  }
  function applyAI() {
    var merged = AI.merge(state.base, state.aiAccepted, B.TBC);
    state.result = merged;
    state.brief = state.brief.filter(function (s) { return s.id !== 'aipoints'; });
    var sec = merged.brief.filter(function (s) { return s.id === 'aipoints'; })[0];
    if (sec) state.brief.push(clone(sec));
    var doneMap = {};
    state.checklist.forEach(function (c) { if (/^cai/.test(c.id)) doneMap[c.id] = c.done; });
    state.checklist = state.checklist.filter(function (c) { return !/^cai/.test(c.id); });
    merged.checklist.filter(function (c) { return /^cai/.test(c.id); }).forEach(function (c) { var x = clone(c); x.done = !!doneMap[c.id]; state.checklist.push(x); });
    state.questions = state.questions.filter(function (x) { return x.key.indexOf('ai:') !== 0; });
    merged.questions.filter(function (x) { return x.key.indexOf('ai:') === 0; }).forEach(function (x) { state.questions.push(clone(x)); });
    state.questions.sort(function (a, b) { return (b.weight || 0) - (a.weight || 0); });
  }
  function runAI() {
    if (!state.base || state.base.empty) { toast('Analyse a request first'); return; }
    if (state.aiBusy) return;
    var text = state.analysedText, token = ++aiToken;
    state.aiBusy = true; setAiUI();
    AI.run(text, aiProvider(text), { existing: state.base.items }).then(function (res) {
      if (token !== aiToken || text !== state.analysedText) return;
      state.aiBusy = false;
      if (!res.ok) state.aiMsg = { ok: false, text: res.message };
      else {
        var accepted = res.accepted.filter(function (a) { return state.aiDismissed.indexOf(a.quote) < 0; });
        accepted.forEach(function (a, i) { a.id = 'ai' + (i + 1); });
        state.aiAccepted = accepted;
        state.aiMsg = { ok: true, added: accepted.length, rejected: res.rejected };
        applyAI();
        pushVersion('AI pass: ' + accepted.length + ' added');
      }
      setAiUI(); renderAll(); touch();
    });
  }
  function dismissAI(id) {
    var a = state.aiAccepted.filter(function (x) { return x.id === id; })[0];
    if (!a) return;
    state.aiDismissed.push(a.quote);
    state.aiAccepted = state.aiAccepted.filter(function (x) { return x.id !== id; });
    if (state.aiMsg && state.aiMsg.ok) state.aiMsg.added = state.aiAccepted.length;
    applyAI(); renderAll(); touch(); toast('AI point dismissed');
  }

  function copyAll() {
    var r = state.result;
    if (!r || r.empty) return;
    var md = briefMd() + '\n---\n\n' + B.checklistToMarkdown(state.checklist) + '\n---\n\n## Questions for the client\n\n' + B.questionsToMessage(state.questions) + '\n';
    copyText(md, 'Brief, checklist and questions');
  }

  /* ---------- starting a session ---------- */
  function startSession(base) {
    aiToken++;
    state.base = base; state.result = base; state.analysedText = base.text;
    state.activeId = null; state.filter = 'all'; state.showAllQ = false;
    state.aiAccepted = []; state.aiMsg = null; state.aiBusy = false; state.aiDismissed = [];
    state.answered = []; state.replies = []; state.versions = []; state.sentOrder = null; state.deferred = {};
    state.knownExtra = []; state.replyDraft = ''; state.replyMsg = null; state.resolvedConf = {}; state.touched = {};
    state.conflicts = base.empty ? [] : C.detect(base.text, base);
    state.warnings = base.empty ? [] : warningsFor(base);
    state.briefTitle = defaultTitle(base);
    state.brief = clone(base.brief);
    var cs = conflictSection(); if (cs) state.brief.push(cs);
    state.checklist = state.conflicts.map(function (c) {
      return { id: 'cx' + c.id, text: 'Settle first: ' + c.title, status: 'unclear', group: 'Conflicts to settle first', done: false, source: 'conflict:' + c.id };
    }).concat(clone(base.checklist));
    state.questions = C.conflictQuestions(state.conflicts).concat(clone(base.questions));
    pushVersion('Analysed request');
  }

  function analyse() {
    var text = $('req').value;
    if (!text.trim()) { toast('Paste a client request first'); setView('edit'); return; }
    startSession(B.analyze(text));
    $('stale').hidden = true;
    state.tab = 'review';
    setView('marked');
    setAiUI(); renderAll(); touch();
  }
  function renderAll() { renderMarked(); renderSummary(); renderWarnings(); renderTabs(); renderPanel(); }

  function clearAll() {
    if (state.result && !state.result.empty && (state.replies.length || state.aiAccepted.length) && !state.clearArmed) {
      state.clearArmed = true;
      $('clear').textContent = 'Click again to clear everything';
      setTimeout(function () { state.clearArmed = false; $('clear').textContent = 'Clear'; }, 3500);
      return;
    }
    state.clearArmed = false; $('clear').textContent = 'Clear';
    aiToken++;
    $('req').value = '';
    state.result = null; state.base = null; state.analysedText = ''; state.brief = []; state.checklist = []; state.questions = [];
    state.conflicts = []; state.warnings = []; state.answered = []; state.replies = []; state.versions = []; state.aiAccepted = []; state.aiMsg = null; state.aiBusy = false;
    $('stale').hidden = true;
    setAiUI(); renderAll(); setView('edit'); persist();
  }

  function sampleChips() {
    return B.SAMPLES.map(function (s, i) {
      return h('button', { type: 'button', class: 'chip', text: s.title, data: { sample: i } });
    });
  }
  function loadSample(i) {
    $('req').value = B.SAMPLES[i].text;
    analyse();
  }

  /* ---------- saving in this browser ---------- */
  var persistTimer;
  function touch() { clearTimeout(persistTimer); persistTimer = setTimeout(persist, 250); }
  function persist() {
    try {
      if (!state.result || state.result.empty) { localStorage.removeItem(STORE_KEY); return; }
      localStorage.setItem(STORE_KEY, JSON.stringify({
        v: 3, text: state.analysedText, tab: state.tab, aiAccepted: state.aiAccepted, aiDismissed: state.aiDismissed,
        brief: state.brief, briefTitle: state.briefTitle, checklist: state.checklist, questions: state.questions,
        answered: state.answered, replies: state.replies, versions: state.versions, sentOrder: state.sentOrder,
        deferred: state.deferred, resolvedConf: state.resolvedConf, touched: state.touched, knownExtra: state.knownExtra, nextId: state.nextId
      }));
    } catch (e) { /* storage blocked or full: the tool still works, it just will not remember */ }
  }
  function isArr(x) { return Array.isArray(x); }
  function restore() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return false;
      var d = JSON.parse(raw);
      if (!d || d.v !== 3 || typeof d.text !== 'string' || !d.text.trim()) return false;
      var arrays = ['aiAccepted', 'aiDismissed', 'brief', 'checklist', 'questions', 'answered', 'replies', 'versions', 'knownExtra'];
      for (var i = 0; i < arrays.length; i++) if (!isArr(d[arrays[i]])) return false;
      var okBrief = d.brief.every(function (s) { return s && typeof s.id === 'string' && typeof s.title === 'string' && typeof s.body === 'string'; });
      var okQ = d.questions.every(function (q) { return q && typeof q.id === 'string' && typeof q.key === 'string' && typeof q.text === 'string'; });
      var okC = d.checklist.every(function (c) { return c && typeof c.id === 'string' && typeof c.text === 'string' && typeof c.group === 'string'; });
      var okR = d.replies.every(function (r) { return r && r.analysis && isArr(r.analysis.resolved) && isArr(r.analysis.deferred) && isArr(r.analysis.review) && isArr(r.analysis.newFeatures); });
      var okV = d.versions.every(function (v) { return v && typeof v.md === 'string' && v.stats; });
      var okA = d.answered.every(function (a) { return a && typeof a.key === 'string'; });
      if (!okBrief || !okQ || !okC || !okR || !okV || !okA) return false;
      var base = B.analyze(d.text);
      if (base.empty) return false;
      startSession(base);
      // the AI points are checked against the request again, so edited storage cannot smuggle a point in
      var props = d.aiAccepted.map(function (a) { return { kind: a.kind, status: a.status, label: a.label, quote: a.quote, question: a.ask }; });
      state.aiAccepted = AI.gate(base.text, props, base.items).accepted;
      state.aiDismissed = d.aiDismissed.filter(function (x) { return typeof x === 'string'; });
      state.result = AI.merge(base, state.aiAccepted, B.TBC);
      state.brief = d.brief; state.briefTitle = typeof d.briefTitle === 'string' ? d.briefTitle : defaultTitle(base);
      state.checklist = d.checklist; state.questions = d.questions; state.answered = d.answered; state.replies = d.replies;
      state.versions = d.versions; state.sentOrder = isArr(d.sentOrder) ? d.sentOrder : null;
      state.deferred = d.deferred && typeof d.deferred === 'object' ? d.deferred : {};
      state.resolvedConf = d.resolvedConf && typeof d.resolvedConf === 'object' ? d.resolvedConf : {};
      state.touched = d.touched && typeof d.touched === 'object' ? d.touched : {};
      state.knownExtra = d.knownExtra; state.nextId = +d.nextId || 1;
      state.tab = ['review', 'brief', 'checklist', 'questions', 'replies'].indexOf(d.tab) >= 0 ? d.tab : 'review';
      state.aiMsg = state.aiAccepted.length ? { ok: true, added: state.aiAccepted.length, rejected: [] } : null;
      $('req').value = base.text;
      return true;
    } catch (e) { return false; }
  }

  /* ---------- selecting evidence ---------- */
  function selectItem(id, opts) {
    state.activeId = id;
    var r = state.result;
    var card = effCards().filter(function (c) { return c.id === id; })[0];
    if (opts && opts.fromMark) {
      state.tab = 'review';
      if (state.filter !== 'all' && card && state.filter !== card.status) state.filter = 'all';
    }
    renderMarked(); renderTabs(); renderPanel();
    var target = document.querySelector(opts && opts.fromMark ? '.card[data-card="' + id + '"]' : 'mark.active');
    if (target && target.scrollIntoView) target.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (!r) return;
  }
  function goToQuestion(qid) {
    var idx = state.questions.map(function (x) { return x.id; }).indexOf(qid);
    if (idx >= Q_VISIBLE) state.showAllQ = true;
    state.tab = 'questions';
    renderTabs(); renderPanel();
    var el = document.querySelector('.q[data-qid="' + qid + '"]');
    if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('flash'); setTimeout(function () { el.classList.remove('flash'); }, 1300); }
  }

  /* ---------- events ---------- */
  function onPanelClick(e) {
    var t = e.target;
    var go = t.closest('.go');
    if (go && go.dataset.qid) { e.stopPropagation(); goToQuestion(go.dataset.qid); return; }
    var dis = t.closest('[data-dismiss]');
    if (dis) { e.stopPropagation(); dismissAI(dis.dataset.dismiss); return; }
    var cf = t.closest('[data-conflict]');
    if (cf) { toggleConflict(cf.dataset.conflict); return; }
    var tabBtn = t.closest('.linkbtn[data-tab]');
    if (tabBtn) { setTab(tabBtn.dataset.tab); return; }
    if (t.closest('[data-apply]')) { applyReply(); return; }
    if (t.closest('[data-sendq]')) { sendMessage('Message'); return; }
    var sr = t.closest('[data-samplereply]');
    if (sr) { state.replyDraft = SAMPLE_REPLIES[+sr.dataset.samplereply] || ''; state.replyMsg = null; renderPanel(); return; }
    if (t.closest('[data-clearreply]')) { state.replyDraft = ''; state.replyMsg = null; renderPanel(); return; }
    var ac = t.closest('[data-accept]');
    if (ac) { var parts = ac.dataset.accept.split(':'); acceptReview(parts[0], parts.slice(1).join(':')); return; }
    var chip = t.closest('[data-filter]');
    if (chip) { state.filter = chip.dataset.filter; renderPanel(); return; }
    var sample = t.closest('[data-sample]');
    if (sample) { loadSample(+sample.dataset.sample); return; }
    var del = t.closest('[data-del]');
    if (del) {
      state.checklist = state.checklist.filter(function (c) { return c.id !== del.dataset.cid; });
      renderTabs(); renderPanel(); touch(); return;
    }
    var dq = t.closest('[data-delq]');
    if (dq) { state.questions = state.questions.filter(function (x) { return x.id !== dq.dataset.delq; }); renderTabs(); renderPanel(); touch(); return; }
    if (t.closest('#moreQ')) { state.showAllQ = true; renderPanel(); return; }
    var card = t.closest('.card.link');
    if (card) selectItem(card.dataset.card, {});
  }
  function onPanelChange(e) {
    var t = e.target;
    if (t.type === 'checkbox' && t.dataset.cid) {
      var c = state.checklist.filter(function (x) { return x.id === t.dataset.cid; })[0];
      if (c) { c.done = t.checked; renderPanel(); touch(); }
    }
    if (t.tagName === 'SELECT' && t.dataset.cmp) {
      if (t.dataset.cmp === 'cmpA') state.cmpA = t.value; else state.cmpB = t.value;
      var keepOpen = true;
      renderPanel();
      var d = document.querySelector('details.hist:last-of-type'); if (d && keepOpen) d.open = true;
    }
  }
  function onPanelInput(e) {
    var t = e.target;
    if (t.classList.contains('txt') && t.dataset.cid) {
      var c = state.checklist.filter(function (x) { return x.id === t.dataset.cid; })[0];
      if (c) { c.text = t.value; touch(); }
    }
  }

  function init() {
    $('panel').addEventListener('click', onPanelClick);
    $('panel').addEventListener('change', onPanelChange);
    $('panel').addEventListener('input', onPanelInput);
    $('panel').addEventListener('keydown', function (e) {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.card.link')) { e.preventDefault(); selectItem(e.target.dataset.card, {}); }
    });
    $('tabs').addEventListener('click', function (e) {
      var b = e.target.closest('[data-tab]');
      if (b) setTab(b.dataset.tab);
    });
    $('tabs').addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      var ids = tabDefs().map(function (d) { return d.id; });
      var i = ids.indexOf(state.tab) + (e.key === 'ArrowRight' ? 1 : -1);
      i = (i + ids.length) % ids.length;
      setTab(ids[i]);
      var nb = $('tab-' + ids[i]); if (nb) nb.focus();
    });
    $('marked').addEventListener('click', function (e) {
      var m = e.target.closest('mark');
      if (m) selectItem(m.dataset.id, { fromMark: true });
    });
    $('marked').addEventListener('keydown', function (e) {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('mark')) { e.preventDefault(); selectItem(e.target.dataset.id, { fromMark: true }); }
    });
    $('viewMarked').addEventListener('click', function () { setView('marked'); });
    $('viewEdit').addEventListener('click', function () { setView('edit'); });
    $('analyse').addEventListener('click', analyse);
    $('ai').addEventListener('click', runAI);
    $('clear').addEventListener('click', clearAll);
    $('req').addEventListener('input', function () {
      $('stale').hidden = !(state.result && $('req').value.replace(/\r\n?/g, '\n') !== state.analysedText);
    });
    $('req').addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); analyse(); }
    });
    // Pasting into an empty box analyses straight away.
    $('req').addEventListener('paste', function () {
      var wasEmpty = !$('req').value.trim();
      if (wasEmpty) setTimeout(function () { if ($('req').value.trim().length > 15) analyse(); }, 0);
    });
    $('fallbackClose').addEventListener('click', function () { $('fallback').hidden = true; });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') $('fallback').hidden = true; });
    var s = $('samples');
    sampleChips().forEach(function (c) { s.appendChild(c); });
    s.addEventListener('click', function (e) {
      var b = e.target.closest('[data-sample]');
      if (b) loadSample(+b.dataset.sample);
    });
    window.addEventListener('pagehide', persist);
    if (restore()) { setView('marked'); setAiUI(); renderAll(); }
    else loadSample(0);
  }

  init();
}());
