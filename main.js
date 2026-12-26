const { app, BrowserWindow, WebContentsView, Menu, ipcMain, session, shell, dialog, clipboard, nativeTheme, Notification, BaseWindow, desktopCapturer, safeStorage, net: eNet } = require('electron');
const path = require('path'), fs = require('fs');
const { pathToFileURL } = require('url');
const { ElectronBlocker } = require('@ghostery/adblocker-electron');
const { ElectronChromeExtensions } = require('electron-chrome-extensions');
const { installChromeWebStore, installExtension, uninstallExtension } = require('electron-chrome-web-store');

// Look like normal Chrome to websites
const OS_UA = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64'
  : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
const UA = `Mozilla/5.0 (${OS_UA}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome.split('.')[0]}.0.0.0 Safari/537.36`;
app.userAgentFallback = UA;
// Google sign-in pages get a Firefox identity (Google blocks embedded Chromium apps); all other sites see Chrome
const FF_OS = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64'
  : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10.15' : 'X11; Linux x86_64';
const FF_UA = `Mozilla/5.0 (${FF_OS}; rv:140.0) Gecko/20100101 Firefox/140.0`;
function editMenu(wc, p) { // Cut / Copy / Paste ... for any text box; calls the page directly so it also works inside tab views
  const f = p.editFlags || {}, m = [
    { label: 'Undo', enabled: !!f.canUndo, click: () => wc.undo() }, { label: 'Redo', enabled: !!f.canRedo, click: () => wc.redo() }, { type: 'separator' },
    { label: 'Cut', enabled: !!f.canCut, click: () => wc.cut() }, { label: 'Copy', enabled: !!f.canCopy, click: () => wc.copy() }, { label: 'Paste', enabled: !!f.canPaste, click: () => wc.paste() }];
  if (typeof win !== 'undefined' && win && !win.isDestroyed() && wc === win.webContents) { // the address bar
    m.push({ label: 'Paste and go', click: async () => { // (clipboard.readText() gives a Promise in this Electron)
      const t = String(await clipboard.readText()).replace(/\s+/g, ' ').trim(); if (!t) return;
      sgHide(); cur()?.loadURL(gate(toUrl(t))); cur()?.focus();
    } });
  }
  m.push({ type: 'separator' }, { label: 'Select all', enabled: f.canSelectAll !== false, click: () => wc.selectAll() });
  return m;
}
app.on('web-contents-created', (_, wc) => {
  wc.on('will-attach-webview', e => e.preventDefault());
  // text boxes in Quark's own window and dialogs (tab pages have their own menu below)
  wc.on('context-menu', (_e, p) => {
    if (!p.isEditable || tabs.some(t => t.view.webContents === wc)) return;
    Menu.buildFromTemplate(editMenu(wc, p)).popup();
  });
});
let BUILT = Date.now();
try { BUILT = Date.parse(JSON.parse(fs.readFileSync(path.join(__dirname, 'build-info.json'), 'utf8')).builtAt) || BUILT; } catch {}
const ageDays = () => Math.floor((Date.now() - BUILT) / 864e5);

// The browser was renamed; keep using the original data folder so profiles, logins and settings carry over
app.setPath('userData', path.join(app.getPath('appData'), 'StreamHub'));
try { fs.mkdirSync(app.getPath('userData'), { recursive: true }); } catch {} // a brand-new PC has no data folder yet
process.on('uncaughtException', err => { // keep running; note the problem in a log file instead of a crash dialog
  try { fs.appendFileSync(path.join(app.getPath('userData'), 'error.log'), `${new Date().toISOString()} ${(err && err.stack) || err}\n`); } catch {}
});
const CHROME_H = 88; // tab strip 40 + toolbar 48
const SIDE_W = 52, PANEL_W = 720, PANEL_CSS_W = 900; // sidebar apps (WhatsApp, Telegram...) need ~900 CSS px; narrower panels are zoomed out to fit
const ICON = path.join(__dirname, 'icon.ico');
const PRELOAD = path.join(__dirname, 'preload.js');
const page = f => pathToFileURL(path.join(__dirname, f)).href;
const NEWTAB = page('newtab.html');
const APP_BASE = pathToFileURL(__dirname).href + '/';
const internal = u => u.startsWith('file://');
const trusted = e => !!e.senderFrame && e.senderFrame.url.startsWith('file://');

const store = (name, def) => {
  const f = path.join(app.getPath('userData'), name + '.json');
  let d; try { d = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { d = def; }
  return { get: () => d, save: () => fs.writeFileSync(f, JSON.stringify(d)) };
};
const bookmarks = store('bookmarks', []), settings = store('settings', { adblock: true });
const histStores = {};
const hist = id => (histStores[id] ||= store(id === 'default' ? 'history' : 'history-' + id, []));
const downloads = [];
const sideDefaults = [
  { id: 'wa', name: 'WhatsApp', url: 'https://web.whatsapp.com', color: '#25d366' },
  { id: 'tg', name: 'Telegram', url: 'https://web.telegram.org/k/', color: '#2aabee' }
];
if (!settings.get().sidebar) { settings.get().sidebar = sideDefaults; settings.save(); }
const side = () => settings.get().sidebar;
if (!settings.get().liveAdded) { const sb = settings.get().sidebar; sb.splice(Math.min(2, sb.length), 0, { id: 'livetv', name: 'Live TV', url: 'quark://livetv', color: '#8b5cf6' }); settings.get().liveAdded = 1; settings.save(); }
if (!settings.get().phoneAdded) { const sb = settings.get().sidebar; sb.splice(Math.min(3, sb.length), 0, { id: 'phone', name: 'Phone Mirror', url: 'quark://phone', color: '#10b981' }); settings.get().phoneAdded = 1; settings.save(); }
if (!settings.get().shareAdded) { const sb = settings.get().sidebar, i = sb.findIndex(x => x.id === 'phone'); sb.splice(i >= 0 ? i + 1 : sb.length, 0, { id: 'share', name: 'File Share', url: 'quark://share', color: '#8b5cf6' }); settings.get().shareAdded = 1; settings.save(); }
if (!settings.get().audioAdded) { const sb = settings.get().sidebar, i = sb.findIndex(x => x.id === 'share'); sb.splice(i >= 0 ? i + 1 : sb.length, 0, { id: 'audio', name: 'Audio Relay', url: 'quark://audio', color: '#f59e0b' }); settings.get().audioAdded = 1; settings.save(); }
const scDefaults = [
  { name: 'YouTube', url: 'https://www.youtube.com', icon: 'youtube.svg' },
  { name: 'Facebook', url: 'https://www.facebook.com', icon: 'facebook.svg' },
  { name: 'Google', url: 'https://www.google.com', icon: 'google.svg' },
  { name: 'Wikipedia', url: 'https://www.wikipedia.org', icon: 'wikipedia.svg' },
  { name: 'Instagram', url: 'https://www.instagram.com', icon: 'instagram.svg' },
  { name: 'TikTok', url: 'https://www.tiktok.com', icon: 'tiktok.svg' }
];
if (!settings.get().shortcuts) { settings.get().shortcuts = scDefaults; settings.save(); }
const shortcuts = () => settings.get().shortcuts;
if (!settings.get().profiles) { settings.get().profiles = [{ id: 'default', name: 'Personal', color: '#2dd4bf' }]; settings.save(); }
const profiles = () => settings.get().profiles;
if (!settings.get().exitFix) { const st = settings.get(); delete st.exitDefaults; st.exitAuto = {}; st.exitAsk = true; st.exitFix = 1; settings.save(); }
const PCOL = ['#f59e0b', '#ef4444', '#8b5cf6', '#3b82f6', '#ec4899', '#10b981', '#f97316'];
const sesOf = id => id === 'default' ? session.defaultSession : session.fromPartition('persist:' + id);
const panels = {};
let openPanel = null, lastPanel = null;

const theme = () => settings.get().theme || 'dark';
nativeTheme.themeSource = theme();
// Dark mode for websites (Chromium's auto dark mode). Read at startup, so changing it needs a restart.
if (settings.get().darkSites !== false && nativeTheme.shouldUseDarkColors) app.commandLine.appendSwitch('blink-settings', 'forceDarkModeEnabled=true');
const tbColors = () => nativeTheme.shouldUseDarkColors
  ? { color: '#1c2130', symbolColor: '#e8ebf2' } : { color: '#dde2ec', symbolColor: '#1d2330' };
function applyTheme() {
  if (!win || win.isDestroyed()) return;
  win.setTitleBarOverlay({ ...tbColors(), height: 40 });
  win.setBackgroundColor(tbColors().color);
}
nativeTheme.on('updated', applyTheme);
function setTheme(t) { settings.get().theme = t; settings.save(); nativeTheme.themeSource = t; applyTheme(); }

let win, blocker, tabs = [], active = 0, nextId = 1, htmlFS = false, blocked = 0, pt;
let adblock = settings.get().adblock !== false;
const tab = () => tabs.find(t => t.id === active);
const cur = () => tab()?.view.webContents;

/* ---------- URL helper ---------- */
function toUrl(s) {
  s = s.trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (/^localhost(:\d+)?(\/\S*)?$/i.test(s)) return 'http://' + s;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(s)) return 'https://' + s;
  return 'https://www.google.com/search?q=' + encodeURIComponent(s);
}

/* ---------- Security: HTTPS-first, certificate + malware warnings ---------- */
const certAllow = new Set(), httpAllow = new Set(), malwareAllow = new Set(), phishAllow = new Set();
const upgraded = new Map(); // host -> original http URL (so "Continue anyway" can go back to it)
let badHosts = new Set(), phishHosts = new Set();
const SAFE_HOST = /(^|\.)(google|googleusercontent|github|githubusercontent|microsoft|dropbox|discord|discordapp|telegram|whatsapp|facebook|youtube|cloudflare|amazonaws)\.(com|org|net|me)$/;
const isLocal = h => !h.includes('.') || h.endsWith('.local') || h === '[::1]' || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h);
const warnUrl = (type, url, err = '') => page('warn.html') + '#' + encodeURIComponent(JSON.stringify({ type, url, err }));

// What to really load: known-bad sites -> warning page, http -> https first (unless the user already chose to continue)
function gate(raw) {
  let u; try { u = new URL(raw); } catch { return raw; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return raw;
  const host = u.hostname;
  if (badHosts.has(host) && !malwareAllow.has(host) && !SAFE_HOST.test(host)) return warnUrl('malware', raw);
  if (phishHosts.has(host) && !phishAllow.has(host) && !SAFE_HOST.test(host)) return warnUrl('phishing', raw);
  if (u.protocol === 'http:' && !isLocal(host) && !httpAllow.has(host)) {
    upgraded.set(host, raw);
    u.protocol = 'https:';
    return u.href;
  }
  return raw;
}

function proceed(wc, { type, url } = {}) {
  let u; try { u = new URL(url); } catch { return; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
  if (type === 'cert') certAllow.add(u.host);
  else if (type === 'http') httpAllow.add(u.hostname);
  else if (type === 'malware') malwareAllow.add(u.hostname);
  else if (type === 'phishing') phishAllow.add(u.hostname);
  wc?.loadURL(url);
}

app.on('certificate-error', (e, wc, url, error, cert, cb) => {
  let host = ''; try { host = new URL(url).host; } catch {}
  if (certAllow.has(host)) { e.preventDefault(); cb(true); } else cb(false);
});

const parseHosts = text => new Set(text.split('\n').map(l => l.trim()).filter(l => l && l[0] !== '#')
  .map(l => l.split(/\s+/).pop().toLowerCase()).filter(h => h.includes('.') && !h.includes('/')));
async function cachedList(url, file) { // download a list, keep it for a day, fall back to the saved copy offline
  const f = path.join(app.getPath('userData'), file);
  let text = '';
  try { if (Date.now() - fs.statSync(f).mtimeMs < 864e5) text = fs.readFileSync(f, 'utf8'); } catch {}
  if (!text) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (r.ok) { text = await r.text(); fs.writeFileSync(f, text); }
    } catch { try { text = fs.readFileSync(f, 'utf8'); } catch {} }
  }
  return text;
}
async function loadBadHosts() { // malware (URLhaus) + phishing (Phishing Army) domain lists
  badHosts = parseHosts(await cachedList('https://urlhaus.abuse.ch/downloads/hostfile/', 'badhosts.txt'));
  phishHosts = parseHosts(await cachedList('https://phishing.army/download/phishing_army_blocklist.txt', 'phishhosts.txt'));
}

