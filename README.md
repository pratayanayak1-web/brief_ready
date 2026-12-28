# BriefReady

Paste a vague client request. BriefReady separates what is **confirmed** from what is **unclear**, **missing** and **conflicting**, quotes the client's own words as evidence, and produces an editable brief, a deliverables checklist and a prioritised list of questions. When the client answers, paste the reply and the brief fills itself in, with a quote for every answer.

Final Round submission. Built by Prataya Nayak (solo participant).

## Use it (no login, no install)

Open the live link, or open `dist/index.html` in any browser. The page opens with an example already analysed.

1. **Paste** the client's message under *Edit or paste* and press **Analyse request**.
2. **Review**. Conflicts and risk come first, then every point marked Confirmed, Unclear or Missing with its quote.
3. **Send the questions.** *Questions for client* → **Copy as message**. Conflicts are asked first.
4. **Paste the reply** in the *Client reply* tab and press **Apply reply** (or **Insert an example reply**). The brief, checklist, counts and risk update, and *What changed* shows the before and after. Compare versions at the bottom of the tab.
5. Optional: **Find more with AI** asks an AI service for extra points. Each one must quote the request word for word or it is discarded.

Your work is saved in this browser (localStorage) and restored on reload. **Clear** wipes it (press twice if you have replies).

## The three Final Round improvements

| # | Improvement | Where |
|---|---|---|
| 1 | AI-assisted extraction behind the quote check | `src/ai.js`, `api/extract.js`, button in the app |
| 2 | Client reply loop with version history and compare | `src/replies.js`, *Client reply* tab |
| 3 | Conflict and risk detection | `src/conflicts.js`, top of *Review* |

### 1. AI pass
The model only proposes points `{kind, status, label, quote}`. `gate()` keeps a point only if the quote is found in the request (exact, or after normalising case, quotes and spaces; the stored quote is always the literal slice), the label contains no number missing from the quote, and the point is not a duplicate of a rule-found or earlier AI point. Everything else is counted and shown under *Why were some discarded?*. The request is sent as data, never as instructions, and AI text is only ever shown with `textContent`.

Providers (`aiProvider` in `src/app.js`):
- Inside Claude (published artifact): the page's own Claude access (`sample` capability). No key needed. The viewer is asked to allow it once.
- Elsewhere: `POST api/extract` (`api/extract.js`, a serverless function). Set `ANTHROPIC_API_KEY` (and optionally `BRIEFREADY_MODEL`) on the host. The prompt is built on the server, the text is size-limited and there is a per-address rate limit.
- Neither available, a timeout, a refusal or unreadable output: a banner says so and the rule-based results stay exactly as they were.

### 2. Client reply loop
`analyseReply()` splits numbered answers (1., 2.) and matches them to the questions in the order they were sent; unnumbered replies are matched by content. A To-be-confirmed line is replaced only if a sentence of the reply really answers it (budget, deadline, pages, technology, hosting, revisions, support, current site, audience, goal, content, design, "that is all the features"). Then:
- "I will get back to you", "not sure", "which do you recommend" resolve nothing; "not sure" keeps the question open and marks it *Client unsure*.
- "Up to you" resolves design, technology, hosting, content, pages and support as *left to you*; it does not resolve budget or deadline.
- A numbered answer it cannot classify is shown for you to accept or ignore, never guessed.
- User edits to the brief and checklist are never overwritten.
- Every applied reply, AI pass or conflict change saves a version; any two can be compared line by line.

### 3. Conflicts and risk
`detect()` flags urgent vs large scope, low budget vs payments/AI/large scope, "simple" vs a long feature list, one page vs many pages, two site builders, iOS only vs Android, no-code vs custom, a famous platform ("like Uber") on a small budget or deadline, and two different deadlines, budgets or page counts. Each conflict shows its literal quotes and becomes a high-priority question. Risk points: 30 per high conflict, 15 per medium, 8 per important decision still open, up to 10 for large scope and 10 for vague wording; low under 25, medium under 55, high from 55. Thresholds are listed at the top of `src/conflicts.js`.

## How the rule engine works

`src/engine.js` has no dependencies and no network calls. It extracts items with exact character offsets, flags vague wording, verifies that every quote is a literal slice of the request (anything unprovable is demoted to Missing), checks a registry of decisions every brief needs, and generates a brief that reads only Confirmed items.

## Run, test, build

```
npm test                 # runs test/*.test.js   (50 tests, Node 18+, no packages to install)
node build.js            # writes dist/index.html and dist/artifact.html
node eval/run-eval.js score   # scores the 30-request AI evaluation
```

Open `dist/index.html`. To serve the optional AI endpoint, deploy the repository to Vercel with `ANTHROPIC_API_KEY` set; the page calls `api/extract` on the same host.

## Layout

```
src/engine.js      rule engine
src/conflicts.js   conflicts and risk
src/replies.js     client reply matching, brief merge, line diff
src/ai.js          AI prompt, parser, quote gate, merge
src/app.js         interface and state
src/style.css, src/template.html
api/extract.js     optional serverless AI endpoint
build.js           inlines everything into dist/
eval/              30 requests, prompt generator, scorer, model replies and results
test/              engine, conflicts, replies, ai, api tests
```

## Known limits

- Rule-based reading is English only and works best on plain business wording.
- Reply matching is conservative on purpose: a reply phrased unusually may need a click on *Count it as the answer*.
- Conflict thresholds are judgement calls, documented and tunable, not statistics.
- Currency conversion in the budget rule uses fixed approximate rates.
- Saved state lives in one browser; there is no sync and no download button (the hosted frame blocks downloads), so use the copy buttons.
- The AI pass needs Claude access in the viewer's account or a configured server; otherwise only the rule-based analysis runs.
