# Traversodon

From server-driven to client-driven reading. On Mastodon, your view of a thread is whatever copies your server received. Traversodon is a fediverse client that instead reads profiles, posts, boosts and whole threads from the servers they live on, by querying their public ActivityPub documents as RDF with [Comunica](https://comunica.dev/). A reachability check shows which servers know which replies. Accounts on servers with ActivityPub's client-to-server API, such as [Hermit Crab](https://github.com/rubensworks/hermit-crab.js) sites, can also post, edit and delete from it.

The name combines link traversal with the "-odon" (tooth) ending of mastodon; Traversodon is also a real Triassic animal, a distant mammal relative.

**Live page:** https://traversodon.rubensworks.net/

## The client

Pick an example thread or profile, or paste a post link, a profile link or `@user@server`. The client opens over the page and works like a small Mastodon client: click through from a profile to a post, to a reply, to its author on another server, and back. **Exit** in the top left returns to the examples; the browser's back and forward buttons work, and every view has its own link (`?post=<link>`, `?profile=<link>`, `?home=<link>`, or `?home=local` for your timeline; `?discover=<link>` and `?tag=<name>&in=<link>` for discovery).

What each view reads, all with Comunica through one shared cache:

| View | Documents | How |
| --- | --- | --- |
| Profile | The actor, its `outbox`, `followers` and `following` collections | Comunica queries; profile fields are `schema:PropertyValue` |
| Posts | Outbox pages: `Create` activities embed the post, `Announce` (boost) activities only name it | One query per page, plus one query per boosted post on its own server once its card nears the screen |
| Home | The profile's `following` collection, then each followed actor, its outbox and outbox pages | One query per document; the outboxes are merged in the client |
| Discover | Like Home, back to a week ago, plus each followed account's `following` collection, page by page | On request only: one query per document for the hashtags (`as:tag`) of public posts, and for the members of each list; ranked in the client |
| Hashtag | The outboxes of a profile and the accounts it follows, back to a date | The outbox pages are filtered and merged in the client, newest first |
| Counts | A post's `replies`, `likes` and `shares` collections | The totals the post embeds; for replies without one, the members of the `replies` collection, once the card nears the screen |
| Who boosted or favourited | A post's `shares` or `likes` collection, and the actor of each activity in it | On a click on the count: one query per collection page, then each account's actor |
| Thread | The post and its ancestors, then the root server's thread list if it has one, otherwise every `replies` collection across servers | Comunica for the list and for each listed post on its own server; Comunica link traversal otherwise. Replies show together once the thread has loaded, or 3 s after the first one arrived, each with the time it took. Later ones that would land between replies on screen wait behind a button, and the thread stops waiting for servers that take more than 5 s |

The bar at the top shows what Comunica is doing: requests made, requests in flight, servers contacted, requests per second and a short history. Clicking it opens **Under the hood**, with each Comunica query (and its SPARQL), how often it ran and how many results it gave, plus the latest requests with their status and timing. On wide screens that panel stays open beside the column.

**Queries** at the top of each view opens the queries behind it:

- **Queries**: each Comunica query the view ran, grouped by what it is for, with its SPARQL, how often it ran, how many results it gave, and the documents it ran over. Queries answered from memory, such as an author another view already read, are counted apart.
- **Documents**: every document the view read, per server, with its status, whether it came directly, through the proxy or from the cache, and what it was read for. Answers from Mastodon's API and WebFinger are listed too, marked as plain JSON, since they are not RDF.
- **Console**: SPARQL over the documents the view read, as one federated Comunica query with their URLs as sources. It reads them through the app's fetcher, whose cache already holds them, so this usually makes no requests. It runs on an engine of its own, so it never overlaps a view's query (see the notes below). **Link traversal** instead runs the query with Comunica link traversal from the documents you name, by default the first one the view read, and follows the links in triples that match the query's patterns, up to 200 documents or a minute. A few examples are built in, and any query of the view opens in the console with **Edit in console**. Updates are refused.

The panel makes no requests and draws nothing until it is opened: each view only records the labels and SPARQL of its queries and the addresses of its documents, the panel's code loads on the first open, and it draws only while open. Closing it stops a running console query.

Some things the client cannot read anonymously, and it says so on the page:

- mastodon.social and a few others answer HTTP 401 to unsigned requests for actor documents. The profile header then comes from the server's Mastodon API (`/api/v1/accounts/lookup`, or `/api/v1/accounts/<id>` for actor URLs such as `/ap/users/<id>` that hold no username), labelled as such; the posts are still read with Comunica.
- Servers with authorized fetch (infosec.exchange, GoToSocial by default) also refuse outboxes and posts. Boosts of such posts show as unreadable.

Mastodon embeds the totals of a post's `likes` and `shares` collections in the post, but its `replies` collection states no total. It embeds a first page with the replies of the author, continues them on a second page, which is often empty, and then links to a page of up to 60 replies of others. A reply count therefore takes one or two requests per post, which the client makes only once a card nears the screen, and shows as, for example, 120+ when more pages follow. It counts the public replies the server lists. On @TechConnectify@mas.to, the 12 newest posts took 15 requests, and 10 of the counts equalled those of Mastodon's API. Posts that embed the total of their `replies` collection, as Hermit Crab does, need no request.

A click on the boost or favourite count of a post lists the accounts, if the server publishes them. ActivityPub defines the `shares` and `likes` collections as the Announce and Like activities a post received, but Mastodon publishes only their number, and the client says so. Hermit Crab publishes each activity with its actor. On a home timeline, boosts are also Announce activities in the outboxes of the followed accounts, so a post that several of them boosted shows once, with all of them named, at no extra request, and its boost count lists them when the server does not.

Boosts are read with one Comunica query per boosted post rather than with link traversal: traversal would also follow the links inside each boosted post (activities, collections), which costs requests without adding anything to the timeline. A boosted post is only fetched once its card comes within half a screen of the viewport, or at once if it is among the first 10 posts waiting behind the new posts button of the home timeline.

## Home timeline

Enter a profile link or `@user@server` under **Read your home timeline** on the landing page, which remembers it on this device, or click **Home timeline** on any profile. The client reads the profile's `following` collection page by page, then the outbox of each followed account and of the profile itself, and merges them newest first. There is no sign-in: most servers publish whom an account follows, and each post comes from its own server.

A post only shows once no outbox can still hold a newer unread post. The outbox whose oldest read post is the newest sets that horizon, and the client reads its next page until 10 posts are final. Scrolling near the end of the list shows 10 more, as does **Show older posts**. The profile's own posts are read first and are usually older than those of the accounts it follows, so post-shaped placeholders stand in until half of those accounts have answered, or 3 seconds after the first of them has posts, and boosted posts on the first screen are read before it is painted. Nothing on the screen moves while the timeline loads: a post from a late outbox that would land on or above the screen waits behind a **Show N new posts** button, which shows the timeline from the top, and posts on the screen stay even when a late outbox now precedes them. Below the screen, posts are inserted in place. Images and videos take the size their server states before they load, and a card above the screen that changes height, such as a boosted post that loads, scrolls the page by as much. Accounts start as soon as their page of the following list arrives, at low priority, so the pages that fill the visible timeline go first.

The client remembers for a day, on this device only, what it learned about each followed account: its name and avatar and its first outbox page, or why it could not be read. A later visit reads the following list, then goes straight to each remembered first page, so it needs about one request per account instead of three. Within a visit, once a server refuses unsigned requests for one actor, the other accounts there come from its Mastodon API; after two refused outboxes and none read on a server, its other accounts are listed as unreadable without asking.

While the tab is open and visible, the client checks the first outbox page of each account it could read again, and new posts wait behind the **Show N new posts** button like late ones. How often depends on how often the account posts, from the dates on its newest page counted up to now: every 5 minutes for an account that posts once an hour, and otherwise in proportion to the square root of that rate, between every 2 minutes and every hour. For a given number of requests, that makes new posts show soonest on average. A check that fails waits twice as long as the last one. Checks ask the browser's cache to revalidate, so servers that send an `ETag` or `Last-Modified`, such as Mastodon, Misskey and nginx, answer an unchanged page with a 304 without a body, also through the proxy, and a page that did not change is not parsed again. When every post on a first page is new, up to 3 more pages are read, so that none is skipped.

On @TechConnectify@mas.to (56 readable accounts on Mastodon servers and Flipboard, all read through the proxy), that comes to about 180 checks an hour, where checking every account every 5 minutes would take 672. In 30 minutes with the tab open on 2027-01-02, 63 requests found 3 new posts. Of the 62 pages the proxy read, 48 came back as 304s, and 8 of the 14 full answers came from Flipboard, which sends no validators.

Measured on 2027-01-01 through the local proxy, before the request savings above:

| Profile | Follows | First posts | All accounts read | Requests | Readable |
| --- | --- | --- | --- | --- | --- |
| @TechConnectify@mas.to | 75 | 3 s | 25 s | 266 | 53 to 55 |
| @Gargron@mastodon.social | 771 | 3 s | 7 min | 2,841 | 594 |

Reading every account of a large following list is slow because the client asks each server for at most two documents at a time, and about a third of those 771 accounts are on mastodon.social. What it misses:

- Accounts on servers that also refuse unsigned requests for outboxes (authorized fetch) are listed as unreadable. For actors that mastodon.social refuses, the client takes the name and avatar from its Mastodon API and reads the outbox anyway.
- Posts for followers only, which are not in public outboxes. Replies to accounts you do not follow do show, unlike on Mastodon.
- Profiles that hide whom they follow only show their own posts.

## Your timeline: following in the browser

The home timeline above needs a profile whose following list is public. **Your timeline** (`?home=local`, linked from the landing page) needs no account on any server: it reads the accounts you follow in this browser, with the same machinery: the lazy merge, the first paint, the new posts button and the checks for new posts.

- **Add to your timeline** on a profile adds that account, and the same button removes it again. The account is not told.
- A profile's home timeline offers to add the profile and every account it follows. On your timeline, **Add with whom they follow** does the same for any `@user@server` or profile link, and **Add** adds one account.
- **Export** downloads the list as an ActivityStreams `OrderedCollection` of actor IRIs, the shape of a `following` collection. **Import a file** takes such a collection (an export, or a saved following collection), a JSON list, or the `following_accounts.csv` that Mastodon exports, which holds handles. A handle gets its actor from WebFinger when the timeline first reads it, and the list keeps that actor.
- Changes show at once: a removed account's posts leave the screen, and an added account's posts join like a late outbox, behind the new posts button when they would land on or above the screen. A change in another tab of the same browser shows too.

The list is kept in `localStorage` under `traversodon:follows`, so it stays in this browser: export it, or copy a link with it (see [the home screen app](#the-home-screen-app)), to move it to another one. Posts for followers only stay out of reach, since nothing signs the requests.

## Discovery

**Discover** on a profile, or the link under a home timeline, opens two views that no server computes for you. Each part runs in the browser only when asked, and says first about how many requests it will take. Both also work for the accounts followed in this browser (`?discover=local`).

- **Hashtags they use**: the hashtags in the public posts of the last 7 days by the profile and the accounts it follows, ranked by how many of the accounts used each, then by posts. Each outbox is read from its own server, newest first, until its posts are older than a week. A hashtag opens the **hashtag view** (`?tag=<name>&in=<profile>`), with those posts newest first and a button to search a week further back. A post shows once no outbox can still hold a newer unread post, so posts only join at the end of the list. Like Mastodon's hashtag timelines, it leaves out boosts and unlisted posts (public only in `cc`); posts for followers are not in outboxes anyway. Hashtags in posts open this view too: among the accounts of the view they are in, or of the profile remembered for the home timeline, and otherwise on their server.
- **Accounts they follow**, or friends of friends: the first page of each followed account's `following` collection, which on Mastodon holds its 12 most recent follows, ranked by how many of the accounts follow someone, then by how recently. Accounts that set `discoverable` to false or moved (`movedTo`) are left out, as Mastodon leaves them out of its suggestions. **One more page** reads further back in each list, and **Whole lists** reads them to the end, at the cost the button estimates.

While outboxes or lists are read, both parts draw their ranking so far every second, so the first hashtags or accounts show within seconds and settle as the rest arrives; accounts that opted out of discovery are only left out at the end, once the candidates themselves are read.

A `following` collection that states a size but lists nobody is hidden (Mastodon's "hide your network"), and the view counts those. Servers also limit the requests from one address: Mastodon allows 300 requests for pages (any URL with `page`, `max_id`, `min_id` or `since_id`, so every outbox and following page) per 15 minutes from one IP address. Through the hosted proxy, everyone's requests come from the proxy's address, so a profile that follows many accounts on one server, such as 145 of 493 on mastodon.social, can use that up. A server that answered 429 is not asked again by the view, which keeps what it read, says which lists and outboxes stopped early, and warns before a run that would read more than 150 pages from one server. Accounts are read like the home timeline reads them, and what it remembers about each for a day is shared both ways.

**Compare with the server's hashtag timeline**, under the hashtag view of a profile, reads the same hashtag from the profile's own server (Mastodon's `/api/v1/timelines/tag/<name>`, back to the same date) and says which posts both have, which the server does not list, and which it lists that the search could not read.

### Compared with what a Mastodon server shows

Mastodon computes hashtag timelines (`TagFeed`) and friends-of-friends suggestions (`AccountSuggestions::FriendsOfFriendsSource`) with SQL over its own database. That database holds the posts that reached the server, and only the follows that involve one of its own accounts: a server learns whom a remote account follows only when that account follows someone on the server. Measured on 2027-01-02 for @TechConnectify@mas.to, who follows 75 accounts, 72 of them on other servers.

Suggestions:

| Source | Follows ranked | Cost | Its top 20 |
| --- | --- | --- | --- |
| mas.to's database, which its suggestions query reads | 970, of which 812 are follows of the 72 remote accounts: 2% of their 40,443 | none for the client | all on mas.to, none in the reference top 20 |
| Discover, most recent follows | 551, in 50 lists | 119 requests and 14 s once the accounts were read; 252 requests and 35 s from the start in the browser, through the hosted proxy | 1 in the whole-list top 20 |
| Discover, whole lists | 20,977, in 50 lists | 1,725 requests, 4.5 min, until mastodon.de asked for fewer requests | 14 in the reference top 20 |
| Reference: 64 lists read through each server's Mastodon API, up to 3,200 follows each | 22,850 | 399 requests, 80 follows per page | |

The server can only suggest accounts on itself, because those are the only follows of remote accounts it knows. Reading the lists from each account's own server finds the accounts most of them follow wherever they are, but it costs 1,725 requests from one browser, where a crawler on the server could read each list once for all its users. One account follows 15,456 others, which alone makes half of the roughly 2,650 requests that the button estimated: after 348 pages of 12, mastodon.de answered HTTP 429 (too many requests), and the view says which lists stopped before their end. Lists that long are out of reach for a browser at Mastodon's page size. For a profile that follows 493 accounts, 145 of them on mastodon.social, the first page of every list took 1,474 requests and 2.3 minutes read directly from one machine, with no 429. Ranking only the lists of the 100 most recently followed accounts would have kept 12 of the top 20 (200 accounts: 13; 50: 10), which is why the view reads them all and draws the ranking as it fills instead of stopping early. The 12 most recent follows answer another question, whom they followed lately: that ranking shares 1 account with the whole-list one, which is why the view offers the whole lists. 14 of the 75 accounts are on servers that refuse unsigned requests, such as hachyderm.io, infosec.exchange and journa.host, so their lists stay unread; the reference read those through the Mastodon API, which is why the whole-list ranking matches 14 of its top 20 and not all.

Hashtags: a week of posts of the same 75 accounts took 268 requests (10 for the following list, about 3 per account to reach its first page, 40 for further pages of busier outboxes); 30 days took 447. For the 4 hashtags whose mas.to timeline could be read back a whole week, mas.to listed every post the search found (68 of 68), among 494 from accounts TechConnectify does not follow. For @scalzi@mastodon.social, who follows 89 accounts, a week took 293 requests, and mastodon.social listed all 31 posts found for the 8 top hashtags; #writerscoffeeclub had 457 posts there that week, 9 of them by accounts Scalzi follows. That is expected: a server receives the posts of the accounts its users follow. In both samples, no hashtag of the week was used by more than one of the accounts, so the ranking mostly shows which accounts tag their posts, such as a news account for TechConnectify. What traversal adds for hashtags is the circle (only the accounts someone follows, a filter Mastodon's hashtag timelines do not have), posts from before anyone on the server followed an account, and no need for an account anywhere. What it costs is a few hundred requests for a week of posts, where the server answers in one.

## The server's thread list, and when traversal is still needed

Since version 4.4, Mastodon crawls a thread's replies on the root's server and publishes what it found as the root post's `context` collection ([FEP-7888](https://w3id.org/fep/7888), [FEP-f228](https://w3id.org/fep/f228)). When the root post names one, the client starts from it: one or two requests give the list of replies, and Comunica then reads each reply from its own server. A setting on the thread view, on by default and kept in the browser, turns this off so that Comunica always follows the reply links itself. **Check reachability** runs the walk in either case, so the two can be compared.

The list does not make traversal unnecessary:

- It is the root server's own traversal, done server-side. Replies that never reached that server are not in it.
- Much of the fediverse names no such collection. In our probes, posts from Misskey, Sharkey, Lemmy, Friendica and Bridgy Fed (Bluesky) had none; WordPress (ActivityPub plugin) and NodeBB did. Without a list, the client follows the reply links.
- It names only links. Each reply still costs one request to its own server, and a server that refuses unsigned requests stays unreadable either way; the client shows those posts greyed out, with the reason.

Where Mastodon does keep a list, it is close to complete. Of 37 trending threads on large Mastodon servers (January 2027, a sample biased towards Mastodon), 27 roots had a readable context collection; the other 10 refused unsigned requests, so the walk could not start either. Those 27 lists named 541 of the 542 replies that the list and the walk found together.

Measured without a cache, same proxy limits, three runs each:

| Thread | Path | Readable replies | Requests | Servers | All read after |
| --- | --- | --- | --- | --- | --- |
| Technology Connections, mas.to | thread list | 35, plus 26 listed on servers that refuse unsigned requests | 65 | 43 | 4.0 to 10.8 s |
| | reply walk | 32 | 157 to 158 | 43 | 8.3 to 18.0 s |
| Gargron, mastodon.social | thread list | 11 | 14 | 7 | 0.8 to 12.8 s |
| | reply walk | 11 | 53 | 7 | 10.3 to 39.9 s |

The list costs two to four times fewer requests. Times vary a lot between runs and depend on which path warms the servers' caches first, so read them as ranges.

## Static profiles

A profile can be plain files: an actor document, an outbox and post documents, on any static web server. Traversodon reads them like any other server, including a post whose `inReplyTo` points into a thread elsewhere: opening it climbs into that thread and reads the rest from the other servers. Tested with Python's built-in file server, which serves the files as `application/json`. The end-to-end test also reads a home timeline from a static profile in `test/fixtures/static-site`, built with [Hermit Crab](https://github.com/rubensworks/hermit-crab.js), which turns Markdown posts into these documents and also writes the WebFinger files and nginx configuration.

An actor's handle can be on another domain than the actor, such as `@test@rubensworks.net` for `https://social.rubensworks.net/test`. Actors can say so in a `webfinger` property ([FEP-2c59](https://w3id.org/fep/2c59)); Traversodon shows that handle once WebFinger on its domain points back to the actor, and otherwise the handle made from the actor's host.

What a static host cannot do, because all of it needs something that receives requests:

- Be followed or notified: following, replies and mentions are delivered to an inbox. Without one, nobody can follow the profile from Mastodon, and replies never reach it.
- Show up in threads for others: links go from a reply to its parent (`inReplyTo`), but from a parent to its replies only if the parent's server was told about the reply. A static reply is missing from the parent's `replies` collection and from the root server's thread list. Traversodon says so when such a post is opened.
- Be found by handle: WebFinger answers `/.well-known/webfinger?resource=…` with a JSON content type, which hosts such as GitHub Pages cannot serve.

A small inbox function next to the static files would close most of these gaps.

## Reachability

After a thread has loaded, **Check reachability** compares four views of it:

| View | How | Engine |
| --- | --- | --- |
| Home server's list | The thread's `context` collection ([FEP-7888](https://w3id.org/fep/7888), [FEP-f228](https://w3id.org/fep/f228)) on the root's server | Comunica |
| Reply walk | `<root> (as:replies\|as:first\|as:next\|as:items)+ ?node` across all servers, streamed: Comunica reports each reply as soon as its document arrives | Comunica link traversal |
| Origin API | Mastodon's `/api/v1/statuses/:id/context`, plain JSON | `fetch` |
| Your server | Optional: what your own server knows after signing in | `fetch` |

Each post the walk missed is then checked on its own server to explain why: the server needs signed requests, the post is deleted, an ancestor was unreachable, or no parent listed it.

The SPARQL queries are shown on the page under "How it works". The examples are listed in `src/examples.js`.

Fetched documents are cached for 10 minutes (Comunica also keeps the documents it parsed), so going back to a view or revisiting a thread makes few or no requests. The arrival times of a second walk over the same thread are therefore much shorter than the first.

## Findings

The [findings page](https://traversodon.rubensworks.net/findings.html) shows 37 threads sampled from the trending posts of eight large servers on 2026-12-27:

- Following `replies` links anonymously reached 71% of 542 replies.
- 19% sat on 72 servers that refuse unsigned requests (authorized fetch). In 10 of the 37 threads, the root post itself needs a signed request.
- The root server's `context` collection lists a whole thread in about 1 request. Walking `replies` collections takes about 67.
- Across the 27 threads that had a `context` collection, the walk found only 1 reply the collection missed.

## Why the client needs a proxy

Mastodon sends CORS headers on its REST API, WebFinger and actors, but not on other ActivityPub documents such as outboxes, statuses, `replies` and `contexts`. A browser cannot read those directly, so the client goes through a proxy for them.

Every request goes to the server directly first. If the browser refuses to share the response, the client asks again through the proxy, and from then on sends that kind of path on that server (its host, first path segment and number of segments, such as `mastodon.social users/3` for outboxes and following lists) straight to the proxy, for a day. Servers that allow cross-origin reads of everything, such as [Hermit Crab](https://github.com/rubensworks/hermit-crab.js) sites, are read without the proxy. The request log marks requests that went through the proxy, and the direct attempts that were refused. Errors such as `401` are answers, not refusals: the proxy sends the same unsigned request, so it is not tried for them.

The page uses, in this order: the local proxy that serves it, a proxy URL saved on the page, or the hosted proxy set in `src/config.js` (the live page uses a Cloudflare Worker at `thread-xray-proxy.rubensworks.workers.dev`). Without any of them, the client explains this and how to run one.

[`proxy/`](proxy/) holds the proxy as a Cloudflare Worker, with deploy steps. To run everything locally instead:

```sh
npm ci
npm start   # builds the app and serves it, plus a proxy, on http://localhost:8787
```

The page detects the local proxy automatically. The local proxy runs the same code as the Worker: it only forwards to public `https` hosts, only passes on JSON, only answers the origins in its allowlist (`XRAY_ALLOWED_ORIGINS` adds more), and identifies itself with a generic user agent (`XRAY_USER_AGENT` changes it). On the GitHub Pages site, you can paste the URL of a proxy you run, such as `http://localhost:8787/proxy?url=`.

## The home screen app

Traversodon installs as a web app: on iPhone or iPad, open it in Safari, tap **Share**, then **Add to Home Screen**; elsewhere, use **Install** in the browser menu.

- It opens full screen at `./?launch` (the `start_url` in `public/manifest.webmanifest`) and goes back to the views it showed last, in `localStorage` under `traversodon:last-view`, with Back leading through them. In the last view it puts the post that was at the top of the screen back where it was, once that post loads, and stops as soon as you touch the page. A post that loads only after **Show older posts** is not found, and the view stays at the top.
- A service worker (`src/sw.js`; the build writes `dist/sw.js` with the list of files) keeps the app shell only: the pages, the built files, the manifest and the icons. Pages come from the network, or from the kept copy when the network fails or takes more than 3 seconds. Fediverse documents, the proxy and fonts never pass through it.
- On iOS, the home screen app keeps its own storage, apart from Safari's: the accounts you follow in Safari are not in it. **Copy a link with them**, under **Home screen app** on the start page, copies a link with the accounts followed here, the profile whose home timeline you read and the thread list setting; paste it under **Import** in the app, or open it in another browser. Nothing is imported before you press **Import**, and sign-ins stay behind.
- In the home screen app, the client asks for persistent storage (`navigator.storage.persist()`), which WebKit grants by its own heuristics, and says whether it got it. Without it, the system may clear the storage when space runs low.
- The status bar is drawn over the page (`black-translucent`), so a dark strip fills `env(safe-area-inset-top)` and the bars move down by as much; iOS 26.1 and later sometimes draw their own band instead, and then the inset is 0. The icons are drawn from `public/icons/icon.svg` with `node scripts/icons.cjs`.

## Servers that only answer signed requests

Some servers refuse unsigned requests: mastodon.social for actors, and servers in Mastodon's secure mode, such as infosec.exchange, for everything. Only a server can sign, so the client can use the signing proxy of a [Hermit Crab](https://github.com/rubensworks/hermit-crab.js) site that you run (`hermit-crab proxy`, see its README). Open the link that `hermit-crab proxy-token --link <this page>` prints, or paste the proxy URL with its token under the settings. The client then uses that proxy instead of the CORS proxy, and asks it again for documents that a server answered with `401` or `403`, remembering that kind of path for a day. The proxy sends an unsigned request first and only signs, as the site's instance actor, where that is refused. The request log and the profile header say what was signed.

The token is kept in this browser's storage, and anyone who has it can read through your server until it expires or you revoke it, so only set it up in your own browsers. The proxy only answers the origins listed in its `proxy.origins`.

## Posting

Accounts on a server with ActivityPub's client-to-server API can post from Traversodon: under **Post from Traversodon** on the start page, enter your `@user@server` handle or actor link and sign in on your server's own page. This follows the [Basic Profile for Social API Servers](https://swicg.github.io/activitypub-api/basicprofile) of the W3C Social Web Community Group. Mastodon does not offer this API; [Hermit Crab](https://github.com/rubensworks/hermit-crab.js) does, with its `api` section.

- **Finding the server.** WebFinger gives the actor, whose `endpoints` name the OAuth authorization and token endpoints (`oauthAuthorizationEndpoint`, `oauthTokenEndpoint`). The server's [RFC 8414](https://www.rfc-editor.org/rfc/rfc8414) metadata adds the revocation endpoint and the issuer, and names the endpoints for actors that do not.
- **Signing in.** OAuth's authorization code flow with PKCE (S256), for the scopes `identity`, `createcontent`, `updatecontent` and `deletecontent` of the Basic Profile. There is no app registration: the client id is `https://traversodon.rubensworks.net/client.json`, a [client ID metadata document](https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/) that is also an ActivityStreams `Application` ([FEP-d8c2](https://w3id.org/fep/d8c2)). The build writes it from `APP_URL` and `REDIRECT_URIS` in `src/config.js`. It lists where sign-in may return: the live page, and `http://localhost:5173/`, `:4173/` and `:8787/` for `npm run dev`, `vite preview` and `npm start`. Elsewhere, the sign-in button stays off and says where posting works. If the server picks another of its accounts than the one typed (`activitypub_actor_id` in the token response), that account is used, as long as it is on the same server.
- **Tokens.** The access token, the refresh token and the account are kept in `localStorage` under `traversodon:c2s`. An access token is renewed shortly before it expires, or when the outbox refuses it, with the refresh token, which the server replaces each time. Tabs take turns renewing, with the Web Locks API, as a refresh token works only once and a server may end the sign-in when a replaced one comes back. A refused refresh token ends the sign-in here. **Sign out** forgets the tokens and revokes the refresh token on the server, which ends the sign-in there.
- **Posting.** Your home timeline and your profile get a box for a post: Markdown, an optional content warning, public or unlisted. It is sent as a `Create` with the Markdown in `source` (`text/markdown`) and a plain HTML copy in `content`, for servers that only take HTML. After the server answers `201`, the post is read from the address in its `Location` header and shows at the top at once.
- **Your own posts.** Their cards have **Edit**, which loads the post's Markdown from its `source`, and **Delete**, which asks first. An edit is a partial `Update`; an empty content warning removes the old one (`summary: null`). The card then shows the post as the server serves it. The views of your own home timeline and profile read your outbox past the caches, so a post made or deleted here shows right away.

Not supported yet: replies, media, posts for followers only, and more than one account at a time.

## Signing in to your Mastodon server

Signing in is optional. The page registers an app on your server with the scopes `read:search read:statuses` and uses PKCE. The token stays in your browser's `localStorage`, and signing out revokes it. Your server then:

- adds its own view of the thread to reachability checks;
- fetches replies that need signed requests, through `/api/v2/search?resolve=true`. Your server signs those requests, so no keys are ever in the browser.

## Development

```sh
npm run dev       # Vite dev server on :5173; also run `npm run proxy`
                  # and paste http://localhost:8787/proxy?url= as the proxy URL
npm test          # core logic against a mock fediverse, and the proxy
npm run build && npm run e2e   # Playwright: profiles, boosts, threads, reachability, the query panel, back and exit, sign-in, no proxy, signing proxy, posting, the home screen app
```

`npm run e2e` takes `XRAY_REAL=1`, which also opens an example thread and profile on the real fediverse, and `SHOTS=<dir>`, which saves screenshots.

`npm run collect` records new threads into `public/data/threads.json`. It samples trending posts, checks the reachability of one thread at a time with pauses in between, and keeps only thread structure. Servers other than the eight trend sources are renamed to numbered pseudonyms. Usernames, links and post text are never stored.

## Notes for Comunica

Things this prototype ran into:

- In browsers, Comunica cuts its `Accept` header to 128 bytes (`maxAcceptHeaderLengthBrowser`) and ends it with `*/*;q=0.1`. Rails treats any `Accept` header containing `, */*` as a browser and serves HTML, so Mastodon returns its web page instead of ActivityStreams. `src/core/fetcher.js` replaces the header with `application/activity+json` for document requests.
- In link traversal 0.8.0 with current base packages, the nested path `(as:replies/as:first/as:next*/as:items)+` fails with "operation type nodes", because link traversal's config predates base's `actor-query-operation-nodes`. The client uses the alternative path above. A fix is on the `claude/mastodon-traversal-fixes` branch of comunica-feature-link-traversal. The query console's link traversal runs into the same error for a `*` or `?` path between two variables, and says so.
- Two things stopped the original walk query (the path joined with `?reply as:inReplyTo ?parent`) from streaming; it emitted every result only once the traversal had ended:
  - `PathVariableObjectIterator` keeps at most 16 sub-operations open, and under traversal none of them end until the traversal does. Fixed on the `claude/loving-knuth-bxoft8` branch of comunica/comunica: no cap when the `traverse` flag is set.
  - The planner picks nested-loop joins (their cost model says `blockingItems: 0`), but under traversal each left binding's pass over the right side only ends with the traversal, and later results queue behind it.
  The client avoids both: the path only steers the traversal, and a UNION of plain triple patterns returns each reply's data (`QUERIES.walk`).
- Concurrent queries over the same document in one `QueryEngine` (5.6.1) lose property path results. Two queries `<doc> as:items/rdf:rest*/rdf:first ?a . ?a as:object ?o` started together return 0 or 1 of 2 results; run one after the other, or on two engines, both return 2. Queries over different documents are unaffected, and so are queries without a path. Concurrent queries also fetch the document about 30 times instead of twice. This happens for documents without cache headers, such as static files; Mastodon's own documents are cacheable for 3 minutes and are shared. Cause and fix: [comunica#2212](https://github.com/comunica/comunica/pull/2212). Until that is released, the client runs queries over the same document one after another (`oneAtATimePerSource` in `src/core/fetcher.js`).
- The JSON-LD parser rejects `application/json` documents without a context `Link` header ("Missing context link header"), even when the body has an `@context`. Static hosts serve ActivityPub files as `application/json`. The JSON-LD 1.1 API uses such a Link header when present, but does not require it. Fix: [jsonld-streaming-parser.js#179](https://github.com/rubensworks/jsonld-streaming-parser.js/pull/179). Until that is released, the client passes `ignoreMissingContextLinkHeader` through `@comunica/actor-rdf-parse-jsonld:parserOptions`.
- Comunica fetches the ActivityStreams JSON-LD context again for almost every query: 39 times for three threads. From Cloudflare Workers, www.w3.org answers 403, which breaks every query. `src/core/contexts.js` bundles the common contexts and the fetcher serves them locally. A built-in cache for well-known contexts would help every Comunica user on ActivityPub data.
