// The queries behind one view: the SPARQL it ran, the documents it read, and a console that queries those documents
// or traverses links from them. Loaded on the first open; while closed it draws nothing and runs nothing.
import { esc } from '../ui.js';
import { createConsole, MAX_ROWS, TRAVERSAL_DOCS } from '../core/query-console.js';

const PREFIX = `PREFIX as: <https://www.w3.org/ns/activitystreams#>
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
`;
const SHORT = [
  ['as:', 'https://www.w3.org/ns/activitystreams#'],
  ['rdf:', 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'],
  ['xsd:', 'http://www.w3.org/2001/XMLSchema#'],
  ['schema:', 'http://schema.org#'],
  ['sec:', 'https://w3id.org/security#'],
  ['ldp:', 'http://www.w3.org/ns/ldp#'],
];
const short = iri => {
  const hit = SHORT.find(([, ns]) => iri.startsWith(ns));
  return hit ? hit[0] + iri.slice(hit[1].length) : iri;
};
const SEED = '<START>';
export const EXAMPLES = [
  { title: 'Posts, newest first', mode: 'documents', sparql: `${PREFIX}SELECT ?post ?author ?published WHERE {
  ?post as:attributedTo ?author ; as:published ?published .
  FILTER(isIRI(?post))
} ORDER BY DESC(?published) LIMIT 50` },
  { title: 'Which document said how much', mode: 'documents', sparql: `${PREFIX}# Each document is a named graph.
SELECT ?doc (COUNT(*) AS ?triples) WHERE {
  GRAPH ?doc { ?s ?p ?o }
} GROUP BY ?doc ORDER BY DESC(?triples)` },
  { title: 'Accounts', mode: 'documents', sparql: `${PREFIX}SELECT ?account ?username ?name WHERE {
  ?account as:preferredUsername ?username .
  OPTIONAL { ?account as:name ?name }
}` },
  { title: 'Hashtags', mode: 'documents', sparql: `${PREFIX}SELECT ?tag (COUNT(DISTINCT ?post) AS ?posts) WHERE {
  ?post as:tag ?t . ?t as:name ?tag .
  FILTER(STRSTARTS(?tag, "#"))
} GROUP BY ?tag ORDER BY DESC(?posts)` },
  { title: 'Replies to a post (link traversal)', mode: 'traversal', sparql: `${PREFIX}# The path tells Comunica which links to follow: replies collections, their pages, and the posts in them.
# Comunica holds back joins with a property path until the traversal ends; the thread view uses a UNION instead.
SELECT ?reply ?parent ?published WHERE {
  ${SEED} (as:replies|as:first|as:next|as:items|rdf:rest|rdf:first)+ ?reply .
  ?reply as:inReplyTo ?parent .
  OPTIONAL { ?reply as:published ?published }
}` },
  { title: 'Accounts a profile follows (link traversal)', mode: 'traversal', sparql: `${PREFIX}# Reads the following list page by page, then the actor document of each account in it.
SELECT DISTINCT ?account ?name WHERE {
  ${SEED} as:following/(as:first|as:next|as:items|rdf:rest|rdf:first)+ ?account .
  ?account as:name ?name .
}` },
];

const took = ms => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const hostOf = url => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};
const pathOf = url => {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return url;
  }
};

function cell(term) {
  if (!term) return '<td class="unbound"></td>';
  if (term.type === 'iri') return `<td><a href="${esc(term.value)}" target="_blank" rel="noopener" title="${esc(term.value)}">${esc(short(term.value))}</a></td>`;
  if (term.type === 'blank') return `<td class="bnode">_:${esc(term.value)}</td>`;
  const tail = term.lang ? `@${term.lang}` : term.datatype && !term.datatype.endsWith('#string') ? `^^${short(term.datatype)}` : '';
  return `<td><span class="lit">${esc(term.value)}${tail ? `<small>${esc(tail)}</small>` : ''}</span></td>`;
}

