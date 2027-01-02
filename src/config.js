// The hosted proxy that the client uses for public visitors (see proxy/README.md), for example
// 'https://thread-xray-proxy.<account>.workers.dev/proxy?url='. Empty: visitors need their own proxy.
export const HOSTED_PROXY = 'https://thread-xray-proxy.rubensworks.workers.dev/proxy?url=';

// Where the client is deployed. Its client.json, which the build writes, is the OAuth client id for posting, and lists
// the addresses that sign-in may return to: this one, and those of `npm run dev`, `vite preview` and `npm start`.
export const APP_URL = 'https://traversodon.rubensworks.net/';
export const CLIENT_ID = `${APP_URL}client.json`;
export const REDIRECT_URIS = [APP_URL, 'http://localhost:5173/', 'http://localhost:4173/', 'http://localhost:8787/'];
