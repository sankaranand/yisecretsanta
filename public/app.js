import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const CFG = window.YI_CONFIG || {};
const sb = createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});

const $app = document.getElementById("app");
const S = {
  session: null, state: null, view: "home",
  login: { step: "email", email: "", error: "", busy: false, resendAt: 0 },
  directory: null, msgs: null, thread: "child",
  admin: { tab: "people", users: null, pairs: null, reported: null },
};

/* ---------------- helpers ---------------- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const IST = "Asia/Kolkata";
const fmtDate = (d, withTime = false) => d ? new Intl.DateTimeFormat("en-IN", {
  timeZone: IST, weekday: withTime ? "short" : undefined, day: "numeric", month: "short",
  ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
}).format(new Date(d)) : "";
const fmtStamp = (d) => new Intl.DateTimeFormat("en-IN", { timeZone: IST, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(d));
const inr = (n) => "₹" + Number(n).toLocaleString("en-IN");
const initials = (n) => (n || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
const toLocalInput = (d) => {
  if (!d) return "";
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: IST, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(d));
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g("year")}-${g("month")}-${g("day")}T${g("hour")}:${g("minute")}`;
};
const fromLocalInput = (v) => (v ? `${v}:00+05:30` : null);
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : null);
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };

let toastTimer;
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}
function errText(e) { return (e && (e.message || e.error_description)) || "Something went wrong. Check your connection and try again."; }

async function rpc(name, args) {
  const { data, error } = await sb.rpc(name, args || {});
  if (error) throw error;
  return data;
}
function notify(body) { sb.functions.invoke("notify", { body }).catch(() => {}); }

function confirmDialog({ title, text, ok = "Confirm", danger = false, typeToConfirm = "" }) {
  return new Promise((resolve) => {
    const d = document.createElement("dialog");
    d.innerHTML = `<h2>${esc(title)}</h2><p>${text}</p>
      ${typeToConfirm ? `<label for="dlg-type">Type <b>${esc(typeToConfirm)}</b> to confirm</label>
        <input id="dlg-type" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false">` : ""}
      <div class="row"><button class="btn secondary" value="no">Cancel</button>
      <button class="btn ${danger ? "danger" : ""}" value="yes" ${typeToConfirm ? "disabled" : ""}>${esc(ok)}</button></div>`;
    document.body.appendChild(d);
    const okBtn = d.querySelector('button[value="yes"]');
    const typed = d.querySelector("#dlg-type");
    const matches = () => !typeToConfirm || typed.value.trim().toUpperCase() === typeToConfirm;
    if (typed) typed.addEventListener("input", () => { okBtn.disabled = !matches(); });
    d.addEventListener("click", (e) => {
      const v = e.target.closest("button")?.value;
      if (!v || (v === "yes" && !matches())) return;
      d.close(); d.remove(); resolve(v === "yes");
    });
    d.addEventListener("cancel", () => { d.remove(); resolve(false); });
    d.showModal();
    (typed || d.querySelector('button[value="no"]')).focus();
  });
}

/* ---------------- data ---------------- */
async function loadState() {
  S.state = await rpc("get_my_state");
  return S.state;
}

/* ---------------- routing ---------------- */
function setView(v) { location.hash = "#/" + v; }
window.addEventListener("hashchange", () => { S.view = (location.hash.slice(2) || "home"); render(); });
S.view = location.hash.slice(2) || "home";

/* ---------------- render ---------------- */
// true while the person has typed something into a form that isn't saved yet
let dirty = false;
const isBusyTyping = () => dirty || !!document.activeElement?.closest?.("form[data-form]");

function render() {
  dirty = false;
  if (!S.session) return renderLogin();
  const st = S.state;
  if (!st) { $app.innerHTML = `<div class="boot">Loading…</div>`; return; }
  const p = st.profile;
  if (!p.full_name) return renderProfileForm(true);
  if (p.status === "pending") return renderShell(pendingView(), false);
  if (p.status === "rejected") return renderShell(rejectedView(), false);

  const allowed = tabsFor(st).map((t) => t.id);
  if (!allowed.includes(S.view)) S.view = "home";
  const body = {
    home: homeView, wishlists: directoryView, messages: messagesView, admin: adminView, profile: () => profileFormHtml(false),
  }[S.view]();
  renderShell(body, true);
  afterRender();
}

function tabsFor(st) {
  const g = st.game, p = st.profile;
  const t = [{ id: "home", label: "Home", icon: iconHome }];
  if (st.joined || p.is_admin) t.push({ id: "wishlists", label: "Wishlists", icon: iconGift });
  if (st.joined && g && g.status !== "open") t.push({ id: "messages", label: "Messages", icon: iconChat });
  if (p.is_admin) t.push({ id: "admin", label: "Admin", icon: iconKey });
  t.push({ id: "profile", label: "Profile", icon: iconUser, hidden: true });
  return t;
}

function renderShell(body, withTabs) {
  const st = S.state;
  const gameTitle = (st && st.profile.status === "approved" && st.game?.title) || "Chris Mother Chris Child";
  document.title = `${gameTitle} · ${CFG.CHAPTER || "Yi"}`;
  const tabs = withTabs ? tabsFor(st).filter((t) => !t.hidden) : [];
  $app.innerHTML = `
    <header class="topbar"><div class="inner">
      <div><div class="chapter">${esc(CFG.CHAPTER || "Yi")}</div><div class="apptitle" title="${esc(gameTitle)}">${esc(gameTitle)}</div></div>
      <div class="spacer"></div>
      <button class="linkbtn" data-act="logout">Log out</button>
    </div></header>
    <main>${body}</main>
    ${tabs.length > 1 ? `<nav class="tabs" aria-label="Sections">${tabs.map((t) => `
      <a href="#/${t.id}" ${S.view === t.id ? 'aria-current="page"' : ""}>${t.icon}${t.label}</a>`).join("")}</nav>` : ""}`;
}

