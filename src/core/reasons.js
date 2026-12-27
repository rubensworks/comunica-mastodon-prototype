// Why the anonymous reply walk did or did not find a post. Free of Comunica, so pages that only show recorded data stay small.
export const REASONS = {
  walk: 'Found by the replies walk',
  'signed-fetch': 'Server requires signed requests',
  'parent-unreachable': 'An ancestor was unreachable',
  gone: 'Deleted',
  error: 'Server error or timeout',
  'not-listed': 'Not listed by its parent\u2019s server',
  unknown: 'Position unknown',
  unchecked: 'Not checked without a proxy',
  root: 'Root post',
};

export function reasonFor(p, parentOf, rootReadable) {
  if (p.inWalk) return 'walk';
  if (p.status === 401 || p.status === 403) return 'signed-fetch';
  if (p.status === 404 || p.status === 410) return 'gone';
  if (p.status === -1 || p.status >= 500) return 'error';
  if (!rootReadable) return 'parent-unreachable';
  if (p.parent === undefined || p.parent === null && p.depth !== 0) return 'unknown';
  for (let a = parentOf(p), i = 0; a && a.reason !== 'root' && a.parent !== -1 && i < 50; a = parentOf(a), i++) {
    if (!a.inWalk) return 'parent-unreachable';
  }
  return 'not-listed';
}
