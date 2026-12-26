const { contextBridge, ipcRenderer: ipc, webUtils } = require('electron');
// Only Quark's own pages (local files) get the API; websites never see it.
if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('hub', {
    cmd: (c, a) => ipc.send('cmd', c, a),
    data: (w, a) => ipc.invoke('data', w, a),
    onState: fn => ipc.on('state', (_, s) => fn(s)),
    onFocusUrl: fn => ipc.on('focus-url', () => fn()),
    onMsg: fn => ipc.on('msg', (_, m) => fn(m)),
    pathOf: f => { try { return webUtils.getPathForFile(f); } catch { return ''; } } // for files dropped on a Quark page
  });
}

// Same Firefox identity on the JavaScript side for Google's sign-in pages, so it matches the request headers
if (/^accounts\.(google|youtube)\.com$/.test(location.hostname)) {
  const win = process.platform === 'win32', mac = process.platform === 'darwin';
  const ua = `Mozilla/5.0 (${win ? 'Windows NT 10.0; Win64; x64' : mac ? 'Macintosh; Intel Mac OS X 10.15' : 'X11; Linux x86_64'}; rv:140.0) Gecko/20100101 Firefox/140.0`;
  contextBridge.executeInMainWorld({
    func: (ua, appVersion) => {
      const d = (k, v) => { try { Object.defineProperty(navigator, k, { get: () => v, configurable: true }); } catch {} };
      d('userAgent', ua); d('appVersion', appVersion); d('vendor', ''); d('productSub', '20100101'); d('userAgentData', undefined);
      try { delete window.chrome; } catch {}
    },
    args: [ua, '5.0 (' + (win ? 'Windows' : mac ? 'Macintosh' : 'X11') + ')']
  });
}

// Floating "Download" button inside the YouTube video, top-right corner (like IDM). Drawn by the browser, not by the website
if (window === window.top && /(^|\.)youtube\.com$/.test(location.hostname)) {
  let mx = -1, my = -1, last = 0;
  document.addEventListener('mousemove', e => { mx = e.clientX; my = e.clientY; last = Date.now(); }, true);
  const tick = () => {
    const ok = location.pathname === '/watch' || location.pathname.startsWith('/shorts/');
    let b = document.getElementById('quark-dl');
    if (!ok) { if (b) b.remove(); return; }
    const p = document.querySelector('#movie_player') || document.querySelector('ytd-reel-video-renderer[is-active]');
    if (!p || !document.body) return;
    if (!b) {
      b = document.createElement('button');
      b.id = 'quark-dl'; b.type = 'button'; b.textContent = '⬇ Download'; b.title = 'Download this video with Quark';
      b.setAttribute('style', 'all:initial;display:block;position:fixed;z-index:2147483647;cursor:pointer;white-space:nowrap;font:600 12px "Segoe UI",system-ui,sans-serif;color:#fff;background:linear-gradient(135deg,#22d3ee,#8b5cf6 60%,#f472b6);padding:5px 11px;border-radius:14px;box-shadow:0 2px 10px rgba(0,0,0,.5);opacity:0;pointer-events:none;transition:opacity .2s');
      b.addEventListener('click', e => { e.stopPropagation(); ipc.send('ytdl:open'); });
      document.body.appendChild(b);
    }
    const r = p.getBoundingClientRect(), w = b.offsetWidth || 96;
    b.style.left = Math.round(r.right - w - 12) + 'px';
    b.style.top = Math.round(r.top + 12) + 'px';
    const inside = mx >= r.left && mx <= r.right && my >= r.top && my <= r.bottom;
    const v = p.querySelector('video');
    const show = r.width > 240 && r.bottom > 60 && r.top < innerHeight && !document.fullscreenElement &&
      (b.matches(':hover') || (inside && (Date.now() - last < 4000 || (v && v.paused))));
    b.style.opacity = show ? '1' : '0';
    b.style.pointerEvents = show ? 'auto' : 'none';
  };
  setInterval(tick, 200);
}