/* ---------- login ---------- */
function renderLogin() {
  const L = S.login;
  const form = L.step === "email" ? `
    <form class="panel" data-form="email" novalidate>
      <h2>Log in or register</h2>
      <p class="muted small" style="margin-top:6px">We'll email you a 6-digit code. No password needed.</p>
      <label for="em">Email address</label>
      <input id="em" name="email" type="email" autocomplete="email" inputmode="email" required value="${esc(L.email)}" placeholder="you@example.com">
      ${L.error ? `<div class="error">${esc(L.error)}</div>` : ""}
      <button class="btn block" style="margin-top:16px" ${L.busy ? "disabled" : ""}>${L.busy ? "Sending…" : "Email me a code"}</button>
    </form>` : `
    <form class="panel" data-form="code" novalidate>
      <h2>Check your email</h2>
      <p class="muted small" style="margin-top:6px">Enter the code we sent to <b>${esc(L.email)}</b>. It can take a minute; check spam too.</p>
      <label for="cd">Code</label>
      <input id="cd" name="code" class="code-input" inputmode="numeric" autocomplete="one-time-code" maxlength="10" required>
      ${L.error ? `<div class="error">${esc(L.error)}</div>` : ""}
      <button class="btn block" style="margin-top:16px" ${L.busy ? "disabled" : ""}>${L.busy ? "Checking…" : "Log in"}</button>
      <div class="row" style="justify-content:space-between;margin-top:12px">
        <button type="button" class="linkbtn small" data-act="change-email">Use a different email</button>
        <button type="button" class="linkbtn small" data-act="resend">Send a new code</button>
      </div>
    </form>`;
  $app.innerHTML = `
    <div class="welcome">
      <div class="hero"><div class="ribbon" aria-hidden="true"></div><div class="inner">
        <div class="chapter">${esc(CFG.CHAPTER || "Yi")}</div>
        <h1>Chris Mother<br>Chris Child</h1>
        <p>Our Christmas gift exchange. Join in, share a wishlist, and find out who you're shopping for.</p>
      </div></div>
      <div class="form">${form}</div>
    </div>`;
  const first = $app.querySelector(L.step === "email" ? "#em" : "#cd");
  if (first) first.focus();
}

async function sendCode(email) {
  const L = S.login;
  L.busy = true; L.error = ""; renderLogin();
  const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
  L.busy = false;
  if (error) { L.error = /rate|seconds/i.test(error.message) ? "Please wait a minute before asking for another code." : errText(error); }
  else { L.step = "code"; L.email = email; L.resendAt = Date.now() + 60000; }
  renderLogin();
}

/* ---------- profile ---------- */
function profileFormHtml(first) {
  const p = S.state.profile;
  return `
    <form class="panel" data-form="profile" novalidate>
      <h2>${first ? "Tell us who you are" : "Your details"}</h2>
      <p class="muted small" style="margin-top:6px">${first ? "Your name is what other members see in the wishlists." : `Logged in as ${esc(p.email)}`}</p>
      <label for="fn">Full name</label>
      <input id="fn" name="full_name" type="text" autocomplete="name" required maxlength="80" value="${esc(p.full_name)}">
      <label for="mb">Mobile number <span class="opt">(optional, only organisers see it)</span></label>
      <input id="mb" name="mobile" type="tel" autocomplete="tel" maxlength="20" value="${esc(p.mobile || "")}">
      <div class="error" hidden></div>
      <button class="btn block" style="margin-top:18px">${first ? "Continue" : "Save details"}</button>
    </form>`;
}
function renderProfileForm(first) {
  renderShell(profileFormHtml(first), false);
  document.getElementById("fn")?.focus();
}

function pendingView() {
  return `<div class="panel"><h1>Thanks, ${esc(S.state.profile.full_name.split(" ")[0])}</h1>
    <p style="margin-top:10px">Your registration is with the organisers for approval. We'll email you once you're in, and then you can join the game.</p>
    <button class="btn secondary" data-act="refresh">Check again</button></div>`;
}
function rejectedView() {
  return `<div class="panel"><h1>Registration not approved</h1>
    <p style="margin-top:10px">This app is for ${esc(CFG.CHAPTER || "Yi")} members. If you think this is a mistake, contact the chapter organisers.</p></div>`;
}

/* ---------- home ---------- */
function timelineHtml(g) {
  const now = Date.now();
  const steps = [
    { when: g.opt_in_closes_at, what: "Last day to join and add your wishlist", done: g.status !== "open" || (g.opt_in_closes_at && now > Date.parse(g.opt_in_closes_at)) },
    { when: g.draw_at, what: "The draw: you'll see your Chris Child here", done: g.status !== "open" },
    { when: g.event_at, what: `${g.event_label || "Christmas event"}${g.venue ? ", " + g.venue : ""}: gifts and the big reveal`, done: g.status === "complete", time: true },
  ].filter((s) => s.when);
  let nowSet = false;
  return `<ol class="timeline">${steps.map((s) => {
    let cls = s.done ? "done" : "";
    if (!s.done && !nowSet) { cls = "now"; nowSet = true; }
    return `<li class="${cls}"><span class="mark" aria-hidden="true"></span>
      <div class="when">${esc(fmtDate(s.when, s.time))}</div><div class="what">${esc(s.what)}</div></li>`;
  }).join("")}</ol>`;
}

