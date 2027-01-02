// Browser test of the built client against mock servers: profiles, home timelines, boosts, threads, reachability, sign-in,
// posting through ActivityPub's client-to-server API, and the home screen app.
// Needs Playwright and a build: npm run build && node test/e2e.cjs
// Optional: XRAY_REAL=1 also opens a real example thread and profile. SHOTS=<dir> saves screenshots.
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

const PORT = 8788;
const APP = `http://localhost:${PORT}/`;
// The built app without a proxy, like GitHub Pages, at the port of vite preview, which the client document lists.
const BARE_PORT = 4173;
const BARE = `http://localhost:${BARE_PORT}/`;
const DIST = path.join(__dirname, '../dist');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const serveDist = () => http.createServer((req, res) => {
  const p = new URL(req.url, BARE).pathname;
  const file = path.join(DIST, p === '/' ? 'index.html' : decodeURIComponent(p));
  fs.readFile(file, (err, body) => {
    res.statusCode = err || !file.startsWith(DIST) ? 404 : 200;
    res.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream');
    res.end(err ? '' : body);
  });
}).listen(BARE_PORT);
const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) });
const text = (page, sel) => page.textContent(sel).then(t => t.replace(/\s+/g, ' ').trim());
const count = (page, sel) => page.locator(sel).count();
const routeOf = page => Object.fromEntries(new URL(page.url()).searchParams);
// While a home timeline loads, the posts shown first stay where they are, and later ones that would land on or above
// the screen wait behind the new posts button. Showing them gives the whole timeline.
async function loadHome(page, posts) {
  await page.waitForSelector('.home-view .timeline > li.placeholder', { timeout: 30000 });
  await page.waitForSelector('.home-view .timeline > li:not(.placeholder)', { timeout: 30000 });
  assert.equal(await count(page, '.home-view .timeline > li.placeholder'), 0, 'the placeholders go at the first paint');
  const spots = () => page.$$eval('.home-view .timeline > li', els => els.map(e => {
    e.dataset.e2e ??= String(window.e2eCards = (window.e2eCards ?? 0) + 1);
    return [e.dataset.e2e, e.getBoundingClientRect().top];
  }));
  const first = await spots();
  await page.waitForFunction(() => /^Posts of/.test(document.querySelector('.home-status').textContent)
    && !document.querySelector('.home-view .timeline .loading'), null, { timeout: 30000 });
  await page.waitForTimeout(300);
  const later = new Map(await spots());
  for (const [id, top] of first) assert.equal(later.get(id), top, `post ${id}, shown first, did not move`);
  const held = await page.isVisible('.new-posts button');
  if (held) await page.click('.new-posts button');
  await page.waitForFunction(n => document.querySelectorAll('.home-view .timeline .status').length === n && document.querySelector('.home-view .more').hidden
    && document.querySelector('.new-posts').hidden && !document.querySelector('.home-view .timeline .loading'), posts, { timeout: 30000 });
  return held;
}

// Waits until a home timeline shows `posts` posts and nothing more is loading, showing held posts on the way.
async function settle(page, posts) {
  let last;
  for (let i = 0; i < 150; i++) {
    last = await page.evaluate(() => ({
      status: document.querySelector('.home-status')?.textContent ?? '',
      count: document.querySelectorAll('.home-view .timeline .status').length,
      pill: !!document.querySelector('.new-posts:not([hidden])'),
      busy: !!document.querySelector('.home-view .timeline .loading, .home-view .timeline .placeholder'),
    }));
    if (last.pill) await page.click('.new-posts button');
    else if (/^Posts of/.test(last.status) && !last.busy && last.count === posts) return;
    await page.waitForTimeout(200);
  }
  const shown = await page.$$eval('.home-view .timeline > li', els => els.map(e => e.outerHTML.slice(0, 300)));
  throw new Error(`The timeline did not settle at ${posts} posts: ${JSON.stringify(last)}\n${shown.join('\n')}`);
}
const contents = page => page.$$eval('.home-view .timeline .status .content', els => els.map(e => e.textContent.trim()));

