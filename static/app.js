"use strict";

const $ = (sel) => document.querySelector(sel);
const app = $("#app");

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/* Case and accents flattened, matching names.fold() on the server. Nobody hunting
   for Géricault stops to type the accents, and half our sources can't spell them
   anyway. NFD splits an "é" into "e" + a combining mark; the range drops the mark. */
function fold(s) {
  return String(s == null ? "" : s).normalize("NFD")
    .replace(/[̀-ͯ]/g, "").toLowerCase();
}

/* ============================== session ============================== */

let SESSION = { user: null, needs_setup: false, public: false };
function role() { return SESSION.user ? SESSION.user.role : null; }
function isOwner() { return role() === "owner"; }
function canCurate() { return role() === "owner" || role() === "curator"; }
// The public "snapshot" deployment: anyone may browse anonymously, and all
// authoring/download tools are gone (fed instead by the owner's Pull button).
function isPublic() { return !!SESSION.public; }
function setUser(u) {
  SESSION = Object.assign({}, SESSION, { user: u, needs_setup: false });
}

// Owner-set wordmark (from /api/session), shown in the tab + header.
function siteTitle() { return (SESSION.site_title || "").trim() || "The Gallery"; }
function siteEyebrow() { return (SESSION.site_eyebrow || "").trim(); }
function siteShort() { return (SESSION.site_short || "").trim(); }
function applyTitle() {
  const t = siteTitle(), eb = siteEyebrow();
  document.title = t;                       // the tab always gets the real name
  const name = document.querySelector(".brand-name.full");
  if (name) name.textContent = t;
  // The phone wordmark. Falls back to the full title when no short one is set,
  // so a narrow header is never blank — CSS picks which of the two is on show.
  const compact = document.querySelector(".brand-name.compact");
  if (compact) compact.textContent = siteShort() || t;
  // Two-tier wordmark: the eyebrow is optional, so collapse it when unset
  // rather than leaving an empty gold line above the title.
  const e = document.querySelector(".brand-eyebrow");
  if (e) { e.textContent = eb; e.hidden = !eb; }
  // Dropping the eyebrow makes the header shorter, and anything sticking to its
  // underside (the Settings index) has to know by how much — otherwise the page
  // scrolls through the gap between them.
  const bar = $("#topbar");
  if (bar) document.documentElement.style.setProperty("--topbar-h", bar.offsetHeight + "px");
}

/* The footer carries the wordmark and the size of the collection. Hidden until
   there's a gallery to describe — the login wall and setup get a bare page. */
function renderFoot() {
  const f = $("#foot");
  if (!f) return;
  const c = SESSION.counts;
  if (!c) { f.hidden = true; return; }
  const parts = [c.artists + (c.artists === 1 ? " painter" : " painters"),
                 c.works + (c.works === 1 ? " work" : " works"),
                 "maintained with care"];
  f.querySelector(".foot-mark").textContent =
    [siteEyebrow(), siteTitle()].filter(Boolean).join(" ");
  f.querySelector(".foot-stats").textContent = parts.join(" · ");
  f.hidden = false;
}

/* Every view's content sits in this container; the home hero deliberately
   renders outside it so it can span the full width of the window. */
function page(html, cls) {
  return '<div class="page' + (cls ? " " + cls : "") + '">' + html + "</div>";
}

/* The phone menu: nav and the user chip fold behind the three lines rather than
   stacking down the page. Desktop never sees it — the panel is a media query. */
function setNavOpen(open) {
  const bar = $("#topbar"), btn = $("#navtoggle");
  if (!bar || !btn) return;
  bar.classList.toggle("navopen", open);
  btn.setAttribute("aria-expanded", String(open));
}

function wireNavToggle() {
  const btn = $("#navtoggle");
  if (!btn) return;
  btn.addEventListener("click", () => setNavOpen(!$("#topbar").classList.contains("navopen")));
  // Tapping outside the open panel should shut it, but not a tap inside it.
  document.addEventListener("click", (e) => {
    if (!$("#topbar").classList.contains("navopen")) return;
    if (e.target.closest("#topbar")) return;
    setNavOpen(false);
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") setNavOpen(false); });
}

async function api(path, opts) {
  const r = await fetch(path, opts);
  if (!r.ok) {
    let msg = r.status + " " + r.statusText, body = null;
    try { body = await r.json(); if (body && body.error) msg = body.error; } catch (e) {}
    // A 401 while we thought we were signed in means the session lapsed — drop to login.
    if (r.status === 401 && SESSION.user) {
      SESSION.user = null;
      renderNav();
      loginView();
    }
    const err = new Error(msg);
    err.status = r.status;
    err.body = body;      // keep the payload: failures carry detail worth showing
    throw err;
  }
  return r.json();
}

function errbox(e) {
  app.innerHTML = page('<div class="errbox">Something went wrong: ' + esc(e.message || e) + "</div>");
}

/* Cache-busting image URLs: ?v=<mtime> names an exact rendering, so the browser
   may cache it forever (the server marks versioned image URLs immutable) yet
   refetches when the file changes. A picture the server converts to sRGB says so
   too, or a browser would keep the muted copy it fetched before there was any
   converting. thumb = grid, view = fullscreen (screen-sized), orig = full
   resolution. */
function imgVer(w) { return "?v=" + Math.floor(w.mtime || 0) + (w.to_srgb ? "-srgb" : ""); }
function thumbSrc(w) { return "/thumb/" + w.id + imgVer(w); }
function viewSrc(w) { return "/img/" + w.id + imgVer(w); }
function origSrc(w) { return "/orig/" + w.id + imgVer(w); }

/* ============================== router ============================== */

let pollTimer = null;
function stopPolling() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }
function ensurePolling() { if (!pollTimer) pollTimer = setInterval(refreshJobs, 1500); }

/* multi-select state for deleting / collecting works; reset whenever the route changes */
const SEL = { on: false, ids: new Set() };
function resetSel() { SEL.on = false; SEL.ids.clear(); }

function setNav(which) {
  document.querySelectorAll("#mainnav a").forEach((a) => {
    a.classList.toggle("active", a.dataset.nav === which);
  });
}

function renderNav() {
  const nav = $("#mainnav"), ub = $("#userbox");
  if (!nav || !ub) return;
  // Private box with nobody signed in: the whole site sits behind the login wall.
  // Public box: anyone may browse, so we still build the nav for anonymous visitors.
  if (!SESSION.user && !isPublic()) { nav.innerHTML = ""; ub.innerHTML = ""; return; }
  // The walk leads the nav — it's the front-of-house experience — though the
  // landing page itself is still Artists.
  const links = [
    ["#/museum", "museum", "Walk the Museum"],
    ["#/", "home", "Artists"],
    ["#/browse/era", "browse", "Browse"],
    ["#/connections", "connections", "Connections"],
    ["#/collections", "collections", "Collections"],
  ];
  if (isOwner()) links.push(["#/settings", "settings", "Settings"]);
  // No "Add artist" on the public snapshot — even for the owner. It's a nav link
  // now rather than a filled button: gold is wayfinding here, not a call to action.
  if (isOwner() && !isPublic()) links.push(["#/add", "add", "Add artist"]);
  nav.innerHTML = links.map(([href, key, label]) =>
    '<a href="' + href + '" data-nav="' + key + '">' + esc(label) + "</a>").join("") +
    '<span class="nav-div" aria-hidden="true"></span>';
  if (SESSION.user) {
    const u = SESSION.user;
    ub.innerHTML =
      '<span class="who"><span class="uname">' + esc(u.username) + "</span>" +
      '<span class="role-badge ' + esc(u.role) + '">' + esc(u.role) + "</span></span>" +
      '<button id="logout" class="linkbtn">Log out</button>';
    $("#logout").addEventListener("click", doLogout);
  } else {
    // Anonymous visitor on the public site: offer sign-in (accounts are invite-only).
    ub.innerHTML = '<a href="#/login" class="signin">Sign in</a>';
  }
}

/* Re-read the session and repaint the chrome. Used after any sign-in/out, since
   who you are decides the nav, and whether you may see the collection at all
   decides whether the footer has counts to show. */
async function refreshSession() {
  try {
    SESSION = await (await fetch("/api/session")).json();
  } catch (e) {
    SESSION = { user: null, needs_setup: false };
  }
  applyTitle();
  renderNav();
  renderFoot();
}

async function doLogout() {
  try { await api("/api/logout", { method: "POST" }); } catch (e) {}
  setUser(null);
  await refreshSession();
  route();
}

function goHome() {
  if (location.hash && location.hash !== "#/" && location.hash !== "#") location.hash = "#/";
  else route();
}

function route() {
  closeViewer();
  muTeardown();               // leaving #/museum stops its loop and listeners
  stopPolling();
  resetSel();
  setNavOpen(false);          // a nav tap navigates AND closes the menu behind it
  // Split the query off first: #/connections?artist=…&mode=map deep-links the map.
  const raw = location.hash.slice(1) || "/";
  const qi = raw.indexOf("?");
  const query = new URLSearchParams(qi < 0 ? "" : raw.slice(qi + 1));
  const segs = (qi < 0 ? raw : raw.slice(0, qi))
    .split("/").filter(Boolean).map(decodeURIComponent);
  // Accepting an invite works with no session, in either mode — check it first.
  if (segs[0] === "invite" && segs[1]) return acceptInviteView(segs[1]);
  // Auth gates: first-run setup, then the login wall — but the public snapshot
  // lets anyone browse without an account.
  if (SESSION.needs_setup) return setupView();
  if (!SESSION.user && !isPublic()) return loginView();

  window.scrollTo(0, 0);
  if (segs.length === 0) return homeView();
  if (segs[0] === "login") return SESSION.user ? void goHome() : loginView();
  if (segs[0] === "artist" && segs[1]) return artistView(segs[1]);
  if (segs[0] === "browse") return browseView(segs[1] || "era", segs[2] || null);
  if (segs[0] === "connections")
    return connectionsView(query.get("artist"), query.get("mode"));
  if (segs[0] === "collections") return collectionsView();
  if (segs[0] === "collection" && segs[1]) {
    if (segs[2] === "walk") {
      return segs[3] === "arrange"
        ? collectionRoomArrangeView(segs[1])
        : collectionWalkView(segs[1]);
    }
    return collectionView(segs[1]);
  }
  if (segs[0] === "museum")
    return (segs[1] === "arrange" && isOwner()) ? museumArrangeView() : museumView();
  // Adding art doesn't exist on the public box, even for the owner.
  if (segs[0] === "add") return (isOwner() && !isPublic()) ? addView(segs[1] || "") : void goHome();
  if (segs[0] === "settings") return isOwner() ? settingsView(segs[1] || "") : void goHome();
  homeView();
}
window.addEventListener("hashchange", route);

async function boot() {
  try {
    const r = await fetch("/api/session");
    SESSION = await r.json();
  } catch (e) {
    SESSION = { user: null, needs_setup: false };
  }
  applyTitle();
  renderNav();
  renderFoot();
  wireNavToggle();
  route();
}

/* ============================== auth views ============================== */

/* `title` is plain text and gets escaped here — callers must NOT pre-escape it,
   or an apostrophe in the site name arrives as a visible &#39;. `sub` is trusted
   markup (it carries <b> and links). */
function authShell(title, sub, formHtml) {
  renderNav();
  app.innerHTML =
    '<div class="authwrap"><div class="authcard">' +
    "<h1>" + esc(title) + "</h1>" +
    (sub ? '<p class="sub">' + sub + "</p>" : "") +
    formHtml + "</div></div>";
}

function setupView() {
  authShell(
    "Welcome to " + siteTitle(),
    "Create the first account — the <b>Owner</b>, who runs the gallery and adds everyone else.",
    '<form class="authform" id="setupform">' +
    "<label>Username<input id=\"su-user\" autocomplete=\"username\"></label>" +
    "<label>Password<input id=\"su-pass\" type=\"password\" autocomplete=\"new-password\"></label>" +
    "<label>Confirm password<input id=\"su-pass2\" type=\"password\" autocomplete=\"new-password\"></label>" +
    '<button type="submit" class="cta-btn">Create Owner account</button>' +
    '<p class="formmsg err" id="su-msg"></p></form>');
  $("#setupform").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#su-msg");
    const u = $("#su-user").value.trim(), p = $("#su-pass").value, p2 = $("#su-pass2").value;
    if (p !== p2) { msg.textContent = "The two passwords don't match."; return; }
    try {
      const r = await api("/api/setup", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: u, password: p }),
      });
      setUser(r.user);
      await refreshSession();
      goHome();
    } catch (err) { msg.textContent = err.message; }
  });
  $("#su-user").focus();
}

function loginView() {
  authShell(
    siteTitle(),
    "Please sign in to continue.",
    '<form class="authform" id="loginform">' +
    "<label>Username<input id=\"li-user\" autocomplete=\"username\"></label>" +
    "<label>Password<input id=\"li-pass\" type=\"password\" autocomplete=\"current-password\"></label>" +
    '<button type="submit" class="cta-btn">Sign in</button>' +
    '<p class="formmsg err" id="li-msg"></p></form>');
  $("#loginform").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#li-msg");
    try {
      const r = await api("/api/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: $("#li-user").value.trim(), password: $("#li-pass").value }),
      });
      setUser(r.user);
      await refreshSession();
      goHome();
    } catch (err) { msg.textContent = err.message; }
  });
  $("#li-user").focus();
}

/* Accept an owner-issued invite: pick a username + password and the account is
   created with the invited role, then signed in. Reachable with no session. */
async function acceptInviteView(token) {
  let inv;
  try {
    inv = (await api("/api/invite/" + encodeURIComponent(token))).invite;
  } catch (e) {
    authShell("Invitation",
      "",
      '<p class="sub">' + esc(e.message || "This invite link is no longer valid.") + "</p>" +
      '<p style="margin-top:14px"><a href="#/">Go to the gallery</a></p>');
    return;
  }
  authShell(
    "Join " + siteTitle(),
    "You've been invited as a <b>" + esc(inv.role) + "</b>" +
      (inv.email ? " — " + esc(inv.email) : "") + ". Pick a username and password.",
    '<form class="authform" id="acceptform">' +
    "<label>Username<input id=\"iv-user\" autocomplete=\"username\"></label>" +
    "<label>Password<input id=\"iv-pass\" type=\"password\" autocomplete=\"new-password\"></label>" +
    "<label>Confirm password<input id=\"iv-pass2\" type=\"password\" autocomplete=\"new-password\"></label>" +
    '<button type="submit" class="cta-btn">Create account</button>' +
    '<p class="formmsg err" id="iv-msg"></p></form>');
  $("#acceptform").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#iv-msg");
    const u = $("#iv-user").value.trim(), p = $("#iv-pass").value, p2 = $("#iv-pass2").value;
    if (p !== p2) { msg.textContent = "The two passwords don't match."; return; }
    try {
      const r = await api("/api/invite/accept", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token, username: u, password: p }),
      });
      setUser(r.user);
      await refreshSession();
      goHome();
    } catch (err) { msg.textContent = err.message; }
  });
  $("#iv-user").focus();
}

/* ============================== works grid + selection ============================== */

/* Which works hang in the museum walk — refreshed by artistView so its grid can
   star them. The pills only display on the artist page (.show-dims), so a set
   that lingers between views never shows anywhere it shouldn't. */
let MUSEUM_HUNG = new Set();

function workFigure(w, i, showArtist) {
  const meta = [showArtist ? w.artist : null, w.date || w.year, w.medium]
    .filter(Boolean).join(" · ");
  // The public snapshot serves one reduced size for every work, so the pixel
  // dimensions say nothing there — only show them on the private box.
  const dim = (!isPublic() && w.width && w.height)
    ? '<span class="wdim">' + w.width + " × " + w.height + "</span>"
    : "";
  // Already on a museum wall — worth knowing while deciding what else to hang.
  // The source box's concern, like the dimensions: the public site has the walk
  // itself for that.
  const star = (!isPublic() && MUSEUM_HUNG.has(w.id))
    ? '<span class="wstar" title="Hangs in the museum walk">★</span>'
    : "";
  // Only offer the placard where there's something to read.
  const info = w.description
    ? '<button class="winfo" type="button" title="Show the placard"' +
      ' aria-label="Show the placard for ' + esc(w.title) + '">i</button>'
    : "";
  return (
    '<figure class="work" data-i="' + i + '" data-id="' + w.id + '">' +
      '<div class="wimg"><img src="' + thumbSrc(w) + '" loading="lazy" alt="">' +
      '<span class="checkmark" aria-hidden="true"></span>' + star + dim + "</div>" +
      '<figcaption><div class="wtext"><div class="wt">' + esc(w.title) + "</div>" +
      (meta ? '<div class="wm">' + esc(meta) + "</div>" : "") +
      "</div>" + info + "</figcaption></figure>"
  );
}

/* The available Select-mode actions depend on role + page. On museum grids a
   curator can collect and an owner can also delete; on a collection they own an
   editor can remove. Visitors get no toolbar at all (the grid stays view-only). */
function browseCtx(opts) {
  opts = opts || {};
  const actions = [];
  if (canCurate()) actions.push("collect");
  // Authoring (add/edit/AI/publish) lives only on the private box; the public
  // snapshot is fed by Pull. Curating what's on show — deleting works and choosing
  // an artist's thumbnail — is allowed on both boxes.
  if (isOwner()) {
    if (!isPublic()) {
      // Artist page: batch "Get metadata" via the AI (one call per artist). Browse
      // grids mix artists, so they keep the free per-work Wikidata "Find metadata".
      actions.push(opts.artist ? "aimeta" : "metadata");
      if (opts.artist) actions.push("publish");
      // JSON out for the selection — the works themselves, or their painters'
      // records. The way back in is Settings → Import / export.
      actions.push("exportsel");
    }
    if (opts.artist) actions.push("setcover");   // artist pages only
    actions.push("pinhero");                     // any grid — it's one work, anywhere
    actions.push("delete");
  }
  return { actions, artist: opts.artist };
}
function collectionCtx(c) {
  return c.can_edit ? { actions: ["uncollect"], collectionId: c.id } : { actions: [] };
}

/* `head` puts the Select control on the section heading's baseline (the artist
   page); without one the toolbar just sits above the grid. */
function worksSection(works, showArtist, ctx, head) {
  ctx = ctx || { actions: [] };
  const tools = ctx.actions.length
    ? '<div class="worktools"><button id="selbtn" class="toolbtn">Select</button><span id="selctl"></span></div>'
    : "";
  return (
    (head ? '<div class="sechead">' + head + tools + "</div>" : tools) +
    '<div class="masonry" id="grid">' +
    works.map((w, i) => workFigure(w, i, showArtist)).join("") + "</div>"
  );
}

/* Deal the works across the columns so the grid reads like text — 1 top-left,
   2 top-centre, 3 top-right, 4 under 1 — rather than filling each column top to
   bottom the way CSS multi-columns (and every layout before this) did. The count
   comes from --mcol-min in the CSS, so the breakpoints stay there; heights still
   stagger within a column, which is the masonry look — only the order changes.

   The works are re-read in reading order by data-i before every deal: after a
   previous pass the DOM order is column-by-column, so a plain querySelectorAll
   would scramble the order on the next reflow. Cheap and idempotent — it bails
   the moment the column count hasn't changed, which is most resizes. */
function layoutMasonry(grid) {
  if (!grid) return;
  const cs = getComputedStyle(grid);
  const gap = parseFloat(cs.columnGap || cs.gap) || 0;
  const min = parseFloat(cs.getPropertyValue("--mcol-min")) || 300;
  const cols = Math.max(1, Math.floor((grid.clientWidth + gap) / (min + gap)));
  const dealt = grid.firstElementChild &&
    grid.firstElementChild.classList.contains("mcol");
  if (dealt && grid.dataset.cols === String(cols)) return;   // nothing moved
  const figs = [...grid.querySelectorAll(".work")]
    .sort((a, b) => (+a.dataset.i) - (+b.dataset.i));
  const columns = [];
  for (let c = 0; c < cols; c++) {
    const col = document.createElement("div");
    col.className = "mcol";
    columns.push(col);
  }
  figs.forEach((fig, k) => columns[k % cols].appendChild(fig));
  grid.replaceChildren.apply(grid, columns);
  grid.dataset.cols = String(cols);
}

/* One listener for the life of the page: a width change can cross a column
   breakpoint, and the deal has to follow. Debounced, and a no-op whenever the
   count is unchanged, so dragging a window edge is cheap. */
let _masonryTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(_masonryTimer);
  _masonryTimer = setTimeout(() => layoutMasonry($("#grid")), 120);
});

function bindWorks(works, showArtist, rerender, ctx) {
  ctx = ctx || { actions: [] };
  const grid = $("#grid");
  // Deal the figures into reading-order columns before anything's shown. The
  // click handler below lives on #grid, so it still catches them once they're
  // nested a level down in a .mcol.
  layoutMasonry(grid);
  grid.addEventListener("click", (e) => {
    const fig = e.target.closest(".work");
    if (!fig) return;
    // The info button is an explicit target: it never selects or opens the viewer.
    if (e.target.closest(".winfo")) {
      const w = works[parseInt(fig.dataset.i, 10)];
      if (w) workInfoDialog(w);
      return;
    }
    if (SEL.on) {
      const id = fig.dataset.id;
      if (SEL.ids.has(id)) SEL.ids.delete(id); else SEL.ids.add(id);
      fig.classList.toggle("selected", SEL.ids.has(id));
      renderSelCtl(works, rerender, ctx);
    } else {
      openViewer(works, parseInt(fig.dataset.i, 10));
    }
  });
  const selbtn = $("#selbtn");
  if (selbtn) {
    selbtn.addEventListener("click", () => {
      SEL.on = !SEL.on;
      if (!SEL.on) {
        SEL.ids.clear();
        grid.querySelectorAll(".work.selected").forEach((f) => f.classList.remove("selected"));
      } else if (ctx.actions.includes("pinhero")) {
        // Learn which work is on the hero the moment Select opens, so the pin
        // button can say "Unpin" when that very work is the one chosen. Fetched
        // fresh each time — an unpin from Settings shouldn't leave a stale label.
        loadHeroPin(() => renderSelCtl(works, rerender, ctx));
      }
      renderSelCtl(works, rerender, ctx);
    });
    renderSelCtl(works, rerender, ctx);
  }
}

/* The id of the work currently pinned to the hero, or null for the daily
   rotation — cached so the Select toolbar can label its button without a fetch
   on every click. Refreshed whenever Select opens and after any pin/unpin. */
let HERO_PIN = null;
async function loadHeroPin(then) {
  try {
    const f = await api("/api/featured");
    HERO_PIN = f && f.pinned && f.work ? f.work.id : null;
  } catch (e) { HERO_PIN = null; }
  if (then) then();
}

function renderSelCtl(works, rerender, ctx) {
  ctx = ctx || { actions: [] };
  const btn = $("#selbtn");
  if (!btn) return;
  const grid = $("#grid");
  btn.textContent = SEL.on ? "Done" : "Select";
  btn.classList.toggle("active", SEL.on);
  if (grid) grid.classList.toggle("selecting", SEL.on);
  const ctl = $("#selctl");
  if (!SEL.on) { ctl.innerHTML = ""; return; }
  const all = SEL.ids.size === works.length && works.length > 0;
  const n = SEL.ids.size;
  const tag = n ? " " + n : "";
  let html = '<button id="selall" class="linkbtn">' + (all ? "Select none" : "Select all") + "</button>";
  if (ctx.actions.includes("collect"))
    html += '<button id="selcollect" class="toolbtn"' + (n ? "" : " disabled") + ">Add to collection" + tag + "</button>";
  if (ctx.actions.includes("metadata"))
    html += '<button id="selmeta" class="toolbtn"' + (n ? "" : " disabled") + ">Find metadata" + tag + "</button>";
  if (ctx.actions.includes("aimeta"))
    html += '<button id="selaimeta" class="toolbtn"' + (n ? "" : " disabled") + ">Get metadata" + tag + "</button>";
  if (ctx.actions.includes("setcover"))
    html += '<button id="selcover" class="toolbtn"' + (n === 1 ? "" : " disabled") +
      ' title="Pick exactly one work">Set as thumbnail</button>';
  if (ctx.actions.includes("pinhero")) {
    // When the one selected work is already the hero, the button takes it back
    // down rather than pinning it again.
    const onHero = n === 1 && Array.from(SEL.ids)[0] === HERO_PIN;
    html += '<button id="selpin" class="toolbtn"' + (n === 1 ? "" : " disabled") +
      ' title="' + (onHero ? "Stop showing this painting on the front page."
                           : "Show this painting on the front page. Pick exactly one work.") +
      '">' + (onHero ? "Unpin from hero" : "Pin to hero") + "</button>";
  }
  if (ctx.actions.includes("publish"))
    html += '<button id="selpublish" class="toolbtn"' + (n ? "" : " disabled") +
      ' title="Push these works to the public server">Push to public' + tag + "</button>";
  if (ctx.actions.includes("exportsel"))
    html += '<button id="selexportw" class="toolbtn"' + (n ? "" : " disabled") +
      ' title="Download the selected works’ metadata as an editable JSON file — the way back in is Settings → Import / export">Export works' + tag + "</button>" +
      '<button id="selexporta" class="toolbtn"' + (n ? "" : " disabled") +
      ' title="Download the artist records of the selected works’ painters">Export artists</button>';
  if (ctx.actions.includes("uncollect"))
    html += '<button id="seluncollect" class="danger"' + (n ? "" : " disabled") + ">Remove" + tag + "</button>";
  if (ctx.actions.includes("delete"))
    html += '<button id="seldel" class="danger"' + (n ? "" : " disabled") + ">Delete" + tag + "</button>";
  ctl.innerHTML = html;
  $("#selall").addEventListener("click", () => {
    if (all) SEL.ids.clear();
    else works.forEach((w) => SEL.ids.add(w.id));
    grid.querySelectorAll(".work").forEach((f) =>
      f.classList.toggle("selected", SEL.ids.has(f.dataset.id)));
    renderSelCtl(works, rerender, ctx);
  });
  const collect = $("#selcollect");
  if (collect) collect.addEventListener("click", () => addSelectionToCollection(rerender));
  const unc = $("#seluncollect");
  if (unc) unc.addEventListener("click", () => removeSelectionFromCollection(ctx.collectionId, rerender));
  const del = $("#seldel");
  if (del) del.addEventListener("click", () => deleteSelection(rerender));
  const meta = $("#selmeta");
  if (meta) meta.addEventListener("click", () => findSelectionMetadata(works, rerender));
  const aimeta = $("#selaimeta");
  if (aimeta) aimeta.addEventListener("click", () => getSelectionMetadata(ctx.artist, rerender));
  const cover = $("#selcover");
  if (cover) cover.addEventListener("click", () => setArtistCover(ctx.artist, rerender));
  const pin = $("#selpin");
  if (pin) pin.addEventListener("click", () => {
    const one = SEL.ids.size === 1 ? Array.from(SEL.ids)[0] : null;
    if (one && one === HERO_PIN) unpinHero(rerender);
    else pinHero(rerender);
  });
  const pub = $("#selpublish");
  if (pub) pub.addEventListener("click", () => publishSelection(ctx.artist, rerender));
  const exw = $("#selexportw");
  if (exw) exw.addEventListener("click", async () => {
    try {
      const nn = await exportMeta("works", { ids: Array.from(SEL.ids) }, "artworks-selected");
      toast("Exported " + nn + (nn === 1 ? " work." : " works."));
    } catch (e) { toast(e.message); }
  });
  const exa = $("#selexporta");
  if (exa) exa.addEventListener("click", async () => {
    // The painters OF the selection, each once — select three Faves by two hands
    // and you get two artist records.
    const names = Array.from(new Set(
      works.filter((w) => SEL.ids.has(w.id)).map((w) => w.artist).filter(Boolean)));
    try {
      const nn = await exportMeta("artists", { names: names }, "artists-selected");
      toast("Exported " + nn + (nn === 1 ? " artist." : " artists."));
    } catch (e) { toast(e.message); }
  });
}

/* "Set as thumbnail": make the one selected work the artist's representative
   cover on the Artists grid. Enabled only when exactly one work is selected. */
async function setArtistCover(artist, rerender) {
  const ids = Array.from(SEL.ids);
  if (ids.length !== 1 || !artist) return;
  try {
    await api("/api/artist/cover", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ artist: artist, work_id: ids[0] }),
    });
    resetSel();
    toast("Thumbnail set for " + artist + ".");
    if (rerender) rerender();
  } catch (e) { alert(e.message); }
}

/* "Pin to hero": make the one selected work the painting that greets visitors on
   the front page, instead of the daily rotation. Also unpinnable right here — the
   button flips to "Unpin from hero" when the chosen work is already the one up. */
async function pinHero(rerender) {
  const ids = Array.from(SEL.ids);
  if (ids.length !== 1) return;
  try {
    const r = await api("/api/featured", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ work_id: ids[0] }),
    });
    HERO_PIN = ids[0];
    resetSel();
    toast("“" + (r.featured.title || "That work") + "” now greets visitors on the front page.");
    if (rerender) rerender();
  } catch (e) { toast(e.message); }
}

async function unpinHero(rerender) {
  try {
    await api("/api/featured", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ work_id: null }),
    });
    HERO_PIN = null;
    resetSel();
    toast("Unpinned — the hero rotates through the collection again.");
    if (rerender) rerender();
  } catch (e) { toast(e.message); }
}

/* "Find metadata": for each selected work, search the web and fill any missing
   fields (medium for now). Runs one work at a time so each request stays quick
   and we can show live progress; skips works that already have the field. */
async function findSelectionMetadata(works, rerender) {
  const ids = Array.from(SEL.ids);
  if (!ids.length) return;
  const total = ids.length;
  let done = 0, filled = 0;
  toast("Finding metadata… 0/" + total);
  for (const id of ids) {
    try {
      const r = await api("/api/work/" + encodeURIComponent(id) + "/find_metadata", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fields: ["medium"] }),
      });
      if (r.found && r.found.medium) filled++;
    } catch (e) { /* keep going through the batch */ }
    done++;
    toast("Finding metadata… " + done + "/" + total + " · " + filled + " filled");
  }
  toast("Filled medium on " + filled + " of " + total + " work" + (total === 1 ? "" : "s") + ".");
  resetSel();
  if (rerender) rerender();
}

/* "Get metadata" (artist page): send all the selected works to the AI in ONE
   call for the artist; it fills any blank date/medium/genre/description on each.
   Saved server-side (no per-work review), so this is owner-only and batched. */
async function getSelectionMetadata(artist, rerender) {
  const ids = Array.from(SEL.ids);
  if (!ids.length) return;
  const btn = $("#selaimeta");
  if (btn) { btn.disabled = true; btn.textContent = "Getting metadata…"; }
  toast("Getting metadata for " + ids.length + " work" + (ids.length === 1 ? "" : "s") +
        "… this can take a moment.");
  try {
    const r = await api("/api/works/autofill_batch", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: ids }),
    });
    resetSel();
    let msg = "Filled metadata on " + r.filled + " of " + (r.requested || ids.length) +
              " work" + ((r.requested || ids.length) === 1 ? "" : "s") + ".";
    if (r.error) msg += " (" + r.error + ")";
    toast(msg);
    if (rerender) rerender();
  } catch (e) {
    toast(e.message);
    if (btn) { btn.disabled = false; btn.textContent = "Get metadata"; }
  }
}

/* "Push to public": copy the selected works (reduced images + completed placards)
   into the content repo and git-push them to the public server. Re-pushing an
   already-published work updates it in place. Owner-only, private box. */
async function publishSelection(artist, rerender) {
  const ids = Array.from(SEL.ids);
  if (!ids.length) return;
  const btn = $("#selpublish");
  if (btn) { btn.disabled = true; btn.textContent = "Pushing…"; }
  toast("Pushing " + ids.length + " work" + (ids.length === 1 ? "" : "s") +
        " to the public server…");
  try {
    const r = await api("/api/publish", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: ids }),
    });
    resetSel();
    toast(r.message || ("Pushed " + r.published + " work(s)."));
    if (rerender) rerender();
  } catch (e) {
    toast(e.message);
    if (btn) { btn.disabled = false; btn.textContent = "Push to public"; }
  }
}

async function deleteSelection(rerender) {
  const n = SEL.ids.size;
  if (!n) return;
  if (!confirm("Delete " + n + (n === 1 ? " work" : " works") +
      "?\n\nThey'll be moved to the trash folder and removed from the gallery.")) return;
  try {
    await api("/api/works/delete", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: Array.from(SEL.ids) }),
    });
    resetSel();
    if (rerender) rerender();
  } catch (e) { alert("Delete failed: " + e.message); }
}

async function removeSelectionFromCollection(cid, rerender) {
  const n = SEL.ids.size;
  if (!n) return;
  if (!confirm("Remove " + n + (n === 1 ? " work" : " works") + " from this collection?")) return;
  try {
    await api("/api/collection/" + encodeURIComponent(cid) + "/works/remove", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: Array.from(SEL.ids) }),
    });
    resetSel();
    if (rerender) rerender();
  } catch (e) { alert("Remove failed: " + e.message); }
}

async function addSelectionToCollection(rerender) {
  const n = SEL.ids.size;
  if (!n) return;
  const ids = Array.from(SEL.ids);
  let mine;
  try { mine = (await api("/api/collections")).collections.filter((c) => c.can_edit); }
  catch (e) { alert(e.message); return; }
  const rows = mine.map((c) =>
    '<button class="addmenu-item" data-id="' + esc(c.id) + '">' + esc(c.title) +
    ' <span class="tiny">' + c.count + "</span></button>").join("");
  const m = modal(
    "<h2>Add " + n + (n === 1 ? " work" : " works") + " to…</h2>" +
    '<div class="addmenu-list">' +
    (rows || '<p class="tiny">You have no collections yet — create one below.</p>') + "</div>" +
    '<div class="bf-actions"><button class="toolbtn" id="addmenu-new">+ New collection</button>' +
    '<button class="linkbtn" id="addmenu-cancel">cancel</button>' +
    '<span class="formmsg err" id="addmenu-msg"></span></div>');
  $("#addmenu-cancel").addEventListener("click", m.close);
  m.el.querySelectorAll(".addmenu-item").forEach((b) =>
    b.addEventListener("click", () => addIdsToCollection(b.dataset.id, ids, m, rerender)));
  $("#addmenu-new").addEventListener("click", () => {
    m.close();
    newCollectionDialog((col) => addIdsToCollection(col.id, ids, null, rerender));
  });
}

async function addIdsToCollection(cid, ids, m, rerender) {
  try {
    const r = await api("/api/collection/" + encodeURIComponent(cid) + "/works", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: ids }),
    });
    if (m) m.close();
    resetSel();
    toast("Added to “" + r.collection.title + "”.");
    if (rerender) rerender();
  } catch (e) {
    if (m) $("#addmenu-msg").textContent = e.message;
    else alert(e.message);
  }
}

/* ============================== home / artists ============================== */

/* Years an artist is represented by, e.g. "1872–1892" or a bare "1617". */
function artistYears(a) {
  if (!a.year_min) return "";
  return a.year_max && a.year_max !== a.year_min ? a.year_min + "–" + a.year_max : String(a.year_min);
}

function artistCardHtml(a) {
  const yr = artistYears(a);
  return (
    '<a class="artist-card" href="#/artist/' + encodeURIComponent(a.name) + '">' +
      '<span class="cover"><img src="/thumb/' + a.cover + '" loading="lazy" alt=""></span>' +
      '<span class="meta"><span class="name">' + esc(a.name) + "</span>" +
      '<span class="sub">' + a.count + (a.count === 1 ? " work" : " works") +
      (yr ? " · " + yr : "") + "</span></span></a>"
  );
}

/* The hero: one painting, full-bleed, with the page's only gold call to action.
   Falls back to nothing at all rather than an empty band when the library has
   no works to feature. */
function heroHtml(w) {
  if (!w) return "";
  const meta = [w.artist, w.date || w.year, w.medium].filter(Boolean).join(" · ");
  return (
    '<section class="hero">' +
    '<img src="' + viewSrc(w) + '" alt="">' +
    '<div class="scrim-x"></div><div class="scrim-y"></div>' +
    '<div class="hero-in">' +
    '<span class="hero-eyebrow">From the collection</span>' +
    '<a class="hero-title" href="#/artist/' + encodeURIComponent(w.artist || "") +
      '" id="hero-work">' + esc(w.title) + "</a>" +
    (meta ? '<span class="hero-meta">' + esc(meta) + "</span>" : "") +
    '<a class="hero-cta" href="#/artist/' + encodeURIComponent(w.artist || "") +
      '" id="hero-cta">View this work →</a>' +
    "</div></section>"
  );
}

const SORTS = {
  az: ["Sorted A–Z", (a, b) => a.name.localeCompare(b.name)],
  works: ["Most works", (a, b) => b.count - a.count || a.name.localeCompare(b.name)],
  early: ["Earliest first", (a, b) => (a.year_min || 9999) - (b.year_min || 9999)],
};

async function homeView() {
  setNav("home");
  try {
    const [d, feat] = await Promise.all([
      api("/api/artists?search=1"),
      api("/api/featured").catch(() => ({ work: null })),
    ]);
    if (!d.artists.length) {
      app.innerHTML = page(
        '<div class="emptybox"><div class="big">The gallery is empty.</div>' +
        (isOwner()
          ? 'Run <code>python import_samples.py</code> to bring in your starter paintings, ' +
            'copy images into the <code>library/</code> folder, or ' +
            '<a href="#/add">download an artist’s works</a>.'
          : "Ask an Owner to add some artworks.") + "</div>");
      return;
    }
    // The page opens on "Most works" — the fullest painters lead.
    const sortOpts = Object.keys(SORTS).map((k) =>
      '<option value="' + k + '"' + (k === "works" ? " selected" : "") + ">" +
      esc(SORTS[k][0]) + "</option>").join("");
    const addCard = isOwner()
      ? '<a class="artist-card add-card" href="#/add">' +
        '<span class="cover"><span>+</span></span>' +
        '<span class="meta"><span class="name">Add artist</span>' +
        '<span class="sub">download new works</span></span></a>'
      : "";
    app.innerHTML = heroHtml(feat.work) + page(
      '<div class="pagehead"><div><h1>Artists</h1>' +
      '<p class="sub" id="acount"></p></div>' +
      '<div class="headact">' +
      '<label class="searchbox"><span class="mag" aria-hidden="true">⌕</span>' +
      '<input id="asearch" type="search" placeholder="Search artists & works…" autocomplete="off" ' +
      'aria-label="Search artists and works"></label>' +
      '<select class="sortctl" id="asort" aria-label="Sort artists">' + sortOpts + "</select>" +
      "</div></div>" +
      '<div class="artist-grid" id="agrid"></div>');

    // The hero's two links both point at the painting; open it in the viewer
    // rather than just landing on the artist page.
    if (feat.work) {
      ["#hero-work", "#hero-cta"].forEach((sel) => {
        const el = $(sel);
        if (el) el.addEventListener("click", (e) => { e.preventDefault(); openViewer([feat.work], 0); });
      });
    }

    const search = $("#asearch"), sort = $("#asort"), grid = $("#agrid"), count = $("#acount");
    const paint = () => {
      // Every term must land, in the name or in the works' folded label metadata
      // (titles, dates, media, styles, genres, schools — never descriptions), so
      // a painter surfaces by their paintings too, accents or none.
      const terms = fold(search.value.trim()).split(/\s+/).filter(Boolean);
      const hit = (a) => {
        const hay = fold(a.name) + " " + (a.search || "");
        return terms.every((t) => hay.includes(t));
      };
      const list = (terms.length ? d.artists.filter(hit) : d.artists)
        .slice().sort(SORTS[sort.value][1]);
      grid.innerHTML = list.map(artistCardHtml).join("") + (terms.length ? "" : addCard);
      count.textContent = terms.length
        ? list.length + (list.length === 1 ? " painter" : " painters") + " matching “" + search.value.trim() + "”"
        : d.artists.length + " painters · " + d.total_works + " works";
    };
    search.addEventListener("input", paint);
    sort.addEventListener("change", paint);
    paint();
  } catch (e) { errbox(e); }
}

/* One card in the artist page's Connections strip. Curator notes are quoted and
   set in italic serif — a human wrote them; derived links are plain sans, because
   they're the machine reporting a fact. */
function connCardHtml(c) {
  const t = LINK_TYPES[c.type] || LINK_TYPES.movement;
  // A curator's note is their prose, marks and all; a derived one is a phrase the
  // server built, so it has nothing to render and is escaped as it always was.
  const body = c.derived ? esc(c.note)
    : linkXrefs(richDescHtml(c.note), c.xref, true);
  const note = c.type === "curator" ? "“" + body + "”" : body;
  return (
    '<a class="conncard" href="#/connections?artist=' + encodeURIComponent(c.other) +
      '" style="' + typeVars(t) + '">' +
    '<img src="/thumb/' + c.cover + '" loading="lazy" alt="">' +
    '<span class="cbody">' +
    '<span class="ctype"><span class="cdot" style="background:' + t.color + '"></span>' +
    '<span class="clabel" style="color:' + t.color + '">' + esc(t.label || c.type) + "</span></span>" +
    '<span class="cname">' + esc(c.other) + "</span>" +
    (c.note ? '<span class="cnote' + (c.type === "curator" ? " quoted" : "") + '">' + note + "</span>" : "") +
    "</span></a>"
  );
}

function connStripHtml(name, conns, total) {
  const cards = conns.map(connCardHtml).join("");
  const ghost =
    '<a class="conncard ghost" href="#/connections?artist=' + encodeURIComponent(name) + '">' +
    '<span class="star">✳</span><span class="glabel">See ' + esc(name) +
    " among all the painters<br>on the connections map</span></a>";
  // Collapsed, the heading has to carry the whole story — say how many threads are
  // folded away, not just that the section exists.
  const explain = total
    ? total + (total === 1 ? " link" : " links") + " to painters in this museum"
    : "not yet connected to anyone here";
  return (
    '<section class="connstrip"><div class="sechead">' +
    '<div class="titlegroup"><h2 class="dh">' +
    '<button class="disclosure" id="conn-toggle" aria-expanded="false">' +
    '<span class="lbl">Connections</span><span class="caret">▾</span></button></h2>' +
    '<span class="note">' + esc(explain) + "</span></div>" +
    '<a class="conn-open" href="#/connections?artist=' + encodeURIComponent(name) + '">' +
    "Open the connections map →</a></div>" +
    '<div class="conngrid" id="conngrid" hidden>' + cards + ghost + "</div></section>"
  );
}

/* `arranging` is a call parameter, never state, exactly as on a collection:
   route away and the next visit opens on the gallery, not a mode you forgot. */
async function artistView(name, arranging) {
  setNav("home");
  try {
    const [d, ov, mus] = await Promise.all([
      api("/api/works?artist=" + encodeURIComponent(name)),
      api("/api/artist/" + encodeURIComponent(name) + "/overview")
        .catch(() => ({ info: null, connections: [], stats: {} })),
      // What's already on the museum's walls, for the stars on this grid —
      // the source box only; a failure just means no stars this visit.
      isPublic() ? null : api("/api/museum").catch(() => null),
    ]);
    MUSEUM_HUNG = new Set(mus
      ? mus.museum.rooms.flatMap((r) => r.works).map((w) => w.id)
      : []);
    const works = d.works;
    if (!works.length) {
      app.innerHTML = page('<div class="emptybox">No works found for ' + esc(name) + ".</div>");
      return;
    }
    // The works carry the spelling the library settled on; the URL may hold an older
    // one — a bookmark from before this painter got their accents back. Show, link
    // and rename under the real name rather than whatever was typed to get here.
    name = works[0].artist || name;
    const info = ov.info || {}, stats = ov.stats || {};
    const years = works.map((w) => w.year).filter(Boolean);
    const span = years.length
      ? Math.min.apply(null, years) + (years.length > 1 ? "–" + Math.max.apply(null, years) : "")
      : "";
    const life = [info.born, info.died].filter(Boolean).join("–");
    // nationality · movement · city — the one gold line on the page.
    const eyebrow = [info.nationality, (info.movements || [])[0], info.birthplace]
      .filter(Boolean).join(" · ");
    const ownerTools = isOwner()
      ? '<div class="ownertools"><span class="otlabel">Owner tools</span>' +
        '<button class="linkbtn" id="rename-btn" title="Edit this artist’s name.">Edit artist</button>' +
        '<button class="linkbtn" id="repoint-btn" title="Merge this artist into another artist already in your library — fixes the same painter appearing under different name spellings.">Repoint</button>' +
        '<button class="linkbtn" id="bio-toggle" aria-expanded="false">Bio &amp; details<span class="caret">▾</span></button>' +
        "</div>"
      // The prose is already above; this reveals the movements and life dates, so
      // it doesn't promise a biography it isn't holding.
      : (info.movements || info.born
          ? '<button class="disclosure" id="bio-toggle" aria-expanded="false">' +
            'Details<span class="caret">▾</span></button>'
          : "");
    // Two ways to add to a painter: fetch more from a source, or hang a file you
    // already have. The download is the usual road, so it keeps the button.
    const addMore = (isOwner() && !isPublic())
      ? '<a class="cta-btn" href="#/add/' + encodeURIComponent(name) + '">+ Add more from this artist</a>' +
        '<button type="button" class="linkbtn statlink" id="upload-btn">or upload a file</button>'
      : "";
    const statRow = (k, v, lead) =>
      '<div class="statrow' + (lead ? " lead" : "") + '"><span class="k">' + k +
      '</span><span class="v">' + esc(String(v)) + "</span></div>";

    // The owner hangs this wall by hand, on the private box only — the
    // arrangement rides over to the public site with the works themselves.
    const mayArrange = isOwner() && !isPublic() && works.length > 1;
    arranging = !!arranging && mayArrange;
    const hangCtl = mayArrange
      ? '<span class="hangctl">' +
        '<button class="linkbtn' + (arranging ? " on" : "") + '" id="ar-arrange">' +
        (arranging ? "Done arranging" : "Arrange by hand") + "</button>" +
        (d.arranged && !arranging
          ? '<button class="linkbtn" id="ar-reset">reset order</button>' : "") +
        "</span>"
      : "";
    const worksHead = '<div class="titlegroup"><h2>Works <span class="note">' +
      works.length + (span ? " · " + span : "") + "</span></h2>" + hangCtl + "</div>";

    app.innerHTML = page(
      '<a class="back" href="#/">← All artists</a>' +
      '<section class="artist-head"><div>' +
      '<div class="artist-title" id="artist-title"><h1>' + esc(name) + "</h1>" +
      (life ? '<span class="artist-life">' + esc(life) + "</span>" : "") + "</div>" +
      (eyebrow ? '<p class="artist-eyebrow">' + esc(eyebrow) + "</p>" : "") +
      (info.description
        ? '<div class="artist-bio clamped" id="artist-bio">' +
          richDescHtml(info.description) + "</div>" +
          '<button class="disclosure" id="bio-more" aria-expanded="false" hidden>' +
          '<span class="lbl">Read full biography</span><span class="caret">▾</span></button>'
        : "") +
      ownerTools +
      '<div id="biobar" hidden></div>' +
      "</div>" +
      '<div class="statcard">' +
      statRow("Works", works.length, true) +
      (span ? statRow("Dates in collection", span) : "") +
      statRow("In collections", stats.collections || 0) +
      statRow("Connections", stats.connections || 0) +
      addMore + "</div></section>" +
      connStripHtml(name, ov.connections || [], stats.connections || 0) +
      '<section class="works-sec">' +
      (arranging
        ? '<div class="sechead">' + worksHead + "</div>" + arrangeHtml(works)
        : worksSection(works, false, browseCtx({ artist: name }), worksHead)) +
      "</section>", "tight");

    renderBio(name, ov.info);
    wireDisclosure("bio-toggle", "biobar");
    wireDisclosure("conn-toggle", "conngrid");
    wireBioClamp();
    // A painting named in a connection note opens where you're standing.
    const cg = document.getElementById("conngrid");
    if (cg) wireXrefs(cg);
    if (isOwner()) { wireRename(name); wireRepoint(name); }
    const upb = document.getElementById("upload-btn");
    if (upb) upb.addEventListener("click", () => uploadDialog(name));
    const ab = $("#ar-arrange");
    if (ab) ab.addEventListener("click", () => artistView(name, !arranging));
    const rb = $("#ar-reset");
    if (rb) rb.addEventListener("click", async () => {
      try {
        await api("/api/artist/" + encodeURIComponent(name) + "/order", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: null }),
        });
        toast("Back to the natural order.");
        artistView(name);
      } catch (e) { toast(e.message); }
    });
    if (arranging) {
      wireArrange(
        (ids) => api("/api/artist/" + encodeURIComponent(name) + "/order", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: ids }),
        }),
        () => toast("Arrangement saved."),
        () => artistView(name, true));
    } else {
      bindWorks(works, false, () => artistView(name), browseCtx({ artist: name }));
      const g = document.getElementById("grid");
      if (g) g.classList.add("show-dims");  // the corner pills (dims, museum star) show only here
    }
  } catch (e) { errbox(e); }
}

/* The bio opens clamped to a few lines — a researched one runs long enough to
   push the paintings off the screen, which is the wrong way round for a museum.
   The toggle only appears when there's actually more to read, so a one-line bio
   doesn't sprout a control that does nothing. */
function wireBioClamp() {
  const bio = $("#artist-bio"), more = $("#bio-more");
  if (!bio || !more) return;
  if (bio.scrollHeight <= bio.clientHeight + 2) return;   // it all fits; no toggle
  more.hidden = false;
  more.addEventListener("click", () => {
    const open = !bio.classList.toggle("clamped");
    more.classList.toggle("open", open);
    more.setAttribute("aria-expanded", String(open));
    more.querySelector(".lbl").textContent = open ? "Show less" : "Read full biography";
  });
}

/* ---------- disclosures (collapsible bio) ---------- */

/* Toggle a hidden panel from a caret button; rotates the caret when open. */
function wireDisclosure(toggleId, panelId) {
  const btn = document.getElementById(toggleId);
  const panel = document.getElementById(panelId);
  if (!btn || !panel) return;
  btn.addEventListener("click", () => {
    const willOpen = panel.hidden;
    panel.hidden = !willOpen;
    btn.classList.toggle("open", willOpen);
    btn.setAttribute("aria-expanded", String(willOpen));
  });
}

/* ---------- artist bio (movements, dates, birthplace) ---------- */

function renderBio(name, info) {
  const box = $("#biobar");
  if (!box) return;
  if (!info) {
    box.innerHTML = isOwner()
      ? '<div class="bio empty">' +
        '<button id="bio-edit" class="toolbtn">＋ Add artist details</button>' +
        '<span class="tiny">Life dates, movements and a biography — look them up or ' +
        "type them yourself.</span></div>"
      : "";
    if (isOwner()) wireBio(name, info);
    return;
  }
  const life = [info.born, info.died].filter(Boolean).join(" – ");
  const place = [info.birthplace, info.nationality].filter(Boolean)
    .filter((v, i, a) => a.indexOf(v) === i).join(", ");
  const facts = [];
  if (life) facts.push('<span class="fact"><b>Life</b>&nbsp; ' + esc(life) + "</span>");
  if (place) facts.push('<span class="fact"><b>From</b>&nbsp; ' + esc(place) + "</span>");
  const movements = (info.movements || []).map((m) => '<span class="mv">' + esc(m) + "</span>").join("");
  const ctl = isOwner()
    ? '<div class="bioctl"><button id="bio-edit" class="linkbtn">Edit &amp; look up</button>' +
      '<span id="bio-msg" class="bio-msg"></span></div>'
    : "";
  box.innerHTML =
    '<div class="bio">' +
    (movements ? '<div class="movements">' + movements + "</div>" : "") +
    (facts.length ? '<div class="facts">' + facts.join("") + "</div>" : "") +
    ctl + "</div>";
  if (isOwner()) wireBio(name, info);
}

function wireBio(name, info) {
  const ed = $("#bio-edit");
  if (ed) ed.addEventListener("click", () => renderBioForm(name, info || {}));
}

/* The bio form is the ONLY way a bio gets written, and looking one up lives
   inside it: research fills the fields, you read them, Save persists. Nothing
   reaches disk until you say so — a lookup used to overwrite the record on the
   spot, which quietly discarded hand edits and could redraw the connections map
   (which derives movement and place links from these very fields). */
function renderBioForm(name, info) {
  const box = $("#biobar");
  const f = (id, label, val, extra) =>
    "<label>" + label + (extra || "") + '<input id="bf-' + id + '" value="' + esc(val || "") + '"></label>';
  box.innerHTML =
    '<form class="bioform" id="bioform">' +
    '<div class="ew-autobar">' +
    '<button type="button" class="toolbtn" id="bf-auto">Look up with AI</button>' +
    '<button type="button" class="linkbtn" id="bf-wd">Wikidata only</button>' +
    '<span class="tiny ew-autohint">Researches this painter and fills the fields below — ' +
    "review before saving.</span>" +
    '<span class="formmsg" id="bf-auto-msg"></span></div>' +
    '<label class="ew-hintrow">Which painter? ' +
    '<span class="tiny">optional · sent with the AI lookup only — use it when the name ' +
    "is ambiguous</span>" +
    '<textarea id="bf-hint" rows="2" placeholder="e.g. the younger Brueghel, who copied ' +
    'his father\'s compositions"></textarea></label>' +
    '<div id="bf-trace-box"></div>' +
    '<div class="bf-row">' + f("born", "Born", info.born, ' <span class="tiny">year</span>') +
      f("died", "Died", info.died, ' <span class="tiny">year</span>') + "</div>" +
    '<div class="bf-row">' + f("birthplace", "Birthplace", info.birthplace) +
      f("nationality", "Nationality", info.nationality) + "</div>" +
    f("mv", "Movements", (info.movements || []).join(", "),
      ' <span class="tiny">comma-separated · these cluster the connections map</span>') +
    "<label>Biography</label>" + fmtBarHtml() +
    '<div class="richtext bio-rich" id="bf-desc" contenteditable="true"></div>' +
    '<div class="bf-actions"><button type="submit" class="cta-btn">Save</button>' +
    '<button type="button" id="bf-cancel" class="linkbtn">cancel</button>' +
    '<span id="bio-msg" class="bio-msg"></span></div></form>';
  $("#bf-cancel").addEventListener("click", () => reloadBio(name));

  const bioEd = $("#bf-desc");
  bioEd.innerHTML = richDescHtml(info.description || "");   // legacy plain text keeps its breaks
  wireFmtBar(box, bioEd, (msg) => { $("#bio-msg").textContent = msg; });

  // The Wikidata pointers ride along invisibly; a lookup can improve them.
  const refs = { wikidata_id: info.wikidata_id, wikipedia_url: info.wikipedia_url };

  const flash = (el) => {
    el.classList.add("justfilled");
    setTimeout(() => el.classList.remove("justfilled"), 900);
  };
  /* Fill the form from a lookup and report what actually moved. Only fields the
     lookup has an answer for are touched — a blank shouldn't wipe what's there —
     and the message names the fields we set rather than every key in the payload
     (Wikidata's carries `source` and `matched_label` too). */
  const applyFields = (fx) => {
    const done = [];
    const fill = (id, v, label) => {
      if (!v) return;
      const el = $(id);
      el.value = v;
      flash(el);
      done.push(label);
    };
    fill("#bf-born", fx.born, "born");
    fill("#bf-died", fx.died, "died");
    fill("#bf-birthplace", fx.birthplace, "birthplace");
    fill("#bf-nationality", fx.nationality, "nationality");
    fill("#bf-mv", (fx.movements || []).join(", "), "movements");
    // The biography is a rich editor, not an input — it takes markup, not a value.
    if (fx.description) {
      bioEd.innerHTML = aiTextToRich(fx.description);
      flash(bioEd);
      done.push("biography");
    }
    return done.length ? "Filled " + done.join(", ") + ". Review, then Save." : "";
  };

  $("#bf-auto").addEventListener("click", async () => {
    const btn = $("#bf-auto"), msg = $("#bf-auto-msg"), label = btn.textContent;
    btn.disabled = true; btn.textContent = "Researching…";
    msg.className = "formmsg"; msg.textContent = "";
    try {
      const hint = $("#bf-hint").value.trim();
      const r = await api("/api/artist_info/ai_lookup", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(hint ? { name: name, hint: hint } : { name: name }),
      });
      $("#bf-trace-box").innerHTML = traceHtml(r.trace);
      const said = applyFields(r.fields || {});
      msg.className = said ? "formmsg ok" : "formmsg";
      msg.textContent = said || "The AI found nothing for this one.";
    } catch (e) {
      msg.className = "formmsg err"; msg.textContent = e.message;
      $("#bf-trace-box").innerHTML = traceHtml(e.body && e.body.trace);
    } finally { btn.disabled = false; btn.textContent = label; }
  });

  // The free, structured fallback — no API credits, no invention. Worth keeping
  // for when the AI is down or the answer looks wrong.
  $("#bf-wd").addEventListener("click", async () => {
    const btn = $("#bf-wd"), msg = $("#bf-auto-msg"), label = btn.textContent;
    btn.disabled = true; btn.textContent = "Searching Wikidata…";
    msg.className = "formmsg"; msg.textContent = "";
    try {
      const r = await api("/api/artist_info/lookup", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name }),
      });
      if (!r.info) { msg.textContent = r.message || "No match on Wikidata."; return; }
      if (r.info.wikidata_id) refs.wikidata_id = r.info.wikidata_id;
      if (r.info.wikipedia_url) refs.wikipedia_url = r.info.wikipedia_url;
      const said = applyFields(r.info);
      msg.className = "formmsg ok";
      msg.textContent = (said || "Nothing new from Wikidata.") +
        (r.matched_label && r.matched_label !== name ? " (matched “" + r.matched_label + "”)" : "");
    } catch (e) {
      msg.className = "formmsg err"; msg.textContent = e.message;
    } finally { btn.disabled = false; btn.textContent = label; }
  });
  $("#bioform").addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      name: name,
      born: $("#bf-born").value, died: $("#bf-died").value,
      birthplace: $("#bf-birthplace").value, nationality: $("#bf-nationality").value,
      movements: $("#bf-mv").value,
      // Same allowlist the placard uses; an empty editor saves as "" rather than
      // whatever <br> the browser left lying in it.
      description: bioEd.textContent.trim() ? sanitizeRich(bioEd.innerHTML) : "",
      // Not shown in the form, but a Wikidata lookup may have found better ones
      // than the record started with.
      wikidata_id: refs.wikidata_id, wikipedia_url: refs.wikipedia_url,
    };
    try {
      await api("/api/artist_info/save", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      // Re-render the page, not just this panel: the header prose, the gold
      // nationality line and the connections count all read from what just changed.
      artistView(name);
      toast("Bio saved.");
    } catch (err) { $("#bio-msg").textContent = err.message; }
  });
}

async function reloadBio(name) {
  try {
    const r = await api("/api/artist_info?name=" + encodeURIComponent(name));
    renderBio(name, r.info);
  } catch (e) { renderBio(name, null); }
}

function wireRename(name) {
  const btn = $("#rename-btn");
  if (!btn) return;
  btn.addEventListener("click", () => {
    const box = $("#artist-title");
    box.classList.add("editing");
    box.innerHTML =
      '<input id="ren-in" autocomplete="off">' +
      '<button class="toolbtn" id="ren-save">Save</button>' +
      '<button class="linkbtn" id="ren-cancel">cancel</button>' +
      '<span id="ren-msg" class="bio-msg"></span>';
    const inp = $("#ren-in");
    inp.value = name;
    inp.focus();
    inp.select();
    $("#ren-cancel").addEventListener("click", () => artistView(name));
    const submit = async () => {
      const to = inp.value.trim();
      if (!to || to === name) return artistView(name);
      $("#ren-save").disabled = true;
      $("#ren-msg").textContent = "Saving…";
      try {
        await api("/api/artist/rename", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ from: [name], to: to }),
        });
        if ("#/artist/" + encodeURIComponent(to) === location.hash) artistView(to);
        else location.hash = "#/artist/" + encodeURIComponent(to);
      } catch (e) {
        $("#ren-msg").textContent = e.message;
        $("#ren-save").disabled = false;
      }
    };
    $("#ren-save").addEventListener("click", submit);
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); submit(); }
      else if (e.key === "Escape") artistView(name);
    });
  });
}

/* Repoint: merge this artist into another already in the library. Picks a target
   from the existing artists, then reuses /api/artist/rename (which merges when the
   target already exists) so name variants of one painter collapse into one. */
function wireRepoint(name) {
  const btn = $("#repoint-btn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    let artists;
    try {
      const d = await api("/api/artists");
      const key = fold(name.trim());
      artists = (d.artists || []).filter((a) => fold(a.name.trim()) !== key);
    } catch (e) { toast(e.message); return; }
    if (!artists.length) { toast("There are no other artists to repoint to yet."); return; }

    const m = modal("");
    const inner = m.el.querySelector(".modal");

    const rowsHtml = (list) =>
      list.length
        ? list.map((a) =>
            '<button class="addmenu-item repoint-row" data-name="' + esc(a.name) + '">' +
            esc(a.name) + '<span class="tiny">' + a.count +
            (a.count === 1 ? " work" : " works") + "</span></button>").join("")
        : '<p class="rp-sub">No matches.</p>';

    function renderPicker() {
      inner.innerHTML =
        "<h2>Repoint “" + esc(name) + "”</h2>" +
        '<p class="rp-sub">Move every work by “' + esc(name) + "” under another artist already in " +
        "your library — they take on that artist’s exact name. Use it to merge the same painter " +
        "when their name is spelled differently across works.</p>" +
        '<input id="rp-search" class="rp-search" placeholder="Filter artists…" autocomplete="off">' +
        '<div id="rp-list" class="addmenu-list">' + rowsHtml(artists) + "</div>" +
        '<div class="modal-actions"><button class="linkbtn" id="rp-close">cancel</button></div>';
      const search = inner.querySelector("#rp-search");
      const listEl = inner.querySelector("#rp-list");
      search.focus();
      search.addEventListener("input", () => {
        const q = fold(search.value.trim());
        listEl.innerHTML = rowsHtml(q ? artists.filter((a) => fold(a.name).includes(q)) : artists);
      });
      inner.querySelector("#rp-close").addEventListener("click", m.close);
      listEl.addEventListener("click", (e) => {
        const row = e.target.closest(".repoint-row");
        if (row) renderConfirm(row.getAttribute("data-name"));
      });
    }

    function renderConfirm(target) {
      inner.innerHTML =
        "<h2>Repoint into “" + esc(target) + "”?</h2>" +
        '<p class="rp-sub">All works by “' + esc(name) + "” will be moved into “" + esc(target) +
        "” and renamed to match. You can reverse this later by repointing back.</p>" +
        '<div class="modal-actions">' +
        '<button class="toolbtn" id="rp-go">Repoint</button>' +
        '<button class="linkbtn" id="rp-back">back</button>' +
        '<span id="rp-msg" class="bio-msg"></span></div>';
      inner.querySelector("#rp-back").addEventListener("click", renderPicker);
      const go = inner.querySelector("#rp-go");
      go.addEventListener("click", async () => {
        go.disabled = true;
        inner.querySelector("#rp-msg").textContent = "Repointing…";
        try {
          const r = await api("/api/artist/rename", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ from: [name], to: target }),
          });
          m.close();
          const n = r.moved || 0;
          toast("Moved " + n + (n === 1 ? " work into “" : " works into “") + target + "”");
          location.hash = "#/artist/" + encodeURIComponent(target);
        } catch (e) {
          inner.querySelector("#rp-msg").textContent = e.message;
          go.disabled = false;
        }
      });
    }

    renderPicker();
  });
}

/* ============================== browse ============================== */

const FACETS = [["era", "Era"], ["medium", "Medium"], ["style", "Style"],
                ["genre", "Genre"], ["school", "School"],
                // The last tab is a free-text search over every work — all the
                // metadata the other tabs bucket by, and the descriptions too.
                ["search", "Search artwork"]];

/* ============================== connections ============================== */

/* The five kinds of thread. Mirrors links.TYPE_META on the server; the colours
   are design tokens and also appear in css/base.css, so they're stated where each
   surface draws them rather than plumbed through every response.

   All five are here because an artist's page shows all five. The map draws fewer
   (links.MAP_TYPES) — it says which in its payload, and the chips follow it. */
/* Primary ties are drawn solid, secondary ties dashed, so the weight of a
   connection reads before its colour does. Style shares movement's blue-grey a
   shade lighter — it's the same axis, looser. Subject is artist-page-only. */
const LINK_TYPES = {
  curator:    { label: "Curator note", color: "#bf7e63", dash: "",    w: 2.4 },
  influence:  { label: "Influence",    color: "#c2a061", dash: "",    w: 1.9 },
  movement:   { label: "Movement",     color: "#7f96ad", dash: "",    w: 1.6 },
  style:      { label: "Style",        color: "#9aa9bd", dash: "5 4", w: 1.3 },
  place_time: { label: "Place & time", color: "#7fa389", dash: "7 5", w: 1.3 },
  subject:    { label: "Subject",      color: "#a884a3", dash: "2 5", w: 1.6 },
};
// Chip order on the map: primary first, then the two secondary tiers.
const LINK_ORDER = ["curator", "influence", "movement", "style", "place_time"];

/* #rrggbb + alpha -> #rrggbbaa, so a type's colour can be handed to CSS at the
   design's exact opacities without keeping a parallel rgba() table. */
function hexA(hex, alpha) {
  return hex + Math.round(alpha * 255).toString(16).padStart(2, "0");
}
function typeVars(t) {
  return "--tc:" + t.color + ";--tcb:" + hexA(t.color, .55) + ";--tcbg:" + hexA(t.color, .05);
}

async function browseView(facet, value) {
  setNav("browse");
  if (!FACETS.some((f) => f[0] === facet)) facet = "era";
  const searching = facet === "search";
  try {
    const [facets, arts] = await Promise.all([
      api("/api/facets"),
      api("/api/artists").catch(() => ({ total_works: null })),
    ]);
    const tabs = FACETS.map((f) =>
      '<a href="#/browse/' + f[0] + '" class="' + (f[0] === facet ? "active" : "") + '">' + f[1] + "</a>"
    ).join("");
    const sub = arts.total_works != null
      ? arts.total_works + " works across the collection" : "";
    // The controls row is chips for a facet, a search field for the search tab.
    const controls = searching
      ? '<label class="searchbox browse-search"><span class="mag" aria-hidden="true">⌕</span>' +
        '<input id="wsearch" type="search" autocomplete="off" aria-label="Search artworks" ' +
        'placeholder="Search every work — title, date, medium, style, genre, school, description…">' +
        "</label>"
      : (facets[facet] || []).map((v) =>
          '<a class="chip' + (value && v.value.toLowerCase() === value.toLowerCase() ? " active" : "") +
          '" href="#/browse/' + facet + "/" + encodeURIComponent(v.value) + '">' +
          esc(v.value) + ' <span class="n">' + v.count + "</span></a>"
        ).join("");
    app.innerHTML = page(
      '<div class="pagehead"><div><h1>Browse</h1>' +
      (sub ? '<p class="sub">' + esc(sub) + "</p>" : "") + "</div></div>" +
      '<div class="facet-tabs">' + tabs + "</div>" +
      '<div class="chips">' + controls + '<span class="chip-summary" id="browse-sum"></span></div>' +
      "<div id='browse-body'></div>");
    const body = $("#browse-body"), sum = $("#browse-sum");

    // The search tab: a free-text query over the whole record, descriptions and
    // all, run live as you type against /api/works?desc=1.
    if (searching) {
      const input = $("#wsearch");
      input.value = value || "";
      let timer = null, seq = 0;
      const run = async () => {
        const q = input.value.trim();
        // Keep the URL shareable without a hashchange — that would rebuild the
        // whole view and pull focus out of the field mid-type.
        history.replaceState(null, "", "#/browse/search" +
          (q ? "/" + encodeURIComponent(q) : ""));
        if (!q) {
          sum.textContent = "";
          body.innerHTML = '<div class="emptybox">Search every work in the collection — ' +
            "titles, dates, media, styles, genres, schools, and descriptions.</div>";
          return;
        }
        const mine = ++seq;
        try {
          const d = await api("/api/works?desc=1&q=" + encodeURIComponent(q));
          if (mine !== seq) return;            // a later keystroke already answered
          const works = d.works;
          sum.textContent = works.length
            ? works.length + (works.length === 1 ? " work" : " works") + " matching “" + q + "”"
            : "";
          body.innerHTML = works.length
            ? worksSection(works, true, browseCtx())
            : '<div class="emptybox">No works match “' + esc(q) + "”.</div>";
          if (works.length)
            bindWorks(works, true, () => browseView("search", input.value.trim()), browseCtx());
        } catch (e) { if (mine === seq) errbox(e); }
      };
      input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(run, 180); });
      input.focus();
      run();
      return;
    }

    if (!value) {
      body.innerHTML = '<div class="emptybox">Pick a ' + esc(facet) + " above to see its works.</div>";
      return;
    }
    const d = await api("/api/works?" + facet + "=" + encodeURIComponent(value));
    const works = d.works;
    // The chip already names the filter; the summary line says how much of the
    // collection it turned out to be.
    sum.textContent = works.length
      ? esc(value) + " — " + works.length + (works.length === 1 ? " work" : " works")
      : "";
    body.innerHTML = works.length
      ? worksSection(works, true, browseCtx())
      : '<div class="emptybox">Nothing here yet.</div>';
    if (works.length) bindWorks(works, true, () => browseView(facet, value), browseCtx());
  } catch (e) { errbox(e); }
}

/* ============================== connections page ============================== */

/* Survives re-renders within the page; `off` is the set of type filters the
   viewer has switched off, and selection deliberately persists across a mode
   switch so you keep your painter when you jump from map to timeline. So does
   the map's zoom and pan (z, px, py) — clicking a painter re-renders the whole
   page, and it would be maddening to be thrown back to the wide shot each time. */
/* The two secondary tiers start hidden, so the map opens on the ties that are
   always true — hand-written links and a shared first movement — rather than the
   denser style/place-time web. A click on their chips brings them in. */
const CONN = { mode: "map", sel: null, off: new Set(["style", "place_time"]),
               data: null, threads: [], z: 1, px: 0, py: 0, fresh: false,
               expanded: false };

/* Diagonal double-arrows: out to fill the screen, in to shrink back. Drawn
   rather than set as a glyph so the two read as a clear pair at any size. */
const ICON_EXPAND =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M15 3h6v6M21 3l-7 7M9 21H3v-6M3 21l7-7"/></svg>';
const ICON_REDUCE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M20 10h-6V4M14 10l7-7M4 14h6v6M10 14l-7 7"/></svg>';
const CONN_MODES = ["map", "timeline", "threads"];
const SUBLINE = {
  map: "every painter, and how the collection ties them together",
  timeline: "four centuries, side by side",
  threads: "curated paths through the collection",
};

function connNode(id) { return (CONN.data.nodes || []).find((n) => n.id === id); }
function nodeSize(n) { return 44 + Math.min(n.works, 20) * 2; }   // 44–84px
function activeLinks() { return CONN.data.links.filter((l) => !CONN.off.has(l.type)); }

/* ---------- the viewer's own arrangement ---------- */

/* Anyone may slide the pucks around, and the arrangement is theirs alone: kept in
   this browser's localStorage, sent nowhere, gone when the site's storage is
   cleared. Only POSITIONS are cached, keyed by painter — never the painters or
   the threads between them, which come fresh from the server on every visit. That
   split is what keeps a rearranged map current: a new artist has no cached entry
   and lands at the computed spot, a new connection is derived server-side and
   simply draws. The cache cannot hold the museum back. */
const PUCKS_KEY = "map-pucks";

function puckCache() {
  try { return JSON.parse(localStorage.getItem(PUCKS_KEY)) || {}; }
  catch (e) { return {}; }
}
function puckCount() { return Object.keys(puckCache()).length; }
function savePucks(entries) {
  if (!entries.length) return;
  const c = puckCache();
  entries.forEach((e) => {
    c[e[0]] = [Math.round(e[1] * 10) / 10, Math.round(e[2] * 10) / 10];
  });
  localStorage.setItem(PUCKS_KEY, JSON.stringify(c));
}
function clearPucks() { localStorage.removeItem(PUCKS_KEY); }

// The same margins the server's layout keeps, so a parked puck can't be pushed
// off the canvas and lost past the edge.
function clampPuckX(x) { return Math.min(CONN.data.canvas.w - 70, Math.max(70, x)); }
function clampPuckY(y) { return Math.min(CONN.data.canvas.h - 40, Math.max(40, y)); }

/* While a puck is in hand, the map behaves like a table of weak magnets: every
   portrait repels whatever presses into it (same polarity), and the painters
   connected to the one in hand are towed along after it (opposite polarity) —
   near, never touching. All the measures are screen pixels, because "in the
   way" and "too close" happen between portraits, and a portrait is a fixed
   pixel circle at every zoom. */
const MAG = {
  gap: 14,        // clear air kept between two portrait rims
  trail: 40,      // slack before a tow engages: a follower rides this far behind
  follow: 0.25,   // and covers at most this share of the hand's journey — ever
  pull: 0.05,     // fraction of the remaining distance a tow closes per step
  pullMax: 6,     // px per step, so a far follower glides rather than teleports
  relax: 0.5,     // fraction of an overlap shrugged off per step
  settleMs: 400,  // the drift after release is brief, then everything parks
};
// How firmly each kind of connection tows. The hand-written ties pull
// hardest; the derived, dashed kinds are looser. Scales the budget as well as
// the pace, so a style tie tows a quarter as far as a curator's note.
const MAG_W = { curator: 1, influence: 1, movement: 0.85, style: 0.5, place_time: 0.5 };

/* Lay the viewer's positions over the fresh graph. Runs on every render, so it
   holds however the data arrived — first load, a re-fetch after a new link, a
   pull. Entries for painters no longer in the museum are pruned as they're
   noticed (a rename changes the key, so that painter simply returns to their
   computed spot — the map heals rather than remembers a ghost). */
function overlayPucks() {
  const g = CONN.data;
  if (!g || !g.nodes) return;
  const c = puckCache();
  const have = new Set();
  g.nodes.forEach((n) => {
    have.add(n.id);
    const p = c[n.id];
    if (p) { n.x = clampPuckX(+p[0] || 0); n.y = clampPuckY(+p[1] || 0); }
  });
  let dropped = false;
  Object.keys(c).forEach((k) => {
    if (!have.has(k)) { delete c[k]; dropped = true; }
  });
  if (dropped) localStorage.setItem(PUCKS_KEY, JSON.stringify(c));
}

/* Keep the address bar shareable without re-routing: assigning location.hash
   would fire hashchange and reload the whole graph on every click. */
function connSyncUrl() {
  const q = new URLSearchParams();
  if (CONN.sel) q.set("artist", connNode(CONN.sel) ? connNode(CONN.sel).name : CONN.sel);
  if (CONN.mode !== "map") q.set("mode", CONN.mode);
  const s = q.toString();
  history.replaceState(null, "", "#/connections" + (s ? "?" + s : ""));
}

function connSelect(id) {
  CONN.sel = CONN.sel === id ? null : id;
  connSyncUrl();
  renderConnections();
}

async function connectionsView(artist, mode) {
  setNav("connections");
  if (CONN_MODES.includes(mode)) CONN.mode = mode;
  try {
    const [g, th] = await Promise.all([
      api("/api/connections"),
      api("/api/threads").catch(() => ({ threads: [] })),
    ]);
    CONN.data = g;
    CONN.threads = th.threads || [];
    // A fresh graph frames itself in wireMap, once the view has a width to
    // measure — opened with air between the pucks rather than squeezed to fit.
    CONN.fresh = true;
    if (artist) {
      const hit = g.nodes.find((n) => n.name.toLowerCase() === artist.toLowerCase());
      CONN.sel = hit ? hit.id : null;
    }
    if (CONN.sel && !connNode(CONN.sel)) CONN.sel = null;   // artist since removed
    renderConnections();
  } catch (e) { errbox(e); }
}

/* The refresh button: pull the artists and connections again without a page
   reload, so a painter or a curator link added in another tab appears here. The
   viewer's own arrangement and their current zoom/pan are kept — refresh brings
   in what's new, it doesn't throw away where you're standing. */
async function refreshMap(btn) {
  if (btn) btn.classList.add("spinning");
  try {
    const [g, th] = await Promise.all([
      api("/api/connections"),
      api("/api/threads").catch(() => ({ threads: [] })),
    ]);
    CONN.data = g;
    CONN.threads = th.threads || [];
    if (CONN.sel && !connNode(CONN.sel)) CONN.sel = null;   // artist since removed
    renderConnections();       // keeps CONN.z/px/py and overlays the cached pucks
    toast("Map refreshed.");
  } catch (e) {
    toast(e.message);
    if (btn) btn.classList.remove("spinning");
  }
}

function renderConnections() {
  overlayPucks();     // the viewer's own arrangement, over whatever just arrived
  const g = CONN.data;
  if (!g.nodes.length) {
    app.innerHTML = page(
      '<div class="pagehead"><div><h1>Connections</h1></div></div>' +
      '<div class="emptybox"><div class="big">No painters to connect yet.</div>' +
      "Once the gallery has a few artists, this map draws the threads between them.</div>");
    return;
  }
  const seg = CONN_MODES.map((m) =>
    '<button type="button" data-mode="' + m + '" class="' + (CONN.mode === m ? "on" : "") + '">' +
    m.charAt(0).toUpperCase() + m.slice(1) + "</button>").join("");
  // Only the kinds the map actually draws — the server decides which those are
  // (links.MAP_TYPES), so a type it won't draw can't leave a dead chip behind.
  const chips = LINK_ORDER.filter((t) => g.types[t]).map((t) => {
    const meta = LINK_TYPES[t], on = !CONN.off.has(t);
    const count = (g.types[t] || {}).count || 0;
    return '<button type="button" class="typechip' + (on ? " on" : "") + '" data-type="' + t +
      '" style="' + (on ? "border-color:" + hexA(meta.color, .47) + ";" : "") + '"' +
      ' aria-pressed="' + on + '">' +
      '<span class="dot"' + (on ? ' style="background:' + meta.color + '"' : "") + "></span>" +
      esc(meta.label) + " <span class=\"tc-n\">" + count + "</span></button>";
  }).join("");

  const body = CONN.mode === "map" ? mapHtml()
             : CONN.mode === "timeline" ? timelineHtml()
             : threadsHtml();

  // On a phone the aside sits far below the view you're looking at, so a selected
  // painter announces itself with a chip in the corner — tap it to drop down to
  // their details. Rendered in every mode; the CSS shows it only where the aside
  // isn't already beside you.
  const selNode = CONN.sel && connNode(CONN.sel);
  const chip = selNode
    ? '<button type="button" class="conn-selchip" id="conn-selchip" aria-label="See ' +
      esc(selNode.name) + "’s connections\">" +
      '<img src="/thumb/' + selNode.cover + '" alt="">' +
      '<span class="cs-nm">' + esc(selNode.name) + "</span>" +
      '<span class="cs-go" aria-hidden="true">↓</span></button>'
    : "";

  app.innerHTML =
    '<div class="conn-sub"><div class="titlegroup"><h1>Connections</h1>' +
    '<span class="conn-subline">' + esc(SUBLINE[CONN.mode]) + "</span></div>" +
    '<div class="conn-ctl"><div class="segmented">' + seg + "</div>" +
    '<div class="typechips">' + chips + "</div></div></div>" +
    '<div class="conn-body"><div class="conn-main">' + body + "</div>" +
    '<aside class="conn-aside' + (selNode ? "" : " noselection") + '">' +
    asideHtml() + "</aside></div>" + chip;

  app.querySelectorAll(".segmented button").forEach((b) =>
    b.addEventListener("click", () => {
      CONN.mode = b.dataset.mode; connSyncUrl(); renderConnections();
    }));
  app.querySelectorAll(".typechip").forEach((b) =>
    b.addEventListener("click", () => {
      const t = b.dataset.type;
      if (CONN.off.has(t)) CONN.off.delete(t); else CONN.off.add(t);
      renderConnections();
    }));
  app.querySelectorAll("[data-select]").forEach((el) =>
    el.addEventListener("click", (e) => { e.preventDefault(); connSelect(el.dataset.select); }));
  const chipEl = $("#conn-selchip");
  if (chipEl) chipEl.addEventListener("click", () => {
    // Drop the reader down to the panel with the details. If they were in the
    // full-screen map, come out of it first — the panel is behind it otherwise.
    if (CONN.expanded) setMapExpanded(false);
    const aside = document.querySelector(".conn-aside");
    if (aside) aside.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  wireAside();
  wireMap();
}

/* ---------- map ---------- */

/* A quadratic bézier between two nodes, trimmed to each rim so the curve starts
   at the edge of the portrait rather than under it. The control point is pushed
   perpendicular to the chord — a straight line between every pair would collapse
   parallel links on top of each other.

   ppu is the rendered pixels per canvas unit. The trim is the one screen-space
   measure in here, because a portrait is a fixed px circle at every zoom, so it
   has to be converted into canvas units or the threads detach from the faces as
   you lean in. Where the portraits overlap outright the trim is capped, leaving
   a stub tucked under them rather than a curve drawn backwards. */
function edgePath(a, b, ppu) {
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  let r1 = (nodeSize(a) / 2 + 6) / ppu, r2 = (nodeSize(b) / 2 + 6) / ppu;
  const cap = len * 0.86;
  if (r1 + r2 > cap) { const f = cap / (r1 + r2); r1 *= f; r2 *= f; }
  const x1 = a.x + dx * (r1 / len), y1 = a.y + dy * (r1 / len);
  const x2 = b.x - dx * (r2 / len), y2 = b.y - dy * (r2 / len);
  const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
  const k = Math.min(60, Math.max(18, len * 0.13));
  return "M " + x1 + " " + y1 + " Q " + (mx - dy / len * k) + " " + (my + dx / len * k) +
         " " + x2 + " " + y2;
}

/* Redrawn on every zoom step, since the rim trim moves with it — a few dozen
   paths of string, and the weights are pinned to px so a thread stays a thread. */
function edgesHtml(ppu) {
  const sel = CONN.sel;
  return activeLinks().map((l) => {
    const a = connNode(l.a_id), b = connNode(l.b_id);
    if (!a || !b) return "";
    const t = LINK_TYPES[l.type] || LINK_TYPES.movement;
    const touches = sel && (l.a_id === sel || l.b_id === sel);
    const op = sel ? (touches ? .95 : .07) : (l.type === "curator" ? .7 : .45);
    // data-a/b so a puck being dragged can find and redraw just its own threads.
    return '<path d="' + edgePath(a, b, ppu) + '" stroke="' + t.color +
      '" stroke-width="' + t.w + '" vector-effect="non-scaling-stroke"' +
      (t.dash ? ' stroke-dasharray="' + t.dash + '"' : "") +
      ' data-a="' + esc(l.a_id) + '" data-b="' + esc(l.b_id) + '"' +
      ' opacity="' + op + '" fill="none"></path>';
  }).join("");
}

function mapHtml() {
  const g = CONN.data, sel = CONN.sel;
  const nbr = new Set();
  if (sel) activeLinks().forEach((l) => {
    if (l.a_id === sel) nbr.add(l.b_id);
    if (l.b_id === sel) nbr.add(l.a_id);
  });

  const nodes = g.nodes.map((n) => {
    const s = nodeSize(n), isSel = sel === n.id;
    const dim = sel && !isSel && !nbr.has(n.id);
    return '<button type="button" class="map-node' + (isSel ? " sel" : "") + (dim ? " dim" : "") +
      '" data-select="' + esc(n.id) + '" style="left:' + (n.x / g.canvas.w * 100).toFixed(2) +
      "%;top:" + (n.y / g.canvas.h * 100).toFixed(2) + '%">' +
      // draggable=false: without it, dragging a portrait starts the browser's own
      // image drag — a ghost thumbnail rides the cursor, the pointer stream is
      // CANCELLED, and the puck dies a few pixels in. Synthetic pointer events
      // never enter that machinery, which is how this survived every test.
      '<img src="/thumb/' + n.cover + '" loading="lazy" alt="" draggable="false" style="width:' + s +
      "px;height:" + s + 'px">' +
      '<span class="nlabel">' + esc(n.name) + "</span></button>";
  }).join("");

  const clusters = (g.clusters || []).map((c) =>
    '<span class="cluster-label" style="left:' + (c.x / g.canvas.w * 100).toFixed(2) +
    "%;top:" + (c.y / g.canvas.h * 100).toFixed(2) + '%">' + esc(c.label) + "</span>").join("");

  /* The svg is left empty: its threads can't be drawn until the window has been
     measured, so wireMap fills them in on the same tick, before the paint. */
  return (
    '<div class="map-view" id="mapview">' +
    '<div class="map-canvas" id="mapcanvas">' +
    '<svg viewBox="0 0 ' + g.canvas.w + " " + g.canvas.h +
    '" preserveAspectRatio="none" aria-hidden="true"></svg>' +
    clusters + nodes + "</div>" +
    '<button type="button" class="map-expand" id="map-expand"' +
    ' title="Expand the map to full screen" aria-label="Expand the map">' +
    ICON_EXPAND + "</button>" +
    '<button type="button" class="map-refresh" id="map-refresh"' +
    ' title="Refresh — pull the latest artists and connections"' +
    ' aria-label="Refresh the map">⟳</button>' +
    '<div class="map-zoom">' +
    '<button type="button" id="mapin" title="Zoom in" aria-label="Zoom in">+</button>' +
    '<button type="button" id="mapout" title="Zoom out" aria-label="Zoom out">&minus;</button>' +
    "</div></div>" +
    '<p class="conn-caption" id="map-caption">' + mapCaptionHtml() + "</p>"
  );
}

/* Rebuilt in place after a drag drops, so "reset" appears the moment there's an
   arrangement to reset — without repainting the whole map out from under it. */
function mapCaptionHtml() {
  return (
    "Click a painter to trace their connections · drag one to park them where you " +
    "like — their connections drift along and the crowd steps aside, remembered on " +
    "this device only · scroll or pinch to spread them out · " +
    "use the tags above to add or hide kinds of connection" +
    (puckCount()
      ? ' · <button type="button" class="linkbtn" id="map-reset">reset my arrangement</button>'
      : "")
  );
}

function syncMapCaption() {
  const cap = $("#map-caption");
  if (!cap) return;
  cap.innerHTML = mapCaptionHtml();
  wireMapReset();
}

function wireMapReset() {
  const b = $("#map-reset");
  if (b) b.addEventListener("click", async () => {
    clearPucks();
    // Refetch rather than un-move: the computed spots were overwritten in place,
    // and the server is the one party that still knows them.
    CONN.data = await api("/api/connections");
    renderConnections();
    toast("Every painter back to the drawn map.");
  });
}

/* ---------- map zoom ---------- */

/* Zoom spreads the map rather than magnifying it: the canvas box grows, the
   percentage node positions spread apart with it, and everything measured in
   pixels — the portraits, their labels, the thread weights — stays exactly as it
   was. So leaning in buys room between painters, which is the whole point. */
const Z_MIN = 1;

function mapView() { return $("#mapview"); }

/* Enough zoom to pull the portraits apart at any width. A flat cap can't do it:
   a phone starts the canvas at a quarter of its design size, where even 2x
   leaves the faces touching. */
function zMax(view) {
  return Math.min(8, Math.max(2.5, 2600 / (view.clientWidth || 1000)));
}

/* How the map opens: the canvas rendered this many screen pixels per design
   pixel, so the portraits carry real air between them rather than being packed
   down to fit the viewport. The layout keeps ~92 design px between neighbours,
   so 1.3 leaves ~120 — clear of even an 84px portrait. The map spills past the
   frame and pans, which is the trade for the breathing room. */
const MAP_FIT = 1.3;

function frameMap(view) {
  const w = view.clientWidth || 1000, h = view.clientHeight || 500;
  CONN.z = Math.min(zMax(view), Math.max(Z_MIN, CONN.data.canvas.w / w * MAP_FIT));
  // Centre the overflow instead of pinning the top-left corner. applyZoom clamps
  // these back inside the pannable range, so the halves are only a starting point.
  CONN.px = w * (1 - CONN.z) / 2;
  CONN.py = h * (1 - CONN.z) / 2;
}

function applyZoom() {
  const view = mapView();
  if (!view) return;
  const w = view.clientWidth, h = view.clientHeight;
  CONN.z = Math.min(zMax(view), Math.max(Z_MIN, CONN.z));
  // Never pan past an edge, which at rest pins the canvas back into the corner.
  CONN.px = Math.min(0, Math.max(w * (1 - CONN.z), CONN.px));
  CONN.py = Math.min(0, Math.max(h * (1 - CONN.z), CONN.py));

  const canvas = $("#mapcanvas");
  canvas.style.setProperty("--z", CONN.z);
  canvas.style.setProperty("--px", CONN.px.toFixed(1) + "px");
  canvas.style.setProperty("--py", CONN.py.toFixed(1) + "px");
  canvas.querySelector("svg").innerHTML = edgesHtml(w * CONN.z / CONN.data.canvas.w);

  view.classList.toggle("pannable", CONN.z > Z_MIN);
  $("#mapin").disabled = CONN.z >= zMax(view) - 1e-3;
  $("#mapout").disabled = CONN.z <= Z_MIN + 1e-3;
}

/* Holds the point under the cursor (or the pinch, or the middle of the window)
   still while the map spreads around it. Returns whether anything actually
   moved, so the wheel knows whether it owes the page a scroll. */
function zoomTo(z, cx, cy) {
  const view = mapView();
  if (!view) return false;
  const z0 = CONN.z, z1 = Math.min(zMax(view), Math.max(Z_MIN, z));
  if (Math.abs(z1 - z0) < 5e-4) return false;
  const r = view.getBoundingClientRect();
  const fx = cx == null ? r.width / 2 : cx - r.left;
  const fy = cy == null ? r.height / 2 : cy - r.top;
  CONN.px = fx - (fx - CONN.px) * (z1 / z0);
  CONN.py = fy - (fy - CONN.py) * (z1 / z0);
  CONN.z = z1;
  applyZoom();
  return true;
}

// Full screen is a plain class toggle rather than the Fullscreen API: it keeps
// the map's own controls (and the selection chip) exactly where they are, and
// survives the re-render a selection triggers. Reframes to the new box each way,
// so the portraits carry the same air whether the map is a strip or the screen.
function setMapExpanded(on) {
  const view = mapView();
  if (!view) return;
  CONN.expanded = on;
  view.classList.toggle("expanded", on);
  document.body.classList.toggle("map-full", on);
  const b = $("#map-expand");
  if (b) {
    b.innerHTML = on ? ICON_REDUCE : ICON_EXPAND;
    b.title = on ? "Reduce the map" : "Expand the map to full screen";
    b.setAttribute("aria-label", b.title);
  }
  frameMap(view);       // the box just changed size — measure it and re-fit
  applyZoom();
}

function wireMap() {
  const view = mapView();
  if (!view) return;
  // An expansion survives the re-render a selection triggers: re-dress the DOM
  // before measuring, since the frame depends on the view's real size.
  if (CONN.expanded) {
    view.classList.add("expanded");
    document.body.classList.add("map-full");
    const b = $("#map-expand");
    if (b) { b.innerHTML = ICON_REDUCE; b.title = "Reduce the map";
             b.setAttribute("aria-label", "Reduce the map"); }
  }
  // A freshly loaded graph frames itself once, here, where the view finally has
  // a width. Re-renders (a chip toggled, a painter selected) keep the zoom and
  // pan the viewer had — only connectionsView sets fresh.
  if (CONN.fresh) { frameMap(view); CONN.fresh = false; }
  applyZoom();

  const ex = $("#map-expand");
  if (ex) ex.addEventListener("click", () => setMapExpanded(!CONN.expanded));
  const rf = $("#map-refresh");
  if (rf) rf.addEventListener("click", () => refreshMap(rf));

  view.addEventListener("wheel", (e) => {
    // Only swallow the page scroll when the wheel actually moved the map, so
    // scrolling on past a map that's already zoomed out still leaves the page.
    const px = e.deltaY * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 320 : 1);
    if (zoomTo(CONN.z * Math.exp(-px * 0.002), e.clientX, e.clientY)) e.preventDefault();
  }, { passive: false });

  $("#mapin").addEventListener("click", () => zoomTo(CONN.z * 1.45));
  $("#mapout").addEventListener("click", () => zoomTo(CONN.z / 1.45));

  /* One finger drags, two pinch — and a finger that lands ON a painter moves the
     painter, not the map. Pointer events cover mouse, touch and pen at once; the
     moves are watched on the window so a drag that outruns the cursor and leaves
     the map doesn't just stop dead. */
  const pts = new Map();
  let drag = null, pinch = null, puck = null, swallow = false;

  const span = () => {
    const [a, b] = Array.from(pts.values());
    return {
      d: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2,
    };
  };

  const positionPuck = (n, el) => {
    el.style.left = (n.x / CONN.data.canvas.w * 100).toFixed(2) + "%";
    el.style.top = (n.y / CONN.data.canvas.h * 100).toFixed(2) + "%";
  };

  // Only the threads tied to painters who moved are redrawn — the rest of the
  // svg has nothing to say about it, and a big museum has a lot of rest.
  const redrawEdgesAmong = (ids) => {
    const svg = $("#mapcanvas").querySelector("svg");
    const ppu = view.clientWidth * CONN.z / CONN.data.canvas.w;
    svg.querySelectorAll("path").forEach((p) => {
      if (!ids.has(p.dataset.a) && !ids.has(p.dataset.b)) return;
      const a = connNode(p.dataset.a), b = connNode(p.dataset.b);
      if (a && b) p.setAttribute("d", edgePath(a, b, ppu));
    });
  };

  /* The magnet field around one drag. Built when a puck crosses the click
     threshold, stepped on every pointer move, allowed a short drift after
     release.

     One humility keeps the field sane at every viewport: the magnets never
     demand room the resting map didn't afford. Each pair's repulsion stops at
     its own starting distance when that's tighter than the portrait ring, and
     a towed painter follows at the offset it began with rather than being
     reeled all the way in. Where the map is roomy that IS ring behaviour;
     where portraits already sit closer than the ring (a phone at the wide
     shot, where sixty screen px is half the canvas) the field preserves the
     local density instead of fighting it — the constellation slides along
     with the hand rather than detonating to the walls.

     And one hard limit keeps the attraction weak: a follower may travel only a
     fraction of the way the hand does (MAG.follow). Dragging is how the viewer
     UNTANGLES the map, so the hand must always be able to win — the circle
     comes along as a hint of company, never as a knot arriving with you. */
  const makeSim = (dragId) => {
    const g = CONN.data;
    const byId = new Map(g.nodes.map((n) => [n.id, n]));
    const els = new Map();
    $("#mapcanvas").querySelectorAll(".map-node").forEach((el) =>
      els.set(el.dataset.select, el));
    const start = new Map(g.nodes.map((n) => [n.id, [n.x, n.y]]));
    const tow = new Map();      // neighbour id -> strongest visible tie's pull
    activeLinks().forEach((l) => {
      const o = l.a_id === dragId ? l.b_id : l.b_id === dragId ? l.a_id : null;
      if (o) tow.set(o, Math.max(tow.get(o) || 0, MAG_W[l.type] || 0.5));
    });
    const active = new Set(tow.keys());   // who the field has reached so far
    active.add(dragId);
    const moved = new Set();              // everyone displaced at any point

    const step = (towOn) => {
      const kx = view.clientWidth * CONN.z / g.canvas.w || 1;
      const ky = view.clientHeight * CONN.z / g.canvas.h || 1;
      const D = byId.get(dragId);
      const disp = new Map();
      const shove = (id, dx, dy) => {
        const v = disp.get(id) || [0, 0];
        v[0] += dx; v[1] += dy;
        disp.set(id, v);
      };
      // Opposite polarity: connected painters are towed after the hand — while
      // it moves, and for a short glide after release. Not during the final
      // park, or a straggler would cross the last stretch in one silent jump.
      // Each follows at the offset it STARTED with, plus the trailing slack:
      // the constellation translates with the hand rather than contracting
      // onto it. That target means the field is born in equilibrium — nothing
      // is pre-tensioned, so a nudge shorter than the slack stirs nobody, and
      // every bit of motion in the map traces back to the drag itself.
      //
      // Above all it is a WEAK magnet, and the budget below is what makes that
      // a promise rather than a hope: however far the hand has travelled, a
      // follower may cover only a quarter of it. So the gap always opens as
      // you pull — carry a painter clear across the map and their circle has
      // drifted a few inches after them. Without this the tow closes on its
      // target within a few pointer moves, which reads as a rigid tether: the
      // whole clique arrives with you and the map is no tidier than before.
      const sd = start.get(dragId);
      const handWent = Math.hypot((D.x - sd[0]) * kx, (D.y - sd[1]) * ky);
      if (towOn) tow.forEach((w, id) => {
        const n = byId.get(id);
        if (!n) return;
        const dx = (n.x - D.x) * kx, dy = (n.y - D.y) * ky;
        const d = Math.hypot(dx, dy) || 1;
        const sn = start.get(id);
        const d0 = Math.hypot((sn[0] - sd[0]) * kx, (sn[1] - sd[1]) * ky);
        if (d <= d0 + MAG.trail) return;  // near its place in the formation
        // Spent against how far this painter has ALREADY drifted, whether towed
        // or shouldered aside — the budget is on the painter, not on the tie.
        const gone = Math.hypot((n.x - sn[0]) * kx, (n.y - sn[1]) * ky);
        const budget = handWent * MAG.follow * w - gone;
        if (budget <= 0) return;
        const pull = Math.min(MAG.pullMax, budget,
                              (d - d0 - MAG.trail) * MAG.pull * w);
        shove(id, -dx / d * pull, -dy / d * pull);
      });
      // Same polarity: whatever the disturbance presses into gives way.
      const nodes = g.nodes;
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          if (!active.has(a.id) && !active.has(b.id)) continue;
          const dx = (b.x - a.x) * kx, dy = (b.y - a.y) * ky;
          const d = Math.hypot(dx, dy);
          const sa = start.get(a.id), sb = start.get(b.id);
          const thr = Math.min((nodeSize(a) + nodeSize(b)) / 2 + MAG.gap,
                               Math.hypot((sb[0] - sa[0]) * kx, (sb[1] - sa[1]) * ky));
          if (d >= thr) continue;
          const push = (thr - d) * MAG.relax;
          // Dead underneath each other: part them along the canvas, any way.
          const ux = d > 0.01 ? dx / d : 1, uy = d > 0.01 ? dy / d : 0;
          if (a.id === dragId) shove(b.id, ux * push, uy * push);
          else if (b.id === dragId) shove(a.id, -ux * push, -uy * push);
          else {
            shove(a.id, -ux * push / 2, -uy * push / 2);
            shove(b.id, ux * push / 2, uy * push / 2);
          }
        }
      }
      // The hand is pinned to the pointer; everyone else drifts and clamps.
      let maxd = 0;
      const stirred = new Set([dragId]);
      disp.forEach((v, id) => {
        if (id === dragId) return;
        const n = byId.get(id);
        if (!n) return;
        const x = clampPuckX(n.x + v[0] / kx), y = clampPuckY(n.y + v[1] / ky);
        const went = Math.hypot((x - n.x) * kx, (y - n.y) * ky);
        if (went < 0.05) return;
        n.x = x; n.y = y;
        maxd = Math.max(maxd, went);
        active.add(id); moved.add(id); stirred.add(id);
        const el = els.get(id);
        if (el) positionPuck(n, el);
      });
      redrawEdgesAmong(stirred);
      return maxd;
    };

    return {
      step,
      // A cancelled gesture never happened: everyone back where they started.
      restore: () => {
        const back = new Set(moved);
        back.add(dragId);
        back.forEach((id) => {
          const n = byId.get(id), p = start.get(id);
          if (!n || !p) return;
          n.x = p[0]; n.y = p[1];
          const el = els.get(id);
          if (el) positionPuck(n, el);
        });
        redrawEdgesAmong(back);
      },
      // The whole rearrangement is the viewer's now — the towed and the
      // shouldered-aside alike — or a re-render would snap them all back.
      save: () => {
        const D = byId.get(dragId);
        const entries = [[dragId, D.x, D.y]];
        moved.forEach((id) => {
          const n = byId.get(id), p = start.get(id);
          if (!n || !p) return;
          if (Math.abs(n.x - p[0]) + Math.abs(n.y - p[1]) > 2) entries.push([id, n.x, n.y]);
        });
        savePucks(entries);
      },
    };
  };

  /* After release the field relaxes for a moment — towed painters glide a
     little further, at the same pace they trailed at — then everything parks
     and is remembered. Parking resolves only contact: any overlap the drag
     left behind shrugs itself apart in a few converging steps, but no tow, so
     a follower that didn't make it simply stays where it got to. Animated
     where there are frames to animate on; completed on the spot where there
     aren't (a hidden tab). */
  let settling = null;          // { sim, raf }

  const park = (sim) => {
    for (let i = 0; i < 12; i++) if (sim.step(false) < 0.4) break;
    sim.save();
    syncMapCaption();           // "reset" appears once there's something to reset
  };

  const finishSettle = () => {
    if (!settling) return;
    cancelAnimationFrame(settling.raf);
    const sim = settling.sim;
    settling = null;
    park(sim);
  };

  const settleOut = (sim) => {
    if (document.hidden) {
      for (let i = 0; i < 24; i++) if (sim.step(true) < 0.4) break;
      park(sim);
      return;
    }
    const t0 = performance.now();
    settling = { sim, raf: 0 };
    const tick = (t) => {
      if (!settling || settling.sim !== sim) return;
      if (t - t0 > MAG.settleMs || sim.step(true) < 0.4) finishSettle();
      else settling.raf = requestAnimationFrame(tick);
    };
    settling.raf = requestAnimationFrame(tick);
  };

  const dropPuck = (restore) => {
    if (!puck) return;
    if (restore) {
      if (puck.sim) puck.sim.restore();
      else {
        puck.node.x = puck.ox; puck.node.y = puck.oy;
        positionPuck(puck.node, puck.el);
        redrawEdgesAmong(new Set([puck.id]));
      }
    } else if (puck.moved > 6 && puck.sim) {
      settleOut(puck.sim);
    }
    puck.el.classList.remove("dragging");
    puck = null;
  };

  // Belt to the img's draggable=false: nothing on the map may start a native
  // drag, whatever it is — a drag here is always ours.
  view.addEventListener("dragstart", (e) => e.preventDefault());

  view.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // The +/- control sits over the map but isn't part of it: a press that drifts
    // a few px there should still count as a press, not a drag that pans the map
    // and then eats its own click.
    if (e.target.closest(".map-zoom")) return;
    // A new grab mid-drift finishes the old drift on the spot, so the field it
    // snapshots is already at rest.
    finishSettle();
    swallow = false;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      // A second finger means zoom, not placement: the held painter goes back
      // where they were picked up, and the pinch takes over cleanly.
      dropPuck(true);
      pinch = span();
      drag = null;
    } else if (pts.size === 1) {
      const el = e.target.closest(".map-node");
      const n = el && connNode(el.dataset.select);
      if (n) puck = { el, node: n, id: n.id, sx: e.clientX, sy: e.clientY,
                      ox: n.x, oy: n.y, moved: 0, sim: null };
      else drag = { x: e.clientX, y: e.clientY, moved: 0 };
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  });

  function onMove(e) {
    const p = pts.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX; p.y = e.clientY;
    if (puck && pts.size === 1) {
      const dx = e.clientX - puck.sx, dy = e.clientY - puck.sy;
      puck.moved = Math.max(puck.moved, Math.abs(dx) + Math.abs(dy));
      if (puck.moved <= 6) return;   // under the click threshold it's still a click
      swallow = true;
      puck.el.classList.add("dragging");
      // The field wakes on the same threshold, snapshotting the map before
      // anything has moved — a cancel must know where everyone was.
      if (!puck.sim) puck.sim = makeSim(puck.id);
      /* Screen px -> canvas units, per axis: the canvas is 1600x780 stretched to
         the view times zoom, and the two stretches differ. One shared ppu here
         would make a puck drift off the pointer vertically. */
      const px = view.clientWidth * CONN.z / CONN.data.canvas.w;
      const py = view.clientHeight * CONN.z / CONN.data.canvas.h;
      puck.node.x = clampPuckX(puck.ox + dx / px);
      puck.node.y = clampPuckY(puck.oy + dy / py);
      positionPuck(puck.node, puck.el);
      puck.sim.step(true);           // tow the connected, shoulder the rest aside
    } else if (pinch && pts.size >= 2) {
      // The fingers' midpoint is both the zoom focus and the pan handle, which
      // is what a two-finger drag feels like everywhere else.
      const m = span();
      CONN.px += m.cx - pinch.cx;
      CONN.py += m.cy - pinch.cy;
      pinch.cx = m.cx; pinch.cy = m.cy;
      if (!zoomTo(CONN.z * (m.d / pinch.d), m.cx, m.cy)) applyZoom();
      pinch.d = m.d;
      swallow = true;
    } else if (drag && CONN.z > Z_MIN) {
      CONN.px += e.clientX - drag.x;
      CONN.py += e.clientY - drag.y;
      drag.moved += Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y);
      drag.x = e.clientX; drag.y = e.clientY;
      if (drag.moved > 6) { swallow = true; view.classList.add("panning"); }
      applyZoom();
    }
  }

  function onUp(e) {
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (pts.size) return;
    // A cancel is the browser taking the pointer away mid-gesture — nobody chose
    // that spot. Put the painter back rather than remember a half-drag; only a
    // real release parks them.
    dropPuck(e.type === "pointercancel");
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    view.classList.remove("panning");
    drag = null;
  }

  // A drag that happens to end on a painter shouldn't also open them.
  view.addEventListener("click", (e) => {
    if (swallow) { e.stopPropagation(); e.preventDefault(); swallow = false; return; }
    // A plain tap on the bare canvas — not a puck, not a control, not the tail
    // of a drag — lets the current selection go, the way tapping away from a
    // thing usually does. The capture phase above has already bailed on a drag.
    if (CONN.sel && !e.target.closest(".map-node, .map-zoom, .map-refresh, .map-expand")) {
      connSelect(null);
    }
  }, true);

  wireMapReset();
}

/* Both the rim trim and the pan clamp are measured against the window, so a
   resize has to redraw them. Registered once — the map's own DOM is replaced on
   every render, and a listener per render would pile up. */
window.addEventListener("resize", () => { if (mapView()) applyZoom(); });

// Escape leaves the full-screen map, the same key that leaves anything full.
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && CONN.expanded && mapView()) setMapExpanded(false);
});

/* ---------- timeline ---------- */

function timelineHtml() {
  const g = CONN.data;
  const dated = g.nodes.filter((n) => n.born && n.died);
  if (!dated.length) {
    return '<div class="emptybox"><div class="big">No life dates yet.</div>' +
      "The timeline plots birth and death years — look an artist up from their page " +
      "(<b>Owner tools → Bio &amp; details</b>) and they'll appear here.</div>";
  }
  const Y0 = Math.floor(Math.min.apply(null, dated.map((n) => n.born)) / 50) * 50;
  const Y1 = Math.ceil(Math.max.apply(null, dated.map((n) => n.died)) / 50) * 50;
  const span = Math.max(1, Y1 - Y0);
  const pct = (y) => ((y - Y0) / span * 100).toFixed(2);

  let ticks = "";
  for (let y = Y0; y <= Y1; y += 50) {
    ticks += '<span class="tl-line" style="left:' + pct(y) + '%"></span>' +
             '<span class="tl-year" style="left:' + pct(y) + '%">' + y + "</span>";
  }
  // Group under movement headings, oldest movement first — the same reading order
  // the map lays out left-to-right.
  const groups = {};
  dated.forEach((n) => (groups[n.movement] = groups[n.movement] || []).push(n));
  const order = Object.keys(groups).sort((a, b) =>
    Math.min.apply(null, groups[a].map((n) => n.born)) -
    Math.min.apply(null, groups[b].map((n) => n.born)) || a.localeCompare(b));

  const rows = order.map((m) =>
    '<div class="tl-head">' + esc(m) + "</div>" +
    groups[m].slice().sort((a, b) => a.born - b.born).map((n) => {
      const life = Math.max(1, n.died - n.born);
      const tick = n.year_min
        ? '<span class="tl-tick" style="left:' + ((n.year_min - n.born) / life * 100).toFixed(2) +
          "%;width:" + Math.max(1.5, ((n.year_max - n.year_min) / life * 100)).toFixed(2) + '%"></span>'
        : "";
      return '<div class="tl-row"><button type="button" class="tl-bar' +
        (CONN.sel === n.id ? " sel" : "") + '" data-select="' + esc(n.id) +
        '" style="left:' + pct(n.born) + "%;width:" + ((life / span) * 100).toFixed(2) + '%">' +
        '<img src="/thumb/' + n.cover + '" loading="lazy" alt="">' +
        '<span class="nm">' + esc(n.name) + "</span>" +
        '<span class="yr">' + n.born + "–" + n.died + "</span>" + tick + "</button></div>";
    }).join("")).join("");

  const undated = g.nodes.length - dated.length;
  return '<div class="tl-wrap">' + ticks + "<div>" + rows + "</div>" +
    '<p class="conn-caption">Bars span lifetimes · the gold tick marks the years ' +
    "represented in this collection" +
    (undated ? " · " + undated + " painter" + (undated === 1 ? "" : "s") +
      " without life dates aren't plotted" : "") + "</p></div>";
}

/* ---------- threads ---------- */

function threadsHtml() {
  const mine = canCurate();
  if (!CONN.threads.length) {
    return '<div class="emptybox"><div class="big">No threads yet.</div>' +
      "A thread is a path someone walked through the collection — a handful of painters " +
      "in order, each with a line saying why they follow the last." +
      (mine ? '<div style="margin-top:18px"><button class="cta-btn" id="th-new">+ New thread</button></div>' : "") +
      "</div>";
  }
  const items = CONN.threads.map((t, i) => {
    const steps = t.steps.map((s, j) => {
      // Resolve the step to a real node rather than lowercasing the name into an
      // id — a step whose painter isn't on the map just isn't clickable.
      const node = CONN.data.nodes.find((n) => n.name.toLowerCase() === s.artist.toLowerCase());
      /* Only the top of the card is the painter's: the portrait and the name. The
         note below is prose, left outside the button so a painting it names can be
         its own link — and so the reader can rest a cursor on a sentence without
         the whole card offering to take them somewhere else. */
      return (j ? '<span class="th-arrow">→</span>' : "") +
        '<div class="th-step">' +
        '<button type="button" class="th-who"' +
        (node ? ' data-select="' + esc(node.id) + '"' : " disabled") + ">" +
        '<img src="/thumb/' + s.cover + '" loading="lazy" alt="">' +
        '<span class="nm">' + esc(s.artist) + "</span></button>" +
        (s.note ? '<div class="note">' + linkXrefs(richDescHtml(s.note), s.xref) + "</div>" : "") +
        "</div>";
    }).join("");
    return '<div class="thread">' +
      '<div class="th-eyebrow">Thread ' + String(i + 1).padStart(2, "0") + "</div>" +
      '<div class="th-title">' + esc(t.title) + "</div>" +
      (t.description ? '<div class="th-desc">' + esc(t.description) + "</div>" : "") +
      '<div class="th-chain">' + steps + "</div>" +
      (t.can_edit
        ? '<div class="th-act"><button class="linkbtn" data-edit-thread="' + esc(t.id) +
          '">edit</button><button class="linkbtn" data-del-thread="' + esc(t.id) +
          '">delete</button></div>'
        : "") + "</div>";
  }).join("");
  return '<div class="threads-wrap">' + items +
    '<p class="conn-caption">Threads are curator-written paths through the collection — ' +
    "click any step for details</p>" +
    (mine ? '<div style="margin-top:18px"><button class="cta-btn" id="th-new">+ New thread</button></div>' : "") +
    "</div>";
}

/* ---------- side panel ---------- */

function asideHtml() {
  const g = CONN.data;
  if (!CONN.sel || !connNode(CONN.sel)) {
    const rows = LINK_ORDER.map((t) => {
      const meta = LINK_TYPES[t], info = g.types[t] || {};
      const style = t === "place_time" ? "dashed" : t === "subject" ? "dotted" : "solid";
      return '<span class="legend-row"><span class="lr">' +
        '<span class="swatch" style="border-top:' + (t === "curator" ? 3 : 2) + "px " + style +
        " " + meta.color + '"></span>' +
        '<span class="lname">' + esc(meta.label) + "</span>" +
        '<span class="lcount">' + (info.count || 0) +
        ((info.count || 0) === 1 ? " link" : " links") + "</span></span>" +
        '<span class="ldesc">' + esc(info.desc || "") + "</span></span>";
    }).join("");
    const first = g.nodes.slice().sort((a, b) => b.works - a.works)[0];
    return '<p class="aside-label">Reading the map</p>' + rows +
      '<p class="aside-explain">Click any painter to see who they knew, followed, or ' +
      "answered. Owners and curators can add their own links with a note — the " +
      "terracotta threads.</p>" +
      (first ? '<button type="button" class="cta-btn" data-select="' + esc(first.id) +
        '">Try it — start with ' + esc(first.name.split(" ").pop()) + "</button>" : "");
  }

  const n = connNode(CONN.sel);
  const conns = activeLinks().filter((l) => l.a_id === CONN.sel || l.b_id === CONN.sel);
  const rows = conns.map((l) => {
    const other = connNode(l.a_id === CONN.sel ? l.b_id : l.a_id);
    const t = LINK_TYPES[l.type] || LINK_TYPES.movement;
    if (!other) return "";
    const mineToEdit = l.id && canCurate();
    return '<button type="button" class="aside-conn" data-select="' + esc(other.id) + '">' +
      '<span class="ct"><span class="cdot" style="background:' + t.color + '"></span>' +
      '<span class="clabel" style="color:' + t.color + '">' + esc(t.label) + "</span>" +
      (mineToEdit ? '<span class="cedit" data-del-link="' + esc(l.id) + '" role="button">remove</span>' : "") +
      "</span>" +
      '<span class="cname">' + esc(other.name) + "</span>" +
      (l.note ? '<span class="cnote">' +
        (l.derived ? esc(l.note) : linkXrefs(richDescHtml(l.note), l.xref, true)) +
        "</span>" : "") + "</button>";
  }).join("");
  const dates = [n.born && n.died ? n.born + "–" + n.died : "",
                 n.works + (n.works === 1 ? " work" : " works") + " in the collection"]
                .filter(Boolean).join(" · ");
  return (
    '<div class="aside-head"><img src="/thumb/' + n.cover + '" alt="">' +
    '<button type="button" class="aside-x" id="aside-x" aria-label="Deselect">✕</button></div>' +
    "<h2>" + esc(n.name) + "</h2>" +
    '<p class="aside-dates">' + esc(dates) + "</p>" +
    (n.movement ? '<p class="aside-mov">' + esc(n.movement) + "</p>" : "") +
    '<div class="aside-rule"></div>' +
    '<p class="aside-label">' + conns.length + " connection" + (conns.length === 1 ? "" : "s") + "</p>" +
    (rows || '<p class="tiny">No connections of the kinds you\'re showing.</p>') +
    '<a class="cta-btn" href="#/artist/' + encodeURIComponent(n.name) + '">View artist page →</a>' +
    (canCurate() ? '<button type="button" class="ghost-btn" id="aside-add">+ Add a curator link</button>' : "")
  );
}

function wireAside() {
  const x = $("#aside-x");
  if (x) x.addEventListener("click", () => { CONN.sel = null; connSyncUrl(); renderConnections(); });
  const add = $("#aside-add");
  if (add) add.addEventListener("click", () => addLinkDialog(connNode(CONN.sel)));
  // Wired before the row's own click delegation gets a look in, so a painting
  // named in a note opens it rather than selecting the painter next door.
  wireXrefs(app);
  const nt = $("#th-new");
  if (nt) nt.addEventListener("click", () => threadDialog(null));
  app.querySelectorAll("[data-edit-thread]").forEach((b) =>
    b.addEventListener("click", () =>
      threadDialog(CONN.threads.find((t) => t.id === b.dataset.editThread))));
  app.querySelectorAll("[data-del-thread]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!confirm("Delete this thread? The paintings stay where they are.")) return;
      try {
        await api("/api/threads/" + encodeURIComponent(b.dataset.delThread), { method: "DELETE" });
        CONN.threads = (await api("/api/threads")).threads;
        renderConnections();
      } catch (e) { toast(e.message); }
    }));
  // The remove affordance sits inside a button that selects the other artist, so
  // it has to claim the click before the selection handler sees it.
  app.querySelectorAll("[data-del-link]").forEach((el) =>
    el.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!confirm("Remove this link?")) return;
      try {
        await api("/api/links/" + encodeURIComponent(el.dataset.delLink), { method: "DELETE" });
        CONN.data = await api("/api/connections");
        renderConnections();
        toast("Link removed.");
      } catch (err) { toast(err.message); }
    }));
}

/* ---------- authoring ---------- */

/* `artists` is every painter in the museum; `nodes` is only the ones the map had
   room to draw. Anyone you can name belongs in the picker. */
function connArtists() { return CONN.data.artists || CONN.data.nodes || []; }

function addLinkDialog(from) {
  if (!from) return;
  const others = connArtists().filter((n) => n.id !== from.id);
  const opts = others.map((n) =>
    '<option value="' + esc(n.id) + '">' + esc(n.name) + "</option>").join("");
  const m = modal(
    "<h2>Link " + esc(from.name) + " to…</h2>" +
    '<form class="authform" id="lkform">' +
    "<label>Painter<select id=\"lk-b\">" + opts + "</select></label>" +
    '<label>Kind<select id="lk-type">' +
    '<option value="curator">Curator note — your own sentence</option>' +
    '<option value="influence">Influence — one shaped the other</option></select></label>' +
    '<label class="lk-dir" hidden><span class="optrow">' +
    '<input type="checkbox" id="lk-dir"><span>' + esc(from.name) +
    " influenced them (rather than the other way round)</span></span></label>" +
    "<label>Note</label>" +
    '<p class="tiny lk-hint">A few sentences is fine. Italicise a painting’s title ' +
    "and the note carries the reader to it, the same as a placard does — e.g. " +
    "“Degas admired Menzel and painted a copy of <i>The Dinner at the Ball</i> " +
    "from memory in 1879, having seen it once.”</p>" +
    fmtBarHtml() +
    '<div class="richtext lk-rich" id="lk-note" contenteditable="true"></div>' +
    '<div class="bf-actions"><button type="submit" class="cta-btn">Add link</button>' +
    '<button type="button" class="linkbtn" id="lk-cancel">cancel</button>' +
    '<span class="formmsg err" id="lk-msg"></span></div></form>');
  m.el.querySelector(".modal").classList.add("modal-wide");
  const q = (s) => m.el.querySelector(s);
  const ed = q("#lk-note");
  const type = q("#lk-type");
  wireFmtBar(m.el, ed, (msg) => { q("#lk-msg").textContent = msg; });
  type.addEventListener("change", () => {
    q(".lk-dir").hidden = type.value !== "influence";
  });
  q("#lk-cancel").addEventListener("click", m.close);
  q("#lkform").addEventListener("submit", async (e) => {
    e.preventDefault();
    const b = others.find((n) => n.id === q("#lk-b").value);
    try {
      await api("/api/links", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          a: from.name, b: b.name, type: type.value,
          // Same rule as a placard: markup only if they actually wrote something.
          note: ed.textContent.trim() ? sanitizeRich(ed.innerHTML) : "",
          directed: q("#lk-dir").checked,
        }),
      });
      m.close();
      CONN.data = await api("/api/connections");
      renderConnections();
      toast("Linked " + from.name + " and " + b.name + ".");
    } catch (err) { q("#lk-msg").textContent = err.message; }
  });
}

/* Compose a thread: a title, a why, and an ordered chain of painters. Steps are
   added one at a time rather than through a multi-select, because the order is
   the whole argument. */
function threadDialog(existing) {
  const nodes = connArtists();
  const steps = existing
    ? existing.steps.map((s) => ({ artist: s.artist, note: s.note }))
    : [];
  const m = modal(
    "<h2>" + (existing ? "Edit thread" : "New thread") + "</h2>" +
    '<form class="authform" id="thform">' +
    '<label>Title<input id="th-title" placeholder="The road to plein air"></label>' +
    "<label>What it argues <span class=\"tiny\">optional</span>" +
    '<textarea id="th-desc" rows="2" placeholder="How open-air river painting left ' +
    'Barbizon and ended up beside the Yarra."></textarea></label>' +
    '<label>Steps <span class="tiny">in order — at least two</span></label>' +
    '<p class="tiny lk-hint">A line on each saying why they follow the last one. ' +
    "Italicise a painting’s title and the step carries the reader to it.</p>" +
    fmtBarHtml() +
    '<div id="th-steps" class="th-steps"></div>' +
    '<div class="th-addrow"><select id="th-pick">' +
    nodes.map((n) => '<option value="' + esc(n.name) + '">' + esc(n.name) + "</option>").join("") +
    '</select><button type="button" class="toolbtn" id="th-add">Add step</button></div>' +
    '<div class="bf-actions"><button type="submit" class="cta-btn">Save</button>' +
    '<button type="button" class="linkbtn" id="th-cancel">cancel</button>' +
    '<span class="formmsg err" id="th-msg"></span></div></form>');
  m.el.querySelector(".modal").classList.add("modal-wide");
  const q = (s) => m.el.querySelector(s);
  if (existing) { q("#th-title").value = existing.title; q("#th-desc").value = existing.description || ""; }

  /* Which step editor the shared format bar acts on: the one holding the caret.

     Asked of the selection rather than remembered from a focus event. execCommand
     works on the selection, so this is the same question put directly — and it
     can't drift out of step with a listener that didn't fire. The bar's buttons
     preventDefault on mousedown, so the caret is still here when they're clicked. */
  const activeStep = () => {
    const n = (getSelection() || {}).anchorNode;
    const el = !n ? null : (n.nodeType === 1 ? n : n.parentElement);
    return (el && el.closest(".th-sn")) || null;
  };

  /* Read every editor back into `steps`. Called before anything that rewrites the
     list and before saving, rather than trusting an `input` event: a format-bar
     edit doesn't always raise one, so a note bolded and then moved with ↑ would
     otherwise lose the bolding on the way. */
  const pullAll = () => {
    m.el.querySelectorAll(".th-sn").forEach((ed) => {
      const i = +ed.dataset.i;
      if (steps[i]) steps[i].note = ed.textContent.trim() ? sanitizeRich(ed.innerHTML) : "";
    });
  };

  /* Never pulls: by the time paint runs, `steps` has already been reordered, while
     the editors still on screen carry their old indices — reading them here would
     file each note against whichever step now holds its number. Every caller pulls
     first, while the two still agree. */
  const paint = () => {
    q("#th-steps").innerHTML = steps.map((s, i) =>
      '<div class="th-srow"><span class="th-n">' + (i + 1) + "</span>" +
      '<span class="th-sa">' + esc(s.artist) + "</span>" +
      '<span class="th-sacts">' +
      '<button type="button" class="linkbtn" data-up="' + i + '"' + (i ? "" : " disabled") + ">↑</button>" +
      '<button type="button" class="linkbtn" data-rm="' + i + '">remove</button></span>' +
      '<div class="th-sn richtext" contenteditable="true" data-i="' + i + '" ' +
      'aria-label="Why ' + esc(s.artist) + ' follows the last step"></div>' +
      "</div>").join("") ||
      '<p class="tiny">No steps yet — pick a painter below.</p>';
    q("#th-steps").querySelectorAll(".th-sn").forEach((ed) => {
      // innerHTML, not a value attribute: the note is markup now, and an attribute
      // would show the curator their own tags.
      ed.innerHTML = richDescHtml(steps[+ed.dataset.i].note || "");
    });
    q("#th-steps").querySelectorAll("[data-rm]").forEach((b) =>
      b.addEventListener("click", () => { pullAll(); steps.splice(+b.dataset.rm, 1); paint(); }));
    q("#th-steps").querySelectorAll("[data-up]").forEach((b) =>
      b.addEventListener("click", () => {
        pullAll();
        const i = +b.dataset.up;
        steps.splice(i - 1, 0, steps.splice(i, 1)[0]);
        paint();
      }));
  };
  wireFmtBar(m.el, activeStep, (msg) => { q("#th-msg").textContent = msg; });
  paint();
  q("#th-add").addEventListener("click", () => {
    pullAll();
    steps.push({ artist: q("#th-pick").value, note: "" });
    paint();
  });
  q("#th-cancel").addEventListener("click", m.close);
  q("#thform").addEventListener("submit", async (e) => {
    e.preventDefault();
    pullAll();
    const body = { title: q("#th-title").value, description: q("#th-desc").value, steps: steps };
    try {
      await api(existing ? "/api/threads/" + encodeURIComponent(existing.id) : "/api/threads", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      m.close();
      CONN.threads = (await api("/api/threads")).threads;
      CONN.mode = "threads";
      renderConnections();
      toast(existing ? "Thread updated." : "Thread created.");
    } catch (err) { q("#th-msg").textContent = err.message; }
  });
}

/* ============================== collections ============================== */

/* The cover mosaic: a lead image full-height beside two stacked and dimmed, so a
   collection reads as a room rather than a single painting. Degrades to whatever
   it has — three, two, one, or the empty glyph. */
function mosaicHtml(covers) {
  if (!covers || !covers.length) return '<span class="col-nocover">◫</span>';
  const cell = (id, cls) =>
    '<span class="' + cls + '"><img src="/thumb/' + id + '" loading="lazy" alt=""></span>';
  if (covers.length === 1) return cell(covers[0], "m1 wide");
  return cell(covers[0], "m1") + cell(covers[1], "m2") +
    (covers[2] ? cell(covers[2], "m3") : '<span class="m3"></span>');
}

function collectionCard(c) {
  const role = c.owner_role
    ? '<span class="role-badge ' + esc(c.owner_role) + '">' + esc(c.owner_role) + "</span>"
    : "";
  return (
    '<a class="col-card" href="#/collection/' + encodeURIComponent(c.id) + '">' +
      '<span class="col-mosaic' + ((c.covers || []).length === 1 ? " single" : "") + '">' +
      mosaicHtml(c.covers) + "</span>" +
      '<span class="cbody"><span class="ctitle">' + esc(c.title) + "</span>" +
      '<span class="col-byline"><span class="by">' +
      c.count + (c.count === 1 ? " work" : " works") +
      (c.owner_display ? " · " + esc(c.owner_display) : "") + "</span>" + role + "</span>" +
      (c.description ? '<span class="col-note">“' + esc(c.description) + "”</span>" : "") +
      "</span></a>"
  );
}

async function collectionsView() {
  setNav("collections");
  try {
    const d = await api("/api/collections");
    const cards = d.collections.map(collectionCard).join("");
    const newCard = canCurate()
      ? '<a class="col-card col-new" id="newcol" href="#/collections">' +
        '<span class="col-mosaic"><span class="plus">+</span>' +
        '<span class="nlabel">New collection</span></span>' +
        '<span class="cbody"><span class="col-note">Pick works from Browse with Select, ' +
        "then gather them under a title and a short note.</span></span></a>"
      : "";
    const count = d.collections.length;
    app.innerHTML = page(
      '<div class="pagehead"><div><h1>Collections</h1><p class="sub">' +
      count + (count === 1 ? " collection" : " collections") +
      " · Curators can gather works into their own rooms</p></div>" +
      (isOwner()
        ? '<div class="headact"><a class="conn-open" href="#/settings/people">' +
          "Invite a curator from settings →</a></div>"
        : "") + "</div>" +
      (count || canCurate()
        ? '<div class="col-grid">' + cards + newCard + "</div>"
        : '<div class="emptybox"><div class="big">No collections yet.</div>' +
          "Curators gather works into themed collections that everyone can browse.</div>"));
    const nc = $("#newcol");
    if (nc) nc.addEventListener("click", (e) => {
      e.preventDefault();
      newCollectionDialog((col) => { location.hash = "#/collection/" + encodeURIComponent(col.id); });
    });
  } catch (e) { errbox(e); }
}

/* How a collection hangs. Saved on the collection, not held in this browser: the
   order is the walk the viewer takes and the works its card leads with, so it's
   part of the curation and everyone should meet it the same way. "As added" is
   the sequence they were gathered in — the one order that can't be worked out
   from the paintings themselves, so it stays the default and is never overwritten. */
const COL_SORTS = [
  ["added", "Custom order"],
  ["artist", "By artist"],
  ["year", "Earliest first"],
  ["year_desc", "Latest first"],
  ["title", "By title"],
];

/* ---------- arranging a collection by hand ---------- */

/* The masonry reads in order but staggers by height, so a work's place in the
   sequence isn't where your eye lands next — fine to look at, hopeless to drag
   in. So arranging swaps in a plain list, where the order on screen is the order
   in the collection and a painting lands where you dropped it. A list also suits
   what's being decided: a hang is a sequence, not a shape. */
function arrangeRow(w) {
  const meta = [w.artist, w.date || w.year].filter(Boolean).join(" · ");
  return (
    '<li class="arow" data-id="' + esc(w.id) + '">' +
      '<span class="agrip" aria-hidden="true" title="Drag to move"></span>' +
      '<span class="anum"></span>' +
      '<span class="athumb"><img src="' + thumbSrc(w) + '" loading="lazy" alt="" draggable="false"></span>' +
      '<span class="atext"><span class="at">' + esc(w.title) + "</span>" +
      (meta ? '<span class="am">' + esc(meta) + "</span>" : "") +
      "</span></li>"
  );
}

function arrangeHtml(works) {
  return (
    '<div class="arrangebox"><p class="arrange-hint">Drag a painting by its handle ' +
    "to move it. The order you leave here is the order it hangs in — and the walk " +
    "the viewer takes.</p>" +
    '<ol class="arrange" id="arrange">' + works.map(arrangeRow).join("") + "</ol></div>"
  );
}

function arrangeIds(box) {
  return [...box.children].map((el) => el.dataset.id);
}

function renumber(box) {
  [...box.children].forEach((el, i) => {
    const n = el.querySelector(".anum");
    if (n) n.textContent = i + 1;
  });
}

/* The dragged row is pointer-events:none, so this never finds the row being held —
   hovering over yourself means "no change", which is what should happen. */
function rowUnder(box, x, y, held) {
  const el = document.elementFromPoint(x, y);
  const row = el && el.closest ? el.closest(".arow") : null;
  return row && row !== held && row.parentElement === box ? row : null;
}

/* A painting has to be able to travel further than one screen. Driven by the
   pointer rather than a timer: keep moving and the page keeps coming. */
function edgeScroll(y) {
  const pad = 100;
  if (y < pad) window.scrollBy(0, -Math.min(20, (pad - y) / 3 + 4));
  else if (y > innerHeight - pad)
    window.scrollBy(0, Math.min(20, (y - innerHeight + pad) / 3 + 4));
}

/* Generic over what's being hung: `save(ids)` posts the new order wherever it
   belongs (a collection's reorder, an artist's hang), `onFail` re-renders so a
   failed save doesn't leave a lie on screen. */
function wireArrange(save, onSaved, onFail) {
  const box = $("#arrange");
  if (!box) return;
  renumber(box);

  box.addEventListener("pointerdown", (e) => {
    // Only the handle starts a drag: the rest of the row has to stay scrollable,
    // or a phone couldn't get down a long collection to arrange it at all.
    if (!e.target.closest(".agrip")) return;
    const row = e.target.closest(".arow");
    if (!row) return;
    e.preventDefault();
    const before = arrangeIds(box);
    let moved = false;
    row.classList.add("dragging");
    box.classList.add("arranging");

    /* Following the pointer on the window rather than capturing it to the row: a
       hand that slides off the list mid-drag, or lets go somewhere else entirely,
       still finishes the drag instead of leaving a painting stuck to the cursor.
       Both come back off on drop, so a drag leaves nothing behind. */
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      ev.preventDefault();
      moved = true;
      const over = rowUnder(box, ev.clientX, ev.clientY, row);
      if (over) {
        const r = over.getBoundingClientRect();
        box.insertBefore(row, ev.clientY > r.top + r.height / 2 ? over.nextSibling : over);
        renumber(box);
      }
      edgeScroll(ev.clientY);
    };
    const drop = async (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", drop);
      window.removeEventListener("pointercancel", drop);
      row.classList.remove("dragging");
      box.classList.remove("arranging");
      const now = arrangeIds(box);
      if (!moved || now.join() === before.join()) return;   // put back where it was
      try {
        await save(now);
        onSaved();
      } catch (err) {
        toast(err.message);
        onFail();
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", drop);
    window.addEventListener("pointercancel", drop);
  });
}

/* `arranging` is a parameter rather than state so it can't outlive the page: route
   away and the next visit starts from the hang, not from a mode you forgot you left
   on. The sort re-render threads it through, which is deliberate — pick "Earliest
   first", then drag from that, and the arrangement starts where the years left off. */
async function collectionView(cid, arranging) {
  setNav("collections");
  try {
    const d = await api("/api/collection/" + encodeURIComponent(cid));
    const c = d.collection;
    const works = c.works;
    const editable = c.can_edit;
    arranging = arranging && editable && works.length > 1;
    const sortSel = (editable && works.length > 1)
      ? '<label class="col-sort">Hang<select id="col-sort">' +
        COL_SORTS.map(([v, label]) =>
          '<option value="' + v + '"' + (c.sort === v ? " selected" : "") + ">" +
          esc(label) + "</option>").join("") + "</select></label>"
      : "";
    const arrBtn = (editable && works.length > 1)
      ? '<button class="linkbtn' + (arranging ? " on" : "") + '" id="col-arrange">' +
        (arranging ? "Done arranging" : "Arrange by hand") + "</button>"
      : "";
    const walkBtn = works.length
      ? '<a class="linkbtn" href="#/collection/' + encodeURIComponent(cid) +
        '/walk">Walk this collection</a>'
      : "";
    const ctl = (walkBtn || editable || sortSel)
      ? '<div class="col-ctl">' + walkBtn + sortSel + arrBtn +
        (editable
          ? '<button class="linkbtn" id="col-edit">edit details</button>' +
            '<button class="danger" id="col-delete">Delete collection</button>'
          : "") + "</div>"
      : "";
    const head =
      '<a class="back" href="#/collections">← All collections</a>' +
      '<div class="pagehead" style="margin-top:26px"><div><h1>' + esc(c.title) + "</h1>" +
      '<p class="sub">' + works.length + (works.length === 1 ? " work" : " works") +
      (c.owner_display ? " · curated by " + esc(c.owner_display) : "") + "</p>" +
      (c.description ? '<p class="col-desc">“' + esc(c.description) + "”</p>" : "") +
      ctl + "</div></div>";
    if (!works.length) {
      app.innerHTML = page(head + '<div class="emptybox">' +
        (editable
          ? "This collection is empty. Browse the museum, hit <b>Select</b>, then " +
            "<b>Add to collection</b> to gather works here."
          : "Nothing here yet.") + "</div>", "tight");
    } else if (arranging) {
      app.innerHTML = page(head + arrangeHtml(works), "tight");
      wireArrange(
        (ids) => api("/api/collection/" + encodeURIComponent(cid) + "/reorder", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: ids }),
        }),
        () => {
          // The hang is now hand-made, whatever it was sorted by a moment ago.
          const sel = $("#col-sort");
          if (sel) sel.value = "added";
          toast("Arrangement saved.");
        },
        () => collectionView(cid, true));
    } else {
      app.innerHTML = page(head + worksSection(works, true, collectionCtx(c)), "tight");
      bindWorks(works, true, () => collectionView(cid), collectionCtx(c));
    }
    const ss = $("#col-sort");
    if (ss) ss.addEventListener("change", async () => {
      try {
        await api("/api/collection/" + encodeURIComponent(cid), {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sort: ss.value }),
        });
        collectionView(cid, arranging);   // re-hang it, rather than re-sort a stale copy
      } catch (e) { toast(e.message); }
    });
    const ab = $("#col-arrange");
    if (ab) ab.addEventListener("click", () => collectionView(cid, !arranging));
    if (editable) {
      $("#col-edit").addEventListener("click", () =>
        editCollectionDialog(c, () => collectionView(cid)));
      $("#col-delete").addEventListener("click", async () => {
        if (!confirm("Delete the collection “" + c.title + "”?\n\n" +
            "The artworks stay in the museum; only this collection is removed.")) return;
        try {
          await api("/api/collection/" + encodeURIComponent(cid), { method: "DELETE" });
          location.hash = "#/collections";
        } catch (e) { alert(e.message); }
      });
    }
  } catch (e) { errbox(e); }
}

function newCollectionDialog(onDone) {
  const m = modal(
    "<h2>New collection</h2>" +
    '<form class="authform" id="ncform">' +
    "<label>Title<input id=\"nc-title\" autocomplete=\"off\"></label>" +
    '<label>Description <span class="tiny">optional</span>' +
    "<textarea id=\"nc-desc\" rows=\"3\"></textarea></label>" +
    '<div class="bf-actions"><button type="submit" class="cta-btn">Create</button>' +
    '<button type="button" class="linkbtn" id="nc-cancel">cancel</button>' +
    '<span class="formmsg err" id="nc-msg"></span></div></form>');
  $("#nc-cancel").addEventListener("click", m.close);
  $("#ncform").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/collections", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: $("#nc-title").value, description: $("#nc-desc").value }),
      });
      m.close();
      onDone(r.collection);
    } catch (err) { $("#nc-msg").textContent = err.message; }
  });
  setTimeout(() => $("#nc-title").focus(), 30);
}

function editCollectionDialog(c, onDone) {
  const m = modal(
    "<h2>Edit collection</h2>" +
    '<form class="authform" id="ecform">' +
    '<label>Title<input id="ec-title" value="' + esc(c.title) + '"></label>' +
    '<label>Description <span class="tiny">optional</span>' +
    '<textarea id="ec-desc" rows="3">' + esc(c.description || "") + "</textarea></label>" +
    '<div class="bf-actions"><button type="submit" class="cta-btn">Save</button>' +
    '<button type="button" class="linkbtn" id="ec-cancel">cancel</button>' +
    '<span class="formmsg err" id="ec-msg"></span></div></form>');
  $("#ec-cancel").addEventListener("click", m.close);
  $("#ecform").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/collection/" + encodeURIComponent(c.id), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: $("#ec-title").value, description: $("#ec-desc").value }),
      });
      m.close();
      onDone(r.collection);
    } catch (err) { $("#ec-msg").textContent = err.message; }
  });
  setTimeout(() => $("#ec-title").focus(), 30);
}

/* ============================== museum (walkable 3-D hang) ============================== */

/* The museum is the owner's one walkable hang: rooms of works in a fixed order,
   walked room by room. Two screens share the data: the walk (#/museum), drawn
   with WebGL (static/museum3d/) and driven with the arrow keys, and the arrange screen
   (#/museum/arrange), where the owner drags the order, cuts rooms, and picks
   each room's fit. Works arrive via the floor-number keys (1–9) in the
   fullscreen viewer. */

const MU_LAYOUTS = [["normal", "Normal"], ["stacked", "Stacked"], ["breezeway", "Breezeway"],
                    ["hall", "Great hall"]];

async function saveMuseum(rooms) {
  const r = await api("/api/museum", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rooms: rooms }),
  });
  return r.museum;
}

/* ---------- arranging the museum ---------- */

function muRow(w, pin, solo) {
  const meta = [w.artist, w.date || w.year, cmDims(w)].filter(Boolean).join(" · ");
  // A work with no recorded size still hangs — at an assumed size — but the
  // owner arranging rooms is exactly the person who can fix it, so say so.
  const est = cmDims(w) ? "" :
    '<span class="mu-est" title="No recorded size — hangs at an assumed size until height and length are set on its placard">est. size</span>';
  return (
    '<li class="arow" data-id="' + esc(w.id) + '" data-pin="' + esc(pin || "") + '">' +
      '<span class="agrip" aria-hidden="true" title="Drag to move"></span>' +
      // The movers ride between the handle and the number: ↑ ⇈ over ↓ ⇊.
      // A single-room hang (`solo` — a collection's walk) has no room above
      // or below to stride to, and no cutting or unhanging either: the
      // collection page owns membership.
      '<span class="arow-move">' +
      '<button class="arow-btn aup" type="button" title="Move up — past a wall heading or doorway it changes walls">↑</button>' +
      (solo ? "" : '<button class="arow-btn aupr" type="button" title="Up a room — joins the end of the room above">⇈</button>') +
      '<button class="arow-btn adown" type="button" title="Move down — past a wall heading or doorway it changes walls">↓</button>' +
      (solo ? "" : '<button class="arow-btn adownr" type="button" title="Down a room — joins the top of the room below">⇊</button>') +
      "</span>" +
      '<span class="anum"></span>' +
      '<span class="athumb"><img src="' + thumbSrc(w) + '" loading="lazy" alt="" draggable="false"></span>' +
      '<span class="atext"><span class="at">' + esc(w.title) + est + "</span>" +
      (meta ? '<span class="am">' + esc(meta) + "</span>" : "") + "</span>" +
      '<span class="arow-btns">' +
      (pin ? '<span class="apin" title="Pinned to this wall — placed by hand, it stays put">⚲</span>'
           : '<span class="apin afree" title="Hangs free — the room places it and may move it as the hang changes">·</span>') +
      (solo ? "" :
        '<button class="arow-btn asplit" type="button" title="Cut here: this painting starts a new room">✂</button>' +
        '<button class="arow-btn aunhang" type="button" title="Take off the wall (stays in the library)">✕</button>') +
      "</span></li>"
  );
}

/* The name a wall goes by in the arrange screen, and the doorway rows that
   sit among the art exactly where the openings sit in the room. */
const MU_WALL_LONG = { w: "West", n: "North", e: "East", s: "South" };
function muDoorRow(d, called) {
  const to = (or) => (called && d.to != null && called(d.to)) || or;
  const what =
    d.kind === "front" ? "the museum's front doors" :
    d.hall ? (d.kind === "exit" ? "doorway to the middle — " : "doorway out — to ") + to("the great hall") :
    d.kind === "entry" ? "doorway in — from " + to("the room before") :
    d.kind === "exit" ? "doorway on — to " + to("the next room") :
    d.kind === "stairup" ? (d.closed ? "stairs up (unpaired — closed)" : "stairs up") :
    d.kind === "stairdown" ? (d.closed ? "stairs down (unpaired — closed)" : "stairs down") :
    d.closed ? "extra door (unpaired — closed)" : "extra door — a passage";
  return '<li class="mdoor-row" data-wall="' + d.wall + '" aria-hidden="true">' +
    '<span class="mdoor-glyph">▯</span> ' + esc(what) + "</li>";
}

/* One room's list, grouped the way the room actually hangs: the walls in
   walk order (West · North · East · South), every doorway a row of its own
   in its true place, and each work under the wall the room gives it. The
   grouping is the walk's own (muSettle), so the screen and the museum can
   never disagree. Moving a row onto another wall (or past a doorway, onto the
   door's other side) pins it there; rows never moved hang free and follow the
   room. `called` names the room a doorway leads to. */
function muRoomBody(room, p, solo, called) {
  if (!(room.works || []).length) return '<ol class="arrange marrange"></ol>';
  const seats = muSettle(room, p).seats;
  let html = "";
  ["w", "n", "e", "s"].forEach((wid) => {
    const on = Object.keys(seats).filter((sid) => sid[0] === wid);
    if (!on.length) return;              // a breezeway's doored sides hang nothing
    html += '<li class="mwall-h" data-wall="' + wid + '" aria-hidden="true">' +
      MU_WALL_LONG[wid] + " wall</li>";
    const doors = p.doors.filter((d) => d.wall === wid);
    let past = 0;                        // doorways gone by so far on this wall
    const doorsTo = (k) => { for (; past < k; past++) html += muDoorRow(doors[past], called); };
    on.forEach((sid) => {
      doorsTo((+sid[1] || 1) - 1);
      seats[sid].forEach((slot) => slot.items.forEach((it) => {
        html += muRow(it.work, (room.walls || {})[it.work.id] || "", solo);
      }));
    });
    doorsTo(doors.length);
  });
  return '<ol class="arrange marrange">' + html + "</ol>";
}

/* Where a row now sits is what it's pinned to: the wall whose heading is
   above it — and on a doored wall, which stretch of it between the doorways. */
function muPinFromPos(row) {
  let wall = "", crossed = 0;
  for (let n = row.previousElementSibling; n; n = n.previousElementSibling) {
    if (n.classList.contains("mdoor-row")) crossed++;
    if (n.classList.contains("mwall-h")) { wall = n.dataset.wall; break; }
  }
  if (!wall) { row.dataset.pin = ""; return ""; }
  const doored = row.parentElement.querySelector(
    '.mdoor-row[data-wall="' + wall + '"]');
  row.dataset.pin = doored ? wall + (crossed + 1) : wall;
  return row.dataset.pin;
}

const MU_OPP = { n: "s", s: "n", e: "w", w: "e" };
const MU_CW = { n: "e", e: "s", s: "w", w: "n" };     // the next wall on, clockwise
// which way the walk reads a wall: along the compass axis (x east, z south) or against it
const MU_RUN = { n: 1, e: 1, s: -1, w: -1 };
const MU_WALL_NAME = { n: "north", s: "south", e: "east", w: "west" };

/* The wall-paint control a room's header carries: a colour well holding the
   room's paint (the stock grey when none is set) and a reset back to it. */
function muPaintCtl(color) {
  return (
    '<label class="mroom-paint" title="Wall paint — the colour this room wears in the walk">' +
    '<input type="color" class="mroom-color" aria-label="Wall colour" value="' +
    esc(color || MU_WALL_DEFAULT) + '"></label>' +
    '<button class="arow-btn mroom-paint-reset" type="button" ' +
    'title="Back to the museum’s white plaster">↺</button>'
  );
}

/* One room of the storey on screen. `at` tells its place there: its number i,
   its place k among the n rooms walked one after another (-1 for the great
   hall, which stands in their middle), the storey, how many there are, what
   the rooms are called, and on a loop how it bends (museumArrangeView). */
function muRoomSection(room, p, at) {
  const { i, k, n: count, floor, floors } = at;
  const breeze = room.layout === "breezeway", hall = k < 0, last = k === count - 1;
  const seg = MU_LAYOUTS.map(([v, label]) =>
    '<button class="seg-btn' + (room.layout === v ? " on" : "") +
    '" type="button" data-layout="' + v + '"' +
    (v === "hall" ? ' title="The great hall: two storeys high, in the middle of a floor that comes round in a loop"' : "") +
    ">" + label + "</button>").join("");
  // Which of this room's own walls holds the doorway onward. The compass is
  // absolute — north is north in every room — and only the walls that lead
  // back, or out, are spoken for. A breezeway doesn't choose: the way out
  // faces the way in. A floor's last room may lead back to its first, and
  // that closes the loop; on a loop a doorway goes only where it stays closed.
  const exit = hall ? "" : last ? room.exit || "" : p.exit || "n";
  const why = (v) =>
    breeze && !last ? "A breezeway passes straight through: its onward door faces the one it was entered by" :
    !v || v === exit ? "" :
    v === p.entry ? "The " + MU_WALL_NAME[v] + " wall holds the door back to the room before" :
    p.front && v === "s" ? "The south wall holds the museum's front door" :
    at.bend && !at.bend(k, v) ? "A doorway here would break the loop" : "";
  const doorBtn = (v) => {
    const no = why(v);
    return '<button class="seg-btn seg-via' + (v === exit ? " on" : "") + '" type="button"' +
      (no ? " disabled" : ' data-exit="' + v + '"') + ' title="' + (no ||
        (!v ? "This room is the end of its floor"
            : "The doorway " + (last ? "back to the first room" : "onward") + " sits on this room's " +
              MU_WALL_NAME[v] + " wall" + (at.bend && v !== exit ? " — the loop's corner moves with it" : ""))) +
      '">' + (v ? v.toUpperCase() : "none") + "</button>";
  };
  const doorSeg = hall || (last && count < 4) ? "" :
    '<span class="tiny mroom-via-l">' + (last ? "door back to the first room on" : "door to next on") + "</span>" +
    '<div class="seg" role="group" aria-label="Which wall holds the doorway to the ' + (last ? "first" : "next") + ' room">' +
    (last ? doorBtn("") : "") +
    (breeze ? [MU_OPP[p.entry] || "n"] : ["w", "n", "e", "s"]).map(doorBtn).join("") + "</div>";
  // The room's optional second opening. Cardinal doors pair with another
  // extra door on the same storey into a passage; up and down pair across
  // the storeys into a staircase; unpaired ones stand closed. On a loop, one
  // toward the middle opens on the great hall.
  const d2 = room.door2 || "";
  const door2 = breeze || hall ? "" :
    '<label class="tiny mroom-d2l">extra door<select class="mdoor2" ' +
    'title="A second opening for this room: a cardinal wall pairs with another extra door on this storey (a passage), or opens on the great hall if that is where it leads; Up and Down pair across storeys (a staircase)">' +
    [["", "none"], ["w", "W"], ["n", "N"], ["e", "E"], ["s", "S"],
     ["up", "Up"], ["down", "Down"]].map(([v, label]) =>
      '<option value="' + v + '"' + (d2 === v ? " selected" : "") + ">" +
      label + (at.toHall && v && v === p.core ? " — great hall" : "") + "</option>").join("") + "</select></label>";
  // What the plan actually gave this room, stairs-wise.
  const badges = (p.doors || []).filter((d) =>
    d.kind === "stairup" || d.kind === "stairdown").map((d) =>
    '<span class="tiny mroom-stair">' +
    (d.kind === "stairup" ? "⤴ stairs up" : "⤵ stairs down") +
    (d.closed ? " (closed)" : "") + "</span>").join("");
  const n = room.works.length;
  // An empty room can simply go — as long as it isn't the museum's last.
  const drop = n === 0 && (at.rooms > 1 || floors > 1)
    ? '<button class="linkbtn mroom-merge" type="button">remove room</button>' : "";
  // The room's own place in the walk: one step earlier, one step later —
  // and past the end of its storey, onto the next one. The impossible ends
  // grey instead of vanishing, so the header doesn't reflow room to room.
  const upX = hall || (k === 0 && floor === 0);
  const dnX = hall || (last && floor === floors - 1);
  const still = "The great hall stays in the middle";
  const moves =
    '<span class="mroom-move">' +
    '<button class="arow-btn mroom-up" type="button"' + (upX ? " disabled" : "") +
    ' title="' + (hall ? still : k === 0 ? "Move this room down to Floor " + floor
                          : "Move this room one earlier in the walk") + '">↑</button>' +
    '<button class="arow-btn mroom-down" type="button"' + (dnX ? " disabled" : "") +
    ' title="' + (hall ? still : last ? "Move this room up to Floor " + (floor + 2)
                                   : "Move this room one later in the walk") + '">↓</button></span>';
  return (
    '<section class="mroom" data-layout="' + esc(room.layout) +
    '" data-exit="' + esc(exit) + '" data-door2="' + esc(d2) + '">' +
      '<header class="mroom-head">' + moves +
      // The room's name, edited in place where the heading was. The walk shows
      // it as the room's signage; left blank, the room goes by its number.
      '<input class="mroom-name" type="text" maxlength="60" spellcheck="false" ' +
      'autocomplete="off" aria-label="Room name" value="' + esc(room.name || "") +
      '" placeholder="Room ' + (i + 1) + '" ' +
      'title="Name this room — the walk shows the name in place of the room number">' +
      '<span class="tiny mroom-n">' + n + (n === 1 ? " work" : " works") + "</span>" +
      '<div class="seg" role="group" aria-label="Room fit">' + seg + "</div>" +
      muPaintCtl(room.color) + doorSeg + door2 + badges + drop +
      "</header>" +
      muRoomBody(room, p, false, at.called) +
      (n ? "" : '<p class="mroom-empty tiny">Empty — drag paintings in.</p>') +
    "</section>"
  );
}

/* The museum arrange screen's working state: every room of every storey (in
   the POST shape), which storey is on screen, and the plan that grouped it.
   The DOM only ever shows one storey; the rest ride along here. Null while
   a collection's single room is being arranged instead. */
let MU_ARRM = null;

function muSecRoom(sec, floor) {
  const walls = {};
  sec.querySelectorAll(".arow").forEach((r) => {
    if (r.dataset.pin) walls[r.dataset.id] = r.dataset.pin;
  });
  // A section minted on this screen (a cut, a grown room) has no name or
  // paint field until the re-render; it starts life unnamed, stock grey.
  // Picking the exact stock grey IS the stock grey, so it stores as none.
  const name = sec.querySelector(".mroom-name");
  const paint = sec.querySelector(".mroom-color");
  const d2 = sec.querySelector(".mdoor2");
  return {
    work_ids: [...sec.querySelectorAll(".arow")].map((r) => r.dataset.id),
    walls: walls,
    exit: sec.dataset.exit || "",
    layout: sec.dataset.layout,
    name: name ? name.value.trim() : "",
    color: paint && paint.value !== MU_WALL_DEFAULT ? paint.value : "",
    floor: floor || 0,
    door2: d2 ? d2.value : (sec.dataset.door2 || ""),
  };
}

function muSerialize() {
  const secs = [...document.querySelectorAll("#mrooms .mroom")];
  if (!MU_ARRM) return secs.map((sec) => muSecRoom(sec, 0));
  // One storey is on screen; the others pass through from the working state,
  // kept floor-major exactly as the museum stores them.
  const f = MU_ARRM.floor;
  const out = MU_ARRM.rooms.filter((r) => r.floor < f);
  out.push(...secs.map((sec) => muSecRoom(sec, f)));
  out.push(...MU_ARRM.rooms.filter((r) => r.floor > f));
  return out;
}

/* Save what's on screen; on failure re-render from the server so the screen
   can't keep showing an arrangement that was refused. Which server call and
   which re-render depends on whose rooms these are — the museum's, or a
   collection's single room — so each arrange view installs its own pair. */
let MU_ARRANGE = null;
async function muSaveArrangement(rerender, rooms) {
  const t = MU_ARRANGE;
  rooms = rooms || muSerialize();
  if (MU_ARRM) rooms = muKeepLoops(rooms, MU_ARRM.rings);
  try {
    await t.save(rooms);
    if (rerender) t.rerender();
  } catch (e) {
    toast(e.message);
    t.rerender();
  }
}

/* A room with nothing in it yet — what a cut, a move or "+ new room" adds to
   the screen. It carries no name or paint field: the re-render after the save
   gives it those, unnamed and stock grey. */
function muEmptyRoomEl(layout) {
  const ns = document.createElement("section");
  ns.className = "mroom";
  ns.dataset.layout = layout && layout !== "hall" ? layout : "normal";
  ns.innerHTML = '<ol class="arrange marrange"></ol>';
  return ns;
}

/* The rooms on screen that are walked one after another: all but the great
   hall, which stands in the middle of them. */
function muChained() {
  const all = [...document.querySelectorAll("#mrooms .mroom")];
  const hall = all.length > 1 && all.find((s) => s.dataset.layout === "hall");
  return all.filter((s) => s !== hall);
}

/* Is the storey on screen a loop? */
const muLooped = () => !!(MU_ARRM && MU_ARRM.rings[MU_ARRM.floor]);

/* The collections arrange, taught about several lists: a painting dragged by its
   handle moves within its room, into another room, or into an empty one. */
function wireMuseumArrange(container) {
  container.addEventListener("pointerdown", (e) => {
    if (!e.target.closest(".agrip")) return;
    const row = e.target.closest(".arow");
    if (!row) return;
    e.preventDefault();
    const before = JSON.stringify(muSerialize());
    let moved = false;
    row.classList.add("dragging");
    container.classList.add("arranging");
    const renumberAll = () =>
      container.querySelectorAll(".marrange").forEach((b) => renumber(b));

    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      ev.preventDefault();
      moved = true;
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      const over = el && el.closest ? el.closest(".arow") : null;
      const mark = !over && el && el.closest
        ? el.closest(".mwall-h, .mdoor-row") : null;
      if (over && over !== row && container.contains(over)) {
        const r = over.getBoundingClientRect();
        over.parentElement.insertBefore(
          row, ev.clientY > r.top + r.height / 2 ? over.nextSibling : over);
        renumberAll();
      } else if (mark && container.contains(mark)) {
        // Dropped on a wall heading or a doorway row: the painting takes the
        // place just past it — the head of that wall, or the door's far side.
        if (mark.nextSibling !== row) {
          mark.parentElement.insertBefore(row, mark.nextSibling);
          renumberAll();
        }
      } else {
        // Not over a row: over a room's header, empty list, or padding — the
        // painting joins that room's end (how anything enters an empty room).
        const sec = el && el.closest ? el.closest(".mroom") : null;
        if (sec && container.contains(sec)) {
          const list = sec.querySelector(".marrange");
          if (list && list.lastElementChild !== row) {
            list.appendChild(row);
            renumberAll();
          }
        }
      }
      edgeScroll(ev.clientY);
    };
    const drop = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", drop);
      window.removeEventListener("pointercancel", drop);
      row.classList.remove("dragging");
      container.classList.remove("arranging");
      if (!moved) return;
      muPinFromPos(row);                 // where it landed is what it's pinned to
      if (JSON.stringify(muSerialize()) === before) return;
      muSaveArrangement(true);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", drop);
    window.addEventListener("pointercancel", drop);
  });

  container.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    const sec = btn.closest(".mroom");
    if ((btn.classList.contains("mroom-up") ||
         btn.classList.contains("mroom-down")) && sec) {
      // A whole room moves one place in the walk, taking its works, name,
      // paint and fit with it. In a line of rooms it takes its doorway too:
      // the chain is re-read from the top on save, and any room whose chosen
      // exit now faces the wall it's entered by is handed a different one —
      // so the screen redraws to show where the doors actually ended up.
      const up = btn.classList.contains("mroom-up");
      const on = muChained(), near = on[on.indexOf(sec) + (up ? -1 : 1)], ring = muLooped();
      if (!near) {
        // Past the end of the storey: the room rides the stairs — down to
        // the end of the floor below, up to the head of the floor above.
        // The serialized list is floor-major, so changing the room's floor
        // is the whole move; the server files it in place.
        if (!MU_ARRM) return;
        const f = MU_ARRM.floor;
        const to = up ? f - 1 : f + 1;
        if (to < 0 || to >= MU_ARRM.floors) return;
        const rooms = muSerialize();
        const at = MU_ARRM.rooms.filter((r) => r.floor < f).length +
          [...container.querySelectorAll(".mroom")].indexOf(sec);
        rooms[at].floor = to;
        // On a loop it goes straight on, and the stairs belong to the building.
        if (ring || MU_ARRM.rings[to]) rooms[at].exit = rooms[at].door2 = "";
        muSaveArrangement(true, rooms);
        return;
      }
      // Round a loop the doorways are the building's: they stay where they
      // stand, and the rooms change places behind them.
      const d2 = (s) => s.querySelector(".mdoor2");
      const doors = on.map((s) => [s.dataset.exit || "", d2(s) ? d2(s).value : s.dataset.door2 || ""]);
      if (up) near.before(sec); else near.after(sec);
      if (ring) muChained().forEach((s, k) => {
        s.dataset.exit = doors[k][0];
        s.dataset.door2 = doors[k][1];
        if (d2(s)) d2(s).value = doors[k][1];
      });
      // A passage must still pass INTO something: whichever room the move
      // left standing last, if it's a breezeway it grows a room beyond it.
      const last = muChained().pop();
      if (!ring && last && last.dataset.layout === "breezeway") last.after(muEmptyRoomEl());
      muSaveArrangement(true);
    } else if (btn.classList.contains("mroom-paint-reset") && sec) {
      const inp = sec.querySelector(".mroom-color");
      if (!inp || inp.value === MU_WALL_DEFAULT) return;
      inp.value = MU_WALL_DEFAULT;
      muSaveArrangement(false);
    } else if (btn.classList.contains("seg-via") && sec) {
      const v = btn.dataset.exit, on = muChained();
      if (v == null || (sec.dataset.exit || "") === v) return;
      sec.dataset.exit = v;
      if (muLooped()) {
        // A doorway moved on a loop moves the corner, and rooms beside it
        // follow. Taking the last room's away opens the loop, and that is meant.
        if (v) MU_ARRM.bend(on.indexOf(sec), v).forEach((e, k) => { on[k].dataset.exit = e; });
        else MU_ARRM.rings[MU_ARRM.floor] = null;
      }
      // Re-render: every room below may find a different wall spoken for.
      muSaveArrangement(true);
    } else if (btn.classList.contains("seg-btn") && sec) {
      if (sec.dataset.layout === btn.dataset.layout) return;
      const was = sec.dataset.layout;
      sec.dataset.layout = btn.dataset.layout;
      const shapes = ["breezeway", "hall"];
      if (shapes.includes(btn.dataset.layout) || shapes.includes(was)) {
        // Becoming a breezeway forces the exit opposite the entry and narrows
        // the wall pickers (leaving one restores them) — the section has to be
        // redrawn either way. And a passage must pass INTO something: a
        // breezeway at the end of a line of rooms grows an empty one beyond
        // it. The great hall steps out of the walk's order into the middle,
        // one to a floor; a room that was the hall takes its place in the walk.
        if (btn.dataset.layout === "hall") {
          container.querySelectorAll('.mroom[data-layout="hall"]').forEach((s) => {
            if (s !== sec) s.dataset.layout = "normal";
          });
        }
        if (btn.dataset.layout === "breezeway" && !muLooped() && muChained().pop() === sec) {
          sec.after(muEmptyRoomEl());
        }
        muSaveArrangement(true);       // the server fixes the exit; re-render shows it
        return;
      }
      sec.querySelectorAll(".seg-btn:not(.seg-via)").forEach((b) => b.classList.toggle("on", b === btn));
      muSaveArrangement(false);        // nothing structural moved; no re-render flicker
    } else if (btn.classList.contains("mroom-merge") && sec) {
      const prev = sec.previousElementSibling;
      if (prev && prev.classList.contains("mroom")) {
        const list = prev.querySelector(".marrange");
        sec.querySelectorAll(".arow").forEach((r) => list.appendChild(r));
      }
      sec.remove();
      muSaveArrangement(true);
    } else if (btn.classList.contains("asplit") && sec) {
      const row = btn.closest(".arow");
      const rows = [...sec.querySelectorAll(".arow")];
      const idx = rows.indexOf(row);
      if (idx <= 0) return;            // a cut before the first painting is the wall we have
      const ns = muEmptyRoomEl(sec.dataset.layout);
      sec.after(ns);
      const nl = ns.querySelector(".marrange");
      rows.slice(idx).forEach((r) => nl.appendChild(r));
      muSaveArrangement(true);
    } else if (btn.classList.contains("aupr") || btn.classList.contains("adownr")) {
      // The whole-room stride: same landings as walking the single arrow off
      // a room's edge — the end of the room above, the top of the room below.
      // The pin travels as its bare wall: the new room decides its shoulders.
      const row = btn.closest(".arow");
      const near = btn.classList.contains("aupr")
        ? sec.previousElementSibling : sec.nextElementSibling;
      if (!near || !near.classList.contains("mroom")) return;
      const list = near.querySelector(".marrange");
      if (btn.classList.contains("aupr")) list.appendChild(row);
      else list.insertBefore(row, list.firstChild);
      row.dataset.pin = (row.dataset.pin || "")[0] || "";
      muSaveArrangement(true);
    } else if (btn.classList.contains("aup") || btn.classList.contains("adown")) {
      // The drag's sober cousin: one step up or down. A wall heading or a
      // doorway row is hopped — landing on its far side, which re-pins the
      // painting to the wall (or the door's other shoulder) it landed on —
      // and past the top or bottom of a room it crosses into the neighbour.
      const row = btn.closest(".arow");
      const up = btn.classList.contains("aup");
      const sib = up ? row.previousElementSibling : row.nextElementSibling;
      if (sib) {                         // a row, a wall heading, a doorway
        row.parentElement.insertBefore(row, up ? sib : sib.nextSibling);
        muPinFromPos(row);
      } else {
        const near = up ? sec.previousElementSibling : sec.nextElementSibling;
        if (!near || !near.classList.contains("mroom")) return;
        const list = near.querySelector(".marrange");
        if (up) list.appendChild(row);
        else list.insertBefore(row, list.firstChild);
        row.dataset.pin = (row.dataset.pin || "")[0] || "";
      }
      muSaveArrangement(true);
    } else if (btn.classList.contains("aunhang")) {
      const row = btn.closest(".arow");
      if (row) row.remove();
      muSaveArrangement(true);
    }
  });

  // Naming a room or painting one moves nothing on this screen — just save.
  // A changed extra door reshapes the room (a doorway row appears among the
  // art), so that one redraws.
  container.addEventListener("change", (e) => {
    if (e.target.classList.contains("mroom-name") ||
        e.target.classList.contains("mroom-color")) {
      muSaveArrangement(false);
      return;
    }
    if (e.target.classList.contains("mdoor2")) {
      const sec = e.target.closest(".mroom");
      if (sec) sec.dataset.door2 = e.target.value;
      muSaveArrangement(true);
    }
  });
}

/* The helper text, folded away behind a small "i" — the screen is for the
   rooms, not the manual. The button rides in the byline; the panel opens
   under the page head. One wiring serves both arrange screens. */
function muInfoBtn() {
  return '<button class="info-i" id="mu-info" type="button" aria-expanded="false" ' +
    'title="How arranging works">i</button>';
}
function muInfoPanel(html) {
  return '<div class="arrange-hint" id="mu-hint" hidden>' + html + "</div>";
}
function muWireInfo() {
  const b = document.getElementById("mu-info");
  const h = document.getElementById("mu-hint");
  if (!b || !h) return;
  b.addEventListener("click", () => {
    h.hidden = !h.hidden;
    b.setAttribute("aria-expanded", String(!h.hidden));
    b.classList.toggle("on", !h.hidden);
  });
}

async function museumArrangeView(keepScroll) {
  setNav("museum");
  const y = keepScroll ? window.scrollY : 0;
  let museum;
  try { museum = (await api("/api/museum")).museum; }
  catch (e) { errbox(e); return; }
  const all = museum.rooms.length
    ? museum.rooms
    : [{ works: [], layout: "normal", floor: 0 }];
  all.forEach((r) => { r.floor = r.floor || 0; });
  const floors = all.reduce((m, r) => Math.max(m, r.floor), 0) + 1;
  // The whole building's plan — chains, doors, stairs — read the same way
  // the walk reads it, so the grouped lists below match the hang exactly.
  const FP = muFloorPlan(all);
  if (!MU_ARRM || !keepScroll) MU_ARRM = { floor: 0 };
  MU_ARRM.floor = Math.min(MU_ARRM.floor, floors - 1);
  MU_ARRM.floors = floors;
  MU_ARRM.rings = FP.rings;
  MU_ARRM.rooms = all.map((r) => ({
    work_ids: r.works.map((w) => w.id), walls: r.walls || {},
    exit: r.exit, layout: r.layout, name: r.name || "",
    color: r.color || "", floor: r.floor, door2: r.door2 || "" }));
  const f = MU_ARRM.floor;
  const mine = [];
  all.forEach((r, gi) => { if (r.floor === f) mine.push([r, gi]); });
  const tabs = '<div class="mfloors"><div class="seg" role="group" aria-label="Floor">' +
    Array.from({ length: floors }, (_, k) =>
      '<button class="seg-btn mfloor-btn' + (k === f ? " on" : "") +
      '" type="button" data-floor="' + k + '">Floor ' + (k + 1) + "</button>").join("") +
    (floors < 8
      ? '<button class="seg-btn mfloor-add" type="button" ' +
        'title="Add a storey above — it opens with one empty room, and stairs grow to reach it">+ floor</button>'
      : "") +
    "</div>" +
    '<span class="tiny mfloors-n">' +
    mine.reduce((t, pair) => t + pair[0].works.length, 0) + " works · " +
    mine.length + (mine.length === 1 ? " room" : " rooms") + " on this floor</span></div>";
  const head =
    '<a class="back" href="#/museum">← Walk the museum</a>' +
    '<div class="pagehead" style="margin-top:26px"><div><h1>Arrange the museum' +
    "</h1>" +
    '<p class="sub">' + museum.count + (museum.count === 1 ? " work" : " works") +
    " · " + all.length + (all.length === 1 ? " room" : " rooms") +
    (floors > 1 ? " · " + floors + " floors" : "") +
    " · every change saves as you make it " + muInfoBtn() +
    "</p></div></div>" +
    muInfoPanel(
      "Each floor is arranged on its own — the selector above the rooms " +
      "switches storeys, and <b>+ floor</b> adds one upstairs. Rooms list " +
      "their works by wall, in walk order — <b>West · North · East · " +
      "South</b> — with every doorway shown where it stands; drag a " +
      "painting (or nudge it with ↑ ↓) past a wall heading or a doorway " +
      "and it's pinned to the wall — and the side of the door — it lands " +
      "on. ⚲ marks a pinned piece; unmoved pieces hang free and follow " +
      "the room. ⇈ ⇊ stride a whole room at a time, ✂ cuts a room in two, " +
      "✕ takes a painting down. The ↑ ↓ beside a room's name move the " +
      "whole room along the walk — past the end of its storey, onto the " +
      "next. Type over the heading to name a room; the paint well " +
      "recolours its walls (↺ takes back the grey). <b>Normal</b> hangs " +
      "close and small pieces pair up; <b>Stacked</b> is the salon wall; " +
      "<b>Breezeway</b> is a passthrough hall. Every room picks which wall " +
      "holds the doorway onward. A floor whose last room leads back to its " +
      "first is a <b>loop</b>: its rooms stand round the four sides of a " +
      "building, floor above floor inside the same outside walls. On a loop, " +
      "moving a doorway moves the corner with it, and moving a room leaves " +
      "the doorways where they stand. The <b>Great hall</b> rises two " +
      "storeys high in the middle of a loop. <b>Extra door</b> gives a room " +
      "a second opening: toward the middle of a loop it opens on the great " +
      "hall; on a floor that is a line of rooms two of them join into a " +
      "passage; and <b>Up</b> pairs with a <b>Down</b> above into a " +
      "staircase (floors with no stair between them grow one). " +
      "Add works from any painting's fullscreen view: press " +
      "the floor's number (<b>1</b>–<b>9</b>) and it hangs at the end of " +
      "that storey — a number the museum doesn't have lands on Floor 1.");
  // Doorway rows name their neighbours the way the walk's signage does: the
  // room's given name, or its number on this storey while it has none.
  const called = (gi) => {
    const i = mine.findIndex((q) => q[1] === gi);
    return i < 0 ? "" : mine[i][0].name || "Room " + (i + 1);
  };
  const ring = FP.rings[f], idxs = mine.map((q) => q[1]);
  // This floor led round by these ways on, every loop there is still a loop.
  const led = (to) => {
    const rings = to ? muFloorPlan(muLed(all, idxs, to)).rings : [];
    return rings[f] && FP.rings.every((R, j) => !R || rings[j]) ? rings[f].exits : null;
  };
  // Move one doorway on a loop: the rooms on to the next corner, or back to
  // the last, lead the same way, and that corner is moved. Gives everyone's
  // way on, or null where the loop wouldn't close.
  MU_ARRM.bend = ring && ((k, v) => {
    const now = ring.exits, n = now.length;
    for (const step of [1, n - 1]) {
      const to = now.slice();
      for (let j = k; to[j] === now[k]; j = (j + step) % n) to[j] = v;
      const next = led(to);
      if (next && next[k] === v) return next;
    }
    return null;
  });
  const mid = mine.length > 1 ? mine.findIndex((q) => q[0].layout === "hall") : -1;
  const walked = mine.length - (mid >= 0 ? 1 : 0);
  let k = 0;
  const sections = mine.map(([r, gi], i) =>
    muRoomSection(r, FP.plan[gi], {
      i: i, k: i === mid ? -1 : k++, n: walked, rooms: mine.length, floor: f, floors: floors,
      toHall: !!ring && ring.hall >= 0, called: called, bend: MU_ARRM.bend }));
  // Whether this floor comes round, and if it doesn't, the way to make it.
  const round = ring ? null : led(muBend(all, idxs, !f));
  const loop = (ring
    ? "↻ This floor is a loop: its last room opens on its first." +
      (floors > 1 && FP.rings.every(Boolean) ? " Every floor stands inside the same outside walls." : "")
    : round ? 'This floor is a line of rooms. <button class="linkbtn" id="mfloor-bend" type="button" ' +
      'title="Moves as few doorways as it can to bring the last room back to the first">Make it a loop</button>' : "") +
    (mid >= 0 && !ring ? " The great hall needs a loop to stand in" +
      (walked < 4 ? ", with four rooms or more round it." : ".") : "");
  app.innerHTML = page(
    head + tabs +
    (loop ? '<p class="tiny mfloor-loop">' + loop + "</p>" : "") +
    '<div id="mrooms">' +
    sections.join("") +
    "</div>" +
    '<button class="linkbtn" id="mroom-add" type="button">+ New room at the end</button>',
    "tight");
  document.querySelectorAll("#mrooms .marrange").forEach((b) => renumber(b));
  MU_ARRANGE = { save: saveMuseum, rerender: () => museumArrangeView(true) };
  wireMuseumArrange($("#mrooms"));
  muWireInfo();
  document.querySelectorAll(".mfloor-btn").forEach((b) =>
    b.addEventListener("click", () => {
      if (+b.dataset.floor === MU_ARRM.floor) return;
      MU_ARRM.floor = +b.dataset.floor;
      museumArrangeView(true);
    }));
  const add = document.querySelector(".mfloor-add");
  if (add) add.addEventListener("click", () => {
    const rooms = muSerialize();
    rooms.push({ work_ids: [], walls: {}, exit: "", layout: "normal",
                 name: "", color: "", floor: floors, door2: "" });
    MU_ARRM.floor = floors;
    muSaveArrangement(true, rooms);
  });
  const bend = $("#mfloor-bend");
  if (bend) bend.addEventListener("click", () => {
    muChained().forEach((s, j) => { s.dataset.exit = round[j]; });
    muSaveArrangement(true);
  });
  $("#mroom-add").addEventListener("click", () => {
    $("#mrooms").appendChild(muEmptyRoomEl());
    muSaveArrangement(true);
  });
  if (y) window.scrollTo(0, y);
}

/* Arranging a collection's one museum room: the museum arrange screen with
   everything doorways brought — exit pickers, cutting, breezeway, room
   strides — left out. Order is the collection's own hang; membership stays
   the collection page's business. */
async function collectionRoomArrangeView(cid, keepScroll) {
  setNav("collections");
  const y = keepScroll ? window.scrollY : 0;
  let c;
  try { c = (await api("/api/collection/" + encodeURIComponent(cid))).collection; }
  catch (e) { errbox(e); return; }
  const back = "#/collection/" + encodeURIComponent(cid);
  if (!c.can_edit) { location.hash = back + "/walk"; return; }
  const layout = c.layout || "normal";
  const seg = [["normal", "Normal"], ["stacked", "Stacked"]].map(([v, label]) =>
    '<button class="seg-btn' + (layout === v ? " on" : "") +
    '" type="button" data-layout="' + v + '">' + label + "</button>").join("");
  const n = c.works.length;
  MU_ARRM = null;                      // one room, no storeys to merge
  const room = { works: c.works, walls: c.walls || {}, layout: layout };
  const p = { entry: null, exit: null, front: true,
              doors: [{ wall: "s", ow: MU_FRONT_W, oh: MU_FRONT_H, kind: "front" }] };
  app.innerHTML = page(
    '<a class="back" href="' + back + '/walk">← Walk this collection</a>' +
    '<div class="pagehead" style="margin-top:26px"><div><h1>Arrange the room</h1>' +
    '<p class="sub">' + esc(c.title) + " · " + n + (n === 1 ? " work" : " works") +
    " · every change saves as you make it " + muInfoBtn() +
    "</p></div></div>" +
    muInfoPanel(
      "One room, hung like the museum's first: the south wall holds the " +
      "front door, shown among the art where it stands. Works are listed " +
      "by wall in walk order — <b>West · North · East · South</b>; drag a " +
      "painting (or nudge it with ↑ ↓) past a wall heading or the doors " +
      "and it's pinned to the wall — and the side of the doors — it lands " +
      "on. ⚲ marks a pinned piece; unmoved pieces hang free and follow " +
      "the room. <b>Normal</b> hangs close, <b>Stacked</b> is the salon " +
      "wall, and the paint well recolours the walls (↺ takes back the " +
      "gallery grey). The order here is the collection's own hang, " +
      "wherever it shows.") +
    '<div id="mrooms">' +
    '<section class="mroom" data-layout="' + esc(layout) + '" data-exit="s">' +
    '<header class="mroom-head"><h2>' + esc(c.title) + "</h2>" +
    '<span class="tiny mroom-n">' + n + (n === 1 ? " work" : " works") + "</span>" +
    '<div class="seg" role="group" aria-label="Room fit">' + seg + "</div>" +
    muPaintCtl(c.color) +
    "</header>" +
    muRoomBody(room, p, true) +
    (n ? "" : '<p class="mroom-empty tiny">Empty — add works from the collection page.</p>') +
    "</section></div>",
    "tight");
  document.querySelectorAll("#mrooms .marrange").forEach((b) => renumber(b));
  MU_ARRANGE = {
    save: (rooms) => api("/api/collection/" + encodeURIComponent(cid) + "/room", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ work_ids: rooms[0].work_ids, walls: rooms[0].walls,
                             layout: rooms[0].layout, color: rooms[0].color }),
    }),
    rerender: () => collectionRoomArrangeView(cid, true),
  };
  wireMuseumArrange($("#mrooms"));
  muWireInfo();
  if (y) window.scrollTo(0, y);
}

/* ---------- the walk ---------- */

/* The walk is drawn with WebGL — three.js, through static/museum3d/. This
   file plans the building and owns the walking: rooms sized round their
   works, doors on the walls the owner picked, every painting placed on its
   wall, then the keys, drags, glides, collisions, stairs and the map. The
   renderer turns the plan into vaulted, lit rooms and draws them from
   wherever the camera stands. One unit is one centimetre.

   World axes: x east, z south — the museum recedes along -z, room after
   room — and heights measured up from the floor. The camera yaw's forward
   is (sin yaw, 0, -cos yaw): yaw 0 walks into the museum, arrow-right turns
   clockwise. */

const MU_EYE = 158;                  // eye height off the floor, cm
const MU_HANG = 150;                 // centre line the art hangs on, cm
const MU_FRAME = 9;                  // frame moulding width round the canvas, cm
// A painting photographed in its own frame wears that one, and nothing else
// does: which of the walk's frames it is (museum3d/arch.js FRAMES), and how
// wide. Looked up by `pid`, the id a work has in both galleries.
const MU_OWN_FRAME = {
  "231cfb468a68d313": { kind: 2, w: 12 },      // Rubens, The Death of Adonis
};
const MU_LBL_W = 22, MU_LBL_H = 14;  // the wall placard beside each piece, cm
const MU_WALL_H = 380;               // walls rise at least this far before the vault springs
// Passages between rooms are round arches, generous like a palace's: the
// opening's width and its full height to the crown of the arch.
const MU_DOOR_W = 190, MU_DOOR_H = 320;
const MU_REVEAL = 40;                // the walls' thickness at a doorway (museum3d/arch.js REVEAL)
const MU_FRONT_W = 200, MU_FRONT_H = 285;   // the front door's leaves
// Vertical breathing room: a frame never sits closer than 54 cm to the floor
// (the skirting and bare wall above it), nor 35 cm under the springing line.
const MU_FLOOR_PAD = 54;
const MU_CROWN_PAD = 35;
const MU_MARGIN = 70;                // bare wall kept at the ends of each run
const MU_BREEZE_PAD = 70;            // breezeway: bare wall each side of its doors
const MU_STACK_GAP = 18;             // air between two stacked pieces
const MU_SPEED = 310;                // walk, cm/s
const MU_TURN = 1.75;                // turn, rad/s
const MU_KEYSET = { ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1 };
// The stock wall paint, as the arrange screen's colour well shows it: the
// warm white plaster the renderer uses for a room left unpainted.
const MU_WALL_DEFAULT = "#e2e1dd";
// A staircase between storeys (museum3d/stairs.js builds it): floor to
// floor, risers per flight, the going of a tread, the floor before the
// first flight, the half landing's depth, a flight's width, the well
// between the flights. A taller storey climbs in more steps, not steeper ones.
const MU_STAIR = { FF: 460, N: 13, T: 28, F0: 115, LD: 130, FW: 125, G: 16 };
const muStairTo = (FF) => Object.assign({}, MU_STAIR, { FF: FF, N: Math.round(FF / 2 / 17.7) });
// A building whose floors stand one on another (muRaise): the least height
// from floor to floor, what lies between a vault's crown and the boards over
// it, the least rise a vault under a floor is left, and the shortest side a
// room may have.
const MU_STOREY = 640, MU_SLAB = 45, MU_RISE = 150, MU_LEAST = 520;

// Walking by hand: the room follows your pointer — sideways turns you, up and
// down walks you — on a mouse exactly as on a finger.
const MU_DRAG_TURN = 0.0026;         // radians turned per pixel dragged across
const MU_DRAG_WALK = 1.15;           // centimetres walked per pixel dragged down
const MU_TAP_SLOP = 8;               // a press that travels less than this is a tap

const MU = {
  active: false, raf: 0, rooms: [], arts: [], ri: 0,
  cam: { x: 0, z: 0, yaw: 0, zoom: 1, lift: 0, pitch: 0 },
  vel: { f: 0, t: 0 }, keys: {}, glide: null, place: null,
  last: 0, nearTs: 0, gl: null, plan: null, stair: null, shell: null,
  pinch: null, points: new Map(),
  clip: null, drag: null, targets: [], map: null,
};

/* The canvas in cm. A work with no recorded size hangs at an assumed one that
   keeps the picture's own pixel proportions, so nothing sits blank-walled just
   because nobody has measured it yet. */
function muArtSize(w) {
  let h = w.height_cm, l = w.length_cm;
  if (h > 0 && l > 0) return { h: h, l: l, est: false };
  const pw = w.width || 4, ph = w.height || 3;
  if (pw >= ph) { l = 90; h = Math.max(24, Math.round(90 * ph / pw)); }
  else { h = 90; l = Math.max(24, Math.round(90 * pw / ph)); }
  return { h: h, l: l, est: true };
}

/* The frame a work wears. Of the two that any may, which one is its own to
   keep: hashed from the id, so a wall mixes frames but every painting keeps
   its frame visit after visit. */
function muFrameOf(w) {
  return MU_OWN_FRAME[w.pid] || { kind: parseInt(w.id.slice(0, 6), 16) % 2, w: MU_FRAME };
}

/* A slot is what occupies one width of wall: one framed work, or a vertical
   pile of consecutive works — in a normal room two small pieces at most, in a
   stacked room the salon wall: up to three high, and taller pieces join. */
const MU_STACK_MAX = 320;            // a pile's whole height, frames and air included
function muSlots(works, layout, walls) {
  const sized = works.map((w) =>
    Object.assign({ work: w, pin: (walls || {})[w.id] || null, frame: muFrameOf(w) }, muArtSize(w)));
  const tall = (s) => s.h + 2 * s.frame.w, wide = (s) => s.l + 2 * s.frame.w;      // frame and all
  const slots = [];
  // Only a piece we KNOW fits the pile may stack: an unmeasured work hangs at
  // an assumed size, and guessing a painting small enough to pile up is
  // exactly the guess a museum doesn't make. And works pile only bound for
  // the same wall — pinned alike, or all left to the room.
  const small = (s) => !s.est && s.h <= 66 && s.l <= 110;
  const salon = (s) => !s.est && s.h <= 100 && s.l <= 150;
  const okay = layout === "stacked" ? salon : small;
  const most = layout === "stacked" ? 3 : 2;
  for (let i = 0; i < sized.length; i++) {
    const items = [sized[i]];
    let S = tall(sized[i]);
    while ((layout === "normal" || layout === "stacked") &&
           okay(items[0]) && items.length < most) {
      const nxt = sized[i + 1];
      if (!nxt || !okay(nxt) || nxt.pin !== items[0].pin) break;
      if (S + tall(nxt) + MU_STACK_GAP > MU_STACK_MAX) break;
      items.push(nxt);
      S += tall(nxt) + MU_STACK_GAP;
      i++;
    }
    slots.push({ items: items, pin: items[0].pin, idx: slots.length,
                 w: items.reduce((t, s) => Math.max(t, wide(s)), 0), h: S });
  }
  return slots;
}

/* Does this storey's chain of rooms come home? It does when its last room
   leads on, back to the first, and the ways on turn always the same way,
   through four corners in all: the rooms then stand round the four sides of a
   building, and walking on brings you back to where you began. The room hung
   as the great hall stands inside the ring, not in it. Null for a storey that
   is only a line of rooms. */
function muRing(rooms, idxs, ground) {
  const list = muWalked(rooms, idxs), n = list.length;
  const hall = list.length < idxs.length ? idxs.find((i) => !list.includes(i)) : -1;
  let entry = n > 3 && MU_OPP[rooms[list[n - 1]].exit];
  if (!entry || (ground && entry === "s")) return null;
  const exits = [];
  for (const i of list) {
    let ex = rooms[i].exit;
    if (rooms[i].layout === "breezeway" || !MU_OPP[ex] || ex === entry) ex = MU_OPP[entry];
    exits.push(ex);
    entry = MU_OPP[ex];
  }
  if (exits[n - 1] !== rooms[list[n - 1]].exit || (ground && exits[0] === "s")) return null;
  let turns = 0;
  for (let k = 0; k < n; k++) {
    const was = exits[(k + n - 1) % n], now = exits[k];
    if (was === now) continue;
    const t = MU_CW[was] === now ? 1 : -1;
    if (turns * t < 0) return null;
    turns += t;
  }
  if (Math.abs(turns) !== 4) return null;
  // the outside of the building is on your left hand going round clockwise
  const outer = (h) => (turns > 0 ? MU_OPP[MU_CW[h]] : MU_CW[h]);
  const sides = exits.map((h, k) => [outer(exits[(k + n - 1) % n]), outer(h)]);
  // the front door is in an outside wall, and the great hall needs a room with
  // a wall toward the middle to open off
  if (ground && !sides[0].includes("s")) return null;
  if (hall >= 0 && !list.some((i, k) => sides[k][0] === sides[k][1] && rooms[i].layout !== "breezeway")) return null;
  return { rooms: list, exits: exits, sides: sides, turn: turns / 4, hall: hall };
}

/* The rooms of a storey that are walked one after another: all but the great
   hall, which stands in the middle of them. */
function muWalked(rooms, idxs) {
  const hall = idxs.find((i) => rooms[i].layout === "hall");
  return idxs.filter((i) => i !== hall);
}

/* The rooms again, one storey's ways on set to these. */
function muLed(rooms, idxs, exits) {
  const out = rooms.slice();
  muWalked(rooms, idxs).forEach((i, k) => { out[i] = Object.assign({}, rooms[i], { exit: exits[k] }); });
  return out;
}

/* The ways on that bring a storey's rooms round in a loop while moving as few
   doorways as can be; a room without a way on goes straight. `turn` is the
   way round, 1 for clockwise and -1 against it, or either if it isn't given.
   Null where these rooms make no loop. */
function muBend(rooms, idxs, ground, turn) {
  const list = muWalked(rooms, idxs), n = list.length;
  if (n < 4) return null;
  const want = list.map((i) => rooms[i].exit), lane = list.map((i) => rooms[i].layout === "breezeway");
  want.forEach((w, k) => { if (!MU_OPP[w]) want[k] = want[(k + n - 1) % n]; });
  let best = null;
  (turn ? [turn] : [1, -1]).forEach((t) => Object.keys(MU_CW).forEach((first) => {
    // Between its corners the loop has four headings, and may come to its
    // first one again before it is back at the first room. For each: the
    // cheapest way to be walking it at room k, a breezeway turning no corner.
    const heads = [first];
    while (heads.length < 5) { const h = MU_CW[heads[heads.length - 1]]; heads.push(t > 0 ? h : MU_OPP[h]); }
    const cost = (k, h) => (h === want[k] ? 0 : 1);
    let on = heads.map((h, r) => (r ? null : { cost: cost(0, h), exits: [h] }));
    for (let k = 1; k < n; k++) {
      on = heads.map((h, r) => {
        const turned = r && !lane[k] ? on[r - 1] : null, was = on[r];
        const from = turned && (!was || turned.cost < was.cost) ? turned : was;
        return from && { cost: from.cost + cost(k, h), exits: from.exits.concat(h) };
      });
    }
    [on[4], lane[0] ? null : on[3]].forEach((way) => {
      // the front door has the first room's south wall, and that's an outside one
      const last = way && way.exits[n - 1], shut = first === "s" || last === "n" ||
        (first === last && first !== (t > 0 ? "w" : "e"));
      if (way && !(ground && shut) && (!best || way.cost < best.cost)) best = way;
    });
  }));
  return best && muRing(muLed(rooms, idxs, best.exits), idxs, ground) ? best.exits : null;
}

/* A loop stays a loop when a room comes, goes or changes shape: where the only
   room on one side of the building has gone, the others close up round the
   four corners again. `was` holds each storey's ring as it stood before. */
function muKeepLoops(rooms, was) {
  was.forEach((ring, f) => {
    const idxs = rooms.map((r, i) => i).filter((i) => (rooms[i].floor || 0) === f);
    if (!ring || !idxs.length || muRing(rooms, idxs, !f)) return;
    const to = muBend(rooms, idxs, !f, ring.turn);
    if (to) rooms = muLed(rooms, idxs, to);
  });
  return rooms;
}

/* The rooms along one side of a ring, from its west or north end. */
function muSide(ring, side) {
  const n = ring.rooms.length, on = [];
  let k = ring.sides.findIndex((q) => q[0] !== side && q[1] === side);
  const heading = ring.exits[k];
  do on.push(ring.rooms[k]); while (ring.sides[k][1] === side && (k = (k + 1) % n, true));
  return heading === "w" || heading === "n" ? on.reverse() : on;
}

/* The whole building read once: which storey each room stands on, how each
   floor chains its rooms, and every opening every room carries — the shared
   doorways of the chain, the ground floor's front doors, the extra door a
   room declares, and the stairways that join the storeys. A floor whose last
   room leads back to its first is a ring (muRing), and rings stand one on
   another as a real building does (muRaise). There the stairs rise in the
   middle, off a room that faces it on both floors, and so does the great
   hall: it opens off the first such room, and off any other whose extra door
   is on the wall toward it, if the stairs leave it room. `behind` lists what
   stands there behind each side's rooms, from the west or north end.
   On a floor that is only a line of rooms, stairs and paired extra doors are
   PORTALS: passing one lands you at its partner. A declared "up" pairs with
   the first "down" on the floor above; two extra cardinal doors on one floor
   pair into a passage; an unpaired extra door stands closed. A floor left
   without a declared stair grows one, so the storeys are always joined. The
   walk and the arrange screen both read this, so what you arrange is what you
   walk. */
function muFloorPlan(rooms) {
  const plan = rooms.map((r) => ({
    floor: 0, entry: null, exit: null, front: false, doors: [],
    sides: null, core: null, hall: false, door2: r.door2 || "" }));
  const byFloor = [];
  rooms.forEach((r, i) => {
    const f = r.floor || 0;
    (byFloor[f] = byFloor[f] || []).push(i);
  });
  const floors = byFloor.filter((a) => a && a.length);
  const door = (wall, kind, to) => {
    const big = kind === "front";
    return { wall: wall, ow: big ? MU_FRONT_W : MU_DOOR_W,
             oh: big ? MU_FRONT_H : MU_DOOR_H, kind: kind, to: to == null ? null : to };
  };
  const rings = floors.map((idxs, fi) => muRing(rooms, idxs, fi === 0));
  // Between two floors a stair stands behind a room on each, one over the
  // other; a loop that gives it no place is no storey of a building.
  const cores = (ring) => ring.sides.filter((q, k) => q[0] === q[1] && rooms[ring.rooms[k]].layout !== "breezeway").map((q) => q[0]);
  if (floors.length > 1) rings.forEach((ring, f) => {
    const under = ring && (f && rings[f - 1] ? cores(rings[f - 1]) : ["n", "e", "s", "w"]);
    if (ring && !cores(ring).some((k) => under.includes(k))) rings[f] = null;
  });
  floors.forEach((idxs, fi) => {
    idxs.forEach((ri) => { plan[ri].floor = fi; });
    const ring = rings[fi], list = ring ? ring.rooms : idxs, n = list.length;
    let entry = ring ? MU_OPP[ring.exits[n - 1]] : fi ? null : "s";
    list.forEach((ri, k) => {
      const p = plan[ri], r = rooms[ri];
      p.front = fi === 0 && k === 0;
      p.entry = ring || k > 0 ? entry : null;
      let ex = ring ? ring.exits[k] : r.exit;
      if (r.layout === "breezeway" || !MU_OPP[ex] || ex === entry) ex = MU_OPP[entry] || "n";    // straight on
      p.exit = ring || k < n - 1 ? ex : null;
      if (ring) {
        p.sides = ring.sides[k];
        if (p.sides[0] === p.sides[1]) p.core = MU_OPP[p.sides[0]];
      }
      if (p.front) p.doors.push(door("s", "front"));
      if (p.entry) p.doors.push(door(p.entry, "entry", list[(k + n - 1) % n]));
      if (p.exit) p.doors.push(door(p.exit, "exit", list[(k + 1) % n]));
      entry = MU_OPP[ex];
    });
  });
  const taken = (p, w) => p.doors.some((d) => d.wall === w);
  // A breezeway hangs nothing beside its two doors and hosts no third.
  const may = (i) => rooms[i].layout !== "breezeway" && !plan[i].hall;
  const paired = {};
  rings.forEach((ring) => { if (ring && ring.hall >= 0) plan[ring.hall].hall = true; });
  /* What stands in the middle of a building, stairs and great halls: from
     which storey up to which, and the rooms it opens on by the side they are
     on (at). Two on the same storey stand one after the other along a side
     they share, in the order of their rooms; one that opens on the wing at an
     end of the side is the first or the last there. */
  const middle = [], SIDES = ["n", "e", "s", "w"];
  const place = (i) => { const on = muSide(rings[plan[i].floor], plan[i].sides[0]); return on.indexOf(i) / on.length; };
  const says = (a, b, side) => {
    const out = new Set(), first = side === "n" || side === "s" ? "w" : "n", last = MU_OPP[first];
    a.at[side].forEach((i) => b.at[side].forEach((j) => {
      if (i !== j && plan[i].floor === plan[j].floor) out.add(place(i) < place(j) ? -1 : 1);
    }));
    if (a.at[first] || b.at[last]) out.add(-1);
    if (a.at[last] || b.at[first]) out.add(1);
    return out;
  };
  const lineUp = (all, side) => {
    // left to itself a stair goes to the nearer end of the building, which
    // leaves the hall the wider part of the middle
    const near = (t) => { if (t.hall != null) return 0; const p = place(t.at[side][0]); return p < 0.5 ? p - 1 : p; };
    const left = all.filter((t) => t.at[side]).sort((a, b) => near(a) - near(b)), out = [];
    while (left.length) {
      const k = left.findIndex((t) => left.every((u) =>
        u === t || t.from > u.to || u.from > t.to || !says(t, u, side).has(1)));
      if (k < 0) return null;              // no order will do
      out.push(left.splice(k, 1)[0]);
    }
    return out;
  };
  const fits = (one) => SIDES.every((k) => lineUp(middle.concat(one), k));
  // Where a stair may stand: in a ring, on the wall toward the middle.
  const free = (p) => (p.sides ? p.core : ["n", "e", "w", "s"].find((w) => !taken(p, w)));
  const stairs = (i, j) => ({ pi: pairs.length, from: plan[i].floor, to: plan[j].floor, at: { [plan[i].sides[0]]: [i, j] } });
  const join = (i, j) => {
    const p = plan[i], q = plan[j];
    return !!free(p) && !!free(q) && (!p.sides || !q.sides || (p.core === q.core && fits(stairs(i, j))));
  };
  const pairs = [];
  const link = (i, j, di, dj) => {
    di.pi = dj.pi = pairs.length;
    di.end = "a"; dj.end = "b";
    plan[i].doors.push(di);
    plan[j].doors.push(dj);
    // one stair hall serves both doors when they stand one above the other
    const over = di.kind === "stairup" && !!plan[i].sides && !!plan[j].sides;
    if (over) middle.push(stairs(i, j));
    pairs.push({ a: i, b: j, over: over });
  };
  // Declared stairways: an "up" finds the first "down" one storey higher.
  plan.forEach((p, i) => {
    if (p.door2 !== "up" || !may(i)) return;
    const j = plan.findIndex((q, k) => !paired[k] && may(k) &&
      q.floor === p.floor + 1 && q.door2 === "down" && join(i, k));
    if (j < 0) return;
    paired[i] = paired[j] = true;
    link(i, j, door(free(p), "stairup"), door(free(plan[j]), "stairdown"));
  });
  // Two spare cardinal doors on one floor join into a passage, unless the
  // floor stands in a building, where no wall leads to another far off.
  const spare = (i) => !paired[i] && may(i) && !plan[i].sides && MU_OPP[plan[i].door2] && !taken(plan[i], plan[i].door2);
  plan.forEach((p, i) => {
    if (!spare(i)) return;
    const j = plan.findIndex((q, k) => k > i && spare(k) && q.floor === p.floor);
    if (j < 0) return;
    paired[i] = paired[j] = true;
    link(i, j, door(p.door2, "pass"), door(plan[j].door2, "pass"));
  });
  // A floor pair no stair joins gets one grown for it: in a building, between
  // the first two rooms that stand one above the other; else from the lower
  // floor's last room up to the south wall of the upper's first.
  for (let fi = 0; fi + 1 < floors.length; fi++) {
    if (pairs.some((pr) => plan[pr.a].floor === fi && plan[pr.b].floor === fi + 1 &&
                           plan[pr.a].doors.some((d) => d.kind === "stairup" && d.pi != null)))
      continue;
    const low = floors[fi].filter(may), high = floors[fi + 1].filter(may);
    let a, b;
    if (rings[fi]) a = low.find((i) => (b = high.find((j) => join(i, j))) != null);
    else { a = low.reverse().find((i) => free(plan[i])); b = high.find((j) => free(plan[j])); }
    if (a == null || b == null) continue;
    const bw = plan[b].sides || taken(plan[b], "s") ? free(plan[b]) : "s";
    paired[a] = paired[b] = true;
    link(a, b, door(free(plan[a]), "stairup"), door(bw, "stairdown"));
  }
  // The great hall, open to the roof unless there is another above it.
  rings.forEach((ring, fi) => {
    if (!ring || ring.hall < 0) return;
    const hall = { hall: ring.hall, from: fi, at: {},
                   to: rings.some((R, k) => R && k > fi && R.hall >= 0) ? fi : floors.length - 1 };
    const opens = (i) => {
      const p = plan[i], was = hall.at, side = p.sides[0];
      hall.at = Object.assign({}, was, { [side]: (was[side] || []).concat(i) });
      if (!fits(hall)) { hall.at = was; return false; }
      p.doors.push(Object.assign(door(p.core, "exit", ring.hall), { hall: true }));
      plan[ring.hall].doors.push(Object.assign(door(MU_OPP[p.core], "entry", i), { hall: true }));
      return true;
    };
    const near = ring.rooms.filter((i) => may(i) && plan[i].core), host = near.find(opens);
    near.forEach((i) => { if (i !== host && plan[i].door2 === plan[i].core && opens(i)) paired[i] = true; });
    middle.push(hall);
  });
  // Whatever stayed unpaired stands as a closed door on its wall.
  plan.forEach((p, i) => {
    if (paired[i] || !p.door2 || !may(i)) return;
    const stair = p.door2 === "up" || p.door2 === "down";
    const w = stair ? free(p) || ["n", "e", "w", "s"].find((k) => !taken(p, k)) : p.door2;
    if (!w || taken(p, w)) return;
    const d = door(w, p.door2 === "up" ? "stairup" : p.door2 === "down" ? "stairdown" : "pass");
    d.closed = true;
    p.doors.push(d);
  });
  // Doors are listed in the order the walk reads their wall.
  const behind = {};
  SIDES.forEach((k) => { behind[k] = lineUp(middle, k); });
  plan.forEach((p, i) => p.doors.forEach((d) => {
    if (p.hall && rings[p.floor]) d.ord = place(d.to);
    else if (p.core && d.wall === p.core) d.ord = behind[p.sides[0]].findIndex((t) => (d.hall ? t.hall === d.to : t.pi === d.pi));
  }));
  plan.forEach((p) => p.doors.sort((d, e) => (d.wall === e.wall
    ? ((d.ord || 0) - (e.ord || 0)) * MU_RUN[d.wall] : d.wall < e.wall ? -1 : 1)));
  // The way out of each room: the front door, or whichever door has the fewest
  // more between it and there — upstairs, between it and the stairs.
  floors.forEach((idxs, fi) => {
    let from = idxs.filter((i) => plan[i].doors.some((d) =>
      (fi ? d.kind === "stairdown" && !d.closed : d.kind === "front")));
    if (!from.length) from = [idxs[0]];
    const n = {};
    from.forEach((i) => { n[i] = 0; });
    for (let k = 0; k < from.length; k++) {
      plan[from[k]].doors.forEach((d) => {
        if (d.to != null && !(d.to in n)) { n[d.to] = n[from[k]] + 1; from.push(d.to); }
      });
    }
    idxs.forEach((i) => {
      const on = plan[i].doors.filter((d) => d.to != null && n[d.to] < n[i]);
      const way = plan[i].doors.find((d) => d.kind === "front") || on.find((d) => d.kind === "entry") || on[0];
      if (way) way.out = true;
    });
  });
  return { plan: plan, floors: floors.length, pairs: pairs, rings: rings, middle: middle, behind: behind };
}

/* Size the room around its works: enough wall for the whole run at this
   layout's spacing — a hang sits snug, a breezeway breathes — and never
   smaller than a cabinet nor narrower than its own widest painting. Left to
   itself the run divides across the whole perimeter, every wall hanging, the
   entry wall included. But the moment anything is pinned, the pins drive the
   shape: each axis answers to its own two walls — what's pinned there, plus
   that wall's doors — and only the unpinned remainder still spreads at the
   usual proportion. Two photos on the north wall no longer buy it a share
   of the whole collection's run. */
const MU_RATIO = 1.25;               // rooms hang a little wider than deep
function muRoomGeom(slots, layout, doors, doorsNS) {
  const gap = layout === "breezeway" ? 100 : 34;
  const run = slots.reduce((t, s) => t + s.w, 0) +
              gap * Math.max(0, slots.length - 1);
  const widest = slots.reduce((t, s) => Math.max(t, s.w), 0);
  // The ceiling answers to the art: never lower than the standard room, and
  // always clearing the tallest thing hung — its bare wall below (baseboard
  // included), its bare wall above (crown included: the hang clamp's own
  // margins), and a hand's breadth to spare. A five-metre altarpiece simply
  // gets a six-metre hall.
  const tallest = slots.reduce((m, s) => Math.max(m, s.h), 0);
  const H = Math.max(MU_WALL_H,
                     Math.ceil(tallest + MU_FLOOR_PAD + MU_CROWN_PAD + 8));
  const dw = { n: 0, e: 0, s: 0, w: 0 }, ends = { n: 2, e: 2, s: 2, w: 2 };
  (doors || []).forEach((d) => { dw[d.wall] += d.ow; ends[d.wall] += 2; });
  if (layout === "breezeway") {
    // A passthrough hall: across the passage, just the doorway plus a real
    // shoulder of bare wall; along it, enough for the whole run split over
    // the two long sides. Which axis is which follows the entry (doorsNS).
    const lane = Math.max(MU_DOOR_W, dw.n, dw.e, dw.s, dw.w) + 2 * MU_BREEZE_PAD;
    const along = Math.round(Math.max(
      420, widest + 2 * MU_MARGIN, run / 2 + 2 * MU_MARGIN + gap));
    return doorsNS
      ? { W: lane, D: along, H: H, gap: gap }
      : { W: along, D: lane, H: H, gap: gap };
  }
  if (slots.some((s) => s.pin)) {
    // A wall's own demand: its pinned run, its doors, and bare wall at the
    // ends — four margins when a doorway cuts it into two shoulders.
    const need = (k) => {
      const on = slots.filter((s) => (s.pin || "")[0] === k);
      return on.reduce((t, s) => t + s.w, 0) +
             gap * Math.max(0, on.length - 1) +
             dw[k] + ends[k] * MU_MARGIN;
    };
    const auto = slots.filter((s) => !s.pin);
    const spread = auto.reduce((t, s) => t + s.w + gap, 0) / (2 + 2 * MU_RATIO);
    const wideA = auto.reduce((t, s) => Math.max(t, s.w), 0);
    const D = Math.max(520, wideA + 2 * MU_MARGIN,
                       Math.max(need("e"), need("w")) + spread);
    const W = Math.max(600, MU_DOOR_W + 280,
                       Math.max(need("n"), need("s")) + MU_RATIO * spread);
    return { W: Math.round(W), D: Math.round(D), H: H, gap: gap };
  }
  const margins = ["n", "e", "s", "w"].reduce((t, k) => t + ends[k], 0) * MU_MARGIN;
  const doorsum = dw.n + dw.e + dw.s + dw.w;
  let D = (run + doorsum + margins) / (2 + 2 * MU_RATIO);
  D = Math.max(520, widest + 2 * MU_MARGIN, D);
  const W = Math.max(600, MU_DOOR_W + 280, Math.round(MU_RATIO * D));
  return { W: W, D: Math.round(D), H: H, gap: gap };
}

/* The room's four walls in its own frame — the room's centre is the origin,
   the entry wall at +z. Used for hanging (as segments) and for building. */
function muWalls(g) {
  const W = g.W, D = g.D;
  return [
    { id: "w", rot: 90,  cx: -W / 2, cz: 0, len: D, cls: "mu-w-ew" },
    { id: "n", rot: 0,   cx: 0, cz: -D / 2, len: W, cls: "mu-w-ns" },
    { id: "e", rot: -90, cx: W / 2, cz: 0, len: D, cls: "mu-w-ew" },
    { id: "s", rot: 180, cx: 0, cz: D / 2, len: W, cls: "mu-w-ns" },
  ];
}
function muWallAxis(rot) {
  const rad = rot * Math.PI / 180;
  return [Math.cos(rad), -Math.sin(rad)];    // the wall's walk-order direction
}

/* The room's hangable walls, in walk order: left wall, far wall, right wall,
   then the entry wall — passed on the way in, read on the way back out. A
   doored wall — whatever the door: the chain's, the front's, a stairway, an
   extra door — hangs its shoulders instead of its whole width: two beside one
   door, three beside two. Each segment carries a shoulder id ("s1", "s2" as
   the walk reads the wall) that a pin may name; an undoored wall's one
   segment answers to the bare wall. */
function muRoomSegs(g) {
  const segs = [];
  // A breezeway hangs nothing beside its doors — not even the shoulders. The
  // whole run belongs to the two long sides, and if the passage dead-ends
  // (an empty room follows and was culled), the blank far wall stays blank.
  // Only the front door may stand in a long side, and cuts it as any wall.
  const ent = g.layout === "breezeway" ? (g.entry || "s") : null;
  const doored = (k) => (g.doors || []).some((d) => d.wall === k);
  muWalls(g).forEach((w) => {
    if (ent && (w.id === ent || w.id === MU_OPP[ent])) return;
    const on = (g.doors || []).filter((d) => d.wall === w.id);
    // a doored wall has thickness: its face sits at the reveal's edge, so
    // everything mounted on it hangs that much further into the room
    const off = on.length ? MU_REVEAL / 2 : 0;
    const [ax, az] = muWallAxis(w.rot);
    // In a building every wall is measured face to face (muRaise), so a
    // doored wall round the corner takes its thickness off this one's end.
    const back = (k) => (g.built && doored(k) ? MU_REVEAL / 2 : 0);
    const to = w.len / 2 - back(MU_CW[w.id]);
    let from = -w.len / 2 + back(MU_OPP[MU_CW[w.id]]);
    const put = (t0, t1, sid) => {
      const o = (t0 + t1) / 2, sl = t1 - t0;
      if (sl > 0) segs.push({ wall: w.id, sid: sid, len: sl, cap: sl - 2 * MU_MARGIN, rot: w.rot,
                              cx: w.cx + ax * o, cz: w.cz + az * o, off: off });
    };
    if (!on.length) { put(from, to, w.id); return; }
    // a door stands where the plan put it; until then, evenly along the wall
    on.forEach((d, k) => {
      const at = d.at != null ? d.at : ((k + 1) / (on.length + 1) - 0.5) * w.len;
      put(from, at - d.ow / 2, w.id + (k + 1));
      from = at + d.ow / 2;
    });
    put(from, to, w.id + (on.length + 1));
  });
  return segs;
}

/* Hand the slots to the walls. Works given a wall claim it first, and they
   spread across the whole of it: a doorway cuts a wall into two shoulders,
   and naming the wall means the wall, not its left half — each piece goes to
   whichever shoulder is emptiest for its own size, so an unequal pair fills
   in proportion. When neither has room the fuller one still takes it (the fit
   loop then grows the room until everything holds). The rest divide the
   remaining wall proportionally, in walk order, never more than a wall can
   hold; anything a narrow segment must decline falls through to the next
   wall. Each wall then reads in room order, the two kinds interleaved. */
function muDistribute(slots, segs, gap) {
  segs.forEach((seg) => { seg.slots = []; seg.used = 0; });
  const width = (seg, s) => s.w + (seg.slots.length ? gap : 0);
  const load = (seg) => seg.used / Math.max(1, seg.cap);
  slots.filter((s) => s.pin).forEach((s) => {
    // A pin names a wall ("s") or one shoulder of it ("s1"); a shoulder pin
    // on a wall whose door has gone falls back to the whole wall, and a pin
    // to a wall this room doesn't hang lapses to auto — nothing drops.
    let wall = segs.filter((g) => g.sid === s.pin);
    if (!wall.length) wall = segs.filter((g) => g.wall === s.pin[0]);
    if (!wall.length) { s.lapsed = true; return; }
    const room = wall.filter((g) => g.used + width(g, s) <= g.cap);
    const seg = (room.length ? room : wall).reduce((a, b) =>
      (load(a) <= load(b) ? a : b));
    seg.used += width(seg, s);
    seg.slots.push(s);
  });
  const auto = slots.filter((s) => !s.pin || s.lapsed);
  const total = auto.reduce((t, s) => t + s.w + gap, 0);
  const capSum = segs.reduce((t, g) => t + Math.max(0, g.cap - g.used), 0) || 1;
  let i = 0;
  segs.forEach((seg, si) => {
    const share = si === segs.length - 1 ? Infinity
      : total * Math.max(0, seg.cap - seg.used) / capSum;
    let taken = 0;
    while (i < auto.length) {
      const w = width(seg, auto[i]);
      if (seg.used + w > seg.cap && seg.slots.length) break;
      if (seg.used + w > seg.cap && !seg.slots.length) {
        if (si === segs.length - 1) { /* last wall takes it regardless */ }
        else break;
      }
      if (taken + auto[i].w > share && seg.slots.length) break;
      seg.used += w;
      taken += auto[i].w;
      seg.slots.push(auto[i]);
      i++;
    }
  });
  // Nothing may be left over: the last wall stretches before a painting drops.
  while (i < auto.length) {
    const seg = segs[segs.length - 1];
    seg.used += auto[i].w + gap;
    seg.slots.push(auto[i]);
    i++;
  }
  segs.forEach((seg) => seg.slots.sort((a, b) => a.idx - b.idx));
}

/* The air between the pieces on one stretch of wall. A room sized round its
   works hangs them snug. In a building a wall is often longer than its works
   ask for, and what's to spare goes evenly between them and at the ends, up to
   a good step apart. */
const MU_AIR = 105;
function muGap(g, seg) {
  const n = seg.slots.length;
  if (!g.built || n < 2) return g.gap;
  const free = seg.len - seg.slots.reduce((t, s) => t + s.w, 0), even = free / (n + 1);
  return Math.max(g.gap, Math.min(MU_AIR, even > MU_MARGIN ? even : (free - 2 * MU_MARGIN) / (n - 1)));
}

/* Hang one room: segments in walk order, each group of slots centred on its
   wall, every canvas centred on the hang line, a shade off the wall face. */
function muHangRoom(g, ri) {
  const segs = muRoomSegs(g);
  if (g.built) segs.forEach((seg) => { seg.slots = g.seats[seg.sid] || []; });
  else muDistribute(g.slots, segs, g.gap);

  segs.forEach((seg) => {
    if (!seg.slots.length) return;
    // a shade off the wall face — and a doored wall's face sits at the
    // reveal's edge, seg.off further into the room
    const off = seg.off + 2.4, gap = muGap(g, seg);
    const groupW = seg.slots.reduce((t, s) => t + s.w, 0) +
                   gap * (seg.slots.length - 1);
    let t = (seg.len - groupW) / 2;      // from the segment's walk-order start
    const rad = seg.rot * Math.PI / 180;
    const ax = Math.cos(rad), az = -Math.sin(rad);   // local +x in world
    const nx = Math.sin(rad), nz = Math.cos(rad);    // wall's inward normal
    seg.slots.forEach((slot) => {
      const c = t + slot.w / 2 - seg.len / 2;        // centred local offset
      const x = seg.cx + ax * c + nx * off;
      const z = seg.cz + az * c + nz * off;
      // The pile shares the hang line, first work on top — and a pile too
      // tall to centre there slides up just enough to keep its padding over
      // the floor, stopping short of the springing line's own (the room
      // itself has grown to make that always possible). A single work is a
      // pile of one, so it sits exactly on the line.
      const hs = slot.items.map((it) => it.h + 2 * it.frame.w);
      const S = hs.reduce((a, b) => a + b, 0) + MU_STACK_GAP * (hs.length - 1);
      let top = Math.min(Math.max(MU_HANG, MU_FLOOR_PAD + S / 2),
                         (g.H - MU_CROWN_PAD) - S / 2) + S / 2;
      // Each canvas gets its wall placard just left of the frame (left as the
      // walk reads the wall), tucked at the frame's lower corner — mid-height
      // in a tight hang floats halfway to the neighbour and reads as nobody's.
      const cl = c - slot.w / 2 - 6 - MU_LBL_W / 2;
      slot.items.forEach((it, k) => {
        const cy = top - hs[k] / 2;
        muArtPlace(it, x, cy, z, seg, ri, {
          x: seg.cx + ax * cl + nx * off, z: seg.cz + az * cl + nz * off,
          y: cy - it.h / 2 - it.frame.w + MU_LBL_H / 2,
        });
        top -= hs[k] + MU_STACK_GAP;
      });
      t += slot.w + gap;
    });
  });
}

/* One framed work on its wall: its record for the walk's own math (clicks,
   placards, glides — in world coordinates, the room's offset applied) and
   its entry in the renderer's plan, placard text included. */
function muArtPlace(item, x, cy, z, seg, ri, lb) {
  const fw = item.l + 2 * item.frame.w, fh = item.h + 2 * item.frame.w;
  const rad = seg.rot * Math.PI / 180;
  const pl = MU.place;
  const w = item.work;
  const wx = pl.cx + x, wz = pl.cz + z;
  MU.arts.push({ work: w, est: item.est, ri: ri, x: wx, y: cy, z: wz, w: fw, h: fh,
                 nx: Math.sin(rad), nz: Math.cos(rad) });
  const when = w.date || w.year;
  MU.plan.arts.push({
    ri: ri, id: w.id, wall: seg.wall, x: wx, z: wz, cy: cy, cw: item.l, ch: item.h,
    nx: Math.sin(rad), nz: Math.cos(rad),
    frame: item.frame.kind,
    src: thumbSrc(w),
    lx: pl.cx + lb.x, ly: lb.y, lz: pl.cz + lb.z,
    label: {
      artist: w.artist || "Unknown artist", title: w.title || "Untitled",
      date: when ? String(when) : "",
      line3: [w.medium, cmDims(w)].filter(Boolean).join(" · "),
    },
  });
}

/* A room as the renderer takes it: its box in world centimetres, its
   storey, paint and layout, and each door on its own wall — how far along it
   from the middle, in the wall's walk order, and which room it opens on.
   `sky` is what a real building allows its ceiling: how high a vault may rise
   under the floor above (null under the roof), and which walls are outside
   walls, that daylight can come through. */
function muRoomPlan(g, i) {
  return {
    i: i, cx: g.cx, cz: g.cz, W: g.W, D: g.D, H: g.H, floor: g.floor || 0,
    color: g.color, layout: g.layout, name: g.name, sky: g.sky || null,
    doors: (g.doors || []).map((d) => ({
      wall: d.wall, ow: d.ow, oh: d.oh, kind: d.kind, closed: !!d.closed,
      at: d.at || 0, to: d.to, out: !!d.out, pi: d.pi, end: d.end,
    })),
  };
}

/* Where the traveller stands and faces at each end of a stairway or a
   paired extra door. */
function muPortals(g, i) {
  muWalls(g).forEach((w) => {
    (g.doors || []).forEach((d) => {
      if (d.wall !== w.id || d.closed || d.pi == null) return;
      if (d.kind !== "stairup" && d.kind !== "stairdown" && d.kind !== "pass") return;
      const rad = w.rot * Math.PI / 180;
      const nx = Math.sin(rad), nz = Math.cos(rad);
      MU.portalPts[d.pi] = MU.portalPts[d.pi] || {};
      const [ax, az] = muWallAxis(w.rot), at = d.at || 0;
      const dx = g.cx + w.cx + ax * at, dz = g.cz + w.cz + az * at;
      MU.portalPts[d.pi][d.end] = {
        floor: g.floor || 0, ri: i, kind: d.kind,
        ax: ax, az: az, nx: nx, nz: nz, dx: dx, dz: dz,
        x: dx + nx * 130, z: dz + nz * 130,
        yaw: Math.atan2(nx, -nz),
      };
    });
  });
}

/* One room settled by itself: its works gathered into slots, the size that
   holds them, and the stretch of wall each slot hangs on (`seats`). Which wall
   a work is on, and which side of a door, is decided here and nowhere else;
   the walk and the arrange screen both come here for it. Standing the rooms
   together in a building only changes how much air there is round them. */
function muSettle(room, p) {
  const breeze = room.layout === "breezeway";
  const doorsNS = (p.entry || "s") === "n" || (p.entry || "s") === "s";
  // A breezeway's works may only sit on its long sides: a wall pin left
  // over from another layout (or another entry direction) lapses to auto
  // rather than aiming a painting at a wall that hangs nothing.
  let walls = room.walls;
  if (breeze && walls) {
    const ok = doorsNS ? { e: 1, w: 1 } : { n: 1, s: 1 };
    walls = {};
    Object.keys(room.walls).forEach((k) => {
      if (ok[(room.walls[k] || "")[0]]) walls[k] = (room.walls[k] || "")[0];
    });
  }
  const slots = muSlots(room.works, room.layout, walls);
  // Doors were settled by the plan: the geometry weighs each wall knowing
  // every opening it carries.
  const g = Object.assign(muRoomGeom(slots, room.layout, p.doors, doorsNS), {
    slots: slots, layout: room.layout, name: room.name || "", color: room.color || "",
    exit: p.exit, entry: p.entry, front: p.front, floor: p.floor, doors: p.doors,
    sides: p.sides, core: p.core, hall: p.hall });
  // Corners are sacred: if any wall's group would poke past one — the
  // proportional shares can fragment awkwardly — the room grows until
  // every wall holds its whole group inside its own margins. A breezeway
  // grows only lengthways; the lane across stays a lane. A pinned room
  // grows only the axis that's short: a crowded side wall deepens the
  // room without dragging the near-empty cross walls wider with it.
  const pinned = slots.some((s) => s.pin);
  let segs;
  for (let t = 0; ; t++) {
    segs = muRoomSegs(g);
    muDistribute(g.slots, segs, g.gap);
    if (t === 8) break;
    const over = (ok) => segs.reduce((m, s) =>
      (ok(s) ? Math.max(m, s.used - s.cap) : m), 0);
    if (!breeze && pinned) {
      const oW = over((s) => s.wall === "n" || s.wall === "s");
      const oD = over((s) => s.wall === "e" || s.wall === "w");
      if (oW <= 0 && oD <= 0) break;
      if (oW > 0) g.W += Math.ceil(oW);
      if (oD > 0) g.D += Math.ceil(oD);
      continue;
    }
    const o = over(() => true);
    if (o <= 0) break;
    if (breeze && !doorsNS) {
      g.W += Math.ceil(o);
    } else {
      g.D += Math.ceil(o);
      if (!breeze) g.W = Math.max(g.W, Math.round(MU_RATIO * g.D));
    }
  }
  g.seats = {};
  segs.forEach((seg) => { g.seats[seg.sid] = seg.slots; });
  return g;
}

/* A storey that is only a line of rooms: each room sits beyond whichever
   wall of the previous one holds the door, centred on it — unless sitting
   centred would run it into a room already placed (a deep room can spill
   back across an earlier boundary). Then it slides along the shared wall
   until it clears, and carries the doorway off-centre in its entry wall.
   Each such storey lays its own plan from its own origin: floors never see
   each other's footprints, and only one storey is ever shown at a time. */
const MU_DIR = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] };
function muChain(line) {
  let cx = 0, cz = 0;
  line.forEach((g, i) => {
    if (i) {
      const p = line[i - 1], u = MU_DIR[p.exit];
      cx += u[0] * (p.W + g.W) / 2;
      cz += u[1] * (p.D + g.D) / 2;
      const latX = !u[0];                // travelling n/s, the slide is east-west
      // 150 cm from the door's centre to the corner: the trim and a margin
      // (a fixed figure, so dressing the doorway never re-plans a museum)
      const lim = (latX ? g.W : g.D) / 2 - 150;
      const hits = (s) => line.slice(0, i).some((o) =>
        Math.abs((latX ? cx + s : cx) - o.cx) < g.W / 2 + o.W / 2 - 1 &&
        Math.abs((latX ? cz : cz + s) - o.cz) < g.D / 2 + o.D / 2 - 1);
      let s = 0;
      if (lim > 0 && hits(0)) {
        for (let step = 20; step <= lim; step += 20) {
          if (!hits(step)) { s = step; break; }
          if (!hits(-step)) { s = -step; break; }
        }
      }
      if (latX) cx += s; else cz += s;
      g.doors.find((d) => d.kind === "entry").at = -s * MU_RUN[g.entry];
    }
    g.cx = cx; g.cz = cz;
  });
}

/* Places along one axis of a building — walls, doors, the stairs — known only
   by what must lie between them: gap(a, b, c) says b is at least c beyond a.
   Every such rule holds for the least and for the greatest place a thing can
   have, and any place between the two leaves room for all the rest; so things
   can be put one after another, each as near as may be to where it is wanted. */
function muLine() {
  const lo = {}, hi = {}, gaps = [];
  const know = (v) => { if (!(v in lo)) { lo[v] = 0; hi[v] = 1e6; } return v; };
  const settle = () => {
    for (let n = 0, more = true; more && n < 2000; n++) {
      more = false;
      for (const [a, b, c] of gaps) {
        if (lo[a] + c > lo[b] + 1e-6) { lo[b] = lo[a] + c; more = true; }
        if (hi[b] - c < hi[a] - 1e-6) { hi[a] = hi[b] - c; more = true; }
      }
    }
  };
  const L = {
    gap: (a, b, c) => { gaps.push([know(a), know(b), c]); },
    same: (a, b, c) => { L.gap(a, b, c); L.gap(b, a, -c); },
    least: (v) => { settle(); return lo[know(v)]; },
    most: (v) => { settle(); return hi[know(v)]; },
    put: (v, x) => { settle(); know(v); lo[v] = hi[v] = Math.max(lo[v], Math.min(hi[v], x)); return lo[v]; },
  };
  return L;
}

/* The storeys whose rooms stand in a ring, raised one on another as a real
   building: the same four outside walls on every floor. Rooms fill the four
   sides from corner to corner with 40 cm walls between them, and the walls
   toward the middle stand in one line, over each other on all the floors.
   The middle holds the stairs, whose two doors come one above the other, and
   the great hall, which rises through to the roof with nothing over it.

   Every room keeps the works its walls were given; only its proportions give
   way. The least a wall may be follows from what hangs on it and the doors in
   it, a door is in one place for both its rooms, and the building is as small
   as all of that together allows (muLine, once for each axis). A side with
   room to spare shares it out among its rooms. Along a side the doors line up,
   so the rooms open in a vista, unless that would cost much space. */
function muRaise(geoms, FP) {
  const rings = FP.rings.map((r, f) => r && Object.assign({ floor: f, on: {} }, r)).filter(Boolean);
  if (!rings.length) return null;
  const T = MU_REVEAL, top = FP.floors - 1;
  rings.forEach((R) => ["n", "e", "s", "w"].forEach((k) => { R.on[k] = muSide(R, k); }));

  /* ---- how high: a storey clears the tallest room under another floor ---- */
  const open = (g) => g.hall && !rings.some((R) => R.floor > g.floor && R.hall >= 0);
  const built = rings.flatMap((R) => R.rooms.concat(R.hall >= 0 ? [R.hall] : []));
  const covered = (g) => g.floor < top && !open(g);
  const FF = Math.max(MU_STOREY, ...built.map((i) =>
    (covered(geoms[i]) ? Math.ceil(geoms[i].H + MU_RISE + MU_SLAB) : 0)));
  const stair = muStairTo(FF);
  const HW = 2 * stair.FW + stair.G, HD = stair.F0 + (stair.N - 1) * stair.T + stair.LD + 2;
  built.forEach((i) => {
    const g = geoms[i];
    if (open(g)) g.H = Math.max(g.H, FF * (top - g.floor) + 230);
    g.sky = { rise: covered(g) ? FF - MU_SLAB - g.H : null, out: g.hall ? [] : g.sides };
  });

  /* ---- what each wall asks for, from its west or north end ---- */
  const doorsOn = (g, k) => {
    const on = g.doors.filter((d) => d.wall === k);
    return MU_RUN[k] > 0 ? on : on.reverse();
  };
  const needs = (g, k) => {
    const n = doorsOn(g, k).length;
    const out = (n ? Array.from({ length: n + 1 }, (_, j) => k + (j + 1)) : [k]).map((sid) => {
      const on = g.seats[sid] || [];
      return on.length ? on.reduce((t, s) => t + s.w + g.gap, 2 * MU_MARGIN - g.gap) : n ? MU_MARGIN : 0;
    });
    return MU_RUN[k] > 0 ? out : out.reverse();
  };
  // a door's own name; the two rooms it joins call it the same
  const called = (i, d, lined) => {
    if (d.hall) return "h" + (geoms[i].hall ? d.to : i);
    // the front door stands straight across from the way into the great hall,
    // so that is what you see on coming in
    if (d.kind === "front" && lined.front && geoms[i].doors.some((e) => e.hall && e.wall === MU_OPP[d.wall])) return "h" + i;
    if (d.pi != null && FP.pairs[d.pi].over) return "p" + d.pi;
    if (d.kind !== "entry" && d.kind !== "exit") return "x" + i + d.wall + d.kind;
    const from = d.kind === "exit" ? i : d.to, side = geoms[from].floor + geoms[from].sides[1];
    return lined[side] ? "t" + side : "d" + from;
  };
  const AXIS = { x: { lo: "w", hi: "e", along: ["n", "s"] }, z: { lo: "n", hi: "s", along: ["w", "e"] } };
  const A = (i) => "a" + i, B = (i) => "b" + i;
  const placed = {};                     // what the first axis settled, for the second

  // where a thing in the middle begins and ends along an axis
  const span = (t, axis) => {
    if (t.hall != null) return [[A(t.hall), 0], [B(t.hall), 0]];
    const { lo, along } = AXIS[axis], side = Object.keys(t.at)[0], v = "p" + t.pi;
    return along.includes(side) ? [[v, -HW / 2], [v, HW / 2]]
      : side === lo ? [["lo", T], ["lo", T + HD]] : [["hi", -T - HD], ["hi", -T]];
  };

  const lay = (axis, lined) => {
    const L = muLine(), { lo, hi, along } = AXIS[axis];
    L.put("o", 0);
    rings.forEach((R) => {
      along.forEach((k) => {
        const on = R.on[k];
        L.same("o", A(on[0]), 0);
        on.forEach((i, j) => { if (j) L.same(B(on[j - 1]), A(i), T); });
        L.same(B(on[on.length - 1]), "far", 0);
      });
      R.rooms.concat(R.hall >= 0 ? [R.hall] : []).forEach((i) => {
        const g = geoms[i], lane = g.layout === "breezeway";
        const wide = lane && !along.includes(g.sides[0]) ? (axis === "x" ? g.W : g.D) : 0;
        L.gap(A(i), B(i), wide || MU_LEAST);
        // the sides across this axis: outside wall to outside, inner walls in one line
        if (g.core && g.sides[0] === lo) {
          L.same("o", A(i), 0);
          if (wide) L.gap(B(i), "lo", 0); else L.same(B(i), "lo", 0);
        }
        if (g.core && g.sides[0] === hi) {
          L.same(B(i), "far", 0);
          if (wide) L.gap("hi", A(i), 0); else L.same("hi", A(i), 0);
        }
        along.forEach((k) => {
          const need = needs(g, k);
          let from = A(i), pad = 0;
          doorsOn(g, k).forEach((d, j) => {
            const v = called(i, d, lined);
            L.gap(from, v, pad + need[j] + d.ow / 2);
            from = v;
            pad = d.ow / 2;
          });
          L.gap(from, B(i), pad + need[need.length - 1]);
        });
      });
    });
    L.gap("o", "lo", 0); L.gap("lo", "hi", T); L.gap("hi", "far", 0);
    // two corner rooms with none between them would shut the middle out if both
    // reached into it, so one of them keeps to the line of the side they share
    if (axis === "z") rings.forEach((R) => {
      const keep = R.on.w.length > 2 ? "w" : "e";
      [lo, hi].forEach((k) => {
        const i = R.on[k].length < 3 && R.on[k].find((j) => geoms[j].sides.includes(keep));
        if (i !== false) k === lo ? L.gap(B(i), "lo", 0) : L.gap("hi", A(i), 0);
      });
    });

    /* ---- the middle ---- */
    // from one place to another, each a thing's name and how far beyond it
    const apart = (p, q, c) => L.gap(p[0], q[0], c + p[1] - q[1]);
    const spans = FP.middle.map((t) => span(t, axis));
    // a corner room that reaches past its side's line stands in the way of
    // what is level with it; which those are, the first axis has told
    const corners = placed.z ? rings.flatMap((R) => R.rooms).filter((i) => !geoms[i].core) : [];
    FP.middle.forEach((t, n) => {
      const [a, b] = spans[n];
      apart(["lo", 0], a, T);
      apart(b, ["hi", 0], T);
      if (t.at[lo] && t.hall != null) L.same("lo", a[0], T);
      if (t.at[hi] && t.hall != null) L.same(b[0], "hi", T);
      corners.forEach((i) => {
        if (placed.z[i][0] > placed.mid[n][1] + T - 0.01 || placed.z[i][1] < placed.mid[n][0] - T + 0.01) return;
        if (geoms[i].sides.includes(lo)) apart([B(i), 0], a, T); else apart(b, [A(i), 0], T);
      });
      FP.middle.forEach((u, m) => {
        if (u === t || t.from > u.to || u.from > t.to) return;
        const both = Object.keys(t.at).filter((k) => u.at[k]);
        // side by side behind the same rooms, or else one keeps clear of how far the other reaches
        if (both.some((k) => along.includes(k) && FP.behind[k].indexOf(t) < FP.behind[k].indexOf(u))) apart(b, spans[m][0], T);
        if (both.length || t.pi == null) return;
        if (u.pi != null && !u.at[lo] && !u.at[hi] && axis === "x") return;
        if (t.at[lo]) apart(b, spans[m][0], T);
        else if (t.at[hi]) apart(spans[m][1], a, T);
      });
    });
    // rooms of one floor that lie level with each other stand clear, those of
    // the west side first and those of the east side last
    const col = (i) => (geoms[i].sides.includes(lo) ? 0 : geoms[i].sides.includes(hi) ? 2 : 1);
    if (placed.z) rings.forEach((R) => R.rooms.forEach((i) => R.rooms.forEach((j) => {
      if (col(i) < col(j) && placed.z[i][0] < placed.z[j][1] + T - 0.01 && placed.z[j][0] < placed.z[i][1] + T - 0.01) L.gap(B(i), A(j), T);
    })));
    return L;
  };

  /* ---- each axis in turn: north to south, then west to east ---- */
  const size = {};
  ["z", "x"].forEach((axis) => {
    const { lo, hi, along } = AXIS[axis];
    // doors in one line along a side, where that is cheap
    const lined = {};
    const cost = (t) => { const L = lay(axis, t), far = L.least("far"); L.put("far", far); return far + L.least("lo") + far - L.most("hi"); };
    let was = cost(lined);
    rings.forEach((R) => [lo, hi].forEach((k) => {
      if (R.on[k].length < 3) return;
      const t = Object.assign({}, lined, { [R.floor + k]: true }), now = cost(t);
      if (now <= was + 60) { lined[R.floor + k] = true; was = now; }
    }));
    const facing = Object.assign({}, lined, { front: true }), then = cost(facing);
    if (then <= was + 60) lined.front = true;
    const L = lay(axis, lined);
    const far = size[axis] = L.put("far", Math.ceil(L.least("far")));
    L.put("lo", L.least("lo"));
    L.put("hi", L.most("hi"));
    // a breezeway is no wider than its doors make it
    rings.forEach((R) => R.rooms.forEach((i) => {
      const g = geoms[i];
      if (g.layout !== "breezeway") return;
      if (g.sides[0] === lo) L.put(B(i), L.least(B(i)));
      if (g.sides[0] === hi) L.put(A(i), L.most(A(i)));
    }));
    rings.forEach((R) => {
      along.forEach((k) => {
        // what the side has to spare goes to its rooms by their size
        const on = R.on[k];
        const own = on.map((i) => Math.max(MU_LEAST, ...along.map((w) =>
          needs(geoms[i], w).concat(doorsOn(geoms[i], w).map((d) => d.ow)).reduce((t, v) => t + v, 0))));
        on.forEach((i, j) => {
          const a = L.put(A(i), L.least(A(i)));
          const left = own.slice(j).reduce((t, v) => t + v, 0);
          L.put(B(i), a + own[j] * Math.max(1, (far - a - T * (on.length - 1 - j)) / left));
        });
      });
      // then the doors, each where its walls would have it: what they have to
      // spare in even parts beside and between their doors
      const want = {};
      R.rooms.concat(R.hall >= 0 ? [R.hall] : []).forEach((i) => along.forEach((k) => {
        const g = geoms[i], on = doorsOn(g, k), need = needs(g, k);
        if (!on.length || g.hall) return;
        const a = L.least(A(i)), b = L.most(B(i));
        const spare = (b - a - need.reduce((t, v) => t + v, 0) - on.reduce((t, d) => t + d.ow, 0)) / (on.length + 1);
        let at = a;
        on.forEach((d, j) => {
          at += need[j] + spare + d.ow / 2;
          const v = called(i, d, lined);
          (want[v] = want[v] || []).push(at);
          at += d.ow / 2;
        });
      }));
      Object.keys(want).sort((p, q) => want[q].length - want[p].length || (p < q ? -1 : 1)).forEach((v) =>
        L.put(v, want[v].reduce((t, x) => t + x, 0) / want[v].length));
      if (R.hall >= 0) { L.put(A(R.hall), L.least(A(R.hall))); L.put(B(R.hall), L.most(B(R.hall))); }
    });
    placed[axis] = {};
    built.forEach((i) => {
      placed[axis][i] = [L.least(A(i)), L.least(B(i))];
      geoms[i].doors.forEach((d) => { if (along.includes(d.wall)) d.place = L.least(called(i, d, lined)); });
    });
    if (axis === "z") {
      placed.core = [L.least("lo"), L.least("hi")];
      placed.mid = FP.middle.map((t) => span(t, axis).map(([v, c]) => L.least(v) + c));
    } else placed.wings = [L.least("lo"), L.least("hi")];
  });

  /* ---- the rooms, wall faces to boxes: half a doored wall is each room's ---- */
  built.forEach((i) => {
    const g = geoms[i], half = (k) => (g.doors.some((d) => d.wall === k) ? T / 2 : 0);
    const x0 = placed.x[i][0] - half("w"), x1 = placed.x[i][1] + half("e");
    const z0 = placed.z[i][0] - half("n"), z1 = placed.z[i][1] + half("s");
    Object.assign(g, { built: true, W: x1 - x0, D: z1 - z0, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2 });
    g.doors.forEach((d) => { d.at = (d.place - (d.wall === "n" || d.wall === "s" ? g.cx : g.cz)) * MU_RUN[d.wall]; });
  });
  return { stair: stair, W: size.x, D: size.z, floors: rings.map((R) => R.floor),
           core: { x0: placed.wings[0], x1: placed.wings[1], z0: placed.core[0], z1: placed.core[1] } };
}

function muBuild(museum) {
  MU.rooms = [];
  MU.arts = [];
  MU.targets = [];
  MU.portalPts = [];
  MU.floor = 0;
  const rooms = muKeepLoops(museum.rooms.filter((r) => r.works.length), muFloorPlan(museum.rooms).rings);
  // Each room's works, in hang order — the walk a room hands the viewer when a
  // painting is opened: the room browses like a collection.
  MU.roomWorks = rooms.map((r) => r.works);
  // The whole building read once: storeys, chains, and every door — the
  // compass absolute, every room's north facing the same way. Then every room
  // on its own, and then the rooms together: floors that come round in a ring
  // stand one on another inside the same walls, any other is a line of rooms.
  const FP = muFloorPlan(rooms);
  MU.floors = FP.floors;
  const geoms = rooms.map((room, i) => muSettle(room, FP.plan[i]));
  MU.shell = muRaise(geoms, FP);
  FP.rings.forEach((ring, f) => { if (!ring) muChain(geoms.filter((g) => g.floor === f)); });
  MU.stair = MU.shell ? MU.shell.stair : MU_STAIR;
  MU.plan = { rooms: [], arts: [], targets: [], stair: MU.stair };
  geoms.forEach((g, i) => {
    MU.plan.rooms.push(muRoomPlan(g, i));
    MU.place = { cx: g.cx, cz: g.cz };
    muHangRoom(g, i);
    MU.place = null;
    muPortals(g, i);
    const walls = {};
    muWalls(g).forEach((w) => { walls[w.id] = w; });
    MU.rooms.push({
      cx: g.cx, cz: g.cz, hx: g.W / 2, hz: g.D / 2, layout: g.layout, name: g.name, floor: g.floor || 0,
      doors: g.doors.filter((d) => d.to != null).map((d) => {
        const w = walls[d.wall], [ax, az] = muWallAxis(w.rot), at = d.at || 0, u = MU_DIR[d.wall];
        const x = g.cx + w.cx + ax * at, z = g.cz + w.cz + az * at, edge = u[0] ? "x" : "z";
        // A marker on the floor on this side of the opening: the one place a
        // tap can take you. Every other step across a room is walked.
        muTargetEl(i, d.to, x - u[0] * 62, z - u[1] * 62, { x: x, z: z }, u);
        return { edge: edge, at: u[0] ? x : z, c: u[0] ? z : x, to: d.to, side: u[0] + u[1] };
      }) });
  });
  // Spawn just inside the front door, facing north into the museum.
  const r0 = MU.rooms[0], door = r0 && geoms[0].doors.find((d) => d.kind === "front");
  MU.cam.x = r0 ? r0.cx - ((door && door.at) || 0) : 0;
  MU.cam.z = r0 ? r0.cz + r0.hz - Math.min(150, r0.hz / 2) : 0;
  MU.cam.yaw = 0;
  MU.cam.zoom = 1;
  MU.cam.lift = 0;
  MU.cam.pitch = 0;
  MU.ri = 0;
  MU.gl.build(MU.plan);
  muRoomLabel();
  muCull();
  muMapBuild();
}

/* A marker lying on the floor before a doorway — the walk's one destination,
   the way a street view offers the next stop and nothing else. The renderer
   lays it flat with its chevron pointing the way through (u), and shows it
   only while you're standing in its own room. */
function muTargetEl(ri, to, x, z, door, u) {
  MU.plan.targets.push({ ri: ri, to: to, x: x, z: z, u: u });
  MU.targets.push({ ri: ri, to: to, dx: door.x, dz: door.z, u: u });
}

/* Tapping that marker: out to the opening, then straight on to the middle of
   the next room. Two legs, so the walk goes through the doorway rather than
   diagonally through the wall beside it. */
function muTravel(to) {
  const r = MU.rooms[to];
  const mark = MU.targets.find((t) => t.ri === MU.ri && t.to === to);
  if (!r || !mark) return;
  const from = { x: MU.cam.x, z: MU.cam.z, yaw: MU.cam.yaw };
  let dy = Math.atan2(mark.u[0], -mark.u[1]) - from.yaw;   // face the way you go
  while (dy > Math.PI) dy -= 2 * Math.PI;
  while (dy < -Math.PI) dy += 2 * Math.PI;
  const mid = { x: mark.dx, z: mark.dz };
  const dist = Math.hypot(mid.x - from.x, mid.z - from.z) +
               Math.hypot(r.cx - mid.x, r.cz - mid.z);
  MU.glide = { from: from, mid: mid, to: { x: r.cx, z: r.cz, yaw: from.yaw + dy },
               t0: null, dur: Math.max(800, Math.min(2200, dist * 1.5)) };
  muWake();
}

/* How many doors lie between one room and each of the others on its floor. */
function muDoorsFrom(ri) {
  const n = { [ri]: 0 }, queue = [ri];
  for (let k = 0; k < queue.length; k++) {
    (MU.rooms[queue[k]] || { doors: [] }).doors.forEach((d) => {
      if (!(d.to in n)) { n[d.to] = n[queue[k]] + 1; queue.push(d.to); }
    });
  }
  return n;
}

/* The plan of the museum in the corner: every room to scale with its number,
   the doorways cut through, and a gold wedge for where you stand and which way
   you face. Drawn once per walk in world centimetres (the viewBox does the
   scaling); only the wedge moves. North is up, exactly as the rooms chain.
   A real building is drawn as one: the same outside walls on every floor, the
   stairs in their place, and upstairs the great hall as the open space it is.
   Click a room to be put down in the middle of it. Desktop only — museumView
   doesn't render the host on touch, where the whole screen is for walking. */
function muMapBuild() {
  MU.map = null;
  const host = document.getElementById("mu-map");
  if (!host) return;
  const f = MU.floor || 0;
  const mine = MU.rooms.filter((r) => r.floor === f);
  if (!mine.length) { host.innerHTML = ""; return; }
  const shell = MU.shell && MU.shell.floors.includes(f) ? MU.shell : null;
  const PAD = shell ? 90 : 30;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  if (shell) { x0 = z0 = 0; x1 = shell.W; z1 = shell.D; }
  else mine.forEach((r) => {
    x0 = Math.min(x0, r.cx - r.hx); x1 = Math.max(x1, r.cx + r.hx);
    z0 = Math.min(z0, r.cz - r.hz); z1 = Math.max(z1, r.cz + r.hz);
  });
  x0 -= PAD; z0 -= PAD; x1 += PAD; z1 += PAD;
  const bw = x1 - x0, bh = z1 - z0;
  const s = shell ? Math.min(250 / bw, 190 / bh) : Math.min(210 / bw, 160 / bh);
  const u = (px) => +(px / s).toFixed(1);    // a size meant in screen px, in cm
  const box = (cls, x, z, w, d, more) => '<rect class="' + cls + '" x="' + x.toFixed(1) + '" y="' + z.toFixed(1) +
    '" width="' + w.toFixed(1) + '" height="' + d.toFixed(1) + '"' + (more || "/>");
  const under = [], rects = [], doors = [], nums = [];
  if (shell) {
    under.push(box("mm-shell", -MU_REVEAL, -MU_REVEAL, shell.W + 2 * MU_REVEAL, shell.D + 2 * MU_REVEAL));
    // from above, the great hall is a space open down to the ground floor
    MU.rooms.forEach((r) => {
      if (r.layout !== "hall" || r.floor >= f) return;
      const a0 = r.cx - r.hx, a1 = r.cx + r.hx, b0 = r.cz - r.hz, b1 = r.cz + r.hz;
      under.push(box("mm-void", a0, b0, 2 * r.hx, 2 * r.hz, "><title>" + esc(r.name || "The great hall") + ", below</title></rect>") +
        '<path class="mm-cross" d="M' + a0 + " " + b0 + "L" + a1 + " " + b1 + "M" + a0 + " " + b1 + "L" + a1 + " " + b0 + '"/>');
    });
  }
  MU.rooms.forEach((r, i) => {
    if (r.floor !== f) return;
    rects.push(box("mm-room", r.cx - r.hx, r.cz - r.hz, 2 * r.hx, 2 * r.hz,
      ' data-ri="' + i + '"><title>' + esc(r.name || "Room " + (i + 1)) + "</title></rect>"));
    nums.push('<text class="mm-num" x="' + r.cx + '" y="' + r.cz +
      '" font-size="' + u(10) + '">' + (i + 1) + "</text>");
    // Each doorway once: a strip of room-colour across the shared wall, so the
    // two boxes read as connected — the same fill "erases" the strokes there.
    r.doors.forEach((d) => {
      if (d.to < i) return;
      const hw = MU_DOOR_W / 2, hd = Math.max(14, u(2.5));
      doors.push(d.edge === "z" ? box("mm-door", d.c - hw, d.at - hd, 2 * hw, 2 * hd)
                                : box("mm-door", d.at - hd, d.c - hw, 2 * hd, 2 * hw));
    });
  });
  // the front door, through the outside wall
  if (shell) MU.plan.rooms.forEach((p, i) => p.doors.forEach((d) => {
    if (d.kind !== "front" || p.floor !== f) return;
    const r = MU.rooms[i], hw = MU_DOOR_W / 2 + 10, z = r.cz + r.hz, x = r.cx - d.at;
    doors.push(box("mm-front", x - hw, z - 34, 2 * hw, MU_REVEAL + 68, "><title>The front door</title></rect>"));
  }));
  // The stairs on the plan: a wedge at each portal mouth on this storey, and
  // in a building the flights themselves, where they really are.
  const S = MU.stair, HW = 2 * S.FW + S.G, HD = S.F0 + (S.N - 1) * S.T + S.LD;
  MU.portalPts.forEach((pts) => {
    ["a", "b"].forEach((end) => {
      const p2 = pts && pts[end], far = pts && pts[end === "a" ? "b" : "a"];
      if (!p2 || p2.floor !== f) return;
      let at = p2;
      if (shell && far && p2.kind !== "pass") {
        const F = muStairFrame(p2), c0 = F.pos(-HW / 2, 20), c1 = F.pos(HW / 2, HD);
        under.push(box("mm-steps", Math.min(c0.x, c1.x), Math.min(c0.z, c1.z), Math.abs(c1.x - c0.x), Math.abs(c1.z - c0.z)));
        let d = "";
        for (let k = 0; k < S.N; k += 3) {
          const q0 = F.pos(-HW / 2, S.F0 + k * S.T), q1 = F.pos(HW / 2, S.F0 + k * S.T);
          d += "M" + q0.x.toFixed(1) + " " + q0.z.toFixed(1) + "L" + q1.x.toFixed(1) + " " + q1.z.toFixed(1);
        }
        under.push('<path class="mm-cross" d="' + d + '"/>');
        const hw = MU_DOOR_W / 2, q = F.pos(0, 8);
        doors.push(p2.nx ? box("mm-door", q.x - 34, q.z - hw, 68, 2 * hw) : box("mm-door", q.x - hw, q.z - 34, 2 * hw, 68));
        at = F.pos(0, HD / 2);
      }
      nums.push('<text class="mm-num mm-stair" x="' + at.x + '" y="' + at.z +
        '" font-size="' + u(9) + '">' + ((far || {}).floor > p2.floor ? "▲" : "▼") + "</text>");
    });
  });
  host.innerHTML =
    '<svg width="' + Math.round(bw * s) + '" height="' + Math.round(bh * s) +
    '" viewBox="' + x0 + " " + z0 + " " + bw + " " + bh +
    '" style="--mm-sw:' + u(1.4) + 'px">' +
    under.join("") + rects.join("") + doors.join("") + nums.join("") +
    '<g id="mm-cam"><polygon points="0,-' + u(7.5) + " " + u(5) + "," + u(5.5) +
    " 0," + u(2.5) + " -" + u(5) + "," + u(5.5) + '"/></g></svg>';
  MU.map = {
    cam: host.querySelector("#mm-cam"),
    rects: [...host.querySelectorAll(".mm-room")],
    ri: -1,
  };
  // one handler, however often the map is redrawn (every storey change),
  // and none while a climb is carrying you
  host.onclick = (e) => {
    if (MU.climb) return;
    const t = e.target.closest(".mm-room");
    if (!t) return;
    const ri = +t.dataset.ri;
    const r = MU.rooms[ri];
    if (!r) return;
    MU.glide = null;
    MU.cam.x = r.cx;
    MU.cam.z = r.cz;
    // Put down as if you'd walked in: the doorway you'd have come through —
    // the one with the fewest doors between it and your old room — at your
    // back, facing into the room. Clicking your own room keeps your gaze.
    if (MU.ri !== ri) {
      const n = muDoorsFrom(MU.ri), via = r.doors.filter((k) => k.to in n);
      if (via.length) {
        const d = via.reduce((p, q) => (n[q.to] < n[p.to] ? q : p));
        MU.cam.yaw = Math.atan2(d.edge === "x" ? -d.side : 0, d.edge === "z" ? d.side : 0);
      }
      MU.ri = ri;
      muRoomLabel();
      muCull();
    }
    muWake();                        // the parked loop resumes for the landing
    muApply();
  };
}

/* The wedge follows the camera; the tinted room follows the walk. Called from
   muApply, so the map can never disagree with the view. */
function muMapSync() {
  const m = MU.map;
  m.cam.setAttribute("transform",
    "translate(" + MU.cam.x.toFixed(1) + " " + MU.cam.z.toFixed(1) + ")" +
    " rotate(" + (MU.cam.yaw * 180 / Math.PI).toFixed(1) + ")");
  if (m.ri !== MU.ri) {
    m.ri = MU.ri;
    m.rects.forEach((r) => r.classList.toggle("on", +r.dataset.ri === MU.ri));
  }
}

/* Only the storey you're on is drawn, and on it the room you're in and its
   near neighbours — how near is the renderer's call (museum3d/walk.js), as
   is which rooms keep their pictures loaded. A storey is its own world until
   its stairs are taken. */
function muCull() {
  if (MU.gl) MU.gl.setView(MU.floor || 0, MU.ri);
}

/* The room's signage: its given name, or its number while it has none — and
   the storey, once there's more than one. The hang style is the arrange
   screen's vocabulary, not the museum's. */
function muRoomLabel() {
  const el = document.getElementById("mu-room");
  if (!el || !MU.rooms.length) return;
  const r = MU.rooms[MU.ri];
  el.textContent = (r.name || "Room " + (MU.ri + 1) + " of " + MU.rooms.length) +
    (MU.floors > 1 ? " · Floor " + (r.floor + 1) : "");
}

/* Taking the stairs: walked, not faded. Behind each stair door stands the
   same stair hall (museum3d/stairs.js), its lower floor level with the
   room below on the "up" end and dropped a storey on the "down" end. The
   climb is a stroll in the hall's own coordinates — through the door, up
   the first flight, round the half landing, up the second, out of the
   upper door — drawn in the hall of the end it started from until the
   landing, then in the other end's hall. The hand-over happens mid-turn,
   facing the side wall, where both halls look exactly alike, so the storeys
   swap without a seam. A descent is the same stroll backward. */
function muStairFrame(p) {
  const ax = p.ax, az = p.az, hx = -p.nx, hz = -p.nz;   // hall x, hall z (into the hall)
  return {
    pos: (x, z) => ({ x: p.dx + ax * x + hx * (z + 2), z: p.dz + az * x + hz * (z + 2) }),
    yaw: (h) => Math.atan2(ax * Math.sin(h) + hx * Math.cos(h), -(az * Math.sin(h) + hz * Math.cos(h))),
    local: (wx, wz) => {
      const rx = wx - p.dx, rz = wz - p.dz;
      return { x: rx * ax + rz * az, z: rx * hx + rz * hz - 2 };
    },
    heading: (yaw) => {
      const fx = Math.sin(yaw), fz = -Math.cos(yaw);
      return Math.atan2(fx * ax + fz * az, fx * hx + fz * hz);
    },
  };
}

/* The way up, in the lower hall's coordinates (x across, z into the hall,
   y up from its floor; h the heading, 0 facing into the hall). */
function muStairPath() {
  const S = MU.stair;
  const r = S.FF / (2 * S.N), RUN = (S.N - 1) * S.T, YL = S.N * r;
  const xa = -(S.FW + S.G) / 2, xb = -xa;
  const top = S.F0 + RUN;
  return [
    { x: 0, z: -14, y: 0, h: 0 },
    { x: xa, z: S.F0 - 18, y: 0, h: 0 },
    { x: xa, z: top + 6, y: YL, h: 0 },
    { x: xa + 12, z: top + 56, y: YL, h: 0.95 },
    { x: 0, z: top + 70, y: YL, h: Math.PI / 2, swap: true },
    { x: xb - 12, z: top + 56, y: YL, h: Math.PI - 0.95 },
    { x: xb, z: top + 6, y: YL, h: Math.PI },
    { x: xb, z: S.F0 - 6, y: S.FF, h: Math.PI },
    { x: xb * 0.35, z: S.F0 * 0.45, y: S.FF, h: Math.PI },
    { x: 0, z: -14, y: S.FF, h: Math.PI },
    { x: 0, z: -132, y: S.FF, h: Math.PI },
  ];
}

function muClimb(pi, end) {
  const pts = MU.portalPts[pi];
  const a = pts && pts[end], b = pts && pts[end === "a" ? "b" : "a"];
  if (!a || !b || !MU.stair) return;
  // the far end's room not lit yet (a climb in the first moments of a
  // visit): take the stairs the old way, through the dark
  if (!MU.gl || !MU.gl.isBuilt(b.ri)) { muPortalJump(pi, end); return; }
  const up = a.kind === "stairup";
  const FF = MU.stair.FF;
  const FA = muStairFrame(a);
  // the path runs upward in the lower hall; a descent runs it backward,
  // facing the other way
  let path = muStairPath().map((q) => Object.assign({}, q));
  if (!up) {
    // backward, it starts at the upper doorway (not back in the room, where
    // an ascent ends) and carries on into the lower room as far as an
    // ascent's arrival, so the walk neither backs off nor jumps at the end
    path = path.reverse().map((q) => Object.assign(q, { h: q.h + Math.PI }));
    path.shift();
    path.push({ x: 0, z: -132, y: 0, h: Math.PI });
  }
  const here = FA.local(MU.cam.x, MU.cam.z);
  path.unshift({ x: here.x, z: here.z, y: up ? 0 : FF, h: FA.heading(MU.cam.yaw) });
  for (let i = 1; i < path.length; i++) {
    while (path[i].h - path[i - 1].h > Math.PI) path[i].h -= 2 * Math.PI;
    while (path[i].h - path[i - 1].h < -Math.PI) path[i].h += 2 * Math.PI;
  }
  // the gaze follows the stairs: down a flight you look at the steps, up
  // one a little ahead, and level again on the landings
  const slope = (i) => (i + 1 < path.length ? Math.sign(Math.round(path[i + 1].y - path[i].y)) : 0);
  path.forEach((q, i) => {
    const s0 = slope(i), s1 = slope(i + 1);
    q.p = s0 < 0 ? -0.58 : s0 > 0 ? 0.07 : s1 < 0 ? -0.28 : 0;
  });
  // distance along the path paces it — steps count for more than floor,
  // and turning takes time of its own, so the landing isn't a whirl
  const at = [0];
  for (let i = 1; i < path.length; i++) {
    const p0 = path[i - 1], p1 = path[i];
    at.push(at[i - 1] + Math.hypot(p1.x - p0.x, p1.z - p0.z, (p1.y - p0.y) * 1.6) +
            Math.abs(p1.h - p0.h) * 70);
  }
  const total = at[at.length - 1];
  const swapAt = at[path.findIndex((q) => q.swap)];
  MU.climb = {
    path: path, at: at, total: total, swapAt: swapAt, t0: null,
    dur: Math.max(5200, Math.min(10000, total / 0.16)),
    from: a, to: b, swapped: false,
  };
  MU.glide = null;
  MU.vel.f = MU.vel.t = 0;
  MU.portalCool = Infinity;
  // the far room gets ready now, at the foot of the stairs
  MU.gl.prepare(b.floor, b.ri);
  muWake();
}

/* One frame of the climb: where along the path, on a Catmull-Rom curve
   through its points, and in which end's hall. */
function muClimbStep(ts) {
  const c = MU.climb;
  if (c.t0 == null) c.t0 = ts;
  const p = Math.max(0, Math.min(1, (ts - c.t0) / c.dur));
  const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
  const d = e * c.total;
  let i = 1;
  while (i < c.at.length - 1 && c.at[i] < d) i++;
  const t = (d - c.at[i - 1]) / ((c.at[i] - c.at[i - 1]) || 1);
  const P = c.path;
  const q0 = P[Math.max(0, i - 2)], q1 = P[i - 1], q2 = P[i], q3 = P[Math.min(P.length - 1, i + 1)];
  const cr = (k) => {
    const a0 = q0[k], a1 = q1[k], a2 = q2[k], a3 = q3[k];
    return 0.5 * ((2 * a1) + (-a0 + a2) * t + (2 * a0 - 5 * a1 + 4 * a2 - a3) * t * t +
                  (-a0 + 3 * a1 - 3 * a2 + a3) * t * t * t);
  };
  const lin = (k) => q1[k] + (q2[k] - q1[k]) * t;
  const x = cr("x"), z = cr("z"), h = cr("h");
  MU.cam.pitch = cr("p");
  // on a flight the eye rises with the steps, straight
  const y = (q1.y !== q2.y) ? lin("y") : q1.y;
  if (!c.swapped && d >= c.swapAt) {
    c.swapped = true;
    MU.floor = c.to.floor;
    MU.ri = c.to.ri;
    muRoomLabel();
    muCull();
    muMapBuild();
  }
  const endP = c.swapped ? c.to : c.from;
  const F = muStairFrame(endP);
  const w = F.pos(x, z);
  MU.cam.x = w.x;
  MU.cam.z = w.z;
  MU.cam.yaw = F.yaw(h);
  // the lower end's hall stands on its room's floor; the upper end's is
  // dropped a storey, so its lift is measured down from the upper floor
  MU.cam.lift = y - (endP.kind === "stairdown" ? MU.stair.FF : 0);
  if (p >= 1) {
    MU.climb = null;
    MU.cam.lift = 0;
    MU.cam.pitch = 0;
    MU.cam.x = c.to.x;
    MU.cam.z = c.to.z;
    MU.cam.yaw = c.to.yaw;
    MU.portalCool = ts;
    MU.gl.prepare(null);
  }
}

/* Through a paired extra door: the lights dip, and you come
   out of the partner door — the storeys swap, the map redraws, the walk goes
   on. A breath of cooldown so arriving beside a stair doesn't bounce you
   straight back through it. */
function muPortalJump(pi, end) {
  const pts = MU.portalPts[pi];
  const to = pts && pts[end === "a" ? "b" : "a"];
  if (!to || !MU.fade) return;
  MU.portalCool = Infinity;
  MU.fade.classList.add("on");
  // the walk may be closed while the lights are down
  const token = MU.token;
  const live = () => MU.active && MU.token === token;
  setTimeout(() => {
    if (!live()) return;
    MU.glide = null;
    MU.vel.f = MU.vel.t = 0;
    MU.cam.x = to.x;
    MU.cam.z = to.z;
    MU.cam.yaw = to.yaw;
    MU.floor = to.floor;
    MU.ri = to.ri;
    muRoomLabel();
    muCull();
    muMapBuild();
    muApply();
    MU.portalCool = performance.now();
    muWake();
    setTimeout(() => { if (live()) MU.fade.classList.remove("on"); }, 60);
  }, 240);
}

/* Walls stop you, doorways don't: crossing any of the room's four sides is
   allowed only through a door's width, and while you're in a doorway you stay
   in it, so there's no slipping sideways into the wall's edge. Stepping fully
   past the shared wall hands you to the room on the other side. */
function muMove(dx, dz) {
  const cam = MU.cam, rooms = MU.rooms;
  if (!rooms.length) return;
  const pad = 45, dhalf = MU_DOOR_W / 2 - 24, near = pad + 26;
  let nx = cam.x + dx, nz = cam.z + dz;
  const r = rooms[MU.ri];
  const door = (edge, side, along) => r.doors.find((d) =>
    d.edge === edge && d.side === side && Math.abs(along - d.c) < dhalf);
  const zlo = r.cz - r.hz, zhi = r.cz + r.hz;
  const xlo = r.cx - r.hx, xhi = r.cx + r.hx;
  const dn = door("z", -1, nx), ds = door("z", 1, nx);
  const dw = door("x", -1, nz), de = door("x", 1, nz);
  if (nz < zlo + pad && !dn) nz = zlo + pad;
  if (nz > zhi - pad && !ds) nz = zhi - pad;
  if (nx < xlo + pad && !dw) nx = xlo + pad;
  if (nx > xhi - pad && !de) nx = xhi - pad;
  const hug = dhalf - 1;               // stay strictly inside the door test
  if (dn && nz < zlo + near) nx = Math.max(dn.c - hug, Math.min(dn.c + hug, nx));
  if (ds && nz > zhi - near) nx = Math.max(ds.c - hug, Math.min(ds.c + hug, nx));
  if (dw && nx < xlo + near) nz = Math.max(dw.c - hug, Math.min(dw.c + hug, nz));
  if (de && nx > xhi - near) nz = Math.max(de.c - hug, Math.min(de.c + hug, nz));
  cam.x = nx;
  cam.z = nz;
  let to = -1;
  if (dn && nz < zlo) to = dn.to;
  else if (ds && nz > zhi) to = ds.to;
  else if (dw && nx < xlo) to = dw.to;
  else if (de && nx > xhi) to = de.to;
  if (to >= 0 && to !== MU.ri) { MU.ri = to; muRoomLabel(); muCull(); }
}

function muApply() {
  const cam = MU.cam;
  // The camera hasn't moved: draw nothing, so the frame loop can tell
  // stillness from motion (and park).
  const a = MU.appl;
  if (a && a.x === cam.x && a.z === cam.z && a.yaw === cam.yaw &&
      a.zoom === cam.zoom && a.lift === cam.lift && a.pitch === cam.pitch) return false;
  MU.appl = { x: cam.x, z: cam.z, yaw: cam.yaw, zoom: cam.zoom, lift: cam.lift, pitch: cam.pitch };
  if (MU.gl) {
    MU.gl.setCamera(cam.x, cam.z, cam.yaw, cam.zoom, cam.lift || 0, cam.pitch || 0);
    // inside the frame loop, draw now; from an input event, on the next frame
    if (MU.inFrame) MU.gl.render();
    else MU.gl.requestRender();
  }
  if (MU.map) muMapSync();
  return true;
}

/* A thumbnail on the wall gives way to the full image once you'd see the
   difference: when a picture you're facing, from its front, takes up more of
   the screen than the thumbnail has pixels for. A small one does when you walk
   up to it, a canvas ten metres wide from across the hall. Checked a few times
   a second, not per frame: nobody crosses a room in a sixtieth of a second;
   and one at a time, the most stretched first. True while there may be more.
   Desktop only: a phone never trades its thumbnail up — decoding a view-size
   JPEG mid-walk is exactly the memory spike its GPU can't absorb, and at a
   phone's screen size the thumbnail already covers. */
const MU_THUMB = 560;                // a thumbnail's width, px
function muSharpen(ts) {
  if (MU.touch || !MU.gl || MU.climb || ts - MU.nearTs < 160) return false;
  MU.nearTs = ts;
  const cam = MU.cam, fx = Math.sin(cam.yaw), fz = -Math.cos(cam.yaw);
  // screen pixels to a centimetre, at one centimetre away
  const px = window.innerHeight * (window.devicePixelRatio || 1) / 2 / Math.tan(29 * Math.PI / 180) * cam.zoom;
  const want = [];
  for (const a of MU.arts) {
    if (a.ri !== MU.ri && MU.rooms[a.ri].floor !== MU.floor) continue;
    const dx = a.x - cam.x, dz = a.z - cam.z;
    if (dx * a.nx + dz * a.nz > -5) continue;      // behind its wall
    // the nearest of it, and whether any of it is in view
    const t = Math.max(-a.w / 2, Math.min(a.w / 2, dx * a.nz - dz * a.nx));
    const near = Math.max(60, Math.hypot(dx - a.nz * t, dz + a.nx * t));
    if (near > 470 && a.ri !== MU.ri) continue;
    const seen = [0, -0.5, 0.5].some((k) => {
      const ex = dx + a.nz * a.w * k, ez = dz - a.nx * a.w * k;
      return (ex * fx + ez * fz) / (Math.hypot(ex, ez) || 1) > 0.7;     // a ~45° look
    });
    const stretch = px * a.w / near / MU_THUMB;
    if (seen && stretch > 1.1) want.push([stretch, a]);
  }
  want.sort((p, q) => q[0] - p[0]);
  // (the renderer passes over one that has its full image, or is getting it;
  // once a room has been out of reach the next visit asks again)
  return want.some(([, a]) => MU.gl.upgrade(a.work.id, viewSrc(a.work)));
}

/* Where the camera stands to look at a painting properly: square-on, at a
   distance where it fills the view comfortably — well back from a big one. */
function muGlideTarget(art) {
  // (the view is 58° tall at no zoom, so a painting fills it from here)
  const top = art.y + art.h / 2 - MU_EYE;
  const d = Math.max(140, 1.12 * Math.max(art.w, art.h * 1.4), top / Math.tan(27 * Math.PI / 180));
  const r = MU.rooms[art.ri];
  // stand inside the painting's own room, whatever its size
  const x = Math.max(r.cx - r.hx + 50, Math.min(r.cx + r.hx - 50, art.x + art.nx * d));
  const z = Math.max(r.cz - r.hz + 50, Math.min(r.cz + r.hz - 50, art.z + art.nz * d));
  return { x: x, z: z, yaw: Math.atan2(-art.nx, art.nz) };
}

/* Already stood before it? Then a click means "open it", not "approach it". */
function muStandingBefore(art) {
  const to = muGlideTarget(art);
  if (Math.hypot(MU.cam.x - to.x, MU.cam.z - to.z) > 80) return false;
  let dy = to.yaw - MU.cam.yaw;
  while (dy > Math.PI) dy -= 2 * Math.PI;
  while (dy < -Math.PI) dy += 2 * Math.PI;
  return Math.abs(dy) < 0.35;
}

/* Click a painting and the camera strolls over to meet it square-on. Any
   arrow key hands the walk straight back. */
function muGlideTo(art) {
  const to = muGlideTarget(art);
  const from = { x: MU.cam.x, z: MU.cam.z, yaw: MU.cam.yaw };
  let dy = to.yaw - from.yaw;
  while (dy > Math.PI) dy -= 2 * Math.PI;
  while (dy < -Math.PI) dy += 2 * Math.PI;
  to.yaw = from.yaw + dy;
  // t0 is stamped by the first glide frame, not here: the click and the frame
  // loop read different clocks, and an easing fed a negative time runs away.
  MU.glide = { from: from, to: to, t0: null,
               dur: Math.max(500, Math.min(1400, Math.hypot(to.x - from.x, to.z - from.z) * 2.2)) };
  muWake();
}

function muFrame(ts) {
  if (!MU.active) return;
  MU.inFrame = true;
  const dt = Math.min(0.05, (ts - MU.last) / 1000 || 0.016);
  MU.last = ts;
  const k = MU.keys;
  if (MU.climb) {
    muClimbStep(ts);
  } else if (MU.glide) {
    const gl = MU.glide;
    if (gl.t0 == null) gl.t0 = ts;
    const p = Math.max(0, Math.min(1, (ts - gl.t0) / gl.dur));
    const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
    // A travelling glide bends at the doorway. The legs share one pace — the
    // turn is spread across the whole walk, so it reads as one movement.
    let a = gl.from, b = gl.to, t = e;
    if (gl.mid) {
      const d1 = Math.hypot(gl.mid.x - gl.from.x, gl.mid.z - gl.from.z);
      const d2 = Math.hypot(gl.to.x - gl.mid.x, gl.to.z - gl.mid.z);
      const split = d1 / (d1 + d2 || 1);
      if (e < split) { b = gl.mid; t = e / split; }
      else { a = gl.mid; t = split < 1 ? (e - split) / (1 - split) : 1; }
    }
    MU.cam.x = a.x + (b.x - a.x) * t;
    MU.cam.z = a.z + (b.z - a.z) * t;
    MU.cam.yaw = gl.from.yaw + (gl.to.yaw - gl.from.yaw) * e;
    // Keep the room index honest while flying (label, culling, collisions after).
    muMove(0, 0);
    if (p >= 1) MU.glide = null;
  } else {
    const f = (k.ArrowUp ? 1 : 0) - (k.ArrowDown ? 1 : 0);
    const t = (k.ArrowRight ? 1 : 0) - (k.ArrowLeft ? 1 : 0);
    const s = Math.min(1, dt * 7.5);
    MU.vel.f += (f * MU_SPEED - MU.vel.f) * s;
    MU.vel.t += (t * MU_TURN - MU.vel.t) * s;
    // Settled and nothing held: snap the residue to a true zero, so the
    // numbers stop creeping and stillness below can be seen exactly.
    if (!f && !t && Math.abs(MU.vel.f) < 0.4 && Math.abs(MU.vel.t) < 0.004) {
      MU.vel.f = MU.vel.t = 0;
    }
    MU.cam.yaw += MU.vel.t * dt;
    if (Math.abs(MU.vel.f) > 0.4) {
      muMove(Math.sin(MU.cam.yaw) * MU.vel.f * dt,
             -Math.cos(MU.cam.yaw) * MU.vel.f * dt);
    }
  }
  // Walk up to a stairway (or a paired extra door) facing it, and it takes
  // you: through the dark, out the partner. A breath of cooldown after each
  // crossing so the arrival doesn't bounce straight back.
  if (MU.portalPts && MU.portalPts.length && !MU.climb &&
      ts - (MU.portalCool || 0) > 1600) {
    const fx = Math.sin(MU.cam.yaw), fz = -Math.cos(MU.cam.yaw);
    outer:
    for (let pi = 0; pi < MU.portalPts.length; pi++) {
      const pts = MU.portalPts[pi];
      for (const end of ["a", "b"]) {
        const p2 = pts && pts[end];
        if (!p2 || p2.floor !== MU.floor || !pts[end === "a" ? "b" : "a"]) continue;
        const dx = p2.dx - MU.cam.x, dz = p2.dz - MU.cam.z;
        const d = Math.hypot(dx, dz) || 1;
        if (d < 80 && (dx * fx + dz * fz) / d > 0.55) {
          if (p2.kind === "stairup" || p2.kind === "stairdown") muClimb(pi, end);
          else muPortalJump(pi, end);
          break outer;
        }
      }
    }
  }
  const wrote = muApply();
  MU.inFrame = false;
  const more = muSharpen(ts);
  // A still museum needs no frames. A second after the last real movement the
  // loop parks — no style writes, no wakeups, a cool phone — and any key,
  // wheel, touch or stroll re-arms it through muWake.
  if (wrote || more || MU.glide) MU.moveTs = ts;
  if (ts - MU.moveTs < 1000) MU.raf = requestAnimationFrame(muFrame);
  else MU.raf = 0;
}

/* Re-arm the parked frame loop; every input path passes through here. */
function muWake() {
  MU.moveTs = performance.now();
  if (!MU.raf && MU.active) MU.raf = requestAnimationFrame(muFrame);
}

function muKeyDown(e) {
  if (!MU.active) return;
  if (document.querySelector(".modal-backdrop")) return;
  // A painting is open over the museum: the viewer owns every key (this runs
  // in the capture phase, so the gate is checked while the viewer is still
  // open — its own handler then walks or closes as usual).
  if (viewer.classList.contains("open")) return;
  if (e.key === "Escape") { location.hash = MU.exit || "#/"; return; }
  if (MU_KEYSET[e.key]) {
    e.preventDefault();              // the page behind must not scroll
    MU.keys[e.key] = true;
    MU.glide = null;
    muWake();
  }
}
function muKeyUp(e) { if (MU_KEYSET[e.key]) MU.keys[e.key] = false; }
function muBlur() { MU.keys = {}; }  // a key released outside the window stays released

function muResize() {
  if (!MU.gl) return;
  MU.gl.resize();
  MU.appl = null;
  muApply();
}

function muWheel(e) {
  e.preventDefault();
  MU.cam.zoom = Math.max(0.55, Math.min(3.2, MU.cam.zoom * Math.exp(-e.deltaY * 0.0012)));
  muWake();
  muApply();
}

/* Take hold of a wall or the floor and the room comes with your hand: across
   turns you, down walks you forward, at the same rate whatever the zoom. A
   press that goes nowhere is a tap instead — the floor marker travels, and a
   painting steps up to meet you. Two fingers are still the scroll wheel.
   A museum is walked, not flung: nothing coasts after you let go. */
function muPointerDown(e) {
  if (e.button > 0) return;                 // a right-click is not a walk
  if (e.pointerType === "mouse") e.preventDefault();   // no image-dragging, no selection
  muWake();
  MU.points.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (MU.clip && MU.clip.setPointerCapture) {
    try { MU.clip.setPointerCapture(e.pointerId); } catch (err) { /* gone already */ }
  }
  if (MU.points.size === 2) {
    const [a, b] = [...MU.points.values()];
    MU.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom: MU.cam.zoom };
    MU.drag = null;                         // a pinch is not a stroll
    return;
  }
  MU.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0,
              sx: e.clientX, sy: e.clientY };
}
function muPointerMove(e) {
  if (!MU.points.has(e.pointerId)) return;
  muWake();
  MU.points.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (MU.pinch && MU.points.size >= 2) {
    const [a, b] = [...MU.points.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (MU.pinch.d > 0) {
      MU.cam.zoom = Math.max(0.55, Math.min(3.2, MU.pinch.zoom * (d / MU.pinch.d)));
      muApply();
    }
    return;
  }
  const g = MU.drag;
  if (!g || g.id !== e.pointerId) return;
  if (MU.climb) return;                     // on the stairs the stairs lead
  const dx = e.clientX - g.x, dy = e.clientY - g.y;
  g.x = e.clientX; g.y = e.clientY;
  g.moved += Math.hypot(dx, dy);
  if (g.moved < MU_TAP_SLOP) return;        // hold the view still for a tap
  MU.glide = null;                          // your hand outranks any stroll
  const z = MU.cam.zoom || 1;
  MU.cam.yaw -= dx * MU_DRAG_TURN / z;
  const f = dy * MU_DRAG_WALK / z;
  if (f) muMove(Math.sin(MU.cam.yaw) * f, -Math.cos(MU.cam.yaw) * f);
  muApply();
}
function muPointerUp(e) {
  MU.points.delete(e.pointerId);
  if (MU.points.size < 2) MU.pinch = null;
  const g = MU.drag;
  if (!g || g.id !== e.pointerId) return;
  MU.drag = null;
  if (g.moved > MU_TAP_SLOP) return;        // that was a walk, not a tap
  muTap(MU.gl ? MU.gl.pick(g.sx, g.sy) : null);
}

/* What a tap means — one tap, mouse or finger alike, as the renderer found
   it under the pointer. The floor marker takes you to the next room. A
   painting brings you to stand square before it, and a tap once you're
   standing there opens it. (A press that travels is a walk, never a tap, so
   dragging across a canvas doesn't march you anywhere.) */
function muTap(hit) {
  if (!hit || MU.climb) return;
  if (hit.kind === "target") { muTravel(hit.to); return; }
  // A stairway or paired extra door: stroll to its mouth; the walk-up
  // trigger in the frame loop carries you through.
  if (hit.kind === "portal") {
    const pts = MU.portalPts[hit.pi];
    const p2 = pts && pts[hit.end];
    if (!p2) return;
    const from = { x: MU.cam.x, z: MU.cam.z, yaw: MU.cam.yaw };
    let dy = Math.atan2(p2.dx - from.x, -(p2.dz - from.z)) - from.yaw;
    while (dy > Math.PI) dy -= 2 * Math.PI;
    while (dy < -Math.PI) dy += 2 * Math.PI;
    MU.portalCool = 0;                 // an invited crossing needs no cooldown
    // Aim just short of the opening — inside the walk-up trigger's reach.
    const gx = p2.dx + (p2.x - p2.dx) * 0.42;
    const gz = p2.dz + (p2.z - p2.dz) * 0.42;
    MU.glide = { from: from,
                 to: { x: gx, z: gz, yaw: from.yaw + dy }, t0: null,
                 dur: Math.max(500, Math.min(1600,
                   Math.hypot(gx - from.x, gz - from.z) * 1.8)) };
    muWake();
    return;
  }
  if (hit.kind !== "art") return;
  const art = MU.arts.find((a) => a.work.id === hit.id);
  if (!art) return;
  // Standing there already? Then this means "open it" — the same viewer a
  // gallery or collection opens, with this room as the walk, so ← → browse
  // the room's other pieces.
  if (muStandingBefore(art)) {
    const works = MU.roomWorks[art.ri] || [art.work];
    const i = works.findIndex((w) => w.id === art.work.id);
    openViewer(works, Math.max(0, i));
  } else {
    muGlideTo(art);
  }
}

function muTeardown() {
  if (!MU.active) return;
  MU.active = false;
  cancelAnimationFrame(MU.raf);
  MU.raf = 0;
  document.removeEventListener("keydown", muKeyDown, true);
  document.removeEventListener("keyup", muKeyUp, true);
  window.removeEventListener("blur", muBlur);
  window.removeEventListener("resize", muResize);
  document.body.classList.remove("mu-open");
  MU.token = (MU.token || 0) + 1;     // a renderer still loading arrives to nothing
  MU.climb = null;                    // leaving mid-flight leaves the stairs too
  MU.cam.lift = 0;
  MU.cam.pitch = 0;
  if (MU.gl) { MU.gl.dispose(); MU.gl = null; }
  MU.clip = MU.glide = MU.map = null;
  MU.keys = {};
  MU.drag = MU.pinch = null;
  MU.points.clear();
  MU.rooms = [];
  MU.arts = [];
  MU.targets = [];
  MU.portalPts = [];
  MU.fade = null;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  if (screen.orientation && screen.orientation.unlock) {
    try { screen.orientation.unlock(); } catch (err) { /* not locked */ }
  }
}

async function museumView() {
  setNav("museum");
  let museum;
  try { museum = (await api("/api/museum")).museum; }
  catch (e) { errbox(e); return; }
  const hasArt = museum.rooms.some((r) => r.works.length);
  const arrange = isOwner()
    ? '<a class="mu-arrange linkbtn" href="#/museum/arrange">Arrange</a>' : "";

  if (!hasArt) {
    app.innerHTML = page(
      '<div class="pagehead"><div><h1>The museum</h1></div></div>' +
      '<div class="emptybox">Nothing hangs here yet.' +
      (isOwner()
        ? " Open any painting in the fullscreen viewer and press <b>1</b> to hang " +
          "it (a higher number hangs it on that floor) — then " +
          '<a href="#/museum/arrange">arrange the rooms</a>.'
        : " The owner hasn’t hung the museum yet — come back soon.") +
      "</div>");
    return;
  }
  muOpenWalk(museum, { exit: "#/", arrange: arrange, map: true });
}

/* A collection as a walk: its works in their hang order, one room, the front
   door on the south wall — the museum's first room, standing alone. */
async function collectionWalkView(cid) {
  setNav("collections");
  let c;
  try { c = (await api("/api/collection/" + encodeURIComponent(cid))).collection; }
  catch (e) { errbox(e); return; }
  const back = "#/collection/" + encodeURIComponent(cid);
  if (!c.works.length) { location.hash = back; return; }
  const arrange = c.can_edit
    ? '<a class="mu-arrange linkbtn" href="' + back + '/walk/arrange">Arrange</a>' : "";
  muOpenWalk(
    { rooms: [{ works: c.works, walls: c.walls || {}, exit: null,
                layout: c.layout || "normal", name: c.title,
                color: c.color || "" }] },
    { exit: back, arrange: arrange, map: false });
}

/* Boot the walk over resolved rooms — the museum's, or a collection's one.
   `o.exit` is where ✕ and Escape land, `o.arrange` the top-bar link (or ""),
   and `o.map` whether the corner plan renders: one room has nothing to plot.
   The renderer is fetched on first use, so three.js and the museum's own
   modules cost nothing to anybody who never walks in. */
function muOpenWalk(museum, o) {
  const touch = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
  app.innerHTML =
    '<div id="museum" class="museum' + (touch ? " touch" : "") + '">' +
      '<div class="mu-clip" id="mu-clip"></div>' +
      '<div class="mu-hud">' +
        '<div class="mu-top">' +
          '<span class="eyebrow">' + esc(siteShort() || siteTitle()) + "</span>" +
          '<span class="mu-room" id="mu-room"></span>' +
          '<span class="mu-sp"></span>' + o.arrange +
          '<a class="mu-x" href="' + o.exit + '" aria-label="Leave the museum">✕</a>' +
        "</div>" +
        // No caption across the bottom: it sat over the floor markers, and the
        // placard on the opened painting already says all of it.
        '<div class="mu-hint">drag the room to walk · ↑ ↓ ← → · scroll to zoom · ' +
        "click a painting to approach, again to open</div>" +
        // The corner plan. Phones don't get one — the screen is for walking.
        (touch || !o.map ? "" : '<div class="mu-map" id="mu-map" aria-label="Museum plan"></div>') +
      "</div>" +
      '<div class="mu-rotate">⟳&nbsp; Turn your phone sideways — the museum is a landscape.</div>' +
      '<div class="mu-fade on" id="mu-fade" aria-hidden="true"></div>' +
      '<div class="mu-loading" id="mu-loading">Opening the museum…</div>' +
    "</div>";

  MU.clip = $("#mu-clip");
  MU.fade = $("#mu-fade");
  MU.portalCool = 0;
  MU.touch = touch;
  MU.exit = o.exit;
  MU.active = true;
  document.body.classList.add("mu-open");
  const token = MU.token = (MU.token || 0) + 1;

  // Capture phase, so the viewer-open gate above reads the viewer's state
  // before the viewer's own (bubble) handler acts on the same key.
  document.addEventListener("keydown", muKeyDown, true);
  document.addEventListener("keyup", muKeyUp, true);
  window.addEventListener("blur", muBlur);
  window.addEventListener("resize", muResize);
  const el = $("#museum");
  el.addEventListener("wheel", muWheel, { passive: false });
  // The scene, not the whole screen: the top bar's own buttons are never a
  // handful of wall. The clip captures each pointer, so a drag that runs off
  // the edge keeps walking.
  MU.clip.addEventListener("pointerdown", muPointerDown);
  MU.clip.addEventListener("pointermove", muPointerMove);
  MU.clip.addEventListener("pointerup", muPointerUp);
  MU.clip.addEventListener("pointercancel", muPointerUp);
  MU.clip.addEventListener("contextmenu", (ev) => ev.preventDefault());

  // Phones: take the whole screen and ask to lie down. Where fullscreen or the
  // lock isn't offered (iPhones), the fixed panel and the rotate veil stand in.
  if (touch && el.requestFullscreen) {
    el.requestFullscreen().then(() => {
      if (screen.orientation && screen.orientation.lock) {
        screen.orientation.lock("landscape").catch(() => {});
      }
    }).catch(() => {});
  }

  import("/static/museum3d/walk.js").then((mod) => {
    if (!MU.active || MU.token !== token) return;
    MU.gl = mod.createWalk(MU.clip, { touch: touch });
    muBuild(museum);
    MU.last = 0;
    MU.appl = null;
    muApply();
    // the veil lifts once the room you stand in has been built and lit
    MU.gl.ready((ok) => {
      if (!MU.active || MU.token !== token) return;
      if (!ok) {
        const ld = $("#mu-loading");
        if (ld) ld.textContent = "The museum couldn’t be built in this browser. Reload the page to try again.";
        return;
      }
      MU.appl = null;                // the first frame must draw, whatever the camera says
      muApply();
      MU.gl.render();
      const ld = $("#mu-loading");
      if (ld) ld.remove();
      MU.fade.classList.remove("on");
      MU.moveTs = performance.now();   // and the loop starts awake
      if (!MU.raf) MU.raf = requestAnimationFrame(muFrame);
    });
  }).catch((err) => {
    console.error(err);
    if (!MU.active || MU.token !== token) return;
    const ld = $("#mu-loading");
    if (ld) ld.textContent = "This browser can’t draw the museum: it needs WebGL, " +
      "which is switched off or unavailable here.";
  });
}

/* ============================== add / downloads ============================== */

let sourcesCache = null;

async function addView(prefill) {
  setNav("add");
  try {
    if (!sourcesCache) sourcesCache = (await api("/api/sources")).sources;
    const sources = sourcesCache;
    const options = sources.map((s) =>
      '<option value="' + esc(s.id) + '">' + esc(s.label) + (s.available ? "" : " (unavailable)") + "</option>"
    ).join("");
    app.innerHTML = page(
      '<div class="pagehead"><div><h1>Add an artist</h1>' +
      '<p class="sub" id="f-sub">Download every painting by an artist from a source ' +
      "into your library.</p></div></div>" +
      '<div class="addwrap">' +
      '<form class="dlform" id="dlform">' +
        "<label>Source</label><select id=\"f-source\">" + options + "</select>" +
        '<label id="f-query-label">Artist</label>' +
        '<input type="file" id="f-file" class="filepick" style="display:none">' +
        "<input id=\"f-query\" autocomplete=\"off\">" +
        '<div class="row2"><div><label>Max works <span style="text-transform:none">(optional)</span></label>' +
        '<input id="f-max" type="number" min="1" placeholder="all"></div>' +
        '<div id="f-px-wrap"><label>Max size, px <span style="text-transform:none">(optional)</span></label>' +
        '<input id="f-px" type="number" min="256" placeholder="native"></div></div>' +
        "<button id=\"f-go\">Start download</button>" +
        '<p class="hint" id="f-hint"></p><p class="warn" id="f-warn"></p>' +
        '<p class="formmsg" id="f-msg"></p>' +
        '<p class="addalt">Already have the picture? ' +
        '<button type="button" class="linkbtn" id="up-open">Add a painting from this device</button></p>' +
      "</form>" +
      '<div><div class="sechead" style="margin-bottom:16px"><h2>Downloads</h2></div>' +
      '<div id="jobs"></div></div></div>');

    const sel = $("#f-source"), hint = $("#f-hint"), warn = $("#f-warn"), q = $("#f-query");
    const file = $("#f-file");
    function syncSource() {
      const s = sources.find((x) => x.id === sel.value);
      hint.textContent = s.hint;
      warn.textContent = s.available ? "" : s.note;
      q.placeholder = s.placeholder;
      $("#f-px-wrap").style.display = s.supports_max_px ? "" : "none";
      $("#f-px").placeholder = s.max_px_default ? "default " + s.max_px_default : "native";
      // A source that takes a file gets the picker; the text field stays for a URL
      // or a path that really is on the server.
      $("#f-query-label").textContent = s.query_label || "Artist";
      $("#f-sub").textContent = s.accepts_file
        ? "Import a list of individual works — a museum's own export of a room, say — "
          + "rather than everything by one painter."
        : "Download every painting by an artist from a source into your library.";
      file.style.display = s.accepts_file ? "" : "none";
      file.accept = s.file_accept || "";
      if (!s.accepts_file) file.value = "";
    }
    sel.addEventListener("change", syncSource);
    syncSource();
    if (prefill) q.value = prefill;
    // Carries whatever artist this page was opened for, so arriving from a
    // painter's page doesn't make you type their name a second time.
    $("#up-open").addEventListener("click", () => uploadDialog(q.value.trim() || prefill || ""));

    $("#dlform").addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = $("#f-msg");
      msg.className = "formmsg";
      msg.textContent = "";
      const body = {
        source: sel.value,
        query: q.value.trim(),
        max_items: $("#f-max").value || null,
        max_px: $("#f-px").value || null,
      };
      try {
        $("#f-go").disabled = true;
        // Read the chosen file here rather than sending a path: the gallery may be
        // on another machine entirely, where that path means nothing.
        const f = file.files && file.files[0];
        if (f) {
          body.csv_text = await f.text();
          body.query = f.name;
        }
        await api("/api/downloads", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        msg.className = "formmsg ok";
        msg.textContent = "Queued. Progress appears on the right.";
        q.value = "";
        file.value = "";
        refreshJobs();
      } catch (err) {
        msg.className = "formmsg err";
        msg.textContent = err.message;
      } finally {
        $("#f-go").disabled = false;
      }
    });

    refreshJobs();  // starts polling itself only while a download is active
  } catch (e) { errbox(e); }
}

function srcLabel(id) {
  const s = (sourcesCache || []).find((x) => x.id === id);
  return s ? s.label : id;
}

async function refreshJobs() {
  const box = $("#jobs");
  if (!box) { stopPolling(); return; }
  let jobs;
  try { jobs = (await api("/api/downloads?tail=14")).jobs; } catch (e) { return; }
  if (!jobs.length) {
    box.innerHTML = '<div class="emptybox">No downloads yet.</div>';
    stopPolling();
    return;
  }
  const anyActive = jobs.some((j) => j.status === "running" || j.status === "queued");
  box.innerHTML = jobs.map((j) => {
    const counts = "matched " + j.found + " · saved " + j.saved +
      " · already had " + j.skipped + " · failed " + j.failed;
    const active = j.status === "running" || j.status === "queued";
    const artists = (j.artists || []).length
      ? '<div class="job-artists">' + (j.artists.length > 1 ? "Artists: " : "Artist: ") +
        j.artists.map((a) =>
          '<a class="alink" href="#/artist/' + encodeURIComponent(a) + '">' + esc(a) + "</a>").join(", ") +
        "</div>"
      : "";
    return (
      '<div class="job"><div class="head">' +
        '<span class="q">' + esc(j.query) + "</span>" +
        '<span class="src">' + esc(srcLabel(j.source)) + "</span>" +
        '<span class="badge ' + j.status + '">' + j.status + "</span></div>" +
        '<div class="counts">' + counts + (j.message ? " · " + esc(j.message) : "") + "</div>" +
        artists +
        "<pre>" + esc((j.log || []).join("\n")) + "</pre>" +
        (active ? '<button class="cancel" data-id="' + j.id + '">Cancel</button>' : "") +
      "</div>"
    );
  }).join("");
  // Auto-scroll logs to the newest line only while work is ongoing; once a job is
  // finished the list stops refreshing, so the user can scroll up freely.
  if (anyActive) box.querySelectorAll("pre").forEach((p) => { p.scrollTop = p.scrollHeight; });
  box.querySelectorAll(".cancel").forEach((b) => {
    b.addEventListener("click", () =>
      api("/api/downloads/" + b.dataset.id + "/cancel", { method: "POST" }).then(refreshJobs));
  });
  if (anyActive) ensurePolling(); else stopPolling();
}

/* ============================== settings ============================== */

let fieldKeys = ["title", "artist", "date", "year", "medium", "style", "image", "id"];

function fmtBytes(n) {
  if (n == null) return "—";
  n = Number(n);
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i === 0 || n >= 100 ? Math.round(n) : n.toFixed(1)) + " " + u[i];
}

/* Settings page header: title on the left, app version + library totals on the
   right, the version aligned with the "Settings" heading. */
function settingsHeadHtml(s) {
  s = s || {};
  const a = s.artists || 0, im = s.images || 0;
  const stats = [
    a + (a === 1 ? " artist" : " artists"),
    im + (im === 1 ? " image" : " images"),
    fmtBytes(s.images_bytes || 0) + " of images",
    s.disk_free != null ? fmtBytes(s.disk_free) + " free" : "",
  ].filter(Boolean);
  // The build id is how you tell one site's code from another's: compare this
  // number here and on the public server. Absent on a checkout never pushed.
  const build = s.build != null
    ? ' <span class="app-build" title="Build ' + esc(String(s.build)) +
      " — compare this with the other site to see if it has pulled the latest code" +
      '">build ' + esc(String(s.build)) + "</span>"
    : "";
  return '<div class="pagehead settings-head"><h1>Settings</h1>' +
    '<div class="settings-meta"><div class="app-version">v' + esc(s.version || "?") +
    build + "</div>" +
    '<div class="app-stats">' + stats.map((r) => "<span>" + esc(r) + "</span>").join("") +
    "</div></div></div>";
}

/* ---------- bulk metadata paste ---------- */

/* The empty shapes "Copy empty JSON" hands out. One record each; the keys are
   exactly the CSV exports' columns, so the round trip is export, fill, paste. */
const BULK_TPL = {
  artists: [{ name: "", born: "", died: "", birthplace: "", nationality: "",
              movements: [], description: "", wikidata_id: "", wikipedia_url: "" }],
  works: [{ artist: "", title: "", date: "", medium: "", height_cm: "",
            length_cm: "", style: "", genre: "", school: "", description: "" }],
};

async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; }
  catch (e) {
    // No clipboard permission (plain-http LAN, older browser): the hidden-
    // textarea route asks nobody.
    const ta = document.createElement("textarea");
    ta.value = t;
    ta.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (e2) { /* stays false */ }
    ta.remove();
    return ok;
  }
}

function downloadText(filename, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = filename;
  document.body.appendChild(a);          // Firefox won't click a detached anchor
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/* Fetch an export and hand it to the browser as a dated file. Raw text on
   purpose: the server pretty-prints, and re-encoding it here would flatten the
   very formatting that makes the file editable. Returns how many records went. */
async function exportMeta(kind, filter, label) {
  const r = await fetch("/api/metadata/export", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(Object.assign({ kind }, filter || {})),
  });
  if (!r.ok) {
    let msg = "Export failed.";
    try { msg = (await r.json()).error || msg; } catch (e) { /* html error page */ }
    throw new Error(msg);
  }
  const text = await r.text();
  const stamp = new Date().toISOString().slice(0, 10);
  downloadText("gallery-" + (label || kind) + "-" + stamp + ".json", text);
  return JSON.parse(text).length;
}

function bulkBoxHtml(kind, title, help) {
  return (
    '<div class="bulkbox" data-kind="' + kind + '">' +
    '<div class="bulkhead"><p class="aside-label">' + esc(title) + "</p>" +
    '<span class="bulkacts">' +
    '<button type="button" class="linkbtn" data-export="' + kind + '">Export all</button>' +
    '<button type="button" class="linkbtn" data-tpl="' + kind + '">Copy empty JSON</button>' +
    "</span></div>" +
    '<p class="tiny">' + help + "</p>" +
    '<input type="file" class="filepick" accept=".json,application/json" data-file="' + kind + '"' +
    ' title="Load a JSON file — an edited export, or anything in the same shape">' +
    '<textarea rows="9" spellcheck="false" placeholder="[ { …, … } ] — paste records here, or load a file above"></textarea>' +
    '<div class="bf-actions"><button type="button" class="toolbtn" data-preview="' + kind + '">' +
    "Preview changes</button>" +
    '<span class="formmsg" data-msg></span></div>' +
    '<div class="bulkout" data-out hidden></div></div>'
  );
}

function bulkPanelHtml() {
  return setSec("bulk", "Import & export",
    "The round trip for metadata: <b>Export all</b> writes every record to a " +
    "human-readable JSON file; edit it anywhere, then load or paste it back. " +
    "Everything is matched against the museum first so you see what would change " +
    "before anything does. Empty fields never blank a stored value, unknown names " +
    "are reported, never created — and re-importing an untouched export changes " +
    "nothing at all.",
    bulkBoxHtml("artists", "Artists",
      "One record per painter, matched by <code>name</code> (accents and case " +
      "forgiven). Fields: born, died, birthplace, nationality, movements " +
      "(list or “a; b” — the first is the one the map clusters on), description, " +
      "wikidata_id, wikipedia_url.") +
    bulkBoxHtml("works", "Artworks",
      "One record per painting, matched by its exported <code>id</code> — the one " +
      "name that tells two same-titled paintings apart — or by <code>artist</code> " +
      "+ <code>title</code> when a record has no id. Those keys are never changed " +
      "here (renames move files; do them in the placard editor), and the source " +
      "columns ride along for reference only. Fields: date, medium, " +
      "height_cm, length_cm, style, genre, school, description. Without an id, a " +
      "painting the museum holds twice is brought up to the record on both copies.") +
    walkExportBoxHtml());
}

/* One-way, unlike the two boxes above: the hang is arranged in Walk the Museum,
   not pasted back — so this box exports and stops there. */
function walkExportBoxHtml() {
  return (
    '<div class="bulkbox bulkbox-export">' +
    '<div class="bulkhead"><p class="aside-label">Museum walk</p>' +
    '<span class="bulkacts">' +
    '<button type="button" class="linkbtn" id="export-walk">Export walk</button>' +
    '<span class="formmsg" data-walkmsg></span>' +
    "</span></div>" +
    '<p class="tiny">Every work hung in <b>Walk the Museum</b>, written out in walk ' +
    "order — each tagged with its floor, room number, room name and the wall it " +
    "hangs on, with a rooms index up top. A read-only snapshot for reference or " +
    "safekeeping; there's no load back, since the hang is arranged in the walk itself." +
    "</p></div>"
  );
}

function one0(kind) { return kind === "artists" ? "artist" : "work"; }

function bulkSummaryHtml(kind, r) {
  const n = (v, w) => v + " " + (v === 1 ? w : w + "s");
  const fields = Object.entries(r.fields || {}).sort((a, b) => b[1] - a[1])
    .map(([f, c]) => esc(f) + " " + c).join(", ");
  const bits = [n(r.total, "record")];
  if (r.folded) bits.push(r.folded + " duplicate " + (r.folded === 1 ? "row" : "rows") + " folded");
  if (r.invalid) bits.push(r.invalid + " unusable");
  bits.push(r.changed
    ? "<b>" + n(r.changed, one0(kind)) + " will change</b>" +
      (kind === "works" && r.touched > r.changed ? " (" + r.touched + " copies)" : "")
    : "<b>nothing to change</b>");
  if (r.unchanged) bits.push(r.unchanged + " already match");
  if (r.unknown.length) bits.push('<span class="bulk-unknown">' +
    n(r.unknown.length + r.unknown_more, "unknown name") + "</span>");
  let html = '<div class="bulk-sum">' + bits.join(" · ") + "</div>";
  if (fields) html += '<p class="tiny">Fields touched: ' + fields + "</p>";
  if (r.unknown.length) {
    html += '<p class="tiny bulk-unknown">Not in the museum: ' +
      r.unknown.map(esc).join(" · ") +
      (r.unknown_more ? " · …and " + r.unknown_more + " more" : "") + "</p>";
  }
  html += r.details.map((d) =>
    '<div class="bulkrow"><b>' + esc(d.label) + "</b>" +
    (d.copies > 1 ? " ×" + d.copies + " copies" : "") + " · " +
    Object.entries(d.changes).map(([f, ch]) =>
      esc(f) + ": " + esc(ch[0]) + " → " + esc(ch[1])).join(" · ") +
    "</div>").join("");
  if (r.details_more) html += '<p class="tiny">…and ' + r.details_more + " more.</p>";
  return html;
}

/* The museum-walk export: a plain GET the server hands back as an attachment.
   Downloaded raw so the server's pretty-printing survives, dated like the metadata
   exports beside it. */
function wireWalkExport() {
  const btn = document.getElementById("export-walk");
  if (!btn) return;
  const msg = btn.parentNode.querySelector("[data-walkmsg]");
  btn.addEventListener("click", async () => {
    msg.className = "formmsg";
    msg.textContent = "Exporting…";
    try {
      const r = await fetch("/api/museum/export");
      if (!r.ok) {
        let m = "Export failed.";
        try { m = (await r.json()).error || m; } catch (e) { /* html error page */ }
        throw new Error(m);
      }
      const text = await r.text();
      const stamp = new Date().toISOString().slice(0, 10);
      downloadText("museum-walk-" + stamp + ".json", text);
      msg.textContent = "";
      const n = JSON.parse(text).work_count;
      toast(n ? "Exported " + n + " " + (n === 1 ? "work" : "works") + "."
              : "The museum is empty — nothing hung yet.");
    } catch (e) { msg.className = "formmsg err"; msg.textContent = e.message; }
  });
}

function wireBulkMeta() {
  wireWalkExport();
  document.querySelectorAll(".bulkbox").forEach((box) => {
    const kind = box.dataset.kind;
    const ta = box.querySelector("textarea");
    if (!ta) return;   // export-only boxes (the museum walk) have no round-trip controls
    const msg = box.querySelector("[data-msg]");
    const out = box.querySelector("[data-out]");
    const btn = box.querySelector("[data-preview]");

    box.querySelector("[data-tpl]").addEventListener("click", async () => {
      const tpl = JSON.stringify(BULK_TPL[kind], null, 1);
      if (await copyText(tpl)) {
        toast("Empty JSON copied.");
      } else {
        // Couldn't reach the clipboard at all: hand the template over anyway.
        if (!ta.value.trim()) ta.value = tpl;
        toast("Clipboard blocked — dropped the template into the box instead.");
      }
    });

    box.querySelector("[data-export]").addEventListener("click", async () => {
      msg.className = "formmsg";
      msg.textContent = "Exporting…";
      try {
        const n = await exportMeta(kind, null, kind === "works" ? "artworks" : kind);
        msg.textContent = "";
        toast("Exported " + n + " " + (n === 1 ? one0(kind) : one0(kind) + "s") + ".");
      } catch (e) { msg.className = "formmsg err"; msg.textContent = e.message; }
    });

    /* A chosen file lands in the box and goes straight to the diff — reading the
       numbers is the point of the trip, but writing anything stays behind the
       same Apply click a paste gets. */
    const file = box.querySelector("[data-file]");
    file.addEventListener("change", () => {
      const f = file.files && file.files[0];
      if (!f) return;
      const rd = new FileReader();
      rd.onload = () => {
        ta.value = rd.result;
        out.hidden = true;
        out.innerHTML = "";
        file.value = "";        // re-choosing the same file later must still fire
        run(false);
      };
      rd.readAsText(f);
    });

    // A preview describes the paste it ran on; edit the paste and it's fiction.
    ta.addEventListener("input", () => { out.hidden = true; out.innerHTML = ""; });

    const run = async (apply) => {
      msg.className = "formmsg";
      msg.textContent = apply ? "Applying…" : "Comparing…";
      btn.disabled = true;
      try {
        const r = await api("/api/metadata/bulk", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind, text: ta.value, apply }),
        });
        msg.textContent = "";
        out.hidden = false;
        if (apply) {
          const done = r.applied + " " + (r.applied === 1 ? one0(kind) : one0(kind) + "s");
          const unk = r.unknown.length + r.unknown_more;
          out.innerHTML = '<div class="bulk-sum">Updated <b>' + done + "</b>." +
            (unk ? ' <span class="bulk-unknown">' + unk + " unknown name" +
                   (unk === 1 ? " was" : "s were") + " left alone.</span>" : "") + "</div>";
          toast("Updated " + done + ".");
        } else {
          const target = kind === "works" ? r.touched : r.changed;
          out.innerHTML = bulkSummaryHtml(kind, r) +
            (r.changed
              ? '<div class="bf-actions" style="margin-top:14px">' +
                '<button type="button" class="cta-btn" data-apply>Apply — update ' +
                target + " " + one0(kind) + (target === 1 ? "" : "s") + "</button>" +
                '<span class="tiny">Re-checked against the museum when you apply.</span></div>'
              : "");
          const ap = out.querySelector("[data-apply]");
          if (ap) ap.addEventListener("click", () => run(true));
        }
      } catch (e) {
        msg.className = "formmsg err";
        msg.textContent = e.message;
        out.hidden = true;
      } finally {
        btn.disabled = false;
      }
    };

    btn.addEventListener("click", () => {
      if (!ta.value.trim()) { msg.className = "formmsg err";
        msg.textContent = "Paste a JSON list first — Copy empty JSON gives the shape."; return; }
      run(false);
    });
  });
}

/* Settings is a tabbed page: one section shown at a time, chosen by the tab bar.
   The active tab lives in the hash (#/settings/<id>) so it deep-links and survives
   an in-place re-render, but switching tabs doesn't re-route — it toggles panels and
   rewrites the hash with replaceState, which fires no hashchange. Only lists the
   sections this box actually has (the public server has no downloads or AI). */
function setTabsHtml(sections) {
  return '<nav class="settabs" role="tablist">' + sections.map(([id, label]) =>
    '<button type="button" class="settab" role="tab" data-sec="' + esc(id) + '">' +
    esc(label) + "</button>").join("") + "</nav>";
}

function currentSettingsTab() {
  const raw = (location.hash.slice(1) || "/").split("?")[0];
  const segs = raw.split("/").filter(Boolean).map(decodeURIComponent);
  return segs[0] === "settings" ? (segs[1] || "") : "";
}

/* Reveal one tab's panel and light its tab; an unknown or blank id falls back to
   the first tab. Returns the id actually shown. */
function showSettingsTab(id) {
  const tabs = Array.from(document.querySelectorAll(".settab"));
  if (!tabs.length) return "";
  const ids = tabs.map((t) => t.dataset.sec);
  if (ids.indexOf(id) < 0) id = ids[0];
  tabs.forEach((t) => t.classList.toggle("active", t.dataset.sec === id));
  document.querySelectorAll(".setsec").forEach((s) =>
    s.classList.toggle("active", s.id === "set-" + id));
  return id;
}

function wireSetTabs(active) {
  const shown = showSettingsTab(active || currentSettingsTab());
  document.querySelectorAll(".settab").forEach((t) => {
    t.addEventListener("click", () => {
      showSettingsTab(t.dataset.sec);
      window.scrollTo(0, 0);
      history.replaceState(null, "", "#/settings/" + t.dataset.sec);
    });
  });
  // Keep the hash in step with what's shown (e.g. arrived at a bare #/settings).
  if (shown) history.replaceState(null, "", "#/settings/" + shown);
}

/* Every settings section wears the same head: serif title, one line of sans
   explaining it, hairline rule. */
function setSec(id, title, note, body) {
  return '<section class="setsec" id="set-' + id + '"><div class="sechead"><h2>' + esc(title) +
    "</h2>" + (note ? '<p class="note">' + note + "</p>" : "") + "</div>" + body + "</section>";
}

async function settingsView(tab) {
  setNav("settings");
  if (isPublic()) return settingsPublicView(tab);
  try {
    const [srcData, usersData, builtinData, aiData, statsData, pubData, feat] = await Promise.all([
      api("/api/custom_sources"),
      api("/api/users"),
      api("/api/sources/builtin"),
      api("/api/ai/config"),
      api("/api/stats"),
      api("/api/publish/status").catch(() => null),
      api("/api/featured").catch(() => null),
    ]);
    if (srcData.field_keys) fieldKeys = srcData.field_keys;
    const presets = srcData.presets || [];
    app.innerHTML = page(
      settingsHeadHtml(statsData) +
      setTabsHtml([["display", "Display"], ["people", "People"], ["public", "Public server"],
                  ["bulk", "Import / export"], ["ai", "Auto-fill"],
                  ["builtin", "Built-in sources"], ["sources", "Download sources"]]) +
      displayPanelHtml(feat) +
      usersPanelHtml() +
      publishPanelHtml(pubData) +
      bulkPanelHtml() +
      aiPanelHtml(aiData) +
      builtinSourcesHtml(builtinData.sources || []) +
      setSec("sources", "Download sources",
        "Add JSON-API museum sources to scan for works. The built-in sources " +
        "(Google Arts &amp; Culture, The Met, Art Institute of Chicago, Cleveland) are always available.",
        '<div class="setwrap">' +
        '<div id="srccol"><p class="aside-label" style="margin-bottom:10px">Your custom sources</p>' +
        '<div id="srclist"></div></div>' +
        "<div>" + sourceFormHtml(presets) + "</div></div>"));
    renderUsers(usersData.users);
    wireAddUser();
    wireInvites();
    wireDisplayPanel();
    wireAiPanel(aiData);
    renderSourceList(srcData.sources || []);
    wireSourceForm(presets);
    wireBuiltinSources();
    wirePublishPanel();
    wireBulkMeta();
    wireSetTabs(tab);
  } catch (e) { errbox(e); }
}

/* Settings on the public snapshot: no authoring/download/AI panels (those routes
   are refused there). Just the header, a Pull button, Display, and People. */
async function settingsPublicView(tab) {
  try {
    const [usersData, statsData, pubData, feat] = await Promise.all([
      api("/api/users"),
      api("/api/stats"),
      api("/api/publish/status").catch(() => null),
      api("/api/featured").catch(() => null),
    ]);
    app.innerHTML = page(
      settingsHeadHtml(statsData) +
      setTabsHtml([["pull", "Pull artwork"], ["display", "Display"], ["people", "People"]]) +
      pullPanelHtml(pubData) +
      displayPanelHtml(feat) +
      usersPanelHtml());
    renderUsers(usersData.users);
    wireAddUser();
    wireInvites();
    wireDisplayPanel();
    wirePullPanel();
    wireSetTabs(tab);
  } catch (e) { errbox(e); }
}

/* ---------- publish / pull (public snapshot) ---------- */

function repoPill(st) {
  if (!st) return '<span class="repo-pill bad">status unavailable</span>';
  if (st.is_git) return '<span class="repo-pill ok">repo connected</span>';
  if (st.exists) return '<span class="repo-pill bad">folder isn’t a git repo</span>';
  return '<span class="repo-pill bad">repo not found</span>';
}

// Private box: shows where the content repo is, lets the owner set its path, and
// exports everything added since the last export in one go.
function publishPanelHtml(st) {
  const pinned = st && st.env_pinned;
  const path = st ? st.path : "";
  const remote = st && st.remote ? st.remote : "—";
  const worksN = st && st.works != null ? st.works : "—";
  const newN = st && st.new_count != null ? st.new_count : null;
  const plaN = st && st.placard_changes != null ? st.placard_changes : null;
  const bioN = st && st.bio_changes != null ? st.bio_changes : null;
  const colN = st && st.collection_changes != null ? st.collection_changes : null;
  const lnkN = st && st.link_changes != null ? st.link_changes : null;
  const thrN = st && st.thread_changes != null ? st.thread_changes : null;
  const musN = st && st.museum_changes != null ? st.museum_changes : null;
  const retN = st && st.retire_count != null ? st.retire_count : null;
  const heldN = (st && st.threads_held) || 0;
  const last = st && st.last_export;
  const lastTxt = last
    ? "Last export: " + last.at + " · " + last.count + " work(s)."
    : "No exports yet.";
  // Every separate reason to export: a new painting, a placard you've corrected
  // since publishing it, a rewritten bio, a collection you've re-hung, a link or a
  // thread you've written. Any one of them stands alone.
  const n = (v, one, many) => v + " " + (v === 1 ? one : many);
  const pend = [];
  if (newN) pend.push(n(newN, "new work", "new works"));
  if (plaN) pend.push(n(plaN, "fixed placard", "fixed placards"));
  if (bioN) pend.push(n(bioN, "changed bio", "changed bios"));
  if (colN) pend.push(n(colN, "changed collection", "changed collections"));
  if (lnkN) pend.push(n(lnkN, "changed link", "changed links"));
  if (thrN) pend.push(n(thrN, "changed thread", "changed threads"));
  if (musN) pend.push("the re-hung museum");
  // Works deleted here after being published: the next push retires them from
  // the repo, and the public box takes them down on its next pull.
  if (retN) pend.push(n(retN, "deleted work to retire", "deleted works to retire"));
  const known = [newN, plaN, bioN, colN, lnkN, thrN, musN].every((v) => v != null);
  // A thread travels whole or not at all, so one naming an unpublished painter has
  // nothing to push — say so, or its absence over there looks like a fault.
  const heldTxt = heldN
    ? " " + n(heldN, "thread is", "threads are") + " waiting on painters you " +
      "haven't published yet."
    : "";
  const nothing = known && !pend.length;
  const newTxt = !known ? ""
    : (nothing ? "Nothing pending. " : "Waiting to go: " + pend.join(", ") + ". ");
  return setSec("public", "Public server",
    "Everything your gallery has that the public site doesn't — new paintings, " +
    "placards you've corrected since publishing them, rewritten artist bios, your " +
    "collections, the museum walk as you've hung it, and the connections you've " +
    "written by hand — goes over in one " +
    "push. <b>Push to public</b> on an artist page sends just the works you select, " +
    "and is the way to send a better image of a painting that's already up. " +
    repoPill(st),
    '<div class="publishpanel">' +
    '<div class="exportbox"><div class="bf-actions">' +
    '<button type="button" class="cta-btn" id="export-new"' + (nothing ? " disabled" : "") + ">" +
    "Export everything pending" + (pend.length ? " (" + pend.join(" · ") + ")" : "") +
    "</button>" +
    '<span class="formmsg" id="export-msg"></span></div>' +
    '<p class="tiny">' + esc(newTxt) + esc(lastTxt) + esc(heldTxt) +
    " A large first export can take a few minutes.</p></div>" +
    '<form class="dlform repoform" id="repoform">' +
    "<label>Content repo folder</label>" +
    '<input id="repo-path" value="' + esc(path) + '"' + (pinned ? " disabled" : "") +
    ' placeholder="/path/to/gallery-content">' +
    (pinned
      ? '<p class="tiny">Set by the <code>GALLERY_PUBLISH_REPO</code> environment variable.</p>'
      : '<button type="submit" class="toolbtn">Save path</button>') +
    '<p class="tiny">Remote: <code>' + esc(remote) + "</code> · " + esc(String(worksN)) +
    " work(s) published</p>" +
    '<p class="formmsg" id="repo-msg"></p></form></div>');
}

function wirePublishPanel() {
  const ex = $("#export-new");
  if (ex) ex.addEventListener("click", async () => {
    const msg = $("#export-msg"); msg.className = "formmsg";
    const orig = ex.textContent;
    ex.disabled = true; ex.textContent = "Exporting…";
    msg.textContent = "Rendering and pushing — this can take a while.";
    try {
      const r = await api("/api/publish/new", { method: "POST" });
      toast(r.message || ("Exported " + r.published + " work(s)."));
      settingsView();                       // re-render with fresh counts
    } catch (e) {
      msg.className = "formmsg err"; msg.textContent = e.message;
      ex.disabled = false; ex.textContent = orig;
    }
  });
  const form = $("#repoform");
  if (!form) return;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#repo-msg"); msg.className = "formmsg";
    try {
      const st = await api("/api/publish/config", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repo_path: $("#repo-path").value }),
      });
      msg.className = "formmsg ok";
      msg.textContent = st.is_git ? "Saved — repo connected." :
        "Saved, but that folder isn’t a git repo yet. Clone your content repo there.";
    } catch (err) { msg.className = "formmsg err"; msg.textContent = err.message; }
  });
}

// Public box: pull the latest published works, bios, collections and connections.
function pullPanelHtml(st) {
  const holds = [];
  const has = (k, one, many) => {
    if (st && st[k] != null) holds.push(st[k] + " " + (st[k] === 1 ? one : many));
  };
  has("works", "work", "works");
  has("artists", "bio", "bios");
  has("collections", "collection", "collections");
  has("links", "link", "links");
  has("threads", "thread", "threads");
  has("museum", "museum hang", "museum hangs");
  return setSec("pull", "Pull new artwork",
    "Fetch the latest works, artist bios, collections, connections and the museum " +
    "walk your local gallery pushed, and import them here. " + repoPill(st) +
    (holds.length ? " · " + holds.join(" · ") + " in the repo" : ""),
    '<div class="pullpanel"><div class="bf-actions">' +
    '<button type="button" class="cta-btn" id="pull-btn">Pull new artwork</button>' +
    '<span class="formmsg" id="pull-msg"></span></div></div>');
}

function wirePullPanel() {
  const btn = $("#pull-btn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const msg = $("#pull-msg"); msg.className = "formmsg";
    btn.disabled = true; const orig = btn.textContent; btn.textContent = "Pulling…";
    try {
      const r = await api("/api/pull", { method: "POST" });
      const KINDS = [["bios", "bio", "bios"], ["collections", "collection", "collections"],
                     ["links", "link", "links"], ["threads", "thread", "threads"]];
      const lines = ["Works: added " + r.added + ", updated " + r.updated +
                     (r.removed ? ", removed " + r.removed : "") + ", " +
                     r.unchanged + " unchanged."];
      const touched = [];
      KINDS.forEach(([k, one, many]) => {
        const v = r[k] || { added: 0, updated: 0 };
        const n = (v.added || 0) + (v.updated || 0);
        lines.push(many[0].toUpperCase() + many.slice(1) + ": added " + (v.added || 0) +
                   ", updated " + (v.updated || 0) +
                   (v.removed ? ", removed " + v.removed : "") + ".");
        if (n) touched.push(n + " " + (n === 1 ? one : many));
      });
      if (r.museum && r.museum.imported) {
        lines.push("Museum: " + r.museum.rooms + " room(s), " +
                   r.museum.hung + " hung.");
        touched.push("the museum walk");
      }
      msg.className = "formmsg ok";
      msg.textContent = lines.join(" ");
      toast("Pull complete: +" + r.added + " new, " + r.updated + " updated" +
            (r.removed ? ", " + r.removed + " removed" : "") +
            (touched.length ? ", " + touched.join(", ") : "") + ".");
    } catch (e) { msg.className = "formmsg err"; msg.textContent = e.message; }
    finally { btn.disabled = false; btn.textContent = orig; }
  });
}

/* ---------- Auto-fill (AI) configuration ---------- */

function aiKeyStateHtml(cfg) {
  if (!cfg.has_key) return "No key set yet.";
  return "A key is set" + (cfg.key_hint ? " (" + esc(cfg.key_hint) + ")" : "") +
    (cfg.key_from_env ? ", from the environment" : "") + ".";
}

// The three editable prompts: [key, heading, one-line note on when it's sent].
const AI_PROMPT_KINDS = [
  ["work", "Single work", "Sent for one painting — the placard editor's Auto fill button."],
  ["batch", "Multiple works", "Sent when you fill several of one artist's works in one go."],
  ["artist", "Artist", "Sent to research one painter for their biography."],
];

function aiPromptBoxHtml(cfg, kind, title, note) {
  const cur = (cfg.prompts && cfg.prompts[kind]) || "";
  const tech = (cfg.technical && cfg.technical[kind]) || "";
  const edited = cfg.prompts_customized && cfg.prompts_customized[kind];
  return '<div class="promptbox" data-kind="' + kind + '">' +
    '<div class="prompthead"><label for="ai-prompt-' + kind + '">' + esc(title) +
    (edited ? ' <span class="promptcustom">edited</span>' : "") + "</label>" +
    '<button type="button" class="linkbtn" data-reset-prompt="' + kind + '">Reset to default</button></div>' +
    '<p class="promptnote">' + esc(note) + "</p>" +
    '<textarea id="ai-prompt-' + kind + '" rows="8" spellcheck="false">' + esc(cur) + "</textarea>" +
    '<details class="prompttech"><summary>Always appended automatically (not editable)</summary>' +
    "<p>" + esc(tech) + "</p></details></div>";
}

function aiPanelHtml(cfg) {
  const opts = (cfg.known_models || []).map((mm) => '<option value="' + esc(mm) + '">').join("");
  const envEp = cfg.endpoint_from_env;
  const prompts = AI_PROMPT_KINDS.map(([k, t, n]) => aiPromptBoxHtml(cfg, k, t, n)).join("");
  return setSec("ai", "Auto-fill",
    "The placard editor's <b>Auto fill</b> button researches a painting and fills in " +
    "its details through an OpenAI-compatible chat API. Everything the call uses — where " +
    "it goes, which model, how long to wait, and the wording of the prompts — is set here. " +
    "The description is still required to come from a primary source, not Wikipedia.",
    '<div class="aiwrap">' +
    // ---------- API configuration ----------
    '<form class="dlform aiform" id="aiform">' +
    '<p class="aside-label" style="margin-bottom:6px">API configuration</p>' +
    "<label>Endpoint</label>" +
    '<input id="ai-endpoint" type="text" autocomplete="off" spellcheck="false" value="' +
    esc(cfg.endpoint || "") + '" placeholder="' + esc(cfg.default_endpoint || "") + '"' +
    (envEp ? " disabled" : "") + ">" +
    (envEp
      ? '<p class="tiny">Set by the <code>GALLERY_AI_ENDPOINT</code> environment variable.</p>'
      : '<p class="tiny">The chat-completions URL. Leave blank for the default.</p>') +
    "<label>Model</label>" +
    '<input id="ai-model" list="ai-models" autocomplete="off" placeholder="' + esc(cfg.default_model || "arya") + '">' +
    '<datalist id="ai-models">' + opts + "</datalist>" +
    "<label>Model suggestions</label>" +
    '<textarea id="ai-known" rows="4" spellcheck="false" placeholder="' +
    esc((cfg.default_known_models || []).join("\n")) + '">' +
    esc((cfg.known_models || []).join("\n")) + "</textarea>" +
    '<p class="tiny">One model id per line — these only fill the Model dropdown above; ' +
    "you can still type any id. Leave blank to restore the defaults.</p>" +
    "<label>Request timeout (seconds)</label>" +
    '<input id="ai-timeout" type="number" min="5" max="600" value="' + esc(String(cfg.timeout || "")) +
    '" placeholder="' + esc(String(cfg.default_timeout || 90)) + '">' +
    '<p class="tiny">How long to wait for a reply. A batch of works scales up from this.</p>' +
    "<label>API key</label>" +
    '<input id="ai-key" type="password" autocomplete="off" placeholder="' +
    (cfg.has_key ? "leave blank to keep current" : "paste your API key") + '">' +
    '<p class="tiny aikeystate">' + aiKeyStateHtml(cfg) + "</p>" +
    '<button type="submit" class="cta-btn">Save API settings</button>' +
    '<p class="formmsg" id="ai-msg"></p></form>' +
    // ---------- Prompts ----------
    '<div class="aiprompts" id="aiprompts">' +
    '<p class="aside-label" style="margin-bottom:8px">Research prompts</p>' +
    '<p class="optnote" style="margin-bottom:18px">The instructions the model is given. ' +
    "You edit only the research guidance — who it is, which sources to trust, what to leave " +
    "blank. The JSON format each call needs is fixed and appended automatically (shown under " +
    "each box), so a reworded prompt can't break the result. Empty a box and Save to restore " +
    "its default.</p>" +
    prompts +
    '<div class="bf-actions"><button type="button" class="cta-btn" id="ai-prompts-save">Save prompts</button>' +
    '<span class="formmsg" id="ai-prompts-msg"></span></div>' +
    "</div></div>");
}

function markPromptEdited(kind, edited) {
  const box = document.querySelector('.promptbox[data-kind="' + kind + '"]');
  if (!box) return;
  const tag = box.querySelector(".promptcustom");
  if (edited && !tag) {
    const lbl = box.querySelector("label");
    if (lbl) lbl.insertAdjacentHTML("beforeend", ' <span class="promptcustom">edited</span>');
  } else if (!edited && tag) {
    tag.remove();
  }
}

function wireAiPanel(cfg) {
  const model = $("#ai-model");
  if (model) model.value = cfg.model || "";

  // ---------- API configuration ----------
  const form = $("#aiform");
  if (form) form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#ai-msg"); msg.className = "formmsg";
    const body = {
      model: $("#ai-model").value,
      known_models: $("#ai-known").value,
      timeout: $("#ai-timeout").value,
    };
    const ep = $("#ai-endpoint");
    if (ep && !ep.disabled) body.endpoint = ep.value;   // env-pinned → leave the file alone
    const key = $("#ai-key").value.trim();
    if (key) body.api_key = key;
    try {
      const r = await api("/api/ai/config", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      cfg = r;
      $("#ai-key").value = "";
      $("#ai-key").placeholder = r.has_key ? "leave blank to keep current" : "paste your API key";
      const st = $(".aikeystate"); if (st) st.innerHTML = aiKeyStateHtml(r);
      // Reflect any server-side normalisation (timeout clamped, model list cleaned).
      if ($("#ai-timeout")) $("#ai-timeout").value = r.timeout;
      if ($("#ai-known")) $("#ai-known").value = (r.known_models || []).join("\n");
      if (ep && !ep.disabled) ep.value = r.endpoint || "";
      msg.className = "formmsg ok"; msg.textContent = "Saved.";
    } catch (err) { msg.className = "formmsg err"; msg.textContent = err.message; }
  });

  // ---------- Prompt editors ----------
  // Reset just repopulates the box from the default; nothing is stored until Save.
  document.querySelectorAll("[data-reset-prompt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const kind = btn.getAttribute("data-reset-prompt");
      const ta = $("#ai-prompt-" + kind);
      if (ta) ta.value = (cfg.default_prompts && cfg.default_prompts[kind]) || "";
    });
  });
  const psave = $("#ai-prompts-save");
  if (psave) psave.addEventListener("click", async () => {
    const msg = $("#ai-prompts-msg"); msg.className = "formmsg";
    const prompts = {};
    AI_PROMPT_KINDS.forEach(([k]) => {
      const ta = $("#ai-prompt-" + k);
      if (ta) prompts[k] = ta.value;
    });
    psave.disabled = true;
    try {
      const r = await api("/api/ai/config", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompts: prompts }),
      });
      cfg = r;
      // A box left blank or matching the default comes back as the default text; sync
      // the boxes and their "edited" markers to what was actually stored.
      AI_PROMPT_KINDS.forEach(([k]) => {
        const ta = $("#ai-prompt-" + k);
        if (ta && r.prompts) ta.value = r.prompts[k];
        markPromptEdited(k, r.prompts_customized && r.prompts_customized[k]);
      });
      msg.className = "formmsg ok"; msg.textContent = "Saved.";
    } catch (err) { msg.className = "formmsg err"; msg.textContent = err.message; }
    finally { psave.disabled = false; }
  });
}

/* ---------- built-in source configuration (owner oversight) ---------- */

function builtinSourcesHtml(configs) {
  const cards = configs.map((c) => {
    const eps = c.endpoints.map((e) =>
      '<div class="bsrc-ep"><span>' + esc(e.label) + "</span> <code>" + esc(e.url) + "</code></div>").join("");
    const fields = c.params.map((p) => {
      if (p.type === "bool") {
        return '<div class="bsrc-field bsrc-bool"><label class="optrow">' +
          '<input type="checkbox" data-key="' + esc(p.key) + '"' + (p.value ? " checked" : "") + ">" +
          "<span>" + esc(p.label) + "</span></label>" +
          (p.help ? '<p class="bsrc-help">' + esc(p.help) + "</p>" : "") + "</div>";
      }
      let ctrl;
      if (p.type === "int") {
        ctrl = '<input type="number" data-key="' + esc(p.key) + '" value="' + esc(String(p.value)) + '"' +
          (p.min != null ? ' min="' + p.min + '"' : "") + (p.max != null ? ' max="' + p.max + '"' : "") + ">";
      } else if (p.type === "select") {
        ctrl = '<select data-key="' + esc(p.key) + '">' + (p.options || []).map((o) =>
          "<option" + (o === p.value ? " selected" : "") + ">" + esc(o) + "</option>").join("") + "</select>";
      } else {
        ctrl = '<input type="text" data-key="' + esc(p.key) + '" value="' + esc(String(p.value)) + '">';
      }
      return '<div class="bsrc-field"><label>' + esc(p.label) + "</label>" + ctrl +
        (p.help ? '<p class="bsrc-help">' + esc(p.help) + "</p>" : "") + "</div>";
    }).join("");
    return '<div class="bsrc" data-id="' + esc(c.id) + '">' +
      "<h3>" + esc(c.label) + "</h3>" +
      (eps ? '<div class="bsrc-eps">' + eps + "</div>" : "") +
      '<div class="bsrc-fields">' + fields + "</div>" +
      '<div class="bf-actions"><button type="button" class="toolbtn" data-save="' + esc(c.id) + '">Save</button>' +
      '<button type="button" class="linkbtn" data-reset="' + esc(c.id) + '">Reset to defaults</button>' +
      '<span class="formmsg" data-msg="' + esc(c.id) + '"></span></div></div>';
  }).join("");
  return setSec("builtin", "Built-in sources",
    "How each bundled museum source searches and filters. Endpoints are fixed; the " +
    "knobs below are yours to tune and are saved as overrides.",
    '<div class="bsrc-grid">' + cards + "</div>");
}

function applyBuiltinValues(card, cfg) {
  const byKey = {};
  cfg.params.forEach((p) => { byKey[p.key] = p; });
  card.querySelectorAll("[data-key]").forEach((el) => {
    const p = byKey[el.dataset.key];
    if (!p) return;
    if (el.type === "checkbox") el.checked = !!p.value;
    else el.value = String(p.value);
  });
}

function wireBuiltinSources() {
  document.querySelectorAll(".bsrc [data-save]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const card = btn.closest(".bsrc"), id = btn.getAttribute("data-save");
      const values = {};
      card.querySelectorAll("[data-key]").forEach((el) => {
        values[el.dataset.key] = el.type === "checkbox" ? el.checked : el.value;
      });
      const msg = card.querySelector("[data-msg]");
      msg.className = "formmsg";
      try {
        const r = await api("/api/sources/builtin/" + encodeURIComponent(id), {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ values: values }),
        });
        applyBuiltinValues(card, r.source);
        msg.className = "formmsg ok"; msg.textContent = "Saved.";
      } catch (e) { msg.className = "formmsg err"; msg.textContent = e.message; }
    });
  });
  document.querySelectorAll(".bsrc [data-reset]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const card = btn.closest(".bsrc"), id = btn.getAttribute("data-reset");
      const msg = card.querySelector("[data-msg]");
      msg.className = "formmsg";
      try {
        const r = await api("/api/sources/builtin/" + encodeURIComponent(id) + "/reset", { method: "POST" });
        applyBuiltinValues(card, r.source);
        msg.className = "formmsg ok"; msg.textContent = "Reset to defaults.";
      } catch (e) { msg.className = "formmsg err"; msg.textContent = e.message; }
    });
  });
}

/* ---------- display options ---------- */

/* The hero row: says which painting is on the front page and why, offers a way
   to circulate it there and then, and the only way back to the rotation once
   one is pinned. */
function heroRowHtml(feat) {
  if (!feat || !feat.work) {
    return '<div class="siterow"><label>Home hero</label>' +
      '<span class="tiny">Nothing to show yet — add some artwork.</span></div>';
  }
  const w = feat.work;
  const who = [w.title, w.artist].filter(Boolean).join(" · ");
  const state = feat.pinned
    ? "Pinned: <b>" + esc(who) + "</b>"
    : "Rotating daily — today it’s <b>" + esc(who) + "</b>";
  return '<div class="siterow"><label>Home hero</label>' +
    '<span class="tiny herostate">' + state + "</span>" +
    // Nothing to circulate to when the rotation holds a single painting.
    ((feat.pool || 0) > 1
      ? '<button type="button" class="linkbtn" id="hero-next">Show another</button>'
      : "") +
    (feat.pinned
      ? '<button type="button" class="linkbtn" id="hero-unpin">Unpin</button>'
      : "") +
    '<span class="formmsg" id="hero-msg"></span></div>' +
    '<p class="optnote"><b>Show another</b> puts up a different painting now, drawn ' +
    "at random — press it again until one suits. Rotating, the hero carries on from " +
    "there, one a day, through the works that have a description; pinned, it moves " +
    "the pin. To choose a particular one, go to any grid, hit <b>Select</b>, choose " +
    "it, then <b>Pin to hero</b>. Set per server, like the title.</p>";
}

function displayPanelHtml(feat) {
  return setSec("display", "Display",
    "How this gallery names and presents itself.",
    '<div class="displaypanel">' +
    heroRowHtml(feat) +
    '<div class="wmwrap"><div class="wmfields">' +
    '<div class="siterow"><label for="opt-eyebrow">Top line</label>' +
    '<input id="opt-eyebrow" type="text" maxlength="40" value="' + esc(siteEyebrow()) +
    '" placeholder="e.g. your name — optional"></div>' +
    '<div class="siterow"><label for="opt-title">Second line</label>' +
    '<input id="opt-title" type="text" maxlength="80" value="' + esc(siteTitle()) + '">' +
    "</div>" +
    '<div class="siterow"><label for="opt-short">Small title</label>' +
    '<input id="opt-short" type="text" maxlength="40" value="' + esc(siteShort()) +
    '" placeholder="e.g. MWA — optional, phones only"></div>' +
    '<div class="siterow"><span class="wmspacer"></span>' +
    '<button type="button" class="cta-btn" id="opt-title-save">Save</button>' +
    '<span class="formmsg" id="opt-title-msg"></span></div></div>' +
    // Live samples of the real header. Two fields with prose underneath didn't say
    // "these are two separate lines" loudly enough — this does, and the phone
    // sample does the same job for the small title.
    '<div class="wmpreview"><span class="wmplabel">Your header</span>' +
    '<span class="brand"><span class="brand-eyebrow" id="wm-eb"></span>' +
    '<span class="brand-name" id="wm-nm"></span></span>' +
    '<span class="wmplabel">On a phone</span>' +
    '<span class="brand"><span class="brand-eyebrow" id="wm-eb2"></span>' +
    '<span class="brand-name" id="wm-sh"></span></span></div></div>' +
    '<p class="optnote">The two-tier wordmark in the top-left. Put one line in each box — ' +
    "the top line is optional, and leaving it blank lets the second stand alone. The small " +
    "title replaces the second line on a phone, where a long name eats the whole width; " +
    "leave it blank to use the full one. The browser tab always shows the full title. " +
    "Set per server, so your public site can carry a different name from your local one.</p>" +
    '<label class="optrow" style="margin-top:24px"><input type="checkbox" id="opt-placards">' +
    "<span>Show placards in the viewer</span></label>" +
    '<p class="optnote">A museum-style label — piece name, artist, date and description — ' +
    "shown over each painting in fullscreen. Toggle any time with the <kbd>p</kbd> key while " +
    "viewing a work.</p></div>");
}

function wireDisplayPanel() {
  const pc = document.getElementById("opt-placards");
  if (pc) { pc.checked = placardsOn(); pc.addEventListener("change", () => setPlacards(pc.checked)); }

  const next = document.getElementById("hero-next");
  if (next) next.addEventListener("click", async () => {
    const msg = document.getElementById("hero-msg"); msg.className = "formmsg";
    next.disabled = true;
    try {
      const r = await api("/api/featured/next", { method: "POST" });
      settingsView();                    // re-render: the row names the new one
      const who = r.work ? [r.work.title, r.work.artist].filter(Boolean).join(" · ") : "";
      toast(who ? "Now showing " + who + "." : "The hero moved on.");
    } catch (e) {
      msg.className = "formmsg err"; msg.textContent = e.message;
      next.disabled = false;
    }
  });

  const unpin = document.getElementById("hero-unpin");
  if (unpin) unpin.addEventListener("click", async () => {
    const msg = document.getElementById("hero-msg"); msg.className = "formmsg";
    unpin.disabled = true;
    try {
      await api("/api/featured", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ work_id: null }),
      });
      settingsView();                    // re-render: today's rotation is now the answer
      toast("Unpinned — the hero rotates daily again.");
    } catch (e) {
      msg.className = "formmsg err"; msg.textContent = e.message;
      unpin.disabled = false;
    }
  });

  /* Show the wordmark as it will actually render, live, while you type — same
     markup and classes as the real header, so what you see is what you get. */
  const eb = document.getElementById("opt-eyebrow"), ti = document.getElementById("opt-title");
  const sh = document.getElementById("opt-short");
  const pvEb = document.getElementById("wm-eb"), pvNm = document.getElementById("wm-nm");
  const pvEb2 = document.getElementById("wm-eb2"), pvSh = document.getElementById("wm-sh");
  if (eb && ti && sh && pvEb && pvNm && pvEb2 && pvSh) {
    const sync = () => {
      const v = eb.value.trim(), full = ti.value.trim() || "The Gallery";
      [pvEb, pvEb2].forEach((e) => { e.textContent = v; e.hidden = !v; });
      pvNm.textContent = full;
      pvSh.textContent = sh.value.trim() || full;   // same fallback as the header
    };
    [eb, ti, sh].forEach((el) => el.addEventListener("input", sync));
    sync();
  }

  const save = document.getElementById("opt-title-save");
  if (save) save.addEventListener("click", async () => {
    const inp = document.getElementById("opt-title");
    const ebi = document.getElementById("opt-eyebrow");
    const shi = document.getElementById("opt-short");
    const msg = document.getElementById("opt-title-msg"); msg.className = "formmsg";
    try {
      const r = await api("/api/site", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: inp.value, eyebrow: ebi.value, short: shi.value }),
      });
      SESSION.site_title = r.site_title;
      SESSION.site_eyebrow = r.site_eyebrow;
      SESSION.site_short = r.site_short;
      inp.value = r.site_title;
      ebi.value = r.site_eyebrow;
      shi.value = r.site_short;
      applyTitle();
      renderFoot();
      msg.className = "formmsg ok"; msg.textContent = "Saved.";
    } catch (e) { msg.className = "formmsg err"; msg.textContent = e.message; }
  });
}

/* ---------- users ---------- */

function usersPanelHtml() {
  return setSec("people", "People",
    "Owners run the museum · Curators build collections · Visitors can only browse.",
    '<div class="usersgrid"><div id="userlist"></div>' +
    '<form class="dlform userform" id="adduser">' +
    '<p class="aside-label" style="margin-bottom:14px">Add a person</p>' +
    "<label>Username</label><input id=\"nu-user\" autocomplete=\"off\">" +
    "<label>Password</label><input id=\"nu-pass\" type=\"password\" autocomplete=\"new-password\">" +
    "<label>Role</label><select id=\"nu-role\">" +
    '<option value="visitor">Visitor</option><option value="curator">Curator</option>' +
    '<option value="owner">Owner</option></select>' +
    '<button type="submit" class="cta-btn">Add user</button>' +
    '<p class="formmsg" id="nu-msg"></p></form></div>' +
    inviteBoxHtml());
}

/* Invite a Curator by emailing them a one-time link (no self-registration).
   Works on both the private and public boxes. */
function inviteBoxHtml() {
  return (
    '<div class="invitebox">' +
    '<p class="aside-label" style="margin-bottom:6px">Invite a curator</p>' +
    '<p class="optnote" style="margin-bottom:14px">They set their own username and password ' +
    "from the link. It's single-use and expires in 14 days.</p>" +
    '<form class="dlform inviteform" id="invcreate">' +
    "<label>Email</label>" +
    '<input id="inv-email" type="email" autocomplete="off" placeholder="name@example.com">' +
    '<button type="submit" class="cta-btn">Create invite link</button>' +
    '<p class="formmsg" id="inv-msg"></p></form>' +
    '<div id="invitelist"></div></div>'
  );
}

function mailtoFor(iv) {
  const subject = "You're invited to The Gallery";
  const body = "You've been invited to join The Gallery as a Curator.\n\n" +
    "Open this link to create your account:\n" + iv.url + "\n\n(The link expires in 14 days.)";
  return "mailto:" + iv.email + "?subject=" + encodeURIComponent(subject) +
    "&body=" + encodeURIComponent(body);
}

function renderInvites(list) {
  const box = $("#invitelist");
  if (!box) return;
  if (!list.length) { box.innerHTML = '<p class="tiny invnone">No pending invites.</p>'; return; }
  box.innerHTML = list.map((iv) =>
    '<div class="invrow"><div class="invmeta"><span class="uname">' + esc(iv.email) + "</span>" +
    '<span class="tiny">' + esc(iv.role) + " · invited " + esc((iv.created || "").split(" ")[0]) + "</span>" +
    '<input class="invlink" readonly value="' + esc(iv.url) + '"></div>' +
    '<div class="invact">' +
    '<button class="linkbtn" data-copy="' + esc(iv.url) + '">copy</button>' +
    '<a class="linkbtn" href="' + esc(mailtoFor(iv)) + '">email</a>' +
    '<button class="danger" data-revoke="' + esc(iv.token) + '">revoke</button>' +
    "</div></div>").join("");
  box.querySelectorAll("[data-copy]").forEach((b) =>
    b.addEventListener("click", () => {
      const done = () => toast("Invite link copied.");
      if (navigator.clipboard) navigator.clipboard.writeText(b.dataset.copy).then(done).catch(() => {});
    }));
  box.querySelectorAll("[data-revoke]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!confirm("Revoke this invite? The link will stop working.")) return;
      try {
        await api("/api/invites/" + encodeURIComponent(b.dataset.revoke), { method: "DELETE" });
        reloadInvites();
      } catch (e) { alert(e.message); }
    }));
}

async function reloadInvites() {
  try { renderInvites((await api("/api/invites")).invites); } catch (e) {}
}

function wireInvites() {
  const form = $("#invcreate");
  if (form) form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#inv-msg"); msg.className = "formmsg";
    try {
      await api("/api/invites", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: $("#inv-email").value }),
      });
      $("#inv-email").value = "";
      msg.className = "formmsg ok"; msg.textContent = "Invite created — copy or email the link below.";
      reloadInvites();
    } catch (err) { msg.className = "formmsg err"; msg.textContent = err.message; }
  });
  reloadInvites();
}

function roleOptions(current) {
  return ["owner", "curator", "visitor"].map((r) =>
    '<option value="' + r + '"' + (current === r ? " selected" : "") + ">" +
    r.charAt(0).toUpperCase() + r.slice(1) + "</option>").join("");
}

function renderUsers(list) {
  const box = $("#userlist");
  const me = SESSION.user ? SESSION.user.username.toLowerCase() : "";
  box.innerHTML = list.map((u) => {
    const self = (u.username || "").toLowerCase() === me;
    // Your own role isn't yours to change, so it reads as a pill rather than a
    // control you can't use.
    const roleCtl = self
      ? '<span class="role-badge ' + esc(u.role) + '">' + esc(u.role) + "</span>"
      : '<select class="urole" data-user="' + esc(u.username) + '">' +
        roleOptions(u.role) + "</select>";
    return (
      '<div class="urow"><div class="umeta"><span class="uname">' + esc(u.username) +
      (self ? ' <span class="tiny">(you)</span>' : "") + "</span>" +
      '<span class="tiny">since ' + esc((u.created || "").split(" ")[0]) + "</span>" +
      // The byline: what this person's collections say. Display only — signing
      // in stays by username, and blank falls back to it.
      '<input class="udisp" data-user="' + esc(u.username) + '" type="text" maxlength="60" ' +
      'value="' + esc(u.display || "") + '" placeholder="shown as ' + esc(u.username) + '" ' +
      'autocomplete="off" spellcheck="false" ' +
      'title="The name on this person’s collections. Blank shows the username.">' +
      "</div>" +
      '<div class="uact">' + roleCtl +
      '<button class="linkbtn" data-pw="' + esc(u.username) + '">reset password</button>' +
      (self ? "" : '<button class="danger" data-del="' + esc(u.username) + '">delete</button>') +
      "</div></div>"
    );
  }).join("");

  box.querySelectorAll(".udisp").forEach((i) =>
    i.addEventListener("change", async () => {
      try {
        const r = await api("/api/users/" + encodeURIComponent(i.dataset.user) + "/display", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ display: i.value }),
        });
        toast("Collections by " + i.dataset.user + " now say “" +
              (r.user.display || r.user.username) + "”.");
      } catch (e) { alert(e.message); reloadUsers(); }
    }));
  box.querySelectorAll(".urole").forEach((s) =>
    s.addEventListener("change", async () => {
      try {
        await api("/api/users/" + encodeURIComponent(s.dataset.user) + "/role", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role: s.value }),
        });
        toast(s.dataset.user + " is now a " + s.value + ".");
      } catch (e) { alert(e.message); reloadUsers(); }
    }));
  box.querySelectorAll("[data-pw]").forEach((b) =>
    b.addEventListener("click", async () => {
      const pw = prompt("New password for " + b.dataset.pw + " (min 6 characters):");
      if (pw == null) return;
      try {
        await api("/api/users/" + encodeURIComponent(b.dataset.pw) + "/password", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: pw }),
        });
        toast("Password updated.");
      } catch (e) { alert(e.message); }
    }));
  box.querySelectorAll("[data-del]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!confirm("Delete the account “" + b.dataset.del + "”?\n\nTheir collections stay in the gallery.")) return;
      try {
        await api("/api/users/" + encodeURIComponent(b.dataset.del), { method: "DELETE" });
        reloadUsers();
      } catch (e) { alert(e.message); }
    }));
}

async function reloadUsers() {
  try {
    const d = await api("/api/users");
    renderUsers(d.users);
  } catch (e) {}
}

function wireAddUser() {
  $("#adduser").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#nu-msg");
    msg.className = "formmsg";
    try {
      await api("/api/users", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: $("#nu-user").value, password: $("#nu-pass").value, role: $("#nu-role").value,
        }),
      });
      msg.className = "formmsg ok";
      msg.textContent = "Added.";
      $("#nu-user").value = ""; $("#nu-pass").value = "";
      reloadUsers();
    } catch (err) {
      msg.className = "formmsg err";
      msg.textContent = err.message;
    }
  });
}

/* ---------- custom sources ---------- */

function renderSourceList(sources) {
  const box = $("#srclist");
  if (!sources.length) {
    box.innerHTML = '<div class="emptybox">None yet. Add one on the right — or load a preset to start.</div>';
    return;
  }
  box.innerHTML = sources.map((s) =>
    '<div class="srcrow"><div class="srcmeta"><span class="nm">' + esc(s.label) +
    '</span><span class="id">' + esc(s.id) + "</span></div>" +
    '<div class="srcact"><button class="linkbtn" data-edit="' + esc(s.id) + '">edit</button>' +
    '<button class="danger" data-del="' + esc(s.id) + '">delete</button></div></div>'
  ).join("");
  box.querySelectorAll("[data-del]").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!confirm("Delete custom source '" + b.dataset.del + "'?")) return;
      await api("/api/custom_sources/" + encodeURIComponent(b.dataset.del), { method: "DELETE" });
      sourcesCache = null;
      settingsView();
    }));
  box.querySelectorAll("[data-edit]").forEach((b) =>
    b.addEventListener("click", () => {
      const s = sources.find((x) => x.id === b.dataset.edit);
      if (s) fillSourceForm(s);
    }));
}

function sourceFormHtml(presets) {
  const presetOpts = presets.map((p, i) =>
    '<option value="' + i + '">' + esc(p.label) + "</option>").join("");
  const fld = (k) =>
    '<label class="fm">' + k + '<input id="cs-f-' + k + '" autocomplete="off"></label>';
  return (
    '<div class="pagehead" style="margin-bottom:12px"><p class="sub">Add / edit a source</p></div>' +
    '<form class="srcform" id="srcform">' +
    (presetOpts
      ? '<label>Load a preset <span class="tiny">(starting point — paste your own API key)</span>' +
        '<div class="row2"><select id="cs-preset"><option value="">—</option>' + presetOpts +
        '</select><button type="button" id="cs-loadpreset" class="toolbtn">Load</button></div></label>'
      : "") +
    '<div class="row2"><label>Label<input id="cs-label" autocomplete="off" placeholder="Harvard Art Museums"></label>' +
    '<label>Id <span class="tiny">(auto)</span><input id="cs-id" autocomplete="off" placeholder="harvard"></label></div>' +
    "<label>Search URL <span class=\"tiny\">use {query} and, for paging, {page}</span>" +
    '<textarea id="cs-url" rows="3" placeholder="https://api.museum.org/search?q={query}&amp;page={page}"></textarea></label>' +
    '<div class="row2"><label>Items path <span class="tiny">to the results array</span>' +
    '<input id="cs-items" autocomplete="off" placeholder="records"></label>' +
    '<label>Placeholder<input id="cs-ph" autocomplete="off" placeholder="Artist name"></label></div>' +
    '<label>Hint<input id="cs-hint" autocomplete="off"></label>' +
    '<div class="fmgrid"><div class="fmhdr">Field mappings <span class="tiny">dotted paths into each item, e.g. people.0.name</span></div>' +
    fieldKeys.map(fld).join("") + "</div>" +
    '<div class="row3"><label class="chk"><input type="checkbox" id="cs-af" checked> Filter by artist name</label>' +
    '<label>Page start<input id="cs-ps" type="number" value="1" style="width:70px"></label>' +
    '<label>Max pages<input id="cs-mp" type="number" value="10" style="width:70px"></label></div>' +
    '<div class="testbox"><div class="row2"><input id="cs-testq" placeholder="Test with an artist, e.g. Rembrandt">' +
    '<button type="button" id="cs-test" class="toolbtn">Test</button></div>' +
    '<div id="cs-testout" class="testout"></div></div>' +
    '<div class="bf-actions"><button type="submit" class="cta-btn">Save source</button>' +
    '<button type="button" id="cs-clear" class="linkbtn">clear</button>' +
    '<span id="cs-msg" class="formmsg"></span></div></form>'
  );
}

function readSourceForm() {
  const fields = {};
  fieldKeys.forEach((k) => { fields[k] = $("#cs-f-" + k).value.trim(); });
  return {
    id: $("#cs-id").value.trim(),
    label: $("#cs-label").value.trim(),
    hint: $("#cs-hint").value.trim(),
    placeholder: $("#cs-ph").value.trim(),
    search_url: $("#cs-url").value.trim(),
    items_path: $("#cs-items").value.trim(),
    fields: fields,
    artist_filter: $("#cs-af").checked,
    page_start: parseInt($("#cs-ps").value, 10) || 0,
    max_pages: parseInt($("#cs-mp").value, 10) || 10,
  };
}

function fillSourceForm(s) {
  $("#cs-id").value = s.id || "";
  $("#cs-label").value = s.label || "";
  $("#cs-hint").value = s.hint || "";
  $("#cs-ph").value = s.placeholder || "";
  $("#cs-url").value = s.search_url || "";
  $("#cs-items").value = s.items_path || "";
  const f = s.fields || {};
  fieldKeys.forEach((k) => { $("#cs-f-" + k).value = f[k] || ""; });
  $("#cs-af").checked = s.artist_filter !== false;
  $("#cs-ps").value = s.page_start != null ? s.page_start : 1;
  $("#cs-mp").value = s.max_pages != null ? s.max_pages : 10;
  $("#cs-testout").innerHTML = "";
  $("#cs-msg").textContent = "";
  window.scrollTo(0, 0);
}

function wireSourceForm(presets) {
  const loadBtn = $("#cs-loadpreset");
  if (loadBtn) loadBtn.addEventListener("click", () => {
    const i = $("#cs-preset").value;
    if (i === "") return;
    const p = presets[parseInt(i, 10)];
    if (p) {
      fillSourceForm(p.def);
      const msg = $("#cs-msg");
      msg.className = "formmsg";
      msg.textContent = p.note || "";
    }
  });

  // auto-fill id from label until the user types their own id
  let idEdited = false;
  $("#cs-id").addEventListener("input", () => { idEdited = true; });
  $("#cs-label").addEventListener("input", () => {
    if (!idEdited)
      $("#cs-id").value = $("#cs-label").value.trim().toLowerCase()
        .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  });

  $("#cs-clear").addEventListener("click", () => {
    $("#srcform").reset();
    $("#cs-testout").innerHTML = "";
    $("#cs-msg").textContent = "";
    idEdited = false;
  });

  $("#cs-test").addEventListener("click", async () => {
    const out = $("#cs-testout");
    const q = $("#cs-testq").value.trim();
    if (!q) { out.innerHTML = '<span class="err">Enter a test artist name.</span>'; return; }
    out.innerHTML = "Testing…";
    try {
      const r = await api("/api/custom_sources/test", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ def: readSourceForm(), query: q }),
      });
      out.innerHTML = renderTestResult(r);
    } catch (e) { out.innerHTML = '<span class="err">' + esc(e.message) + "</span>"; }
  });

  $("#srcform").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#cs-msg");
    msg.className = "formmsg";
    try {
      await api("/api/custom_sources", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(readSourceForm()),
      });
      sourcesCache = null;
      msg.className = "formmsg ok";
      msg.textContent = "Saved. It's now available on the Add page.";
      const d = await api("/api/custom_sources");
      renderSourceList(d.sources || []);
    } catch (err) {
      msg.className = "formmsg err";
      msg.textContent = err.message;
    }
  });
}

function renderTestResult(r) {
  if (!r.ok) {
    return '<span class="err">' + esc(r.error || "Test failed.") + "</span>" +
      (r.url ? '<div class="turl">' + esc(r.url) + "</div>" : "");
  }
  const rows = (r.sample || []).map((s) =>
    '<div class="trow">' + (s.passes ? "✓" : s.image ? "·" : "✗") + " " +
    esc(s.title) + (s.artist ? ' <span class="ta">— ' + esc(s.artist) + "</span>" : "") + "</div>").join("");
  return (
    '<div class="tsum"><b>' + r.matched + "</b> of " + r.records +
    " records on page 1 would be saved · " + r.with_image + " have an image.</div>" +
    (rows ? '<div class="tsample">' + rows + "</div>" : "") +
    (r.matched === 0 ? '<div class="err">Nothing matched — check the image mapping, items path, or turn off the artist filter.</div>' : "")
  );
}

/* ============================== modal + toast ============================== */

/* Drag a modal around by its heading. The placard editor sits on top of the very
   painting you're reading, so it needs to get out of the way. Uses a transform so
   the backdrop's flex centring stays intact. */
function makeModalDraggable(m, handle) {
  const box = m.el.querySelector(".modal");
  if (!box || !handle) return;
  let ox = 0, oy = 0, sx = 0, sy = 0;
  const onMove = (e) => {
    box.style.transform =
      "translate(" + (ox + e.clientX - sx) + "px," + (oy + e.clientY - sy) + "px)";
  };
  const onUp = (e) => {
    ox += e.clientX - sx; oy += e.clientY - sy;
    document.removeEventListener("mousemove", onMove);
    document.removeEventListener("mouseup", onUp);
  };
  handle.classList.add("modal-drag");
  handle.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || e.target.closest("button, input, select, textarea, a")) return;
    sx = e.clientX; sy = e.clientY;
    e.preventDefault();                       // don't start a text selection mid-drag
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });
}

/* Owner-facing detail of the last Auto fill call: the exact request and whatever
   came back, so a bad key/model/endpoint is diagnosable without leaving the
   editor. The API key is never part of the trace (see ai._chat). */
function traceHtml(trace) {
  if (!trace || !Object.keys(trace).length) return "";
  const req = trace.request || {};
  const head = [
    "POST " + (trace.endpoint || "?"),
    "model: " + (trace.model || "?") +
      (req.temperature != null ? "    temperature: " + req.temperature : "") +
      (req.max_tokens != null ? "    max_tokens: " + req.max_tokens : "") +
      (trace.timeout != null ? "    timeout: " + trace.timeout + "s" : ""),
    trace.status != null
      ? "HTTP " + trace.status + (trace.ms != null ? "  ·  " + trace.ms + " ms" : "")
      : (trace.ms != null ? "no response after " + trace.ms + " ms" : "no response"),
  ];
  if (trace.error) head.push("error: " + trace.error);
  const parts = ['<pre class="tr-block">' + esc(head.join("\n")) + "</pre>"];
  (req.messages || []).forEach((mm) => {
    parts.push('<div class="tr-h">request · ' + esc(mm.role) + "</div>" +
               '<pre class="tr-block">' + esc(mm.content) + "</pre>");
  });
  if (trace.response) {
    parts.push('<div class="tr-h">raw response</div>' +
               '<pre class="tr-block">' + esc(trace.response) + "</pre>");
  }
  if (trace.fields && Object.keys(trace.fields).length) {
    parts.push('<div class="tr-h">parsed fields</div>' +
               '<pre class="tr-block">' + esc(JSON.stringify(trace.fields, null, 1)) + "</pre>");
  }
  return '<details class="ew-trace"><summary>Request / response</summary>' +
         parts.join("") + "</details>";
}

function modal(html) {
  const wrap = document.createElement("div");
  wrap.className = "modal-backdrop";
  wrap.innerHTML = '<div class="modal">' + html + "</div>";
  // In true fullscreen only the fullscreen element renders, so parent there.
  (document.fullscreenElement || document.body).appendChild(wrap);
  function onKey(e) { if (e.key === "Escape") close(); }
  function close() { wrap.remove(); document.removeEventListener("keydown", onKey); }
  wrap.addEventListener("mousedown", (e) => { if (e.target === wrap) close(); });
  document.addEventListener("keydown", onKey);
  return { el: wrap, close: close };
}

let toastTimer = null;
function toast(msg) {
  let t = $("#toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2400);
}

/* ============================== fullscreen viewer ============================== */

const viewer = $("#viewer"), vstage = $("#vstage"), vimg = $("#vimg"),
      vcap = $("#vcap"), vcount = $("#vcount");
/* `list` is the walk the viewer is on. `src` is the array the page handed over and
   is still holding — see openViewer for why the viewer needs both. */
const V = { list: [], src: null, i: 0, wasFullscreen: false };
let idleTimer = null, dragState = null, dragMoved = false;

function wake() {
  viewer.classList.remove("idle");
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => viewer.classList.add("idle"), 2600);
}

/* "73.5 × 92 cm" — height first, the way a catalogue lists a canvas. Blank until
   both measurements are recorded: half a size would read as a mistake. */
function cmDims(w) {
  return (w.height_cm && w.length_cm) ? w.height_cm + " × " + w.length_cm + " cm" : "";
}

function caption(w) {
  const bits = [w.artist, w.date || w.year, w.medium, cmDims(w)].filter(Boolean).join(" · ");
  const src = w.source_url
    ? ' &nbsp;<a href="' + esc(w.source_url) + '" target="_blank" rel="noopener">source ↗</a>'
    : "";
  // The viewer shows a screen-sized image; offer the true original one click away.
  const full = ' &nbsp;<a href="' + origSrc(w) + '" target="_blank" rel="noopener">full resolution ↗</a>';
  return '<div class="vtitle">' + esc(w.title) + '</div><div class="vmeta">' + esc(bits) + src + full + "</div>";
}

function setFit(fit) {
  viewer.classList.toggle("fit", fit);
  viewer.classList.toggle("actual", !fit);
}

/* ---------- placards (museum wall labels shown in the viewer) ---------- */
function placardsOn() { return localStorage.getItem("placards") === "1"; }
function setPlacards(on) { localStorage.setItem("placards", on ? "1" : "0"); }

/* Rich descriptions: the placard editor's format bar produces a small set of
   tags (b/i/u, <font face|size>, line-break divs). Everything else — including
   whatever gets pasted in — is stripped by this DOM-based allowlist, applied
   both before saving and before rendering. Legacy plain-text descriptions
   render with their line breaks intact. */
const RICH_TAGS = { B: 1, I: 1, U: 1, EM: 1, STRONG: 1, BR: 1, DIV: 1, P: 1, FONT: 1 };
const RICH_FONTS = { "Georgia": 1, "Arial": 1, "Courier New": 1 };
const RICH_SIZES = { "2": 1, "3": 1, "5": 1 };

function sanitizeRich(html) {
  // Parse into a <template>: its content is INERT — images don't load and
  // event handlers never fire while we scrub. A live div would execute
  // side effects (e.g. <img onerror=…>) during the innerHTML parse itself.
  const tpl = document.createElement("template");
  tpl.innerHTML = html || "";
  const root = tpl.content;
  (function scrub(node) {
    let c = node.firstChild;
    while (c) {
      const next = c.nextSibling;
      if (c.nodeType === 3) { c = next; continue; }
      if (c.nodeType !== 1 || !RICH_TAGS[c.tagName]) {
        const first = c.firstChild;          // unwrap: keep the children, drop the node
        while (c.firstChild) node.insertBefore(c.firstChild, c);
        node.removeChild(c);
        c = first || next;
        continue;
      }
      Array.from(c.attributes).forEach((a) => {
        const keep = c.tagName === "FONT" &&
          ((a.name === "face" && RICH_FONTS[a.value]) ||
           (a.name === "size" && RICH_SIZES[a.value]));
        if (!keep) c.removeAttribute(a.name);
      });
      scrub(c);
      c = next;
    }
  })(root);
  return tpl.innerHTML;
}

const RICH_RE = /<\s*(b|i|u|em|strong|br|div|p|font)[\s>/]/i;
function richDescHtml(d) {
  return RICH_RE.test(d) ? sanitizeRich(d) : esc(d).replace(/\n/g, "<br>");
}

/* Prose the AI just wrote, ready to drop into a rich editor.

   It hands back BOTH at once: <em> around work titles and a blank line between
   paragraphs. So this can't branch on one or the other — escaping the markup
   would print the tags at the reader, and treating it as markup alone would let
   HTML collapse the newlines and run every paragraph together. Breaks become
   <br> first, then the whole thing goes through the same allowlist a placard
   uses. Text with no markup is escaped first, so a stray angle bracket in prose
   stays a bracket instead of being read as a tag. */
function aiTextToRich(s) {
  s = (s || "").replace(/\r\n?/g, "\n");
  const body = RICH_RE.test(s) ? s : esc(s);
  return sanitizeRich(body.replace(/\n{2,}/g, "<br><br>").replace(/\n/g, "<br>"));
}

/* Placards point at each other: an italicised title that names another painting in
   this museum becomes somewhere the reader can go. The server decides which titles
   those are — it's the only party that knows the whole library — and hands over a
   {title: work id} map; this only has to make them clickable.

   Runs last, on markup sanitizeRich has already cleaned, because that allowlist
   strips <a>: added any earlier, these links would scrub themselves away. The em
   is kept and the link goes inside it, so a cross-reference still reads as a title.

   `nested` is for notes that already sit inside something clickable — a connection
   card is one big <a>, an aside row is one big <button>, and neither may contain an
   <a>: the parser hoists a nested anchor straight out of its card. There it's a
   span that says it's a link, and wireXrefs makes it behave like one. */
function linkXrefs(html, xref, nested) {
  if (!xref) return html;
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  tpl.content.querySelectorAll("em, i").forEach((el) => {
    const id = xref[el.textContent.trim()];
    if (!id || el.querySelector(".pl-xref")) return;
    const a = document.createElement(nested ? "span" : "a");
    a.className = "pl-xref";
    if (nested) { a.setAttribute("role", "link"); a.tabIndex = 0; }
    else { a.href = "#"; }
    a.dataset.work = id;
    a.title = "Go to this painting";
    while (el.firstChild) a.appendChild(el.firstChild);
    el.appendChild(a);
  });
  return tpl.innerHTML;
}

/* Following a cross-reference slots the painting in beside the one being read, so
   ← is the way back to it and → still carries on through the walk you were on.
   Reached from a tile's "i" instead, there's no walk to join: open on its own. */
async function jumpToWork(id) {
  try {
    const w = await api("/api/work/" + encodeURIComponent(id));
    if (!viewer.classList.contains("open")) return void openViewer([w], 0);
    const from = (V.list[V.i] || {}).title || "";
    V.list.splice(V.i + 1, 0, w);
    showWork(V.i + 1);
    if (from) viewerFlash("← back to " + from);
  } catch (e) {
    toast(e.message);
  }
}

/* One listener for every placard, wherever it is drawn: the viewer repaints its
   card on each work, and the "i" modal builds another. */
/* Any tag, not just <a>: a cross-reference inside a card or an aside row is a span
   (see linkXrefs), and it still has to go somewhere when clicked.

   preventDefault is what stops the card it sits in from navigating — an ancestor
   <a> follows on the click's default action, which stopPropagation alone doesn't
   touch. stopPropagation handles the listener side: the viewer reads a bare click
   as "next", and the aside delegates row clicks to select the other painter. */
function wireXrefs(root, before) {
  root.querySelectorAll(".pl-xref").forEach((a) => {
    const go = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (before) before();
      jumpToWork(a.dataset.work);
    };
    a.addEventListener("click", go);
    // A span isn't a link to the keyboard unless we say so.
    if (a.tagName !== "A") a.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") go(e);
    });
  });
}

/* ---------- shared rich-text editor (placard + artist bio) ---------- */

/* Classes, not ids: the bio form and the placard editor can both be on the page,
   and two #fmt-font would make the second one unwireable. */
function fmtBarHtml() {
  return (
    '<div class="fmtbar">' +
    '<button type="button" class="fmtbtn" data-cmd="bold" title="Bold"><b>B</b></button>' +
    '<button type="button" class="fmtbtn" data-cmd="italic" title="Italic"><i>I</i></button>' +
    '<button type="button" class="fmtbtn" data-cmd="underline" title="Underline"><u>U</u></button>' +
    '<button type="button" class="fmtbtn fmt-paste" title="Paste as plain text">' +
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="9" y="9" width="11" height="11" rx="2"/>' +
    '<path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3"/></svg></button>' +
    '<select class="fmt-font" title="Font"><option value="">Font</option>' +
    '<option value="Georgia">Serif</option><option value="Arial">Sans</option>' +
    '<option value="Courier New">Mono</option></select>' +
    '<select class="fmt-size" title="Size"><option value="">Size</option>' +
    '<option value="2">Small</option><option value="3">Normal</option>' +
    '<option value="5">Large</option></select>' +
    "</div>"
  );
}

/* Wire a format bar to its editor. `root` scopes the lookups, `onErr` reports a
   blocked clipboard, and `ed` is the contenteditable — or a function returning it,
   for a bar that serves several. A thread has one bar over a list of steps: twelve
   copies of it would be more chrome than composer. */
function wireFmtBar(root, ed, onErr) {
  const target = typeof ed === "function" ? ed : () => ed;
  const cmd = (c) => {
    const e = target();
    if (!e) return;          // a shared bar with nothing focused yet
    e.focus();
    document.execCommand(c);
  };
  try { document.execCommand("styleWithCSS", false, false); } catch (e) {}
  root.querySelectorAll(".fmtbtn[data-cmd]").forEach((b) => {
    b.addEventListener("mousedown", (e) => e.preventDefault());  // keep the text selection
    b.addEventListener("click", () => cmd(b.dataset.cmd));
  });

  /* Paste as plain text: insert the clipboard with its markup stripped, so text
     copied from a web page doesn't drag that page's fonts and colours in. */
  const pasteBtn = root.querySelector(".fmt-paste");
  pasteBtn.addEventListener("mousedown", (e) => e.preventDefault());
  pasteBtn.addEventListener("click", async () => {
    const e = target();
    if (!e) return;
    e.focus();
    try {
      const text = await navigator.clipboard.readText();
      if (text) document.execCommand("insertText", false, text);
    } catch (err) {
      // Reading the clipboard needs a secure context + permission; fall back to
      // telling them the keyboard shortcut that does the same thing.
      if (onErr) onErr("Your browser blocked clipboard access — use Ctrl+Shift+V " +
                       "to paste without formatting.");
    }
  });
  const fontSel = root.querySelector(".fmt-font"), sizeSel = root.querySelector(".fmt-size");
  const apply = (sel, command) => sel.addEventListener("change", () => {
    const e = target();
    if (!sel.value || !e) return;
    e.focus();
    document.execCommand(command, false, sel.value);
    sel.value = "";
  });
  apply(fontSel, "fontName");
  apply(sizeSel, "fontSize");
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

/* House style: a work's own name is italicised wherever it appears in its placard
   text. Applied when the placard renders, so the description stays plain prose —
   nothing to maintain by hand. Walks text nodes rather than regexing the HTML, so
   tags and attributes are never touched, and skips anything already inside an
   <em>/<i> so we don't double up. */
function italicizeTitle(html, title) {
  const t = (title || "").trim();
  // Very short or generic names ("Untitled", "Two") would match ordinary prose.
  if (t.length < 4 || /^untitled$/i.test(t)) return html;
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const re = new RegExp(escapeRe(t), "gi");
  (function walk(node) {
    let c = node.firstChild;
    while (c) {
      const next = c.nextSibling;
      if (c.nodeType === 3) {
        const s = c.nodeValue;
        re.lastIndex = 0;
        if (re.test(s)) {
          re.lastIndex = 0;
          const frag = document.createDocumentFragment();
          let last = 0, m;
          while ((m = re.exec(s))) {
            if (m.index > last) frag.appendChild(document.createTextNode(s.slice(last, m.index)));
            const em = document.createElement("em");
            em.textContent = m[0];                 // keep the text as written
            frag.appendChild(em);
            last = m.index + m[0].length;
          }
          if (last < s.length) frag.appendChild(document.createTextNode(s.slice(last)));
          node.replaceChild(frag, c);
        }
      } else if (c.nodeType === 1 && c.tagName !== "EM" && c.tagName !== "I") {
        walk(c);
      }
      c = next;
    }
  })(tpl.content);
  return tpl.innerHTML;
}

/* The wall label. Artist in small caps at the head, the work's own name in
   italic, then the facts, a rule, and the reading. */
function placardHtml(w) {
  const date = w.date || (w.year ? String(w.year) : "");
  const meta = [date, w.medium, cmDims(w)].filter(Boolean).join(" · ");
  const desc = w.description
    ? '<div class="pl-desc">' +
      linkXrefs(italicizeTitle(richDescHtml(w.description), w.title), w.xref) + "</div>"
    : (isOwner() ? '<div class="pl-desc pl-empty">No description yet.</div>' : "");
  // Owner only, matching the route that saves it — the design says owner/curator,
  // but /api/work/<id> is owner-gated and widening who may rewrite a placard is
  // not a call to make in passing.
  const edit = isOwner()
    ? '<button class="pl-edit" id="pl-edit" type="button">Edit placard</button>' : "";
  const src = w.source_url
    ? '<span class="pl-src"><a href="' + esc(w.source_url) +
      '" target="_blank" rel="noopener">Source ↗</a></span>'
    : "";
  const foot = (edit || src) ? '<div class="pl-foot">' + edit + src + "</div>" : "";
  const artist = w.artist
    ? '<a class="pl-artist" id="pl-artist" href="#/artist/' + encodeURIComponent(w.artist) + '">' + esc(w.artist) + "</a>"
    : '<div class="pl-artist">Unknown artist</div>';
  return '<div class="pl-card">' +
    '<button class="pl-close" id="pl-close" type="button" aria-label="Hide placard">✕</button>' +
    artist +
    '<div class="pl-title">' + esc(w.title) + "</div>" +
    (meta ? '<div class="pl-medium">' + esc(meta) + "</div>" : "") +
    '<div class="pl-rule"></div>' +
    desc + foot + "</div>";
}

/* The "i" on a tile: read a piece's placard without opening the viewer. Same card
   the viewer shows, so the reading is identical — its buttons just mean modal
   things here (× closes this, Edit hands off to the editor). Queries are scoped to
   the modal: the viewer's own hidden placard may still hold the same ids. */
function workInfoDialog(w) {
  const m = modal(placardHtml(w));
  m.el.querySelector(".modal").classList.add("modal-placard");
  const q = (s) => m.el.querySelector(s);
  const close = q("#pl-close");
  if (close) close.addEventListener("click", m.close);
  const edit = q("#pl-edit");
  if (edit) edit.addEventListener("click", () => { m.close(); editWorkDialog(w); });
  const artist = q("#pl-artist");
  if (artist) artist.addEventListener("click", (e) => {
    e.preventDefault();
    m.close();
    location.hash = artist.getAttribute("href");
  });
  wireXrefs(m.el, m.close);   // drop the card, then open the painting it named
}

/* Collapsed placards persist for the session only: the checkbox in Settings is
   the standing preference, this is "get out of the way for a minute". */
function placardCollapsed() { return sessionStorage.getItem("pl-collapsed") === "1"; }
function setPlacardCollapsed(on) {
  sessionStorage.setItem("pl-collapsed", on ? "1" : "0");
  syncPlacard();
}

/* Where there's a placard worth opening. Mirrors placardHtml: a visitor needs
   something written to read, but the owner gets the empty card too — it's where
   they write it. */
function hasPlacard(w) {
  return !!(w && (w.description || isOwner()));
}

function syncPlacard() {
  const on = placardsOn();
  const collapsed = placardCollapsed();
  viewer.classList.toggle("placards", on);
  viewer.classList.toggle("collapsed", on && collapsed);
  const el = document.getElementById("placard");
  if (!el) return;
  const cur = V.list[V.i];
  const showing = !!(on && !collapsed && viewer.classList.contains("open") && cur);
  /* The pill is the way back to a placard you've folded away — and on a phone,
     where there's no "p" key to press, the only way to one at all. Offered only
     where there's something to read, the same rule the grid's "i" follows. */
  viewer.classList.toggle("pl-avail", hasPlacard(cur) && !showing);
  if (showing) {
    el.innerHTML = placardHtml(V.list[V.i]);
    el.hidden = false;
    const eb = document.getElementById("pl-edit");
    if (eb) eb.addEventListener("click", () => editWorkDialog(V.list[V.i]));
    // ✕ folds the placard to its pill for now; the Settings checkbox and the
    // "p" key remain the way to turn placards off for good.
    const cb = document.getElementById("pl-close");
    if (cb) cb.addEventListener("click", () => setPlacardCollapsed(true));
    const pa = document.getElementById("pl-artist");
    if (pa) pa.addEventListener("click", (e) => {   // leave the viewer, then open the artist
      e.preventDefault();
      closeViewer();
      location.hash = pa.getAttribute("href");
    });
    wireXrefs(el);   // stay in the viewer; the painting joins this walk
  } else {
    el.hidden = true;
  }
}

/* The sibling works, so you can see where you are in a room without leaving it. */
function syncFilm() {
  const film = document.getElementById("vfilm");
  if (!film) return;
  if (V.list.length < 2) { film.innerHTML = ""; return; }
  film.innerHTML = V.list.map((w, i) =>
    '<img src="' + thumbSrc(w) + '" alt="" data-i="' + i + '"' +
    (i === V.i ? ' class="on"' : "") + ">").join("");
  film.querySelectorAll("img").forEach((im) =>
    im.addEventListener("click", (e) => { e.stopPropagation(); showWork(+im.dataset.i); }));
  const cur = film.querySelector("img.on");
  if (cur) cur.scrollIntoView({ block: "nearest", inline: "center" });
}

/* Owner-only: edit a work's placard details, saved to its sidecar.
   "Auto fill" (Settings → Auto-fill configures the model + key) asks the AI to
   research this painting and populate the fields; the owner reviews and saves. */
/* Take the viewer to an artist, re-rendering if that's already where we stand —
   assigning the hash we're on fires no hashchange, and a page that just gained a
   painting has to be told. */
function showArtist(name) {
  const target = "#/artist/" + encodeURIComponent(name);
  if (location.hash === target) artistView(name);
  else location.hash = target;
}

/* Hanging a painting by hand: the one thing the download sources can't do.
   Everything else in the library arrives from a museum's API; this is for the
   picture the owner already has, sent from wherever they're standing — the
   gallery may be on another machine, so the bytes travel, not a path.

   It asks two things, who and what, and then hands over to the placard editor,
   where Auto fill researches the rest. Re-asking for medium, style, genre and
   school here would be a second, worse copy of a form that already exists. */
async function uploadDialog(prefill) {
  const m = modal(
    "<h2>Add a painting</h2>" +
    '<p class="tiny up-lead">A file from this device. Once it\'s hung, the placard ' +
    "opens — where <b>Auto fill</b> can research the details.</p>" +
    '<form class="authform" id="upform">' +
    '<label class="up-drop" id="up-drop">' +
      '<input type="file" id="up-file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp">' +
      '<span class="up-empty">Choose a file, or drop one here' +
      '<span class="tiny">JPEG, PNG or WebP</span></span>' +
      '<span class="up-prev" hidden><img alt=""><span class="up-facts"></span></span>' +
    "</label>" +
    '<label>Artist<input id="up-artist" list="up-artists" autocomplete="off" ' +
    'placeholder="Arthur Streeton"></label><datalist id="up-artists"></datalist>' +
    '<div class="row2">' +
    '<label>Title<input id="up-title" autocomplete="off"></label>' +
    '<label>Date <span class="tiny">optional</span>' +
    '<input id="up-date" autocomplete="off" placeholder="1888"></label></div>' +
    '<div class="bf-actions"><button type="submit" class="cta-btn" id="up-go">Hang it</button>' +
    '<button type="button" class="linkbtn" id="up-cancel">cancel</button>' +
    '<span class="formmsg err" id="up-msg"></span></div></form>');
  m.el.querySelector(".modal").classList.add("modal-wide");
  const q = (s) => m.el.querySelector(s);
  const drop = q("#up-drop"), input = q("#up-file"), msg = q("#up-msg");
  const prev = q(".up-prev"), img = prev.querySelector("img");
  makeModalDraggable(m, m.el.querySelector("h2"));
  if (prefill) q("#up-artist").value = prefill;

  // The painters already in the museum, so a second Streeton files under the
  // spelling the first one used instead of founding a rival folder.
  api("/api/artists").then((d) => {
    q("#up-artists").innerHTML = (d.artists || []).map((a) =>
      '<option value="' + esc(a.name) + '"></option>').join("");
  }).catch(() => {});

  let chosen = null, objUrl = null;
  const mb = (n) => (n / (1 << 20)).toFixed(1) + " MB";

  const take = (f) => {
    if (!f) return;
    chosen = f;
    msg.textContent = "";
    if (objUrl) URL.revokeObjectURL(objUrl);
    objUrl = URL.createObjectURL(f);
    img.src = objUrl;
    q(".up-empty").hidden = true;
    prev.hidden = false;
    const facts = prev.querySelector(".up-facts");
    facts.textContent = f.name + " · " + mb(f.size);
    img.onload = () => {
      facts.textContent = f.name + " · " + img.naturalWidth + " × " +
        img.naturalHeight + " · " + mb(f.size);
    };
    /* The filename is usually the only label a saved painting carries, and it
       tends to carry it in the library's own shape — "Title (1888)". Read as a
       suggestion: it fills the empty fields and never overwrites a typed one. */
    const stem = f.name.replace(/\.[^.]+$/, "").trim();
    const yr = /\((\d{4}[^)]*)\)\s*$/.exec(stem);
    const t = q("#up-title"), d = q("#up-date");
    if (!t.value.trim()) t.value = (yr ? stem.slice(0, yr.index) : stem).trim();
    if (!d.value.trim() && yr) d.value = yr[1].trim();
  };

  input.addEventListener("change", () => take(input.files && input.files[0]));
  // A file dragged from the desktop lands anywhere on the panel; without the
  // dragover handler the browser would simply open it in this tab instead.
  ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => {
    e.preventDefault();
    drop.classList.add("over");
  }));
  ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => {
    e.preventDefault();
    drop.classList.remove("over");
  }));
  drop.addEventListener("drop", (e) => {
    take(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]);
  });

  const done = () => { if (objUrl) URL.revokeObjectURL(objUrl); m.close(); };
  q("#up-cancel").addEventListener("click", done);

  q("#upform").addEventListener("submit", async (e) => {
    e.preventDefault();
    const artist = q("#up-artist").value.trim();
    if (!chosen) return void (msg.textContent = "Choose a file first.");
    if (!artist) return void (msg.textContent = "Say who painted it.");
    const go = q("#up-go"), label = go.textContent;
    go.disabled = true;
    go.textContent = "Hanging…";
    msg.textContent = "";
    const fd = new FormData();
    fd.append("file", chosen);
    fd.append("artist", artist);
    fd.append("title", q("#up-title").value.trim());
    fd.append("date", q("#up-date").value.trim());
    try {
      // No Content-Type: the browser sets multipart's boundary itself.
      const r = await api("/api/work/upload", { method: "POST", body: fd });
      done();
      toast("Hung “" + r.work.title + "”.");
      showArtist(r.work.artist);
      // Straight into the placard — the reason to add a painting is to show it
      // with its label, and Auto fill is one click from here.
      editWorkDialog(r.work, (fresh) => showArtist(fresh.artist || r.work.artist));
    } catch (err) {
      msg.textContent = err.message;
      go.disabled = false;
      go.textContent = label;
    }
  });
}

function editWorkDialog(w, onSaved) {
  const m = modal(
    "<h2>Edit placard</h2>" +
    '<form class="authform" id="ewform">' +
    '<div class="ew-autobar">' +
    '<button type="button" class="toolbtn" id="ew-auto">Auto fill</button>' +
    '<span class="tiny ew-autohint">Researches this painting and fills the fields below — review before saving.</span>' +
    '<span class="formmsg" id="ew-auto-msg"></span></div>' +
    '<label class="ew-hintrow">Which painting? ' +
    '<span class="tiny">optional · sent with Auto fill only — use it when the artist ' +
    "has several works sharing this title</span>" +
    '<textarea id="ew-hint" rows="2" placeholder="e.g. the 1887 self-portrait in a ' +
    'grey felt hat, held by the Art Institute of Chicago"></textarea></label>' +
    '<div id="ew-trace-box"></div>' +
    "<label>Title<input id=\"ew-title\" autocomplete=\"off\"></label>" +
    "<label>Artist<input id=\"ew-artist\" autocomplete=\"off\"></label>" +
    "<label>Date <span class=\"tiny\">optional</span><input id=\"ew-date\" autocomplete=\"off\"></label>" +
    "<label>Medium <span class=\"tiny\">optional</span><input id=\"ew-medium\" autocomplete=\"off\"></label>" +
    '<div class="row3 rowcm">' +
    "<label>Height <span class=\"tiny\">cm — the canvas itself</span>" +
    "<input id=\"ew-hcm\" type=\"number\" min=\"0\" step=\"any\" inputmode=\"decimal\" autocomplete=\"off\"></label>" +
    "<label>Length <span class=\"tiny\">cm</span>" +
    "<input id=\"ew-lcm\" type=\"number\" min=\"0\" step=\"any\" inputmode=\"decimal\" autocomplete=\"off\"></label>" +
    "</div>" +
    '<div class="row3">' +
    "<label>Style <span class=\"tiny\">movement</span><input id=\"ew-style\" autocomplete=\"off\"></label>" +
    "<label>Genre <span class=\"tiny\">subject</span><input id=\"ew-genre\" autocomplete=\"off\"></label>" +
    "<label>School <span class=\"tiny\">regional</span><input id=\"ew-school\" autocomplete=\"off\"></label>" +
    "</div>" +
    "<label>Description</label>" +
    fmtBarHtml() +
    '<div class="richtext" id="ew-desc" contenteditable="true"></div>' +
    '<div class="bf-actions"><button type="submit" class="cta-btn">Save</button>' +
    '<button type="button" class="linkbtn" id="ew-cancel">cancel</button>' +
    '<span class="formmsg err" id="ew-msg"></span></div></form>');
  m.el.querySelector(".modal").classList.add("modal-wide");
  const q = (id) => m.el.querySelector(id);
  const ed = q("#ew-desc");
  makeModalDraggable(m, m.el.querySelector("h2"));
  const showTrace = (t) => { q("#ew-trace-box").innerHTML = traceHtml(t); };

  wireFmtBar(m.el, ed, (msg) => { q("#ew-msg").textContent = msg; });

  /* ---- current values ---- */
  q("#ew-title").value = w.title || "";
  q("#ew-artist").value = w.artist || "";
  q("#ew-date").value = w.date || (w.year ? String(w.year) : "");
  q("#ew-medium").value = w.medium || "";
  q("#ew-hcm").value = w.height_cm != null ? String(w.height_cm) : "";
  q("#ew-lcm").value = w.length_cm != null ? String(w.length_cm) : "";
  q("#ew-style").value = w.style || "";
  q("#ew-genre").value = w.genre || "";
  q("#ew-school").value = w.school || "";
  ed.innerHTML = richDescHtml(w.description || "");   // legacy plain text gets its \n as <br>

  const flash = (el) => { el.classList.add("justfilled"); setTimeout(() => el.classList.remove("justfilled"), 900); };

  /* ---- Auto fill: research the work and populate the form (owner reviews, then Saves) ---- */
  q("#ew-auto").addEventListener("click", async () => {
    const btn = q("#ew-auto"), msg = q("#ew-auto-msg"), label = btn.textContent;
    btn.disabled = true; btn.textContent = "Researching…";
    msg.className = "formmsg"; msg.textContent = "";
    try {
      // Omitted when blank, so the request stays exactly as it was without a hint.
      const hint = q("#ew-hint").value.trim();
      const r = await api("/api/work/" + encodeURIComponent(w.id) + "/autofill", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(hint ? { hint: hint } : {}),
      });
      const f = r.fields || {};
      const set = (id, v) => { if (v) { const el = q(id); el.value = v; flash(el); } };
      set("#ew-title", f.title); set("#ew-artist", f.artist); set("#ew-date", f.date);
      set("#ew-medium", f.medium); set("#ew-style", f.style);
      set("#ew-genre", f.genre); set("#ew-school", f.school);
      if (f.description) { ed.innerHTML = aiTextToRich(f.description); flash(ed); }
      showTrace(r.trace);
      const names = Object.keys(f);
      msg.className = "formmsg ok";
      msg.textContent = names.length
        ? "Filled " + names.join(", ") + ". Review, then Save."
        : "Nothing found for this one.";
    } catch (e) {
      msg.className = "formmsg err"; msg.textContent = e.message;
      showTrace(e.body && e.body.trace);   // the failing call is the one worth reading
    } finally { btn.disabled = false; btn.textContent = label; }
  });

  q("#ew-cancel").addEventListener("click", () => m.close());
  q("#ewform").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = {
      title: q("#ew-title").value, artist: q("#ew-artist").value,
      date: q("#ew-date").value, medium: q("#ew-medium").value,
      // Sent as typed; the server reads them as cm and an emptied field clears.
      height_cm: q("#ew-hcm").value, length_cm: q("#ew-lcm").value,
      style: q("#ew-style").value, genre: q("#ew-genre").value,
      school: q("#ew-school").value,
      description: ed.textContent.trim() ? sanitizeRich(ed.innerHTML) : "",
    };
    try {
      const r = await api("/api/work/" + encodeURIComponent(w.id), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      m.close();
      if (r.work) replaceWork(w.id, r.work);
      if (viewer.classList.contains("open")) {
        if (r.work) { vcap.innerHTML = caption(r.work); syncPlacard(); }
        viewerFlash("✓ Saved");
      } else {
        toast("Placard saved.");   // edited from a tile's "i": no viewer to flash
      }
      // A caller that put this dialog on screen may have a page behind it
      // holding the old title — it gets told rather than left stale.
      if (onSaved && r.work) onSaved(r.work);
    } catch (err) { q("#ew-msg").textContent = err.message; }
  });
}

/* A freshly saved work has to replace the stale one everywhere it's held: the walk
   the viewer is on, and the array the page will re-read the next time a tile is
   clicked. Matched on the id it had BEFORE the edit — changing a work's artist
   moves its file, and the id is a hash of the path, so the new work arrives under
   a new one. Matching by id rather than by V.i also means this is safe when the
   edit came from a tile's "i" and there is no viewer open to have an index in. */
function replaceWork(oldId, fresh) {
  [V.list, V.src].forEach((arr) => {
    if (!arr) return;
    const j = arr.findIndex((x) => x && x.id === oldId);
    if (j >= 0) arr[j] = fresh;
  });
}

/* `hiResFor` is the work id whose full original is currently in #vimg. Browsing
   stays on the fast screen-sized copy; a deliberate zoom pulls the original in
   (see hiRes), and every new painting starts back on the copy. */
let hiResFor = null, hiResReq = 0;

function showWork(i) {
  const n = V.list.length;
  V.i = ((i % n) + n) % n;
  const w = V.list[V.i];
  viewer.classList.add("loading");
  setFit(true);
  vzReset(false);        // a new painting arrives framed, not where the last one was left
  hiResFor = null;       // back to the fast copy; the original re-loads only on zoom
  vimg.src = viewSrc(w);
  vcap.innerHTML = caption(w);
  syncPlacard();
  syncFilm();
  vcount.textContent = n > 1 ? (V.i + 1) + " / " + n : "";
  const va = document.getElementById("vartist");
  if (va) va.textContent = w.artist || "";
  if (n > 1) {
    [V.i + 1, V.i - 1].forEach((k) => {
      const pw = V.list[((k % n) + n) % n];
      new Image().src = viewSrc(pw);
    });
  }
}
vimg.addEventListener("load", () => viewer.classList.remove("loading"));

function openViewer(list, i) {
  if (!list || !list.length) return;
  // Two references, on purpose, because the viewer owes the page two different
  // things. V.list is the walk, and it must be private: following a placard's
  // cross-reference splices a painting into it, and the page's grid carries the
  // indexes its tiles had when it was rendered, so splicing a shared array would
  // leave every later tile opening its neighbour. V.src is that same page array,
  // which it re-reads each time a tile is clicked — so an edit has to be written
  // back there too, or closing and reopening shows the work as it was before.
  V.src = list;
  V.list = list.slice();
  viewer.classList.add("open");
  document.body.style.overflow = "hidden";
  showWork(i);
  wake();
  if (viewer.requestFullscreen) {
    viewer.requestFullscreen().then(() => { V.wasFullscreen = true; }).catch(() => {});
  }
}

function closeViewer() {
  if (!viewer.classList.contains("open")) return;
  viewer.classList.remove("open");
  document.body.style.overflow = "";
  vimg.removeAttribute("src");
  V.wasFullscreen = false;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && V.wasFullscreen) {
    V.wasFullscreen = false;
    closeViewer();
  }
});

$("#vprev").addEventListener("click", (e) => { e.stopPropagation(); showWork(V.i - 1); });
$("#vnext").addEventListener("click", (e) => { e.stopPropagation(); showWork(V.i + 1); });
$("#vclose").addEventListener("click", (e) => { e.stopPropagation(); closeViewer(); });
/* "i" means show me the placard, whatever the standing preference says — the same
   thing pressing "p" does when placards are off. The card's own ✕ folds it back to
   this pill, so the two are a pair. */
$("#plpill").addEventListener("click", (e) => {
  e.stopPropagation();
  setPlacards(true);
  setPlacardCollapsed(false);
});

document.addEventListener("keydown", (e) => {
  if (!viewer.classList.contains("open")) return;
  if (document.querySelector(".modal-backdrop")) return;  // a chooser/dialog is up — it owns the keys
  if (e.key === "ArrowRight") showWork(V.i + 1);
  else if (e.key === "ArrowLeft") showWork(V.i - 1);
  else if (e.key === "Escape") closeViewer();
  else if (e.key === "c" || e.key === "C") collectHotkey();
  else if (e.key >= "1" && e.key <= "9" && !e.metaKey && !e.ctrlKey && !e.altKey)
    hangHotkey(+e.key - 1);
  else if (e.key === "p" || e.key === "P") {
    // Turning placards on should actually show one, even if the last one was
    // folded away to its pill.
    const on = !placardsOn();
    setPlacards(on);
    if (on) sessionStorage.setItem("pl-collapsed", "0");
    syncPlacard();
  }
  else if (e.key === "f" || e.key === "F") {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else if (viewer.requestFullscreen)
      viewer.requestFullscreen().then(() => { V.wasFullscreen = true; }).catch(() => {});
  }
});

/* Brief confirmation drawn INSIDE the viewer, so it shows over the painting and
   even in true fullscreen (where page-level toasts aren't rendered). */
let vflashTimer = null;
function viewerFlash(msg) {
  let f = document.getElementById("vflash");
  if (!f) { f = document.createElement("div"); f.id = "vflash"; viewer.appendChild(f); }
  f.textContent = msg;
  f.classList.add("show");
  clearTimeout(vflashTimer);
  vflashTimer = setTimeout(() => f.classList.remove("show"), 2000);
}

/* ---- hotkey "c": add the painting on screen to a collection ---- */
function collectHotkey() {
  if (!canCurate()) { toast("Only curators and owners can build collections."); return; }
  const work = V.list[V.i];
  if (work) addWorkToCollection(work);
}

/* ---- hotkeys 1–9: hang the painting on screen in the museum, on that
   floor — a storey the museum doesn't have means the ground floor ---- */
async function hangHotkey(fi) {
  if (!isOwner()) { viewerFlash("Only the owner hangs the museum."); return; }
  const work = V.list[V.i];
  if (!work) return;
  try {
    const r = await api("/api/museum/hang", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [work.id], floor: fi || 0 }),
    });
    viewerFlash(r.added
      ? "✓ Hung in the museum — Floor " + (r.floor + 1) + ", room " + r.room +
        (fi && r.floor !== fi ? " (no Floor " + (fi + 1) + " yet)" : "") +
        ". Arrange it from the Museum page."
      : "Already hangs in the museum.");
  } catch (e) { viewerFlash("⚠ " + e.message); }
}

async function addWorkToCollection(work) {
  let mine;
  try { mine = (await api("/api/collections")).collections.filter((c) => c.can_edit); }
  catch (e) { toast(e.message); return; }

  const addOne = async (cid) => {
    try {
      const r = await api("/api/collection/" + encodeURIComponent(cid) + "/works", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [work.id] }),
      });
      viewerFlash("✓ Added to “" + r.collection.title + "”");
    } catch (e) { viewerFlash("⚠ " + e.message); }
  };

  if (!mine.length) newCollectionDialog((col) => addOne(col.id));  // none yet: make one, then add
  else if (mine.length === 1) addOne(mine[0].id);                 // exactly one: straight in
  else openCollectPicker(mine, work, addOne);                     // several: keyboard picker
}

/* Keyboard-navigable collection chooser: ↑/↓ move, Enter adds, Esc cancels.
   Uses capture-phase keys so it beats the viewer's own arrow/Escape handler. */
function openCollectPicker(collections, work, addOne) {
  const wrap = document.createElement("div");
  wrap.className = "modal-backdrop";
  wrap.innerHTML =
    '<div class="modal collect-picker"><h2>Add to collection</h2>' +
    '<p class="rp-sub">“' + esc(work.title || "This work") +
    '” — ↑ / ↓ to choose, Enter to add, Esc to cancel.</p>' +
    '<div class="addmenu-list">' +
    collections.map((c, i) =>
      '<button class="addmenu-item cp-row' + (i === 0 ? " active" : "") + '">' +
      esc(c.title) + ' <span class="tiny">' + c.count + "</span></button>").join("") +
    "</div></div>";
  (document.fullscreenElement || document.body).appendChild(wrap);

  const rows = Array.from(wrap.querySelectorAll(".cp-row"));
  let idx = 0;
  const paint = () => rows.forEach((r, i) => {
    r.classList.toggle("active", i === idx);
    if (i === idx) r.scrollIntoView({ block: "nearest" });
  });
  const close = () => { document.removeEventListener("keydown", onKey, true); wrap.remove(); };
  const choose = (i) => { close(); addOne(collections[i].id); };

  function onKey(e) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      idx = e.key === "ArrowDown" ? Math.min(rows.length - 1, idx + 1) : Math.max(0, idx - 1);
      paint(); e.preventDefault(); e.stopPropagation();
    } else if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); choose(idx); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
  }
  document.addEventListener("keydown", onKey, true);
  rows.forEach((r, i) => {
    r.addEventListener("mouseenter", () => { idx = i; paint(); });
    r.addEventListener("click", () => choose(i));
  });
  wrap.addEventListener("mousedown", (e) => { if (e.target === wrap) close(); });
}

viewer.addEventListener("pointermove", wake);

/* click the painting: toggle between fit-to-screen and 1:1 pixels. Bound to the
   stage, not the image, so a click while zoomed in still zooms back out even
   though panning has the pointer captured on the stage (which would otherwise
   swallow the image's click). */
/* Swap the fast screen-sized copy in #vimg for the work's full original, so a zoom
   is 1:1 with the file and not with the 2560px proxy. Lazy — nothing pulls the heavy
   original until a real zoom asks for it — and idempotent per painting. The proxy
   stays on screen (dimmed) while the original downloads, then swaps in from cache
   without a blank frame; `then` runs once #vimg is carrying it. On the public box the
   original is itself the reduced copy the publish step ships, so this is a no-op there.
   `quiet` skips the loading dim, for a pinch that shouldn't flicker mid-gesture. */
function hiRes(then, quiet) {
  const w = V.list[V.i];
  if (!w) return;
  if (hiResFor === w.id) { if (then) then(); return; }   // already the original
  const want = w.id, ticket = ++hiResReq;
  const stale = () => ticket !== hiResReq || !V.list[V.i] || V.list[V.i].id !== want;
  if (!quiet) viewer.classList.add("loading");
  const pre = new Image();
  pre.onload = () => {
    if (stale()) return;
    hiResFor = want;
    const run = () => {
      vimg.removeEventListener("load", run);
      viewer.classList.remove("loading");
      if (!stale() && then) then();
    };
    vimg.addEventListener("load", run);   // wait for the (cached) swap so sizes are right
    vimg.src = pre.src;
  };
  pre.onerror = () => {                    // original wouldn't load — zoom the proxy instead
    if (stale()) return;
    viewer.classList.remove("loading");
    if (then) then();
  };
  pre.src = origSrc(w);
}

vstage.addEventListener("click", (e) => {
  if (lastPointerType !== "mouse") return;   // a finger zooms by pinching, not tapping
  if (dragMoved) { dragMoved = false; return; }
  if (viewer.classList.contains("fit")) {
    if (e.target !== vimg) return;   // in fit view only the painting zooms in, not the letterbox
    const r = vimg.getBoundingClientRect();
    const s = Math.min(r.width / vimg.naturalWidth, r.height / vimg.naturalHeight);
    const dw = vimg.naturalWidth * s, dh = vimg.naturalHeight * s;
    const ox = r.left + (r.width - dw) / 2, oy = r.top + (r.height - dh) / 2;
    const fx = Math.max(0, Math.min(1, (e.clientX - ox) / dw));
    const fy = Math.max(0, Math.min(1, (e.clientY - oy) / dh));
    // Pull the original in first, then zoom to 1:1 with the point that was clicked.
    hiRes(() => {
      setFit(false);
      requestAnimationFrame(() => {
        vstage.scrollLeft = fx * vimg.clientWidth - vstage.clientWidth / 2;
        vstage.scrollTop = fy * vimg.clientHeight - vstage.clientHeight / 2;
      });
    });
  } else {
    setFit(true);   // zoomed in → any click zooms back out
  }
});

/* ---------- touch: pinch to zoom, drag to pan, swipe to walk ---------- */

/* A phone has no keyboard, no hover, and no filmstrip, so what your fingers do is
   the viewer's whole vocabulary there. Tap used to jump the painting to 1:1, which
   meant you couldn't touch it without it lurching at you.

   Now: pinch zooms, continuously, as far in as the pixels go; one finger pans what
   you've zoomed into; and a sideways drag walks to the next painting. Tap does
   nothing at all, which is the point — you can rest a thumb on a picture and just
   look at it.

   The mouse keeps its own model (click = 1:1, drag = pan) and the two never meet:
   only a click reaches `actual`, and only a finger reaches this transform. */
const VZ = { z: 1, x: 0, y: 0, sw: 0 };   // sw: how far a swipe has dragged so far
const vpoints = new Map();
let gesture = null, lastPointerType = "mouse";

function vzApply(animate) {
  vimg.style.transition = animate ? "transform .22s ease, opacity .15s" : "";
  vimg.style.transform = (VZ.z === 1 && !VZ.x && !VZ.y && !VZ.sw)
    ? ""
    : "translate(" + (VZ.x + VZ.sw) + "px," + VZ.y + "px) scale(" + VZ.z + ")";
}

function vzReset(animate) {
  VZ.z = 1; VZ.x = 0; VZ.y = 0; VZ.sw = 0;
  viewer.classList.remove("zoomed");
  vzApply(animate);
}

/* Where the paint actually is. #vimg fills the stage and object-fit: scale-down
   letterboxes the painting inside it, so the element's own box says nothing about
   the picture's edges — and the pan limits are about the picture. */
function paintedBox() {
  const r = vstage.getBoundingClientRect();
  const nw = vimg.naturalWidth, nh = vimg.naturalHeight;
  if (!nw || !nh) return { w: r.width, h: r.height, stage: r, scale: 1 };
  const s = Math.min(1, Math.min(r.width / nw, r.height / nh));   // = scale-down
  return { w: nw * s, h: nh * s, stage: r, scale: s };
}

// Far enough in to read the brushwork: 1:1 with the pixels we actually hold. A
// small painting still gets a little magnification rather than none.
function vzMax() {
  const s = paintedBox().scale;
  return Math.max(2, Math.min(8, s ? 1 / s : 4));
}

// The painting can only travel as far as its own overhang, so it can't be shoved
// off into the letterbox and lost.
function vzClamp() {
  const b = paintedBox();
  const mx = Math.max(0, (b.w * VZ.z - b.stage.width) / 2);
  const my = Math.max(0, (b.h * VZ.z - b.stage.height) / 2);
  VZ.x = Math.max(-mx, Math.min(mx, VZ.x));
  VZ.y = Math.max(-my, Math.min(my, VZ.y));
}

function vzZoomTo(z, cx, cy) {
  const b = paintedBox();
  const z0 = VZ.z;
  z = Math.max(1, Math.min(vzMax(), z));
  if (z === z0) return;
  // Whatever is under the fingers stays under the fingers.
  const px = cx - (b.stage.left + b.stage.width / 2);
  const py = cy - (b.stage.top + b.stage.height / 2);
  VZ.x = px - (px - VZ.x) * (z / z0);
  VZ.y = py - (py - VZ.y) * (z / z0);
  VZ.z = z;
  vzClamp();
  viewer.classList.toggle("zoomed", VZ.z > 1);
  vzApply(false);
}

vstage.addEventListener("pointerdown", (e) => {
  lastPointerType = e.pointerType;
  if (e.pointerType === "mouse") return;
  vpoints.set(e.pointerId, { x: e.clientX, y: e.clientY });
  // Capture so a finger that slides off the edge still finishes its gesture. It
  // can throw if that pointer is already gone by the time we get here.
  try { vstage.setPointerCapture(e.pointerId); } catch (_) { /* nothing to hold */ }
  if (vpoints.size === 2) {
    const [a, b] = [...vpoints.values()];
    gesture = { kind: "pinch", d: Math.hypot(a.x - b.x, a.y - b.y), z: VZ.z };
    // A pinch is a real look: quietly swap the full original in so it can go past
    // the proxy's 1:1. object-fit keeps the on-screen size identical through the
    // swap, so nothing jumps — the picture just sharpens and can zoom further.
    hiRes(null, true);
  } else if (vpoints.size === 1) {
    // Undecided until it moves: a drag on an unzoomed painting is a walk to the
    // next one, but only once it proves it's going sideways.
    gesture = { kind: VZ.z > 1 ? "pan" : "maybe", x: e.clientX, y: e.clientY,
                ox: VZ.x, oy: VZ.y };
  }
});

vstage.addEventListener("pointermove", (e) => {
  if (!vpoints.has(e.pointerId)) return;
  vpoints.set(e.pointerId, { x: e.clientX, y: e.clientY });
  wake();
  if (!gesture) return;
  if (gesture.kind === "pinch") {
    if (vpoints.size >= 2) {
      const [a, b] = [...vpoints.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (gesture.d > 0)
        vzZoomTo(gesture.z * (d / gesture.d), (a.x + b.x) / 2, (a.y + b.y) / 2);
    }
    return;
  }
  const dx = e.clientX - gesture.x, dy = e.clientY - gesture.y;
  if (gesture.kind === "maybe") {
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
    // Decided once and for all, so a wandering finger can't turn a walk into a
    // pan halfway through.
    gesture.kind = Math.abs(dx) > Math.abs(dy) ? "swipe" : "still";
  }
  if (gesture.kind === "swipe") {
    VZ.sw = dx;                       // the painting follows the finger
    vzApply(false);
  } else if (gesture.kind === "pan") {
    VZ.x = gesture.ox + dx;
    VZ.y = gesture.oy + dy;
    vzClamp();
    vzApply(false);
  }
});

function endTouch(e) {
  if (!vpoints.has(e.pointerId)) return;
  vpoints.delete(e.pointerId);
  if (gesture && gesture.kind === "swipe") {
    const dx = VZ.sw;
    VZ.sw = 0;
    // A walk is a shove, not a twitch — a fifth of the screen, and never so far
    // that a big phone makes it work.
    const far = Math.abs(dx) > Math.min(90, vstage.clientWidth * 0.2);
    if (far && V.list.length > 1) showWork(V.i + (dx < 0 ? 1 : -1));
    else vzApply(true);               // not far enough: let it fall back
  }
  if (!vpoints.size) {
    gesture = null;
  } else if (vpoints.size === 1) {
    // A pinch that lost a finger carries on as a pan from where the other one is,
    // rather than jumping because the anchor changed.
    const [p] = [...vpoints.values()];
    gesture = { kind: VZ.z > 1 ? "pan" : "still", x: p.x, y: p.y, ox: VZ.x, oy: VZ.y };
  }
}
["pointerup", "pointercancel"].forEach((ev) => vstage.addEventListener(ev, endTouch));

// A rotated phone changes what "fitted" means, so anything zoomed is now framed
// against a box that no longer exists.
window.addEventListener("resize", () => { if (VZ.z > 1 || VZ.x || VZ.y) vzReset(false); });

/* drag to pan at 1:1 (mouse; touch has its own model above) */
vstage.addEventListener("pointerdown", (e) => {
  if (e.pointerType !== "mouse" || !viewer.classList.contains("actual")) return;
  dragState = { x: e.clientX, y: e.clientY, l: vstage.scrollLeft, t: vstage.scrollTop };
  dragMoved = false;
  vstage.classList.add("dragging");
  vstage.setPointerCapture(e.pointerId);
});
vstage.addEventListener("pointermove", (e) => {
  if (!dragState) return;
  const dx = e.clientX - dragState.x, dy = e.clientY - dragState.y;
  if (Math.abs(dx) + Math.abs(dy) > 6) dragMoved = true;
  vstage.scrollLeft = dragState.l - dx;
  vstage.scrollTop = dragState.t - dy;
});
["pointerup", "pointercancel"].forEach((ev) =>
  vstage.addEventListener(ev, () => { dragState = null; vstage.classList.remove("dragging"); }));

/* ============================== boot ============================== */
boot();