function homeView() {
  const st = S.state, g = st.game, p = st.profile;
  if (!g) return `<div class="panel"><h1>No game running</h1><p class="muted" style="margin-top:8px">Check back closer to Christmas.</p></div>`;
  const budget = g.budget_min || g.budget_max
    ? `<p class="small muted" style="margin:12px 0 0">Gift budget: <b style="color:var(--pine)">${g.budget_min ? inr(g.budget_min) : ""}${g.budget_min && g.budget_max ? " to " : ""}${g.budget_max ? inr(g.budget_max) : ""}</b></p>` : "";
  const schedule = `<div class="section"><h2>Key dates</h2><div class="panel">${timelineHtml(g)}${budget}
    ${g.notes ? `<p class="small" style="margin:10px 0 0">${esc(g.notes)}</p>` : ""}</div></div>`;

  let main = "";
  if (g.status === "open") {
    if (!st.joined) {
      main = g.opt_in_open ? `
        <div class="callout"><h1>Join ${esc(g.title)}</h1>
          <p style="margin-top:10px">Once you're in, you can list up to 5 gift ideas. On ${esc(fmtDate(g.draw_at) || "draw day")} you'll be matched with a Chris Child to buy for. Who your Chris Mother is stays a secret until the ${esc(g.event_label || "Christmas event")}.</p>
          <button class="btn" data-act="join">Join the game</button>
          <p class="small muted" style="margin:12px 0 0">${g.participant_count} ${g.participant_count === 1 ? "member has" : "members have"} joined so far.</p></div>`
        : `<div class="panel"><h1>Entries are closed</h1><p class="muted" style="margin-top:8px">The last day to join was ${esc(fmtDate(g.opt_in_closes_at))}.</p></div>`;
    } else {
      main = `<div class="ok-note"><h2>You're in the draw for ${esc(g.title)}, ${esc(p.full_name.split(" ")[0])}</h2>
        <p class="small" style="margin:6px 0 0">${g.participant_count} members have joined. You can withdraw any time before the draw.
        <button class="linkbtn small" data-act="leave">Withdraw from the game</button></p></div>
        ${myWishlistHtml()}`;
    }
  } else if (!st.joined) {
    main = `<div class="panel"><h1>The draw has happened</h1><p class="muted" style="margin-top:8px">Entries for ${esc(g.title)} are closed. See you at the next one!</p></div>`;
  } else {
    main = childTagHtml() + `
      <div class="section"><h2>Your Chris Mother</h2><div class="panel">
        <p>Someone is shopping for you. You'll find out who at the ${esc(g.event_label || "Christmas event")}.</p>
        ${g.status === "drawn" && st.has_mother ? `<button class="btn secondary sm" data-act="go-thread" data-t="mother">Send an anonymous message</button>` : ""}
      </div></div>` + myWishlistHtml();
    if (g.status === "complete") main = `<div class="ok-note" style="margin-bottom:16px"><h2>Thanks for playing!</h2><p class="small" style="margin:6px 0 0">${esc(g.title)} is complete.</p></div>` + main;
  }
  return main + schedule + `<p class="small muted" style="margin-top:24px">Logged in as ${esc(p.full_name)} (${esc(p.email)}). <button class="linkbtn small" data-act="go" data-v="profile">Edit my details</button></p>`;
}

function wishItemsHtml(list, opts = {}) {
  if (!list.length) return `<p class="${opts.tag ? "empty" : "muted small"}" style="margin:0">${opts.empty || "No wishes added yet."}</p>`;
  if (opts.tag) return `<ol>${list.map((w) => `<li>${esc(w.name)}${safeUrl(w.url) ? ` · <a href="${esc(w.url)}" target="_blank" rel="noopener noreferrer">${esc(hostOf(w.url))}</a>` : ""}</li>`).join("")}</ol>`;
  return `<ul class="wishes">${list.map((w, i) => `<li><span class="n">${i + 1}</span><div class="txt">${esc(w.name)}
    ${safeUrl(w.url) ? `<a href="${esc(w.url)}" target="_blank" rel="noopener noreferrer">${esc(w.url)}</a>` : ""}</div>
    ${opts.edit ? `<div class="acts"><button class="linkbtn" data-act="wish-edit" data-id="${w.id}">Edit</button><button class="linkbtn" data-act="wish-del" data-id="${w.id}">Remove</button></div>` : ""}</li>`).join("")}</ul>`;
}

function childTagHtml() {
  const c = S.state.child;
  if (!c) return `<div class="panel"><h2>Your Chris Child</h2><p class="muted" style="margin-top:8px">No Chris Child assigned. Please contact the organisers.</p></div>`;
  const first = !localStorage.getItem("yi-seen-child");
  if (first) localStorage.setItem("yi-seen-child", "1");
  return `<h2 style="margin-bottom:10px">Your Chris Child</h2>
    <div class="tag-wrap"><div class="tag ${first ? "reveal" : ""}">
      <div class="to">To</div><div class="name">${esc(c.full_name)}</div>
      ${wishItemsHtml(c.wishlist, { tag: true, empty: "They haven't added any wishes yet. Check back later, or send them a message." })}
    </div></div>
    ${S.state.game.status === "drawn" ? `<div class="row" style="margin-top:14px"><button class="btn sm" data-act="go-thread" data-t="child">Message ${esc(c.full_name.split(" ")[0])} anonymously</button></div>` : ""}`;
}