(async () => {
  const { startMockFediverse } = await import('./mock-fediverse.mjs');
  const { HOSTED_PROXY } = await import('../src/config.js');
  const hostedOrigin = HOSTED_PROXY && new URL(HOSTED_PROXY).origin;
  const mock = await startMockFediverse();
  const alice = `${mock.A}/users/alice`;
  const proxy = spawn(process.execPath, [path.join(__dirname, '../scripts/proxy.mjs')], { env: { ...process.env, PORT: String(PORT), XRAY_PROXY_ALLOW_LOCAL: '1', XRAY_ALLOWED_ORIGINS: BARE.slice(0, -1) }, stdio: 'ignore' });
  const bareServer = serveDist();
  await new Promise(r => setTimeout(r, 800));
  const browser = await chromium.launch();
  const errors = [];
  const newPage = async () => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    p.on('pageerror', e => errors.push(e.message));
    return p;
  };
  try {
    const page = await newPage();

    // Landing: example threads and profiles, all shareable links.
    await page.goto(APP);
    await page.waitForFunction(() => document.getElementById('proxy-status').textContent.includes('local proxy'));
    const links = await page.$$eval('a.example', els => els.map(e => e.getAttribute('href')));
    assert.equal(links.filter(h => h.includes('?post=https')).length, 3, 'three example threads');
    assert.equal(links.filter(h => h.includes('?profile=https')).length, 3, 'three example profiles');
    assert.ok(await page.isHidden('#app'), 'the client is closed on the landing page');
    await shot(page, 'e2e-landing');

    // A profile read with Comunica, with a boost from another server.
    await page.fill('#open-input', alice);
    await page.click('#open');
    await page.waitForSelector('.profile-head .display-name');
    assert.equal(await text(page, '.display-name'), 'Alice');
    assert.deepEqual(routeOf(page), { profile: alice }, 'the profile is in the address bar');
    assert.ok(await page.isHidden('#landing'), 'the client takes over the page');
    assert.ok(await page.isHidden('.back'), 'no Back button on the first view');
    assert.match(await text(page, '.source'), /Read with Comunica from .*, partly through the proxy, as it allows cross-origin reads of only some of them\./, 'like Mastodon, A shares its actors cross-origin, not its collections');
    assert.match(await text(page, '.fields'), /Website ?example\.org/);
    assert.match(await text(page, '.counts'), /2 ?posts ?4 ?following ?12 ?followers/);
    await page.waitForFunction(() => document.querySelectorAll('.timeline .status').length === 2 && !document.querySelector('.timeline .loading'));
    const boost = page.locator('.timeline .status', { has: page.locator('.boosted') });
    assert.match(await boost.locator('.boosted').textContent(), /Alice boosted/);
    await page.waitForFunction(() => document.querySelector('.timeline .boosted ~ .status-row .name')?.textContent === 'Dan');
    assert.match(await boost.textContent(), /Dan replies to Bob/, 'the boosted post is read from its own server');
    const logged = await page.locator('.requests li').count();
    await page.waitForFunction(n => Number(document.querySelector('.meter [data-m="requests"]').textContent) === n, logged);
    assert.ok(logged >= 5, `the meter counts requests (${logged})`);
    assert.ok(await page.isVisible('.activity .queries >> text=Read profile'), 'the activity panel lists the queries');
    await shot(page, 'e2e-profile');

    // The queries behind the view, the documents it read, and a console over them. Nothing of it loads before it opens.
    const loaded = () => page.evaluate(() => performance.getEntriesByType('resource').filter(e => e.name.includes('query-panel')).length);
    assert.equal(await loaded(), 0, 'the query panel is not loaded before it opens');
    await page.click('.col-head .view-queries');
    await page.waitForSelector('.qpanel[open] .qp-queries li');
    assert.equal(await loaded(), 1);
    assert.match(await text(page, '.qp-sum'), /^\d+ queries over \d+ documents from 2 servers, all read by your browser\.$/);
    const fieldsQuery = page.locator('.qp-queries li', { hasText: 'Read profile fields' });
    await fieldsQuery.locator('summary').click();
    assert.match(await fieldsQuery.locator('pre code').textContent(), /schema:PropertyValue/, 'each query shows its SPARQL');
    assert.match(await fieldsQuery.locator('.qp-over').textContent(), new RegExp(`Over ${alice}\\.`), 'and the document it ran over');
    await page.click('.qpanel [data-tab="docs"]');
    await page.waitForSelector('.qp-docs li');
    const docRows = await page.$$eval('.qp-docs li', els => els.map(e => [...e.children].map(c => c.textContent.trim()).join(' ').replace(/\s+/g, ' ')));
    assert.ok(docRows.includes('200 /users/alice Profile'), `the actor, read directly (${docRows.join(' | ')})`);
    assert.ok(docRows.some(r => r.startsWith('200 /users/alice/outbox?page=true via proxy Posts')), `the outbox page, through the proxy (${docRows.join(' | ')})`);
    assert.ok(docRows.some(r => r.startsWith('200 /users/dan/statuses/4 via proxy Boosted post')), `the boosted post, from its own server (${docRows.join(' | ')})`);
    await page.click('.qpanel [data-tab="console"]');
    const requestsNow = () => page.evaluate(() => Number(document.querySelector('.meter [data-m="requests"]').textContent));
    const requestsBefore = await requestsNow();
    const runConsole = async () => {
      await page.click('.qp-go');
      await page.waitForFunction(() => !document.querySelector('.qp-go').disabled && document.querySelector('.qp-status').textContent, null, { timeout: 60000 });
      return text(page, '.qp-status');
    };
    assert.match(await runConsole(), /^2 results in \d+ ms, over \d+ documents, no requests to servers\.$/);
    assert.equal(await requestsNow(), requestsBefore, 'the documents were in the browser already');
    const postsFound = await page.$$eval('.qp-results tbody tr td:first-child a', els => els.map(a => a.title).sort());
    assert.deepEqual(postsFound, [mock.root, mock.dan].sort());
    await page.selectOption('.qp-examples select', { label: 'Posts per author' });
    assert.match(await runConsole(), /^2 results in .*, no requests to servers\.$/);
    const authors = await page.$$eval('.qp-results tbody tr td:first-child a', els => els.map(a => a.title).sort());
    assert.deepEqual(authors, [alice, `${mock.B}/users/dan`].sort(), 'the boosted post\u2019s author, from another server, too');
    await page.fill('.qp-sparql', 'DELETE WHERE { ?s ?p ?o }');
    assert.match(await runConsole(), /updates are not allowed/);
    await page.click('.qpanel [data-tab="queries"]');
    await page.locator('.qp-queries li', { hasText: 'Read posts in page' }).locator('summary').click();
    await page.locator('.qp-queries li', { hasText: 'Read posts in page' }).locator('.qp-edit').click();
    assert.ok(await page.isVisible('.qpanel [data-pane="console"]'), 'a query opens in the console');
    assert.match(await page.inputValue('.qp-sparql'), /as:attributedTo \?author/);
    assert.match(await runConsole(), /^\d+ results/);
    await shot(page, 'e2e-queries');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.qpanel', { state: 'detached' });

    // A home timeline from a static profile: its own posts and those of the accounts it follows, merged by date.
    const ruben = `${mock.S}/ap/ruben`;
    const home = await newPage();
    const sent = [];
    home.on('request', r => sent.push(r.url()));
    await home.goto(APP);
    await home.waitForFunction(() => document.getElementById('proxy-status').textContent.includes('local proxy'));
    await home.fill('#home-input', ruben);
    // Frank's outbox answers after the first paint, so his post, which lands on the screen tall enough for all posts, waits.
    await home.setViewportSize({ width: 1280, height: 1600 });
    mock.state.delays.set(`${mock.C}/users/frank/outbox?page=true`, 5000);
    await home.click('#home');
    assert.ok(await loadHome(home, 9), 'posts newer than the first ones shown waited behind the button');
    mock.state.delays.clear();
    assert.deepEqual(routeOf(home), { home: ruben });
    assert.equal(await text(home, '.col-title'), 'Home of Ruben');
    assert.equal(await text(home, '.home-status'), 'Posts of Ruben and 4 of the 5 accounts they follow, from 4 servers.');
    const posts = await home.$$eval('.home-view .timeline .status', els => els.map(e => [e.querySelector('.name')?.textContent, e.querySelector('.content')?.textContent.trim(), !!e.querySelector('.boosted')]));
    assert.deepEqual(posts, [
      ['Ruben', 'Ruben\'s own post, from his static site.', false],
      ...[5, 4, 3, 2, 1].map(n => ['Eve', `Eve's post number ${n}.`, false]),
      ['Frank', 'Frank posts from a server that hides its actors', false],
      ['Dan', 'Dan replies to Bob without mentioning Alice', true],
      ['Alice', 'Root post by Alice', false],
    ], 'newest first, across three outbox pages of Eve, the open outbox of a refused actor, and a boost by Alice');
    assert.ok(await home.isHidden('.home-view .more'), 'every outbox was read to its end');
    assert.equal(await text(home, '.home-failed summary'), '1 could not be read');
    assert.match(await text(home, '.home-failed li'), /^@carol@127\.0\.0\.1:\d+ only answers signed requests$/);
    // A post that several followed accounts boosted shows once, with all of them, and its boost count lists them.
    const shared = home.locator('.home-view .timeline .status', { has: home.locator('.boosted') });
    await home.waitForFunction(() => document.querySelector('.home-view .boosted')?.textContent === 'Alice and Bob boosted', null, { timeout: 5000 });
    await shared.locator('footer [data-who="shares"]').click();
    await home.waitForFunction(() => document.querySelectorAll('.home-view .who-list .who-name').length === 2, null, { timeout: 15000 });
    assert.match(await shared.locator('.who-list').textContent(), /publishes no list of boosts for this post\.The outboxes read here show boosts by:/);
    assert.deepEqual(await shared.locator('.who-list .who-name').allTextContents(), ['Alice', 'Bob']);
    await shot(home, 'e2e-boosters');
    await shared.locator('footer [data-who="shares"]').click();
    const proxied = sent.filter(u => u.startsWith(`${APP}proxy?url=`)).map(u => decodeURIComponent(u.slice(`${APP}proxy?url=`.length)));
    assert.ok(sent.some(u => u.startsWith(`${mock.S}/`)), 'the static site is read');
    assert.deepEqual(proxied.filter(u => u.startsWith(mock.S)), [], 'the static site allows cross-origin reads, so the proxy is not used for it');
    assert.ok(proxied.some(u => u.startsWith(`${mock.A}/users/alice/outbox`)), 'an outbox on a Mastodon-like server goes through the proxy');
    assert.ok(!proxied.includes(`${mock.A}/users/alice`), 'its actor does not');
    const refusedOnce = sent.filter(u => u === `${mock.A}/users/alice/outbox`).length;
    assert.equal(refusedOnce, 1, 'the refused outbox is tried directly once');
    const onC = [...sent, ...proxied].filter(u => [`${mock.C}/users/carol`, `${mock.C}/users/frank`].includes(u));
    assert.deepEqual(onC, [`${mock.C}/users/carol`], 'once one actor on a server is refused, the others come from its API');
    assert.ok(await home.locator('.requests li.refused').count() >= 1, 'the request log shows refused direct reads');
    assert.ok(await home.locator('.requests .route').count() >= 1, 'and requests through the proxy');
    const eveCard = home.locator('.home-view .timeline .status', { hasText: "Eve's post number 5." });
    assert.equal((await eveCard.locator('.acct').textContent()).trim(), `@eve@${new URL(mock.A).host}`, 'authors show the handle their domain confirms');
    await shot(home, 'e2e-home');
    await home.click('.home-status a');
    await home.waitForSelector('.profile-head .display-name');
    assert.equal(await text(home, '.profile-head .acct'), `@ruben@${new URL(mock.A).host}`, 'the verified handle, not the host of the actor');
    assert.match(await text(home, '.source'), /, directly, as it allows cross-origin reads\.$/);
    await home.click('.profile-head .home-link');
    await home.waitForSelector('.home-view');
    assert.deepEqual(routeOf(home), { home: ruben }, 'a profile links to its home timeline');
    await home.goto(APP);
    assert.equal(await home.inputValue('#home-input'), ruben, 'the profile is remembered');

    // A later visit goes straight to each remembered account's first outbox page.
    const again = home;
    const sentAgain = [];
    again.on('request', r => sentAgain.push(decodeURIComponent(r.url())));
    await again.goto(`${APP}?home=${encodeURIComponent(ruben)}`);
    await loadHome(again, 9);
    assert.equal(await text(again, '.home-status'), 'Posts of Ruben and 4 of the 5 accounts they follow, from 4 servers.');
    assert.deepEqual(await again.$$eval('.home-view .timeline .status .content', els => els.map(e => e.textContent.trim())), posts.map(p => p[1]), 'the same timeline');
    const askedAgain = u => sentAgain.some(s => s.endsWith(u));
    assert.ok(!askedAgain(`${mock.S}/ap/eve`) && !askedAgain(`${mock.S}/ap/eve/outbox`), 'no actor or outbox for a remembered account');
    assert.ok(askedAgain(`${mock.S}/ap/eve/outbox/page/1`), 'only its first page');
    assert.ok(!sentAgain.some(s => s.includes('carol')), 'and nothing for an account that was refused');
    await home.close();

    // While the tab is visible, each account's first page is read again. A new post waits behind the button, and pages
    // that did not change come back as 304s, directly and through the proxy.
    const live = await newPage();
    await live.clock.install();
    const liveSent = [];
    live.on('request', r => liveSent.push(decodeURIComponent(r.url())));
    await live.goto(`${APP}?home=${encodeURIComponent(ruben)}`);
    await loadHome(live, 9);
    const tops = () => live.$$eval('.home-view .timeline > li', els => els.map(e => [e.textContent, e.getBoundingClientRect().top]));
    const shown = await tops();
    const alicePage = `${mock.A}/users/alice/outbox?page=true`;
    const fresh = { id: `${alice}/statuses/9`, type: 'Note', attributedTo: alice, content: '<p>Alice posts while the tab is open</p>', published: new Date().toISOString() };
    mock.docs[alicePage].orderedItems.unshift({ id: `${fresh.id}/activity`, type: 'Create', actor: alice, published: fresh.published, object: fresh });
    const unchanged = mock.state.notModified.length;
    await live.clock.fastForward('01:10:00');
    await live.waitForFunction(() => document.querySelector('.new-posts button')?.textContent === 'Show 1 new post' && !document.querySelector('.new-posts').hidden, null, { timeout: 15000 });
    assert.deepEqual(await tops(), shown, 'nothing on the screen moved');
    const revalidated = url => mock.state.notModified.slice(unchanged).includes(url);
    const eveChecked = `${mock.S}/ap/eve/outbox/page/1`;
    const bobChecked = `${mock.B}/users/bob/outbox`;
    for (let i = 0; i < 50 && !(revalidated(eveChecked) && revalidated(bobChecked)); i++) await live.waitForTimeout(200);
    assert.ok(revalidated(eveChecked), 'an unchanged page read directly came back as a 304');
    assert.ok(revalidated(bobChecked), 'so did one read through the proxy');
    await live.click('.new-posts button');
    await live.waitForFunction(() => document.querySelector('.home-view .timeline .status .content')?.textContent.includes('Alice posts while the tab is open'));
    const hide = hidden => live.evaluate(h => {
      Object.defineProperty(document, 'visibilityState', { value: h ? 'hidden' : 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
    await hide(true);
    const whileHidden = liveSent.length;
    await live.clock.fastForward('02:00:00');
    await live.waitForTimeout(1000);
    assert.equal(liveSent.length, whileHidden, 'a hidden tab checks nothing');
    await hide(false);
    for (let i = 0; i < 50 && liveSent.length === whileHidden; i++) await live.waitForTimeout(200);
    assert.ok(liveSent.length > whileHidden, 'and checks what is overdue once it is visible again');
    await live.close();

    // An account whose actor URL holds only an id, like newer mastodon.social accounts, is read through its API by that id.
    const byId = await newPage();
    const sentById = [];
    byId.on('request', r => sentById.push(decodeURIComponent(r.url())));
    await byId.goto(`${APP}?home=${encodeURIComponent(mock.hank)}`);
    await byId.waitForFunction(() => /^Posts of/.test(document.querySelector('.home-status')?.textContent ?? '') && !document.querySelector('.home-view .timeline .loading'), null, { timeout: 30000 });
    assert.equal(await text(byId, '.home-status'), 'Posts of Hank and 1 of the 2 accounts they follow, from 2 servers.');
    assert.deepEqual(await byId.$$eval('.home-view .timeline .status', els => els.map(e => [e.querySelector('.name').textContent, e.querySelector('.acct').textContent.trim()])), [['Ivy', `@ivy@${new URL(mock.C).host}`]]);
    assert.match(await text(byId, '.home-failed li'), /^@carol@127\.0\.0\.1:\d+ only answers signed requests$/, 'only carol, whose outbox is refused');
    assert.ok(!sentById.some(u => u.endsWith(`${mock.C}/users/carol`)), 'ivy\u2019s refused actor counts as a refusal of the server, though her API answered');
    await byId.goto(APP);
    await byId.fill('#open-input', mock.ivy);
    await byId.click('#open');
    await byId.waitForSelector('.profile-head .display-name');
    assert.deepEqual(routeOf(byId), { profile: mock.ivy }, 'a pasted actor URL with an id opens as a profile');
    assert.equal(await text(byId, '.display-name'), 'Ivy');
    await byId.waitForSelector('.profile-view .timeline .status >> text=Ivy posts from an actor URL without a username');
    await byId.close();

    // A timeline of the accounts followed in this browser, with no account anywhere. WebFinger goes over https, which
    // the mock's A and B get as http.
    const tabs = await browser.newContext({ viewport: { width: 1280, height: 1600 }, acceptDownloads: true });
    const overHttp = [mock.A, mock.B].map(o => new URL(o).host);
    await tabs.route(u => u.protocol === 'https:' && overHttp.includes(u.host), async route => {
      const u = new URL(route.request().url());
      u.protocol = 'http:';
      await route.fulfill({ response: await route.fetch({ url: u.href }) });
    });
    const mine = await tabs.newPage();
    mine.on('pageerror', e => errors.push(e.message));
    await mine.goto(APP);
    await mine.waitForFunction(() => document.getElementById('proxy-status').textContent.includes('local proxy'));
    assert.match(await text(mine, '#local-note'), /^Add accounts from their profiles/);
    await mine.click('#local-open');
    await mine.waitForSelector('.home-view.local .home-status >> text=You follow nobody in this browser yet');
    assert.deepEqual(routeOf(mine), { home: 'local' });
    assert.equal(await text(mine, '.col-title'), 'Your timeline');
    assert.ok(await mine.evaluate(() => document.querySelector('.follows').open), 'an empty list opens its panel');
    assert.equal(await count(mine, '.home-view .timeline > li'), 0, 'and shows no placeholders');

    // Adding an account gives the empty timeline a first paint of its own. Alice has posted once more since the test above.
    await mine.fill('.follow-add input', alice);
    await mine.click('.follow-add button[value="one"]');
    await mine.waitForSelector('.follow-note >> text=Added 1 account from Alice.');
    await settle(mine, 3);
    assert.equal(await text(mine, '.home-status'), 'Posts of 1 of the 1 account you follow in this browser, from 1 server.');
    assert.equal(await text(mine, '.follows summary'), 'Manage the 1 account you follow here');
    await mine.locator('.home-view .timeline .status', { hasText: 'Root post by Alice' }).locator('.name').click();
    await mine.waitForSelector('.profile-head .follow-here[aria-pressed="true"]');
    assert.equal(await text(mine, '.follow-here'), 'On your timeline');
    await mine.goBack();
    await mine.waitForSelector('.home-view.local');

    // An account and whom it follows: their posts are newer than those on the screen, so they wait behind the button.
    await mine.fill('.follow-add input', ruben);
    await mine.click('.follow-add button[value="all"]');
    await mine.waitForSelector('.follow-note >> text=Added 5 accounts from Ruben and whom they follow; 1 was on your list already.');
    await mine.waitForSelector('.new-posts:not([hidden]) button', { timeout: 30000 });
    const alices = ['Alice posts while the tab is open', 'Dan replies to Bob without mentioning Alice', 'Root post by Alice'];
    assert.deepEqual(await contents(mine), alices, 'nothing on the screen moved');
    await settle(mine, 10);
    assert.deepEqual(await contents(mine), [alices[0], ...posts.map(x => x[1])], 'the timeline of Ruben\u2019s home');
    assert.equal(await text(mine, '.home-status'), 'Posts of 5 of the 6 accounts you follow in this browser, from 4 servers.');
    assert.match(await text(mine, '.home-failed li'), /^@carol@127\.0\.0\.1:\d+ only answers signed requests$/);

    // Removing an account takes its posts away at once.
    await mine.locator('.follow-list li', { hasText: '@eve@' }).locator('.remove').click();
    await settle(mine, 5);
    assert.ok(!(await contents(mine)).some(c => c.startsWith('Eve')));
    assert.equal(await count(mine, '.follow-list li'), 5);

    // Export gives an ActivityStreams collection of the actors, newest first.
    const [download] = await Promise.all([mine.waitForEvent('download'), mine.click('.follows .export')]);
    assert.match(download.suggestedFilename(), /^traversodon-following-\d{4}-\d\d-\d\d\.json$/);
    const exported = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
    assert.equal(exported.type, 'OrderedCollection');
    assert.deepEqual(exported.orderedItems, [ruben, `${mock.B}/users/bob`, `${mock.C}/users/carol`, `${mock.C}/users/frank`, alice]);

    // Mastodon's CSV export names handles, which WebFinger turns into actors that the list keeps.
    const hostB = new URL(mock.B).host;
    await mine.setInputFiles('.follows .file', { name: 'following_accounts.csv', mimeType: 'text/csv', buffer: Buffer.from(`Account address,Show boosts,Notify on new posts,Languages\ngina@${hostB},true,false,\nnobody@${hostB},true,false,\n`) });
    await mine.waitForSelector('.follow-note >> text=Added 2 accounts from following_accounts.csv.');
    await settle(mine, 15);
    assert.equal(await text(mine, '.home-status'), 'Posts of 5 of the 7 accounts you follow in this browser, from 4 servers.');
    assert.match(await text(mine, '.home-failed'), new RegExp(`@nobody@${hostB.replace(/\./g, '\\.')} was not found`));
    const stored = await mine.evaluate(() => JSON.parse(localStorage.getItem('traversodon:follows')));
    assert.deepEqual(stored.slice(0, 2), [{ actor: mock.gina, handle: `@gina@${hostB}` }, { handle: `@nobody@${hostB}` }]);

    // A change in another tab shows at once.
    const other = await tabs.newPage();
    await other.goto(`${APP}?profile=${encodeURIComponent(mock.gina)}`);
    await other.waitForSelector('.profile-head .follow-here[aria-pressed="true"]');
    await other.click('.follow-here');
    await other.waitForSelector('.profile-head .follow-here[aria-pressed="false"]');
    assert.equal(await text(other, '.follow-here'), 'Add to your timeline');
    await settle(mine, 5);
    await other.close();

    // The list stays after a reload, and a profile's home timeline can be added to it.
    await mine.reload();
    await settle(mine, 5);
    await mine.goto(`${APP}?home=${encodeURIComponent(mock.hank)}`);
    await mine.waitForSelector('.home-copy.ready .copy:enabled', { timeout: 30000 });
    assert.equal(await text(mine, '.home-copy .copy'), 'Add these 3 accounts to your timeline');
    await mine.click('.home-copy .copy');
    assert.equal(await text(mine, '.copy-note'), 'Added 2 accounts. 1 was on it already. Open your timeline');
    await mine.click('.copy-note a');
    await settle(mine, 6);
    assert.ok((await contents(mine)).includes('Ivy posts from an actor URL without a username'));
    await tabs.close();

    // On a short screen, a boosted post below the fold is only fetched once its card nears the viewport.
    const short = await browser.newPage({ viewport: { width: 1280, height: 300 } });
    short.on('pageerror', e => errors.push(e.message));
    const asked = [];
    short.on('request', r => asked.push(decodeURIComponent(r.url())));
    const danAsked = () => asked.some(u => u.endsWith(mock.dan));
    await short.goto(`${APP}?profile=${encodeURIComponent(mock.gina)}`);
    await short.waitForFunction(() => document.querySelectorAll('.profile-view .timeline > li').length === 11, null, { timeout: 30000 });
    await short.waitForTimeout(1000);
    const boosted = short.locator('.profile-view .timeline > li').last();
    assert.match(await boosted.textContent(), /Fetching a boosted post/, 'the boost below the fold waits');
    assert.ok(!danAsked(), 'and its post is not requested yet');
    await boosted.scrollIntoViewIfNeeded();
    await short.waitForFunction(() => document.querySelector('.profile-view .timeline > li:last-child')?.textContent.includes('Dan replies to Bob'), null, { timeout: 15000 });
    assert.ok(danAsked(), 'scrolling to it fetches it');

    // A post's counts open the accounts its collections list, or say that the server lists only the number.
    // The number of replies comes from the replies collection, here from its second page.
    const who = await newPage();
    await who.goto(`${APP}?profile=${encodeURIComponent(mock.gina)}`);
    const newest = who.locator('.profile-view .timeline .status').first();
    await newest.locator('[data-stat="replies"] b').waitFor({ timeout: 15000 });
    assert.equal(await newest.locator('[data-stat="replies"] b').textContent(), '1');
    assert.equal(await newest.locator('[data-who="likes"] b').textContent(), '2');
    assert.equal(await newest.locator('[data-who="shares"] b').textContent(), '3');
    await newest.locator('[data-who="likes"]').click();
    await who.waitForFunction(() => [...document.querySelectorAll('.who-list li .who-name')].map(e => e.textContent).sort().join() === 'Bob,Dan', null, { timeout: 15000 });
    assert.deepEqual((await newest.locator('.who-list .acct').allTextContents()).map(a => a.split('@')[1]).sort(), ['bob', 'dan'], 'the accounts, named from their actors');
    assert.equal(await newest.locator('[data-who="likes"]').getAttribute('aria-expanded'), 'true');
    assert.deepEqual(routeOf(who), { profile: mock.gina }, 'a click on a count does not open the thread');
    await newest.locator('[data-who="shares"]').click();
    await who.waitForFunction(() => /publishes only the number of boosts/.test(document.querySelector('.who-list').textContent), null, { timeout: 15000 });
    await newest.locator('[data-who="shares"]').click();
    assert.ok(await newest.locator('.who-list').isHidden(), 'a second click closes the list');
    await shot(who, 'e2e-who');
    await who.close();

    // A home timeline shows 10 posts, and more once the end of the list comes near.
    await short.goto(`${APP}?home=${encodeURIComponent(mock.gina)}`);
    await short.waitForFunction(() => document.querySelectorAll('.home-view .timeline > li').length === 10 && !document.querySelector('.home-view .more').hidden, null, { timeout: 30000 });
    await short.waitForTimeout(500);
    assert.equal(await count(short, '.home-view .timeline > li'), 10, 'the first 10 posts');
    await short.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await short.waitForFunction(() => document.querySelectorAll('.home-view .timeline > li').length === 11 && document.querySelector('.home-view .more').hidden, null, { timeout: 15000 });
    await short.close();

    // Discovery through the accounts a profile follows, on demand: the hashtags of their public posts of the last week,
    // the posts with one of them, and the accounts they follow. The clock is fixed, as the week is counted from now.
    const disc = await newPage();
    await disc.clock.setFixedTime(new Date('2027-01-02T12:00:00Z'));
    await disc.goto(`${APP}?profile=${encodeURIComponent(mock.olga)}`);
    await disc.click('.profile-head .discover-link');
    await disc.waitForSelector('[data-part="tags"] .run:enabled', { timeout: 30000 });
    assert.deepEqual(routeOf(disc), { discover: mock.olga }, 'a profile links to its discover view');
    assert.equal(await text(disc, '.discover-status'), 'Through the 7 accounts that Olga follows.');
    assert.equal(await count(disc, '.tag-list li, .account-list li'), 0, 'nothing is read before it is asked for');
    await disc.click('[data-part="tags"] .run');
    await disc.waitForSelector('[data-part="tags"] .run', { state: 'hidden', timeout: 30000 });
    assert.deepEqual(await disc.$$eval('.tag-list li', els => els.map(e => e.textContent.replace(/\s+/g, ' ').trim())), [
      '#cats 2 accounts \u00b7 3 posts \u00b7 latest 18h',
      '#Fediverse 2 accounts \u00b7 2 posts \u00b7 latest 1d',
    ], 'ranked by accounts, then posts; the unlisted and followers-only posts with #fediverse do not count');
    assert.match(await text(disc, '[data-part="tags"] .part-status'), /^From the posts of 7 accounts back to Dec 26, in \d+ requests\. ?1 account could not be read/);
    await disc.click('[data-part="accounts"] .run');
    await disc.waitForFunction(() => /^From /.test(document.querySelector('[data-part="accounts"] .part-status')?.textContent ?? ''), null, { timeout: 30000 });
    const suggested = () => disc.$$eval('.account-list li', els => els.map(e => [e.querySelector('.name').textContent, e.querySelector('.via').textContent.trim()]));
    assert.deepEqual(await suggested(), [['Dan', 'Followed by Sam and Quinn'], ['Rita', 'Followed by Quinn']], 'bob, followed by sam, opted out of discovery');
    assert.match(await text(disc, '[data-part="accounts"] .part-status'), /^From 4 follows in 2 lists, of the 5 they hold, in \d+ requests\. 2 accounts hide whom they follow\. 1 account left out for having opted out of discovery or moved\. ?2 accounts could not be read/);
    assert.equal(await text(disc, '[data-part="accounts"] .deeper'), 'One more page of the list (1 request)');
    await disc.click('[data-part="accounts"] .deeper');
    await disc.waitForFunction(() => document.querySelector('[data-part="accounts"] .deeper').hidden, null, { timeout: 30000 });
    assert.deepEqual(await suggested(), [['Dan', 'Followed by Sam and Quinn'], ['Rita', 'Followed by Sam and Quinn']], 'sam\u2019s second page adds rita');
    assert.match(await text(disc, '[data-part="accounts"] .part-how'), /^From the whole lists of the 2 accounts that share them/);
    await shot(disc, 'e2e-discover');

    await disc.click('.tag-list a >> text=#Fediverse');
    await disc.waitForSelector('.tag-view .compare:not([hidden])', { timeout: 30000 });
    assert.deepEqual(routeOf(disc), { tag: 'Fediverse', in: mock.olga });
    const tagged = () => disc.$$eval('.tag-view .timeline .status .content', els => els.map(e => e.textContent.trim()));
    assert.deepEqual(await tagged(), ['Cats on the Fediverse', 'Reading the #Fediverse from the client']);
    assert.match(await text(disc, '.tag-status'), /^2 posts by 2 accounts with #Fediverse in the public posts of Olga and the 7 accounts they follow, back to Dec 24 \(from documents read earlier\)\./, 'eve\u2019s unread older pages could hold older posts, so the search stops at her oldest read post');
    await disc.click('.tag-view .compare button');
    await disc.waitForFunction(() => /timeline has/.test(document.querySelector('.compare-result').textContent), null, { timeout: 15000 });
    assert.match(await text(disc, '.compare-result'), /\u2019s #Fediverse timeline has 4 posts since Dec 24, 3 of them by these accounts\. This search found 2: 2 on both, and 0 that .* does not list\. It missed 1 that .* lists, by an account whose server only answers signed requests\./);
    await disc.click('.tag-view .more');
    await disc.waitForFunction(() => /from their first posts on/.test(document.querySelector('.tag-status').textContent), null, { timeout: 30000 });
    assert.deepEqual(await tagged(), ['Cats on the Fediverse', 'Reading the #Fediverse from the client', 'An older fediverse post', 'Frank posts from a server that hides its actors'], 'older posts join at the end');
    assert.ok(await disc.isHidden('.tag-view .more'), 'every outbox was read to its end');
    await shot(disc, 'e2e-tag');
    await disc.click('.tag-view .timeline a.hashtag');
    assert.deepEqual(routeOf(disc), { tag: 'Fediverse', in: mock.olga }, 'a hashtag in a post opens its posts among the same accounts');
    // The accounts followed in this browser work the same, without a profile.
    await disc.evaluate(list => localStorage.setItem('traversodon:follows', JSON.stringify(list)), [{ actor: `${mock.B}/users/sam` }, { actor: `${mock.B}/users/pia` }]);
    await disc.goto(`${APP}?discover=local`);
    await disc.waitForSelector('[data-part="tags"] .run:enabled', { timeout: 30000 });
    assert.equal(await text(disc, '.discover-status'), 'Through the 2 accounts you follow in this browser.');
    await disc.click('[data-part="tags"] .run');
    await disc.waitForSelector('[data-part="tags"] .run', { state: 'hidden', timeout: 30000 });
    assert.deepEqual(await disc.$$eval('.tag-list li', els => els.map(e => e.textContent.replace(/\s+/g, ' ').trim())), [
      '#cats 2 accounts \u00b7 3 posts \u00b7 latest 18h',
      '#Fediverse 1 account \u00b7 1 post \u00b7 latest 1d',
    ]);
    await disc.click('.tag-list a >> text=#cats');
    await disc.waitForFunction(() => /^3 posts by 2 accounts with #cats in the public posts of the 2 accounts you follow in this browser/.test(document.querySelector('.tag-status')?.textContent ?? ''), null, { timeout: 30000 });
    assert.deepEqual(routeOf(disc), { tag: 'cats', in: 'local' });
    assert.ok(await disc.isHidden('.tag-view .compare'), 'no server to compare with');
    await disc.evaluate(() => localStorage.removeItem('traversodon:follows'));
    await disc.goto(`${APP}?discover=${encodeURIComponent(`${mock.S}/ap/eve`)}`);
    await disc.waitForFunction(() => /nothing to discover/.test(document.querySelector('.discover-status')?.textContent ?? ''), null, { timeout: 30000 });
    assert.equal(await text(disc, '.discover-status'), 'Eve follows nobody yet, so there is nothing to discover through them.');
    // A server that rate-limits stops the list where it was, and is not asked again.
    await disc.close();
    mock.state.limited.add(`${mock.B}/users/sam/following?page=2`);
    const limited = await newPage();
    await limited.goto(`${APP}?discover=${encodeURIComponent(`${mock.B}/users/sam`)}`);
    await limited.waitForSelector('[data-part="accounts"] .run:enabled', { timeout: 30000 });
    assert.equal(await text(limited, '.discover-status'), `Through the 2 accounts that Sam follows. The list holds 3, but stopped there: ${new URL(mock.B).host} asked for fewer requests (HTTP 429). Servers limit the requests from one address, and a shared proxy is one address for everyone using it, so try again in a few minutes.`);
    await limited.click('[data-part="accounts"] .run');
    await limited.waitForFunction(() => /could not be read/.test(document.querySelector('[data-part="accounts"] .part-status')?.textContent ?? ''), null, { timeout: 30000 });
    assert.deepEqual(await limited.$$eval('[data-part="accounts"] .discover-problems li', els => els.map(e => e.textContent.replace(/^\S+ /, ''))), ['asked for fewer requests (HTTP 429)', 'asked for fewer requests (HTTP 429)'], 'dan and bob, on the same server, are not asked');
    mock.state.limited.clear();
    await limited.close();

    // Alice's own post opens its thread, read from her server's thread list by default.
    await page.locator('.timeline .status:not(:has(.boosted)) .content').click();
    await page.waitForSelector('.reach-run:enabled', { timeout: 60000 });
    assert.deepEqual(routeOf(page), { post: mock.root });
    assert.ok(await page.isVisible('.back'), 'Back shows once there is somewhere to go back to');
    assert.ok(await page.isChecked('.use-list'), 'the thread list is used by default');
    assert.match(await text(page, '.walk-stats'), /thread list named 2 replies \(1 request\)\. Comunica read 1 of them from their own servers/);
    let cards = await page.$$eval('.thread .status', els => els.map(e => e.textContent.replace(/\s+/g, ' ')));
    assert.equal(cards.length, 3, 'root plus the two listed replies');
    assert.ok(cards[0].includes('Root post by Alice'), 'the root comes first');
    assert.ok(cards.some(c => c.includes('Bob replies to Alice') && /after \d+\.\d s/.test(c)), 'each reply shows when it was read');
    assert.match(await text(page, '.thread .status.missing'), /its own server refuses unsigned requests \(HTTP 401\)/, 'Carol is listed, but her server refuses');
    await page.waitForFunction(() => document.querySelector('.thread .status.missing .name')?.textContent === 'Carol', null, { timeout: 15000 });
    assert.equal(await text(page, '.thread .status.missing .acct'), `@carol@${new URL(mock.C).host}`, 'her name comes from her server\u2019s Mastodon API');
    assert.equal(await count(page, '.thread .status.focus'), 1, 'the opened post is highlighted');
    assert.match(await text(page, '.thread .status.focus .found'), /^1 found of 2$/, 'direct replies read against the server\u2019s own count');

    // The reachability check walks the reply links too, and finds the reply the list missed.
    await page.click('.reach-run');
    await page.waitForSelector('.reach-result .strats', { timeout: 60000 });
    assert.match(await text(page, '.reach-result > p'), /The reply walk reached 2 of 3 known replies/);
    await page.waitForSelector('.thread .status >> text=Dan replies to Bob', { timeout: 5000 });
    assert.ok(await page.isHidden('.new-posts button'), 'Dan, who never reached Alice\u2019s server, appears in place');
    assert.equal(await count(page, '.thread .status.missing'), 1, 'only Carol is greyed out');
    await shot(page, 'e2e-thread');

    // The thread's own queries, and link traversal from its root in the console.
    await page.click('.col-head .view-queries');
    await page.waitForSelector('.qpanel[open] .qp-queries li');
    assert.ok(await page.isVisible('.qp-queries li >> text=Reply walk (link traversal)'));
    assert.match(await text(page, '.qp-queries li:has-text("Reply walk") .qn'), /^link traversal/);
    await page.click('.qpanel [data-tab="docs"]');
    await page.waitForSelector('.qp-docs li');
    const threadDocs = await page.$$eval('.qp-docs li', els => els.map(e => [...e.children].map(c => c.textContent.trim()).join(' ').replace(/\s+/g, ' ')));
    assert.ok(threadDocs.some(r => /^401 \/users\/carol\/statuses\/3 via proxy .*Listed post/.test(r)), `a refused document (${threadDocs.join(' | ')})`);
    await page.click('.qpanel [data-tab="console"]');
    assert.equal(await page.inputValue('.qp-seeds'), mock.root, 'link traversal starts from the thread\u2019s root');
    await page.selectOption('.qp-examples select', { label: 'Replies to a post (link traversal)' });
    assert.ok(await page.isChecked('input[name="qp-mode"][value="traversal"]'));
    assert.match(await runConsole(), /^2 results in .*, link traversal followed \d+ documents, /);
    const walked = await page.$$eval('.qp-results tbody tr td:first-child a', els => els.map(a => a.title).sort());
    assert.deepEqual(walked, [mock.bob, mock.dan].sort());
    await page.click('.qp-close');
    await page.waitForSelector('.qpanel', { state: 'detached' });

    // A reply read on the way up counts as read.
    const tab = await newPage();
    await tab.goto(`${APP}?post=${encodeURIComponent(mock.bob)}`);
    await tab.waitForSelector('.reach-run:enabled', { timeout: 60000 });
    assert.match(await text(tab, '.walk-stats'), /named 2 replies \(1 request\)\. Comunica read 1 of them/);
    await tab.close();

    // The status above the thread keeps its height while the thread loads, so the root stays where it was first shown.
    // A reply is drawn with its media, not without them first.
    const still = await newPage();
    const bobDoc = mock.docs[mock.bob];
    mock.docs[mock.bob] = { ...bobDoc, attachment: [{ type: 'Document', mediaType: 'image/png', url: `${mock.B}/media/bob.png`, name: 'A picture', width: 400, height: 300 }] };
    // Each delay applies twice, as the browser is refused Bob's post and the proxy asks again.
    mock.state.delays.set(mock.bob, 1000);
    await still.addInitScript(() => {
      window.e2eDrawn = [];
      new MutationObserver(records => {
        for (const r of records) for (const n of r.addedNodes) if (n.parentElement?.matches('.thread')) window.e2eDrawn.push([n.textContent.includes('Bob replies'), !!n.querySelector('.media')]);
      }).observe(document, { childList: true, subtree: true });
    });
    await still.goto(`${APP}?post=${encodeURIComponent(mock.root)}`);
    await still.waitForSelector('.thread .status');
    assert.ok(await still.isDisabled('.reach-run'), 'the reachability check waits for the thread');
    const rootTop = () => still.$eval('.thread .status', e => e.getBoundingClientRect().top);
    // The root slides in; its place counts once it has.
    await still.waitForFunction(() => !document.querySelector('.thread > li').getAnimations().some(a => a.animationName === 'status-in' && a.playState !== 'finished'));
    const firstTop = await rootTop();
    await still.waitForSelector('.reach-run:enabled', { timeout: 60000 });
    // Within a pixel: the root may still end its entry animation when first measured.
    assert.ok(Math.abs(await rootTop() - firstTop) < 1, `the root did not move (${firstTop} px, then ${await rootTop()} px)`);
    assert.deepEqual((await still.evaluate(() => window.e2eDrawn)).filter(([bob]) => bob), [[true, true]], 'Bob\u2019s reply came with its picture');
    mock.state.delays.delete(mock.bob);
    mock.docs[mock.bob] = bobDoc;
    await still.close();

    // Placeholders show under the root until the thread has loaded, or until 3 s after the first reply. A slow server
    // does not hold the thread up, and its late reply, which would land between replies on screen, waits behind a button.
    const slow = await newPage();
    mock.state.delays.set(mock.bob, 3500);
    await slow.goto(`${APP}?post=${encodeURIComponent(mock.root)}`);
    await slow.waitForSelector('.thread .status');
    assert.ok(await slow.isVisible('.thread-wait .placeholder'), 'placeholders under the root');
    await slow.waitForSelector('.thread .status.missing', { timeout: 10000 });
    assert.ok(await slow.isHidden('.thread-wait'), 'the placeholders go at the first paint');
    const slowTop = () => slow.$eval('.thread .status', e => e.getBoundingClientRect().top);
    await slow.waitForTimeout(500);
    const paintedTop = await slowTop();
    await slow.waitForSelector('.reach-run:enabled', { timeout: 10000 });
    const urls = () => slow.$$eval('.thread .status', els => els.map(e => e.dataset.url));
    assert.deepEqual(await urls(), [mock.root, mock.carol], 'the thread no longer waits for Bob\u2019s server');
    assert.match(await text(slow, '.axis-end'), /1 still on the way from slow servers/);
    await slow.waitForSelector('.new-posts:not([hidden]) button', { timeout: 10000 });
    assert.equal(await text(slow, '.new-posts button'), 'Show 1 new reply');
    assert.deepEqual(await urls(), [mock.root, mock.carol], 'Bob would land between cards on screen');
    assert.ok(Math.abs(await slowTop() - paintedTop) < 1, 'the status above the thread kept its height through the slow server');
    assert.doesNotMatch(await text(slow, '.axis-end'), /still on the way/);
    await slow.click('.new-posts button');
    await slow.waitForFunction(() => document.querySelectorAll('.thread .status').length === 3);
    assert.deepEqual(await urls(), [mock.root, mock.bob, mock.carol]);
    assert.ok(await slow.isHidden('.new-posts button'));
    mock.state.delays.delete(mock.bob);
    await slow.close();

    // Authors are read for the cards near the screen.
    const near = await browser.newPage({ viewport: { width: 1280, height: 400 } });
    const actorsAsked = [];
    near.on('request', r => {
      const m = decodeURIComponent(r.url()).match(/\/users\/(\w+)$/);
      if (m) actorsAsked.push(m[1]);
    });
    await near.goto(`${APP}?post=${encodeURIComponent(mock.root)}`);
    await near.waitForSelector('.reach-run:enabled', { timeout: 60000 });
    await near.waitForTimeout(500);
    assert.ok(actorsAsked.includes('alice') && !actorsAsked.includes('bob') && !actorsAsked.includes('carol'), `only Alice, near the screen (${actorsAsked})`);
    await near.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await near.waitForFunction(() => [...document.querySelectorAll('.thread .status .name')].map(e => e.textContent).join() === 'Alice,Bob,Carol', null, { timeout: 15000 });
    // They are kept for a day, so coming back reads none of them again.
    actorsAsked.length = 0;
    await near.reload();
    await near.waitForSelector('.reach-run:enabled', { timeout: 60000 });
    await near.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await near.waitForFunction(() => [...document.querySelectorAll('.thread .status .name')].map(e => e.textContent).join() === 'Alice,Bob,Carol', null, { timeout: 15000 });
    assert.deepEqual(actorsAsked, [], 'no author is read again');
    await near.close();

    // Without the list, Comunica follows the reply links from the start.
    await page.uncheck('.use-list');
    await page.waitForFunction(() => /Comunica found 2 replies by following links/.test(document.querySelector('.walk-stats')?.textContent ?? ''), null, { timeout: 60000 });
    cards = await page.$$eval('.thread .status', els => els.map(e => e.textContent.replace(/\s+/g, ' ')));
    assert.equal(cards.length, 3, 'root plus the two walked replies');
    assert.ok(cards.some(c => c.includes('Dan replies to Bob') && /after \d+\.\d s/.test(c)));
    assert.equal(await count(page, '.thread .status.missing'), 0, 'the walk never learns about Carol');
    assert.ok(!(await page.isChecked('.use-list')), 'the setting is kept');
    await page.check('.use-list');
    await page.waitForSelector('.walk-stats >> text=thread list named', { timeout: 60000 });
    await page.click('.reach-run');
    await page.waitForSelector('.reach-result .strats', { timeout: 60000 });

    // Click through to an author on another server, then back through history.
    await page.locator('.thread .status', { hasText: 'Dan replies' }).locator('.name').click();
    await page.waitForSelector('.profile-head .display-name >> text=Dan');
    await page.goBack();
    await page.waitForSelector('.reach-result .strats');
    assert.deepEqual(routeOf(page), { post: mock.root }, 'the thread comes back from history with its reachability check');
    await page.click('.back');
    await page.waitForSelector('.profile-head .display-name >> text=Alice');
    assert.ok(await page.isHidden('.back'));
    await page.click('.exit');
    await page.waitForSelector('#landing:not([hidden])');
    assert.equal(new URL(page.url()).search, '', 'Exit returns to the landing page');
    await page.goBack();
    await page.waitForSelector('.profile-head .display-name >> text=Alice');
    assert.ok(await page.isHidden('#landing'), 'browser back reopens the client');

    // A server that refuses unsigned requests: the header falls back to its API, the posts stay hidden.
    await page.goto(`${APP}?profile=${encodeURIComponent(`${mock.C}/users/carol`)}`);
    await page.waitForSelector('.profile-head .display-name');
    assert.equal(await text(page, '.display-name'), 'Carol');
    assert.match(await text(page, '.source'), /HTTP 401.*Mastodon API/);
    await page.waitForSelector('.timeline-note:not([hidden])');
    assert.match(await text(page, '.timeline-note'), /sign their requests \(HTTP 401\)/);

    // Leaving a thread mid-walk cancels it; coming back walks it again.
    await page.goto(`${APP}?post=${encodeURIComponent(mock.bob)}`);
    await page.waitForSelector('.thread .status');
    await page.locator('.thread .status.focus .name').click();
    await page.waitForSelector('.profile-head .display-name >> text=Bob');
    await page.goBack();
    await page.waitForSelector('.reach-run:enabled', { timeout: 60000 });
    assert.equal(await count(page, '.thread .status'), 3, 'the thread is complete after coming back');
    assert.match(await text(page, '.thread .status.focus'), /Bob replies to Alice/, 'the opened reply stays in focus');

    // Opened at a reply, the view keeps that reply where it is on screen while a late reply lands above it, also when
    // the placeholders below it go and leave too little page to scroll by.
    const erin = `${mock.B}/users/erin/statuses/9`;
    const listed = mock.docs[mock.ctx].first.items;
    mock.docs[erin] = { '@context': 'https://www.w3.org/ns/activitystreams', id: erin, type: 'Note', attributedTo: `${mock.B}/users/erin`, content: '<p>Erin replies to Alice first</p>', inReplyTo: mock.root, context: mock.ctx, published: '2026-12-01T09:59:00Z' };
    mock.docs[mock.ctx].first.items = [mock.root, erin, ...listed.slice(1)];
    mock.state.delays.set(erin, 2000);
    const low = await browser.newPage({ viewport: { width: 1280, height: 500 } });
    await low.addInitScript(() => {
      const look = () => {
        if (document.querySelector('.thread-wait:not([hidden])') && !document.querySelector('.thread .status.focus')) window.e2eEarlyWait = true;
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await low.goto(`${APP}?post=${encodeURIComponent(mock.bob)}`);
    await low.waitForSelector('.thread .status.focus');
    await low.waitForTimeout(700);
    const focusTop = () => low.$eval('.thread .status.focus', e => e.getBoundingClientRect().top);
    const before = await focusTop();
    await low.waitForSelector('.thread .status >> text=Erin replies to Alice first', { timeout: 15000 });
    assert.ok(await low.evaluate(() => scrollY) > 0, 'the page scrolled to the opened reply');
    assert.ok(!(await low.evaluate(() => window.e2eEarlyWait)), 'placeholders only show below the opened reply, so it does not push them down');
    assert.ok(Math.abs(await focusTop() - before) < 1, `the opened reply did not move (${before} px, then ${await focusTop()} px)`);
    assert.deepEqual(await low.$$eval('.thread .status .content', els => els.map(e => e.textContent.split(' ')[0])), ['Root', 'Erin', 'Bob'], 'the late reply went above it');
    // Opened at a reply that its server only shows to signed requests, the view still shows it in focus, from that server's API.
    // It is drawn from the API at once, not after another read of its own document, and the root then lands above it.
    mock.state.delays.set(mock.carol, 3000);
    const opened = Date.now();
    await low.goto(`${APP}?post=${encodeURIComponent(`${mock.C}/@carol/3`)}`);
    await low.waitForSelector('.thread .status.focus');
    assert.ok(Date.now() - opened < 1800, `the opened reply showed after ${Date.now() - opened} ms`);
    await low.waitForTimeout(500);
    const carolTop = await focusTop();
    await low.waitForSelector('.reach-run:enabled', { timeout: 60000 });
    assert.match(await text(low, '.thread .status.focus'), /Carol replies to Alice/);
    assert.ok(Math.abs(await focusTop() - carolTop) < 1, 'the opened reply stayed in place');
    mock.state.delays.delete(mock.carol);
    await low.close();
    mock.docs[mock.ctx].first.items = listed;
    delete mock.docs[erin];
    mock.state.delays.delete(erin);

    // A reply drawn before its parent arrived would move up among the cards on screen once the parent does. It stays
    // put instead, and moves with its parent when the button is pressed.
    const late = `${mock.B}/users/erin/statuses/10`;
    const faye = `${mock.B}/users/faye/statuses/11`;
    const note = (id, content, inReplyTo, published) => ({ '@context': 'https://www.w3.org/ns/activitystreams', id, type: 'Note', attributedTo: id.replace(/\/statuses\/.*/, ''), content, inReplyTo, context: mock.ctx, published });
    mock.docs[late] = note(late, '<p>Erin answers late</p>', mock.root, '2026-12-01T09:58:00Z');
    mock.docs[faye] = note(faye, '<p>Faye replies to Erin</p>', late, '2026-12-01T10:30:00Z');
    mock.docs[mock.ctx].first.items = [mock.root, late, faye, ...listed.slice(1)];
    mock.state.delays.set(late, 2500);
    const orphan = await browser.newPage();
    await orphan.goto(`${APP}?post=${encodeURIComponent(mock.root)}`);
    await orphan.waitForSelector('.thread .status >> text=Faye replies to Erin', { timeout: 15000 });
    await orphan.waitForTimeout(500);
    const cardTops = () => orphan.$$eval('.thread > li', els => els.map(e => Math.round(e.getBoundingClientRect().top)));
    const drawnTops = await cardTops();
    await orphan.waitForSelector('.new-posts button >> text=Show 2 new replies', { timeout: 15000 });
    assert.deepEqual(await cardTops(), drawnTops, 'nothing on screen moved when the parent arrived');
    await orphan.click('.new-posts button');
    await orphan.waitForSelector('.thread .status >> text=Erin answers late');
    const order = await orphan.$$eval('.thread .status .content', els => els.map(e => e.textContent.split(' ')[0]));
    assert.deepEqual(order.slice(0, 3), ['Root', 'Erin', 'Faye'], `the reply went under its parent (${order.join(', ')})`);
    await orphan.close();
    mock.docs[mock.ctx].first.items = listed;
    delete mock.docs[late];
    delete mock.docs[faye];
    mock.state.delays.delete(late);

    // Sign in, then let the home server fetch the reply that needs signed requests.
    await page.click('.exit');
    await page.fill('#open-input', mock.bob);
    await page.fill('#instance', mock.A);
    await page.click('#sign-in');
    await page.waitForSelector('.reach-run:enabled', { timeout: 60000 });
    assert.deepEqual(routeOf(page), { post: mock.bob }, 'the post opens after the sign-in round trip');
    assert.equal(mock.state.apps, 1, 'app registered once');
    await page.click('.reach-run');
    await page.waitForSelector('#via-home', { timeout: 60000 });
    assert.ok(await page.isVisible('.known >> text=Your server'), 'the home server view shows on each card');
    await page.click('#via-home');
    await page.waitForSelector('.via-tag', { timeout: 15000 });
    assert.match(await text(page, '.thread li:has(.via-tag) .status'), /fetched by your server/);
    await page.click('.exit');
    await page.click('#sign-out');
    await page.waitForSelector('#auth-form:not([hidden])');
    assert.equal(mock.state.tokens.size, 0, 'token revoked on sign-out');

    // Without a proxy the client says so instead of failing.
    const bare = await newPage();
    if (hostedOrigin) await bare.route(`${hostedOrigin}/**`, route => route.abort());
    await bare.goto(`${BARE}?post=${encodeURIComponent(mock.root)}`);
    await bare.waitForSelector('#app .notice >> text=needs a proxy');
    assert.ok(!(await bare.textContent('#proxy-status')).includes(BARE), 'the implicit localhost probe is not reported');
    await shot(bare, 'e2e-no-proxy');
    await bare.click('.exit');
    await bare.fill('#proxy-url', `${APP}proxy?url=`);
    await bare.click('#proxy-save');
    await bare.waitForFunction(() => document.getElementById('proxy-status').textContent.includes('The client uses'));
    await bare.goto(`${BARE}?post=${encodeURIComponent(mock.root)}`);
    await bare.waitForSelector('.reach-run:enabled', { timeout: 60000 });
    assert.equal(await count(bare, '.thread .status'), 3, 'a saved proxy is used');

    // The link of hermit-crab proxy-token --link sets up the signing proxy of the reader's own server.
    const signing = await newPage();
    if (hostedOrigin) await signing.route(`${hostedOrigin}/**`, route => route.abort());
    const carolActor = `${mock.C}/users/carol`;
    await signing.goto(`${BARE}?profile=${encodeURIComponent(carolActor)}#signing-proxy=${encodeURIComponent(mock.signingSetting)}`);
    await signing.waitForSelector('.profile-head .display-name >> text=Carol', { timeout: 30000 });
    assert.equal(new URL(signing.url()).hash, '', 'the token leaves the address bar');
    assert.match(await text(signing, '#proxy-status'), /The client uses the signing proxy of 127\.0\.0\.1:\d+\./);
    assert.match(await text(signing, '.source'), /Read with Comunica from .*, signed by your server, as it only answers signed requests\./);
    await signing.waitForSelector('.timeline .status >> text=Carol posts for signed requests only', { timeout: 30000 });
    assert.ok(mock.state.signed.includes(carolActor) && mock.state.signed.includes(`${carolActor}/outbox?page=true`), 'the actor and outbox were read signed');
    assert.ok(await signing.locator('.requests .route >> text=signed by your server').count() >= 2, 'the request log says which requests were signed');
    await shot(signing, 'e2e-signing-proxy');
    await signing.click('.exit');
    assert.match(await text(signing, '#signing-status'), /reads through the proxy of .*valid until/);
    await signing.click('#signing-remove');
    await signing.waitForFunction(() => document.getElementById('signing-status').textContent.includes('hermit-crab proxy-token'));
    assert.ok(await signing.isHidden('#signing-remove'));
    await signing.fill('#signing-url', mock.signingSetting.replace('e2e', 'wrong'));
    await signing.click('#signing-save');
    await signing.waitForFunction(() => document.getElementById('signing-status').textContent.includes('refused: The token is not valid'));
    await signing.fill('#signing-url', mock.signingSetting);
    await signing.click('#signing-save');
    await signing.waitForFunction(() => document.getElementById('proxy-status').textContent.includes('signing proxy'));
    assert.equal(await signing.inputValue('#signing-url'), '', 'a saved token leaves the field');

    // Sign in to post on a server with ActivityPub's client-to-server API, then post, edit and delete. WebFinger goes
    // over https, which the mock's H gets as http. The first access token expires at once, so the first post renews it.
    const poster = await newPage();
    if (hostedOrigin) await poster.route(`${hostedOrigin}/**`, route => route.abort());
    const hHost = new URL(mock.H).host;
    await poster.route(u => u.protocol === 'https:' && u.host === hHost, async route => {
      const u = new URL(route.request().url());
      u.protocol = 'http:';
      await route.fulfill({ response: await route.fetch({ url: u.href }) });
    });
    const testActor = mock.posting.actor;
    await poster.goto(BARE);
    await poster.fill('#proxy-url', `${APP}proxy?url=`);
    await poster.click('#proxy-save');
    await poster.waitForFunction(() => document.getElementById('proxy-status').textContent.includes('The client uses'));
    assert.match(await text(poster, '#post-status'), /client-to-server API, such as a Hermit Crab site/);
    await poster.fill('#post-account', `${mock.B}/users/bob`);
    await poster.click('#post-sign-in');
    await poster.waitForFunction(() => document.getElementById('post-status').textContent.includes('does not offer'));
    assert.match(await text(poster, '#post-status'), /^127\.0\.0\.1:\d+ does not offer ActivityPub’s client-to-server API, so Traversodon can’t post there\. Mastodon servers don’t offer it\./);
    mock.posting.expiresIn = 30;
    await poster.fill('#post-account', `@test@${hHost}`);
    await poster.click('#post-sign-in');
    await poster.waitForSelector('text=Traversodon wants to post as test.');
    assert.equal(new URL(poster.url()).origin, mock.H, 'the server\u2019s own sign-in page');
    await poster.click('button[value="allow"]');
    await poster.waitForSelector('.home-view .composer textarea', { timeout: 30000 });
    assert.deepEqual(routeOf(poster), { home: `@test@${hHost}` }, 'the home timeline of the account that signed in, without the code');
    assert.equal(await poster.evaluate(() => localStorage.getItem('traversodon:me')), `@test@${hHost}`);
    await poster.waitForFunction(() => /only their own posts show/.test(document.querySelector('.home-status').textContent));

    // HTML in a post is refused by the server, which says why; the text stays in the box.
    await poster.fill('.home-view .composer textarea', 'A <b>bold</b> try');
    await poster.click('.home-view .composer button[type="submit"]');
    await poster.waitForSelector('.home-view .composer-error >> text=Posts may not contain HTML');
    assert.equal(await poster.inputValue('.home-view .composer textarea'), 'A <b>bold</b> try');
    assert.equal(mock.posting.refreshes, 1, 'the expiring token was renewed first');
    const [refused, afterRefused] = mock.posting.activities;
    assert.equal(refused.token, [...mock.posting.access.keys()].at(-1), 'with the renewed token');
    assert.equal(afterRefused, undefined);

    mock.posting.expiresIn = 3600;
    await poster.fill('.home-view .composer textarea', 'Hello from *Traversodon*\n\nSecond paragraph');
    await poster.click('.home-view .composer .cw-toggle');
    await poster.fill('.home-view .composer input[name="cw"]', 'Testing');
    await poster.selectOption('.home-view .composer select', 'unlisted');
    await poster.click('.home-view .composer button[type="submit"]');
    await poster.waitForSelector('.home-view .composer-note >> text=Posted.');
    const createdActivity = mock.posting.activities.at(-1);
    assert.equal(createdActivity.type, 'Create');
    assert.deepEqual([createdActivity.object.to, createdActivity.object.cc, createdActivity.object.summary], [[`${testActor}/followers`], ['https://www.w3.org/ns/activitystreams#Public'], 'Testing']);
    assert.deepEqual(createdActivity.object.source, { content: 'Hello from *Traversodon*\n\nSecond paragraph', mediaType: 'text/markdown' });
    assert.equal(await poster.inputValue('.home-view .composer textarea'), '', 'the box empties');
    assert.ok(await poster.isHidden('.home-view .composer input[name="cw"]'));
    const ownCard = poster.locator('.home-view .timeline .status').first();
    await ownCard.locator('.cw >> text=Testing').waitFor();
    assert.equal(await ownCard.getAttribute('data-url'), `${testActor}/posts/1`, 'the new post shows at the top at once');
    await ownCard.locator('.reveal').click();
    assert.match(await ownCard.locator('.cw-body').textContent(), /Hello from \*Traversodon\*/);
    await shot(poster, 'e2e-posted');

    // Edit loads the post's Markdown; Save shows the post as the server serves it then.
    await ownCard.locator('[data-own="edit"]').click();
    const ownEditor = ownCard.locator('.composer.editing');
    await ownEditor.waitFor();
    assert.equal(await ownEditor.locator('textarea').inputValue(), 'Hello from *Traversodon*\n\nSecond paragraph');
    assert.equal(await ownEditor.locator('input[name="cw"]').inputValue(), 'Testing');
    assert.deepEqual(routeOf(poster), { home: `@test@${hHost}` }, 'a click in the box does not open the thread');
    await ownEditor.locator('textarea').fill('Edited from Traversodon');
    await ownEditor.locator('.cw-toggle').click();
    await ownEditor.locator('button[type="submit"]').click();
    await ownCard.locator('.own-note >> text=Saved.').waitFor();
    assert.equal(await ownCard.locator('.content').textContent(), 'Edited from Traversodon');
    assert.equal(await ownCard.locator('.cw').count(), 0, 'the content warning is gone');
    assert.deepEqual(mock.posting.activities.at(-1).object.summary, null);

    // Delete asks first.
    await ownCard.locator('[data-own="delete"]').click();
    await ownCard.locator('[data-own="keep"]').click();
    assert.equal(mock.posting.activities.at(-1).type, 'Update', 'kept');
    await ownCard.locator('[data-own="delete"]').click();
    await ownCard.locator('[data-own="confirm"]').click();
    await ownCard.locator('text=You deleted this post.').waitFor();
    assert.deepEqual([mock.posting.activities.at(-1).type, mock.posting.activities.at(-1).object], ['Delete', `${testActor}/posts/1`]);

    // The profile of the account that signed in has the box too, and Edit and Delete on its posts.
    await poster.click('.home-view .timeline .status .name');
    await poster.waitForSelector('.profile-view .composer textarea');
    await poster.fill('.profile-view .composer textarea', 'Posted from the profile');
    await poster.keyboard.press('Control+Enter');
    await poster.waitForSelector('.profile-view .timeline .status >> text=Posted from the profile');
    assert.ok(await poster.isVisible('.profile-view .timeline .status [data-own="edit"]'));
    await poster.click('.exit');
    assert.match(await text(poster, '#post-status'), new RegExp(`^Signed in as @test@${hHost.replace(/\./g, '\\.')}\.`));
    await poster.click('#post-sign-out');
    await poster.waitForSelector('#post-form:not([hidden])');
    assert.equal(mock.posting.revoked.length, 1, 'the grant ends on the server');
    assert.equal(await poster.evaluate(() => localStorage.getItem('traversodon:c2s')), null);
    await poster.close();

    // Only the addresses that the client document lists can sign in.
    const elsewherePage = await newPage();
    await elsewherePage.goto(APP);
    assert.ok(await elsewherePage.isDisabled('#post-sign-in'));
    assert.match(await text(elsewherePage, '#post-status'), /Posting works on https:\/\/traversodon\.rubensworks\.net\/, the address that Traversodon’s client document names\./);
    await elsewherePage.close();

    if (hostedOrigin) {
      const hosted = await newPage();
      // Stand-in for the hosted Worker: the local proxy runs the same handler.
      await hosted.route(`${hostedOrigin}/**`, async route => {
        const url = route.request().url();
        // A slow health check, so the client opens before the proxy is known.
        if (url.endsWith('/proxy/health')) await new Promise(r => setTimeout(r, 1500));
        const response = await route.fetch({ url: url.replace(hostedOrigin, APP.slice(0, -1)) });
        await route.fulfill({ response });
      });
      await hosted.goto(BARE);
      await hosted.fill('#open-input', alice);
      await hosted.click('#open');
      await hosted.waitForSelector('.profile-head .display-name', { timeout: 30000 });
      assert.ok((await hosted.textContent('#proxy-status')).includes('hosted proxy'), 'the hosted proxy is used by default');
    }

    // The home screen app: an installable manifest, the app shell without the network, and a launch that opens the
    // views it showed last, Back leading through them, where the reader was.
    const phone = await browser.newContext({ viewport: { width: 390, height: 700 }, hasTouch: true });
    await phone.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP });
    const pwa = await phone.newPage();
    pwa.on('pageerror', e => errors.push(e.message));
    await pwa.goto(APP);
    const cdp = await phone.newCDPSession(pwa);
    const manifest = await cdp.send('Page.getAppManifest');
    assert.deepEqual(manifest.errors, [], 'the manifest parses');
    assert.equal(manifest.url, `${APP}manifest.webmanifest`);
    await pwa.evaluate(() => navigator.serviceWorker.ready.then(() => null));
    await pwa.reload();
    assert.ok(await pwa.evaluate(() => !!navigator.serviceWorker.controller), 'the service worker serves the app');
    assert.deepEqual((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors, [], 'installable');
    const savedViews = () => pwa.evaluate(() => JSON.parse(localStorage.getItem('traversodon:last-view')));
    const homeRead = async p => {
      await p.waitForFunction(() => /^Posts of/.test(document.querySelector('.home-status')?.textContent)
        && !document.querySelector('.home-view .timeline .loading, .home-view .timeline .placeholder'), null, { timeout: 30000 });
      if (await p.isVisible('.new-posts button')) await p.click('.new-posts button');
    };

    await pwa.waitForFunction(() => document.getElementById('proxy-status').textContent.includes('local proxy'));
    await pwa.fill('#home-input', ruben);
    await pwa.click('#home');
    await homeRead(pwa);
    await pwa.locator('.home-view .timeline .status', { hasText: 'Root post by Alice' }).locator('.content').click();
    await pwa.waitForSelector('.thread-view .status.focus');
    assert.deepEqual((await savedViews()).stack.map(s => Object.keys(Object.fromEntries(new URLSearchParams(s)))), [['home'], ['post']]);

    const launched = await phone.newPage();
    launched.on('pageerror', e => errors.push(e.message));
    await launched.goto(`${APP}?launch`);
    await launched.waitForSelector('.thread-view .status.focus');
    assert.deepEqual(Object.keys(routeOf(launched)), ['post'], 'a launch opens the last view');
    assert.ok(await launched.isVisible('.col-head .back'), 'with Back to the view before it');
    await launched.click('.col-head .back');
    await launched.waitForSelector('.home-view .timeline .status');
    assert.deepEqual(routeOf(launched), { home: ruben });
    await launched.close();

    // Where the reader was: the post at the top of the screen, put back as the timeline fills after a launch.
    await pwa.click('.col-head .back');
    await homeRead(pwa);
    const spotted = pwa.locator('.home-view .timeline .status', { hasText: 'Eve\'s post number 3.' });
    const spottedUrl = await spotted.getAttribute('data-url');
    const spotTop = await pwa.evaluate(url => {
      const post = [...document.querySelectorAll('article.status')].find(a => a.dataset.url === url);
      const top = Math.round(document.querySelector('.col-head').getBoundingClientRect().bottom) + 4;
      scrollBy(0, post.getBoundingClientRect().top - top);
      return top;
    }, spottedUrl);
    await pwa.waitForFunction(url => JSON.parse(localStorage.getItem('traversodon:last-view')).spot?.url === url, spottedUrl);
    assert.equal((await savedViews()).spot.top, spotTop, 'the first post below the bars');
    const relaunched = await phone.newPage();
    relaunched.on('pageerror', e => errors.push(e.message));
    await relaunched.goto(`${APP}?launch`);
    await relaunched.waitForFunction(([url, top]) => {
      const post = [...document.querySelectorAll('.home-view article.status')].find(a => a.dataset.url === url);
      return post && Math.abs(post.getBoundingClientRect().top - top) < 2;
    }, [spottedUrl, spotTop], { timeout: 20000 });
    assert.deepEqual(routeOf(relaunched), { home: ruben }, 'the start URL gave way to the view');
    await relaunched.close();

    // Without the network, the app still opens, and says what it cannot reach.
    await phone.setOffline(true);
    await pwa.goto(`${APP}?launch`);
    await pwa.waitForSelector('#app .views .notice');
    assert.deepEqual(routeOf(pwa), { home: ruben });
    assert.ok(await pwa.evaluate(() => getComputedStyle(document.querySelector('.app-bar')).position === 'sticky'), 'with its styles');
    await phone.setOffline(false);

    // A link carries the accounts followed here, the profile and the thread list setting to another browser's storage.
    await pwa.goto(APP);
    await pwa.evaluate(a => {
      localStorage.setItem('traversodon:follows', JSON.stringify([{ actor: a }, { handle: '@zoe@b.test' }]));
      localStorage.setItem('xray:thread-list', 'off');
    }, alice);
    await pwa.reload();
    await pwa.click('#transfer-copy');
    await pwa.waitForFunction(() => /^Copied a link with 2 accounts and your profile/.test(document.getElementById('transfer-note').textContent));
    const link = await pwa.evaluate(() => navigator.clipboard.readText());
    assert.match(link, /^http:\/\/localhost:\d+\/#transfer=/);
    const elsewhere = await browser.newContext({ viewport: { width: 390, height: 700 } });
    const tab2 = await elsewhere.newPage();
    tab2.on('pageerror', e => errors.push(e.message));
    await tab2.goto(link);
    await tab2.waitForFunction(() => /^This link holds 2 accounts and your profile/.test(document.getElementById('transfer-note').textContent));
    assert.equal(await tab2.evaluate(() => localStorage.getItem('traversodon:follows')), null, 'nothing is taken before Import');
    await tab2.click('#transfer-import');
    await tab2.waitForFunction(() => /^Imported 2 accounts and your profile .*: 2 new here\.$/.test(document.getElementById('transfer-note').textContent));
    assert.deepEqual(await tab2.evaluate(() => [JSON.parse(localStorage.getItem('traversodon:follows')).length, localStorage.getItem('traversodon:me'), localStorage.getItem('xray:thread-list'), location.hash]), [2, ruben, 'off', '']);
    assert.equal(await tab2.inputValue('#home-input'), ruben);
    assert.match(await text(tab2, '#local-note'), /^You follow 2 accounts in this browser\.$/);
    await elsewhere.close();
    await phone.close();

    const findings = await newPage();
    await findings.goto(`${APP}findings.html`);
    await findings.waitForSelector('#bars .bar');
    await findings.locator('#bars .bar').nth(1).click();
    await findings.waitForSelector('#detail .post');
    await shot(findings, 'e2e-findings');

    if (process.env.XRAY_REAL) {
      await page.goto(APP);
      await page.waitForFunction(() => document.getElementById('proxy-status').textContent.includes('local proxy'));
      await page.locator('#examples a.example').nth(1).click();
      await page.waitForSelector('.thread-view.live .thread .status:not(.focus)', { timeout: 30000 });
      await shot(page, 'e2e-real-streaming');
      await page.waitForSelector('.reach-run:enabled', { timeout: 180000 });
      await page.click('.exit');
      await page.locator('#profiles a.example').nth(1).click();
      await page.waitForSelector('.timeline .boosted', { timeout: 60000 });
      await shot(page, 'e2e-real-profile');
    }
    assert.deepEqual(errors, [], 'no page errors');
    console.log('e2e ok');
  } finally {
    await browser.close();
    proxy.kill();
    bareServer.close();
    await mock.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
