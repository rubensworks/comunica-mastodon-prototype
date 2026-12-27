// Cloudflare Worker entry: deploy with `npx wrangler deploy` from this folder.
import { createProxy } from './handler.js';

let handle;

export default {
  fetch(request, env) {
    handle ??= createProxy({
      allowedOrigins: env.ALLOWED_ORIGINS.split(','),
      requireOrigin: true,
      userAgent: env.USER_AGENT,
    });
    return handle(request);
  },
};