function myWishlistHtml() {
  const st = S.state, list = st.wishlist || [];
  const canEdit = st.game.status !== "complete";
  const editing = S.editWish;
  const showForm = canEdit && (editing || (list.length < 5 && (S.addingWish || list.length === 0)));
  const addBtn = canEdit && !showForm && list.length < 5 ? `<button class="btn secondary sm" style="margin-top:14px" data-act="wish-add">Add another wish (${list.length} of 5)</button>` : "";
  const form = showForm ? `
    <form data-form="wish" class="${list.length ? "section" : ""}" style="${list.length ? "margin-top:14px;padding-top:14px;border-top:1px solid var(--line)" : ""}" novalidate>
      <input type="hidden" name="id" value="${esc(editing?.id || "")}">
      <label for="wn" style="margin-top:0">${editing ? "Edit wish" : `Add a wish (${list.length} of 5)`}</label>
      <input id="wn" name="name" type="text" maxlength="120" required placeholder="e.g. A good fountain pen" value="${esc(editing?.name || "")}">
      <label for="wu">Link <span class="opt">(optional)</span></label>
      <input id="wu" name="url" type="url" inputmode="url" maxlength="600" placeholder="https://" value="${esc(editing?.url || "")}">
      <div class="error" hidden></div>
      <div class="row" style="margin-top:14px"><button class="btn sm">${editing ? "Save wish" : "Add wish"}</button>
      ${editing || list.length ? `<button type="button" class="btn secondary sm" data-act="wish-cancel">Cancel</button>` : ""}</div>
    </form>` : "";
  return `<div class="section"><h2>My wishlist</h2>
    <p class="small muted">Optional. Your Chris Mother sees this, and so does everyone in the game.</p>
    <div class="panel">${wishItemsHtml(list, { edit: canEdit, empty: "Nothing yet. Add up to 5 gift ideas." })}${form}${addBtn}</div></div>`;
}

/* ---------- directory ---------- */
function directoryView() {
  if (!S.directory) { loadDirectory(); return `<p class="muted">Loading wishlists…</p>`; }
  const list = S.directory;
  return `<h1>Wishlists</h1>
    <p class="muted" style="margin:6px 0 14px">${list.length} ${list.length === 1 ? "member is" : "members are"} in the game. Tap a name to see their wishes.</p>
    <input type="text" data-act="filter" placeholder="Search by name" aria-label="Search by name" style="margin-bottom:12px">
    <ul class="people">${list.map((m) => `<li data-name="${esc(m.full_name.toLowerCase())}"><details>
      <summary><span class="avatar" aria-hidden="true">${esc(initials(m.full_name))}</span>
      <span class="who">${esc(m.full_name)}${m.is_me ? ' <span class="pill">You</span>' : ""}</span>
      <span class="count">${m.wishlist.length} ${m.wishlist.length === 1 ? "wish" : "wishes"}</span></summary>
      <div class="body">${wishItemsHtml(m.wishlist)}</div></details></li>`).join("")}</ul>`;
}
async function loadDirectory() {
  try { S.directory = await rpc("get_directory"); } catch (e) { toast(errText(e)); S.directory = []; }
  if (S.view === "wishlists") render();
}