const GOOGLE_LOGIN = 'https://accounts.google.com/ServiceLogin?service=mail&continue=https%3A%2F%2Fmail.google.com%2Fmail%2F';
// "Sign in with Google" popups open as a small window (they need window.opener); other links open as tabs
const isAddSession = u => { try { const x = new URL(u); return x.hostname === 'accounts.google.com' && x.pathname.startsWith('/AddSession'); } catch { return false; } };
function openHandler({ url, disposition }) {
  let u; try { u = new URL(url); } catch { return { action: 'deny' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { action: 'deny' };
  if (disposition === 'new-window' && u.hostname === 'accounts.google.com')
    return { action: 'allow', overrideBrowserWindowOptions: { parent: win, width: 500, height: 680, autoHideMenuBar: true, icon: ICON, title: 'Sign in with Google' } };
  if (isAddSession(url)) { addGmailFlow(tab(), url); return { action: 'deny' }; }
  newTab(url); return { action: 'deny' };
}

/* ---------- Window & layout ---------- */
function createWindow() {
  win = new BrowserWindow({ width: 1280, height: 800, minWidth: 720, minHeight: 460,
    backgroundColor: tbColors().color, title: 'Quark', icon: ICON,
    titleBarStyle: 'hidden', titleBarOverlay: { ...tbColors(), height: 40 },
    webPreferences: { preload: path.join(__dirname, 'preload-ui.js'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  win.loadFile('index.html');
  win.on('close', e => { // ask what to delete before closing
    if (exitOk) return;
    e.preventDefault();
    const st = settings.get();
    if (st.exitAsk === false) finishExit(st.exitAuto || {}); else askExit();
  });
  win.on('session-end', () => { exitOk = true; });
  win.webContents.on('will-navigate', e => e.preventDefault()); // the browser's own window never navigates
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('before-input-event', onKey);
  win.on('resize', layout);
  win.on('blur', () => sgHide());
  for (const ev of ['move', 'minimize', 'restore', 'enter-full-screen', 'leave-full-screen']) win.on(ev, () => placeLive());
  win.webContents.once('did-finish-load', () => { try { if (!restoreSession()) newTab(); } catch { newTab(); } sessionReady = true; saveSession(); setTimeout(() => liveDefaults().catch(() => {}), testMode() ? 500 : 4000); });
}

function panelZoom(v, pw) { // keep the page's layout width at PANEL_CSS_W so it never overflows sideways
  try { const wc = v.webContents, z = Math.max(0.5, Math.min(1, pw / PANEL_CSS_W)); v._pw = pw; if (Math.abs(wc.getZoomFactor() - z) > 0.001) wc.setZoomFactor(z); } catch {}
}
function layout() {
  if (!win || win.isDestroyed()) return;
  setImmediate(placeLive);
  const [w, h] = win.getContentSize(), top = htmlFS ? 0 : CHROME_H, left = htmlFS ? 0 : SIDE_W;
  const pw = openPanel && !htmlFS ? Math.min(PANEL_W, w - left - 40) : 0; // panel floats over the page
  tabs.forEach(t => t.view.setBounds({ x: left, y: top, width: w - left, height: h - top }));
  for (const [id, v] of Object.entries(panels)) {
    const show = id === openPanel && pw > 0;
    v.setVisible(show);
    if (show) { v.setBounds({ x: left, y: top, width: pw, height: h - top }); panelZoom(v, pw); }
  }
}

// Quark's own pages never report a favicon, so give them one: their sidebar logo, or the Quark logo
function iconFor(t) {
  const u = t.view.webContents.getURL();
  if (!internal(u)) return t.icon || '';
  for (const [base, f] of [[LIVE_URL, 'icons/livetv.svg'], [PHONE_URL, 'icons/phone.svg'], [SHARE_URL, 'icons/share.svg'], [AR_URL, 'icons/audio.svg']]) if (u.startsWith(base)) return page(f);
  return page('icon.png');
}
function push() {
  if (!win || win.isDestroyed()) return;
  saveSession();
  const wc = cur(), nav = wc?.navigationHistory, u = wc?.getURL() || '';
  win.webContents.send('state', {
    active, tabs: tabs.map(t => ({ id: t.id, title: t.title, icon: iconFor(t), loading: t.loading, profile: t.profile })),
    url: internal(u) ? '' : u, secure: u.startsWith('https:') ? 'https' : u.startsWith('http:') ? 'http' : '', canBack: !!nav?.canGoBack(), canFwd: !!nav?.canGoForward(),
    starred: bookmarks.get().some(b => b.url === u), blocked, adblock, translated: !!(tab() && tab().pt), canTranslate: /^https?:/i.test(u),
    dl: downloads.filter(d => d.state === 'progressing').length, dlUnseen,
    dlPct: (() => { const a = downloads.filter(d => d.state === 'progressing'), t = a.reduce((x, d) => x + (d.total || 0), 0), r = a.reduce((x, d) => x + (d.received || 0), 0); return t > 0 ? Math.min(100, Math.round(r / t * 100)) : -1; })(),
    side: side().map(({ id, name, icon, color }) => ({ id, name, icon, color })), panel: openPanel || (live.tabId && active === live.tabId ? 'livetv' : null),
    profiles: profiles(), profile: tab()?.profile || 'default'
  });
}

/* ---------- Tabs ---------- */
function newTab(url = NEWTAB, opts = {}) {
  const profile = opts.profile || tab()?.profile || 'default';
  ensureSession(profile);
  const prefs = { preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false };
  if (profile !== 'default') prefs.partition = 'persist:' + profile;
  const view = new WebContentsView({ webPreferences: prefs });
  const t = { id: nextId++, view, title: 'New Tab', icon: '', loading: false, profile };
  if (opts.title) t.title = String(opts.title).slice(0, 200);
  if (/^https?:\/\//.test(opts.icon || '')) t.icon = opts.icon;
  const wc = view.webContents;
  if (profile === 'default') extensions?.addTab(wc, win);
  tabs.push(t);
  win.contentView.addChildView(view);
  if (openPanel) win.contentView.addChildView(panels[openPanel]); // keep the sidebar panel on top

  wc.setWindowOpenHandler(openHandler);
  wc.on('before-input-event', onKey);
  wc.on('page-title-updated', (_, title) => {
    t.title = title; push();
    const m = /([\w.+-]+@[\w-]+(?:\.[\w-]+)+)\s+-\s+Gmail/.exec(title);
    if (m) {
      const seen = (settings.get().seen ||= {}), l = (seen[profile] ||= []), e = m[1].toLowerCase();
      if (!l.includes(e)) { l.push(e); settings.save(); delete acctCache[profile]; }
    }
  });
  wc.on('page-favicon-updated', (_, icons) => { t.icon = icons[0] || ''; push(); });
  wc.on('did-start-loading', () => { t.loading = true; push(); });
  wc.on('did-stop-loading', () => { t.loading = false; push(); });
  wc.on('did-navigate', (_, url) => { noteSearch(url, profile); if (t.id === live.tabId && !wc.getURL().startsWith(LIVE_URL)) liveStop(true); push(); });
  wc.on('did-navigate-in-page', (_, url, isMain) => { if (isMain) noteSearch(url, profile); push(); });
  const nav = d => {
    if (isAddSession(d.url) && !t.allowAdd) { d.preventDefault(); addGmailFlow(t, d.url, true); return; }
    const g = gate(d.url); if (g !== d.url) { d.preventDefault(); wc.loadURL(g); }
  };
  wc.on('will-navigate', nav);
  wc.on('will-redirect', nav);
  wc.on('did-fail-load', (_, code, desc, url, isMain) => {
    if (!isMain || code === -3) return;
    let host = ''; try { host = new URL(url).hostname; } catch { return; }
    if (code <= -200 && code >= -219) wc.loadURL(warnUrl('cert', url, desc));
    else if (upgraded.has(host) && [-100, -101, -102, -107, -113, -118].includes(code)) wc.loadURL(warnUrl('http', upgraded.get(host), desc));
  });
  wc.setWebRTCIPHandlingPolicy('default_public_interface_only');
  wc.on('enter-html-full-screen', () => { htmlFS = true; win.setFullScreen(true); layout(); });
  wc.on('leave-html-full-screen', () => { htmlFS = false; win.setFullScreen(false); layout(); });
  wc.on('did-finish-load', () => {
    const u = wc.getURL(), hs = hist(profile), h = hs.get();
    if (internal(u) || h[0]?.url === u) return;
    h.unshift({ title: wc.getTitle(), url: u, time: Date.now() });
    h.length = Math.min(h.length, 1000); hs.save();
  });
  wc.on('context-menu', (_, p) => {
    const m = [];
    if (p.linkURL) m.push({ label: 'Open link in new tab', click: () => newTab(p.linkURL) },
      { label: 'Copy link', click: () => clipboard.writeText(p.linkURL) }, { type: 'separator' });
    if (p.mediaType === 'image' && p.srcURL) m.push({ label: 'Open image in new tab', click: () => newTab(p.srcURL) });
    if (p.isEditable) { Menu.buildFromTemplate(editMenu(wc, p)).popup(); return; }
    if (p.selectionText) m.push({ label: 'Copy', click: () => wc.copy() });
    m.push({ label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: 'Reload', click: () => wc.reload() },
      { label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) });
    Menu.buildFromTemplate(m).popup();
  });

  if (opts.defer) { t.pending = url; view.setVisible(false); } // restored tabs load when you open them
  else { wc.loadURL(gate(url)); switchTab(t.id); }
  return t.id;
}

function switchTab(id) {
  active = id;
  const tp = tab(); if (tp && tp.pending) { const u = tp.pending; tp.pending = ''; tp.view.webContents.loadURL(gate(u)); }
  tabs.forEach(t => t.view.setVisible(t.id === id));
  layout(); push();
  if (cur() && tab().profile === 'default') extensions?.selectTab(cur());
  cur()?.focus();
}

function closeTab(id) {
  const i = tabs.findIndex(t => t.id === id);
  if (i < 0) return;
  const [t] = tabs.splice(i, 1);
  if (t.id === live.tabId) liveStop(true);
  win.contentView.removeChildView(t.view);
  t.view.webContents.close();
  if (!tabs.length) return win.close();
  if (active === id) switchTab(tabs[Math.min(i, tabs.length - 1)].id); else push();
}

const openInternal = v => newTab(page('pages.html') + '#' + v);

/* ---------- Keyboard shortcuts ---------- */
const zoom = d => { const wc = cur(); if (wc) wc.setZoomLevel(d === 0 ? 0 : wc.getZoomLevel() + d); };
function onKey(e, i) {
  if (i.type !== 'keyDown') return;
  const c = i.control || i.meta, k = i.key.toLowerCase();
  const run = fn => { e.preventDefault(); fn(); };
  if (c && k === 't') run(() => newTab());
  else if (c && k === 'w') run(() => closeTab(active));
  else if (c && k === 'l') run(() => win.webContents.send('focus-url'));
  else if (c && k === 'd') run(toggleBookmark);
  else if (c && k === 'h') run(() => openInternal('history'));
  else if (c && k === 'j') run(() => openInternal('downloads'));
  else if ((c && k === 'r') || k === 'f5') run(() => cur()?.reload());
  else if (k === 'f12') run(() => cur()?.toggleDevTools());
  else if (c && (k === '=' || k === '+')) run(() => zoom(0.5));
  else if (c && k === '-') run(() => zoom(-0.5));
  else if (c && k === '0') run(() => zoom(0));
  else if (i.alt && k === 'arrowleft') run(() => cur()?.navigationHistory.goBack());
  else if (i.alt && k === 'arrowright') run(() => cur()?.navigationHistory.goForward());
  else if (i.control && k === 'tab') run(() => {
    const n = tabs.length, j = tabs.findIndex(t => t.id === active);
    switchTab(tabs[(j + (i.shift ? n - 1 : 1)) % n].id);
  });
}

/* ---------- Bookmarks, ad blocker, downloads ---------- */
function toggleBookmark() {
  const wc = cur(); if (!wc || internal(wc.getURL())) return;
  const u = wc.getURL(), b = bookmarks.get(), i = b.findIndex(x => x.url === u);
  if (i >= 0) b.splice(i, 1); else b.unshift({ title: wc.getTitle(), url: u, time: Date.now() });
  bookmarks.save(); push();
}

// The ad blocker's helper channels are shared by all sessions, so clear them before another profile session registers them
function blockIn(ses) {
  if (!blocker || blocker.isBlockingEnabled(ses)) return;
  ipcMain.removeHandler('@ghostery/adblocker/inject-cosmetic-filters');
  ipcMain.removeHandler('@ghostery/adblocker/is-mutation-observer-enabled');
  blocker.enableBlockingInSession(ses);
}
function unblockIn(ses) { if (blocker?.isBlockingEnabled(ses)) blocker.disableBlockingInSession(ses); }

async function setupAdblock() {
  const cache = { path: path.join(app.getPath('userData'), 'adblock.bin'),
    read: fs.promises.readFile, write: fs.promises.writeFile };
  blocker = await ElectronBlocker.fromPrebuiltFull(fetch, cache);
  // YouTube's player breaks easily when ad scripts are injected, so by default the blocker skips YouTube (Settings can turn it on)
  const YT_HOST = /(^|\.)(youtube\.com|youtu\.be|googlevideo\.com|ytimg\.com|ggpht\.com|youtube-nocookie\.com)$/;
  const host = u => { try { return new URL(u).hostname; } catch { return ''; } };
  const ytSkip = u => !settings.get().ytAds && YT_HOST.test(host(u || ''));
  // sign-in pages need their bot checks (captchas) to load; X's own login also broke with the blocker on, so the blocker leaves them alone
  const SAFE_HOST = /(^|\.)(arkoselabs\.com|funcaptcha\.com|hcaptcha\.com|recaptcha\.net|challenges\.cloudflare\.com|x\.com|twitter\.com|twimg\.com)$/;
  const safeUrl = u => SAFE_HOST.test(host(u || '')) || /(google\.com|gstatic\.com)\/recaptcha\//.test(u || '');
  const skipAll = u => ytSkip(u) || safeUrl(u);
  const pageUrl = d => { try { return d.webContents?.getURL() || ''; } catch { return ''; } };
  const cos = blocker.onInjectCosmeticFilters.bind(blocker);
  blocker.onInjectCosmeticFilters = (e, url, msg) => skipAll(url) ? undefined : cos(e, url, msg);
  const bef = blocker.onBeforeRequest.bind(blocker);
  blocker.onBeforeRequest = (d, cb) => (skipAll(d.url) || skipAll(d.referrer) || skipAll(pageUrl(d))) ? cb({}) : bef(d, cb);
  blocker.on('request-blocked', () => { blocked++; clearTimeout(pt); pt = setTimeout(push, 500); });
  if (adblock) for (const id of ready) blockIn(sesOf(id));
}

function toggleAdblock() {
  adblock = !adblock;
  settings.get().adblock = adblock; settings.save();
  for (const id of ready) adblock ? blockIn(sesOf(id)) : unblockIn(sesOf(id));
  cur()?.reload(); push();
}

const RISKY = /\.(exe|msi|bat|cmd|com|scr|ps1|vbs|vbe|js|jse|wsf|jar|dll|lnk|hta|reg)$/i;
function uniquePath(name) {
  const dir = app.getPath('downloads'), { name: n, ext } = path.parse(name);
  let p = path.join(dir, name), i = 1;
  while (fs.existsSync(p)) p = path.join(dir, `${n} (${i++})${ext}`);
  return p;
}

function onDownload(_, item) {
  const p = uniquePath(item.getFilename());
  item.setSavePath(p);
  if (RISKY.test(p)) {
    let host = ''; try { host = new URL(item.getURL()).hostname; } catch {}
    dialog.showMessageBox(win, { type: 'warning', buttons: ['Cancel download', 'Keep file'], defaultId: 0, cancelId: 0,
      message: `This file type can harm your computer:\n${path.basename(p)}`,
      detail: `Downloaded from ${host || 'an unknown site'}. Only keep it if you trust this site.` })
      .then(r => { if (r.response !== 1) { item.cancel(); fs.unlink(p, () => {}); } });
  }
  const d = { id: 'd' + Date.now() + Math.random().toString(36).slice(2, 6), kind: 'file', name: path.basename(p), path: p, received: 0, total: item.getTotalBytes(), state: 'progressing', item, cancel: () => item.cancel() };
  downloads.unshift(d); downloads.length = Math.min(downloads.length, 60);
  item.on('updated', () => { d.received = item.getReceivedBytes(); d.total = item.getTotalBytes(); dlChanged(); });
  item.once('done', (_, st) => { d.state = st; dlFinished(d); });
  dlChanged();
}

/* ---------- Three-dot menu ---------- */
function showMenu({ x, y }) {
  const wc = cur();
  Menu.buildFromTemplate([
    { label: 'New tab', click: () => newTab() },
    { type: 'separator' },
    { label: `Ad blocker  (${blocked} blocked)`, type: 'checkbox', checked: adblock, click: toggleAdblock },
    { type: 'separator' },
    { label: 'Downloads', click: () => openInternal('downloads') },
    { label: 'History', click: () => openInternal('history') },
    { label: 'Bookmarks', click: () => openInternal('bookmarks') },
    { label: 'Extensions', click: () => openInternal('extensions') },
    { label: 'Settings', click: () => openInternal('settings') },
    { type: 'separator' },
    { label: 'Zoom in', click: () => zoom(0.5) },
    { label: 'Zoom out', click: () => zoom(-0.5) },
    { label: 'Reset zoom', click: () => zoom(0) },
    { label: 'Print…', click: () => wc?.print() },
    { type: 'separator' },
    { label: 'Theme', submenu: ['dark', 'light', 'system'].map(t => ({ label: t[0].toUpperCase() + t.slice(1),
      type: 'radio', checked: theme() === t, click: () => setTheme(t) })) },
    { label: 'Clear browsing data…', click: clearData },
    { label: 'Developer tools', click: () => wc?.toggleDevTools() },
    { type: 'separator' },
    { label: 'Exit', click: () => app.quit() }
  ]).popup({ window: win, x: Math.round(x), y: Math.round(y) });
}

async function clearData() {
  const pid = tab()?.profile || 'default', name = profiles().find(p => p.id === pid)?.name || '';
  const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Clear data', 'Cancel'], defaultId: 1,
    message: `Clear history, cookies and cache for "${name}"?` });
  if (r.response !== 0) return;
  const h = hist(pid); h.get().length = 0; h.save(); const sr = searchOf(pid); sr.get().length = 0; sr.save();
  await sesOf(pid).clearStorageData(); await sesOf(pid).clearCache();
}

function profileMenu({ x, y }) {
  const cp = tab()?.profile || 'default';
  Menu.buildFromTemplate([
    { label: 'Open a new tab in:', enabled: false },
    ...profiles().map(p => ({ label: p.name, type: 'radio', checked: p.id === cp, click: () => newTab(NEWTAB, { profile: p.id }) })),
    { type: 'separator' },
    { label: 'Add Gmail account…', click: () => addGmailFlow(tab()) },
    { label: 'New profile…', click: () => addDialog('profile') },
    { label: 'Open Gmail', click: () => newTab('https://mail.google.com') },
    { label: 'Google Account', click: () => newTab('https://myaccount.google.com') },
    { type: 'separator' },
    { label: 'Manage profiles…', click: () => openInternal('settings') }
  ]).popup({ window: win, x: Math.round(x), y: Math.round(y) });
}

/* ---------- Sessions, site permissions ---------- */
const ready = new Set();
function ensureSession(id) { // every profile has its own session (cookies, logins, cache) with the same protections
  const ses = sesOf(id);
  if (!ready.has(id)) {
    ready.add(id);
    ses.setPermissionRequestHandler(onPermissionRequest);
    ses.setPermissionCheckHandler(onPermissionCheck);
    ses.on('will-download', onDownload);
    ses.setUserAgent(UA);
    ses.webRequest.onBeforeSendHeaders({ urls: ['https://accounts.google.com/*', 'https://accounts.youtube.com/*'] }, (d, cb) => {
      const h = d.requestHeaders;
      h['User-Agent'] = FF_UA;
      for (const k of Object.keys(h)) if (/^sec-ch-ua/i.test(k)) delete h[k];
      cb({ requestHeaders: h });
    });
    if (adblock) blockIn(ses);
  }
  return ses;
}

const ALWAYS = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'speaker-selection', 'mediaKeySystem']);
const ASK = { media: d => { const m = d.mediaTypes || []; return 'use your ' + (m.includes('video') && m.includes('audio') ? 'camera and microphone' : m.includes('video') ? 'camera' : 'microphone'); },
  geolocation: () => 'know your location', notifications: () => 'show notifications', 'clipboard-read': () => 'read your clipboard', midi: () => 'use your MIDI devices' };
const perms = () => (settings.get().perms ||= {});
const originOf = u => { try { return new URL(u).origin; } catch { return ''; } };
let permQueue = Promise.resolve();

function onPermissionCheck(wc, perm, origin) {
  if (ALWAYS.has(perm)) return true;
  return perm in ASK && perms()[originOf(origin) || origin]?.[perm] === 'allow';
}

function onPermissionRequest(wc, perm, cb, details = {}) {
  if (ALWAYS.has(perm)) return cb(true);
  const origin = originOf(details.requestingUrl || wc.getURL());
  if (!(perm in ASK) || !/^https?:/.test(origin)) return cb(false);
  const saved = perms()[origin]?.[perm];
  if (saved) return cb(saved === 'allow');
  permQueue = permQueue.then(async () => { // one prompt at a time
    const again = perms()[origin]?.[perm];
    if (again) return cb(again === 'allow');
    const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Allow', 'Block'], defaultId: 1, cancelId: 1,
      message: `${new URL(origin).host} wants to ${ASK[perm](details)}`,
      detail: 'You can change this later in Settings → Site permissions.',
      checkboxLabel: 'Remember my choice for this site', checkboxChecked: true });
    const ok = r.response === 0;
    if (r.checkboxChecked) { (perms()[origin] ||= {})[perm] = ok ? 'allow' : 'block'; settings.save(); }
    cb(ok);
  }).catch(() => cb(false));
}

async function confirmInstall(d) { // asked before any Chrome Web Store extension is installed
  const list = [...(d.manifest.permissions || []), ...(d.manifest.host_permissions || [])];
  const broad = list.some(p => /<all_urls>|\*:\/\/\*\/\*|https?:\/\/\*\/\*/.test(p));
  const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Cancel', 'Install extension'], defaultId: 0, cancelId: 0,
    message: `Install "${d.localizedName}"?`,
    detail: (broad ? 'This extension can read and change the data on every website you visit, including your email.\n\n' : '') +
      (list.length ? 'Permissions: ' + list.slice(0, 12).join(', ') + (list.length > 12 ? ', …' : '') : 'It asks for no special permissions.') +
      '\n\nOnly install extensions you trust.' });
  return { action: r.response === 1 ? 'allow' : 'deny' };
}

/* ---------- Profiles + "add a Gmail" flow ---------- */
let pendingGmail = false;
function addProfile(name) {
  name = String(name).trim().slice(0, 30); if (!name) return null;
  const p = { id: 'p' + Date.now(), name, color: PCOL[(profiles().length - 1) % PCOL.length] };
  profiles().push(p); settings.save(); push();
  return p;
}

async function profileDelete(id) {
  if (id === 'default' || !profiles().some(p => p.id === id)) return;
  if (tabs.every(t => t.profile === id)) newTab(NEWTAB, { profile: 'default' });
  tabs.filter(t => t.profile === id).forEach(t => closeTab(t.id));
  const ses = sesOf(id);
  await ses.clearStorageData(); await ses.clearCache();
  settings.get().profiles = profiles().filter(p => p.id !== id); settings.save();
  ready.delete(id); push();
}

async function hasGoogleLogin(pid) {
  const c = await sesOf(pid).cookies.get({ domain: 'google.com' });
  return c.some(x => /^(SID|__Secure-1PSID|SAPISID)$/.test(x.name));
}

// Like Chrome: when another Google account is added, offer a separate profile for it
async function addGmailFlow(t, url = GOOGLE_LOGIN, inPlace = false) {
  const pid = t?.profile || 'default';
  const go = () => { if (inPlace && t) { t.allowAdd = true; t.view.webContents.loadURL(url); } else newTab(url, { profile: pid }); };
  if (!(await hasGoogleLogin(pid))) return go();
  const name = profiles().find(p => p.id === pid)?.name || 'this profile';
  const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Create a new profile', `Use "${name}"`, 'Cancel'], defaultId: 0, cancelId: 2,
    message: 'Add this Gmail in a separate profile?',
    detail: `You are already signed in to a Google account in "${name}". A separate profile keeps this Gmail's logins, cookies and history apart, like Chrome profiles.` });
  if (r.response === 0) { pendingGmail = true; addDialog('profile'); } else if (r.response === 1) go();
}

/* ---------- Closing: choose what to delete; old-build warning ---------- */
let exitOk = false, exitDlg = null;
async function wipe(o = {}) {
  for (const p of profiles()) {
    const ses = sesOf(p.id);
    if (o.cookies) await ses.clearStorageData();
    if (o.cache) await ses.clearCache();
    if (o.history) { const h = hist(p.id); h.get().length = 0; h.save(); const sr = searchOf(p.id); sr.get().length = 0; sr.save(); }
  }
}
async function flushAll() { for (const p of profiles()) { try { const ses = sesOf(p.id); await ses.cookies.flushStore(); ses.flushStorageData(); } catch {} } }
async function finishExit(o) { try { await wipe(o); } catch {} await flushAll(); exitOk = true; app.quit(); }
function askExit() {
  if (exitDlg && !exitDlg.isDestroyed()) return exitDlg.focus();
  exitDlg = new BrowserWindow({ parent: win, modal: true, width: 480, height: 430, resizable: false, minimizable: false, maximizable: false,
    title: 'Close Quark', icon: ICON, backgroundColor: tbColors().color, webPreferences: { preload: PRELOAD } });
  exitDlg.setMenu(null);
  exitDlg.on('closed', () => { exitDlg = null; if (!exitOk && !tabs.length && win && !win.isDestroyed()) newTab(); });
  exitDlg.loadFile('exit.html');
}
function staleWarning() {
  const today = new Date().toDateString();
  if (ageDays() < 60 || settings.get().staleShown === today) return;
  settings.get().staleShown = today; settings.save();
  dialog.showMessageBox(win, { type: 'warning', buttons: ['OK'], message: 'This Quark version is getting old',
    detail: `It was built ${ageDays()} days ago. Browser engines get security fixes every few weeks, so please ask for a newer version.` });
}

/* ---------- Updates (GitHub Releases) ---------- */
let upd, updBusy = false, updManual = false;
function getUpdater() { // only in the installed Windows app
  if (upd !== undefined) return upd;
  upd = null;
  if (!app.isPackaged || process.platform !== 'win32') return upd;
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('update-available', async info => {
      updBusy = false;
      const r = await dialog.showMessageBox(win, { type: 'info', buttons: ['Download now', 'Later'], defaultId: 0, cancelId: 1,
        message: `Quark ${info.version} is available`, detail: 'New versions carry the latest browser-engine security fixes. Download it now? You can keep browsing meanwhile.' });
      if (r.response === 0) { updBusy = true; autoUpdater.downloadUpdate().catch(() => { updBusy = false; }); }
    });
    autoUpdater.on('update-not-available', () => { updBusy = false; if (updManual) dialog.showMessageBox(win, { type: 'info', message: 'Quark is up to date.' }); });
    autoUpdater.on('update-downloaded', async info => {
      updBusy = false;
      const r = await dialog.showMessageBox(win, { type: 'info', buttons: ['Restart and update', 'Later'], defaultId: 0, cancelId: 1,
        message: `Quark ${info.version} is ready to install`, detail: 'Quark will close and reopen with the new version. Your profiles and logins stay.' });
      if (r.response === 0) { exitOk = true; await flushAll(); autoUpdater.quitAndInstall(false, true); }
    });
    autoUpdater.on('error', e => { updBusy = false; if (updManual) dialog.showMessageBox(win, { type: 'warning', message: 'Could not check for updates', detail: String(e.message || e).slice(0, 300) }); });
    upd = autoUpdater;
  } catch (e) { console.error('Updater:', e.message); }
  return upd;
}
function checkUpdates(manual) {
  const u = getUpdater();
  if (!u) { if (manual) dialog.showMessageBox(win, { type: 'info', message: 'Updates work in the installed version of Quark.' }); return; }
  if (updBusy) return;
  updManual = manual; updBusy = true;
  u.checkForUpdates().catch(() => { updBusy = false; });
}

/* ---------- Profile card (like Chrome's profile bubble) ---------- */
const acctCache = {};
const EMAIL_RE = /^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/;
const seenList = pid => (settings.get().seen?.[pid] || []).map(e => ({ name: '', email: e, photo: '' }));

function parseAccounts(txt) { // Google's account list: arrays that start with "gaia.l.a" = [.., name, email, photo, ..]
  const out = [];
  const walk = a => {
    if (!Array.isArray(a)) return;
    if (a[0] === 'gaia.l.a' && typeof a[3] === 'string' && EMAIL_RE.test(a[3]) && !out.some(x => x.email === a[3]))
      out.push({ name: typeof a[2] === 'string' ? a[2] : '', email: a[3], photo: /^https:\/\//.test(a[4] || '') ? a[4] : '' });
    a.forEach(walk);
  };
  try { walk(JSON.parse(txt.slice(txt.indexOf('[')))); } catch {}
  return out;
}

async function fetchAccounts(pid) {
  const ses = ensureSession(pid), url = 'https://accounts.google.com/ListAccounts?gpsia=1&source=ChromiumBrowser&json=standard';
  for (const method of ['GET', 'POST']) {
    try {
      const r = await ses.fetch(url, { method, body: method === 'POST' ? '' : undefined, signal: AbortSignal.timeout(7000) });
      if (!r.ok) continue;
      const list = parseAccounts(await r.text());
      if (list.length) return list;
    } catch {}
  }
  return [];
}

async function accountsOf(pid, fresh) {
  const c = acctCache[pid];
  if (c && !fresh && Date.now() - c.t < 120000) return c.list;
  let list = [];
  if (await hasGoogleLogin(pid)) {
    list = await fetchAccounts(pid);
    if (!list.length) list = seenList(pid);
  }
  acctCache[pid] = { t: Date.now(), list };
  return list;
}

async function cardData(fresh) {
  const cur = tab()?.profile || 'default';
  const rows = await Promise.all(profiles().map(async p => {
    const accounts = fresh ? await accountsOf(p.id, true) : (acctCache[p.id]?.list || seenList(p.id));
    return { ...p, accounts, signedIn: accounts.length > 0 || (fresh && await hasGoogleLogin(p.id)) };
  }));
  return { current: cur, profiles: rows };
}

let pcard = null, pcardClosed = 0;
function showProfileCard({ x, y }) {
  if (pcard && !pcard.isDestroyed()) { pcard.close(); return; }
  if (Date.now() - pcardClosed < 300) return; // that click is the one that just closed the card
  const cb = win.getContentBounds(), W = 340;
  pcard = new BrowserWindow({ parent: win, x: Math.max(cb.x, Math.round(cb.x + x - W)), y: Math.round(cb.y + y + 4), width: W, height: 420,
    frame: false, resizable: false, movable: false, minimizable: false, maximizable: false, skipTaskbar: true, show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#252b3a' : '#ffffff',
    webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  pcard.setMenu(null);
  pcard.once('ready-to-show', () => pcard && pcard.show());
  pcard.on('blur', () => { if (pcard && !pcard.isDestroyed()) pcard.close(); });
  pcard.on('closed', () => { pcardClosed = Date.now(); pcard = null; });
  pcard.loadFile('profile.html');
}

/* ---------- YouTube downloader (helper tools are fetched on first use, not bundled) ---------- */
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const EXE = process.platform === 'win32' ? '.exe' : '';
const testMode = () => !app.isPackaged;
const toolsDir = () => (testMode() && process.env.SH_TOOLSDIR) || path.join(app.getPath('userData'), 'components');
const TOOL_FILE = { ytdlp: 'yt-dlp', deno: 'deno', ffmpeg: 'ffmpeg', mpv: 'mpv', '7zr': '7zr', scrcpy: 'scrcpy/scrcpy', adb: 'scrcpy/adb' };
const toolPath = n => (testMode() && process.env['SH_' + n.toUpperCase()]) || path.join(toolsDir(), TOOL_FILE[n] + EXE);
const TOOL_INFO = { ytdlp: { name: 'yt-dlp (video fetcher)', mb: 24 }, deno: { name: 'Deno (runs YouTube\'s scripts)', mb: 43 }, ffmpeg: { name: 'FFmpeg (joins video + audio, makes MP3)', mb: 115 } };
const toolsMissing = () => Object.keys(TOOL_INFO).filter(n => !fs.existsSync(toolPath(n)));
const procEnv = () => ({ ...process.env, PATH: toolsDir() + path.delimiter + (process.env.PATH || ''), PYTHONIOENCODING: 'utf-8' });
const ffLoc = () => (testMode() && process.env.SH_FFMPEG) || toolsDir();

async function downloadTo(url, dest, onProgress) {
  const r = await fetch(url, { signal: AbortSignal.timeout(1800000) });
  if (!r.ok) throw new Error(`Download failed (${r.status})`);
  const total = +r.headers.get('content-length') || 0;
  let got = 0, last = 0;
  const out = fs.createWriteStream(dest), reader = r.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!out.write(value)) await new Promise(res => out.once('drain', res));
    got += value.length;
    if (Date.now() - last > 300) { last = Date.now(); onProgress?.(got, total); }
  }
  await new Promise((res, rej) => out.end(err => err ? rej(err) : res()));
  onProgress?.(got, total || got);
}
const sha256 = f => new Promise((res, rej) => { const h = crypto.createHash('sha256'); fs.createReadStream(f).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej); });
const getText = async u => { const r = await fetch(u, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); };
const unzip = (zip, dest) => new Promise((res, rej) => execFile(process.platform === 'win32' ? 'tar' : 'unzip',
  process.platform === 'win32' ? ['-xf', zip, '-C', dest] : ['-o', '-q', zip, '-d', dest], { windowsHide: true, maxBuffer: 1 << 24 }, err => err ? rej(err) : res()));
function findFile(dir, name) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const r = findFile(p, name); if (r) return r; } else if (e.name.toLowerCase() === name) return p;
  }
  return null;
}

