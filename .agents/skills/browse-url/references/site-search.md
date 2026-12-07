# Site search — predefined searches

Use when the request is "search <site> for <topic>" or "find <topic> on
<site>". Open the search URL directly with the query in the URL; the
input selector is only a fallback when the URL form fails. Never work
the URL or the selector out by hand again.

`{q}` is the query, URL-encoded (`encodeURIComponent`).

| Site | Search URL | Fallback input | Login | Default |
|---|---|---|---|---|
| X | `https://x.com/search?q={q}&src=typed_query&f=live` | `input[enterkeyhint="search"]` on `https://x.com/home`, press Enter | yes (operator's Chrome) | Latest |
| Hacker News | `https://news.ycombinator.com/search?q={q}` | `input[name="q"]` on `https://news.ycombinator.com/news`, press Enter | no | relevance |
| LinkedIn | `https://www.linkedin.com/search/results/all/?keywords={q}&origin=QUERY_SUGGESTION&position=0` | none (query is in the URL) | yes (operator's Chrome) | all |

## X tabs

`f=live` (Latest) is the default: newest posts on a topic. Switch when
asked:

| Want | Add |
|---|---|
| popular posts | `f=top` |
| people | `f=user` |
| media | `f=media` |

Narrow noise in the query itself: `lang:en -filter:replies`, or name the
accounts `(OpenAI OR Anthropic)`.

## Readiness

Wait for the results before reading, then verify with a fresh read:

- **X:** `page.waitForFunction(() => document.body.innerText.includes('Search timeline'))`, then about 3s for posts to render. Read `document.body.innerText` from `Search timeline` to `Search filters`; the `article[data-testid="tweet"]` selector has returned nothing on this path (2026-12-07).
- **Hacker News:** `page.waitForSelector('.athing')`. Title is `.titleline > a` (href is the story URL), score `.score`, comments the last `a` in the sub row.
- **LinkedIn:** `.reusable-search__result-container`. A login wall or bot check → `handoff`, never retry-loop.

## Output (goes to WhatsApp or Telegram)

A Markdown list of linked subjects only — nothing else per item:

```markdown
- [Subject line](https://…)
```

1. **Cap: 10 results.** Most relevant, or newest for X Latest.
2. **Topic match only:** keep a result when its subject contains a word of
   the query (case-insensitive). A bare broad word like "AI" matches
   too much: tighten with a narrower query rather than listing noise.
3. **Drop:** ads/sponsored, replies, reposts of the same story (keep the
   first), and off-topic language unless the query is that language.
4. **No scores, counts, handles or commentary** in the list, unless asked.
5. **Order:** one group per site, headed by the site name, when more than
   one site was searched.
6. **Empty:** one line — "No results on <site> for <topic>." — and stop.

One line may precede the list to say what was searched. Nothing follows
it except the tab report the skill already requires.

## DeepSeek chat — general-info follow-ups (price, features, pros vs cons)

Use when a follow-up asks **price**, **features**, or **pros vs cons**
about a thing already identified (an item in a photo, a product, a
service). Ask DeepSeek chat instead of guessing from memory
(2026-12-07: "Price?" after a thermo-pot photo got a memory estimate).

| Site | URL | Input | Login |
|---|---|---|---|
| DeepSeek chat | `https://chat.deepseek.com/` | `textarea` with placeholder `Message DeepSeek`, press Enter | yes (operator's Chrome) |

### Question wording

- Name the item exactly as identified (brand, model, size).
- Name the kind of question: current price / features / pros and cons.
- **Country and currency: only if the user gave one.** No default.
  Never add one.
- Ask for a short answer in a Markdown list.

### Web search toggle

The `Search` pill beside the input (next to `DeepThink`) turns web
search on. It has no `aria-pressed`; confirm its state in a
`snapshot()` before sending.

| Question | Web search |
|---|---|
| price | on |
| features, pros vs cons | off |

### Readiness

Wait until the reply stops streaming: the send button is disabled and
the message text is stable across two reads about 2s apart. Read the
last assistant message.

### Output

- Condensed to the main points; a Markdown list when the answer is a
  list (the WhatsApp / Telegram rule above).
- One line says the answer came from DeepSeek chat, and whether web
  search was on.
- Not logged in → stop and say so; no retry, no sign-in attempt.
- DeepSeek may still be out of date: say so when it gives no source.
