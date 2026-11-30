// End-to-end checks in a real browser over raw CDP (localhost:9222). No dependencies.
// Usage: node tests/e2e.mjs [base URL]   e.g. https://plutonium.tail87dc61.ts.net:8443 or http://127.0.0.1:8799
// Each "device" is an isolated browser context (separate IndexedDB / service worker / storage).
const BASE = (process.argv[2] ?? 'http://127.0.0.1:8799').replace(/\/$/, '');
const ONLY = process.env.ONLY?.split(',');
const { webSocketDebuggerUrl } = await (await fetch('http://localhost:9222/json/version')).json();
const ws = new WebSocket(webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let nextId = 0;
const pending = new Map();
const listeners = new Set();
ws.addEventListener('message', ({ data }) => {
  const msg = JSON.parse(data);
  if (msg.id && pending.has(msg.id)) {
    const [resolve, reject] = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(`${msg.error.message} ${msg.error.data ?? ''}`)) : resolve(msg.result);
  } else for (const fn of listeners) fn(msg);
});
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = ++nextId;
  pending.set(id, [resolve, reject]);
  ws.send(JSON.stringify({ id, method, params, sessionId }));
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? '✔' : '✖'} ${name}${detail ? ` — ${detail}` : ''}`); };

async function device(name) {
  const { browserContextId } = await send('Target.createBrowserContext', { disposeOnDetach: true });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const d = {
    name, browserContextId, targetId, sessionId,
    send: (m, p) => send(m, p, sessionId),
    async eval(expression) {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(`${name}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
      return r.result.value;
    },
    async go(url) {
      await send('Page.navigate', { url }, sessionId);
      return d.ready();
    },
    async reload() {
      await send('Page.reload', { ignoreCache: false }, sessionId);
      return d.ready();
    },
    async ready() {
      for (let i = 0; i < 200; i++) {
        await sleep(100);
        const ok = await d.eval('!!window.acv && acv.S.entries.length > 0').catch(() => false);
        if (ok) return true;
      }
      throw new Error(`${name}: app did not become ready`);
    },
    async open(id) {
      return d.eval(`(async () => {
        delete document.body.dataset.switchMs;
        location.hash = '#/c/${id}';
        for (let i = 0; i < 600; i++) {
          await new Promise(r => setTimeout(r, 5));
          if (acv.S.cur?.id === '${id}' && document.body.dataset.switchMs) return +document.body.dataset.switchMs;
        }
        return -1;
      })()`);
    },
    close: () => send('Target.disposeBrowserContext', { browserContextId }),
  };
  await d.send('Page.enable');
  await d.send('Runtime.enable');
  await d.send('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 2.6, mobile: true });
  return d;
}
const run = (name) => !ONLY || ONLY.includes(name);