// Selection menu, like on a phone: select text on any page and Open / Translate / Copy / Cut / Select all float above it.
// Drawn by the browser (closed shadow DOM, styled through script so a site's security policy cannot break it).
if (window === window.top && /^https?:$/.test(location.protocol)) {
  let on = true, host = null, root = null, bar = null, card = null, cur = null, timer = 0, mouseDown = false, translating = 0;
  ipc.invoke('qs-cfg').then(v => { on = v !== false; }).catch(() => {});
  ipc.on('qs-cfg', (_, v) => { on = v !== false; if (!on) hide(); });
  const css = (el, o) => { for (const k in o) el.style.setProperty(k, o[k], 'important'); return el; };
  const mk = (tag, o, text) => { const el = document.createElement(tag); css(el, o || {}); if (text != null) el.textContent = text; return el; };
  const FONT = '13px/1.4 "Segoe UI","Nirmala UI",system-ui,sans-serif';
  const LANG = { en: 'English', hi: 'Hindi', ar: 'Arabic', ur: 'Urdu', fr: 'French', de: 'German', es: 'Spanish', ru: 'Russian', 'zh-CN': 'Chinese', 'zh-TW': 'Chinese', ja: 'Japanese', ko: 'Korean', tr: 'Turkish', it: 'Italian', pt: 'Portuguese', id: 'Indonesian', ne: 'Nepali', ta: 'Tamil', bn: 'Bangla' };
  const isUrl = t => /^(https?:\/\/|www\.)\S+$/i.test(t) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(t) && !/\s/.test(t) && /\.[a-z]{2,}(\/|$)/i.test(t);
  function ensure() {
    if (host && host.isConnected) return;
    host = mk('div', { all: 'initial', position: 'fixed', left: '0', top: '0', width: '0', height: '0', 'z-index': '2147483647' });
    root = host.attachShadow({ mode: 'closed' });
    (document.documentElement || document.body).appendChild(host);
  }
  function readSel() {
    const a = document.activeElement;
    if (a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && /^(text|search|url|tel|email)?$/i.test(a.type)))) { // text boxes keep their selection inside the element
      try { const s = a.selectionStart, e = a.selectionEnd; if (s != null && e > s) return { text: a.value.slice(s, e), rect: a.getBoundingClientRect(), editable: !a.readOnly && !a.disabled, link: '' }; } catch {}
      return null;
    }
    const s = window.getSelection(); if (!s || s.isCollapsed || !s.rangeCount) return null;
    const text = String(s); if (!text.trim()) return null;
    const r = s.getRangeAt(0); let rect = r.getBoundingClientRect();
    if (!rect.width && !rect.height) { const rs = r.getClientRects(); if (!rs.length) return null; rect = rs[0]; }
    const n = s.anchorNode && (s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement);
    const editable = !!(n && n.closest && n.closest('[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]'));
    const link = n && n.closest && n.closest('a[href]');
    return { text, rect, editable, link: link ? link.href : '' };
  }
  function place(el, rect) { // above the selection, or below it when there is no room; always inside the window
    const w = el.offsetWidth, h = el.offsetHeight, vw = document.documentElement.clientWidth || innerWidth;
    let x = rect.left + rect.width / 2 - w / 2, y = rect.top - h - 10;
    if (y < 6) y = Math.min(innerHeight - h - 6, rect.bottom + 10);
    x = Math.max(6, Math.min(vw - w - 6, x)); y = Math.max(6, y);
    css(el, { left: Math.round(x) + 'px', top: Math.round(y) + 'px' });
  }
  function hide() { clearTimeout(timer); translating++; if (bar) { bar.remove(); bar = null; } if (card) { card.remove(); card = null; } cur = null; }
  const btn = (label, fn, strong) => {
    const b = mk('div', { padding: '9px 13px', color: strong ? '#5eead4' : '#f1f5f9', cursor: 'pointer', 'white-space': 'nowrap', 'user-select': 'none', 'font-weight': strong ? '600' : '500', 'border-radius': '9px' }, label);
    b.addEventListener('mouseenter', () => css(b, { background: 'rgba(255,255,255,.12)' })); b.addEventListener('mouseleave', () => css(b, { background: 'transparent' }));
    b.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); });  // keep the selection
    b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); fn(); });
    b.dataset.label = label; return b;
  };
  function show() {
    if (!on) return hide();
    const s = readSel(); if (!s) { if (!card) hide(); return; }
    if (card) return;                                                    // a translation is open: leave it alone
    cur = s; ensure();
    if (bar) bar.remove();
    bar = css(mk('div', { position: 'fixed', display: 'flex', 'align-items': 'center', gap: '1px', padding: '4px', background: '#222a3c', color: '#f1f5f9', font: FONT, 'border-radius': '13px', 'box-shadow': '0 6px 22px rgba(0,0,0,.4), 0 0 0 1px rgba(255,255,255,.08)', 'z-index': '2147483647', opacity: '0', transition: 'opacity .12s', 'pointer-events': 'auto' }), {});
    const t = s.text.trim(), url = s.link || (isUrl(t) ? t : '');
    bar.appendChild(btn(url ? 'Open' : 'Search', () => { ipc.send('qs-open', { text: t, link: s.link }); hide(); }));
    bar.appendChild(btn('Translate', () => translate(readSel() || s), true));   // always what is selected at this moment
    bar.appendChild(btn('Copy', () => { ipc.send('qs-act', 'copy'); hide(); }));
    if (s.editable) bar.appendChild(btn('Cut', () => { ipc.send('qs-act', 'cut'); hide(); }));
    bar.appendChild(btn('Select all', () => { ipc.send('qs-act', 'selectAll'); setTimeout(show, 80); }));
    if (s.editable) bar.appendChild(btn('Paste', () => { ipc.send('qs-act', 'paste'); hide(); }));
    root.appendChild(bar); place(bar, s.rect); requestAnimationFrame(() => { if (bar) css(bar, { opacity: '1' }); });
  }
  function translate(s) {
    const text = s.text.trim(), my = ++translating; if (bar) { bar.remove(); bar = null; }
    ensure();
    card = css(mk('div', { position: 'fixed', width: '340px', 'max-width': '90vw', background: '#222a3c', color: '#f1f5f9', font: FONT, 'border-radius': '14px', 'box-shadow': '0 8px 28px rgba(0,0,0,.45), 0 0 0 1px rgba(255,255,255,.08)', padding: '12px 14px', 'z-index': '2147483647', 'box-sizing': 'border-box', 'text-align': 'left' }), {});
    const head = mk('div', { display: 'flex', 'align-items': 'center', 'justify-content': 'space-between', 'margin-bottom': '8px', color: '#94a3b8', 'font-size': '12px' }, 'Translating to Bangla…');
    const x = mk('div', { cursor: 'pointer', padding: '0 4px', 'font-size': '16px', color: '#cbd5e1' }, '✕'); x.addEventListener('click', hide); x.addEventListener('mousedown', e => e.preventDefault());
    head.appendChild(x);
    const body = mk('div', { 'max-height': '220px', 'overflow-y': 'auto', 'user-select': 'text', 'white-space': 'pre-wrap', 'font-size': '15px', 'line-height': '1.55' }, '…');
    const foot = mk('div', { display: 'flex', 'align-items': 'center', gap: '8px', 'margin-top': '10px', 'font-size': '11px', color: '#64748b' });
    card.appendChild(head); card.appendChild(body); card.appendChild(foot);
    root.appendChild(card); place(card, s.rect);
    ipc.invoke('qs-translate', text).then(r => {
      if (my !== translating || !card) return;
      if (r.error) { body.textContent = r.error; css(body, { color: '#fca5a5', 'font-size': '13px' }); head.firstChild.textContent = 'Translation'; return; }
      const same = r.from === 'bn';
      head.firstChild.textContent = same ? 'Already in Bangla' : (LANG[r.from] || r.from || 'Detected') + ' → Bangla';
      body.textContent = same ? text : r.text; css(body, { color: '#f8fafc' });
      const cp = btn('Copy', () => { ipc.send('qs-clip', body.textContent); cp.textContent = 'Copied'; });
      foot.appendChild(cp); foot.appendChild(mk('span', {}, (r.cut ? 'First 5000 characters · ' : '') + 'via ' + (r.via || 'Google Translate') + (r.via && r.via !== 'Google Translate' ? ' · natural' : '') + (r.note ? ' · basic (' + r.note + ')' : '')));
      place(card, s.rect);
    }).catch(() => { if (my === translating && card) { body.textContent = 'Could not translate right now.'; css(body, { color: '#fca5a5' }); } });
  }
  const inside = e => { try { return e.composedPath().includes(host); } catch { return false; } };
  document.addEventListener('mousedown', e => { if (inside(e)) return; mouseDown = true; hide(); }, true);
  document.addEventListener('mouseup', e => { mouseDown = false; if (inside(e)) return; clearTimeout(timer); timer = setTimeout(show, 30); }, true);
  document.addEventListener('keyup', e => { if (e.shiftKey || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a')) { clearTimeout(timer); timer = setTimeout(show, 60); } if (e.key === 'Escape') hide(); }, true);
  document.addEventListener('selectionchange', () => { if (mouseDown || card) return; clearTimeout(timer); timer = setTimeout(() => { const f = readSel(); if (!f) { if (bar) hide(); } else if (!bar || !cur || f.text !== cur.text) show(); }, 250); }); // a changed selection gets a fresh menu
  document.addEventListener('contextmenu', () => { if (!card) hide(); }, true);
  addEventListener('scroll', () => { if (cur && (bar || card)) { const s = readSel(); if (s && !card) place(bar, s.rect); else if (!s && !card) hide(); } }, true);
  addEventListener('resize', () => { if (!card) hide(); });
  addEventListener('blur', () => { if (!card && bar) hide(); });
  window.__qs = { state: () => ({ visible: !!bar, labels: bar ? [...bar.children].map(c => c.dataset.label) : [], card: card ? card.innerText : '', top: bar ? bar.style.top : '', left: bar ? bar.style.left : '' }), click: label => { const b = bar && [...bar.children].find(c => c.dataset.label === label); if (b) b.click(); return !!b; }, closeCard: hide };
}

// Whole-page translation to Bangla (toolbar button). Text is translated as it comes near the screen, so scrolling keeps
// translating by itself; new content added by the site is picked up too; the button again puts back the original.
if (window === window.top && /^https?:$/.test(location.protocol)) {
  let on = false, io = null, mo = null, tmo = null, phost = null, pill = null, label = null, timer = 0, busy = 0, errs = 0, cool = 0, big = false, ready = false, modeTxt = '', total = 0, titleOrig = null, titleOurs = null, startedAt = 0;
  const pending = new Map(), queue = new Set(), orig = new Map(), ours = new Map(), done = new WeakSet(), attrs = [], churn = new WeakMap();
  // text that changes again and again in the same place (clocks, tickers, live scores) is left alone: translating it would mean endless requests
  function churning(el) { const now = Date.now(), a = (churn.get(el) || []).filter(t => now - t < 10000); a.push(now); churn.set(el, a); return a.length > 3; }
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA|INPUT|SELECT|OPTION|CODE|PRE|KBD|SAMP|CANVAS|IFRAME|TEMPLATE|HEAD|TITLE|OBJECT|EMBED|SVG)$/i;
  const hasBn = s => (s.match(/[\u0980-\u09FF]/g) || []).length > s.length * 0.3;
  const wanted = s => /\p{L}/u.test(s) && s.trim().length > 1 && !hasBn(s);
  function okNode(n) {
    if (n.nodeType !== 3 || !n.nodeValue || !wanted(n.nodeValue)) return false;
    const p = n.parentElement; if (!p || SKIP.test(p.tagName) || p instanceof SVGElement || p.isContentEditable) return false;
    if (p.closest && p.closest('[translate="no"],.notranslate,[contenteditable="true"],pre,code')) return false;
    return true;
  }
  const css = (el, o) => { for (const k in o) el.style.setProperty(k, o[k], 'important'); return el; };
  function drawPill(msg, err) {
    if (!on) return;
    if (!phost || !phost.isConnected) {
      phost = document.createElement('div'); css(phost, { all: 'initial', position: 'fixed', left: '50%', bottom: '16px', transform: 'translateX(-50%)', 'z-index': '2147483646' });
      const root = phost.attachShadow({ mode: 'closed' });
      pill = document.createElement('div'); css(pill, { display: 'flex', 'align-items': 'center', gap: '10px', padding: '7px 8px 7px 14px', background: '#222a3c', color: '#f1f5f9', font: '13px/1.3 "Segoe UI","Nirmala UI",system-ui,sans-serif', 'border-radius': '20px', 'box-shadow': '0 6px 20px rgba(0,0,0,.4), 0 0 0 1px rgba(255,255,255,.08)', 'white-space': 'nowrap' });
      label = document.createElement('span'); pill.appendChild(label);
      const b = document.createElement('span'); b.textContent = 'Show original'; css(b, { cursor: 'pointer', padding: '5px 11px', 'border-radius': '14px', background: 'rgba(255,255,255,.12)', color: '#5eead4', 'font-weight': '600' });
      b.addEventListener('click', () => ipc.send('pt-off'));
      pill.appendChild(b); root.appendChild(pill); (document.documentElement || document.body).appendChild(phost);
    }
    label.textContent = msg; css(label, { color: err ? '#fca5a5' : '#f1f5f9' });
  }
  const status = () => drawPill(errs >= 3 ? 'Could not translate (check the internet)' : (busy || queue.size ? 'Translating to Bangla…' : 'Translated to Bangla' + modeTxt), errs >= 3);
  function track(n) {
    if (!on || done.has(n)) return; const p = n.parentElement; if (!p) return;
    let set = pending.get(p); if (!set) { set = new Set(); pending.set(p, set); }
    set.add(n); io.observe(p);
  }
  function trackAttrs(el) {
    for (const a of ['placeholder', 'title', 'alt']) { const v = el.getAttribute && el.getAttribute(a); if (v && wanted(v) && !attrs.some(x => x.el === el && x.a === a)) { attrs.push({ el, a, raw: v, state: 0 }); queue.add(attrs[attrs.length - 1]); } }
  }
  function scan(root) {
    if (root.nodeType === 3) { if (okNode(root)) track(root); return; }
    if (root.nodeType !== 1 || SKIP.test(root.tagName) || root === phost) return;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: x => okNode(x) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT });
    let x; while ((x = w.nextNode())) track(x);
    for (const el of [root, ...root.querySelectorAll('[placeholder],[title],[alt]')]) trackAttrs(el);
    kick();
  }
  function kick() { clearTimeout(timer); timer = setTimeout(pump, 60); }
  function pump() {
    if (!ready) return;                                                  // wait until we know whether the AI (bigger groups) or the basic service is used
    if (Date.now() < cool) { clearTimeout(timer); timer = setTimeout(pump, cool - Date.now() + 50); status(); return; }   // the service keeps failing: wait before trying again
    while (on && busy < 2 && queue.size) {
      const batch = []; let chars = 0;
      for (const it of queue) {
        const raw = it.nodeType === 3 ? it.nodeValue : it.raw; if (it.nodeType === 3 && (!it.isConnected || ours.get(it) === raw)) { queue.delete(it); continue; }
        const text = raw.trim().replace(/\s+/g, ' '); batch.push({ it, raw, text }); queue.delete(it); chars += text.length;
        if (batch.length >= (big ? 60 : 30) || chars >= (big ? 5500 : 2200)) break;   // the AI takes bigger groups: fewer requests, better context
      }
      if (!batch.length) break;
      send(batch);
    }
    status();
  }
  async function send(batch) {
    busy++; status();
    try {
      const r = await ipc.invoke('pt-tr', batch.map(b => b.text), { title: titleOrig !== null ? titleOrig : document.title, host: location.hostname });
      if (!on) return;
      if (!r || r.error || !r.out || r.out.length !== batch.length) throw new Error('x');
      errs = 0; modeTxt = r.mode === 'ai' ? ' · natural (' + (r.via || 'AI') + ')' : (r.note ? ' · basic (' + r.note + ')' : '');
      batch.forEach((b, i) => {
        const out = String(r.out[i] || '').trim(); if (!out) return;
        if (b.it.nodeType === 3) {
          if (!b.it.isConnected || b.it.nodeValue !== b.raw) return;                    // the site changed it meanwhile: it will be picked up again
          const lead = (b.raw.match(/^\s*/) || [''])[0], trail = (b.raw.match(/\s*$/) || [''])[0], val = lead + out + trail;
          orig.set(b.it, b.raw); ours.set(b.it, val); done.add(b.it); b.it.nodeValue = val; total++;
        } else if (b.it.el.isConnected && b.it.el.getAttribute(b.it.a) === b.it.raw) { b.it.state = 1; b.it.el.setAttribute(b.it.a, out); b.it.out = out; }
      });
    } catch {
      errs++; if (errs >= 3) cool = Date.now() + 15000;                          // three failures in a row: pause 15 s, then try once more
      for (const b of batch) if (b.it.nodeType !== 3 || (b.it.isConnected && b.it.nodeValue === b.raw)) queue.add(b.it);   // keep them for the next try
    } finally { busy--; if (on) { status(); if (queue.size) kick(); } }
  }
  function titleNow() {
    if (!on || !document.title || document.title === titleOurs || !wanted(document.title)) return;
    const raw = document.title; if (titleOrig === null || titleOurs === null || raw !== titleOurs) titleOrig = raw;
    ipc.invoke('pt-tr', [raw.trim()], { title: raw, host: location.hostname }).then(r => { if (on && r && r.out && r.out[0] && document.title === raw) { titleOurs = r.out[0]; document.title = titleOurs; } }).catch(() => {});
  }
  function start() {
    if (on) return; on = true; errs = 0; total = 0; startedAt = Date.now(); modeTxt = '';
    ready = false; ipc.invoke('pt-mode').then(m => { big = m === 'ai'; }).catch(() => {}).finally(() => { ready = true; kick(); });
    io = new IntersectionObserver(es => {
      for (const e of es) { if (!e.isIntersecting) continue; io.unobserve(e.target); const set = pending.get(e.target); pending.delete(e.target); if (set) for (const n of set) if (n.isConnected) queue.add(n); }
      kick();
    }, { rootMargin: '1400px 0px 1800px 0px' });         // translate what is on screen and about two screens ahead/behind
    scan(document.body || document.documentElement);
    mo = new MutationObserver(ms => {
      for (const m of ms) {
        if (m.type === 'characterData') { const n = m.target; if (ours.get(n) === n.nodeValue) continue; done.delete(n); orig.delete(n); ours.delete(n); if (n.parentElement && churning(n.parentElement)) continue; if (okNode(n)) track(n); }
        else { if (m.target && m.target.nodeType === 1 && m.target !== document.body && m.addedNodes.length && [...m.addedNodes].every(a => a.nodeType === 3) && churning(m.target)) continue; for (const a of m.addedNodes) if (a !== phost) scan(a); }
      }
      kick();
    });
    mo.observe(document.body || document.documentElement, { childList: true, subtree: true, characterData: true });
    const te = document.querySelector('title'); if (te) { tmo = new MutationObserver(titleNow); tmo.observe(te, { childList: true, characterData: true, subtree: true }); }
    titleNow(); drawPill('Translating to Bangla…'); kick();
  }
  function stop() {
    if (!on) return; on = false;
    try { io.disconnect(); } catch {} try { mo.disconnect(); } catch {} try { tmo && tmo.disconnect(); } catch {}
    for (const [n, v] of orig) if (n.isConnected && ours.get(n) === n.nodeValue) n.nodeValue = v;
    for (const x of attrs) if (x.state === 1 && x.el.getAttribute(x.a) === x.out) x.el.setAttribute(x.a, x.raw);
    if (titleOrig !== null && document.title === titleOurs) document.title = titleOrig;
    orig.clear(); ours.clear(); pending.clear(); queue.clear(); attrs.length = 0; titleOrig = titleOurs = null; busy = 0;
    if (phost) { phost.remove(); phost = null; }
  }
  ipc.on('pt-set', (_, v) => (v ? start() : stop()));
  const init = () => ipc.invoke('pt-init').then(v => { if (v) start(); }).catch(() => {});
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
  window.__pt = { state: () => ({ on, translated: total, queued: queue.size, busy, errs, pill: label ? label.textContent : '' }) };
}
