// Browser test of the built app: sign in to a mock Mastodon server, run a live X-ray, fetch hidden posts.
// Needs Playwright and a build: npm run build && node test/e2e.cjs
// Optional: XRAY_REAL_URL=<post link> also runs a live X-ray on the real fediverse. SHOTS=<dir> saves screenshots.
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

const PORT = 8788;
const APP = `http://localhost:${PORT}/`;
const shot = (page, name, locator) => process.env.SHOTS && (locator ?? page).screenshot({ path: path.join(process.env.SHOTS, `${name}.png`), ...(locator ? {} : { fullPage: false }) });

(async () => {
  const { startMockFediverse } = await import('./mock-fediverse.mjs');
  const mock = await startMockFediverse();
  const proxy = spawn(process.execPath, [path.join(__dirname, '../scripts/proxy.mjs')], { env: { ...process.env, PORT: String(PORT), XRAY_PROXY_ALLOW_LOCAL: '1' }, stdio: 'ignore' });
  await new Promise(r => setTimeout(r, 800));
  const browser = await chromium.launch();
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on('pageerror', e => errors.push(e.message));

    await page.goto(`${APP}#live`);
    await page.waitForFunction(() => document.getElementById('proxy-status').textContent.includes('local proxy'));
    await page.fill('#post-url', mock.bob);
    await page.fill('#instance', mock.A);
    await page.click('#sign-in');
    await page.waitForURL(u => u.href.startsWith(APP) && !u.search, { timeout: 15000 });
    await page.waitForFunction(() => document.getElementById('auth-status').textContent.includes('Signed in'));
    assert.equal(await page.inputValue('#post-url'), mock.bob, 'post link survives the sign-in round trip');
    assert.equal(mock.state.apps, 1, 'app registered once');

    await page.click('#run');
    await page.waitForSelector('#live-result .post:not(.head)', { timeout: 60000 });
    const rows = await page.$$eval('#live-result .post:not(.head)', els => els.map(e => e.textContent));
    assert.equal(rows.length, 4, 'root plus three replies');
    assert.ok(rows.some(r => r.includes('Dan replies to Bob') && r.includes('Walked')), 'Dan found by the walk');
    assert.ok(rows.some(r => r.includes('carol') && r.includes('Signed fetch only')), 'Carol behind signed fetch');
    assert.ok(await page.isVisible('text=Your server'), 'home server column shown');
    await shot(page, 'e2e-mock-before', page.locator('#live'));

    await page.click('#via-home');
    await page.waitForSelector('.via-tag', { timeout: 15000 });
    const carol = await page.$eval('#live-result .post:has(.via-tag)', e => e.textContent);
    assert.ok(carol.includes('(fetched by your server)'), 'Carol\'s text now comes from the home server');
    await shot(page, 'e2e-mock-after', page.locator('#live'));

    await page.click('#sign-out');
    await page.waitForSelector('#auth-form:not([hidden])');
    assert.equal(mock.state.tokens.size, 0, 'token revoked on sign-out');

    if (process.env.XRAY_REAL_URL) {
      await page.goto(`${APP}#live`);
      await page.waitForFunction(() => document.getElementById('proxy-status').textContent.includes('local proxy'));
      await page.fill('#post-url', process.env.XRAY_REAL_URL);
      await page.click('#run');
      await page.waitForSelector('#live-progress .host', { timeout: 30000 });
      await page.waitForTimeout(1500);
      await shot(page, 'e2e-real-progress', page.locator('#live-progress'));
      await page.waitForSelector('#live-result .post:not(.head)', { timeout: 180000 });
      await shot(page, 'e2e-real-result', page.locator('#live'));
    }
    assert.deepEqual(errors, [], 'no page errors');
    console.log('e2e ok');
  } finally {
    await browser.close();
    proxy.kill();
    await mock.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