/* ---------- messages ---------- */
function messagesView() {
  const g = S.state.game;
  if (!S.msgs) { loadMessages(); return `<p class="muted">Loading messages…</p>`; }
  const t = S.thread;
  const list = S.msgs[t] || [];
  const childName = S.state.child?.full_name || "your Chris Child";
  const label = t === "child" ? childName : "your Chris Mother";
  const canSend = g.status === "drawn" && (t === "child" ? !!S.state.child : S.state.has_mother);
  return `<h1>Messages</h1>
    <p class="small muted" style="margin:6px 0 14px">${t === "child"
      ? `${esc(childName)} won't know these are from you.`
      : "Your Chris Mother knows who you are, but you'll only find out who they are at the event."}
      Organisers only see a message if the person who received it reports it.</p>
    <div class="seg" role="group" aria-label="Choose conversation">
      <button data-act="thread" data-t="child" aria-pressed="${t === "child"}">My Chris Child</button>
      <button data-act="thread" data-t="mother" aria-pressed="${t === "mother"}">My Chris Mother</button>
    </div>
    <div class="thread">${list.length ? list.map((m) => m.hidden
      ? `<div class="bubble ${m.mine ? "mine" : "theirs"} removed">Message removed by the organisers</div>`
      : `<div class="bubble ${m.mine ? "mine" : "theirs"}">${esc(m.body)}<div class="meta"><span>${m.mine ? "You" : (t === "child" ? esc(childName.split(" ")[0]) : "Chris Mother")} · ${esc(fmtStamp(m.created_at))}</span>
        ${!m.mine ? (m.reported ? "<span>Reported</span>" : `<button class="linkbtn" data-act="report" data-id="${m.id}">Report</button>`) : ""}</div></div>`).join("")
      : `<p class="muted small">No messages yet. Say hello to ${esc(label)}${t === "child" ? ", or ask what they'd love as a gift" : ""}.</p>`}</div>
    ${canSend ? `<form class="composer" data-form="msg" novalidate>
      <textarea name="body" maxlength="1000" required aria-label="Message to ${esc(label)}" placeholder="Write to ${esc(label)}…"></textarea>
      <button class="btn">Send</button></form>` : `<p class="small muted">Messaging is closed.</p>`}`;
}
async function loadMessages() {
  try { S.msgs = await rpc("get_my_messages"); } catch (e) { toast(errText(e)); S.msgs = { child: [], mother: [] }; }
  if (S.view === "messages") { render(); scrollThread(); }
}
function scrollThread() { const c = document.querySelector(".composer"); if (c) c.scrollIntoView({ block: "end" }); }

/* ---------- admin ---------- */
function adminView() {
  const A = S.admin, g = S.state.game;
  const tabs = [["people", "Members"], ["game", "Settings"], ["draw", "Draw"], ["pairs", "Pairings"], ["reports", "Reports"]];
  const nav = `<div class="adm-nav noprint" role="group" aria-label="Admin sections">${tabs.map(([id, l]) =>
    `<button data-act="adm-tab" data-t="${id}" aria-pressed="${A.tab === id}">${l}</button>`).join("")}</div>`;
  let body = "";
  if (A.tab === "people") body = adminPeople();
  if (A.tab === "game") body = adminGame(g);
  if (A.tab === "draw") body = adminDraw(g);
  if (A.tab === "pairs") body = adminPairs();
  if (A.tab === "reports") body = adminReports();
  return `<h1 class="noprint" style="margin-bottom:12px">Admin</h1>${nav}<div class="section" style="margin-top:14px">${body}</div>`;
}

function adminPeople() {
  if (!S.admin.users) { loadAdmin("users"); return `<p class="muted">Loading members…</p>`; }
  const g = S.state.game;
  const users = S.admin.users;
  const pending = users.filter((u) => u.status === "pending");
  const row = (u) => `<li><div class="top"><span class="nm">${esc(u.full_name || "(no name yet)")}</span>
      ${u.is_admin ? '<span class="pill orange">Super admin</span>' : ""}
      ${u.status === "pending" ? '<span class="pill orange">Waiting</span>' : u.status === "rejected" ? '<span class="pill red">Rejected</span>' : ""}
      ${u.joined ? `<span class="pill green">In game · ${u.wish_count} ${u.wish_count === 1 ? "wish" : "wishes"}</span>` : ""}</div>
    <div class="small muted">${esc(u.email)}${u.mobile ? " · " + esc(u.mobile) : ""}</div>
    ${u.id === S.state.profile.id ? "" : `<div class="acts">
      ${u.status !== "approved" ? `<button class="linkbtn" data-act="u-status" data-id="${u.id}" data-s="approved">Approve</button>` : ""}
      ${u.status === "pending" ? `<button class="linkbtn warn" data-act="u-status" data-id="${u.id}" data-s="rejected">Reject</button>` : ""}
      ${u.status === "approved" && !u.joined ? `<button class="linkbtn warn" data-act="u-status" data-id="${u.id}" data-s="rejected">Revoke access</button>` : ""}
      ${u.status === "approved" ? `<button class="linkbtn" data-act="u-admin" data-id="${u.id}" data-on="${!u.is_admin}">${u.is_admin ? "Remove super admin" : "Make super admin"}</button>` : ""}
      ${u.joined && g.status !== "complete" ? `<button class="linkbtn warn" data-act="u-remove" data-id="${u.id}" data-n="${esc(u.full_name)}">Remove from game</button>` : ""}
    </div>`}</li>`;
  return `${pending.length ? `<h2>Waiting for approval (${pending.length})</h2><div class="panel" style="margin:10px 0 22px"><ul class="ulist">${pending.map(row).join("")}</ul></div>` : ""}
    <h2>All members (${users.length})</h2>
    <p class="small muted" style="margin-top:4px">${users.filter((u) => u.joined).length} in the game. Mobile numbers are visible only here.</p>
    <div class="panel" style="margin-top:10px"><ul class="ulist">${users.filter((u) => u.status !== "pending").map(row).join("") || '<li class="muted">No members yet.</li>'}</ul></div>`;
}

function adminGame(g) {
  return `<form class="panel" data-form="game" novalidate>
    <h2>Game settings</h2>
    <p class="small muted" style="margin-top:4px">All times are India time. Members see these dates on their home screen.</p>
    <label for="gt">Game name</label><input id="gt" name="title" type="text" value="${esc(g.title)}">
    <label for="gc">Last day to join</label><input id="gc" name="opt_in_closes_at" type="datetime-local" value="${toLocalInput(g.opt_in_closes_at)}">
    <label for="gd">Draw date <span class="opt">(shown to members; you still press Draw yourself)</span></label><input id="gd" name="draw_at" type="datetime-local" value="${toLocalInput(g.draw_at)}">
    <label for="ge">Event date and time</label><input id="ge" name="event_at" type="datetime-local" value="${toLocalInput(g.event_at)}">
    <div class="grid2"><div><label for="gl">Event name</label><input id="gl" name="event_label" type="text" placeholder="Christmas lunch" value="${esc(g.event_label || "")}"></div>
    <div><label for="gv">Venue</label><input id="gv" name="venue" type="text" value="${esc(g.venue || "")}"></div></div>
    <div class="grid2"><div><label for="bmin">Budget from (₹)</label><input id="bmin" name="budget_min" type="number" min="0" step="100" value="${g.budget_min ?? ""}"></div>
    <div><label for="bmax">Budget up to (₹)</label><input id="bmax" name="budget_max" type="number" min="0" step="100" value="${g.budget_max ?? ""}"></div></div>
    <label for="gn">Note for members <span class="opt">(optional)</span></label><textarea id="gn" name="notes" maxlength="500">${esc(g.notes || "")}</textarea>
    <button class="btn" style="margin-top:16px">Save settings</button>
  </form>
  <div class="panel"><h2>Finish and next year</h2>
    ${g.status === "drawn" ? `<p class="small" style="margin-top:6px">After the event, mark the game complete. Messaging closes; members keep seeing their Chris Child.</p><button class="btn secondary sm" data-act="complete">Mark game complete</button>` : ""}
    ${g.status === "complete" ? `<p class="small" style="margin-top:6px">Start a fresh game. Members stay registered but join again and write new wishlists.</p>
      <label for="ng">New game name</label><input id="ng" type="text" value="Chris Mother Chris Child ${new Date().getFullYear() + (new Date().getMonth() >= 6 ? 1 : 0)}">
      <button class="btn sm" style="margin-top:12px" data-act="new-game">Start new game</button>` : ""}
    ${g.status === "open" ? `<p class="small muted" style="margin-top:6px">Available after the draw.</p>` : ""}
  </div>`;
}

function adminDraw(g) {
  if (g.status === "open") return `<div class="panel"><h2>Draw</h2>
    <p style="margin-top:8px"><b>${g.participant_count}</b> members are in the game. ${g.opt_in_open ? `Entries are still open until ${esc(fmtDate(g.opt_in_closes_at, true))}.` : "Entries are closed."}</p>
    <p class="small muted">The draw puts everyone in one shuffled circle: nobody gets themselves and no two people get each other. Entries and withdrawals close, and every participant gets an email.</p>
    <button class="btn" data-act="draw" ${g.participant_count < 3 ? "disabled" : ""}>Draw now</button>
    ${g.participant_count < 3 ? `<p class="small error">At least 3 participants are needed.</p>` : ""}</div>`;
  return `<div class="panel"><h2>Draw done</h2>
    <p style="margin-top:8px">Drawn on ${esc(fmtDate(g.drawn_at, true))} with ${g.participant_count} participants.</p>
    ${g.status === "drawn" ? `<p class="small muted">If you drew by mistake, you can undo it until the first message is sent.</p>
      <button class="btn danger sm" data-act="undo-draw">Undo draw</button>` : ""}</div>`;
}

function adminPairs() {
  const g = S.state.game;
  if (g.status === "open") return `<div class="panel"><p>Pairings appear after the draw.</p></div>`;
  if (!S.admin.pairs) { loadAdmin("pairs"); return `<p class="muted">Loading…</p>`; }
  const P = S.admin.pairs;
  const blindBox = `<div class="panel noprint"><label class="switch"><input type="checkbox" data-act="blind" ${S.state.profile.blind_mode ? "checked" : ""}>
    <span><b>Blind mode</b><br><span class="small muted">Hides all pairings from you so you don't find out your own Chris Mother. Turn it off on event day to run the reveal.</span></span></label></div>`;
  if (P.blind) return blindBox + `<div class="panel"><p style="margin:0">Pairings are hidden while blind mode is on.</p></div>`;
  return blindBox + `<div class="panel"><div class="row noprint" style="justify-content:space-between;margin-bottom:8px"><h2>Pairings (${P.pairs.length})</h2>
    <button class="btn secondary sm" data-act="print">Print</button></div>
    <h2 class="print-only">${esc(g.title)}: pairings</h2>
    <table class="pairs"><thead><tr><th>Chris Mother</th><th>Chris Child</th><th>Messages</th></tr></thead>
    <tbody>${P.pairs.map((r) => `<tr><td>${esc(r.mother)}</td><td>${esc(r.child)}</td><td>${r.messages}</td></tr>`).join("")}</tbody></table></div>`;
}