console.log("connected; creating device A");
const A = await device("A");
console.log("device A ready");
try {
  await A.go(`${BASE}/app/`);
  const info = await A.eval(`({ n: acv.S.entries.length, hosts: acv.S.meta.hosts })`);
  check('index loads', info.n > 1000, `${info.n} chats; hosts ${JSON.stringify((info.hosts ?? []).map((h) => [h.name, h.ok]))}`);
  // Pick test conversations from the real index.
  const ids = await A.eval(`(() => {
    const e = acv.S.entries;
    const by = (f) => [...e].sort(f);
    return {
      biggest: by((a, b) => b.size - a.size)[0].id,
      most: by((a, b) => b.n - a.n)[0].id,
      heavy: by((a, b) => b.size - a.size).find(x => x.n >= 40).id,
      recent: by((a, b) => (b.updated || b.mtime) - (a.updated || a.mtime)).slice(0, 6).map(x => x.id),
    };
  })()`);

  if (run('sw')) {
    await A.eval(`navigator.serviceWorker.ready.then(() => true)`); // installed + activated before reloading
    await A.reload();
    const sw = await A.eval(`(async () => { await navigator.serviceWorker.ready; return { controlled: !!navigator.serviceWorker.controller, caches: await caches.keys() }; })()`);
    check('service worker controls the app', sw.controlled, sw.caches.join(','));
  }

  if (run('search')) {
    const t = await A.eval(`(async () => {
      const { prepare, search } = await import('/app/fuzzy.js');
      const titles = acv.S.entries.map(e => e.title || e.file);
      const list = Array.from({ length: 10000 }, (_, i) => titles[i % titles.length] + (i >= titles.length ? ' ' + i : ''));
      const items = prepare(list);
      return ['coD WRi mt', 'meeting prep', 'tds', 'transcript 2026 nov', 'promtp enginering'].map(q => {
        const t = performance.now(); const n = search(q, items).length; return [q, n, +(performance.now() - t).toFixed(1)];
      });
    })()`);
    const worst = Math.max(...t.map((x) => x[2]));
    check('fuzzy search 10k titles < 50 ms', worst < 50, JSON.stringify(t));
    // Typed words filter titles; the chosen sort (default Updated) orders them.
    const lib = await A.eval(`(async () => {
      const q = document.querySelector('#q'), sort = document.querySelector('#sort');
      const rows = () => [...document.querySelectorAll('#results .row')].map(r => acv.S.byId.get(r.dataset.id));
      const t = performance.now();
      sort.value = 'updated'; q.value = 'tds'; q.dispatchEvent(new Event('input'));
      const ms = performance.now() - t;
      const upd = rows();
      sort.value = 'relevance'; sort.dispatchEvent(new Event('change'));
      const rel = rows();
      sort.value = 'updated'; q.value = ''; q.dispatchEvent(new Event('input'));
      const at = (e) => e.updated || e.mtime;
      return { n: upd.length, ms: +ms.toFixed(1), allMatch: upd.every(e => (e.title || e.file).toLowerCase().includes('tds')),
        sorted: upd.every((e, i) => !i || at(upd[i - 1]) >= at(e)), relDiffers: rel.length > 0 && rel[0].id !== upd[0].id };
    })()`);
    check('typed words filter, chosen sort orders (Updated)', lib.allMatch && lib.sorted && lib.n > 0,
      `${lib.n} titles contain "tds", newest first, ${lib.ms} ms; Relevance reorders: ${lib.relDiffers}`);
  }

  if (run('switch')) {
    const cold = await A.open(ids.biggest);
    check('cold open of largest chat (fetch + worker parse)', cold > 0, `${cold} ms`);
    const order = [ids.heavy, ids.most, ...ids.recent.slice(0, 3)];
    for (const id of order) await A.open(id);
    const warm = [];
    for (const id of [ids.heavy, ids.most, ...ids.recent.slice(0, 2)]) warm.push(await A.open(id));
    check('cached switch (in-memory DOM) < 100 ms', Math.max(...warm) < 100, warm.join(', ') + ' ms');
    for (const id of ids.recent) await A.open(id); // push big ones out of the DOM cache
    const idb = [await A.open(ids.heavy), await A.open(ids.biggest)];
    check('cached switch (IndexedDB) heavy chats', idb.every((x) => x > 0), `${idb.join(', ')} ms (${ids.heavy.slice(0, 8)}, largest)`);
    await A.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    for (const id of ids.recent) await A.open(id);
    const slow = [await A.open(ids.recent[0]), await A.open(ids.heavy), await A.open(ids.recent[1])];
    await A.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    check('switch at 4x CPU throttle (phone-like)', slow.every((x) => x > 0), `${slow.join(', ')} ms (recent, heavy-from-IDB, recent)`);
  }

  if (run('scroll')) {
    for (const id of [ids.most, ids.heavy]) {
      await A.open(id);
      const r = await A.eval(`(async () => {
        window.scrollTo(0, 0);
        await new Promise(r => setTimeout(r, 200));
        const total = document.documentElement.scrollHeight - innerHeight;
        const frames = []; let last = performance.now(); const start = last;
        await new Promise(done => {
          const step = (t) => {
            frames.push(t - last); last = t;
            const p = Math.min(1, (t - start) / 1500);
            window.scrollTo(0, total * p);
            p < 1 ? requestAnimationFrame(step) : done();
          };
          requestAnimationFrame(step);
        });
        frames.shift();
        frames.sort((a, b) => a - b);
        return { msgs: acv.S.cur.model.msgs.length, px: Math.round(document.documentElement.scrollHeight), frames: frames.length,
          p50: +frames[Math.floor(frames.length * .5)].toFixed(1), p95: +frames[Math.floor(frames.length * .95)].toFixed(1),
          long: frames.filter(f => f > 50).length };
      })()`);
      check(`scroll top→bottom in 1.5 s (${r.msgs} msgs, ${r.px}px)`, r.p95 < 34, `p50 ${r.p50} ms, p95 ${r.p95} ms, ${r.long} frames > 50 ms`);
    }
  }

  if (run('position')) {
    await A.open(ids.heavy);
    // Scroll to the middle of an expanded response, let the position save, then reload.
    const before = await A.eval(`(async () => {
      const v = acv.S.cur;
      const mid = v.model.msgs.findIndex((m, i) => i > v.model.msgs.length / 2 && m.role !== 'user' && m.nBlocks > 6);
      acv.restoreAnchor(v, { m: mid, b: 4, f: 0.3, s: '' });
      await new Promise(r => setTimeout(r, 900));
      return acv.currentAnchor(v);
    })()`);
    await A.eval(`acv.flushStates()`);
    await A.reload();
    await A.open(ids.heavy);
    await sleep(300);
    const after = await A.eval(`acv.currentAnchor(acv.S.cur)`);
    check('resume same paragraph after reload', before.m === after.m && before.b === after.b, `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
    await A.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(800); // the app re-anchors on resize by itself
    const wide = await A.eval(`acv.currentAnchor(acv.S.cur)`);
    check('same paragraph after resize to desktop', wide.m === before.m && wide.b === before.b, JSON.stringify(wide));
    await A.eval(`(() => { const a = acv.currentAnchor(acv.S.cur); acv.prefs.font = 24; acv.applyPrefs(); acv.restoreAnchor(acv.S.cur, a); })()`);
    await sleep(300);
    const big = await A.eval(`acv.currentAnchor(acv.S.cur)`);
    check('same paragraph after font size change', big.m === before.m && big.b === before.b, JSON.stringify(big));
    await A.eval(`(() => { acv.prefs.font = 18; acv.applyPrefs(); })()`);
    await A.send('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 2.6, mobile: true });
  }

  if (run('offline')) {
    await A.open(ids.heavy);
    await sleep(500);
    await A.send('Network.enable');
    await A.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    // Also take the service worker's network away, so only caches can answer.
    await A.eval(`(async () => { await navigator.serviceWorker.ready; })()`);
    await A.send('Page.navigate', { url: `${BASE}/app/#/c/${ids.heavy}` });
    await sleep(2500);
    const off = await A.eval(`({ ready: !!window.acv, cur: window.acv?.S.cur?.id, msgs: document.querySelectorAll('.conv:not([hidden]) .msg').length,
      fresh: document.querySelector('#freshness')?.textContent, online: navigator.onLine })`).catch((e) => ({ error: String(e) }));
    check('offline: app + cached chat open', off.cur === ids.heavy && off.msgs > 0, JSON.stringify(off));
    await A.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await A.reload();
  }

  if (run('sync')) {
    const B = await device('B');
    try {
      await B.go(`${BASE}/app/`);
      const id = ids.recent[2];
      await A.open(id);
      await B.open(id);
      // B edits first (older), A edits later (newer). B syncs last: A's newer edit must still win.
      await B.eval(`acv.setField('${id}', 'bookmarks', [{ m: 0, t: Date.now(), p: 'from B' }])`);
      await sleep(30);
      await A.eval(`acv.setField('${id}', 'bookmarks', [{ m: 1, t: Date.now(), p: 'from A' }])`);
      await A.eval(`acv.syncNow()`);
      await B.eval(`acv.syncNow()`);
      await A.eval(`acv.syncNow()`);
      const a = await A.eval(`acv.field('${id}', 'bookmarks')?.[0]?.p`);
      const b = await B.eval(`acv.field('${id}', 'bookmarks')?.[0]?.p`);
      check('sync: last user edit wins on both devices', a === 'from A' && b === 'from A', `A=${a} B=${b}`);
      await A.eval(`acv.setField('${id}', 'bookmarks', [])`);
      await A.eval(`acv.syncNow()`);
    } finally { await B.close(); }
  }

  if (run('security')) {
    const r = await A.eval(`(async () => ({
      noJson: (await fetch('/api/state', { method: 'POST', body: '{}', headers: { 'Content-Type': 'text/plain' } })).status,
      badField: (await fetch('/api/state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device: 'test-device', changes: [{ c: 'x'.repeat(10), f: 'evil', v: 1, t: 1 }] }) })).status,
      traversal: (await fetch('/api/c/..%2f..%2fetc')).status,
      notApp: (await fetch('/acv.py')).status,
      mdType: (await fetch('/api/c/' + acv.S.entries[0].id)).headers.get('content-type'),
      mdCsp: (await fetch('/api/c/' + acv.S.entries[0].id)).headers.get('content-security-policy'),
    }))()`);
    check('write API rejects non-JSON', r.noJson === 415, String(r.noJson));
    check('write API rejects unknown fields', r.badField === 400, String(r.badField));
    check('no path traversal / non-allowlisted files', r.traversal === 400 && r.notApp === 404, `${r.traversal} ${r.notApp}`);
    check('conversations served as inert text', r.mdType.startsWith('text/plain') && r.mdCsp.includes('sandbox'), `${r.mdType}; ${r.mdCsp}`);
    // Cross-origin write from another origin (example.com page in a fresh context): CORS blocks it before the server.
    const C = await device('C');
    try {
      await Promise.race([C.send('Page.navigate', { url: 'https://example.com/' }), sleep(8000)]);
      await sleep(1500);
      const x = await C.eval(`fetch('${BASE}/api/state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"device":"evil-device","changes":[]}', signal: AbortSignal.timeout(5000) }).then(r => r.status, e => 'blocked: ' + e.message)`);
      check('cross-origin write blocked', String(x).startsWith('blocked') || x === 403, String(x));
    } finally { await C.close(); }
  }
  // Graphene failover, simulated without disconnecting: hide one mirrored file ("missing"), then the whole
  // mirror ("Graphene down"). Runs on Graphene only: ACV_MIRROR=~/.local/share/ai-chat-viewer/www
  if (run('failover') && process.env.ACV_MIRROR) {
    const { execSync } = await import('node:child_process');
    const { renameSync, existsSync } = await import('node:fs');
    const www = process.env.ACV_MIRROR;
    const sh = (cmd) => execSync(cmd, { stdio: 'pipe' }).toString();
    const health = async () => Object.fromEntries((await A.eval(`fetch('/api/health').then(r => r.json())`)).hosts.map((h) => [h.name, h.ok]));
    const get = (id) => A.eval(`(async () => { const t = performance.now(); const r = await fetch('/api/c/${id}', { cache: 'no-store' });
      await r.text(); return { status: r.status, host: r.headers.get('X-Chat-Host'), stale: r.headers.get('X-Chat-Stale'), ms: Math.round(performance.now() - t) }; })()`);
    sh('systemctl --user stop ai-chat-viewer-index.timer'); // keep the indexer from restoring the mirror mid-test
    try {
      check('graphene is primary', (await health()).graphene === true);
      const cands = await A.eval(`acv.S.entries.filter(e => e.host === 'graphene').sort((a, b) => b.mtime - a.mtime).slice(0, 12).map(e => e.id)`);
      const first = await get(cands[0]);
      check('content served from graphene', first.host === 'graphene', JSON.stringify(first));
      for (const id of cands) await A.open(id); // cache Graphene's copies on this device

      const missing = `${www}/c/${cands[1]}.md`;
      renameSync(missing, `${missing}.hidden`);
      const m = await get(cands[1]);
      renameSync(`${missing}.hidden`, missing);
      check('file missing on graphene → plutonium copy', m.status === 200 && m.host === 'plutonium', JSON.stringify(m));

      renameSync(www, `${www}.off`);
      const during = await get(cands[2]); // graphene still marked up: request fails over per-request
      let down = false;
      for (let i = 0; i < 45 && !down; i++) { await sleep(1000); down = (await health()).graphene === false; }
      check('graphene down detected by plutonium', down);
      const after = await get(cands[3]); // marked down: no graphene round trip at all
      check('fallback while graphene unreachable', during.host === 'plutonium' && after.host === 'plutonium', `first ${during.ms} ms, then ${after.ms} ms`);
      // Never replace a newer cached copy with Plutonium's older replica.
      const res = [];
      for (const id of cands) res.push(await A.eval(`(async () => { const before = acv.S.views.get('${id}')?.model.mtime ?? (await (await import('/app/db.js')).get('convs', '${id}'))?.mtime;
        const r = await fetch('/api/c/${id}', { cache: 'no-store' }); await r.text();
        const stale = r.headers.get('X-Chat-Stale') === '1';
        location.hash = '#/c/${id}'; await new Promise(r => setTimeout(r, 300));
        await acv.checkForUpdate('${id}', true);
        const m = acv.S.views.get('${id}').model;
        return { id: '${id}'.slice(0, 8), stale, kept: m.mtime === before, older: !!m.older, fresh: document.querySelector('#freshness').textContent };
      })()`));
      const stale = res.filter((r) => r.stale);
      check('older replica never replaces newer cached copy', res.every((r) => r.kept) && stale.every((r) => r.older),
        `${stale.length} of ${res.length} chats newer on graphene than plutonium; e.g. ${JSON.stringify(stale[0] ?? res[0])}`);
    } finally {
      if (existsSync(`${www}.off`)) renameSync(`${www}.off`, www);
      sh('systemctl --user start ai-chat-viewer-index.timer');
    }
    let up = false;
    for (let i = 0; i < 90 && !up; i++) { await sleep(1000); up = (await health()).graphene === true; }
    check('graphene back as primary after restore', up);
  }
} finally {
  await A.close();
  ws.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
