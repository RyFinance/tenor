// shell.js — the frame around every page: header tabs, command bar, watchlist, ticket host, footer,
// command palette, trackpad gestures and keys. Pages load on demand from ./pages/<id>.js.
import {
  S, PAGES, GROUPS, pageOf, on, emit, refreshState, go, setSym, select, f, esc, load, save, setTheme, isDark, tellApp,
  volRow, tickers, isTicker, api, parseRoute, routeFor, toggleStar, isStarred,
} from "./core.js";
import { toast, keepScroll, loading, empty } from "./ui.js";

const $ = id => document.getElementById(id);
const mods = new Map();        // page id → promise of its module
const modNow = new Map();      // page id → module, once loaded
const roots = new Map();       // page id → its <div class="page">
let cur = null;                // visible page id
const tabOrder = PAGES.filter(p => p.group !== "hidden").map(p => p.id);

/* ---------- pages ---------- */

function loadPage(id) {
  if (!mods.has(id)) {
    mods.set(id, import(`./pages/${id}.js`)
      .then(m => m.default || { missing: true, error: "the module has no default export" })
      .catch(e => { console.error(`page "${id}" did not load:`, e); return { missing: true, error: String(e?.message || e) }; })
      .then(m => { modNow.set(id, m); return m; }));
  }
  return mods.get(id);
}

const depends = (id, evt) => (modNow.get(id)?.deps || []).includes(evt) || (evt === "sym" && pageOf(id)?.group === "sym");
const sleep = ms => new Promise(r => setTimeout(r, ms));
let queue = Promise.resolve();

/** Ask the visible page to draw itself. Renders run one after another; a page that hangs is given 10 seconds. */
function render(reason) {
  const page = cur;
  if (!page) return queue;
  queue = queue.then(async () => {
    if (page !== cur) return;
    const mod = await loadPage(page), root = roots.get(page);
    if (page !== cur) return;
    if (mod.missing) { root.innerHTML = empty(`${pageOf(page).label} is not built yet`, esc(mod.error || "")); return; }
    if (!S.latest || !S.state) {
      const st = S.state;
      root.innerHTML = st?.refreshing ? loading(`First download in progress ${st.progress || ""}`)
        : empty("No data yet", S.err ? esc(S.err) : "Press Refresh to download the option chains (about two minutes).");
      return;
    }
    try {
      await Promise.race([keepScroll(root, () => mod.render(root, { reason, sub: $("sub"), bar: $("bar-r") })), sleep(10000)]);
    } catch (e) {
      console.error(`page "${page}" failed to draw:`, e);
      root.innerHTML = empty(`${pageOf(page).label} could not be drawn`, esc(String(e?.message || e)));
    }
  });
  return queue;
}

async function show(id, dir = 0) {
  if (!pageOf(id)) id = "monitor";
  if (id !== cur) {
    const prev = cur;
    if (prev) {
      try { modNow.get(prev)?.leave?.(); } catch (e) { console.error(e); }
      roots.get(prev).hidden = true;
    }
    cur = id;
    S.page = id;
    save("page", id);
    for (const el of [$("sub"), $("bar-r")]) { el.innerHTML = ""; el.__map = {}; }
    let root = roots.get(id);
    if (!root) {
      root = document.createElement("div");
      root.className = "page";
      root.dataset.page = id;
      root.innerHTML = loading();
      $("main").append(root);
      roots.set(id, root);
    }
    root.hidden = false;
    root.classList.remove("in-l", "in-r");
    if (dir) { void root.offsetWidth; root.classList.add(dir > 0 ? "in-r" : "in-l"); }
    drawTabs();
    setTitle();
    emit("page");
  }
  return render("show");
}

function setTitle() {
  const p = pageOf(cur);
  document.title = `${p?.group === "sym" ? S.sym + " · " : ""}${p?.label || "Tenor"} · Tenor`;
  tellApp();
}

function onRoute(dir = 0) {
  const r = parseRoute();
  if (r.sym) setSym(r.sym);
  const page = r.page || cur || load("page", "monitor");
  if (page !== cur) show(page, dir); else render("show");
}

