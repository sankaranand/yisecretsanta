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
  // A prepared-but-unreleased draw ("preview") looks like an open game to
  // members; admin screens use real_status.
  const g = S.state.game;
  if (g) { g.real_status = g.status; if (g.status === "preview") g.status = "open"; }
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
  if (S.onboard) return renderShell(onboardView(), false);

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
  return `<div class="panel"><h1>Access removed</h1>
    <p style="margin-top:10px">This app is for ${esc(CFG.CHAPTER || "Yi")} members, and the organisers have removed your access. If you think this is a mistake, contact them.</p></div>`;
}

/* ---------- RSVP ---------- */
const RSVP = [
  ["alone", "Coming alone"],
  ["spouse", "Coming with spouse"],
  ["family", "Coming with spouse and kids"],
  ["cant", "Can't make it, I'll collect my gift later"],
];
// Members who aren't playing have no gift to collect, so their last option is just "Can't make it".
const optLabel = (v, l, inGame) => (v === "cant" && !inGame ? "Can't make it" : l);
const rsvpLabel = (c, kids, inGame = true) => c === "family" && kids ? `Coming with spouse and ${kids} ${kids === 1 ? "kid" : "kids"}`
  : c ? optLabel(c, (RSVP.find((o) => o[0] === c) || [, c])[1], inGame) : "Not answered";

function inviteHtml(g) {
  const when = g.event_at ? fmtDate(g.event_at, true) : "";
  return `<p class="invite-when">${esc(when)}${g.venue ? `<br>${esc(g.venue)}` : ""}</p>
    ${g.event_details ? `<p style="margin:8px 0 0">${esc(g.event_details)}</p>` : ""}`;
}

// Mapped couples share one RSVP ("household"); everyone else answers alone.
const hasRsvp = (st) => st.household ? !!st.household.answered : !!st.rsvp?.choice;
const kidsText = (k) => `${k} ${k === 1 ? "kid" : "kids"}`;
function householdChoice(h) {
  if (!h || !h.answered || h.me === null || h.partner_coming === null) return "";
  if (h.me && h.partner_coming) return h.kids ? "both_kids" : "both";
  if (h.me) return "me_only";
  if (h.partner_coming) return "partner_only";
  return "neither";
}
function householdLabel(h) {
  const p = (h.partner || "your partner").split(" ")[0];
  if (!h.answered) return "Not answered";
  const kids = h.kids ? ` with ${kidsText(h.kids)}` : "";
  if (h.me === null || h.partner_coming === null) {
    const you = h.me === null ? "not answered yet" : h.me ? "coming" : "can't make it";
    const them = h.partner_coming === null ? "not answered yet" : h.partner_coming ? "coming" : "can't make it";
    return `You: ${you}. ${p}: ${them}.`;
  }
  if (h.me && h.partner_coming) return `Both of you are coming${kids}`;
  if (h.me) return `Only you are coming${kids}`;
  if (h.partner_coming) return `Only ${p} is coming${kids}`;
  return "Neither of you can make it";
}
const myRsvpText = (st) => st.household ? householdLabel(st.household) : rsvpLabel(st.rsvp?.choice, st.rsvp?.kids, st.joined);

function rsvpFormHtml(st, saveLabel) {
  const h = st.household;
  let opts, cur, kids;
  if (h) {
    const p = esc((h.partner || "your partner").split(" ")[0]);
    opts = [["both", "We're both coming"], ["both_kids", "We're both coming, with kids"], ["me_only", "Only I'm coming"],
            ["partner_only", `Only ${p} is coming`], ["neither", "Neither of us can make it"]];
    cur = householdChoice(h); kids = h.kids || "";
  } else {
    opts = RSVP.map(([v, l]) => [v, esc(optLabel(v, l, st.joined))]);
    cur = st.rsvp?.choice || ""; kids = st.rsvp?.kids || "";
  }
  const kidsOpen = cur === "family" || cur === "both_kids";
  return `<form data-form="rsvp" class="rsvp" novalidate>
    <fieldset><legend>${h ? `Will you and ${esc((h.partner || "").split(" ")[0])} be there?` : "Will you be there?"}</legend>
    ${h ? `<p class="small muted" style="margin:-2px 0 10px">You share one RSVP. Either of you can answer or change it for both.</p>` : ""}
    ${opts.map(([v, l]) => `<label class="opt-row"><input type="radio" name="choice" value="${v}" ${cur === v ? "checked" : ""}><span>${l}</span></label>`).join("")}
    </fieldset>
    <div class="kids" ${kidsOpen ? "" : "hidden"}><label for="rk">How many kids?</label>
      <input id="rk" name="kids" type="number" min="1" max="10" inputmode="numeric" value="${esc(kids)}" style="max-width:120px"></div>
    <div class="error" hidden></div>
    <button class="btn sm" style="margin-top:14px">${esc(saveLabel)}</button>
    ${cur ? `<p class="small muted" style="margin:10px 0 0">You can change this any time before the event.</p>` : ""}
  </form>`;
}

