# Thread X-ray

Which fediverse servers know which replies in a Mastodon thread? Thread X-ray answers that from the browser, by querying ActivityPub data as RDF with [Comunica](https://comunica.dev/).

**Live page:** https://rubensworks.github.io/comunica-mastodon-prototype/

## What it does

Paste a link to any public post, or pick one of the examples, and choose a mode:

- **Comunica** (default): Comunica reads each server's ActivityPub documents and follows the reply links across servers. Needs a proxy, see below.
- **Mastodon API only**: asks the post's own server through its REST API. Works without a proxy, but shows only what that one server knows.

The X-ray finds the thread's root and compares four views of the thread:

| View | How | Engine |
| --- | --- | --- |
| Home server's list | The thread's `context` collection ([FEP-7888](https://w3id.org/fep/7888), [FEP-f228](https://w3id.org/fep/f228)) on the root's server | Comunica |
| Reply walk | `<root> (as:replies\|as:first\|as:next\|as:items)+ ?node` across all servers, streamed: each reply shows as soon as its document arrives | Comunica link traversal |
| Origin API | Mastodon's `/api/v1/statuses/:id/context`, plain JSON | `fetch` |
| Your server | Optional: what your own server knows after signing in | `fetch` |

Each post the walk missed is then checked on its own server to explain why: the server needs signed requests, the post is deleted, an ancestor was unreachable, or no parent listed it.

Every run updates the address bar (`?post=<link>`, plus `&mode=api` in API mode), so a result can be shared as a link. The SPARQL queries are shown on the page under "How it works". The examples are listed in `src/examples.js`.

## Findings

The [findings page](https://rubensworks.github.io/comunica-mastodon-prototype/findings.html) shows 37 threads sampled from the trending posts of eight large servers on 2026-12-27:

- Following `replies` links anonymously reached 71% of 542 replies.
- 19% sat on 72 servers that refuse unsigned requests (authorized fetch). In 10 of the 37 threads, the root post itself needs a signed request.
- The root server's `context` collection lists a whole thread in about 1 request. Walking `replies` collections takes about 67.
- Across the 27 threads that had a `context` collection, the walk found only 1 reply the collection missed.

## Why Comunica mode needs a proxy

Mastodon sends CORS headers on its REST API, but not on ActivityPub documents such as statuses, `replies` and `contexts`. A browser cannot read those directly, so Comunica mode goes through a proxy. The page uses, in this order: the local proxy that serves it, a proxy URL saved on the page, or the hosted proxy set in `src/config.js` (the live page uses a Cloudflare Worker at `thread-xray-proxy.rubensworks.workers.dev`). Without any of them, Comunica mode explains this and offers the Mastodon API mode instead.

[`proxy/`](proxy/) holds the proxy as a Cloudflare Worker, with deploy steps. To run every view locally instead:

```sh
npm ci
npm start   # builds the app and serves it, plus a proxy, on http://localhost:8787
```

The page detects the local proxy automatically. The local proxy runs the same code as the Worker: it only forwards to public `https` hosts, only passes on JSON, only answers the origins in its allowlist (`XRAY_ALLOWED_ORIGINS` adds more), and identifies itself with a generic user agent (`XRAY_USER_AGENT` changes it). On the GitHub Pages site, you can paste the URL of a proxy you run, such as `http://localhost:8787/proxy?url=`.

## Signing in

Signing in is optional. The page registers an app on your server with the scopes `read:search read:statuses` and uses PKCE. The token stays in your browser's `localStorage`, and signing out revokes it. Your server then:

- adds its own view of the thread;
- fetches replies that need signed requests, through `/api/v2/search?resolve=true`. Your server signs those requests, so no keys are ever in the browser.

## Development

```sh
npm run dev       # Vite dev server on :5173; for live mode, also run `npm run proxy`
                  # and paste http://localhost:8787/proxy?url= as the proxy URL
npm test          # core logic against a mock fediverse, and the proxy
npm run build && npm run e2e   # Playwright: both modes, with and without a proxy, mock sign-in, sign out
```

`npm run e2e` takes `XRAY_REAL=1`, which also runs one of the examples against the real fediverse, and `SHOTS=<dir>`, which saves screenshots.

`npm run collect` records new threads into `public/data/threads.json`. It samples trending posts, runs the X-ray on one thread at a time with pauses in between, and keeps only thread structure. Servers other than the eight trend sources are renamed to numbered pseudonyms. Usernames, links and post text are never stored.

## Notes for Comunica

Things this prototype ran into:

- In browsers, Comunica cuts its `Accept` header to 128 bytes (`maxAcceptHeaderLengthBrowser`) and ends it with `*/*;q=0.1`. Rails treats any `Accept` header containing `, */*` as a browser and serves HTML, so Mastodon returns its web page instead of ActivityStreams. `src/core/fetcher.js` replaces the header with `application/activity+json` for document requests.
- In link traversal 0.8.0 with current base packages, the nested path `(as:replies/as:first/as:next*/as:items)+` fails with "operation type nodes", because link traversal's config predates base's `actor-query-operation-nodes`. The X-ray uses the alternative path above. A fix is on the `claude/mastodon-traversal-fixes` branch of comunica-feature-link-traversal.
- Two things stopped the original walk query (the path joined with `?reply as:inReplyTo ?parent`) from streaming; it emitted every result only once the traversal had ended:
  - `PathVariableObjectIterator` keeps at most 16 sub-operations open, and under traversal none of them end until the traversal does. Fixed on the `claude/loving-knuth-bxoft8` branch of comunica/comunica: no cap when the `traverse` flag is set.
  - The planner picks nested-loop joins (their cost model says `blockingItems: 0`), but under traversal each left binding's pass over the right side only ends with the traversal, and later results queue behind it.
  The X-ray avoids both: the path only steers the traversal, and a UNION of plain triple patterns returns each reply's data (`QUERIES.walk`).
- Comunica fetches the ActivityStreams JSON-LD context again for almost every query: 39 times for three threads. From Cloudflare Workers, www.w3.org answers 403, which breaks every query. `src/core/contexts.js` bundles the common contexts and the fetcher serves them locally. A built-in cache for well-known contexts would help every Comunica user on ActivityPub data.