/** Open a ticker: on a page that follows the selected ticker just switch it, otherwise go to its overview. */
function openSym(sym, page) {
  sym = String(sym).toUpperCase();
  if (!isTicker(sym)) return toast(`${sym} is not in the universe`, "bad");
  if (page) return go(page, sym);
  if (pageOf(cur)?.group === "sym") return go(cur, sym);
  if (depends(cur, "sym")) { setSym(sym); return; }
  go("overview", sym);
}

function step(d) {
  const i = tabOrder.indexOf(cur), j = i + d;
  if (i < 0 || j < 0 || j >= tabOrder.length) return;
  const h = routeFor(tabOrder[j], S.sym);
  pendingDir = d;
  location.hash = h;
}
let pendingDir = 0;

/* ---------- header tabs ---------- */

function drawTabs() {
  let h = "", last = "";
  for (const p of PAGES) {
    if (p.group === "hidden") continue;
    if (p.group !== last) {
      if (last) h += `<span class="tab-sep"></span>`;
      if (p.group === "sym") h += `<span class="tab-sym" title="The selected ticker. Type another in the command bar, or click one in the watchlist.">${esc(S.sym)}</span>`;
      last = p.group;
    }
    h += `<button class="tab${p.id === cur ? " on" : ""}" data-page="${p.id}" title="${esc(p.label)}${p.key ? ` (${p.key})` : ""}">${esc(p.label)}${p.key ? `<span class="k">${p.key}</span>` : ""}</button>`;
  }
  const tabs = $("tabs");
  tabs.innerHTML = h;
  tabs.querySelector(".tab.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/* ---------- watchlist ---------- */

function drawSide() {
  const side = $("side");
  if (!S.latest?.vol) { side.innerHTML = loading("Loading the universe"); return; }
  const shut = S.prefs.collapsed || {}, seen = new Set(), groups = [];
  groups.push(["Watchlist", (S.prefs.starred || []).filter(isTicker), true]);
  for (const [name, syms] of GROUPS) {
    const have = syms.filter(isTicker);
    have.forEach(s => seen.add(s));
    if (have.length) groups.push([name, have]);
  }
  const other = tickers().filter(t => !seen.has(t));
  if (other.length) groups.push(["Other", other]);
  let h = `<div class="wl-h"><span class="l">Symbol</span><span>Last</span><span title="Change since the previous close">Chg</span><span title="At-the-money implied volatility of the expiry nearest 30 days">IV 30d</span></div>`;
  for (const [name, syms, star] of groups) {
    h += `<div class="grp${shut[name] ? " shut" : ""}" data-grp="${esc(name)}"><b>${esc(name)}</b><i>${syms.length}</i></div>`;
    if (shut[name]) continue;
    if (star && !syms.length) { h += `<div class="wl-none">Press S to pin the selected ticker here</div>`; continue; }
    for (const s of syms) {
      const v = volRow(s);
      h += `<div class="wl${s === S.sym ? " on" : ""}" data-sym="${s}" title="${esc(s)}: click to open, right-click to pin">`
        + `<b>${s}${v.cheap ? `<span class="bdg" title="${v.cheap} contracts priced below their smile">${v.cheap}</span>` : ""}</b>`
        + `<span>${f.px(v.spot)}</span><span class="${f.cls(v.chg1d)}">${f.spct(v.chg1d)}</span>`
        + `<span>${f.ok(v.atm30) ? (v.atm30 * 100).toFixed(1) : f.DASH}</span></div>`;
    }
  }
  const top = side.scrollTop;
  side.innerHTML = h;
  side.scrollTop = top;
}

/* ---------- footer ---------- */

function drawFoot() {
  const st = S.state, lt = S.latest;
  if (!st) { $("foot").innerHTML = `<span><i class="dot"></i>${esc(S.err || "Connecting to the engine")}</span>`; return; }
  const left = [
    `<span><i class="dot ${st.refreshing ? "busy" : st.market_open ? "live" : ""}"></i>${st.refreshing ? `Refreshing ${esc(st.progress || "")}` : st.market_open ? "Market open" : "Market closed"}</span>`,
    st.last_run ? `<span title="When the option chains were last downloaded">Data ${f.time(st.last_run)} ET · ${f.ago(st.last_run)}</span>` : `<span>No data yet</span>`,
    lt?.counts ? `<span>${f.int(lt.counts.tickers)} tickers · ${f.int(lt.counts.quotes)} quotes</span>` : "",
    `<span title="Contracts that passed the liquidity filters and were priced against their smile">${f.int(st.candidates)} candidates</span>`,
    lt && f.ok(lt.rate) ? `<span title="Risk-free rate used for pricing${lt.rate_src ? ": " + esc(lt.rate_src) : ""}">r ${f.pct(lt.rate, 2)}</span>` : "",
    `<span class="mut">Quotes are delayed about 15 minutes</span>`,
    S.err ? `<span class="down" title="${esc(S.err)}">Engine error: ${esc(S.err.slice(0, 60))}</span>` : "",
  ];
  const w = st.week || {};
  const right = [
    `<span title="Each Monday's ranking is frozen and scored against random contracts">${w.locked ? `Week of ${f.date(w.start)} locked` : `Next lock ${esc(w.next_lock || "")}`}</span>`,
    `<span><kbd>⌘K</kbd>commands</span>`, `<span><kbd>?</kbd>help</span>`,
  ];
  $("foot").innerHTML = left.filter(Boolean).join("") + `<span class="r">${right.join("")}</span>`;
  $("refresh").disabled = !!st.refreshing;
  $("refresh").textContent = st.refreshing ? `Refreshing ${st.progress || ""}` : "Refresh";
}

/* ---------- ticket (right panel) ---------- */

let ticket = null;             // module, or false if it failed to load
async function drawTicket(reason) {
  const el = $("ticket");
  if (ticket === null) {
    ticket = await import("./ticket.js").then(m => m.default || false)
      .catch(e => { console.error("the ticket did not load:", e); return false; });
  }
  if (!S.latest) { el.innerHTML = ""; return; }
  if (ticket) {
    try { await ticket.render(el, { reason }); return; } catch (e) { console.error("the ticket failed to draw:", e); }
  }
  const c = S.sel, v = volRow(S.sym);
  el.innerHTML = c
    ? `<div class="tk-h"><div class="sym">${esc(c.t)} ${f.strike(c.k)} ${c.cp === "C" ? "call" : "put"}<small>${f.dateY(c.e)}</small></div></div>`
      + `<div class="ba"><div class="bid"><span>BID</span><b>${f.px(c.bid)}</b></div><div class="x">${f.px(c.ask - c.bid)}</div><div class="ask"><span>ASK</span><b>${f.px(c.ask)}</b></div></div>`
    : `<div class="tk-h"><div class="sym">${esc(S.sym)}<small>${v ? f.px(v.spot) : ""}</small></div><div class="sub2">Select a contract to see its ticket.</div></div>`;
}

/* ---------- command bar ---------- */

const ALIAS = {
  MON: "monitor", MONITOR: "monitor", HOME: "monitor", VOL: "vol", VOLS: "vol", SCREEN: "screener", SCREENER: "screener", SCR: "screener",
  SHOTS: "shots", SHOT: "shots", LONG: "shots", LS: "shots", FLOW: "flow", ACTIVE: "flow", OV: "overview", OVERVIEW: "overview", DES: "overview",
  GP: "overview", CHAIN: "chain", OMON: "chain", OPT: "chain", SURF: "surface", SURFACE: "surface", SKEW: "surface", SMILE: "surface",
  BUILD: "builder", BUILDER: "builder", STRAT: "builder", BOOK: "book", POS: "book", REC: "record", RECORD: "record", HELP: "help",
};

function runCmd(text) {
  const words = String(text).trim().toUpperCase().split(/\s+/).filter(Boolean);
  if (!words.length) return;
  let sym = null, page = null;
  for (const w of words) {
    if (isTicker(w)) sym = w;
    else if (ALIAS[w]) page = ALIAS[w];
    else if (w === "R" || w === "REFRESH") return refreshNow();
    else if (w === "THEME") return setTheme(isDark() ? "light" : "dark");
    else return toast(`"${w}" is not a ticker in the universe or a page. Press ⌘K to see everything.`, "bad");
  }
  if (sym && !page) return openSym(sym);
  go(page, sym || undefined);
}

/* ---------- command palette ---------- */

let palIdx = 0, palList = [];
function palItems() {
  const items = [];
  for (const p of PAGES) items.push({ kind: "Page", label: p.label + (p.group === "sym" ? ` · ${S.sym}` : ""), hint: p.key ? `key ${p.key}` : "", run: () => go(p.id) });
  for (const t of tickers()) {
    const v = volRow(t);
    items.push({ kind: "Ticker", label: t, hint: `${f.px(v.spot)} · IV ${f.iv(v.atm30)}${v.cheap ? ` · ${v.cheap} cheap` : ""}`, run: () => openSym(t) });
  }
  items.push({ kind: "Action", label: "Refresh the data now", hint: "R", run: refreshNow });
  items.push({ kind: "Action", label: `Switch to the ${isDark() ? "light" : "dark"} theme`, hint: "T", run: () => setTheme(isDark() ? "light" : "dark") });
  items.push({ kind: "Action", label: `${isStarred(S.sym) ? "Unpin" : "Pin"} ${S.sym} ${isStarred(S.sym) ? "from" : "to"} the watchlist`, hint: "S", run: () => toggleStar(S.sym) });
  if (S.sel) items.push({ kind: "Action", label: "Clear the selected contract", hint: "Esc", run: () => select(null) });
  return items;
}
function drawPal() {
  const q = $("pal-in").value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  palList = palItems().filter(it => q.every(w => (it.kind + " " + it.label).toLowerCase().includes(w)));
  if (q.length) palList.sort((a, b) => (b.label.toLowerCase().startsWith(q[0]) ? 1 : 0) - (a.label.toLowerCase().startsWith(q[0]) ? 1 : 0));
  palIdx = Math.min(palIdx, Math.max(0, palList.length - 1));
  $("pal-list").innerHTML = palList.length
    ? palList.map((it, i) => `<div class="pi${i === palIdx ? " on" : ""}" data-i="${i}"><span>${it.kind}</span>${esc(it.label)}<em>${esc(it.hint || "")}</em></div>`).join("")
    : `<div class="pi"><span></span>Nothing matches</div>`;
  $("pal-list").querySelector(".pi.on")?.scrollIntoView({ block: "nearest" });
}
const palOpen = () => !$("pal").hidden;
function openPal() {
  if (palOpen()) return;
  $("pal").hidden = false;
  $("pal-in").value = "";
  palIdx = 0;
  drawPal();
  $("pal-in").focus();
}
function closePal() { $("pal").hidden = true; $("pal-in").blur(); }
function runPal(i) {
  const it = palList[i];
  closePal();
  if (it) it.run();
}

/* ---------- refresh and polling ---------- */

async function refreshNow() {
  try {
    const r = await api("/api/refresh", {});
    toast(r.started ? "Downloading fresh chains. This takes a few minutes." : "A refresh is already running.");
  } catch (e) { toast("The engine did not answer.", "bad"); }
  poll();
}

let pollTimer = 0;
async function poll() {
  clearTimeout(pollTimer);
  try { await refreshState(); } catch (e) { S.err = "The engine is not answering"; drawFoot(); }
  pollTimer = setTimeout(poll, S.state?.refreshing ? 3000 : 15000);
}

/* ---------- gestures ---------- */

function scrollerX(el, dx) {         // is there something under the pointer that can still scroll sideways?
  for (; el && el !== document.body; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1) {
      const ox = getComputedStyle(el).overflowX;
      if ((ox === "auto" || ox === "scroll") && (dx > 0 ? el.scrollLeft < el.scrollWidth - el.clientWidth - 1 : el.scrollLeft > 0)) return true;
    }
  }
  return false;
}
function atTop(el) {                 // nothing under the pointer is scrolled down
  for (; el && el !== document.body; el = el.parentElement) if (el.scrollTop > 0) return false;
  return true;
}
const PULL = 520;                    // pixels of continuous two-finger pull, at the top, to open the palette

function wireGestures() {
  let accX = 0, lastX = 0, cool = 0, pull = 0, topAt = 0, lastY = 0;
  const hint = $("pull");
  const setPull = v => {
    pull = v;
    const t = Math.min(1, v / PULL);
    hint.style.opacity = t > 0.08 ? String(t) : "0";
    hint.style.transform = `translate(-50%, ${-50 + 50 * t}px)`;
  };
  window.addEventListener("wheel", e => {
    const now = performance.now(), ax = Math.abs(e.deltaX), ay = Math.abs(e.deltaY);
    if (palOpen()) { if (e.deltaY > 30 && !e.target.closest?.("#pal-list")) closePal(); return; }
    if (ax > ay * 1.4 && ax > 1) {                        // sideways: next / previous page
      setPull(0);
      if (e.target.closest?.("#side, #ticket, .hdr, .bar") || scrollerX(e.target, e.deltaX)) return;
      if (now - lastX > 250) accX = 0;
      lastX = now;
      accX += e.deltaX;
      if (now > cool && Math.abs(accX) > 150) { cool = now + 650; step(accX > 0 ? 1 : -1); accX = 0; }
      return;
    }
    // Pulling down at the top opens the command palette. Deliberately stiff: the page must already be resting at the
    // top (so the momentum of scrolling up never counts), a pause in the gesture starts over, each event counts for at
    // most 25px (momentum spikes don't jump it), and it takes a long, continuous pull to fire.
    if (e.deltaY < 0 && e.target.closest?.("#main") && atTop(e.target)) {
      if (now - lastY > 180) { topAt = now; setPull(0); }
      lastY = now;
      if (now - topAt > 450) setPull(pull + Math.min(25, -e.deltaY));
      if (pull > PULL) { setPull(0); cool = now + 1200; openPal(); }
    } else if (pull) setPull(0);
  }, { passive: true });
  let tx = 0, ty = 0;
  window.addEventListener("touchstart", e => { tx = e.touches[0].clientX; ty = e.touches[0].clientY; }, { passive: true });
  window.addEventListener("touchend", e => {
    const dx = e.changedTouches[0].clientX - tx, dy = e.changedTouches[0].clientY - ty;
    if (Math.abs(dx) > 90 && Math.abs(dx) > Math.abs(dy) * 2 && !scrollerX(e.target, -dx)) step(dx < 0 ? 1 : -1);
  }, { passive: true });
}

/* ---------- keys ---------- */

function navTable() {
  const root = roots.get(cur);
  const hosts = [...(root?.querySelectorAll(".tbl-wrap[data-nav]") || [])].map(w => w.parentElement).filter(h => h.__tbl?.handle);
  return (hosts.find(h => h.querySelector("tr.on")) || hosts[0])?.__tbl.handle || null;
}
function wireKeys() {
  window.addEventListener("keydown", e => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); palOpen() ? closePal() : openPal(); return; }
    if (palOpen()) {
      if (e.key === "Escape") closePal();
      else if (e.key === "ArrowDown") { e.preventDefault(); palIdx = Math.min(palIdx + 1, palList.length - 1); drawPal(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); palIdx = Math.max(palIdx - 1, 0); drawPal(); }
      else if (e.key === "Enter") { e.preventDefault(); runPal(palIdx); }
      return;
    }
    if (typing) { if (e.key === "Escape") e.target.blur(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    try { if (modNow.get(cur)?.key?.(e)) { e.preventDefault(); return; } } catch (err) { console.error(err); }
    const byKey = PAGES.find(p => p.key && p.key === e.key);
    if (byKey) { go(byKey.id); return; }
    switch (e.key) {
      case "/": e.preventDefault(); $("cmd").focus(); $("cmd").select(); break;
      case "?": go(cur === "help" ? load("back", "monitor") : (save("back", cur), "help")); break;
      case "r": case "R": refreshNow(); break;
      case "t": case "T": setTheme(isDark() ? "light" : "dark"); break;
      case "s": case "S": toast(toggleStar(S.sym) ? `${S.sym} pinned to the watchlist` : `${S.sym} unpinned`); break;
      case "ArrowRight": case "]": step(1); break;
      case "ArrowLeft": case "[": step(-1); break;
      case "ArrowDown": case "j": if (navTable()?.move(1)) e.preventDefault(); break;
      case "ArrowUp": case "k": if (navTable()?.move(-1)) e.preventDefault(); break;
      case "Escape": if (S.sel) select(null); break;
      default: break;
    }
  });
}