function adminReports() {
  if (!S.admin.reported) { loadAdmin("reported"); return `<p class="muted">Loading…</p>`; }
  const R = S.admin.reported;
  return `<h2>Reported messages</h2>
    <p class="small muted" style="margin:4px 0 12px">Messages are private. You only see one here if the person who received it reported it.</p>
    ${R.length ? R.map((m) => `<div class="panel"><div class="small muted">${esc(m.direction)} · reported ${esc(fmtStamp(m.reported_at))}</div>
      <p style="margin:8px 0;white-space:pre-wrap">${esc(m.body)}</p>
      <div class="small">From <b>${esc(m.sender)}</b> to <b>${esc(m.recipient)}</b></div>
      <div class="row" style="margin-top:10px"><button class="btn ${m.hidden ? "secondary" : "danger"} sm" data-act="hide-msg" data-id="${m.id}" data-h="${!m.hidden}">${m.hidden ? "Show message again" : "Hide message"}</button>
      ${m.hidden ? '<span class="pill red">Hidden from members</span>' : ""}</div></div>`).join("")
      : `<div class="panel"><p style="margin:0" class="muted">No reported messages.</p></div>`}`;
}

async function loadAdmin(what) {
  try {
    if (what === "users") S.admin.users = await rpc("admin_list_users");
    if (what === "pairs") S.admin.pairs = await rpc("admin_pairings");
    if (what === "reported") S.admin.reported = await rpc("admin_reported_messages");
  } catch (e) { toast(errText(e)); }
  if (S.view === "admin") render();
}

/* ---------------- after render ---------------- */
function afterRender() {
  if (S.view === "profile") document.getElementById("fn")?.focus();
}

