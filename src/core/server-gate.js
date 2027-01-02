const REFUSED = new Set([401, 403]);

// Requests of one kind to one server go one at a time until one is answered with 200. After `limit` refusals and no
// 200, the server is taken to refuse them all: later requests are not made, and resolve to { status, skipped: true }.
// A request resolves to an object with the HTTP status of what it asked for.
export function serverGate(limit) {
  const servers = new Map();
  return async (host, request) => {
    let s = servers.get(host);
    if (!s) servers.set(host, s = { open: false, refused: 0, status: null, tail: Promise.resolve() });
    if (s.open) return request();
    const turn = s.tail;
    let release;
    s.tail = new Promise(resolve => { release = resolve; });
    try {
      await turn;
      if (s.open) {
        release();
        return await request();
      }
      if (s.refused >= limit) return { status: s.status, skipped: true };
      const result = await request();
      if (result?.status === 200) s.open = true;
      else if (REFUSED.has(result?.status)) {
        s.refused++;
        s.status = result.status;
      }
      return result;
    } finally {
      release();
    }
  };
}