/* ---------- wiring ---------- */

function wire() {
  $("tabs").addEventListener("click", e => {
    const t = e.target.closest("[data-page]");
    if (t) go(t.dataset.page);
    else if (e.target.closest(".tab-sym")) { $("cmd").focus(); $("cmd").select(); }
  });
  $("tabs").addEventListener("wheel", e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) $("tabs").scrollLeft += e.deltaY; }, { passive: true });
  $("side").addEventListener("click", e => {
    const g = e.target.closest("[data-grp]");
    if (g) {
      const c = { ...(S.prefs.collapsed || {}) };
      c[g.dataset.grp] = !c[g.dataset.grp];
      S.prefs.collapsed = c;
      save("prefs", S.prefs);
      drawSide();
      return;
    }
    const r = e.target.closest("[data-sym]");
    if (r) openSym(r.dataset.sym);
  });
  $("side").addEventListener("dblclick", e => {
    const r = e.target.closest("[data-sym]");
    if (r) go("overview", r.dataset.sym);
  });
  $("side").addEventListener("contextmenu", e => {
    const r = e.target.closest("[data-sym]");
    if (!r) return;
    e.preventDefault();
    toast(toggleStar(r.dataset.sym) ? `${r.dataset.sym} pinned to the watchlist` : `${r.dataset.sym} unpinned`);
  });
  // tickers and page links anywhere in a page:  <a data-sym="NVDA" data-go="chain">  or  <a data-go="vol">
  document.addEventListener("click", e => {
    if (e.target.closest("#side")) return;
    const a = e.target.closest("[data-sym], [data-go]");
    if (!a || a.closest("#pal")) return;
    if (a.dataset.sym) { e.preventDefault(); openSym(a.dataset.sym, a.dataset.go || undefined); }
    else if (a.dataset.go) { e.preventDefault(); go(a.dataset.go); }
  });
  $("cmd").addEventListener("keydown", e => {
    if (e.key === "Enter") { runCmd($("cmd").value); $("cmd").value = ""; $("cmd").blur(); }
  });
  $("refresh").addEventListener("click", refreshNow);
  $("help").addEventListener("click", () => go("help"));
  $("theme").addEventListener("click", () => setTheme(isDark() ? "light" : "dark"));
  document.querySelector(".brand").addEventListener("click", () => go("monitor"));
  $("pal").addEventListener("mousedown", e => { if (e.target === $("pal")) closePal(); });
  $("pal-in").addEventListener("input", () => { palIdx = 0; drawPal(); });
  $("pal-list").addEventListener("click", e => { const it = e.target.closest("[data-i]"); if (it) runPal(+it.dataset.i); });
  window.addEventListener("hashchange", () => { const d = pendingDir; pendingDir = 0; onRoute(d); });
  wireGestures();
  wireKeys();

  on("route", () => onRoute(0));
  on("data", () => { drawSide(); drawFoot(); render("data"); drawTicket("data"); });
  on("tick", drawFoot);
  on("sym", () => {
    drawSide();
    drawTabs();
    setTitle();
    if (pageOf(cur)?.group === "sym") history.replaceState(null, "", routeFor(cur, S.sym));
    if (depends(cur, "sym")) render("sym");
    drawTicket("sym");
  });
  for (const evt of ["sel", "legs", "book", "prefs"]) {
    on(evt, () => {
      if (evt === "prefs") drawSide();
      if (depends(cur, evt)) render(evt);
      drawTicket(evt);
    });
  }
  on("theme", () => { $("theme").textContent = isDark() ? "☀" : "☾"; if (depends(cur, "theme")) render("theme"); });
}

async function init() {
  wire();
  $("theme").textContent = isDark() ? "☀" : "☾";
  drawTabs();
  drawFoot();
  try { await refreshState(); } catch (e) { S.err = "The engine is not answering"; drawFoot(); }
  const r = parseRoute();
  if (r.sym) setSym(r.sym);
  await show(r.page || load("page", "monitor"));
  await queue;
  await drawTicket("show");
  if (!load("tip", 0)) { save("tip", 1); toast("Swipe sideways to change page. Pull down, or press ⌘K, for commands."); }
  window.__tenorReady = true;
  pollTimer = setTimeout(poll, S.state?.refreshing ? 3000 : 15000);
}

init();
