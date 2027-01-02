# Hosted proxy

The client reads Mastodon's ActivityPub documents, which carry no CORS headers, so browsers need a proxy to read them. This folder is that proxy as a Cloudflare Worker. `scripts/proxy.mjs` runs the same `handler.js` locally.

The proxy:

- only answers requests from the origins in `ALLOWED_ORIGINS` (`wrangler.toml`), so other sites can't use it;
- only fetches public `https` URLs, also after redirects;
- only passes on JSON responses (ActivityPub, JSON-LD), plus error statuses such as 401;
- passes on `ETag`, `Last-Modified`, `If-None-Match` and `If-Modified-Since`, so that the browser's cache can revalidate a document through it, and an unchanged one comes back as a 304 without a body;
- sends no cookies or credentials and identifies itself with `USER_AGENT`.

The Origin check stops other websites, not scripts that fake the header. Cloudflare's free plan allows 100,000 requests a day; a large thread takes about 150, and a home timeline of 75 follows left open takes about 180 an hour.

## Deploy from the Cloudflare dashboard

1. Go to **Workers & Pages** > **Create application**, choose **GitHub**, and pick this repository.
2. Name the Worker `thread-xray-proxy`. It must match `name` in `wrangler.toml`, or the build fails.
3. Set the root directory to `proxy` and the production branch to `master`. If the setup screen doesn't offer them, deploy anyway, then set both under **Settings** > **Build** and retry the build.
4. Optional: under **Settings** > **Build** > **Build watch paths**, include `proxy/*` so other pushes don't redeploy it.

The Worker then runs at `https://thread-xray-proxy.<your-subdomain>.workers.dev`. Check `/proxy/health`, then set `HOSTED_PROXY` in `src/config.js` to `https://thread-xray-proxy.<your-subdomain>.workers.dev/proxy?url=`.

## Deploy from a terminal

```sh
cd proxy
npx wrangler deploy
```