/* ---------------- events ---------------- */
$app.addEventListener("submit", async (e) => {
  const f = e.target.closest("form[data-form]");
  if (!f) return;
  e.preventDefault();
  const kind = f.dataset.form;
  const fd = Object.fromEntries(new FormData(f));
  const errBox = f.querySelector(".error");
  const showErr = (m) => { if (errBox) { errBox.hidden = false; errBox.textContent = m; } else toast(m); };
  const btn = f.querySelector("button:not([type=button])");
  try {
    if (btn) btn.disabled = true;
    if (kind === "email") {
      const email = (fd.email || "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { S.login.error = "Enter a valid email address."; return renderLogin(); }
      return await sendCode(email);
    }
    if (kind === "code") {
      const token = (fd.code || "").replace(/\D/g, "");
      if (token.length < 6) { S.login.error = "Enter the code from the email."; return renderLogin(); }
      S.login.busy = true; S.login.error = ""; renderLogin();
      const { error } = await sb.auth.verifyOtp({ email: S.login.email, token, type: "email" });
      S.login.busy = false;
      if (error) { S.login.error = "That code didn't work. Check it, or send a new one."; return renderLogin(); }
      return; // onAuthStateChange takes over
    }
    if (kind === "profile") {
      const wasFirst = !S.state.profile.full_name;
      await rpc("update_my_profile", { p_full_name: fd.full_name || "", p_mobile: fd.mobile || "" });
      await loadState();
      if (wasFirst && S.state.profile.status === "pending") notify({ type: "signup" });
      if (!wasFirst) { toast("Details saved"); S.view = "home"; location.hash = "#/home"; }
      return render();
    }
    if (kind === "wish") {
      if (!(fd.name || "").trim()) return showErr("Describe the gift.");
      await rpc("wishlist_save", { p_id: fd.id || null, p_name: fd.name, p_url: fd.url || "" });
      const editing = !!fd.id;
      S.editWish = null; S.addingWish = false; S.directory = null;
      await loadState(); render();
      toast(editing ? "Wish saved" : "Wish added");
      return;
    }
    if (kind === "msg") {
      const body = (fd.body || "").trim();
      if (!body) return;
      const id = await rpc("send_message", { p_to: S.thread, p_body: body });
      notify({ type: "message", message_id: id });
      await loadMessages();
      return;
    }
    if (kind === "game") {
      await rpc("admin_update_game", { p: {
        title: fd.title, opt_in_closes_at: fromLocalInput(fd.opt_in_closes_at), draw_at: fromLocalInput(fd.draw_at),
        event_at: fromLocalInput(fd.event_at), event_label: fd.event_label, venue: fd.venue,
        budget_min: fd.budget_min, budget_max: fd.budget_max, notes: fd.notes } });
      await loadState(); render(); toast("Settings saved");
      return;
    }
  } catch (err) {
    showErr(errText(err));
  } finally {
    if (btn && document.body.contains(btn)) btn.disabled = false;
  }
});

$app.addEventListener("input", (e) => {
  if (e.target.closest("form[data-form]")) dirty = true;
  if (e.target.dataset.act === "filter") {
    const q = e.target.value.trim().toLowerCase();
    document.querySelectorAll(".people > li").forEach((li) => { li.hidden = q && !li.dataset.name.includes(q); });
  }
});

$app.addEventListener("change", async (e) => {
  if (e.target.dataset.act === "blind") {
    const on = e.target.checked;
    if (!on && !(await confirmDialog({ title: "Turn off blind mode?", text: "You'll see every pairing, including who your own Chris Mother is.", ok: "Show pairings" }))) {
      e.target.checked = true; return;
    }
    try { await rpc("admin_set_blind_mode", { p_on: on }); await loadState(); S.admin.pairs = null; S.admin.reported = null; render(); }
    catch (err) { toast(errText(err)); }
  }
});

$app.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]");
  if (!b || b.tagName === "INPUT") return;
  const act = b.dataset.act, id = b.dataset.id;
  try {
    switch (act) {
      case "logout": await sb.auth.signOut(); localStorage.removeItem("yi-seen-child"); return;
      case "go": return setView(b.dataset.v);
      case "refresh": await loadState(); return render();
      case "change-email": S.login = { step: "email", email: S.login.email, error: "" }; return renderLogin();
      case "resend":
        if (Date.now() < S.login.resendAt) return toast("You can ask for a new code in a few seconds.");
        return sendCode(S.login.email);
      case "join":
        b.disabled = true; await rpc("join_game"); await loadState(); render(); return toast("You're in! Add your wishlist below.");
      case "leave":
        if (!(await confirmDialog({ title: "Withdraw from the game?", text: "You won't be in the draw. Your wishlist stays saved in case you join again before entries close.", ok: "Withdraw", danger: true }))) return;
        await rpc("leave_game"); S.directory = null; await loadState(); render(); return toast("You've withdrawn");
      case "wish-edit": S.editWish = S.state.wishlist.find((w) => w.id === id); render(); document.getElementById("wn")?.focus(); return;
      case "wish-cancel": S.editWish = null; S.addingWish = false; return render();
      case "wish-add": S.addingWish = true; render(); document.getElementById("wn")?.focus(); return;
      case "wish-del":
        await rpc("wishlist_delete", { p_id: id }); S.directory = null; await loadState(); render(); return toast("Wish removed");
      case "go-thread": S.thread = b.dataset.t; return setView("messages");
      case "thread": S.thread = b.dataset.t; render(); return scrollThread();
      case "report":
        if (!(await confirmDialog({ title: "Report this message?", text: "The organisers will be able to read it and see who sent it, so they can step in.", ok: "Report", danger: true }))) return;
        await rpc("report_message", { p_id: id }); await loadMessages(); return toast("Reported to the organisers");
      // admin
      case "adm-tab": S.admin.tab = b.dataset.t; S.admin.users = S.admin.tab === "people" ? null : S.admin.users;
        if (S.admin.tab === "pairs") S.admin.pairs = null; if (S.admin.tab === "reports") S.admin.reported = null; return render();
      case "u-status": {
        const s = b.dataset.s;
        if (s === "rejected" && !(await confirmDialog({ title: "Remove access?", text: "This person won't be able to use the app.", ok: "Remove access", danger: true }))) return;
        await rpc("admin_set_user_status", { p_user: id, p_status: s });
        if (s === "approved") notify({ type: "approved", user_id: id });
        S.admin.users = null; render(); return toast(s === "approved" ? "Approved" : "Access removed");
      }
      case "u-admin": {
        const on = b.dataset.on === "true";
        if (!(await confirmDialog({ title: on ? "Make super admin?" : "Remove super admin?", text: on ? "They'll be able to approve members, change settings and run the draw. Blind mode starts on for them." : "They'll go back to being a regular member.", ok: on ? "Make super admin" : "Remove" }))) return;
        await rpc("admin_set_admin", { p_user: id, p_is_admin: on }); S.admin.users = null; render(); return toast("Updated");
      }
      case "u-remove": {
        const drawn = S.state.game.status === "drawn";
        if (!(await confirmDialog({ title: `Remove ${b.dataset.n} from the game?`, text: drawn ? "Their Chris Mother will take over their Chris Child. Nobody else's pairing changes." : "They'll be taken out of the draw.", ok: "Remove", danger: true }))) return;
        await rpc("admin_remove_participant", { p_user: id }); S.admin.users = null; S.directory = null; await loadState(); render(); return toast("Removed from the game");
      }
      case "draw": {
        const n = S.state.game.participant_count;
        if (!(await confirmDialog({ title: "Run the draw?", typeToConfirm: "DRAW", ok: "Run the draw",
          text: `<b>${n} participants</b> will be matched. Entries and withdrawals close straight away, and every participant gets an email telling them to open the app and see their Chris Child.` }))) return;
        b.disabled = true;
        await rpc("admin_draw"); notify({ type: "draw" }); await loadState(); render(); return toast("Draw done. Participants are being emailed.");
      }
      case "undo-draw":
        if (!(await confirmDialog({ title: "Undo the draw?", text: "All pairings are deleted and entries reopen. Participants who already looked will have seen their old Chris Child.", ok: "Undo draw", danger: true }))) return;
        await rpc("admin_undo_draw"); await loadState(); render(); return toast("Draw undone");
      case "print": window.print(); return;
      case "hide-msg": await rpc("admin_hide_message", { p_id: id, p_hidden: b.dataset.h === "true" }); S.admin.reported = null; render(); return;
      case "complete":
        if (!(await confirmDialog({ title: "Mark the game complete?", text: "Messaging closes. Do this after the event.", ok: "Mark complete" }))) return;
        await rpc("admin_complete_game"); await loadState(); render(); return toast("Game marked complete");
      case "new-game": {
        const title = document.getElementById("ng")?.value || "";
        await rpc("admin_new_game", { p_title: title }); S.directory = null; S.msgs = null; localStorage.removeItem("yi-seen-child");
        await loadState(); S.admin.tab = "game"; render(); return toast("New game started. Set the dates.");
      }
    }
  } catch (err) {
    toast(errText(err));
    if (b) b.disabled = false;
  }
});