async function findFfmpegAsset() {
  try { // the release page lists every file with its SHA-256, so no rate-limited API is needed
    const r = await fetch('https://github.com/GyanD/codexffmpeg/releases/latest', { signal: AbortSignal.timeout(30000) });
    const tag = r.url.split('/tag/')[1];
    const html = await getText('https://github.com/GyanD/codexffmpeg/releases/expanded_assets/' + tag);
    for (const block of html.split(/<li\b/)) {
      const m = block.match(/href="([^"]*essentials_build\.zip)"/), d = block.match(/sha256:([a-f0-9]{64})/);
      if (m && d) return { url: 'https://github.com' + m[1], sha: d[1] };
    }
  } catch {}
  const rel = JSON.parse(await getText('https://api.github.com/repos/GyanD/codexffmpeg/releases/latest'));
  const a = (rel.assets || []).find(x => /essentials_build\.zip$/.test(x.name));
  if (!a) throw new Error('Could not find the FFmpeg download');
  return { url: a.browser_download_url, sha: (a.digest || '').replace('sha256:', '') };
}

// Every file is checked against the publisher's SHA-256 before it is kept
async function installTool(name, report, plat = process.platform) {
  const dir = toolsDir(), ext = plat === 'win32' ? '.exe' : '', tmp = path.join(dir, name + '.part');
  fs.mkdirSync(dir, { recursive: true });
  const verify = async want => { if (!want || (await sha256(tmp)) !== want.toLowerCase()) { fs.rmSync(tmp, { force: true }); throw new Error(`${name} failed the safety check, so it was not installed`); } };
  if (name === 'ytdlp') {
    const asset = plat === 'win32' ? 'yt-dlp.exe' : 'yt-dlp_linux', base = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';
    const want = (await getText(base + 'SHA2-256SUMS')).split('\n').map(l => l.trim().split(/\s+/)).find(p => (p[1] || '').replace('*', '') === asset)?.[0];
    await downloadTo(base + asset, tmp, report); await verify(want);
    fs.renameSync(tmp, path.join(dir, 'yt-dlp' + ext)); if (plat !== 'win32') fs.chmodSync(path.join(dir, 'yt-dlp'), 0o755);
    return;
  }
  const work = path.join(dir, 'unpack-' + name);
  fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work, { recursive: true });
  if (name === 'deno') {
    const f = 'deno-x86_64-pc-windows-msvc.zip', base = 'https://github.com/denoland/deno/releases/latest/download/';
    const want = ((await getText(base + f + '.sha256sum')).match(/[A-Fa-f0-9]{64}/) || [])[0];
    await downloadTo(base + f, tmp, report); await verify(want);
    await unzip(tmp, work);
    fs.copyFileSync(findFile(work, 'deno.exe'), path.join(dir, 'deno' + ext));
  } else if (name === 'ffmpeg') {
    const a = await findFfmpegAsset();
    await downloadTo(a.url, tmp, report); await verify(a.sha);
    await unzip(tmp, work);
    for (const n of ['ffmpeg.exe', 'ffprobe.exe']) { const p = findFile(work, n); if (p) fs.copyFileSync(p, path.join(dir, n)); }
  }
  fs.rmSync(tmp, { force: true }); fs.rmSync(work, { recursive: true, force: true });
}

function runYt(args, { timeout = 120000, onLine, onProc } = {}) {
  return new Promise(res => {
    const p = spawn(toolPath('ytdlp'), args, { env: procEnv(), windowsHide: true });
    onProc?.(p);
    let out = '', err = '', buf = '';
    const timer = setTimeout(() => p.kill(), timeout);
    p.stdout.on('data', d => {
      if (!onLine) { out += d; return; }
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i).trim()); buf = buf.slice(i + 1); }
    });
    p.stderr.on('data', d => { err += d; });
    p.on('error', e => { clearTimeout(timer); res({ code: -1, out, err: String(e) }); });
    p.on('close', code => { clearTimeout(timer); res({ code, out, err }); });
  });
}
const friendlyErr = e => ((String(e).split('\n').filter(l => /ERROR/.test(l)).pop() || String(e).slice(-200)).replace(/^ERROR:\s*(\[[^\]]+\]\s*)?/, '').trim() || 'Something went wrong');

function canonYt(u) {
  try {
    const x = new URL(u), h = x.hostname.replace(/^(www|m)\./, '');
    let id = '';
    if (h === 'youtube.com') id = x.pathname === '/watch' ? x.searchParams.get('v') : (x.pathname.match(/^\/shorts\/([\w-]{11})/) || [])[1];
    else if (h === 'youtu.be') id = x.pathname.slice(1, 12);
    return /^[\w-]{11}$/.test(id || '') ? 'https://www.youtube.com/watch?v=' + id : null;
  } catch { return null; }
}

function buildOptions(info) {
  const fm = info.formats || [];
  const hasV = f => f.vcodec && f.vcodec !== 'none', hasA = f => f.acodec && f.acodec !== 'none';
  const size = f => !f ? 0 : (f.filesize || f.filesize_approx || ((f.tbr || f.vbr || f.abr) && info.duration ? Math.round((f.tbr || f.vbr || f.abr) * 125 * info.duration) : 0));
  const top = (list, key) => list.slice().sort((a, b) => (b[key] || b.tbr || 0) - (a[key] || a.tbr || 0))[0];
  const audios = fm.filter(f => hasA(f) && !hasV(f));
  const byLang = new Map();
  for (const f of audios) { const k = f.language || 'und'; if (!byLang.has(k)) byLang.set(k, []); byLang.get(k).push(f); }
  let dn = null; try { dn = new Intl.DisplayNames(['en'], { type: 'language' }); } catch {}
  const langs = [...byLang.entries()].map(([code, list]) => {
    const note = list.map(f => f.format_note || '').join(' ');
    const orig = /original/i.test(note), dub = /dub/i.test(note);
    let name = 'Default'; if (code !== 'und') { try { name = dn?.of(code) || code; } catch { name = code; } }
    return { code, label: name + (orig ? ' (original)' : dub ? ' (auto-dubbed)' : ''), pref: orig ? 2 : /default/i.test(note) ? 1 : 0, size: size(top(list, 'abr')) };
  }).sort((a, b) => b.pref - a.pref);
  const bestAudioSize = langs[0]?.size || 0;
  const vids = fm.filter(f => hasV(f) && f.height);
  const video = [...new Set(vids.map(f => f.height))].sort((a, b) => b - a).map(h => {
    const v = top(vids.filter(f => f.height === h), 'tbr');
    return { height: h, label: h + 'p' + (v.fps > 30 ? Math.round(v.fps) : ''), size: size(v) ? size(v) + (hasA(v) ? 0 : bestAudioSize) : 0 };
  });
  const m4a = top(audios.filter(f => f.ext === 'm4a'), 'abr') || top(audios, 'abr');
  const audio = { mp3: info.duration ? Math.round(info.duration * 245000 / 8) : 0, m4a: size(m4a) };
  return { audio, id: info.id, title: info.title || '', uploader: info.uploader || info.channel || '', duration: info.duration || 0, thumb: /^https:/.test(info.thumbnail || '') ? info.thumbnail : '', video, langs };
}

const ytJobs = new Map();
let ytWin = null;
const sendYt = m => { if (ytWin && !ytWin.isDestroyed()) ytWin.webContents.send('msg', m); };

