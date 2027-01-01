#!/usr/bin/env node
// Records anonymized reachability results for trending threads into public/data/threads.json.
// Usage: node scripts/collect.mjs [--limit 40] [--urls file.txt]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { reachability } from '../src/core/reach.js';
import { anonymize, pseudonymizeHosts } from '../src/core/anonymize.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc, []));
const LIMIT = Number(args.limit ?? 40);
const PER_ROOT_HOST = Number(args['per-host'] ?? 6);
const USER_AGENT = process.env.XRAY_USER_AGENT ?? 'comunica-mastodon-prototype/0.1';
const TREND_SOURCES = (args.instances ?? 'mastodon.social,mas.to,fosstodon.org,mstdn.social,mastodon.online,mastodon.world,techhub.social,mathstodon.xyz').split(',');
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function json(url) {
  const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function discover() {
  if (args.urls) return (await readFile(args.urls, 'utf8')).split('\n').map(s => s.trim()).filter(Boolean);
  const seen = new Map();
  for (const instance of TREND_SOURCES) {
    try {
      for (const s of await json(`https://${instance}/api/v1/trends/statuses?limit=40`)) {
        if (s.replies_count >= 5 && s.replies_count <= 120 && !seen.has(s.uri)) seen.set(s.uri, s);
      }
    } catch (e) {
      console.error(`trends ${instance}: ${e.message}`);
    }
    await sleep(500);
  }
  const perHost = new Map();
  const picked = [];
  for (const uri of seen.keys()) {
    const host = new URL(uri).host;
    if ((perHost.get(host) ?? 0) >= PER_ROOT_HOST) continue;
    perHost.set(host, (perHost.get(host) ?? 0) + 1);
    picked.push(uri);
  }
  return picked.slice(0, LIMIT);
}

const software = new Map();
async function softwareOf(host) {
  if (!software.has(host)) {
    software.set(host, (async () => {
      try {
        const { links } = await json(`https://${host}/.well-known/nodeinfo`);
        const info = await json(links.at(-1).href);
        return `${info.software.name} ${String(info.software.version).split('+')[0]}`;
      } catch {
        return null;
      }
    })());
  }
  return software.get(host);
}

const urls = await discover();
console.error(`Recording ${urls.length} threads`);
const threads = [];
for (const [i, url] of urls.entries()) {
  const t0 = Date.now();
  try {
    const result = await reachability(url, { userAgent: USER_AGENT, perHost: 2, maxActive: 6, timeoutMs: 15000 });
    threads.push(anonymize(result, { software: await softwareOf(result.rootHost) }));
    const reasons = result.posts.reduce((a, p) => (a[p.reason] = (a[p.reason] ?? 0) + 1, a), {});
    console.error(`${i + 1}/${urls.length} ${result.rootHost} replies=${result.replies} requests=${result.log.length} ${Date.now() - t0}ms ${JSON.stringify(reasons)}`);
  } catch (e) {
    console.error(`${i + 1}/${urls.length} failed: ${e.message}`);
  }
  await sleep(2000);
}

await mkdir(new URL('../public/data/', import.meta.url), { recursive: true });
const today = new Date();
const collected = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
const data = pseudonymizeHosts({ collected, trendSources: TREND_SOURCES, threads }, new Set(TREND_SOURCES));
await writeFile(new URL('../public/data/threads.json', import.meta.url), JSON.stringify(data));
console.error(`Wrote ${threads.length} threads`);