/* Background refresh: keeps data fresh but never redraws over unsaved typing. */
async function backgroundRefresh() {
  if (!S.session || isBusyTyping()) return;
  try {
    await loadState();
    if (S.view === "messages") S.msgs = await rpc("get_my_messages");
    if (S.view === "wishlists") S.directory = await rpc("get_directory");
  } catch { return; }
  if (!isBusyTyping()) render();   // re-check: they may have started typing meanwhile
}
setInterval(() => {
  if (S.view === "messages" && document.visibilityState === "visible") backgroundRefresh();
}, 20000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") backgroundRefresh();
});

/* ---------------- icons ---------------- */
const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const iconHome = svg('<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>');
const iconGift = svg('<rect x="3" y="8" width="18" height="13" rx="1"/><path d="M12 8v13M3 12h18M12 8c-2-4-6-4-6-1s6 1 6 1zm0 0c2-4 6-4 6-1s-6 1-6 1z"/>');
const iconChat = svg('<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>');
const iconKey = svg('<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3M15 8l2 2"/>');
const iconUser = svg('<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4.5-6 8-6s7 2 8 6"/>');

/* ---------------- boot ---------------- */
// Supabase advises not awaiting other calls inside this callback, so defer the work.
sb.auth.onAuthStateChange((_event, session) => {
  setTimeout(async () => {
    const had = !!S.session;
    S.session = session;
    if (!session) { S.state = null; S.login = { step: "email", email: "", error: "", busy: false, resendAt: 0 }; return render(); }
    if (!had || !S.state) {
      try { await loadState(); } catch (e) { toast(errText(e)); }
      render();
    }
  }, 0);
});

if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