function openYtPanel(url) {
  const cb = win.getContentBounds(), W = 430, H = 580;
  const hash = encodeURIComponent(url);
  if (ytWin && !ytWin.isDestroyed()) { ytWin.loadFile('ytdl.html', { hash }); ytWin.show(); ytWin.focus(); return; }
  ytWin = new BrowserWindow({ parent: win, x: Math.max(cb.x, cb.x + cb.width - W - 18), y: cb.y + 100, width: W, height: H, frame: false, resizable: false,
    minimizable: false, maximizable: false, skipTaskbar: true, show: false, title: 'Download',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#252b3a' : '#ffffff',
    webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  ytWin.setMenu(null);
  ytWin.once('ready-to-show', () => ytWin && ytWin.show());
  ytWin.on('closed', () => { ytWin = null; });
  ytWin.loadFile('ytdl.html', { hash });
}

ipcMain.on('ytdl:open', e => { // sent by the floating Download button, only from a YouTube video page's top frame
  const f = e.senderFrame;
  if (!f || f !== e.sender.mainFrame || !/^https:\/\/(www\.|m\.)?youtube\.com\//.test(f.url)) return;
  const u = canonYt(f.url);
  if (u) openYtPanel(u);
});

async function ytInfo(url) {
  const u = (testMode() && process.env.SH_YT_OVERRIDE) || canonYt(url);
  if (!u) return { error: 'This is not a YouTube video page.' };
  if (toolsMissing().length) return { error: 'tools' };
  if (!testMode()) { // keep yt-dlp fresh: YouTube changes often
    const f = toolPath('ytdlp');
    if (Date.now() - fs.statSync(f).mtimeMs > 2 * 864e5) { await ytUpdate(); const n = new Date(); fs.utimesSync(f, n, n); }
  }
  const r = await runYt(['-J', '--no-playlist', '--no-warnings', '--no-colors', '--', u]);
  if (r.code !== 0 || !r.out) return { error: friendlyErr(r.err) };
  try { return buildOptions(JSON.parse(r.out)); } catch { return { error: 'Could not read the video details.' }; }
}
const ytUpdate = () => new Promise(res => execFile(toolPath('ytdlp'), ['-U', '--no-colors'], { env: procEnv(), windowsHide: true, timeout: 90000 },
  (err, out) => res({ message: String(out || '').trim().split('\n').pop() || (err ? 'Update failed' : 'Done') })));

function ytStart(o) {
  const url = (testMode() && process.env.SH_YT_OVERRIDE) || canonYt(o.url);
  const mode = ['video', 'mp3', 'm4a'].includes(o.mode) ? o.mode : null, height = Math.round(+o.height) || 0;
  const lang = /^[A-Za-z0-9-]{2,12}$/.test(o.lang || '') && o.lang !== 'und' ? o.lang : '';
  if (!url || !mode || (mode === 'video' && !(height > 0 && height < 10000))) return { error: 'Invalid choice' };
  const ba = lang ? `ba[language=${lang}]` : 'ba';
  const tag = lang && o.tagLang ? ` [${lang}]` : '';
  const out = path.join(app.getPath('downloads'), `%(title).120B [%(id)s]${tag}.%(ext)s`);
  const args = ['--no-playlist', '--no-warnings', '--no-mtime', '--windows-filenames', '--no-colors', '--newline', '--progress',
    '--progress-template', 'download:Q|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress._speed_str)s|%(progress._eta_str)s',
    '--print', 'after_move:FILE|%(filepath)s', '--ffmpeg-location', ffLoc(), '-o', out];
  if (mode === 'video') args.push('-f', `bv*[height<=${height}]+${ba}/bv*[height<=${height}]+ba/b[height<=${height}]/b`, '-S', 'res,vcodec:h264,acodec:aac', '--merge-output-format', 'mp4');
  else if (mode === 'mp3') args.push('-f', `${ba}/ba/b`, '-x', '--audio-format', 'mp3', '--audio-quality', '0');
  else args.push('-f', `${ba}[ext=m4a]/${ba}/ba[ext=m4a]/ba/b`, '-x', '--audio-format', 'm4a');
  if (testMode() && process.env.SH_YT_LIMIT) args.push('--limit-rate', process.env.SH_YT_LIMIT);
  args.push('--', url);
  const id = 'j' + Date.now(), job = { id, proc: null, file: '', cancelled: false, base: 0, last: 0, lastTotal: 0, seen: 0, est: Math.max(0, Math.round(+o.size) || 0) };
  const entry = { id, kind: 'yt', name: String(o.title || 'YouTube video').slice(0, 150), path: '', received: 0, total: job.est, state: 'progressing', speed: '', eta: '', error: '', cancel: () => ytCancel(id) };
  downloads.unshift(entry); downloads.length = Math.min(downloads.length, 60);
  ytJobs.set(id, job);
  sendYt({ type: 'job', id, state: 'starting' }); dlChanged();
  runYt(args, {
    timeout: 6 * 3600 * 1000,
    onProc: p => { job.proc = p; },
    onLine: l => {
      if (l.startsWith('Q|')) {
        const [, dlb, tb, te, speed, eta] = l.split('|');
        const got = parseInt(dlb) || 0, st = parseInt(tb) || parseInt(te) || 0;
        if (!job.seen || got < job.last) { if (job.seen) job.base += job.lastTotal || job.last; job.seen++; } // a new stream (audio after video) began
        job.last = got; if (st) job.lastTotal = st;
        entry.received = job.base + got;
        entry.total = Math.max(entry.received, job.seen >= 2 && st ? job.base + st : Math.max(job.est, job.base + st));
        entry.speed = (speed || '').trim().replace(/^Unknown.*$/, ''); entry.eta = (eta || '').trim().replace(/^Unknown$/, '');
        sendYt({ type: 'job', id, state: 'downloading', pct: entry.total ? entry.received / entry.total * 100 : 0, speed: entry.speed, eta: entry.eta });
        dlChanged();
      } else if (l.startsWith('FILE|')) job.file = l.slice(5);
    }
  }).then(r => {
    ytJobs.delete(id);
    if (job.cancelled) { entry.state = 'cancelled'; sendYt({ type: 'job', id, state: 'cancelled' }); }
    else if (r.code === 0 && job.file) {
      entry.state = 'completed'; entry.path = job.file; entry.name = path.basename(job.file);
      try { entry.total = entry.received = fs.statSync(job.file).size; } catch {}
      sendYt({ type: 'job', id, state: 'done', file: job.file });
    } else { entry.state = 'interrupted'; entry.error = friendlyErr(r.err); sendYt({ type: 'job', id, state: 'error', error: entry.error }); }
    dlFinished(entry);
  });
  return { id };
}
function ytCancel(id) {
  const j = ytJobs.get(id); if (!j?.proc) return;
  j.cancelled = true;
  if (process.platform === 'win32') execFile('taskkill', ['/pid', String(j.proc.pid), '/T', '/F'], { windowsHide: true }, () => {}); else j.proc.kill('SIGTERM');
}

/* ---------- Download bubble (popup under the toolbar's download button) ---------- */
let dlUnseen = 0, dlTimer = null, dlRect = { x: 0, y: 88 }, dcard = null, dcardClosed = 0;
const dlView = d => ({ id: d.id, kind: d.kind, name: d.name, state: d.state, received: d.received, total: d.total, speed: d.speed || '', eta: d.eta || '', error: d.error || '' });
function dlChanged() { // at most every 0.4 s: update the toolbar badge and the open popup
  if (dlTimer) return;
  dlTimer = setTimeout(() => {
    dlTimer = null; push();
    if (dcard && !dcard.isDestroyed()) dcard.webContents.send('msg', { type: 'dl', list: downloads.map(dlView) });
  }, 400);
}
function dlFinished(d) {
  if (d.state === 'completed') { dlUnseen++; try { new Notification({ title: 'Download complete', body: d.name }).show(); } catch {} }
  dlChanged(); push();
}
function showDlCard({ x, y } = dlRect) {
  if (dcard && !dcard.isDestroyed()) { dcard.close(); return; }
  if (Date.now() - dcardClosed < 300) return; // that click is the one that just closed it
  dlUnseen = 0; push();
  const cb = win.getContentBounds(), W = 410;
  dcard = new BrowserWindow({ parent: win, x: Math.max(cb.x, Math.round(cb.x + x - W)), y: Math.round(cb.y + y + 4), width: W, height: 220,
    frame: false, resizable: false, movable: false, minimizable: false, maximizable: false, skipTaskbar: true, show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#252b3a' : '#ffffff',
    webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  dcard.setMenu(null);
  dcard.once('ready-to-show', () => dcard && dcard.show());
  dcard.on('blur', () => { if (dcard && !dcard.isDestroyed()) dcard.close(); });
  dcard.on('closed', () => { dcardClosed = Date.now(); dcard = null; });
  dcard.loadFile('dl.html');
}

/* ---------- Live TV (mpv plays inside the browser) ---------- */
const os = require('os'), net = require('net');
const LIVE_URL = page('livetv.html');
const LIVE_OK = /^(https?|rtmps?|rtsp|udp|srt):\/\//i;
const liveCfg = () => (settings.get().live ||= { sources: [], favs: [], separate: false, volume: 100 });
const liveDir = () => { const d = path.join(app.getPath('userData'), 'live'); fs.mkdirSync(d, { recursive: true }); return d; };
const liveCache = {};
const live = { proc: null, sock: null, buf: '', host: null, tabId: 0, rect: null, fs: false, reqId: 0, pend: new Map(), autoPaused: false, timer: null,
  st: { name: '', playing: false, paused: false, buffering: false, mute: false, volume: 100, error: '', vw: 0, vh: 0, vf: '', hw: '' } };
const hash10 = s => crypto.createHash('md5').update(s).digest('hex').slice(0, 10);
const getTextUA = async (u, ms = 30000) => { const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error('HTTP ' + r.status); const t = await r.text(); if (t.length > 80e6) throw new Error('That list is too large'); return t; };

function parseM3U(text) { // channels from an IPTV playlist (#EXTINF ... then the stream link)
  const out = []; let cur = null;
  for (let line of text.split(/\r?\n/)) {
    line = line.trim(); if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const a = {}; line.replace(/([\w-]+)="([^"]*)"/g, (_, k, v) => (a[k.toLowerCase()] = v));
      cur = { n: line.slice(line.lastIndexOf(',') + 1).trim() || a['tvg-name'] || 'Channel', g: a['group-title'] || '', l: /^https?:\/\//.test(a['tvg-logo'] || '') ? a['tvg-logo'] : '', ua: '', ref: '' };
    } else if (line.startsWith('#EXTVLCOPT:') && cur) {
      const m = /^#EXTVLCOPT:http-(user-agent|referrer|referer)=(.*)$/i.exec(line);
      if (m) { if (/user/i.test(m[1])) cur.ua = m[2]; else cur.ref = m[2]; }
    } else if (line[0] !== '#' && cur) {
      let u = line; const bar = u.indexOf('|');
      if (bar > 0 && /^https?:/i.test(u)) { // Kodi style: link|User-Agent=..&Referer=..
        for (const p of u.slice(bar + 1).split('&')) { const [k, ...v] = p.split('='), val = decodeURIComponent(v.join('=')); if (/^user-agent$/i.test(k)) cur.ua = val; else if (/^referer$/i.test(k)) cur.ref = val; }
        u = u.slice(0, bar);
      }
      if (LIVE_OK.test(u)) out.push({ ...cur, k: hash10(u + out.length), u });
      cur = null;
    }
  }
  return out;
}

const stBase = u => u.replace(/\/manifest\.json(\?.*)?$/i, '');
async function stremioChannels(src) { // Stremio add-on: channels come from its catalogs
  const man = JSON.parse(await getTextUA(src.url)), base = stBase(src.url), out = [], seen = new Set();
  for (const cat of (man.catalogs || []).slice(0, 12)) {
    const req = (cat.extra || []).filter(e => e.isRequired);
    let extra = '';
    if (req.length) { if (req.every(e => Array.isArray(e.options) && e.options.length)) extra = req.map(e => `${e.name}=${encodeURIComponent(e.options[0])}`).join('&'); else continue; }
    for (let skip = 0, pg = 0; pg < 5; pg++) {
      const ex = [extra, skip ? 'skip=' + skip : ''].filter(Boolean).join('&');
      let j; try { j = JSON.parse(await getTextUA(`${base}/catalog/${cat.type}/${cat.id}${ex ? '/' + ex : ''}.json`)); } catch { break; }
      const metas = j.metas || []; if (!metas.length) break;
      for (const m of metas) {
        const k = hash10(`${cat.type}|${m.id}`); if (seen.has(k)) continue; seen.add(k);
        const pic = m.logo || m.poster || '';
        out.push({ k, n: String(m.name || m.id), g: cat.name || cat.type, l: /^https:\/\//.test(pic) ? pic : '', x: { type: m.type || cat.type, id: m.id } });
      }
      skip += metas.length; if (metas.length < 20) break;
    }
  }
  return out;
}
const STREAM_RANK = u => (/m3u8/i.test(u) ? 0 : /\.mpd(\?|$)/i.test(u) ? 3 : 1); // HLS first, DASH last
async function stremioStreams(src, x) { // every playable link of an event, best first
  const j = JSON.parse(await getTextUA(`${stBase(src.url)}/stream/${x.type}/${encodeURIComponent(x.id)}.json`));
  const all = Array.isArray(j.streams) ? j.streams : [], ok = [];
  all.forEach((z, i) => {
    if (!LIVE_OK.test(z.url || '')) return;
    const rq = (z.behaviorHints && z.behaviorHints.proxyHeaders && z.behaviorHints.proxyHeaders.request) || {};
    ok.push({ url: z.url, i, rank: STREAM_RANK(z.url), label: [z.name, z.title || z.description].filter(Boolean).join(' · ').replace(/\s+/g, ' ').trim().slice(0, 70) || 'Link ' + (i + 1),
      ua: rq['User-Agent'] || rq['user-agent'] || '', ref: rq.Referer || rq.referer || '',
      headers: Object.entries(rq).filter(([k]) => !/^(user-agent|referer)$/i.test(k)).map(([k, v]) => `${k}: ${v}`) });
  });
  ok.sort((a, b) => a.rank - b.rank || a.i - b.i);
  if (!ok.length) {
    const tor = all.filter(z => z.infoHash).length, ext = all.filter(z => z.externalUrl).length;
    throw new Error(!all.length ? 'No stream is available for this event yet. Live links usually appear shortly before it starts, so try again a little later or pick another event.'
      : tor && !ext ? 'This event only has torrent links, which Quark cannot play yet. Try another event.'
      : ext && !tor ? 'This event only offers links that open on a website, which Quark cannot play. Try another event.'
      : 'This event has no link that Quark can play right now. Try another event.');
  }
  return ok;
}

async function liveLoad(src, force) {
  if (liveCache[src.id] && !force) return liveCache[src.id];
  const f = path.join(liveDir(), src.id + '.json');
  if (!force) { try { if (Date.now() - fs.statSync(f).mtimeMs < 12 * 3600e3) return (liveCache[src.id] = JSON.parse(fs.readFileSync(f, 'utf8'))); } catch {} }
  let list;
  try {
    if (src.type === 'm3u') list = parseM3U(await getTextUA(src.url));
    else if (src.type === 'stremio') list = await stremioChannels(src);
    else list = [{ k: hash10(src.url), n: src.name, g: '', l: '', u: src.url }];
  } catch (e) { try { return (liveCache[src.id] = JSON.parse(fs.readFileSync(f, 'utf8'))); } catch {} throw e; }
  liveCache[src.id] = list; try { fs.writeFileSync(f, JSON.stringify(list)); } catch {}
  return list;
}

async function liveAdd(raw, name) {
  const url = String(raw || '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('Paste a link that starts with http:// or https://');
  let text = ''; try { text = await getTextUA(url, 40000); } catch (e) { text = ''; if (/\.(m3u8?|ts|mpd|flv)(\?|$)/i.test(url)) text = '#EXT-X-TARGETDURATION'; else throw new Error('Could not open that link (' + (e.message || e) + ')'); }
  let type = '';
  if (text.trim()[0] === '{') { try { const j = JSON.parse(text); if (j.resources || j.catalogs) type = 'stremio'; } catch {} }
  else if (/#EXT-X-(STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE)/.test(text)) type = 'stream';
  else if (/#EXTINF/.test(text)) type = 'm3u';
  if (!type) throw new Error('This link is not an M3U playlist, a Stremio add-on manifest or a stream');
  let nm = String(name || '').trim().slice(0, 40);
  if (!nm) { try { nm = type === 'stremio' ? JSON.parse(text).name : new URL(url).hostname; } catch { nm = 'My source'; } }
  const src = { id: 's' + Date.now().toString(36), type, name: nm || 'My source', url };
  const list = await liveLoad(src, true);
  if (!list.length) throw new Error('No playable channels were found in that source');
  liveCfg().sources.push(src); settings.save();
  return { id: src.id, name: src.name, type, count: list.length };
}

const SV_URL = (testMode() && process.env.SH_LIVE_DEFAULT_URL) || 'https://stremverse.onrender.com/manifest.json';
const LIVE_DEFAULTS = [{ name: 'StremVerse', url: SV_URL, host: new URL(SV_URL).host }];
const hostOf = u => { try { return new URL(u).host; } catch { return ''; } };
async function liveDefaults() { // make sure the built-in sources are there; a source the person removed stays removed
  const L = liveCfg(); L.dropped ||= [];
  for (const d of LIVE_DEFAULTS) {
    if (L.dropped.includes(d.host) || L.sources.some(s => hostOf(s.url) === d.host)) continue;
    try { await liveAdd(d.url, d.name); sendLt({ type: 'lt-sources' }); }
    catch (e) { try { fs.appendFileSync(path.join(app.getPath('userData'), 'error.log'), `${new Date().toISOString()} default Live TV source ${d.name}: ${e.message || e}\n`); } catch {} }
  }
}
async function liveList(srcId, q = {}) {
  const src = liveCfg().sources.find(s => s.id === srcId); if (!src) return { total: 0, all: 0, groups: [], items: [] };
  const all = await liveLoad(src), favs = new Set(liveCfg().favs), qq = String(q.q || '').trim().toLowerCase();
  const groups = [...new Set(all.map(c => c.g).filter(Boolean))].sort();
  const list = all.filter(c => (!qq || c.n.toLowerCase().includes(qq)) && (!q.group || c.g === q.group) && (!q.fav || favs.has(srcId + '|' + c.k)));
  const FEAT = [/live\s*event/i, /cricket/i, /football|soccer/i]; // the categories that are shown first (as buttons)
  const rank = g => { const i = FEAT.findIndex(re => re.test(g)); return i < 0 ? 99 : i; };
  const featured = groups.filter(g => rank(g) < 99).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const off = +q.offset || 0, lim = q.limit === 0 ? 0 : (+q.limit || 150);
  return { total: list.length, all: all.length, groups, featured, items: list.slice(off, off + lim).map(c => ({ k: c.k, n: c.n, g: c.g, l: c.l, f: favs.has(srcId + '|' + c.k) })) };
}

/* -- mpv player, drawn inside a borderless window that sits exactly over the page's video area -- */
function sendLt(m) { const t = tabs.find(x => x.id === live.tabId); if (t && !t.view.webContents.isDestroyed()) t.view.webContents.send('msg', m); }
function livePush() { if (live.timer) return; live.timer = setTimeout(() => { live.timer = null; sendLt({ type: 'lt', st: { ...live.st, fs: live.fs } }); }, 120); }

function ensureLiveHost() { // a bare native window (no web page inside it) that mpv draws into
  if (live.host && !live.host.isDestroyed()) return live.host;
  live.host = new BaseWindow({ parent: win, frame: false, show: false, skipTaskbar: true, resizable: false, movable: false, minimizable: false,
    maximizable: false, fullscreenable: false, backgroundColor: '#000000' });
  live.host.on('closed', () => { live.host = null; });
  return live.host;
}
const hwndOf = w => { const b = w.getNativeWindowHandle(); return String(b.length >= 8 ? b.readBigUInt64LE(0) : b.readUInt32LE(0)); };

function placeLive() { // keep the video window over the page's video area; hide it when that tab is not in front
  const h = live.host; if (!h || h.isDestroyed() || !win || win.isDestroyed()) return;
  const onTab = !!live.tabId && active === live.tabId && tabs.some(t => t.id === live.tabId);
  if (live.sock && !live.sock.destroyed) {
    if (!onTab && !live.autoPaused && !live.st.paused) { live.autoPaused = true; mpvSend(['set_property', 'pause', true]).catch(() => {}); }
    else if (onTab && live.autoPaused) { live.autoPaused = false; mpvSend(['set_property', 'pause', false]).catch(() => {}); }
  }
  const cb = win.getContentBounds();
  let b = null;
  if (onTab && !win.isMinimized() && !liveCfg().separate) {
    if (live.fs) b = { x: cb.x, y: cb.y, width: cb.width, height: cb.height };
    else if (live.rect && !openPanel) { const r = live.rect; b = { x: Math.round(cb.x + SIDE_W + r.x), y: Math.round(cb.y + CHROME_H + r.y), width: Math.max(1, Math.round(r.w)), height: Math.max(1, Math.round(r.h)) }; }
  }
  if (!b) { if (h.isVisible()) h.hide(); return; }
  h.setBounds(b); if (!h.isVisible()) h.showInactive();
}

function mpvSend(command) {
  return new Promise((res, rej) => {
    if (!live.sock || live.sock.destroyed) return rej(new Error('The player is not running'));
    const id = ++live.reqId; live.pend.set(id, { res, rej });
    live.sock.write(JSON.stringify({ command, request_id: id }) + '\n');
    setTimeout(() => { if (live.pend.delete(id)) rej(new Error('The player did not answer')); }, 8000);
  });
}
function mpvLine(line) {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.request_id && live.pend.has(m.request_id)) { const p = live.pend.get(m.request_id); live.pend.delete(m.request_id); if (m.error === 'success') p.res(m.data); else p.rej(new Error(m.error)); return; }
  const st = live.st;
  if (m.event === 'property-change') {
    if (m.name === 'pause') st.paused = !!m.data; else if (m.name === 'mute') st.mute = !!m.data;
    else if (m.name === 'volume') st.volume = Math.round(m.data || 0); else if (m.name === 'paused-for-cache') st.buffering = !!m.data;
    else if (m.name === 'video-params/w') st.vw = m.data || 0; else if (m.name === 'video-params/h') st.vh = m.data || 0;
    else if (m.name === 'video-format') st.vf = m.data || ''; else if (m.name === 'hwdec-current') st.hw = m.data || '';
  } else if (m.event === 'start-file') { st.playing = false; st.buffering = true; st.error = ''; st.vw = st.vh = 0; st.vf = ''; }
  else if (m.event === 'file-loaded') { clearTimeout(live.wd); st.playing = true; st.buffering = false; st.error = ''; st.note = ''; }
  else if (m.event === 'end-file') { st.playing = false; st.buffering = false; if (m.reason === 'error') { if (live.links) { liveFail(); return; } st.error = 'This stream could not be played' + (m.file_error ? ' (' + m.file_error + ')' : ''); } }
  else if (m.event === 'client-message' && m.args && m.args[0] === 'quark') { if (m.args[1] === 'fs') liveFs(!live.fs); else if (m.args[1] === 'esc' && live.fs) liveFs(false); }
  livePush();
}
function connectPipe(pipe, proc) {
  return new Promise((res, rej) => {
    const t0 = Date.now(); let dead = false;
    proc.once('exit', () => { dead = true; });
    const tryOnce = () => {
      if (dead) return rej(new Error('The player closed right after starting'));
      if (Date.now() - t0 > 8000) return rej(new Error('The player did not start'));
      const s = net.connect(pipe);
      s.once('connect', () => res(s));
      s.once('error', () => setTimeout(tryOnce, 150));
    };
    tryOnce();
  });
}

async function ensureMpv() {
  if (live.proc && live.sock && !live.sock.destroyed) return;
  const exe = toolPath('mpv');
  if (!fs.existsSync(exe)) throw new Error('The player (mpv) is not installed yet');
  const sep = liveCfg().separate;
  let hwnd = '';
  if (!sep) { const h = ensureLiveHost(); placeLive(); hwnd = hwndOf(h); }
  const id = crypto.randomBytes(6).toString('hex');
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\quark-mpv-${id}` : path.join(os.tmpdir(), `quark-mpv-${id}.sock`);
  const conf = path.join(liveDir(), 'input.conf');
  fs.writeFileSync(conf, 'f script-message quark fs\nESC script-message quark esc\nMBTN_LEFT_DBL script-message quark fs\n');
  const args = ['--no-config', '--idle=yes', '--force-window=yes', '--keep-open=yes', `--input-ipc-server=${pipe}`, `--input-conf=${conf}`,
    '--hwdec=auto-safe', '--cache=yes', '--cache-secs=30', '--demuxer-readahead-secs=20', '--demuxer-max-bytes=96MiB', '--network-timeout=20',
    '--stream-lavf-o=reconnect=1,reconnect_streamed=1,reconnect_delay_max=5', '--audio-display=no', '--sub-auto=no', '--osd-level=1',
    `--user-agent=${UA}`, `--volume=${liveCfg().volume || 100}`, '--title=Quark Live TV', '--msg-level=all=error'];
  if (testMode() && process.env.SH_MPV_VO) args.push('--vo=' + process.env.SH_MPV_VO);
  if (testMode() && process.env.SH_MPV_AO) args.push('--ao=' + process.env.SH_MPV_AO);
  if (sep) args.push('--osc=yes'); else args.push('--osc=no', '--no-border', '--wid=' + hwnd);
  const proc = spawn(exe, args, { env: procEnv(), windowsHide: false, stdio: 'ignore' });
  live.proc = proc; live.args = args;
  proc.on('exit', () => { if (live.proc === proc) { live.proc = null; if (live.sock) live.sock.destroy(); live.sock = null; live.st.playing = false; live.st.buffering = false; livePush(); } });
  proc.on('error', () => { live.st.error = 'Could not start the player'; livePush(); });
  try { live.sock = await connectPipe(pipe, proc); } catch (e) { try { proc.kill(); } catch {} live.proc = null; throw e; }
  live.buf = '';
  live.sock.on('data', d => { live.buf += d; let i; while ((i = live.buf.indexOf('\n')) >= 0) { mpvLine(live.buf.slice(0, i)); live.buf = live.buf.slice(i + 1); } });
  live.sock.on('close', () => { live.sock = null; });
  live.sock.on('error', () => {});
  let n = 0;
  for (const p of ['pause', 'mute', 'volume', 'paused-for-cache', 'video-params/w', 'video-params/h', 'video-format', 'hwdec-current']) await mpvSend(['observe_property', ++n, p]).catch(() => {});
}

async function livePlay(srcId, key) {
  const src = liveCfg().sources.find(s => s.id === srcId); if (!src) throw new Error('That source was removed');
  const c = (await liveLoad(src)).find(x => x.k === key); if (!c) throw new Error('Channel not found');
  clearTimeout(live.wd); live.links = null;
  live.st = { ...live.st, name: c.n, error: '', note: '', playing: false, buffering: true, links: 0, li: 0, label: '' };
  livePush();
  live.links = c.x ? await stremioStreams(src, c.x) : [{ url: c.u, label: '', ua: c.ua || '', ref: c.ref || '', headers: [] }];
  await liveTry(0);
}
async function liveTry(i) {
  const links = live.links, l = links && links[i]; if (!l) return;
  live.li = i; clearTimeout(live.wd);
  live.st = { ...live.st, error: '', playing: false, buffering: true, links: links.length, li: i + 1, label: l.label };
  livePush();
  if (!LIVE_OK.test(l.url || '')) return liveFail();
  await ensureMpv();
  await mpvSend(['set_property', 'network-timeout', 12]).catch(() => {});  // give up on a dead link after 12 s, then try the next one
  await mpvSend(['set_property', 'user-agent', l.ua || UA]);
  await mpvSend(['set_property', 'referrer', l.ref || '']);
  await mpvSend(['set_property', 'http-header-fields', l.headers || []]);
  await mpvSend(['loadfile', l.url, 'replace']);
  await mpvSend(['set_property', 'pause', false]);
  live.wd = setTimeout(() => { if (live.links === links && live.li === i && !live.st.playing) liveFail(); }, 30000);
}
function liveFail() { // this link did not work: go to the next one, or explain
  clearTimeout(live.wd);
  const n = live.links ? live.links.length : 0;
  if (live.links && live.li + 1 < n) { live.st = { ...live.st, note: `Link ${live.li + 1} did not work, trying link ${live.li + 2}…` }; livePush(); liveTry(live.li + 1).catch(() => {}); return; }
  live.st = { ...live.st, playing: false, buffering: false, note: '', error: n > 1 ? `None of the ${n} links worked right now. The event may not have started yet, or the provider is blocking it. Try again in a few minutes or pick another event.` : 'This stream could not be played right now. The event may not have started yet, or the provider is blocking it.' };
  mpvSend(['stop']).catch(() => {}); livePush();
}
const liveNext = () => { if (live.links && live.links.length > 1) liveTry((live.li + 1) % live.links.length).catch(() => {}); };

function liveFs(on) { live.fs = !!on; win.setFullScreen(live.fs); setTimeout(placeLive, 80); livePush(); }
function liveStop(kill) {
  if (kill) { try { live.proc && live.proc.kill(); } catch {} live.proc = null; if (live.sock) live.sock.destroy(); live.sock = null; live.tabId = 0; live.rect = null; live.autoPaused = false; }
  else mpvSend(['stop']).catch(() => {});
  if (live.fs) { live.fs = false; if (win && !win.isDestroyed()) win.setFullScreen(false); }
  live.st = { ...live.st, name: kill ? '' : live.st.name, playing: false, buffering: false };
  if (live.host && !live.host.isDestroyed()) live.host.hide();
  if (kill) push();
}
app.on('before-quit', () => {
  saveSessionNow(); liveStop(true); if (typeof shStop === 'function') shStop(); if (typeof arStop === 'function') arStop();
  if (typeof phStopAll === 'function') { phStopAll(); if (adbUsed) { try { require('child_process').execFileSync(toolPath('adb'), ['kill-server'], { env: adbEnv(), timeout: 3000, windowsHide: true }); } catch {} } }
});

function openLiveTv() {
  const t = tabs.find(x => x.view.webContents.getURL().startsWith(LIVE_URL));
  if (openPanel) showPanel(null);
  if (t) switchTab(t.id); else newTab(LIVE_URL, { profile: 'default' });
}

async function findGhAsset(repo, re) { // latest GitHub release file + its SHA-256 (read from the release page, no API quota)
  const r = await fetch(`https://github.com/${repo}/releases/latest`, { signal: AbortSignal.timeout(30000) });
  const tag = r.url.split('/tag/')[1];
  const html = await getText(`https://github.com/${repo}/releases/expanded_assets/${tag}`);
  for (const block of html.split(/<li\b/)) {
    const h = [...block.matchAll(/href="([^"]+)"/g)].map(x => x[1]).find(u => re.test(u)), d = block.match(/sha256:([a-f0-9]{64})/);
    if (h && d) return { url: 'https://github.com' + h, sha: d[1] };
  }
  throw new Error('Could not find the download for ' + repo);
}
async function installMpv(report) {
  const dir = toolsDir(); fs.mkdirSync(dir, { recursive: true });
  const fetchChecked = async (a, tmp, rep) => { await downloadTo(a.url, tmp, rep); if ((await sha256(tmp)) !== a.sha.toLowerCase()) { fs.rmSync(tmp, { force: true }); throw new Error('A download failed the safety check, so it was not installed'); } };
  if (!fs.existsSync(toolPath('7zr'))) { const a = await findGhAsset('ip7z/7zip', /\/7zr\.exe$/), tmp = path.join(dir, '7zr.part'); await fetchChecked(a, tmp); fs.renameSync(tmp, path.join(dir, '7zr' + EXE)); }
  const a = await findGhAsset('shinchiro/mpv-winbuild-cmake', /\/mpv-x86_64-\d{8}-git-[0-9a-f]+\.7z$/), tmp = path.join(dir, 'mpv.part');
  await fetchChecked(a, tmp, report);
  const work = path.join(dir, 'unpack-mpv'); fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work, { recursive: true });
  await new Promise((res, rej) => execFile(toolPath('7zr'), ['x', tmp, '-o' + work, '-y', 'mpv.exe', 'd3dcompiler_43.dll'], { windowsHide: true, maxBuffer: 1 << 24 }, err => err ? rej(err) : res()));
  const exe = findFile(work, 'mpv.exe'); if (!exe) throw new Error('The player file was missing from the download');
  fs.copyFileSync(exe, path.join(dir, 'mpv' + EXE));
  const dll = findFile(work, 'd3dcompiler_43.dll'); if (dll) fs.copyFileSync(dll, path.join(dir, 'd3dcompiler_43.dll'));
  fs.rmSync(tmp, { force: true }); fs.rmSync(work, { recursive: true, force: true });
}

/* ---------- Phone Mirror (scrcpy + adb, fetched on first use; sound stays on the phone) ---------- */
const PHONE_URL = page('phone.html');
const phCfg = () => (settings.get().phone ||= { saved: [] });
const phInstalled = () => fs.existsSync(toolPath('scrcpy')) && fs.existsSync(toolPath('adb'));
const phWait = ms => (testMode() && process.env.SH_PH_FAST ? 30 : ms);
const HP = /^\d{1,3}(\.\d{1,3}){3}:\d{2,5}$/;
let adbUsed = false, lastDevices = [];
// Quark uses its own adb server port so it never fights with another adb on this computer
const adbEnv = () => ({ ...process.env, ANDROID_ADB_SERVER_PORT: '5038', ADB_MDNS_OPENSCREEN: '1', ADB: toolPath('adb'), PATH: path.dirname(toolPath('adb')) + path.delimiter + (process.env.PATH || '') });
const adb = (args, ms = 15000) => new Promise(res => {
  adbUsed = true;
  execFile(toolPath('adb'), args, { env: adbEnv(), windowsHide: true, timeout: ms, maxBuffer: 1 << 22 }, (err, out, er) => {
    out = String(out || ''); er = String(er || '');
    res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out, text: out + er + (err && !out && !er ? String(err.message || '') : '') });
  });
});
function parseDevices(t) {
  const list = [];
  for (const l of String(t).split(/\r?\n/)) {
    const m = /^(\S+)\s+(device|unauthorized|offline|authorizing|no permissions\S*)\b\s*(.*)$/.exec(l.trim());
    if (!m || m[1].startsWith('*')) continue;
    const model = ((/model:(\S+)/.exec(m[3]) || [])[1] || '').replace(/_/g, ' ');
    list.push({ serial: m[1], state: m[2].startsWith('no permissions') ? 'unauthorized' : m[2], model, wifi: /^[\d.]+:\d+$/.test(m[1]) || m[1].startsWith('adb-') });
  }
  return list;
}
function parseMdnsFull(t) { // [{ name, type: 'pairing' | 'connect', hp }]
  const out = [];
  for (const l of String(t).split(/\r?\n/)) {
    const hp = (/(\d{1,3}(?:\.\d{1,3}){3}:\d{2,5})\s*$/.exec(l) || [])[1]; if (!hp) continue;
    const type = l.includes('_adb-tls-pairing') ? 'pairing' : l.includes('_adb-tls-connect') ? 'connect' : ''; if (!type) continue;
    out.push({ name: l.trim().split(/\s+/)[0], type, hp });
  }
  return out;
}
function parseMdns(t) { const o = { pairing: [], connect: [] }; for (const e of parseMdnsFull(t)) o[e.type].push(e.hp); return o; }
function friendlyAdb(t) {
  t = String(t || '');
  if (/unauthorized/i.test(t)) return 'Allow USB debugging on your phone (tap "Allow"), then try again.';
  if (/wrong password|password timeout|Failed: .*pair|pairing/i.test(t)) return 'Pairing failed. Check the 6-digit code and the pairing address shown on the phone. The code changes every time you open the pairing screen.';
  if (/cannot connect|unable to connect|failed to connect|connection refused|timed out|no route/i.test(t)) return 'Could not reach the phone. Check that it is on the same Wi-Fi and Wireless debugging is on. After pairing, use the address shown on the main Wireless debugging screen (not the pairing address).';
  if (/more than one device/i.test(t)) return 'More than one phone is connected. Unplug the one you do not need.';
  if (/Could not find any ADB device|no devices|not found/i.test(t)) return 'Phone not found. Check the cable or the Wi-Fi connection.';
  const line = t.split(/\r?\n/).reverse().find(l => /ERROR|error:|failed/i.test(l));
  return ((line || t).replace(/^.*?(ERROR|error):\s*/i, '').trim().slice(0, 200)) || 'Something went wrong';
}
async function installScrcpy(report) {
  const dir = toolsDir(), a = await findGhAsset('Genymobile/scrcpy', /\/scrcpy-win64-v[\d.]+\.zip$/), tmp = path.join(dir, 'scrcpy.part'), work = path.join(dir, 'unpack-scrcpy');
  fs.mkdirSync(dir, { recursive: true });
  await downloadTo(a.url, tmp, report);
  if ((await sha256(tmp)) !== a.sha.toLowerCase()) { fs.rmSync(tmp, { force: true }); throw new Error('The download failed the safety check, so it was not installed'); }
  fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work, { recursive: true });
  await unzip(tmp, work);
  const exe = findFile(work, 'scrcpy.exe'); if (!exe) throw new Error('scrcpy was missing from the download');
  const dest = path.join(dir, 'scrcpy'); fs.rmSync(dest, { recursive: true, force: true }); fs.mkdirSync(dest, { recursive: true });
  for (const f of fs.readdirSync(path.dirname(exe))) { const s = path.join(path.dirname(exe), f); if (fs.statSync(s).isFile()) fs.copyFileSync(s, path.join(dest, f)); }
  fs.rmSync(tmp, { force: true }); fs.rmSync(work, { recursive: true, force: true });
}
const sendPh = m => { const t = tabs.find(x => !x.view.webContents.isDestroyed() && x.view.webContents.getURL().startsWith(PHONE_URL)); if (t) t.view.webContents.send('msg', m); };
const phRemember = (hp, model) => { const L = phCfg().saved; if (!L.some(x => x.hp === hp)) { L.unshift({ hp, model: model || '' }); L.length = Math.min(L.length, 8); settings.save(); } };

const mirrors = new Map(); // current serial -> { serial, proc, state: starting|running|reconnecting|stopped, tries, error, reason, log, userStop, opts, wifi }
const mirrorState = () => { const o = {}; for (const [s, m] of mirrors) o[s] = { state: m.state, tries: m.tries, error: m.error || '', reason: m.reason || '', log: m.state === 'running' ? '' : String(m.log || '').slice(-700) }; return o; };
const phPush = () => sendPh({ type: 'ph', mirrors: mirrorState() });
const isWifiSerial = s => /^[\d.]+:\d+$/.test(s) || /^adb-/.test(s);
function reasonOf(log) { // a plain-language reason for the person (the raw text is kept under "Details")
  const t = String(log || '');
  if (/unauthorized/i.test(t)) return 'the phone has not allowed USB debugging';
  if (/Could not find any ADB device|device .* not found|no devices/i.test(t)) return 'the computer lost sight of the phone';
  if (/Server connection failed|Connection reset|Broken pipe|Device disconnected|Connection closed|End of file|EOF/i.test(t)) return 'the connection to the phone was lost';
  if (/encoder|MediaCodec|Could not open video|configure/i.test(t)) return "the phone's video encoder failed (try Quality: Smooth)";
  if (/timed? ?out/i.test(t)) return 'the phone stopped answering (weak Wi-Fi?)';
  const line = t.split(/\r?\n/).reverse().find(l => /ERROR|WARN/.test(l));
  return line ? line.replace(/^.*?(ERROR|WARN):\s*/, '').trim().slice(0, 120) : 'the connection ended';
}
function mirrorStart(serial, o) {
  if (!/^[\w.:-]+$/.test(serial)) throw new Error('Bad device');
  if (!phInstalled()) throw new Error('Phone Mirror is not installed yet');
  const prev = mirrors.get(serial); if (prev && prev.state !== 'stopped') return;
  const m = { serial, proc: null, state: 'starting', tries: 0, error: '', reason: '', log: '', userStop: false, opts: o || {}, wifi: isWifiSerial(serial) };
  mirrors.set(serial, m); phPush(); mirrorRun(m);
}
function mirrorStop(serial) {
  const m = mirrors.get(serial); if (!m) return;
  m.userStop = true;
  if (m.proc) { try { m.proc.kill(); } catch {} } else { mirrors.delete(m.serial); phPush(); }
}
const phStopAll = () => { for (const s of [...mirrors.keys()]) mirrorStop(s); };
function mirrorEnd(m, error) { mirrors.delete(m.serial); if (error) { m.error = error; m.state = 'stopped'; mirrors.set(m.serial, m); } phPush(); }
function rekey(m, serial) { mirrors.delete(m.serial); m.serial = serial; m.wifi = true; mirrors.set(serial, m); phPush(); }
function mirrorRun(m) {
  const serial = m.serial, model = (lastDevices.find(d => d.serial === serial) || {}).model || 'Phone';
  const q = m.opts.quality || 'auto'; // Wi-Fi carries less than a cable: a lighter picture drops out much less
  const [br, ms, fps] = q === 'smooth' ? ['3M', 1024, 30] : q === 'sharp' ? ['8M', 1920, 60] : (m.wifi ? ['4M', 1280, 30] : ['8M', 1600, 60]);
  const args = ['-s', serial, '--no-audio', '--stay-awake', '--video-bit-rate', br, '--max-size', String(ms), '--max-fps', String(fps), '--window-title', 'Phone Mirror - ' + model];
  if (m.opts.screenOff) args.push('--turn-screen-off');
  if (m.opts.onTop) args.push('--always-on-top');
  if (m.opts.touches) args.push('--show-touches');
  const t0 = Date.now(); let log = '', proc;
  try { proc = spawn(toolPath('scrcpy'), args, { env: adbEnv(), windowsHide: false }); } catch (err) { return mirrorEnd(m, String(err.message || err)); }
  m.proc = proc; m.state = m.state === 'reconnecting' ? 'starting' : m.state;
  const mark = () => { if (m.proc === proc && m.state !== 'running') { m.state = 'running'; m.error = ''; m.reason = ''; phPush(); } };
  const timer = setTimeout(mark, phWait(4000));
  const onData = d => { log = (log + d).slice(-4000); m.log = log; if (/Renderer:|Texture:|Device:/.test(log)) mark(); };
  proc.stdout.on('data', onData); proc.stderr.on('data', onData);
  proc.on('error', err => { log += String(err.message || err); m.log = log; });
  proc.on('exit', async code => { // 'exit' (not 'close'): adb's background server can keep the output pipes open after scrcpy has ended
    clearTimeout(timer); m.proc = null;
    await new Promise(r => setTimeout(r, 150)); // let the last lines of output arrive
    if (m.userStop) { mirrors.delete(m.serial); return phPush(); }
    if (code === 0) { mirrors.delete(m.serial); return phPush(); }   // window closed by the user
    if (Date.now() - t0 > 20000) m.tries = 0;                         // it worked for a while, so start counting again
    m.log = log; m.reason = reasonOf(log);
    if (/unauthorized/i.test(log)) return mirrorEnd(m, friendlyAdb('unauthorized'));
    if (++m.tries > 5) return mirrorEnd(m, `It kept disconnecting: ${m.reason}. Gave up after 5 tries.`);
    m.state = 'reconnecting'; phPush();
    const ok = await phReconnect(m);
    if (m.userStop) { mirrors.delete(m.serial); return phPush(); }
    if (!ok) return mirrorEnd(m, m.error || `The phone did not come back within a minute (${m.reason}). Check the Wi-Fi or cable, then press Mirror again.`);
    mirrorRun(m);
  });
}
async function phReconnect(m) { // wait (up to ~1 minute) for the phone to come back; follow it if Wireless debugging changed its port
  for (let i = 0; i < 30 && !m.userStop; i++) {
    await new Promise(r => setTimeout(r, phWait(i ? 2000 : 1200)));
    const host = (/^([\d.]+):\d+$/.exec(m.serial) || [])[1];
    if (host) {
      await adb(['connect', m.serial], 8000);
      if (i % 3 === 2) {
        const f = parseMdnsFull((await adb(['mdns', 'services'], 8000)).text).find(x => x.type === 'connect' && x.hp.startsWith(host + ':') && x.hp !== m.serial);
        if (f) { const r = await adb(['connect', f.hp], 8000); if (/connected to/i.test(r.text) && !/cannot|failed|unable/i.test(r.text)) rekey(m, f.hp); }
      }
    }
    const r = await adb(['devices', '-l'], 8000); lastDevices = parseDevices(r.out);
    const d = lastDevices.find(x => x.serial === m.serial);
    if (d && d.state === 'device') return true;
    if (d && d.state === 'unauthorized') { m.error = friendlyAdb('unauthorized'); return false; }
  }
  return false;
}
/* QR pairing: the phone scans a code made here (Developer options > Wireless debugging > Pair device with QR code),
   then shows itself on the network under the name inside the code; we pair with the code's password and connect. */
let phQr = null;
let adbFresh = false;
async function adbEnsureFresh() { // a leftover adb server (from an older run) would keep the old settings: restart our private one once
  if (adbFresh || mirrors.size) return; adbFresh = true; await adb(['kill-server'], 6000);
}
// Windows Firewall: adb needs to *receive* the phone's announcements (UDP, mDNS). One click with the Windows permission prompt adds a rule for adb.exe only.
const FW_NAME = 'Quark adb (Phone Mirror)';
function firewallScript(adbPath) {
  const q = x => String(x).replace(/'/g, "''");
  const args = `advfirewall firewall add rule name="${FW_NAME}" dir=in action=allow program="${adbPath}" enable=yes profile=private,public protocol=UDP`;
  return `Start-Process -FilePath netsh -ArgumentList '${q(args)}' -Verb RunAs -Wait -WindowStyle Hidden`;
}
const fwRuleExists = () => new Promise(res => { if (process.platform !== 'win32') return res(null); execFile('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=' + FW_NAME], { windowsHide: true, timeout: 8000 }, (err, out) => res(!err && /Rule Name/i.test(String(out)))); });
async function phDiag() {
  const ver = (await adb(['version'], 8000)).text.split(/\r?\n/).filter(Boolean).slice(0, 2).join(' · ');
  const chk = (await adb(['mdns', 'check'], 8000)).text.split(/\r?\n/).filter(Boolean).slice(0, 2).join(' · ');
  const svc = parseMdnsFull((await adb(['mdns', 'services'], 8000)).text);
  return { version: ver, mdns: chk, services: svc.map(x => `${x.type}: ${x.name} (${x.hp})`), firewall: await fwRuleExists() };
}
async function phQrStart() {
  await adbEnsureFresh();
  const name = 'quark-' + crypto.randomBytes(4).toString('hex'), pass = crypto.randomBytes(12).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 12).padEnd(12, 'x');
  const payload = `WIFI:T:ADB;S:${name};P:${pass};;`;
  phQr = { name, pass, t0: Date.now(), state: 'waiting', msg: '', busy: false };
  return { qr: await require('qrcode').toDataURL(payload, { margin: 2, width: 420, errorCorrectionLevel: 'M' }), payload };
}
async function phQrPoll() {
  const q = phQr; if (!q) return { state: 'none' };
  if (q.state === 'done' || q.state === 'error') return { state: q.state, msg: q.msg, serial: q.state === 'done' ? q.msg : '' };
  if (Date.now() - q.t0 > 180000) { q.state = 'error'; q.msg = 'The QR code expired. Press “Show QR code” to make a new one.'; return { state: q.state, msg: q.msg }; }
  if (q.busy) return { state: q.state };
  q.busy = true;
  try {
    const all = parseMdnsFull((await adb(['mdns', 'services'], 8000)).text); q.seen = all.length;
    if (q.state === 'waiting') {
      const p = all.find(x => x.type === 'pairing' && x.name === q.name);
      if (p) {
        q.state = 'pairing';
        const r = await adb(['pair', p.hp, q.pass], 25000);
        if (/Successfully paired/i.test(r.text)) { q.state = 'connecting'; q.host = p.hp.split(':')[0]; q.tc = Date.now(); }
        else { q.state = 'error'; q.msg = 'Pairing failed. Press “Show QR code” and scan the new code. ' + friendlyAdb(r.text); }
      }
    }
    if (q.state === 'connecting') {
      // newer adb joins a freshly paired phone by itself: check the device list first
      const dv = parseDevices((await adb(['devices', '-l'], 8000)).out).find(d => d.state === 'device' && (d.serial.startsWith(q.host + ':') || /^adb-.*_adb-tls-connect/.test(d.serial)));
      if (dv) { q.state = 'done'; q.msg = dv.serial; }
      else {
        const cs = all.filter(x => x.type === 'connect' && x.hp.startsWith(q.host + ':')); // old entries may refuse: try them all
        for (const c of cs) { const r = await adb(['connect', c.hp], 12000); if (/(connected to|already connected)/i.test(r.text) && !/cannot|failed|unable/i.test(r.text)) { q.state = 'done'; q.msg = c.hp; break; } }
        if (q.state !== 'done' && Date.now() - q.tc > 40000) { q.state = 'error'; q.msg = 'Paired, but the phone did not appear for connecting. Open Wireless debugging on the phone and use the address shown there (Wi-Fi with a pairing code, step 4).'; }
      }
    }
  } finally { q.busy = false; }
  return { state: q.state, msg: q.msg, seen: q.seen || 0, serial: q.state === 'done' ? q.msg : '' };
}
async function phUsbWifi(serial) { // put the phone in classic TCP mode (port 5555): unlike Wireless debugging, Android does not switch it off when Wi-Fi blips
  if (!/^[\w.:-]+$/.test(serial)) throw new Error('Bad device');
  let ip = (/^([\d.]+):\d+$/.exec(serial) || [])[1]; // already connected over Wi-Fi: we know the address
  if (!ip) {
    let r = await adb(['-s', serial, 'shell', 'ip', '-f', 'inet', 'addr', 'show', 'wlan0'], 10000);
    ip = (/inet (\d+\.\d+\.\d+\.\d+)\//.exec(r.out) || [])[1];
    if (!ip) { r = await adb(['-s', serial, 'shell', 'ip', 'route'], 10000); ip = (/src (\d+\.\d+\.\d+\.\d+)/.exec(r.out) || [])[1]; }
  }
  if (!ip) throw new Error("Could not find the phone's Wi-Fi address. Turn Wi-Fi on (same network as this computer) and try again.");
  const hp = ip + ':5555';
  if (serial !== hp) await adb(['-s', serial, 'tcpip', '5555'], 10000);
  let r2 = { text: '' };
  for (let i = 0; i < 5; i++) { // the phone's adb restarts first, which takes a moment
    await new Promise(res => setTimeout(res, phWait(i ? 1500 : 1800)));
    r2 = await adb(['connect', hp], 10000);
    if (/(connected to|already connected)/i.test(r2.text) && !/cannot|failed|unable/i.test(r2.text)) break;
    r2 = { text: r2.text, bad: true };
  }
  if (r2.bad || !/(connected to|already connected)/i.test(r2.text)) throw new Error(friendlyAdb(r2.text));
  phRemember(hp, (lastDevices.find(d => d.serial === serial) || {}).model);
  const m = mirrors.get(serial); if (m && m.serial !== hp) rekey(m, hp); // a running mirror carries on at the new address
  return hp;
}
async function phHandle(what, a) {
  try {
    switch (what) {
      case 'phInit': return { installed: phInstalled(), saved: phCfg().saved, mirrors: mirrorState() };
      case 'phInstall': await installScrcpy((got, total) => sendPh({ type: 'ph-install', got, total })); return {};
      case 'phDevices': {
        if (phInstalled()) await adbEnsureFresh();
        if (!phInstalled()) return { devices: [], mirrors: {} };
        const r = await adb(['devices', '-l'], 10000); lastDevices = parseDevices(r.out);
        for (const d of lastDevices) if (d.state === 'device' && /:5555$/.test(d.serial)) phRemember(d.serial, d.model);
        return { devices: lastDevices, mirrors: mirrorState(), err: r.code && !lastDevices.length ? friendlyAdb(r.text) : '' };
      }
      case 'phDiscover': return phInstalled() ? parseMdns((await adb(['mdns', 'services'], 10000)).text) : { pairing: [], connect: [] };
      case 'phPair': {
        const hp = String(a.hp || '').trim(), code = String(a.code || '').trim();
        if (!HP.test(hp) || !/^\d{6}$/.test(code)) return { error: 'Enter the pairing address like 192.168.1.5:37123 and the 6-digit code.' };
        const r = await adb(['pair', hp, code], 25000);
        return /Successfully paired/i.test(r.text) ? { ok: true } : { error: friendlyAdb(/fail|wrong/i.test(r.text) ? r.text : 'pairing ' + r.text) };
      }
      case 'phConnect': {
        const hp = String(a || '').trim();
        if (!HP.test(hp)) return { error: 'Type the address like 192.168.1.5:41234 (the one shown on the main Wireless debugging screen).' };
        const r = await adb(['connect', hp], 12000);
        return /(connected to|already connected)/i.test(r.text) && !/cannot|failed|unable/i.test(r.text) ? { ok: true } : { error: friendlyAdb(r.text) };
      }
      case 'phUsbWifi': return { ok: true, hp: await phUsbWifi(String(a)) };
      case 'phStart': mirrorStart(String(a.serial), { screenOff: !!a.screenOff, onTop: !!a.onTop, touches: !!a.touches, quality: ['auto', 'smooth', 'sharp'].includes(a.quality) ? a.quality : 'auto' }); return {};
      case 'phQrStart': return await phQrStart();
      case 'phDiag': return phInstalled() ? await phDiag() : { error: 'Install Phone Mirror first' };
      case 'phFirewall': {
        const ps = firewallScript(toolPath('adb'));
        if (process.platform !== 'win32') return testMode() ? { preview: ps } : { error: 'This is only needed on Windows' };
        const r = await new Promise(res => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 90000 }, (err, o, e) => res({ err, text: String(o || '') + String(e || '') })));
        if (r.err && /cancel/i.test(r.text + String(r.err.message))) return { error: 'You closed the Windows permission window, so nothing was changed.' };
        return (await fwRuleExists()) ? { ok: true } : { error: 'Windows did not add the rule. Open Windows Security > Firewall > “Allow an app through firewall” and allow adb.exe.' };
      }
      case 'phQrPoll': return await phQrPoll();
      case 'phQrStop': phQr = null; return {};
      case 'phStop': mirrorStop(String(a)); return {};
      case 'phForget': phCfg().saved = phCfg().saved.filter(x => x.hp !== a); settings.save(); return { saved: phCfg().saved };
    }
  } catch (err) { return { error: String(err.message || err) }; }
}
function openPhone() {
  const t = tabs.find(x => x.view.webContents.getURL().startsWith(PHONE_URL));
  if (openPanel) showPanel(null);
  if (t) switchTab(t.id); else newTab(PHONE_URL, { profile: 'default' });
}

/* ---------- File Share: send files between this computer and a phone on the same Wi-Fi ---------- */
const SHARE_URL = page('share.html');
const shHttp = require('http'), { pipeline: shPipe } = require('stream');
const shCfg = () => (settings.get().share ||= { ask: true });
const share = { srv: null, port: 0, token: '', addrIdx: 0, url: '', qr: '', last: 0, idle: 0, clients: new Map(), files: new Map(), uploads: new Map() };
const RISKY_OPEN = /\.(exe|msi|bat|cmd|com|scr|pif|lnk|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|jar|reg|dll|cpl|msc|apk|appx|msix)$/i;
const privIp = ip => { ip = String(ip || '').replace(/^::ffff:/, ''); return /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) || ip === '::1' || /^f[cd]/i.test(ip) || /^fe80/i.test(ip); };
function lanAddrs() {
  if (testMode() && process.env.SH_LAN_IP) return [{ name: 'test', ip: process.env.SH_LAN_IP }]; // tests only (never in the installed app)
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal && privIp(a.address)) out.push({ name, ip: a.address });
  return out.sort((x, y) => (y.ip.startsWith('192.168.') ? 1 : 0) - (x.ip.startsWith('192.168.') ? 1 : 0));
}
const recvDir = () => (testMode() && process.env.SH_RECV_DIR) || path.join(app.getPath('downloads'), 'Quark Received');
function safeName(n) {
  n = String(n || '').split(/[\\/]/).pop().replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^[ .]+|[ .]+$/g, '');
  if (!n) n = 'file';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = '_' + n;
  if (n.length > 150) { const e = path.extname(n).slice(0, 20); n = n.slice(0, 150 - e.length) + e; }
  return n;
}
function uniquePath(dir, name) {
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  let p = path.join(dir, name);
  for (let i = 1; fs.existsSync(p) && i < 1000; i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}
const devName = ua => /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? (((/;\s*([^;)]+?)\s+Build/.exec(ua) || [])[1]) || 'Android phone').slice(0, 40) : /Windows/.test(ua) ? 'Windows PC' : /Mac/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux device' : 'Device';
const shNotify = (title, body) => { try { new Notification({ title, body }).show(); } catch {} };
function shState() {
  return {
    running: !!share.srv, url: share.url, qr: share.qr, addrs: lanAddrs(), addrIdx: share.addrIdx, ask: shCfg().ask !== false,
    clients: [...share.clients.values()].map(c => ({ id: c.id, name: c.name, ip: c.ip, state: c.state })),
    shared: [...share.files.values()].map(f => ({ id: f.id, name: f.name, size: f.size, dl: f.dl })),
    uploads: [...share.uploads.values()].slice(-30).reverse().map(u => ({ id: u.id, name: u.name, got: u.got, total: u.total, state: u.state, from: u.from, canOpen: !RISKY_OPEN.test(u.name) }))
  };
}
const shPush = () => { const t = tabs.find(x => !x.view.webContents.isDestroyed() && x.view.webContents.getURL().startsWith(SHARE_URL)); if (t) t.view.webContents.send('msg', { type: 'sh', state: shState() }); };
let shTm = 0; const shPushSoon = () => { if (!shTm) shTm = setTimeout(() => { shTm = 0; shPush(); }, 250); };
async function shMakeUrl() {
  const a = lanAddrs()[share.addrIdx];
  share.url = a ? `http://${a.ip}:${share.port}/${share.token}/` : '';
  share.qr = share.url ? await require('qrcode').toDataURL(share.url, { margin: 1, width: 400, errorCorrectionLevel: 'M' }) : '';
}
async function shStart() {
  if (share.srv) return;
  if (!lanAddrs().length) throw new Error('No Wi-Fi or network connection found. Connect this computer to the same Wi-Fi as the phone, then try again.');
  const srv = shHttp.createServer(shServe);
  srv.requestTimeout = 0; srv.headersTimeout = 60000; srv.keepAliveTimeout = 5000; // big files on slow Wi-Fi must not time out
  const tryListen = port => new Promise(res => { const bad = () => res(false); srv.once('error', bad); srv.listen(port, '0.0.0.0', () => { srv.removeListener('error', bad); res(true); }); });
  let ok = false; for (let p = 8765; p < 8785 && !ok; p++) ok = await tryListen(p);
  if (!ok && !(await tryListen(0))) throw new Error('Could not open a network port for sharing.');
  srv.on('error', () => {});
  share.srv = srv; share.port = srv.address().port; share.token = crypto.randomBytes(12).toString('base64url'); share.addrIdx = 0; share.last = Date.now();
  share.clients.clear(); share.files.clear();
  await shMakeUrl();
  share.idle = setInterval(() => { if (Date.now() - share.last > 30 * 60 * 1000) { shStop(); shNotify('File Share stopped', 'Nothing happened for 30 minutes, so sharing was switched off.'); } }, 60000);
}
function shStop() {
  clearInterval(share.idle);
  if (share.srv) { try { share.srv.close(); share.srv.closeAllConnections && share.srv.closeAllConnections(); } catch {} }
  share.srv = null; share.url = ''; share.qr = ''; share.clients.clear(); share.files.clear();
  shPush();
}
let shPage = null;
function shServe(req, res) {
  const ip = String(req.socket.remoteAddress || '');
  const plain = (code, msg) => { if (!res.headersSent) res.writeHead(code, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); res.end(msg || ''); };
  if (!privIp(ip)) return plain(403);                                   // only devices on the local network
  let u; try { u = new URL(req.url, 'http://x'); } catch { return plain(400); }
  const parts = u.pathname.split('/').filter(Boolean).map(x => { try { return decodeURIComponent(x); } catch { return x; } });
  const A = Buffer.from(parts[0] || ''), B = Buffer.from(share.token);
  if (A.length !== B.length || !crypto.timingSafeEqual(A, B)) return plain(404, 'Not found'); // wrong or missing secret code
  if (parts.length === 1 && !u.pathname.endsWith('/')) { res.writeHead(302, { Location: '/' + share.token + '/' }); return res.end(); }
  share.last = Date.now();
  const hdr = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
  const ck = /(?:^|;\s*)qsid=([a-f0-9]{32})/.exec(req.headers.cookie || ''); let c = ck && share.clients.get(ck[1]);
  if (!c) {
    if (share.clients.size >= 30) return plain(429, 'Too many devices');
    c = { id: crypto.randomBytes(16).toString('hex'), ip: ip.replace(/^::ffff:/, ''), name: devName(String(req.headers['user-agent'] || '').slice(0, 300)), state: shCfg().ask === false ? 'allowed' : 'pending' };
    share.clients.set(c.id, c);
    hdr['Set-Cookie'] = `qsid=${c.id}; Path=/${share.token}/; HttpOnly; SameSite=Strict; Max-Age=86400`;
    shPush(); if (c.state === 'pending') shNotify('A phone wants to connect', `${c.name} (${c.ip}) – open Quark > File Share to allow it`);
  }
  const json = (code, o) => { res.writeHead(code, { ...hdr, 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  const seg = parts[1] || '';
  if (!seg && req.method === 'GET') {
    try { shPage = shPage || fs.readFileSync(path.join(__dirname, 'sharepage.html')); } catch { return plain(500); }
    res.writeHead(200, { ...hdr, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'" });
    return res.end(shPage);
  }
  if (seg === 'api' && parts[2] === 'status') return json(200, { state: c.state === 'blocked' ? 'denied' : c.state });
  if (c.state !== 'allowed') return json(403, { error: 'not allowed' });
  if (seg === 'api' && parts[2] === 'files') return json(200, { files: [...share.files.values()].map(f => ({ id: f.id, name: f.name, size: f.size })) });
  if (seg === 'dl' && req.method === 'GET') return shSend(req, res, parts[2], hdr);
  if (seg === 'up' && req.method === 'POST') return shReceive(req, res, c, u, hdr);
  plain(404);
}
function shSend(req, res, id, hdr) {
  const f = share.files.get(String(id)); let st; try { st = f && fs.statSync(f.path); } catch {}
  if (!f || !st || !st.isFile()) { res.writeHead(404, hdr); return res.end(); }
  const ascii = f.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const disp = `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name).replace(/'/g, '%27')}`;
  if (st.size === 0) { res.writeHead(200, { ...hdr, 'Content-Type': 'application/octet-stream', 'Content-Length': 0, 'Content-Disposition': disp }); return res.end(); }
  let start = 0, end = st.size - 1, code = 200;
  const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (r && (r[1] || r[2])) {
    if (r[1]) { start = +r[1]; if (r[2]) end = Math.min(+r[2], end); } else start = Math.max(0, st.size - +r[2]);
    if (start > end || start >= st.size) { res.writeHead(416, { ...hdr, 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    code = 206;
  }
  res.writeHead(code, { ...hdr, 'Content-Type': 'application/octet-stream', 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', 'Content-Disposition': disp, ...(code === 206 ? { 'Content-Range': `bytes ${start}-${end}/${st.size}` } : {}) });
  if (start === 0 && code === 200) { f.dl++; shPushSoon(); }
  shPipe(fs.createReadStream(f.path, { start, end }), res, () => {});
}
function shReceive(req, res, c, u, hdr) {
  const dir = recvDir(); try { fs.mkdirSync(dir, { recursive: true }); } catch { res.writeHead(500, hdr); return res.end(); }
  const dest = uniquePath(dir, safeName(u.searchParams.get('name')));
  const up = { id: crypto.randomBytes(6).toString('hex'), name: path.basename(dest), path: dest, got: 0, total: +req.headers['content-length'] || 0, state: 'receiving', from: c.name };
  const out = fs.createWriteStream(dest, { flags: 'wx' }); let opened = false; out.on('open', () => { opened = true; });
  share.uploads.set(up.id, up); shPush();
  req.on('data', ch => { up.got += ch.length; share.last = Date.now(); shPushSoon(); });
  shPipe(req, out, err => {
    const reply = (code, o) => { if (!res.writableEnded && !res.destroyed) { res.writeHead(code, { ...hdr, 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); } };
    if (err) { up.state = 'failed'; if (opened) fs.rm(dest, { force: true }, () => {}); reply(500, { ok: false }); }
    else { up.state = 'done'; up.total = up.got; reply(200, { ok: true }); shNotify('Received from ' + c.name, up.name); }
    shPush();
  });
}
function shAddFiles(paths) {
  for (const p0 of paths) {
    if (share.files.size >= 300) break;
    const p = path.resolve(String(p0)); let st; try { st = fs.statSync(p); } catch { continue; }
    if (!st.isFile() || [...share.files.values()].some(f => f.path === p)) continue;
    const id = crypto.randomBytes(6).toString('hex'); share.files.set(id, { id, path: p, name: path.basename(p), size: st.size, dl: 0 });
  }
  shPush();
}
async function shIpc(what, a, e) {
  if (!e.sender.getURL().startsWith(SHARE_URL)) return {};               // only the File Share page may control sharing
  try {
    switch (what) {
      case 'shState': return shState();
      case 'shStart': await shStart(); shPush(); return shState();
      case 'shStop': shStop(); return shState();
      case 'shAddr': { if (share.srv && Number.isInteger(a) && a >= 0 && a < lanAddrs().length) { share.addrIdx = a; await shMakeUrl(); } return shState(); }
      case 'shAsk': shCfg().ask = !!a; settings.save(); return shState();
      case 'shAdd': { const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] }); if (!r.canceled) shAddFiles(r.filePaths); return shState(); }
      case 'shAddPaths': if (share.srv && Array.isArray(a)) shAddFiles(a); return shState();
      case 'shRemove': share.files.delete(String(a)); shPush(); return shState();
      case 'shAllow': { const c = share.clients.get(String(a && a.id)); if (c) c.state = a.ok ? 'allowed' : 'blocked'; shPush(); return shState(); }
      case 'shOpen': case 'shShow': {
        const up = share.uploads.get(String(a)); const inDir = up && path.resolve(up.path).startsWith(path.resolve(recvDir()));
        if (up && up.state === 'done' && inDir && fs.existsSync(up.path)) { if (what === 'shShow') shell.showItemInFolder(up.path); else if (!RISKY_OPEN.test(up.name)) shell.openPath(up.path); }
        return {};
      }
      case 'shFolder': try { fs.mkdirSync(recvDir(), { recursive: true }); } catch {} shell.openPath(recvDir()); return {};
    }
  } catch (err) { return { error: String(err.message || err) }; }
}
function openShare() {
  const t = tabs.find(x => x.view.webContents.getURL().startsWith(SHARE_URL));
  if (openPanel) showPanel(null);
  if (t) switchTab(t.id); else newTab(SHARE_URL, { profile: 'default' });
}

/* ---------- Audio Relay: play this computer's sound on a phone (same Wi-Fi) ---------- */
const AR_URL = page('audiorelay.html'), CAP_URL = page('audiocap.html'), AR_RATE = 48000;
const arCfg = () => (settings.get().audio ||= { ask: true, mute: false });
const ar = { srv: null, port: 0, token: '', addrIdx: 0, url: '', qr: '', last: 0, idle: 0, stopTm: 0, clients: new Map(), cap: null, capState: 'off', capErr: '', level: 0 };
const AR_SIL = Buffer.alloc(960 * 4); // 20 ms of silence
const arListeners = () => { let n = 0; for (const c of ar.clients.values()) n += c.streams.size; return n; };
function arState() {
  return { running: !!ar.srv, url: ar.url, qr: ar.qr, addrs: lanAddrs(), addrIdx: ar.addrIdx, ask: arCfg().ask !== false, mute: !!arCfg().mute,
    capState: ar.capState, capErr: ar.capErr, level: ar.level, listeners: arListeners(),
    clients: [...ar.clients.values()].map(c => ({ id: c.id, name: c.name, ip: c.ip, state: c.state, listening: c.streams.size > 0 })) };
}
const arPush = () => { const t = tabs.find(x => !x.view.webContents.isDestroyed() && x.view.webContents.getURL().startsWith(AR_URL)); if (t) t.view.webContents.send('msg', { type: 'ar', state: arState() }); };
let arTm = 0; const arPushSoon = () => { if (!arTm) arTm = setTimeout(() => { arTm = 0; arPush(); }, 250); };
async function arMakeUrl() {
  const a = lanAddrs()[ar.addrIdx];
  ar.url = a ? `http://${a.ip}:${ar.port}/${ar.token}/` : '';
  ar.qr = ar.url ? await require('qrcode').toDataURL(ar.url, { margin: 1, width: 400, errorCorrectionLevel: 'M' }) : '';
}
function arSession() { // the hidden capture window has its own session, so websites in tabs are never affected
  const ses = session.fromPartition('audiocap'); if (ses._arSet) return; ses._arSet = true;
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      if (!request.frame || !String(request.frame.url).startsWith(CAP_URL)) return callback({});
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
      if (!sources[0]) return callback({});
      callback({ video: sources[0], audio: arCfg().mute ? 'loopbackWithMute' : 'loopback' }); // the picture is dropped at once; only the sound is used
    } catch { callback({}); }
  });
  ses.setPermissionRequestHandler((wc, perm, cb) => cb(['media', 'display-capture'].includes(perm) && wc.getURL().startsWith(CAP_URL)));
  ses.setPermissionCheckHandler((wc, perm) => ['media', 'display-capture'].includes(perm));
}
const arFriendly = m => /Permission|NotAllowed/i.test(m) ? 'Windows did not allow Quark to capture sound.' : /no audio|NotFound|NotSupported/i.test(m) ? 'Quark could not capture this computer’s sound. This works on Windows 10 and 11.' : 'Could not capture the sound: ' + m.slice(0, 120);
async function arCapStart() {
  if (ar.capState !== 'off') return;
  ar.capState = 'starting'; ar.capErr = ''; arPush();
  try {
    if (!ar.cap || ar.cap.isDestroyed()) {
      arSession();
      ar.cap = new BrowserWindow({ show: false, width: 320, height: 200, webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, partition: 'audiocap' } });
      ar.cap.webContents.setAudioMuted(false);
      await ar.cap.loadURL(CAP_URL);
    }
    const r = await ar.cap.webContents.executeJavaScript(`startCapture(${JSON.stringify({ rate: AR_RATE, test: testMode() && !!process.env.SH_AR_TEST })})`, true);
    if (r && r.error) throw new Error(r.error);
    ar.capState = 'on';
    if (!arListeners()) arSync();
  } catch (err) { ar.capState = 'off'; ar.capErr = arFriendly(String(err.message || err)); }
  arPush();
}
async function arCapStop() {
  clearTimeout(ar.stopTm);
  if (ar.cap && !ar.cap.isDestroyed()) { try { await ar.cap.webContents.executeJavaScript('stopCapture()'); } catch {} try { ar.cap.destroy(); } catch {} }
  ar.cap = null; ar.capState = 'off'; ar.level = 0; arPush();
}
function arSync() { // sound is captured only while at least one phone is listening
  clearTimeout(ar.stopTm);
  if (!ar.srv) return;
  if (arListeners() > 0) { if (ar.capState === 'off') arCapStart(); }
  else if (ar.capState === 'on') ar.stopTm = setTimeout(() => { if (!arListeners()) arCapStop(); }, arCfg().mute ? 4000 : 20000); // a short break (phone app switch, Wi-Fi blip) must not end it
}
function arChunk(buf) {
  for (const c of ar.clients.values()) for (const res of c.streams) { if (res.writableLength > 262144) continue; res.write(buf); } // a phone that falls ~1.4 s behind just skips ahead
}
async function arStart() {
  if (ar.srv) return;
  if (!lanAddrs().length) throw new Error('No Wi-Fi or network connection found. Connect this computer to the same Wi-Fi as the phone, then try again.');
  const srv = shHttp.createServer(arServe);
  srv.requestTimeout = 0; srv.headersTimeout = 60000; srv.keepAliveTimeout = 5000;
  const tryListen = port => new Promise(res => { const bad = () => res(false); srv.once('error', bad); srv.listen(port, '0.0.0.0', () => { srv.removeListener('error', bad); res(true); }); });
  let ok = false; for (let p = 8790; p < 8810 && !ok; p++) ok = await tryListen(p);
  if (!ok && !(await tryListen(0))) throw new Error('Could not open a network port.');
  srv.on('error', () => {});
  ar.srv = srv; ar.port = srv.address().port; ar.token = crypto.randomBytes(12).toString('base64url'); ar.addrIdx = 0; ar.last = Date.now(); ar.clients.clear(); ar.capErr = '';
  await arMakeUrl();
  // while sound is not being captured (nothing playing yet, or capture starting) keep the phone's stream alive with silence, so it never looks dead
  ar.sil = setInterval(() => { if (ar.capState !== 'on' && arListeners()) arChunk(AR_SIL); }, 20);
  ar.idle = setInterval(() => { if (!arListeners() && Date.now() - ar.last > 30 * 60 * 1000) { arStop(); shNotify('Audio Relay stopped', 'Nobody listened for 30 minutes, so it was switched off.'); } }, 60000);
}
async function arStop() {
  clearInterval(ar.idle); clearInterval(ar.sil);
  for (const c of ar.clients.values()) for (const res of c.streams) { try { res.end(); } catch {} }
  if (ar.srv) { try { ar.srv.close(); ar.srv.closeAllConnections && ar.srv.closeAllConnections(); } catch {} }
  ar.srv = null; ar.url = ''; ar.qr = ''; ar.clients.clear();
  await arCapStop();
}
let arPage = null;
function arServe(req, res) {
  const ip = String(req.socket.remoteAddress || '');
  const plain = (code, msg) => { if (!res.headersSent) res.writeHead(code, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); res.end(msg || ''); };
  if (!privIp(ip)) return plain(403);
  let u; try { u = new URL(req.url, 'http://x'); } catch { return plain(400); }
  const parts = u.pathname.split('/').filter(Boolean).map(x => { try { return decodeURIComponent(x); } catch { return x; } });
  const A = Buffer.from(parts[0] || ''), B = Buffer.from(ar.token);
  if (A.length !== B.length || !crypto.timingSafeEqual(A, B)) return plain(404, 'Not found');
  if (parts.length === 1 && !u.pathname.endsWith('/')) { res.writeHead(302, { Location: '/' + ar.token + '/' }); return res.end(); }
  ar.last = Date.now();
  const hdr = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
  const ck = /(?:^|;\s*)qsid=([a-f0-9]{32})/.exec(req.headers.cookie || ''); let c = ck && ar.clients.get(ck[1]);
  if (!c) {
    if (ar.clients.size >= 20) return plain(429, 'Too many devices');
    c = { id: crypto.randomBytes(16).toString('hex'), ip: ip.replace(/^::ffff:/, ''), name: devName(String(req.headers['user-agent'] || '').slice(0, 300)), state: arCfg().ask === false ? 'allowed' : 'pending', streams: new Set() };
    ar.clients.set(c.id, c);
    hdr['Set-Cookie'] = `qsid=${c.id}; Path=/${ar.token}/; HttpOnly; SameSite=Strict; Max-Age=86400`;
    arPush(); if (c.state === 'pending') shNotify('A phone wants to listen', `${c.name} (${c.ip}) – open Quark > Audio Relay to allow it`);
  }
  const json = (code, o) => { res.writeHead(code, { ...hdr, 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  const seg = parts[1] || '';
  if (!seg && req.method === 'GET') {
    try { arPage = arPage || fs.readFileSync(path.join(__dirname, 'arpage.html')); } catch { return plain(500); }
    res.writeHead(200, { ...hdr, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; media-src data: blob:; frame-ancestors 'none'" });
    return res.end(arPage);
  }
  if (seg === 'api' && parts[2] === 'status') return json(200, { state: c.state === 'blocked' ? 'denied' : c.state });
  if (c.state !== 'allowed') return json(403, { error: 'not allowed' });
  if (seg === 'stream' && req.method === 'GET') {
    res.writeHead(200, { ...hdr, 'Content-Type': 'application/octet-stream', 'X-Rate': String(AR_RATE), 'X-Channels': '2', 'Access-Control-Expose-Headers': 'X-Rate, X-Channels' });
    try { req.socket.setNoDelay(true); } catch {}
    c.streams.add(res); arSync(); arPush();
    res.on('close', () => { c.streams.delete(res); arSync(); arPush(); });
    return;
  }
  plain(404);
}
async function arIpc(what, a, e) {
  if (!e.sender.getURL().startsWith(AR_URL)) return {};
  try {
    switch (what) {
      case 'arState': return arState();
      case 'arStart': await arStart(); arPush(); return arState();
      case 'arStop': await arStop(); return arState();
      case 'arAddr': { if (ar.srv && Number.isInteger(a) && a >= 0 && a < lanAddrs().length) { ar.addrIdx = a; await arMakeUrl(); } return arState(); }
      case 'arAsk': arCfg().ask = !!a; settings.save(); return arState();
      case 'arMute': { arCfg().mute = !!a; settings.save(); if (ar.capState === 'on') { await arCapStop(); arSync(); } return arState(); }
      case 'arTestTone': if (testMode() && ar.cap && !ar.cap.isDestroyed()) await ar.cap.webContents.executeJavaScript(`setTone(${a ? 1 : 0})`); return {}; // tests only
      case 'arAllow': { const c = ar.clients.get(String(a && a.id)); if (c) { c.state = a.ok ? 'allowed' : 'blocked'; if (!a.ok) { for (const r of c.streams) { try { r.end(); } catch {} } } } arPush(); return arState(); }
    }
  } catch (err) { return { error: String(err.message || err) }; }
}
function openAudioRelay() {
  const t = tabs.find(x => x.view.webContents.getURL().startsWith(AR_URL));
  if (openPanel) showPanel(null);
  if (t) switchTab(t.id); else newTab(AR_URL, { profile: 'default' });
}


/* ---------- Selection menu (Open / Translate / Copy / Cut / Select all) and Bangla translation of the selected text ---------- */
const isTabWc = wc => tabs.some(t => t.view.webContents === wc);
const trCache = new Map();
function chunkText(t, max) { // cut at line ends / sentence ends so each request stays small and the pieces join back cleanly
  const out = []; let rest = t;
  while (rest.length > max) {
    let i = Math.max(rest.lastIndexOf('\n', max), rest.lastIndexOf('. ', max) + 1, rest.lastIndexOf('। ', max) + 1, rest.lastIndexOf('? ', max) + 1, rest.lastIndexOf('! ', max) + 1);
    if (i < max * 0.4) i = rest.lastIndexOf(' ', max); if (i < max * 0.4) i = max;
    out.push(rest.slice(0, i)); rest = rest.slice(i);
  }
  if (rest) out.push(rest); return out;
}
async function gChunk(c) { // one piece through Google Translate (the language is detected automatically)
  const base = (testMode() && process.env.SH_TRANSLATE_URL) || 'https://translate.googleapis.com/translate_a/single';
  const r = await eNet.fetch(`${base}?client=gtx&sl=auto&tl=bn&dt=t&q=${encodeURIComponent(c)}`, { signal: AbortSignal.timeout(9000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = JSON.parse(new TextDecoder('utf-8').decode(await r.arrayBuffer()));
  const text = (Array.isArray(j[0]) ? j[0] : []).map(x => (x && x[0]) || '').join('');
  if (!text.trim()) throw new Error('empty');
  return { text, from: typeof j[2] === 'string' ? j[2] : '' };
}
async function bChunk(c) { // a second free service, only for a piece the first one could not do (it takes short pieces)
  const base = (testMode() && process.env.SH_TRANSLATE2_URL) || 'https://api.mymemory.translated.net/get';
  let out = '';
  for (const p of chunkText(c, 450)) {
    const r = await eNet.fetch(`${base}?q=${encodeURIComponent(p)}&langpair=Autodetect%7Cbn`, { signal: AbortSignal.timeout(9000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = JSON.parse(new TextDecoder('utf-8').decode(await r.arrayBuffer()));
    out += (j.responseData && j.responseData.translatedText) || '';
  }
  if (!out.trim()) throw new Error('empty');
  return { text: out, from: '' };
}
async function translateAll(text) { // piece by piece; each piece gets three tries before the backup is used for that piece only
  let out = '', from = '';
  for (const c of chunkText(text, 1200)) {
    let r = null;
    for (let i = 0; i < 3 && !r; i++) { try { r = await gChunk(c); } catch (e) { try { fs.appendFileSync(path.join(app.getPath('userData'), 'error.log'), `${new Date().toISOString()} translate (try ${i + 1}, ${c.length} chars): ${e.message || e}${e.cause ? ' / ' + (e.cause.code || e.cause.message) : ''}\n`); } catch {} } }
    if (!r) r = await bChunk(c);
    out += (out && !/\s$/.test(out) && !/^\s/.test(r.text) ? ' ' : '') + r.text; if (!from && r.from) from = r.from;
  }
  return { text: out.trim(), from };
}
const SEP = '\n§§§\n';
let trBusy = 0; const trWait = [];
async function trSlot() { if (trBusy >= 3) await new Promise(r => trWait.push(r)); trBusy++; }
function trDone() { trBusy--; const w = trWait.shift(); if (w) w(); }
/* ---------- Natural Bangla (ভাবানুবাদ) with an AI model: optional, uses the person's own API key ---------- */
const AI_DEFAULT = { claude: 'claude-haiku-5-5', gemini: 'gemini-flash-latest' }, AI_NAME = { claude: 'Claude', gemini: 'Gemini' };
const aiCfg = () => { const c = (settings.get().ai ||= { on: false, provider: 'claude', model: {}, keys: {} }); c.model ||= {}; c.keys ||= {}; return c; };
const aiKey = p => { const k = aiCfg().keys[p]; if (!k || !k.v) return ''; try { return k.enc ? safeStorage.decryptString(Buffer.from(k.v, 'base64')) : Buffer.from(k.v, 'base64').toString('utf8'); } catch { return ''; } };
function aiSetKey(p, key) {
  const c = aiCfg();
  if (!key) { delete c.keys[p]; settings.save(); return; }
  const enc = safeStorage.isEncryptionAvailable();
  c.keys[p] = { enc, v: (enc ? safeStorage.encryptString(key) : Buffer.from(key, 'utf8')).toString('base64') }; settings.save(); // on Windows this is encrypted for this Windows account
}
const aiModel = p => aiCfg().model[p] || AI_DEFAULT[p];
function aiErr(kind, status) { const e = new Error(kind); e.kind = kind; e.status = status; return e; }
const AI_TEXT = { nokey: 'no API key saved', auth: 'the API key was rejected', quota: 'out of credit or request limit reached', bad: 'the model name was not accepted (check it in Settings)', busy: 'the AI service is busy', net: 'could not reach the AI service', format: 'the AI answered in an unexpected form' };
const AI_PROMPT = 'You translate text from web pages into Bangla (বাংলা) the way a skilled human translator would: ভাবানুবাদ, a faithful rendering of the meaning and tone, never word for word. Write natural, fluent, everyday Bangla that a native reader would take for text originally written in Bangla: reorder and rephrase freely, use idiomatic expressions where they fit, and choose the register that suits the text (news, casual, technical, a short button or menu label). Keep proper names, brand and product names, code, URLs, e-mail addresses, numbers, units and emoji as they are (a very well-known name may be written in Bangla script). Never add explanations, notes or quotation marks of your own.';
async function aiCall(prov, system, user, maxTokens) {
  const key = aiKey(prov); if (!key) throw aiErr('nokey');
  const model = aiModel(prov), base = (testMode() && process.env.SH_AI_URL) || '';
  let url, init;
  if (prov === 'claude') {
    url = (base || 'https://api.anthropic.com') + '/v1/messages';
    init = { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }) };
  } else {
    url = (base || 'https://generativelanguage.googleapis.com') + `/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    init = { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { temperature: 0.3, maxOutputTokens: maxTokens, responseMimeType: 'application/json' } }) };
  }
  let r, body;
  try { r = await eNet.fetch(url, { ...init, signal: AbortSignal.timeout(70000) }); body = await r.text(); } catch { throw aiErr('net'); }
  if (!r.ok) {
    const t = r.status, low = body.toLowerCase();
    throw aiErr(t === 401 || t === 403 ? 'auth' : (t === 429 || /credit|quota|billing|exhausted/.test(low)) ? 'quota' : t === 400 || t === 404 ? 'bad' : 'busy', t);
  }
  let j; try { j = JSON.parse(body); } catch { throw aiErr('format'); }
  return prov === 'claude' ? (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('') : (((j.candidates || [])[0] || {}).content || { parts: [] }).parts.map(p => p.text || '').join('');
}
const jsonFrom = (t, open, close) => { t = String(t || '').replace(/```(?:json)?/gi, ''); const a = t.indexOf(open), b = t.lastIndexOf(close); if (a < 0 || b <= a) return null; try { return JSON.parse(t.slice(a, b + 1)); } catch { return null; } };
let aiDown = { until: 0, msg: '' };
const aiNote = () => { const c = aiCfg(); return !c.on ? '' : !aiKey(c.provider) ? AI_TEXT.nokey : (aiDown.until > Date.now() ? aiDown.msg : ''); };
const aiActive = () => { const c = aiCfg(); return c.on && aiKey(c.provider) && Date.now() >= aiDown.until ? c.provider : null; };
function aiFailed(e) { // a bad key or no credit will not fix itself in a minute; a busy service might
  const long = ['auth', 'quota', 'bad', 'nokey'].includes(e.kind);
  aiDown = { until: Date.now() + (long ? 120000 : 15000), msg: AI_TEXT[e.kind] || 'unavailable' };
}
const aiCache = new Map();
async function aiMany(prov, arr, ctx) {
  const res = new Array(arr.length), todo = [];
  arr.forEach((t, i) => { const h = aiCache.get(prov + '|' + t); if (h) res[i] = h; else todo.push(i); });
  if (!todo.length) return res;
  const run = async list => {
    const user = `Page: "${String(ctx.title || '').slice(0, 120)}" (${String(ctx.host || '').slice(0, 80)}).\nTranslate every item of the JSON array below. Reply with ONLY a JSON array of strings, the same length and in the same order: item i is the Bangla translation of item i.\n${JSON.stringify(list)}`;
    const a = jsonFrom(await aiCall(prov, AI_PROMPT, user, 8000), '[', ']');
    if (a && a.length === list.length && a.every(x => typeof x === 'string')) return a;
    if (list.length === 1) throw aiErr('format');
    const mid = list.length >> 1; return [...await run(list.slice(0, mid)), ...await run(list.slice(mid))];   // the answer did not match: split and retry
  };
  const out = await run(todo.map(i => arr[i]));
  todo.forEach((i, k) => { res[i] = out[k].trim(); aiCache.set(prov + '|' + arr[i], res[i]); if (aiCache.size > 3000) aiCache.delete(aiCache.keys().next().value); });
  return res;
}
async function aiOne(prov, text) {
  const user = 'Translate the text below. Reply with ONLY a JSON object {"lang":"<ISO 639-1 code of the original language>","text":"<the Bangla translation>"}. If the text is already Bangla, use "bn" and repeat it unchanged.\nText:\n' + text;
  const o = jsonFrom(await aiCall(prov, AI_PROMPT, user, 8000), '{', '}');
  if (!o || typeof o.text !== 'string' || !o.text.trim()) throw aiErr('format');
  return { text: o.text.trim(), from: typeof o.lang === 'string' ? o.lang : '' };
}

let trFails = 0, trPause = 0; // circuit breaker for whole-page translation: after 3 failed groups in a row, no requests for 15 s
async function translateMany(arr, ctx = {}) {
  const prov = aiActive();
  if (prov) {
    try { return { out: await aiMany(prov, arr, ctx), mode: 'ai', via: AI_NAME[prov] }; }
    catch (e) { aiFailed(e); }                                     // fall back to the basic translation below
  }
  if (Date.now() < trPause) throw new Error('paused');
  try { const out = await translateManyRaw(arr); trFails = 0; return { out, mode: 'basic', note: aiNote() }; }
  catch (e) { if (++trFails >= 3) { trPause = Date.now() + 15000; trFails = 0; } throw e; }
}
async function translateManyRaw(arr) { // many short texts in as few requests as possible; if the answer does not split back cleanly, split the group in two and retry
  const res = new Array(arr.length), todo = [];
  arr.forEach((t, i) => { const h = trCache.get(t); if (h) res[i] = h.text; else todo.push(i); });
  if (!todo.length) return res;
  const texts = todo.map(i => arr[i]);
  const run = async list => {
    if (list.length === 1) return [(await translateAll(list[0])).text];
    const r = await translateAll(list.join(SEP));
    const parts = r.text.split(/\s*§\s*§\s*§\s*/);
    if (parts.length === list.length) return parts.map(x => x.trim());
    const mid = list.length >> 1; return [...await run(list.slice(0, mid)), ...await run(list.slice(mid))];
  };
  const out = await run(texts);
  todo.forEach((i, k) => { res[i] = out[k]; trCache.set(arr[i], { text: out[k], from: '' }); if (trCache.size > 3000) trCache.delete(trCache.keys().next().value); });
  return res;
}
ipcMain.on('pt-off', e => { const t = tabs.find(x => x.view.webContents === e.sender); if (t && t.pt) { t.pt = false; t.view.webContents.send('pt-set', false); push(); } }); // the "Show original" button inside the page
ipcMain.handle('pt-mode', e => (isTabWc(e.sender) && aiActive() ? 'ai' : 'basic'));
ipcMain.handle('pt-init', e => { const t = tabs.find(x => x.view.webContents === e.sender); return !!(t && t.pt); });
ipcMain.handle('pt-tr', async (e, arr, ctx) => {
  if (!isTabWc(e.sender) || !Array.isArray(arr) || arr.length > 40 || arr.some(x => typeof x !== 'string' || x.length > 1500)) return { error: 'bad' };
  await trSlot();
  try { return await translateMany(arr, { title: ctx && ctx.title, host: ctx && ctx.host }); } catch { return { error: 'fail' }; } finally { trDone(); }
});
function togglePageTranslate() {
  const t = tab(); if (!t) return; const u = t.view.webContents.getURL();
  if (!/^https?:/i.test(u)) return;
  t.pt = !t.pt; t.view.webContents.send('pt-set', t.pt); push();
}
ipcMain.handle('qs-cfg', e => (isTabWc(e.sender) ? settings.get().selMenu !== false : false));
ipcMain.handle('qs-translate', async (e, text) => {
  if (!isTabWc(e.sender) || typeof text !== 'string') return { error: 'Not available here.' };
  let t = text.trim(), cut = false; if (!t) return { error: 'Nothing selected.' };
  if (t.length > 5000) { t = t.slice(0, 5000); cut = true; }
  const hit = trCache.get(t + '|' + (aiActive() ? AI_NAME[aiCfg().provider] : 'Google Translate')); if (hit) return { ...hit, cut };
  try {
    let r, via = 'Google Translate', note = '';
    const prov = aiActive();
    if (prov) { try { r = await aiOne(prov, t); via = AI_NAME[prov]; } catch (e) { aiFailed(e); r = null; } }
    if (!r) { r = await translateAll(t); note = aiNote(); }
    r = { ...r, via, note };
    trCache.set(t + '|' + via, r); if (trCache.size > 100) trCache.delete(trCache.keys().next().value);
    return { ...r, cut };
  } catch { return { error: 'Could not translate right now. Check the internet connection and try again.' }; }
});
ipcMain.on('qs-act', (e, act) => {
  if (!isTabWc(e.sender)) return; const wc = e.sender;
  if (act === 'copy') wc.copy(); else if (act === 'cut') wc.cut(); else if (act === 'paste') wc.paste(); else if (act === 'selectAll') wc.selectAll();
});
ipcMain.on('qs-clip', (e, t) => { if (isTabWc(e.sender) && typeof t === 'string' && t.length < 20000) clipboard.writeText(t); });
ipcMain.on('qs-open', (e, a) => {
  const tab = tabs.find(t => t.view.webContents === e.sender); if (!tab || !a) return;
  const link = /^https?:\/\//i.test(String(a.link || '')) ? String(a.link) : '';
  const raw = String(link || a.text || '').trim().slice(0, 2000); if (!raw) return;
  newTab(gate(toUrl(raw)), { profile: tab.profile });
});

/* ---------- Session restore: reopen the tabs that were open last time ---------- */
let sessionReady = false, sesTimer = null;
const sessionFile = () => path.join(app.getPath('userData'), 'session.json');
const SESSION_SKIP = /^app:(warn|add|exit|profile|dl|ytdl|sugg)\.html/;
function sessionTabs() {
  const list = []; let act = -1;
  for (const t of tabs) {
    const wc = t.view.webContents;
    const raw = t.pending || (wc.isDestroyed() ? '' : wc.getURL());
    if (!raw || /^(about:|chrome-error:|devtools:|data:)/.test(raw)) continue;
    let u = raw;
    if (raw.startsWith(APP_BASE)) { u = 'app:' + raw.slice(APP_BASE.length); if (SESSION_SKIP.test(u)) continue; }
    else if (!/^https?:\/\//i.test(raw)) continue;
    if (t.id === active) act = list.length;
    list.push({ u, p: t.profile, t: t.title, i: /^https?:\/\//.test(t.icon || '') ? t.icon : '' });
  }
  return { tabs: list.slice(0, 40), active: act < 0 ? list.length - 1 : Math.min(act, 39) };
}
function saveSessionNow() {
  clearTimeout(sesTimer); sesTimer = null;
  if (!sessionReady || !win || win.isDestroyed()) return;
  try { fs.writeFileSync(sessionFile(), JSON.stringify(sessionTabs())); } catch {}
}
function saveSession() { if (!sessionReady || sesTimer) return; sesTimer = setTimeout(saveSessionNow, 800); }
function restoreSession() {
  if (settings.get().startup === 'new') return false;
  let d; try { d = JSON.parse(fs.readFileSync(sessionFile(), 'utf8')); } catch { return false; }
  const items = [];
  for (const s of (Array.isArray(d.tabs) ? d.tabs : []).slice(0, 40)) {
    let u = String(s.u || '');
    if (u.startsWith('app:')) { const rel = u.slice(4); if (!/^[\w-]+\.html(#[\w-]*)?$/.test(rel) || !fs.existsSync(path.join(__dirname, rel.split('#')[0]))) continue; u = APP_BASE + rel; }
    else if (!/^https?:\/\//i.test(u)) continue;
    items.push({ u, p: profiles().some(x => x.id === s.p) ? s.p : 'default', t: s.t, i: s.i });
  }
  if (!items.length) return false;
  const act = Math.min(Math.max(+d.active || 0, 0), items.length - 1), ids = [];
  items.forEach((s, i) => ids.push(newTab(s.u, { profile: s.p, defer: i !== act, title: s.t, icon: s.i }))); // only the tab in front loads now
  switchTab(ids[act]);
  return true;
}

/* ---------- Search suggestions from your own history (nothing is sent to anyone) ---------- */
const searchStores = {};
const searchOf = id => (searchStores[id] ||= store(id === 'default' ? 'searches' : 'searches-' + id, []));
const SEARCH_PAGE = /google\.[a-z.]+\/search|bing\.com\/search|duckduckgo\.com\/\?|youtube\.com\/results|search\.yahoo\.com\/search/i;
function noteSearch(url, pid) { // remember what you searched for, whichever way you searched
  let q = '';
  try {
    const u = new URL(url), h = u.hostname.replace(/^www\./, '');
    if (/^google\.[a-z.]+$/.test(h) && u.pathname === '/search') q = u.searchParams.get('q');
    else if (h === 'bing.com' && u.pathname === '/search') q = u.searchParams.get('q');
    else if (h === 'duckduckgo.com' && u.pathname === '/') q = u.searchParams.get('q');
    else if (h === 'youtube.com' && u.pathname === '/results') q = u.searchParams.get('search_query');
    else if (h === 'search.yahoo.com' && u.pathname.startsWith('/search')) q = u.searchParams.get('p');
  } catch {}
  q = (q || '').trim().slice(0, 120); if (!q) return;
  const st = searchOf(pid), l = st.get(), i = l.findIndex(x => x.q.toLowerCase() === q.toLowerCase());
  if (i >= 0) { l[i].n = (l[i].n || 1) + 1; l[i].t = Date.now(); l.unshift(l.splice(i, 1)[0]); } else l.unshift({ q, n: 1, t: Date.now() });
  l.length = Math.min(l.length, 500); st.save();
}
function suggest(q, pid) {
  q = String(q || '').trim(); if (!q || q.length > 100 || settings.get().suggest === false) return [];
  const lq = q.toLowerCase(), out = [], seen = new Set();
  const add = (type, text, sub, key) => { if (out.length < 8 && !seen.has(key)) { seen.add(key); out.push({ type, text: String(text).slice(0, 140), sub: String(sub || '').slice(0, 160) }); } };
  const searches = searchOf(pid).get();
  searches.filter(x => x.q.toLowerCase().startsWith(lq) && x.q.toLowerCase() !== lq).slice(0, 4).forEach(x => add('search', x.q, '', 's:' + x.q.toLowerCase()));
  bookmarks.get().filter(b => ((b.title || '') + ' ' + b.url).toLowerCase().includes(lq)).slice(0, 2).forEach(b => add('bookmark', b.title || b.url, b.url, 'u:' + b.url));
  for (const h of hist(pid).get()) { if (out.length >= 8) break; if (!SEARCH_PAGE.test(h.url) && ((h.title || '') + ' ' + h.url).toLowerCase().includes(lq)) add('history', h.title || h.url, h.url, 'u:' + h.url); }
  searches.filter(x => x.q.toLowerCase().includes(lq)).slice(0, 3).forEach(x => add('search', x.q, '', 's:' + x.q.toLowerCase()));
  return out;
}
const sgNet = new Map(); // typed text -> { t, list }  (kept for a minute so retyping is instant)
const looksLikeUrl = q => /^[a-z][\w+.-]*:\/\//i.test(q) || q.includes('/') || /^\S+\.\S{2,}$/.test(q) || /^\d{1,3}(\.\d{1,3}){3}/.test(q);
async function onlineSuggest(q) { // what Google suggests for this text; never sent for addresses, and only if the person left it on
  q = String(q || '').trim();
  const st = settings.get();
  if (!q || q.length > 100 || st.suggest === false || st.suggestNet === false || looksLikeUrl(q)) return [];
  const key = q.toLowerCase(), c = sgNet.get(key);
  if (c && Date.now() - c.t < 60000) return c.list;
  try {
    const base = (testMode() && process.env.SH_SUGGEST_URL) || 'https://suggestqueries.google.com/complete/search';
    const r = await eNet.fetch(`${base}?client=firefox&hl=${encodeURIComponent(app.getLocale() || 'en')}&q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(2500) });
    if (!r.ok) return [];
    const j = JSON.parse(new TextDecoder('utf-8').decode(await r.arrayBuffer()));
    const list = (Array.isArray(j) && Array.isArray(j[1]) ? j[1] : []).filter(x => typeof x === 'string' && x.trim()).map(x => x.trim().slice(0, 140)).slice(0, 8);
    sgNet.set(key, { t: Date.now(), list }); if (sgNet.size > 200) sgNet.delete(sgNet.keys().next().value);
    return list;
  } catch { return []; }
}
function mergeSg(local, online, q) { // a few of your own matches first, then the web's suggestions
  const out = local.slice(0, 3), seen = new Set(out.map(x => (x.type === 'search' ? x.text : x.sub || x.text).toLowerCase())), lq = q.trim().toLowerCase();
  for (const t of online) { if (out.length >= 8) break; const k = t.toLowerCase(); if (k === lq || seen.has(k)) continue; seen.add(k); out.push({ type: 'search', text: t, sub: '' }); }
  return out;
}
const sg = { win: null, ready: false, list: [], sel: -1, rect: null, q: '', tm: 0 };
const sgSend = () => { if (sg.win && !sg.win.isDestroyed() && sg.ready) sg.win.webContents.send('msg', { type: 'sg', list: sg.list, sel: sg.sel }); };
function sgHide() { sg.list = []; sg.sel = -1; sg.q = ''; clearTimeout(sg.tm); if (sg.win && !sg.win.isDestroyed() && sg.win.isVisible()) sg.win.hide(); }
function sgUpdate() {
  if (!sg.list.length || !sg.rect || !win || win.isDestroyed()) return sgHide();
  if (!sg.win || sg.win.isDestroyed()) {
    sg.ready = false;
    sg.win = new BrowserWindow({ parent: win, frame: false, focusable: false, show: false, skipTaskbar: true, resizable: false, movable: false, minimizable: false, maximizable: false,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#262d3f' : '#ffffff', webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    sg.win.setMenu(null);
    sg.win.on('closed', () => { sg.win = null; });
    sg.win.webContents.once('did-finish-load', () => { sg.ready = true; sgSend(); });
    sg.win.loadFile('sugg.html');
  }
  const cb = win.getContentBounds(), r = sg.rect;
  sg.win.setBounds({ x: Math.round(cb.x + r.x), y: Math.round(cb.y + r.y + r.h + 3), width: Math.max(260, Math.round(r.w)), height: Math.min(sg.list.length, 8) * 40 + 14 });
  sgSend();
  if (!sg.win.isVisible()) sg.win.showInactive();
}

/* ---------- Sidebar ---------- */
function showPanel(id) {
  if (openPanel && panels[openPanel]) win.contentView.removeChildView(panels[openPanel]);
  openPanel = id;
  if (id) { lastPanel = id; win.contentView.addChildView(panels[id]); }
  layout(); push();
  (id ? panels[id].webContents : cur())?.focus();
}

function togglePanel(id) {
  if (id === 'livetv') { openLiveTv(); return; }
  if (id === 'phone') { openPhone(); return; }
  if (id === 'share') { openShare(); return; }
  if (id === 'audio') { openAudioRelay(); return; }
  if (openPanel === id) return showPanel(null);
  const it = side().find(s => s.id === id); if (!it) return;
  if (!panels[id]) {
    const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } }), wc = view.webContents;
    panels[id] = view;
    wc.setWebRTCIPHandlingPolicy('default_public_interface_only');
    wc.setWindowOpenHandler(openHandler);
    wc.on('page-favicon-updated', (_, icons) => {
      if (icons[0] && it.icon !== icons[0]) { it.icon = icons[0]; settings.save(); push(); }
    });
    for (const ev of ['did-finish-load', 'did-navigate', 'did-navigate-in-page']) wc.on(ev, () => { if (view._pw) panelZoom(view, view._pw); });
    wc.loadURL(it.url);
  }
  showPanel(id);
}

function addSide(s) {
  const raw = String(s).trim(); if (!raw) return;
  const url = /^https?:\/\//i.test(raw) ? raw : 'https://' + raw;
  let host; try { host = new URL(url).hostname; } catch { return; }
  if (!host.includes('.')) return;
  const n = host.replace(/^(www|web|app)\./, '').split('.')[0];
  const hue = [...host].reduce((a, c) => a + c.charCodeAt(0), 0) * 37 % 360;
  const it = { id: 's' + Date.now(), name: n[0].toUpperCase() + n.slice(1), url, color: `hsl(${hue} 55% 42%)` };
  side().push(it); settings.save();
  togglePanel(it.id);
}

function removeSide(id) {
  const list = side(), i = list.findIndex(s => s.id === id);
  if (i < 0) return;
  list.splice(i, 1); settings.save();
  if (openPanel === id) showPanel(null);
  if (lastPanel === id) lastPanel = null;
  if (panels[id]) { panels[id].webContents.close(); delete panels[id]; }
  push();
}

function sideMenu(id) {
  const it = side().find(s => s.id === id); if (!it) return;
  Menu.buildFromTemplate([
    { label: 'Open in new tab', click: () => (id === 'livetv' ? openLiveTv() : id === 'phone' ? openPhone() : id === 'share' ? openShare() : id === 'audio' ? openAudioRelay() : newTab(it.url)) },
    { label: 'Remove from sidebar', click: () => removeSide(id) }
  ]).popup({ window: win });
}

function addDialog(mode = 'sidebar') {
  const d = new BrowserWindow({ parent: win, modal: true, width: 440, height: 190, resizable: false,
    minimizable: false, maximizable: false, title: 'Add to sidebar', icon: ICON, backgroundColor: '#171b24',
    webPreferences: { preload: PRELOAD } });
  d.setMenu(null);
  if (mode === 'profile') d.on('closed', () => { pendingGmail = false; });
  d.loadFile('add.html', { hash: mode });
}

/* ---------- Home page shortcuts ---------- */
function refreshNewtabs() { tabs.forEach(t => { if (t.view.webContents.getURL() === NEWTAB) t.view.webContents.reload(); }); }

function addShortcut(s) {
  const raw = String(s).trim(); if (!raw) return;
  const url = /^https?:\/\//i.test(raw) ? raw : 'https://' + raw;
  let host; try { host = new URL(url).hostname; } catch { return; }
  if (!host.includes('.')) return;
  const n = host.replace(/^(www|web|app)\./, '').split('.')[0];
  const hue = [...host].reduce((a, c) => a + c.charCodeAt(0), 0) * 37 % 360;
  shortcuts().push({ name: n[0].toUpperCase() + n.slice(1), url, color: `hsl(${hue} 55% 42%)` });
  settings.save(); refreshNewtabs();
}

function shortcutMenu(i) {
  const it = shortcuts()[i]; if (!it) return;
  Menu.buildFromTemplate([
    { label: 'Open in new tab', click: () => newTab(it.url) },
    { label: 'Remove shortcut', click: () => { shortcuts().splice(i, 1); settings.save(); refreshNewtabs(); } }
  ]).popup({ window: win });
}

/* ---------- Extensions ---------- */
let extensions;
const extDir = () => path.join(app.getPath('userData'), 'Extensions');
const tabOf = wc => tabs.find(t => t.view.webContents === wc);

function setupExtensions(ses) {
  extensions = new ElectronChromeExtensions({
    session: ses,
    createTab: async d => { newTab(d.url || NEWTAB, { profile: 'default' }); return [cur(), win]; },
    selectTab: wc => { const t = tabOf(wc); if (t) switchTab(t.id); },
    removeTab: wc => { const t = tabOf(wc); if (t) closeTab(t.id); },
    createWindow: async () => win
  });
  ElectronChromeExtensions.handleCRXProtocol(ses);
}

async function loadExtensions(ses) {
  try { await installChromeWebStore({ session: ses, extensionsPath: extDir(), beforeInstall: confirmInstall }); } catch (e) { console.error('Web Store:', e.message); }
  const st = settings.get(), off = st.extOff || [];
  for (const p of st.unpacked || []) {
    if (off.some(o => o.path === p)) continue;
    try { await ses.extensions.loadExtension(p, { allowFileAccess: true }); } catch (e) { console.error('Extension failed:', p, e.message); }
  }
  for (const o of off) if (ses.extensions.getExtension(o.id)) await ses.extensions.removeExtension(o.id);
  push();
}

function extList() {
  const on = session.defaultSession.extensions.getAllExtensions().map(e =>
    ({ id: e.id, name: e.name, version: e.version, description: e.manifest?.description || '', enabled: true }));
  return [...on, ...(settings.get().extOff || []).map(o => ({ id: o.id, name: o.name, version: o.version, description: '', enabled: false }))];
}

async function extAction(what, a) {
  const ses = session.defaultSession, st = settings.get();
  try {
    if (what === 'extInstall') {
      const id = (String(a).match(/[a-p]{32}/) || [])[0];
      if (!id) return { error: 'Paste an extension ID or a Chrome Web Store link.' };
      const ok = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Cancel', 'Install extension'], defaultId: 0, cancelId: 0,
        message: 'Install this extension?', detail: `Extension ID: ${id}\n\nExtensions can read and change the pages you visit, including your email. Only install extensions you trust.` });
      if (ok.response !== 1) return {};
      await installExtension(id, { session: ses, extensionsPath: extDir() });
    } else if (what === 'extUnpacked') {
      const r = await dialog.showOpenDialog(win, { title: 'Choose the extension folder', properties: ['openDirectory'] });
      if (r.canceled || !r.filePaths[0]) return {};
      await ses.extensions.loadExtension(r.filePaths[0], { allowFileAccess: true });
      st.unpacked = [...new Set([...(st.unpacked || []), r.filePaths[0]])]; settings.save();
    } else if (what === 'extToggle') {
      const e = ses.extensions.getExtension(a);
      if (e) {
        st.extOff = [...(st.extOff || []), { id: e.id, name: e.name, version: e.version, path: e.path }]; settings.save();
        await ses.extensions.removeExtension(e.id);
      } else {
        const o = (st.extOff || []).find(x => x.id === a);
        if (o) { st.extOff = st.extOff.filter(x => x.id !== a); settings.save(); await ses.extensions.loadExtension(o.path, { allowFileAccess: true }); }
      }
    } else if (what === 'extRemove') {
      const e = ses.extensions.getExtension(a), o = (st.extOff || []).find(x => x.id === a), p = e?.path || o?.path || '';
      st.extOff = (st.extOff || []).filter(x => x.id !== a);
      st.unpacked = (st.unpacked || []).filter(x => x !== p);
      settings.save();
      if (p.startsWith(extDir())) await uninstallExtension(a, { session: ses, extensionsPath: extDir() });
      else if (e) await ses.extensions.removeExtension(a);
    }
  } catch (err) { return { error: String(err.message || err) }; }
  push();
  return {};
}

/* ---------- IPC ---------- */
ipcMain.on('cmd', (e, c, a) => {
  if (!trusted(e)) return;
  const wc = cur();
  switch (c) {
    case 'go': sgHide(); wc?.loadURL(gate(toUrl(String(a)))); break;
    case 'proceed': proceed(wc, a); break;
    case 'back': wc?.navigationHistory.goBack(); break;
    case 'forward': wc?.navigationHistory.goForward(); break;
    case 'reload': if (wc) { if (wc.isLoading()) wc.stop(); else wc.reload(); } break;
    case 'new': newTab(); break;
    case 'close': closeTab(a); break;
    case 'switch': switchTab(a); break;
    case 'star': toggleBookmark(); break;
    case 'pageTranslate': togglePageTranslate(); break;
    case 'shield': toggleAdblock(); break;
    case 'internal': openInternal(a); break;
    case 'menu': showMenu(a); break;
    case 'home': wc?.loadURL(NEWTAB); break;
    case 'profile': showProfileCard(a); break;
    case 'pm': {
      const k = a?.k, t = tab();
      if (pcard && !pcard.isDestroyed()) pcard.close();
      if (k === 'tab') newTab(NEWTAB, { profile: a.id });
      else if (k === 'add') addGmailFlow(t);
      else if (k === 'new') addDialog('profile');
      else if (k === 'gmail') newTab('https://mail.google.com');
      else if (k === 'acct') newTab('https://myaccount.google.com');
      else if (k === 'manage') openInternal('settings');
      break;
    }
    case 'sg': {
      if (settings.get().suggest === false || !a || !a.rect || !isFinite(a.rect.x + a.rect.y + a.rect.w + a.rect.h)) { sgHide(); break; }
      sg.rect = { x: +a.rect.x, y: +a.rect.y, w: +a.rect.w, h: +a.rect.h };
      const q = String(a.q || ''), pid = tab()?.profile || 'default';
      sg.list = suggest(q, pid); sg.sel = -1; sgUpdate(); // (an empty list hides the popup, which also resets sg.q, so set it afterwards)
      sg.q = q; clearTimeout(sg.tm);
      if (q.trim()) sg.tm = setTimeout(async () => { // then add what the web suggests
        const on = await onlineSuggest(q);
        if (!on.length || sg.q !== q || !sg.rect) return;
        sg.list = mergeSg(suggest(q, pid), on, q); sgUpdate();
      }, 120);
      break;
    }
    case 'sgMove': {
      const n = sg.list.length; if (!n) break;
      sg.sel = ((sg.sel + 1 + (a > 0 ? 1 : -1) + (n + 1)) % (n + 1)) - 1; sgSend();
      const sl = sg.list[sg.sel]; win.webContents.send('msg', { type: 'sg-fill', text: sl ? (sl.type === 'search' ? sl.text : sl.sub) : null }); break;
    }
    case 'sgHide': sgHide(); break;
    case 'sgPick': { const sl = sg.list[+a]; if (sl) { const target = sl.type === 'search' ? sl.text : sl.sub; sgHide(); win.webContents.send('msg', { type: 'sg-done' }); cur()?.loadURL(gate(toUrl(target))); } break; }
    case 'dlcard': showDlCard(a && isFinite(a.x) && isFinite(a.y) ? { x: +a.x, y: +a.y } : dlRect); break;
    case 'dlrect': if (a && isFinite(a.x) && isFinite(a.y)) dlRect = { x: +a.x, y: +a.y }; break;
    case 'dlcardSize': if (dcard && !dcard.isDestroyed() && e.sender === dcard.webContents) dcard.setContentSize(410, Math.min(Math.max(Math.round(+a) || 120, 120), 560)); break;
    case 'dlAct': {
      const d = downloads.find(x => x.id === a?.id); if (!d) break;
      const inDl = d.path && path.resolve(d.path).startsWith(path.resolve(app.getPath('downloads')));
      if (a.k === 'open' && d.state === 'completed' && inDl) shell.openPath(d.path);
      else if (a.k === 'show' && inDl) shell.showItemInFolder(d.path);
      else if (a.k === 'cancel' && d.state === 'progressing') d.cancel();
      break;
    }
    case 'pcardSize': if (pcard && !pcard.isDestroyed() && e.sender === pcard.webContents) pcard.setContentSize(340, Math.min(Math.max(Math.round(+a) || 200, 160), 660)); break;
    case 'google': addGmailFlow(tab()); break;
    case 'pfNew': addDialog('profile'); break;
    case 'checkUpdates': checkUpdates(true); break;
    case 'ltStage': { const t = tabs.find(x => x.view.webContents.id === e.sender.id); if (t && a && isFinite(a.x + a.y + a.w + a.h)) { live.tabId = t.id; live.rect = +a.w > 2 && +a.h > 2 ? { x: +a.x, y: +a.y, w: +a.w, h: +a.h } : null; placeLive(); } break; }
    case 'ltNext': liveNext(); break;
    case 'arChunk': if (ar.cap && e.sender === ar.cap.webContents && a) arChunk(Buffer.from(a)); break;
    case 'arLevel': if (ar.cap && e.sender === ar.cap.webContents) { ar.level = +a || 0; arPushSoon(); } break;
    case 'arEnded': if (ar.cap && e.sender === ar.cap.webContents) { ar.capErr = 'Windows stopped the sound capture.'; arCapStop(); } break;
    case 'ltCtl': {
      const k = a && a.k;
      if (k === 'pause') mpvSend(['cycle', 'pause']).catch(() => {});
      else if (k === 'mute') mpvSend(['cycle', 'mute']).catch(() => {});
      else if (k === 'vol') { const v = Math.max(0, Math.min(130, Math.round(+a.v) || 0)); liveCfg().volume = v; settings.save(); mpvSend(['set_property', 'volume', v]).catch(() => {}); }
      else if (k === 'fs') liveFs(!live.fs);
      else if (k === 'stop') { liveStop(false); livePush(); }
      break;
    }
    case 'ytShow': if (typeof a === 'string' && path.resolve(a).startsWith(path.resolve(app.getPath('downloads')))) shell.showItemInFolder(a); break;
    case 'ytClose': if (ytWin && !ytWin.isDestroyed() && e.sender === ytWin.webContents) ytWin.close(); break;
    case 'pfAdd': { const gm = pendingGmail, p = addProfile(a); BrowserWindow.fromWebContents(e.sender)?.close(); if (p) newTab(gm ? GOOGLE_LOGIN : NEWTAB, { profile: p.id }); break; }
    case 'exitDo': {
      const st = settings.get(), o = { cookies: !!a?.cookies, history: !!a?.history, cache: !!a?.cache };
      if (a?.remember) { st.exitAsk = false; st.exitAuto = o; } settings.save();
      BrowserWindow.fromWebContents(e.sender)?.close(); finishExit(o); break;
    }
    case 'exitCancel': BrowserWindow.fromWebContents(e.sender)?.close(); break;
    case 'side': togglePanel(a); break;
    case 'sideToggle': if (openPanel) showPanel(null); else { const id = lastPanel || side()[0]?.id; if (id) togglePanel(id); } break;
    case 'sideAdd': addDialog(); break;
    case 'scNew': addDialog('shortcut'); break;
    case 'scAdd': addShortcut(a); BrowserWindow.fromWebContents(e.sender)?.close(); break;
    case 'scMenu': shortcutMenu(a); break;
    case 'sideMenu': sideMenu(a); break;
    case 'sbAdd': addSide(a); BrowserWindow.fromWebContents(e.sender)?.close(); break;
  }
});

const pf = e => (tabs.find(t => t.view.webContents.id === e.sender.id) || tab() || {}).profile || 'default';
ipcMain.handle('data', (e, what, a) => {
  if (!trusted(e)) return [];
  const d = downloads[a];
  switch (what) {
    case 'history': return hist(pf(e)).get();
    case 'profiles': return profiles();
    case 'pcard': return cardData(false);
    case 'pcardRefresh': return cardData(true);
    case 'profileDel': return profileDelete(a);
    case 'perms': return Object.entries(perms()).flatMap(([o, m]) => Object.entries(m).map(([p, v]) => ({ origin: o, perm: p, value: v })));
    case 'permReset': {
      if (a === 'all') settings.get().perms = {};
      else { const [o, p] = String(a).split('|'); if (perms()[o]) { delete perms()[o][p]; if (!Object.keys(perms()[o]).length) delete perms()[o]; } }
      settings.save(); break;
    }
    case 'getExit': return { ask: settings.get().exitAsk !== false, auto: settings.get().exitAuto || {} };
    case 'setExitAsk': settings.get().exitAsk = !!a; if (!a) settings.get().exitAuto = {}; settings.save(); break;
    case 'about': return { version: app.getVersion(), built: new Date(BUILT).toDateString(), age: ageDays(), chromium: process.versions.chrome, electron: process.versions.electron };
    case 'getTheme': return theme();
    case 'shortcuts': return shortcuts();
    case 'ytTools': return { ready: toolsMissing().length === 0, missing: toolsMissing().map(k => TOOL_INFO[k]) };
    case 'ytInstall': return (async () => { try { for (const n of toolsMissing()) await installTool(n, (got, total) => sendYt({ type: 'install', tool: TOOL_INFO[n].name, got, total })); return {}; } catch (err) { return { error: String(err.message || err) }; } })();
    case 'ytInfo': return ytInfo(a);
    case 'ytStart': { const r = ytStart(a || {}); if (!r.error) setTimeout(() => { if (ytWin && !ytWin.isDestroyed()) ytWin.close(); setTimeout(() => showDlCard(dlRect), 250); }, 800); return r; }
    case 'dlList': return downloads.map(dlView);
    case 'dlClear': { for (let i = downloads.length - 1; i >= 0; i--) if (downloads[i].state !== 'progressing') downloads.splice(i, 1); dlChanged(); return downloads.map(dlView); }
    case 'ytCancel': ytCancel(a); break;
    case 'ytUpdate': return ytUpdate();
    case 'ltInit': { const t = tabs.find(x => x.view.webContents.id === e.sender.id); if (t) live.tabId = t.id; placeLive(); return { mpv: fs.existsSync(toolPath('mpv')), sources: liveCfg().sources.map(s => ({ id: s.id, name: s.name, type: s.type })), separate: !!liveCfg().separate, st: { ...live.st, fs: live.fs } }; }
    case 'ltInstall': return (async () => { try { await installMpv((got, total) => sendLt({ type: 'lt-install', got, total })); return {}; } catch (err) { return { error: String(err.message || err) }; } })();
    case 'ltAdd': return liveAdd(a && a.url, a && a.name).then(r => r, err => ({ error: String(err.message || err) }));
    case 'ltRemove': { const L = liveCfg(), gone = L.sources.find(x => x.id === a); if (gone && LIVE_DEFAULTS.some(d => d.host === hostOf(gone.url))) (L.dropped ||= []).push(hostOf(gone.url)); L.sources = L.sources.filter(x => x.id !== a); delete liveCache[a]; try { fs.rmSync(path.join(liveDir(), a + '.json'), { force: true }); } catch {} settings.save(); break; }
    case 'ltRefresh': return liveLoad(liveCfg().sources.find(x => x.id === a) || {}, true).then(l => ({ count: l.length }), err => ({ error: String(err.message || err) }));
    case 'ltChannels': return liveList(a && a.src, a || {}).catch(err => ({ error: String(err.message || err), total: 0, all: 0, groups: [], items: [] }));
    case 'ltFav': { const k = a.src + '|' + a.k, F = liveCfg().favs, i = F.indexOf(k); if (i >= 0) F.splice(i, 1); else F.push(k); settings.save(); break; }
    case 'ltPlay': return livePlay(a && a.src, a && a.k).then(() => ({}), err => { live.st.error = String(err.message || err); livePush(); return { error: live.st.error }; });
    case 'ltMode': liveCfg().separate = !!a; settings.save(); liveStop(false); if (live.proc) { try { live.proc.kill(); } catch {} } placeLive(); break;
    case 'phInit': case 'phInstall': case 'phDevices': case 'phDiscover': case 'phPair': case 'phConnect': case 'phUsbWifi': case 'phStart': case 'phStop': case 'phForget': case 'phQrStart': case 'phQrPoll': case 'phQrStop': case 'phDiag': case 'phFirewall': return phHandle(what, a);
    case 'shState': case 'shStart': case 'shStop': case 'shAddr': case 'shAsk': case 'shAdd': case 'shAddPaths': case 'shRemove': case 'shAllow': case 'shOpen': case 'shShow': case 'shFolder': return shIpc(what, a, e);
    case 'arState': case 'arStart': case 'arStop': case 'arAddr': case 'arAsk': case 'arMute': case 'arAllow': case 'arTestTone': return arIpc(what, a, e);
    case 'suggest': return suggest(a, pf(e));
    case 'suggestMore': { const q = String(a || ''), p = pf(e); return onlineSuggest(q).then(on => (on.length ? mergeSg(suggest(q, p), on, q) : [])); }
    case 'getSuggestNet': return settings.get().suggestNet !== false;
    case 'getSelMenu': return settings.get().selMenu !== false;
    case 'getAi': { const c = aiCfg(); return { on: !!c.on, provider: c.provider === 'gemini' ? 'gemini' : 'claude', model: { claude: aiModel('claude'), gemini: aiModel('gemini') }, has: { claude: !!aiKey('claude'), gemini: !!aiKey('gemini') } }; }
    case 'setAi': { const c = aiCfg(); c.on = !!(a && a.on); if (a && (a.provider === 'claude' || a.provider === 'gemini')) c.provider = a.provider; for (const p of ['claude', 'gemini']) { const m = String((a && a.model && a.model[p]) || '').trim(); if (/^[\w.\-:]{1,80}$/.test(m)) c.model[p] = m; } aiDown = { until: 0, msg: '' }; settings.save(); break; }
    case 'setAiKey': { const p = a && a.provider, k = String((a && a.key) || '').trim(); if ((p === 'claude' || p === 'gemini') && k.length <= 400) { aiSetKey(p, k); aiDown = { until: 0, msg: '' }; } break; }
    case 'testAi': return (async () => { const p = aiCfg().provider; try { const a = jsonFrom(await aiCall(p, AI_PROMPT, 'Translate every item of the JSON array below. Reply with ONLY a JSON array of strings, the same length and order.\n["Good morning, how are you today?"]', 300), '[', ']'); return a && typeof a[0] === 'string' ? { ok: true, sample: a[0] } : { error: AI_TEXT.format }; } catch (e) { return { error: (AI_TEXT[e.kind] || 'failed') + (e.status ? ' (HTTP ' + e.status + ')' : '') }; } })();
    case 'setSelMenu': settings.get().selMenu = !!a; settings.save(); for (const t of tabs) { try { t.view.webContents.send('qs-cfg', !!a); } catch {} } break;
    case 'setSuggestNet': settings.get().suggestNet = !!a; settings.save(); break;
    case 'recentSearches': return settings.get().suggest === false ? [] : searchOf(pf(e)).get().slice(0, 6).map(x => ({ type: 'search', text: x.q, sub: '' }));
    case 'getStartup': return settings.get().startup || 'continue';
    case 'setStartup': settings.get().startup = a === 'new' ? 'new' : 'continue'; settings.save(); break;
    case 'getSuggest': return settings.get().suggest !== false;
    case 'setSuggest': settings.get().suggest = !!a; settings.save(); if (!a) sgHide(); break;
    case 'clearSearches': for (const p of profiles()) { const sr = searchOf(p.id); sr.get().length = 0; sr.save(); } break;
    case 'getYt': return !!settings.get().ytAds;
    case 'setYt': settings.get().ytAds = !!a; settings.save(); break;
    case 'getDark': return settings.get().darkSites !== false;
    case 'setDark': settings.get().darkSites = !!a; settings.save(); break;
    case 'extList': return extList();
    case 'extInstall': case 'extUnpacked': case 'extToggle': case 'extRemove': return extAction(what, a);
    case 'setTheme': setTheme(a); break;
    case 'bookmarks': return bookmarks.get();
    case 'downloads': return downloads.map(({ name, received, total, state }) => ({ name, received, total, state }));
    case 'clearHistory': { const h = hist(pf(e)); h.get().length = 0; h.save(); const sr = searchOf(pf(e)); sr.get().length = 0; sr.save(); break; }
    case 'rmBookmark': { const b = bookmarks.get(), k = b.findIndex(x => x.url === a); if (k >= 0) b.splice(k, 1); bookmarks.save(); push(); break; }
    case 'dlOpen': if (d?.state === 'completed') shell.openPath(d.path); break;
    case 'dlShow': if (d) shell.showItemInFolder(d.path); break;
    case 'dlCancel': if (d?.state === 'progressing') d.cancel(); break;
  }
  return [];
});

/* ---------- Start ---------- */
app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  const ses = ensureSession('default');
  setupExtensions(ses);
  createWindow();
  loadExtensions(ses);
  setupAdblock().catch(err => console.error('Ad blocker failed to load:', err));
  loadBadHosts().catch(() => {});
  setTimeout(staleWarning, 4000);
  setTimeout(() => { const t = new Date().toDateString(); if (settings.get().lastUpd !== t) { settings.get().lastUpd = t; settings.save(); checkUpdates(false); } }, 20000);
});
app.on('window-all-closed', () => app.quit());