// `tags` names what each request was for, as the request log does.
export function queryPanel({ trace, client, tags = {} }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'qpanel';
  dialog.setAttribute('aria-labelledby', 'qp-title');
  dialog.innerHTML = `
    <header class="qp-head">
      <div><h2 id="qp-title">Queries behind this view</h2><p class="qp-sum"></p></div>
      <button type="button" class="ghost qp-close">Close</button>
    </header>
    <div class="qp-tabs" role="tablist">
      <button type="button" role="tab" data-tab="queries" aria-selected="true">Queries <span class="qp-count"></span></button>
      <button type="button" role="tab" data-tab="docs" aria-selected="false">Documents <span class="qp-count"></span></button>
      <button type="button" role="tab" data-tab="console" aria-selected="false">Console</button>
    </div>
    <div class="qp-body">
      <section data-pane="queries" role="tabpanel">
        <p class="qp-lede">Each query ran in your browser, with Comunica, over the documents named in it. Open one to see its SPARQL, or edit it in the console.</p>
        <ul class="queries qp-queries"></ul>
      </section>
      <section data-pane="docs" role="tabpanel" hidden>
        <p class="qp-lede qp-docsum"></p>
        <div class="qp-docs"></div>
      </section>
      <section data-pane="console" role="tabpanel" hidden>
        <p class="qp-lede">Write SPARQL over what this view read. Nothing is sent to a server to answer it: the documents are already in your browser, or are read again from their own servers.</p>
        <div class="qp-examples"><label>Examples <select><option value="">Pick one\u2026</option>${EXAMPLES.map((x, i) => `<option value="${i}">${esc(x.title)}</option>`).join('')}</select></label></div>
        <textarea class="qp-sparql" wrap="off" spellcheck="false" autocapitalize="off" autocomplete="off" rows="12" aria-label="SPARQL query"></textarea>
        <fieldset class="qp-mode">
          <legend>Query</legend>
          <label><input type="radio" name="qp-mode" value="documents" checked> <span><b>The documents this view read</b>, <span class="qp-ndocs"></span>. Each is a named graph, for <code>GRAPH ?doc</code>.</span></label>
          <label><input type="radio" name="qp-mode" value="traversal"> <span><b>Link traversal</b>: start from the documents below and follow the links that match the query\u2019s patterns, up to ${TRAVERSAL_DOCS} documents.</span></label>
          <textarea class="qp-seeds" rows="2" spellcheck="false" aria-label="Documents to start link traversal from, one per line" disabled></textarea>
        </fieldset>
        <div class="qp-run"><button type="button" class="qp-go">Run</button><button type="button" class="ghost qp-stop" hidden>Stop</button><p class="qp-status" aria-live="polite"></p></div>
        <div class="qp-results"></div>
      </section>
    </div>`;
  const $q = sel => dialog.querySelector(sel);
  const sparqlEl = $q('.qp-sparql');
  const seedsEl = $q('.qp-seeds');
  const statusEl = $q('.qp-status');
  const resultsEl = $q('.qp-results');
  const items = new Map();
  let tab = 'queries';
  let unsubscribe = null;
  let timer = 0;
  let drawn = -1;
  let runner = null;
  let console_ = null;
  let seedsEdited = false;

  sparqlEl.value = EXAMPLES[0].sparql;

  const rdfDocs = () => [...trace.docs.values()].filter(d => d.kind === 'rdf');
  // The answer this view got for a document; one that Comunica kept from an earlier query has the last answer in the log.
  function answers() {
    const last = new Map();
    for (const e of client.fetcher.log) if (e.status !== 0) last.set(e.url, e);
    return d => d.answer ?? (last.has(d.url) ? { status: last.get(d.url).status, route: last.get(d.url).route, cached: true, kept: true } : null);
  }
  const readable = answerOf => rdfDocs().filter(d => (answerOf(d)?.status ?? 200) === 200).map(d => d.url);

  function summary() {
    const runs = [...trace.groups.values()].reduce((n, g) => n + g.runs, 0);
    const docs = [...trace.docs.values()].filter(d => d.kind !== 'context');
    const servers = new Set(docs.map(d => hostOf(d.url))).size;
    $q('.qp-sum').textContent = `${plural(runs, 'query', 'queries')} over ${plural(docs.length, 'document')} from ${plural(servers, 'server')}, all read by your browser.`;
    const [qc, dc] = dialog.querySelectorAll('.qp-count');
    qc.textContent = trace.groups.size;
    dc.textContent = docs.length;
  }

  function drawQueries() {
    const list = $q('.qp-queries');
    if (!trace.groups.size) list.innerHTML = '<li class="qp-empty">No queries yet.</li>';
    else list.querySelector('.qp-empty')?.remove();
    for (const g of trace.groups.values()) {
      let li = items.get(g.label);
      if (!li) {
        li = document.createElement('li');
        li.innerHTML = `<details><summary><span class="ql"></span><span class="qn"></span></summary>
          <div class="qp-q"><div class="qp-actions"><button type="button" class="ghost qp-edit">Edit in console</button><button type="button" class="ghost qp-copy">Copy</button></div>
          <pre><code></code></pre><p class="qp-over"></p></div></details>`;
        li.querySelector('.ql').textContent = g.label;
        li.dataset.label = g.label;
        items.set(g.label, li);
        list.append(li);
      }
      li.classList.toggle('running', g.running > 0);
      li.querySelector('.qn').textContent = [
        g.traversal ? 'link traversal' : '',
        g.runs ? `${g.runs}\u00d7${g.running ? `, ${g.running} running` : ''}, ${plural(g.results, 'result')}` : '',
        g.reused ? `${g.reused} from memory` : '',
      ].filter(Boolean).join(' \u00b7 ');
      if (li.firstElementChild.open) continue;
      li.querySelector('code').textContent = g.sparql;
      const over = [...g.sources];
      li.querySelector('.qp-over').innerHTML = `Over ${over.slice(0, 5).map(u => `<code>${esc(u)}</code>`).join(', ')}${over.length > 5 ? ` and ${over.length - 5} more` : ''}${g.traversal ? ', and the documents it linked to' : ''}.`;
    }
  }

  function drawDocs() {
    const answerOf = answers();
    const docs = [...trace.docs.values()].filter(d => d.kind !== 'context');
    const contexts = [...trace.docs.values()].length - docs.length;
    const byHost = new Map();
    for (const d of docs) (byHost.get(hostOf(d.url)) ?? byHost.set(hostOf(d.url), []).get(hostOf(d.url))).push(d);
    const counts = { direct: 0, proxy: 0, cached: 0, json: docs.filter(d => d.kind === 'json').length };
    for (const d of docs) {
      const a = answerOf(d);
      if (a?.cached) counts.cached++;
      else if (a?.route) counts[a.route === 'proxy' ? 'proxy' : 'direct']++;
    }
    const how = [counts.direct && `${counts.direct} read directly`, counts.proxy && `${counts.proxy} through the proxy`, counts.cached && `${counts.cached} from the cache of an earlier read`].filter(Boolean);
    $q('.qp-docsum').textContent = `${plural(docs.length, 'document')} from ${plural(byHost.size, 'server')}${how.length ? `: ${how.join(', ')}` : ''}.`
      + (counts.json ? ` ${counts.json} of them ${counts.json === 1 ? 'is' : 'are'} plain JSON from Mastodon\u2019s API or WebFinger, not RDF, so the console leaves ${counts.json === 1 ? 'it' : 'them'} out.` : '')
      + (contexts ? ` Also ${plural(contexts, 'JSON-LD context')} fetched to parse them.` : '');
    const rows = d => {
      const a = answerOf(d);
      const st = !a ? (d.remembered ? 'kept' : '\u2026') : a.status > 0 ? a.status : a.refused ? 'cors' : 'err';
      const cls = !a ? (d.remembered ? 'kept' : 'pending') : a.status === 200 ? 'ok' : a.status === 401 || a.status === 403 ? 'signed' : 'bad';
      const what = [...d.tags].map(t => tags[t] ?? t).join(', ');
      const how = [a?.route === 'proxy' ? 'via proxy' : '', a?.cached ? (a.kept ? 'read earlier' : 'cache') : '', !a && d.remembered ? 'remembered from an earlier visit' : '', d.kind === 'json' ? 'JSON' : ''].filter(Boolean);
      return `<li class="${cls}"><span class="st">${esc(st)}</span><a class="where" href="${esc(d.url)}" target="_blank" rel="noopener">${esc(pathOf(d.url))}</a><span class="tag">${how.map(h => `<span class="route">${esc(h)}</span> `).join('')}${esc(what)}</span></li>`;
    };
    $q('.qp-docs').innerHTML = [...byHost].sort((a, b) => b[1].length - a[1].length)
      .map(([host, list]) => `<h3>${esc(host)} <span class="muted">${list.length}</span></h3><ol class="requests">${list.map(rows).join('')}</ol>`).join('')
      || '<p class="qp-empty">No documents yet.</p>';
  }

  function drawConsoleInfo() {
    const n = readable(answers()).length;
    $q('.qp-ndocs').textContent = plural(n, 'document');
    if (!seedsEdited && trace.start) seedsEl.value = trace.start;
  }

  function draw() {
    timer = 0;
    if (!dialog.open || drawn === trace.version) return;
    drawn = trace.version;
    summary();
    if (tab === 'queries') drawQueries();
    if (tab === 'docs') drawDocs();
    if (tab === 'console') drawConsoleInfo();
  }
  const schedule = () => { timer ||= setTimeout(draw, tab === 'docs' ? 1000 : 300); };

  function show(name) {
    tab = name;
    for (const b of dialog.querySelectorAll('[role="tab"]')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
    for (const s of dialog.querySelectorAll('[data-pane]')) s.hidden = s.dataset.pane !== name;
    drawn = -1;
    draw();
  }

  const mode = () => dialog.querySelector('input[name="qp-mode"]:checked').value;
  function setMode(value) {
    dialog.querySelector(`input[name="qp-mode"][value="${value}"]`).checked = true;
    seedsEl.disabled = value !== 'traversal';
  }
  for (const r of dialog.querySelectorAll('input[name="qp-mode"]')) r.onchange = () => setMode(mode());
  seedsEl.oninput = () => { seedsEdited = true; };

  $q('.qp-examples select').onchange = e => {
    const x = EXAMPLES[e.target.value];
    e.target.value = '';
    if (!x) return;
    const seed = seedsEl.value.split(/\s+/).find(Boolean) ?? trace.start ?? '';
    sparqlEl.value = x.sparql.replaceAll(SEED, `<${seed}>`);
    setMode(x.mode);
  };

  dialog.addEventListener('click', e => {
    if (e.target === dialog) return close();
    const t = e.target.closest('[role="tab"]');
    if (t) return show(t.dataset.tab);
    const li = e.target.closest('.qp-queries li[data-label]');
    const g = li && trace.groups.get(li.dataset.label);
    if (g && e.target.closest('.qp-edit')) {
      sparqlEl.value = g.sparql;
      setMode(g.traversal ? 'traversal' : 'documents');
      if (g.traversal) {
        seedsEl.value = [...g.sources].join('\n');
        seedsEdited = true;
      }
      show('console');
      sparqlEl.focus();
    }
    const copy = g && e.target.closest('.qp-copy');
    if (copy) navigator.clipboard.writeText(g.sparql).then(() => { copy.textContent = 'Copied'; }, () => { copy.textContent = 'Copy failed'; });
  });
  $q('.qp-close').onclick = () => close();
  dialog.addEventListener('close', () => close());
  sparqlEl.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      run();
    }
  });
  $q('.qp-go').onclick = () => run();
  $q('.qp-stop').onclick = () => runner?.abort();

  function status(text, cls = '') {
    statusEl.textContent = text;
    statusEl.className = `qp-status ${cls}`;
  }

  async function run() {
    if (runner) return;
    const ac = new AbortController();
    runner = ac;
    console_ ??= createConsole({ triples: client.triples, engine: client.engine, fetcher: client.fetcher });
    const m = mode();
    const seeds = seedsEl.value.split(/\s+/).filter(s => /^https?:\/\//.test(s));
    const docs = readable(answers());
    const mark = client.fetcher.log.length;
    let head = null;
    let body = null;
    let pending = [];
    let paint = 0;
    const flush = () => {
      paint = 0;
      if (!body || !pending.length) return;
      body.insertAdjacentHTML('beforeend', pending.join(''));
      pending = [];
      status(`Running\u2026 ${plural(body.children.length, 'result')}`);
    };
    resultsEl.replaceChildren();
    $q('.qp-go').disabled = true;
    $q('.qp-stop').hidden = false;
    status(m === 'traversal' ? 'Following links\u2026' : 'Reading the documents\u2026');
    try {
      const out = await console_.run(sparqlEl.value, {
        mode: m, docs, seeds, signal: ac.signal,
        onProgress: (done, total) => status(`Reading the documents: ${done} of ${total}\u2026`),
        onRow: row => {
          if (!head) {
            const vars = Object.keys(row);
            resultsEl.innerHTML = `<table><thead><tr>${vars.map(v => `<th>?${esc(v)}</th>`).join('')}</tr></thead><tbody></tbody></table>`;
            head = vars;
            body = resultsEl.querySelector('tbody');
          }
          pending.push(`<tr>${head.map(v => cell(row[v])).join('')}</tr>`);
          paint ||= setTimeout(flush, 100);
        },
      });
      clearTimeout(paint);
      flush();
      if (out.type === 'boolean') resultsEl.innerHTML = `<p class="qp-bool">${out.value ? 'Yes' : 'No'}</p>`;
      else if (!out.rows) resultsEl.innerHTML = '<p class="qp-empty">No results.</p>';
      const mine = client.fetcher.log.slice(mark).filter(e => e.tag === 'console');
      const requests = mine.filter(e => !e.cached && !e.refused).length;
      const over = out.type === 'boolean' ? 'Answered' : plural(out.rows, 'result');
      const where = m === 'traversal'
        ? `link traversal followed ${plural(out.followed, 'document')}${out.capped ? ` (the most it follows)` : ''}`
        : `over ${plural(out.documents, 'document')}`;
      const cost = requests ? `${plural(requests, 'request')} to servers` : 'no requests to servers';
      const ended = out.stopped ? ', stopped' : out.timedOut ? ', stopped after a minute' : out.truncated ? `, showing the first ${MAX_ROWS}` : '';
      status(`${over} in ${took(out.ms)}${ended}, ${where}, ${cost}.`);
    } catch (error) {
      clearTimeout(paint);
      if (ac.signal.aborted) status('Stopped.');
      else status(error.message, 'error');
    } finally {
      runner = null;
      $q('.qp-go').disabled = false;
      $q('.qp-stop').hidden = true;
    }
  }

  function open(root) {
    if (dialog.open) return;
    root.append(dialog);
    dialog.showModal();
    unsubscribe = trace.subscribe(schedule);
    drawn = -1;
    draw();
  }

  function close() {
    runner?.abort();
    unsubscribe?.();
    unsubscribe = null;
    clearTimeout(timer);
    timer = 0;
    if (dialog.open) dialog.close();
    dialog.remove();
  }

  return { open, close, get isOpen() { return dialog.open; }, run, el: dialog };
}
