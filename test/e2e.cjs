// Browser test of the built app: sign in to a mock Mastodon server, run a live X-ray, fetch hidden posts.
// Needs Playwright and a build: npm run build && node test/e2e.cjs
// Optional: XRAY_REAL=1 also clicks a real example thread. SHOTS=<dir> saves screenshots.
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

const PORT = 8788;
const APP = `http://localhost:${PORT}/`;
// The built app without a proxy, like GitHub Pages.
const BARE_PORT = 8790;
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
const shot = (page, name, locator) => process.env.SHOTS && (locator ?? page).screenshot({ path: path.join(process.env.SHOTS, `${name}.png`), ...(locator ? {} : { fullPage: false }) });

(async () => {
  const { startMockFediverse } = await import('./mock-fediverse.mjs');
  const { HOSTED_PROXY } = await import('../src/config.js');
  const hostedOrigin = HOSTED_PROXY && new URL(HOSTED_PROXY).origin;
  const mock = await startMockFediverse();
  const proxy = spawn(process.execPath, [path.join(__dirname, '../scripts/proxy.mjs')], { env: { ...process.env, PORT: String(PORT), XRAY_PROXY_ALLOW_LOCAL: '1', XRAY_ALLOWED_ORIGINS: BARE.slice(0, -1) }, stdio: 'ignore' });
  const bareServer = serveDist();
  await new Promise(r => setTimeout(r, 800));
  const browser = await chromium.launch();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on('pageerror', e => errors.push(e.message));

    await page.goto(APP);
    await page.waitForFunction(() => document.getElementById('proxy-status').textContent.includes('local proxy'));
    const examples = await page.$$eval('#examples a.example', els => els.map(e => e.getAttribute('href')));
    assert.equal(examples.length, 3, 'three example threads');
    assert.ok(examples.every(h => h.startsWith('?post=https')), 'examples are shareable links');
    assert.ok(await page.isChecked('#mode-comunica'), 'Comunica mode is the default');
    assert.equal(await page.$eval('#mode-note', e => e.classList.contains('warn')), false, 'no proxy warning when a proxy is found');
    await shot(page, 'e2e-home');
    await page.fill('#post-url', mock.bob);
    await page.fill('#instance', mock.A);
    await page.click('#sign-in');
    await page.waitForURL(u => u.href.startsWith(APP) && !u.search, { timeout: 15000 });
    await page.waitForFunction(() => document.getElementById('auth-status').textContent.includes('Signed in'));
    assert.equal(await page.inputValue('#post-url'), mock.bob, 'post link survives the sign-in round trip');
    assert.equal(mock.state.apps, 1, 'app registered once');

    await page.click('#run');
    await page.waitForSelector('.feed-summary .strats', { timeout: 60000 });
    assert.equal(new URL(page.url()).searchParams.get('post'), mock.bob, 'the run is reflected in the address bar');
    const rows = await page.$$eval('.toot', els => els.map(e => e.textContent));
    assert.equal(rows.length, 4, 'root plus three replies');
    assert.ok(rows[0].includes('Root post by Alice'), 'the root post comes first');
    assert.ok(rows.some(r => r.includes('Dan replies to Bob') && r.includes('Walked') && /after \d+\.\d s/.test(r)), 'Dan found by the walk, with its arrival time');
    assert.ok(rows.some(r => r.includes('carol') && r.includes('Signed fetch only')), 'Carol behind signed fetch');
    assert.equal(await page.locator('.toot.missing').count(), 1, 'only Carol is greyed out');
    assert.match(await page.textContent('.feed-stats'), /The walk found 2 replies/);
    assert.ok(await page.isVisible('.known >> text=Your server'), 'home server view shown on each card');
    await shot(page, 'e2e-mock-before', page.locator('#live'));

    await page.click('#via-home');
    await page.waitForSelector('.via-tag', { timeout: 15000 });
    const carol = await page.$eval('.toot:has(.via-tag)', e => e.textContent);
    assert.ok(carol.includes('(fetched by your server)'), 'Carol\'s text now comes from the home server');
    await shot(page, 'e2e-mock-after', page.locator('#live'));

    await page.click('#sign-out');
    await page.waitForSelector('#auth-form:not([hidden])');
    assert.equal(mock.state.tokens.size, 0, 'token revoked on sign-out');

    await page.goto(`${APP}?post=${encodeURIComponent(mock.bob)}`);
    await page.waitForSelector('.feed-summary .strats', { timeout: 60000 });
    assert.equal(await page.inputValue('#post-url'), mock.bob, 'a shared link runs the X-ray on load');

    await page.fill('#post-url', mock.root);
    await page.click('#run');
    await page.waitForSelector('.toot.root');
    assert.ok(await page.isEnabled('#run'), 'another post can be picked while a run is going');
    await page.fill('#post-url', mock.bob);
    await page.click('#run');
    await page.waitForSelector('.feed-summary .strats', { timeout: 60000 });
    await page.waitForTimeout(500);
    assert.equal(new URL(page.url()).searchParams.get('post'), mock.bob, 'the last pick wins');
    assert.equal(await page.locator('.feed').count(), 1, 'the cancelled run leaves nothing behind');
    assert.equal(await page.locator('.toot').count(), 4);
    assert.match(await page.textContent('.feed-stats'), /The walk found 2 replies/);

    const bare = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    bare.on('pageerror', e => errors.push(e.message));
    if (hostedOrigin) await bare.route(`${hostedOrigin}/**`, route => route.abort());
    await bare.goto(BARE);
    await bare.waitForSelector('#mode-note.warn');
    assert.ok(await bare.isChecked('#mode-comunica'), 'Comunica stays the default without a proxy');
    assert.ok(!(await bare.textContent('#proxy-status')).includes(BARE), 'the implicit localhost probe is not reported');
    await shot(bare, 'e2e-no-proxy-home');
    await bare.fill('#post-url', mock.root);
    await bare.click('#run');
    await bare.waitForSelector('.need-proxy');
    await shot(bare, 'e2e-need-proxy', bare.locator('#live'));
    await bare.click('.need-proxy a[href="#proxy-setting"]');
    await bare.waitForTimeout(800);
    assert.ok(Math.abs(await bare.$eval('#proxy-setting', e => e.getBoundingClientRect().top)) < 60, 'an in-page link does not re-run the X-ray');
    await bare.click('#use-api');
    await bare.waitForSelector('.feed-summary .strats', { timeout: 30000 });
    assert.equal(new URL(bare.url()).searchParams.get('mode'), 'api', 'the mode is part of the shared link');
    assert.ok(await bare.isChecked('#mode-api'), 'the switch shows the mode that ran');
    const apiRows = await bare.$$eval('.toot', els => els.map(e => e.textContent));
    assert.equal(apiRows.length, 3, 'root plus the two replies the origin API lists');
    assert.ok(apiRows[0].includes('Root post by Alice'), 'the root post text comes from the API');
    assert.equal(await bare.locator('.strat.off', { hasText: 'Not run' }).count(), 2, 'both Comunica views are marked as not run');
    await shot(bare, 'e2e-api-mode', bare.locator('#live'));
    await bare.goBack();
    await bare.waitForSelector('.need-proxy');
    assert.ok(await bare.isChecked('#mode-comunica'), 'going back restores Comunica mode');
    await bare.fill('#proxy-url', `${APP}proxy?url=`);
    await bare.click('#proxy-save');
    await bare.waitForFunction(() => document.getElementById('proxy-status').textContent.includes('Comunica mode uses'));
    assert.equal(await bare.$eval('#mode-note', e => e.classList.contains('warn')), false, 'a saved proxy clears the warning');
    await bare.click('#run');
    await bare.waitForSelector('.feed-summary .strats', { timeout: 60000 });
    assert.ok((await bare.textContent('#live-result')).includes('The reply walk reached'), 'Comunica mode runs through a saved proxy');

    if (hostedOrigin) {
      const hosted = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      hosted.on('pageerror', e => errors.push(e.message));
      // Stand-in for the hosted Worker: the local proxy runs the same handler.
      await hosted.route(`${hostedOrigin}/**`, async route => {
        const url = route.request().url();
        // A slow health check, so the run below starts before the proxy is known.
        if (url.endsWith('/proxy/health')) await new Promise(r => setTimeout(r, 1500));
        const response = await route.fetch({ url: url.replace(hostedOrigin, APP.slice(0, -1)) });
        await route.fulfill({ response });
      });
      await hosted.goto(BARE);
      await hosted.fill('#post-url', mock.bob);
      await hosted.click('#run');
      await hosted.waitForSelector('.feed-summary .strats', { timeout: 60000 });
      assert.ok((await hosted.textContent('#proxy-status')).includes('hosted proxy'), 'the hosted proxy is used by default');
      assert.ok((await hosted.textContent('#live-result')).includes('The reply walk reached'), 'a run started before the proxy check waits for it');
    }

    const findings = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    findings.on('pageerror', e => errors.push(e.message));
    await findings.goto(`${APP}findings.html`);
    await findings.waitForSelector('#bars .bar');
    await findings.locator('#bars .bar').nth(1).click();
    await findings.waitForSelector('#detail .post');
    await shot(findings, 'e2e-findings');

    if (process.env.XRAY_REAL) {
      await page.goto(APP);
      await page.waitForFunction(() => document.getElementById('proxy-status').textContent.includes('local proxy'));
      await page.locator('#examples a.example').nth(1).click();
      await page.waitForSelector('#live-progress .host', { timeout: 30000 });
      await page.waitForSelector('.toot:not(.root)', { timeout: 30000 });
      assert.ok(await page.isVisible('.live-badge'), 'replies show while the walk is still running');
      await page.waitForSelector('.feed-summary .strats', { timeout: 180000 });
      await shot(page, 'e2e-real-result', page.locator('#live'));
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