function rsvpCardHtml(st) {
  const g = st.game, h = st.household;
  if (g.status === "complete" || !g.event_at) return "";
  const needsLook = h && h.answered && (h.note || h.me === null || h.partner_coming === null);
  const open = S.rsvpEditing || !hasRsvp(st);
  const by = h && h.answered_by === "partner" ? ` <span class="small muted">(answered by ${esc((h.partner || "").split(" ")[0])})</span>` : "";
  const summary = `<p style="margin:0"><b>${h ? `Your RSVP with ${esc((h.partner || "").split(" ")[0])}:` : "Your RSVP:"}</b> ${esc(myRsvpText(st))}${by}</p>
    ${needsLook ? `<p class="small" style="margin:8px 0 0;color:var(--saffron-dk)">You each answered separately before, so we combined your answers. Please check this is right${h.note ? "" : " and fill in the missing part"}.</p>` : ""}
    <button class="linkbtn small" data-act="rsvp-change">${needsLook ? "Check and update" : "Change RSVP"}</button>`;
  return `<div class="section"><h2>You're invited: ${esc(g.event_label || "Christmas event")}</h2>
    <div class="panel invite">${inviteHtml(g)}
      <div class="rsvp-box">${open ? rsvpFormHtml(st, hasRsvp(st) ? "Update RSVP" : "Send RSVP") : summary}</div>
    </div></div>`;
}

/* ---------- first-time journey: join → wishes → RSVP → see who's in ---------- */
const budgetText = (g) => g.budget_min && g.budget_max ? `${inr(g.budget_min)} to ${inr(g.budget_max)}`
  : g.budget_max ? `up to ${inr(g.budget_max)}` : g.budget_min ? `from ${inr(g.budget_min)}` : "";

function onboardView() {
  const st = S.state, g = st.game, p = st.profile;
  const first = esc(p.full_name.split(" ")[0]);
  const order = ["join", "wish", "rsvp", "done"];
  const at = order.indexOf(S.onboard);
  const progress = `<p class="step-count" aria-label="Step ${at + 1} of ${order.length}">${order.map((_, i) =>
    `<span class="${i <= at ? "on" : ""}"></span>`).join("")}<span class="txt">Step ${at + 1} of ${order.length}</span></p>`;
  const event = esc(g.event_label || "Christmas event");

  if (S.onboard === "join") {
    const budget = budgetText(g);
    return `${progress}<h1>Welcome, ${first}</h1>
      <p style="margin-top:10px">${esc(g.title)} is our Christmas gift exchange. Here's how it works.</p>
      <ol class="howto">
        <li><b>Join and share a wishlist</b>${g.opt_in_closes_at ? ` by ${esc(fmtDate(g.opt_in_closes_at))}` : ""}. Up to 5 gift ideas, all optional.</li>
        <li><b>Get your Chris Child</b>${g.draw_at ? ` on ${esc(fmtDate(g.draw_at))}` : ""}. That's the person you buy a gift for${budget ? `, budget ${budget}` : ""}.</li>
        <li><b>Swap gifts at the ${event}</b>${g.event_at ? ` on ${esc(fmtDate(g.event_at, true))}` : ""}. That's where everyone finds out who their Chris Mother was.</li>
      </ol>
      <p class="small muted">In between, you can send anonymous messages to your Chris Child and your Chris Mother right here.</p>
      <button class="btn block" data-act="join">Join the game</button>
      <p class="small muted" style="margin-top:12px">${g.participant_count} ${g.participant_count === 1 ? "member has" : "members have"} joined so far.
        <button class="linkbtn small" data-act="onboard-skip">Not now</button></p>`;
  }
  if (S.onboard === "wish") {
    const n = (st.wishlist || []).length;
    return `${progress}<h1>You're in, ${first}</h1>
      <p style="margin-top:10px">Now add a few gift ideas so your Chris Mother knows what you'd like. Everyone in the game can see your wishlist, and you can change it until the ${event}.</p>
      ${myWishlistHtml(true)}
      <button class="btn block ${n ? "" : "secondary"}" style="margin-top:16px" data-act="onboard-next">${n ? "Continue" : "Skip for now"}</button>`;
  }
  if (S.onboard === "rsvp" && !st.joined) {
    return `<h1>Coming to the ${event}?</h1>
      <p style="margin-top:10px">Even if you're not playing the gift exchange, you're welcome to join us. Let us know so we can plan.</p>
      <div class="panel invite" style="margin-top:14px">${inviteHtml(g)}<div class="rsvp-box">${rsvpFormHtml(st, "Send RSVP")}</div></div>
      <p class="small muted" style="margin-top:12px">Not sure yet? <button class="linkbtn small" data-act="onboard-rsvp-later">Decide later</button></p>`;
  }
  if (S.onboard === "rsvp") {
    return `${progress}<h1>You're invited</h1>
      <p style="margin-top:10px">Join us for the ${event}.</p>
      <div class="panel invite" style="margin-top:14px">${inviteHtml(g)}<div class="rsvp-box">${rsvpFormHtml(st, "Send RSVP")}</div></div>
      <p class="small muted" style="margin-top:12px">Not sure yet? <button class="linkbtn small" data-act="onboard-rsvp-later">Decide later</button></p>`;
  }
  // done
  const others = Math.max(0, g.participant_count - 1);
  const rsvpLine = hasRsvp(st) ? `<p class="small muted">Your RSVP: ${esc(myRsvpText(st))}. You can change it from the home screen.</p>` : "";
  return `${progress}<h1>You're all set</h1>
    <p style="margin-top:10px">You're in the draw for ${esc(g.title)}.${g.draw_at ? ` On ${esc(fmtDate(g.draw_at))} you'll see your Chris Child here, and we'll email you when it's ready.` : ""}</p>
    <div class="panel" style="margin-top:18px"><h2>See who else has joined</h2>
      <p style="margin-top:6px">${others ? `${others} other ${others === 1 ? "member is" : "members are"} in the game.` : "You're the first one in!"} Browse their wishlists. One of them will be your Chris Child.</p>
      <button class="btn" data-act="onboard-finish" data-v="wishlists">See who's joined</button></div>
    ${rsvpLine}
    <button class="btn secondary block" style="margin-top:12px" data-act="onboard-finish" data-v="home">Go to home</button>`;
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
          <p class="small muted" style="margin:12px 0 0">${g.participant_count} ${g.participant_count === 1 ? "member has" : "members have"} joined so far. Not playing? You're still welcome at the ${esc(g.event_label || "event")}: RSVP below.</p></div>`
        : `<div class="panel"><h1>Entries are closed</h1><p class="muted" style="margin-top:8px">The last day to join the gift exchange was ${esc(fmtDate(g.opt_in_closes_at))}. You're still welcome at the ${esc(g.event_label || "event")}.</p></div>`;
      main += rsvpCardHtml(st);
    } else {
      main = `<div class="ok-note"><h2>You're in the draw for ${esc(g.title)}, ${esc(p.full_name.split(" ")[0])}</h2>
        <p class="small" style="margin:6px 0 0">${g.participant_count} members have joined. You can withdraw any time before the draw.
        <button class="linkbtn small" data-act="leave">Withdraw from the game</button></p></div>
        ${rsvpCardHtml(st)}
        ${myWishlistHtml()}
        <div class="section"><h2>Who's in</h2><div class="panel"><p>${g.participant_count - 1 > 0 ? `${g.participant_count - 1} other ${g.participant_count - 1 === 1 ? "member has" : "members have"} joined. One of them will be your Chris Child.` : "You're the first one in. Share the app link in the group!"}</p>
          <button class="btn secondary sm" data-act="go" data-v="wishlists">See everyone's wishlists</button></div></div>`;
    }
  } else if (!st.joined) {
    main = `<div class="panel"><h1>The draw has happened</h1><p class="muted" style="margin-top:8px">Entries for the ${esc(g.title)} gift exchange are closed.${g.status !== "complete" ? ` You're still welcome at the ${esc(g.event_label || "event")}.` : ""}</p></div>` + rsvpCardHtml(st);
  } else {
    main = childTagHtml() + `
      <div class="section"><h2>Your Chris Mother</h2><div class="panel">
        <p>Someone is shopping for you. You'll find out who at the ${esc(g.event_label || "Christmas event")}.</p>
        ${g.status === "drawn" && st.has_mother ? `<button class="btn secondary sm" data-act="go-thread" data-t="mother">Send an anonymous message</button>` : ""}
      </div></div>` + rsvpCardHtml(st) + myWishlistHtml();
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

function myWishlistHtml(bare = false) {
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
  const panel = `<div class="panel">${wishItemsHtml(list, { edit: canEdit, empty: "Nothing yet. Add up to 5 gift ideas." })}${form}${addBtn}</div>`;
  if (bare) return panel;
  return `<div class="section"><h2>My wishlist</h2>
    <p class="small muted">Optional. Your Chris Mother sees this, and so does everyone in the game.</p>${panel}</div>`;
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
  const tabs = [["people", "Members"], ["rsvp", "RSVPs"], ["game", "Settings"], ["draw", "Draw"], ["pairs", "Pairings"], ["reports", "Reports"]];
  const nav = `<div class="adm-nav noprint" role="group" aria-label="Admin sections">${tabs.map(([id, l]) =>
    `<button data-act="adm-tab" data-t="${id}" aria-pressed="${A.tab === id}">${l}</button>`).join("")}</div>`;
  let body = "";
  if (A.tab === "people") body = adminPeople();
  if (A.tab === "game") body = adminGame(g);
  if (A.tab === "rsvp") body = adminRsvp(g);
  if (A.tab === "draw") body = adminDraw(g);
  if (A.tab === "pairs") body = adminPairs();
  if (A.tab === "reports") body = adminReports();
  return `<h1 class="noprint" style="margin-bottom:12px">Admin</h1>${nav}<div class="section" style="margin-top:14px">${body}</div>`;
}

function adminPeople() {
  if (!S.admin.users) { return pending("users"); }
  const g = S.state.game;
  const users = [...S.admin.users].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const isNew = (u) => Date.now() - Date.parse(u.created_at) < 48 * 3600 * 1000;
  const row = (u) => `<li><div class="top"><span class="nm">${esc(u.full_name || "(hasn't entered a name yet)")}</span>
      ${u.is_admin ? '<span class="pill orange">Super admin</span>' : ""}
      ${u.status === "rejected" ? '<span class="pill red">Access removed</span>' : ""}
      ${u.status !== "rejected" && isNew(u) ? '<span class="pill orange">New</span>' : ""}
      ${u.joined ? `<span class="pill green">In game · ${u.wish_count} ${u.wish_count === 1 ? "wish" : "wishes"}</span>` : ""}</div>
    <div class="small muted">${esc(u.email)}${u.mobile ? " · " + esc(u.mobile) : ""} · registered ${esc(fmtDate(u.created_at))}</div>
    ${u.status === "approved" ? `<div class="small">RSVP: ${u.household
        ? `${esc(adminHouseholdText(u.household, u.full_name))} <span class="muted">(shared with ${esc(u.household.partner)})</span>`
        : esc(rsvpLabel(u.rsvp, u.rsvp_kids, u.joined))}</div>` : ""}
    ${u.id === S.state.profile.id ? "" : `<div class="acts">
      ${u.status === "rejected" ? `<button class="linkbtn" data-act="u-status" data-id="${u.id}" data-s="approved">Restore access</button>` : ""}
      ${u.status === "approved" && (!u.joined || g.real_status === "open") ? `<button class="linkbtn warn" data-act="u-status" data-id="${u.id}" data-s="rejected" data-n="${esc(u.full_name || u.email)}">Remove access</button>` : ""}
      ${u.status === "approved" ? `<button class="linkbtn" data-act="u-admin" data-id="${u.id}" data-on="${!u.is_admin}">${u.is_admin ? "Remove super admin" : "Make super admin"}</button>` : ""}
      ${u.joined && g.status !== "complete" ? `<button class="linkbtn warn" data-act="u-remove" data-id="${u.id}" data-n="${esc(u.full_name)}">Remove from game</button>` : ""}
    </div>`}</li>`;
  const joined = users.filter((u) => u.joined).length;
  return `<h2>Members (${users.length})</h2>
    <p class="small muted" style="margin-top:4px">${joined} in the game. Anyone with the link can register, so check new names before the draw and remove anyone who isn't a member. Newest first; mobile numbers are visible only here.</p>
    <div class="panel" style="margin-top:10px"><ul class="ulist">${users.map(row).join("") || '<li class="muted">No members yet.</li>'}</ul></div>`;
}

// Household answer from the organiser's point of view (names, not "you").
function adminHouseholdText(h, me) {
  if (!h.answered) return "Not answered";
  const a = (me || "").split(" ")[0], b = (h.partner || "").split(" ")[0];
  const kids = h.kids ? ` with ${kidsText(h.kids)}` : "";
  const st = (v) => (v === null ? "no answer" : v ? "coming" : "not coming");
  if (h.me === null || h.partner_coming === null) return `${a}: ${st(h.me)}, ${b}: ${st(h.partner_coming)}`;
  if (h.me && h.partner_coming) return `Both coming${kids}`;
  if (h.me) return `Only ${a} coming${kids}`;
  if (h.partner_coming) return `Only ${b} coming${kids}`;
  return "Neither coming";
}

function adminRsvp(g) {
  if (!S.admin.rsvp) { return pending("rsvp"); }
  const R = S.admin.rsvp, S1 = R.singles, C = R.couples;
  const heads = R.adults + R.kids;
  const tag = (inGame, coming) => inGame ? "" : ` <span class="pill">${coming ? "Lunch only" : "Not in game"}</span>`;
  const kidsBit = (k) => (k ? ` (+${kidsText(k)})` : "");

  // members answering for themselves
  const singleGroup = (key, title) => {
    const list = R.single_people.filter((p) => (p.rsvp || null) === key);
    return list.length ? `<h3 style="margin:14px 0 6px">${esc(title)} (${list.length})</h3>
      <p class="small" style="margin:0">${list.map((p) => esc(p.name) + (key === "family" ? kidsBit(p.kids) : "") + tag(p.in_game, ["alone", "spouse", "family"].includes(key))).join(", ")}</p>` : "";
  };
  // couples (both members)
  const coupleName = (h) => {
    const first = (n) => esc(n);
    if (h.kind === "one") {
      const who = h.a_coming ? h.a : h.b, notWho = h.a_coming ? h.b : h.a;
      return `${first(who)}${kidsBit(h.kids)} <span class="muted">(${first(notWho)} not coming)</span>` + tag(h.a_coming ? h.a_in_game : h.b_in_game, true);
    }
    if (h.kind === "waiting") {
      const st = (v) => (v === null ? "no answer" : v ? "coming" : "not coming");
      return `${first(h.a)} (${st(h.a_coming)}) &amp; ${first(h.b)} (${st(h.b_coming)})`;
    }
    const lunchOnly = !h.a_in_game && !h.b_in_game;
    return `${first(h.a)} &amp; ${first(h.b)}${h.kind === "both_kids" ? kidsBit(h.kids) : ""}${lunchOnly ? tag(false, h.kind !== "neither") : ""}`;
  };
  const coupleGroup = (kind, title) => {
    const list = R.households.filter((h) => h.kind === kind);
    return list.length ? `<h3 style="margin:14px 0 6px">${esc(title)} (${list.length})</h3>
      <p class="small" style="margin:0">${list.map(coupleName).join("; ")}</p>` : "";
  };

  const singleRows = [
    ["Coming alone", S1.alone, S1.alone],
    ["Coming with spouse", S1.spouse, 2 * S1.spouse],
    ["Coming with spouse and kids", S1.family, 2 * S1.family + S1.kids],
    ["Can't make it", S1.cant, 0],
    ["Not answered yet", S1.pending, null],
  ];
  const coupleRows = [
    ["Both coming", C.both, 2 * C.both],
    ["Both coming with kids", C.both_kids, 2 * C.both_kids + C.kids],
    ["Only one coming", C.one, R.households.filter((h) => h.kind === "one").reduce((n, h) => n + 1 + (h.kids || 0), 0)],
    ["Neither coming", C.neither, 0],
    ["Waiting for an answer", C.waiting, C.waiting_people || null],
  ];
  const table = (head, rows) => `<table class="pairs" style="margin-top:8px"><thead><tr><th>${head}</th><th>${head.startsWith("Couples") ? "Couples" : "Members"}</th><th>People</th></tr></thead>
    <tbody>${rows.map(([l, n, p]) => `<tr><td>${esc(l)}</td><td>${n}</td><td>${p === null ? "–" : p}</td></tr>`).join("")}</tbody></table>`;

  const flags = R.flags.length ? `<div class="callout" style="margin-top:12px"><h3>Check these couples (${R.flags.length})</h3>
      <p class="small" style="margin:4px 0 8px">Their earlier separate answers didn't agree. They're counted from each person's own answer, and both partners are asked to check it in the app.</p>
      <ul class="small" style="margin:0;padding-left:1.2em">${R.flags.map((f) => `<li>${esc(f.note)}</li>`).join("")}</ul></div>` : "";

  return `<div class="panel"><div class="row noprint" style="justify-content:space-between"><h2>RSVPs: ${esc(g.event_label || "event")}</h2>
      <button class="btn secondary sm" data-act="print">Print</button></div>
    <h2 class="print-only">${esc(g.title)}: RSVPs for ${esc(g.event_label || "the event")}</h2>
    <p class="small muted" style="margin:4px 0 12px">${esc(g.event_at ? fmtDate(g.event_at, true) : "")}${g.venue ? " · " + esc(g.venue) : ""}</p>
    <div class="headcount"><div><span class="big">${heads}</span><span class="small muted">expected people</span></div>
      <div><span class="big">${R.adults}</span><span class="small muted">adults</span></div>
      <div><span class="big">${R.kids}</span><span class="small muted">kids</span></div></div>
    ${flags}
    <h3 style="margin:18px 0 0">Members answering for themselves</h3>
    ${table("Response", singleRows)}
    <p class="small muted" style="margin:8px 0 0">Their spouse comes as a family guest, so "with spouse" counts 2 people.</p>
    ${R.households.length ? `<h3 style="margin:18px 0 0">Couples who are both members</h3>${table("Couples' answer", coupleRows)}
      <p class="small muted" style="margin:8px 0 0">Each couple shares one RSVP and is counted once. Map couples in Admin → Draw → Couples.</p>` : ""}
  </div>
  <div class="panel">
    ${coupleGroup("both", "Couples: both coming")}${coupleGroup("both_kids", "Couples: both coming with kids")}${coupleGroup("one", "Couples: only one coming")}
    ${singleGroup("alone", "Coming alone")}${singleGroup("spouse", "Coming with spouse")}${singleGroup("family", "Coming with spouse and kids")}
    ${coupleGroup("neither", "Couples: neither coming")}${singleGroup("cant", "Can't make it")}
    ${coupleGroup("waiting", "Couples: waiting for an answer")}${singleGroup(null, "Not answered yet")}
    ${R.single_people.length || R.households.length ? "" : '<p class="muted" style="margin:0">No members have registered yet.</p>'}
  </div>`;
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
    <label for="gx">Invitation text <span class="opt">(shown with the RSVP)</span></label><textarea id="gx" name="event_details" maxlength="500">${esc(g.event_details || "")}</textarea>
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

function couplesHtml() {
  const C = S.admin.couples, users = S.admin.users;
  if (!C || !users) { return pending("couples"); }
  const people = users.filter((u) => u.status === "approved" && u.full_name).sort((a, b) => a.full_name.localeCompare(b.full_name));
  const opts = (sel) => `<option value="">Choose…</option>` + people.map((u) => `<option value="${u.id}">${esc(u.full_name)}${u.joined ? "" : " (not in game)"}</option>`).join("");
  return `<div class="panel"><h2>Couples</h2>
    <p class="small muted" style="margin-top:4px">The draw never matches a couple with each other, in either direction.</p>
    ${C.length ? `<ul class="ulist">${C.map((c) => `<li><div class="top"><span class="nm">${esc(c.a)} &amp; ${esc(c.b)}</span>
        ${c.both_playing ? "" : '<span class="pill">Not both in game</span>'}</div>
        <div class="acts"><button class="linkbtn warn" data-act="couple-del" data-id="${c.id}" data-n="${esc(c.a)} & ${esc(c.b)}">Remove</button></div></li>`).join("")}</ul>`
      : `<p class="muted small">No couples added yet.</p>`}
    <form data-form="couple" class="couple-form" novalidate>
      <div class="grid2"><div><label for="ca">Person</label><select id="ca" name="a">${opts()}</select></div>
      <div><label for="cb">Partner</label><select id="cb" name="b">${opts()}</select></div></div>
      <div class="error" hidden></div>
      <button class="btn secondary sm" style="margin-top:12px">Add couple</button>
    </form></div>`;
}

function checksHtml(ck) {
  const line = (ok, text) => `<li class="${ok ? "ok" : "bad"}">${ok ? "✓" : "!"} ${text}</li>`;
  return `<ul class="checks">
    ${line(ck.assigned === ck.participants, `${ck.assigned} of ${ck.participants} participants have a Chris Child`)}
    ${line(ck.couple_matches === 0, ck.couples ? (ck.couple_matches === 0 ? `All ${ck.couples} ${ck.couples === 1 ? "couple" : "couples"} kept apart` : `${ck.couple_matches} ${ck.couple_matches === 1 ? "couple is" : "couples are"} matched with each other`) : "No couples added")}
    ${line(ck.mutual === 0, ck.mutual === 0 ? "No two people have each other" : `${ck.mutual} pairs have each other`)}
  </ul>`;
}

function pairsTableHtml(P) {
  return `<table class="pairs"><thead><tr><th>Chris Mother</th><th>Chris Child</th>${P.status === "preview" ? "" : "<th>Messages</th>"}</tr></thead>
    <tbody>${P.pairs.map((r) => `<tr><td>${r.mother === null ? '<span class="muted">Hidden (your Chris Mother)</span>' : esc(r.mother)}</td><td>${esc(r.child)}</td>${P.status === "preview" ? "" : `<td>${r.messages}</td>`}</tr>`).join("")}</tbody></table>`;
}

function adminDraw(g) {
  const rs = g.real_status;
  if (rs === "open") return `<div class="panel"><h2>Draw</h2>
    <p style="margin-top:8px"><b>${g.participant_count}</b> members are in the game. ${g.opt_in_open ? `Entries are still open until ${esc(fmtDate(g.opt_in_closes_at, true))}.` : "Entries are closed."}</p>
    <p class="small muted">Preparing the draw shows you the full list of pairings first. You can reshuffle as often as you like. Nothing reaches members until you release it.</p>
    <button class="btn" data-act="draw" ${g.participant_count < 3 ? "disabled" : ""}>Prepare the draw</button>
    ${g.participant_count < 3 ? `<p class="small error">At least 3 participants are needed.</p>` : ""}</div>` + couplesHtml();

  if (rs === "preview") {
    if (!S.admin.pairs) { return pending("pairs"); }
    const P = S.admin.pairs;
    return `<div class="callout"><h2>Preview: not released yet</h2>
      <p class="small" style="margin:6px 0 0">Members can't see anything, and entries are paused. Reshuffle until you're happy, then release.</p></div>
      <div class="panel" style="margin-top:12px">${checksHtml(P.checks)}
        <div class="row" style="margin:14px 0 4px"><button class="btn secondary" data-act="reshuffle">Reshuffle</button>
        <button class="btn" data-act="release">Release the draw</button></div>
        <button class="linkbtn small" data-act="discard">Discard preview and reopen entries</button></div>
      <div class="panel">${P.blind ? `<p class="small muted" style="margin-top:0">Your own Chris Mother is hidden. Turn off "Hide my Chris Mother" in Pairings to see it.</p>` : ""}${pairsTableHtml(P)}</div>` + couplesHtml();
  }

  const ck = S.admin.pairs?.checks;
  if (!S.admin.pairs && !S.admin.errors.pairs) loadAdmin("pairs");
  return `<div class="panel"><h2>Draw released</h2>
    <p style="margin-top:8px">Released on ${esc(fmtDate(g.drawn_at, true))} with ${g.participant_count} participants.</p>
    ${ck ? checksHtml(ck) : ""}
    ${rs === "drawn" ? `<p class="small muted">If you released by mistake, you can undo it until the first message is sent.</p>
      <button class="btn danger sm" data-act="undo-draw">Undo draw</button>` : ""}</div>` + couplesHtml();
}

function adminPairs() {
  const g = S.state.game;
  if (g.real_status === "open") return `<div class="panel"><p style="margin:0">Pairings appear once you prepare the draw.</p></div>`;
  if (!S.admin.pairs) { return pending("pairs"); }
  const P = S.admin.pairs;
  const blindBox = `<div class="panel noprint"><label class="switch"><input type="checkbox" data-act="blind" ${S.state.profile.blind_mode ? "checked" : ""}>
    <span><b>Hide my Chris Mother</b><br><span class="small muted">Masks the one name that would tell you who is buying for you. Turn it off on event day to print the full list for the reveal.</span></span></label></div>`;
  return blindBox + `<div class="panel"><div class="row noprint" style="justify-content:space-between;margin-bottom:8px"><h2>Pairings (${P.pairs.length})${P.status === "preview" ? " · preview" : ""}</h2>
    <button class="btn secondary sm" data-act="print">Print</button></div>
    <h2 class="print-only">${esc(g.title)}: pairings</h2>
    ${P.checks.couple_matches ? `<p class="error" style="margin-top:0">${P.checks.couple_matches} ${P.checks.couple_matches === 1 ? "couple is" : "couples are"} matched with each other. This can only happen after a drop-out in a very small group.</p>` : ""}
    ${pairsTableHtml(P)}</div>`;
}

function adminReports() {
  if (!S.admin.reported) { return pending("reported"); }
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

// Admin data is fetched on demand. A failed fetch is shown once (with a retry
// button) instead of being retried on every redraw.
S.admin.errors = {};
const LOAD_LABEL = { users: "members", pairs: "pairings", couples: "couples", reported: "reported messages", rsvp: "RSVPs" };
function pending(what) {
  const err = S.admin.errors[what];
  if (err) return `<div class="panel"><p class="error" style="margin-top:0">Couldn't load ${LOAD_LABEL[what]}: ${esc(err)}</p>
    <p class="small muted">If the app was just updated, make sure the latest update script has been run in Supabase.</p>
    <button class="btn secondary sm" data-act="adm-retry" data-w="${what}">Try again</button></div>`;
  loadAdmin(what);
  return `<p class="muted">Loading ${LOAD_LABEL[what]}…</p>`;
}
const inFlight = new Set();
async function loadAdmin(what) {
  if (inFlight.has(what) || S.admin.errors[what]) return;
  inFlight.add(what);
  try {
    if (what === "users") S.admin.users = await rpc("admin_list_users");
    if (what === "pairs") S.admin.pairs = await rpc("admin_pairings");
    if (what === "couples") { [S.admin.couples, S.admin.users] = await Promise.all([rpc("admin_list_couples"), rpc("admin_list_users")]); }
    if (what === "reported") S.admin.reported = await rpc("admin_reported_messages");
    if (what === "rsvp") S.admin.rsvp = await rpc("admin_rsvp_summary");
  } catch (e) { S.admin.errors[what] = errText(e); }
  inFlight.delete(what);
  if (S.view === "admin" && !isBusyTyping()) render();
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
      const g = S.state.game;
      if (wasFirst && g && g.opt_in_open && !S.state.joined) S.onboard = "join";
      else if (wasFirst && g && g.status !== "complete" && g.event_at && !hasRsvp(S.state)) S.onboard = "rsvp";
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
    if (kind === "couple") {
      if (!fd.a || !fd.b) return showErr("Choose both people.");
      if (fd.a === fd.b) return showErr("Choose two different people.");
      await rpc("admin_add_couple", { p_a: fd.a, p_b: fd.b });
      S.admin.couples = null; S.admin.pairs = null;
      const rs = S.state.game.real_status;
      render(); toast(rs === "preview" ? "Couple added. Reshuffle so the preview follows it." : rs === "open" ? "Couple added" : "Couple added. It applies to future draws.");
      return;
    }
    if (kind === "rsvp") {
      if (!fd.choice) return showErr("Choose one of the options.");
      const withKids = fd.choice === "family" || fd.choice === "both_kids";
      const kids = withKids ? parseInt(fd.kids, 10) : null;
      if (withKids && !(kids >= 1 && kids <= 10)) return showErr("Tell us how many kids are coming.");
      if (S.state.household) {
        const map = { both: [true, true], both_kids: [true, true], me_only: [true, false], partner_only: [false, true], neither: [false, false] };
        const [me, partner] = map[fd.choice];
        await rpc("set_household_rsvp", { p_me: me, p_partner: partner, p_kids: kids });
      } else {
        await rpc("set_rsvp", { p_choice: fd.choice, p_kids: kids });
      }
      await loadState(); S.rsvpEditing = false;
      if (S.onboard === "rsvp") {
        S.onboard = S.state.joined ? "done" : null; window.scrollTo(0, 0);
        if (!S.onboard) { S.view = "home"; location.hash = "#/home"; }
      }
      render(); toast(fd.choice === "cant" || fd.choice === "neither" ? "Thanks for letting us know" : "RSVP saved. See you there!");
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
        budget_min: fd.budget_min, budget_max: fd.budget_max, notes: fd.notes, event_details: fd.event_details } });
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
  if (e.target.name === "choice") {
    const f = e.target.closest("form"); const k = f?.querySelector(".kids");
    if (k) { k.hidden = !["family", "both_kids"].includes(e.target.value); if (!k.hidden) f.querySelector("#rk").focus(); }
    dirty = true;
  }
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
        b.disabled = true; await rpc("join_game"); await loadState();
        S.onboard = "wish"; S.addingWish = !(S.state.wishlist || []).length;
        window.scrollTo(0, 0); return render();
      case "onboard-rsvp-later":
        S.onboard = S.state.joined ? "done" : null; window.scrollTo(0, 0);
        if (!S.onboard) { S.view = "home"; location.hash = "#/home"; }
        return render();
      case "rsvp-change": S.rsvpEditing = true; return render();
      case "onboard-skip":
        if (S.state.game.event_at && !hasRsvp(S.state)) { S.onboard = "rsvp"; window.scrollTo(0, 0); return render(); }
        S.onboard = null; S.view = "home"; location.hash = "#/home"; return render();
      case "onboard-next": S.onboard = S.state.game.event_at && !hasRsvp(S.state) ? "rsvp" : "done"; S.editWish = null; S.addingWish = false; window.scrollTo(0, 0); return render();
      case "onboard-finish": {
        S.onboard = null; const v = b.dataset.v;
        if (S.view === v) return render();
        return setView(v);
      }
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
      case "adm-retry": delete S.admin.errors[b.dataset.w]; return render();
      case "adm-tab": S.admin.errors = {}; S.admin.tab = b.dataset.t; S.admin.users = S.admin.tab === "people" ? null : S.admin.users;
        if (S.admin.tab === "pairs" || S.admin.tab === "draw") S.admin.pairs = null; if (S.admin.tab === "draw") S.admin.couples = null; if (S.admin.tab === "rsvp") S.admin.rsvp = null; if (S.admin.tab === "reports") S.admin.reported = null; return render();
      case "u-status": {
        const s = b.dataset.s;
        if (s === "rejected" && !(await confirmDialog({ title: `Remove ${b.dataset.n || "this person"}?`, text: "They won't be able to use the app, and they're taken out of the game if they joined. You can restore access later.", ok: "Remove access", danger: true }))) return;
        await rpc("admin_set_user_status", { p_user: id, p_status: s });
        S.admin.users = null; render(); return toast(s === "approved" ? "Access restored" : "Access removed");
      }
      case "u-admin": {
        const on = b.dataset.on === "true";
        if (!(await confirmDialog({ title: on ? "Make super admin?" : "Remove super admin?", text: on ? "They'll be able to approve members, change settings and run the draw. Blind mode starts on for them." : "They'll go back to being a regular member.", ok: on ? "Make super admin" : "Remove" }))) return;
        await rpc("admin_set_admin", { p_user: id, p_is_admin: on }); S.admin.users = null; render(); return toast("Updated");
      }
      case "u-remove": {
        const rs = S.state.game.real_status;
        const text = rs === "drawn" ? "Their Chris Mother will take over their Chris Child. Nobody else's pairing changes, unless that would match a couple; then one other pair is swapped."
          : rs === "preview" ? "This throws away the current preview. Prepare the draw again afterwards." : "They'll be taken out of the draw.";
        if (!(await confirmDialog({ title: `Remove ${b.dataset.n} from the game?`, text, ok: "Remove", danger: true }))) return;
        await rpc("admin_remove_participant", { p_user: id }); S.admin.users = null; S.admin.pairs = null; S.directory = null; await loadState(); render(); return toast("Removed from the game");
      }
      case "draw":
      case "reshuffle":
        b.disabled = true;
        await rpc("admin_draw"); S.admin.pairs = null; await loadState(); render();
        return toast(act === "draw" ? "Preview ready. Members can't see it yet." : "Reshuffled");
      case "release": {
        const n = S.state.game.participant_count;
        if (!(await confirmDialog({ title: "Release the draw?", typeToConfirm: "RELEASE", ok: "Release the draw",
          text: `These pairings go live for <b>${n} participants</b>. Each one sees their Chris Child, and the app emails them. This can only be undone until the first message is sent.` }))) return;
        b.disabled = true;
        await rpc("admin_release_draw"); notify({ type: "draw" }); S.admin.pairs = null; await loadState(); render();
        return toast("Draw released. Participants are being emailed.");
      }
      case "discard":
        if (!(await confirmDialog({ title: "Discard this preview?", text: "The pairings are thrown away and entries reopen. Nothing was sent to members.", ok: "Discard preview" }))) return;
        await rpc("admin_discard_draw"); S.admin.pairs = null; await loadState(); render(); return toast("Preview discarded");
      case "couple-del":
        if (!(await confirmDialog({ title: `Remove ${b.dataset.n}?`, text: "They'll no longer be kept apart in the draw. A draw that's already released doesn't change.", ok: "Remove", danger: true }))) return;
        await rpc("admin_delete_couple", { p_id: id }); S.admin.couples = null; S.admin.pairs = null; render(); return toast("Couple removed");
      case "undo-draw":
        if (!(await confirmDialog({ title: "Undo the draw?", text: "All pairings are deleted and entries reopen. Participants who already looked will have seen their old Chris Child.", ok: "Undo draw", danger: true }))) return;
        await rpc("admin_undo_draw"); S.admin.pairs = null; await loadState(); render(); return toast("Draw undone");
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
      try { await loadState(); }
      catch (e) {
        // account deleted or session no longer valid: start again at the login screen
        if (/log in first|JWT|not found|invalid/i.test(errText(e))) { await sb.auth.signOut(); return; }
        toast(errText(e));
      }
      render();
    }
  }, 0);
});

if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
