import { createClient } from '@supabase/supabase-js';
import './style.css';

const config = {
  url: import.meta.env.VITE_SUPABASE_URL,
  key: import.meta.env.VITE_SUPABASE_ANON_KEY,
};
const db = config.url && config.key ? createClient(config.url, config.key) : null;
const app = document.querySelector('#app');
let session = null;
let profile = null;
let data = { game: null, participants: [], wishlists: [], child: null, messages: [], adminUsers: [], adminMessages: [], adminPairings: [] };
let selectedProfile = null;
let toastTimer;

const esc = (v = '') => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initials = n => (n || '?').split(/\s+/).slice(0, 2).map(x => x[0]).join('').toUpperCase();
const dateText = value => value ? new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(value)) : 'Not set';
const isAdmin = () => profile?.role === 'super_admin';
const notify = (message, error = false) => {
  document.querySelector('.toast')?.remove();
  const el = document.createElement('div'); el.className = `toast ${error ? 'error' : ''}`; el.textContent = message; document.body.append(el);
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.remove(), 3600);
};

function render() {
  if (!db) return renderSetup();
  if (!session) return renderAuth();
  if (!profile) return renderLoading('Finishing your account setup…');
  renderApp();
}

function renderSetup() {
  app.innerHTML = `<main class="setup-page"><div class="brand-mark">✳</div><p class="eyebrow">YOUNG INDIANS · PUDUCHERRY</p><h1>Christmas, made<br><em>a little more magical.</em></h1><p class="lede">The app is ready for its Supabase connection. Add the public project URL and key to your deployment settings to bring the member experience online.</p><div class="setup-card"><span class="setup-dot"></span><div><strong>Waiting for project settings</strong><small>Supabase URL and public anon key are not configured.</small></div></div><p class="setup-foot">No private keys belong in the website settings. SES credentials stay in Supabase Auth.</p></main>`;
}

function renderLoading(message) { app.innerHTML = `<main class="center-state"><span class="spinner"></span><p>${esc(message)}</p></main>`; }

function renderAuth() {
  app.innerHTML = `<main class="auth-page"><section class="auth-art"><div class="art-top"><span class="brand-mark">✳</span><span class="eyebrow">YI PUDUCHERRY</span></div><div class="art-copy"><span class="pill light">THE 2027 CHRISTMAS DRAW</span><h1>A little joy,<br><em>passed on.</em></h1><p>Join your Yi friends for a thoughtful Christmas child draw. Your surprise is waiting.</p></div><div class="art-foot"><span>✳</span><span>REGISTRATION OPEN · GATHERING DEC 27</span></div><div class="star star-a">✳</div><div class="star star-b">✦</div><div class="star star-c">✧</div></section><section class="auth-panel"><div class="auth-inner"><p class="eyebrow mobile-eyebrow">YI PUDUCHERRY · CHRISTMAS 2027</p><span class="auth-kicker">WELCOME TO THE CIRCLE</span><h2>Make your<br>season special.</h2><p class="auth-sub">Sign in or create your account with your email.</p><form id="auth-form"><label for="name" id="name-label" class="hidden">Your name</label><input id="name" name="name" autocomplete="name" placeholder="Your full name" class="hidden"/><label for="email">Email address</label><input id="email" name="email" type="email" autocomplete="email" placeholder="you@example.com" required/><button class="button primary wide" type="submit"><span id="auth-cta">Continue with email</span><span class="button-arrow">↗</span></button></form><p class="auth-privacy"><span>⌑</span> Your email is private and only used to secure your account.</p><p class="auth-toggle">New to the draw? <button id="signup-toggle" class="text-button">Create an account</button></p><p class="auth-error" id="auth-message" aria-live="polite"></p><div class="auth-note"><span>✦</span><p>We’ll email you a 6-digit sign-in code. No password or link to remember.</p></div></div></section></main>`;
  let signup = true;
  const nameField = document.querySelector('#name');
  const toggle = document.querySelector('#signup-toggle');
  const paint = () => { nameField.classList.toggle('hidden', !signup); nameField.required = signup; document.querySelector('#name-label').classList.toggle('hidden', !signup); document.querySelector('#auth-cta').textContent = signup ? 'Create account' : 'Continue with email'; toggle.textContent = signup ? 'Sign in instead' : 'Create an account'; document.querySelector('.auth-toggle').firstChild.textContent = signup ? 'Already registered? ' : 'New to the draw? '; };
  toggle.onclick = () => { signup = !signup; paint(); };
  document.querySelector('#auth-form').onsubmit = async e => {
    e.preventDefault(); const email = document.querySelector('#email').value.trim(); const msg = document.querySelector('#auth-message'); msg.textContent = 'Sending your 6-digit code…';
    try {
      const options = { email, options: { shouldCreateUser: true, ...(signup ? { data: { full_name: nameField.value.trim() } } : {}) } };
      const { error } = await db.auth.signInWithOtp(options);
      if (error) throw error;
      const inner = document.querySelector('.auth-inner');
      inner.innerHTML = `<p class="eyebrow mobile-eyebrow">YI PUDUCHERRY · CHRISTMAS 2027</p><span class="auth-kicker">CHECK YOUR EMAIL</span><h2>Enter your<br>6-digit code.</h2><p class="auth-sub">We sent a sign-in code to <strong>${esc(email)}</strong>.</p><form id="otp-form"><label for="email-code">Email code</label><input id="email-code" name="token" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="000000" required/><button class="button primary wide" type="submit">Verify code <span class="button-arrow">↗</span></button></form><p class="auth-error" id="otp-message" aria-live="polite"></p><button class="text-button" id="change-email">Use a different email</button><div class="auth-note"><span>✦</span><p>Your code expires shortly. Keep it private.</p></div>`;
      document.querySelector('#otp-form').onsubmit = async event => {
        event.preventDefault();
        const token = document.querySelector('#email-code').value.trim();
        const otpMsg = document.querySelector('#otp-message'); otpMsg.textContent = 'Checking your code…';
        const { error: verifyError } = await db.auth.verifyOtp({ email, token, type: 'email' });
        if (verifyError) { otpMsg.textContent = verifyError.message || 'That code could not be verified. Try again.'; return; }
      };
      document.querySelector('#change-email').onclick = () => renderAuth();
      document.querySelector('#email-code').focus();
      notify('Your 6-digit code is on its way.');
    } catch (err) { msg.textContent = err.message || 'Could not send the email. Please try again.'; }
  };
  paint();
}

async function loadData() {
  const [p, g, people, pair, msgs] = await Promise.all([
    db.from('profiles').select('id,full_name,role').eq('id', session.user.id).single(),
    db.from('game_settings').select('*').eq('id', 1).maybeSingle(),
    db.rpc('member_directory'),
    db.rpc('my_child'),
    db.rpc('my_messages'),
  ]);
  if (p.error) throw p.error;
  profile = p.data; data.game = g.data; data.participants = people.data || []; data.child = pair.data?.[0] || null; data.messages = msgs.data || [];
  if (profile.role === 'super_admin') {
    const [users, adminMsgs, pairings] = await Promise.all([
      db.rpc('admin_user_list'), db.rpc('admin_message_list'), db.rpc('admin_pairing_list'),
    ]);
    data.adminUsers = users.data || []; data.adminMessages = adminMsgs.data || []; data.adminPairings = pairings.data || [];
  }
  if (data.participants.length) {
    const { data: wishes } = await db.rpc('directory_wishlists'); data.wishlists = wishes || [];
  }
}

function renderApp() {
  const joined = data.participants.some(x => x.id === profile.id);
  const gameStatus = data.game?.status || 'registration';
  const drawDone = ['drawn', 'complete'].includes(gameStatus);
  app.innerHTML = `<div class="app-shell"><aside class="sidebar"><div class="sidebar-brand"><span class="brand-mark">✳</span><span>yi<span class="brand-sub">PUDUCHERRY</span></span></div><div class="season-label">THE CHRISTMAS DRAW <span>2027</span></div><nav class="main-nav"><button class="nav-link active" data-view="home"><span>⌂</span> Overview</button>${joined ? `<button class="nav-link" data-view="directory"><span>◉</span> Member directory</button><button class="nav-link" data-view="messages"><span>✉</span> Messages <i>${data.messages.filter(m => m.incoming).length || ''}</i></button>` : ''}${isAdmin() ? `<div class="nav-divider"></div><div class="nav-caption">ADMINISTRATION</div><button class="nav-link" data-view="admin"><span>⚙</span> Game settings</button>` : ''}</nav><div class="sidebar-bottom"><div class="sidebar-event"><span class="event-icon">✦</span><div><strong>Christmas gathering</strong><small>${dateText(data.game?.event_date)}</small></div></div><button class="user-chip" id="signout"><span class="avatar">${esc(initials(profile.full_name))}</span><span class="user-names"><strong>${esc(profile.full_name)}</strong><small>${isAdmin() ? 'Super admin' : 'Yi member'}</small></span><span class="more">•••</span></button></div></aside><main class="main-content"><header class="topbar"><div class="breadcrumb">Yi Puducherry <span>/</span> <strong>${esc(profile.full_name.split(' ')[0])}'s space</strong></div><div class="top-actions"><span class="season-chip"><span class="live-dot"></span> 2027 DRAW</span><button class="help-button" title="Help">?</button></div></header><div class="page-content" id="page-content"></div></main></div>`;
  document.querySelector('#signout').onclick = async () => { await db.auth.signOut(); };
  document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => { document.querySelectorAll('[data-view]').forEach(x => x.classList.remove('active')); b.classList.add('active'); if (b.dataset.view === 'home') homeView(); if (b.dataset.view === 'directory') directoryView(); if (b.dataset.view === 'messages') messagesView(); if (b.dataset.view === 'admin') adminView(); });
  homeView();
}

function homeView() {
  const joined = data.participants.some(x => x.id === profile.id);
  const drawDone = ['drawn', 'complete'].includes(data.game?.status);
  const pc = document.querySelector('#page-content');
  pc.innerHTML = `<section class="welcome-row"><div><p class="eyebrow">${drawDone ? 'THE DRAW IS IN' : 'A SEASON OF GIVING'}</p><h1>${esc(profile.full_name.split(' ')[0])}, make it <em>meaningful.</em></h1><p class="welcome-sub">A small gesture can make someone’s Christmas brighter.</p></div><div class="greeting-seal"><span>✳</span><small>YI<br>CHRISTMAS<br>2027</small></div></section><section class="hero-card"><div class="hero-copy"><span class="pill">${drawDone ? 'YOUR SURPRISE IS READY' : 'THE YI CHRISTMAS DRAW'}</span><h2>${drawDone && data.child ? 'Someone is waiting<br>for a little joy.' : joined ? 'You’re in the<br>Christmas draw.' : 'Give a little.<br><em>Get a little magic.</em>'}</h2><p>${drawDone && data.child ? 'Your Christmas child is ready. Keep it a secret until the gathering.' : joined ? 'You’re officially part of this year’s Christmas child draw.' : 'Join the Yi Puducherry community in making the season special for someone.'}</p>${!joined && !drawDone ? `<button class="button cream" id="join-game">Join the draw <span>↗</span></button>` : ''}${joined && !drawDone ? `<div class="joined-note"><span>✓</span> Your name is in the draw</div><button class="text-button withdraw-button" id="withdraw-game">Withdraw before the draw</button>` : ''}</div><div class="hero-art" aria-hidden="true"><div class="moon"></div><div class="tree tree-back"></div><div class="tree tree-front"></div><div class="gift gift-one"><i></i></div><div class="gift gift-two"><i></i></div><span class="art-star">✦</span><span class="art-star small">✧</span></div><div class="hero-foot"><span>✳</span><span>AN ACT OF KINDNESS, A MEMORY FOR LIFE</span></div></section><section class="content-grid"><div class="section-card dates-card"><div class="card-heading"><div><span class="eyebrow">MARK YOUR CALENDAR</span><h3>Two dates to remember</h3></div><span class="heading-icon">▦</span></div><div class="date-row"><div class="date-icon">01</div><div><small>REGISTRATION CLOSES</small><strong>${dateText(data.game?.registration_closes_at)}</strong></div><span class="date-arrow">↗</span></div><div class="date-row"><div class="date-icon gold">02</div><div><small>CHRISTMAS GATHERING</small><strong>${dateText(data.game?.event_date)}</strong></div><span class="date-arrow">↗</span></div><p class="dates-foot">Opt-in stays open until the super admin starts the draw.</p></div><div class="section-card wishlist-card"><div class="card-heading"><div><span class="eyebrow">A LITTLE INSPIRATION</span><h3>Your wish list</h3></div><span class="heading-icon gift-icon">♧</span></div><p class="card-copy">A few ideas can help your Christmas mother pick something you’ll love. Sharing is entirely optional.</p><div class="wishlist-preview">${wishlistPreview()}</div>${joined && !drawDone ? `<button class="text-button" data-edit-wishlist>Manage your wish list <span>↗</span></button>` : !joined ? `<span class="muted-small">Join the draw to add gift ideas</span>` : ''}</div></section>${drawDone ? `<section class="child-card"><div class="child-icon">✦</div><div><small>YOUR CHRISTMAS CHILD</small><h3>${esc(data.child?.full_name || 'Your assignment is ready')}</h3><p>Keep it a surprise until the gathering. You can browse their gift ideas in the member directory.</p></div><button class="button outline" data-view="directory">View their wish list <span>↗</span></button></section>` : ''}<div class="page-endnote"><span>✳</span> A little thought goes a long way.</div>`;
  document.querySelector('#join-game')?.addEventListener('click', joinGame);
  document.querySelector('#withdraw-game')?.addEventListener('click', withdrawGame);
  document.querySelector('[data-edit-wishlist]')?.addEventListener('click', () => wishlistModal());
  document.querySelectorAll('[data-view="directory"]').forEach(b => b.onclick = () => { document.querySelector('[data-view="directory"]')?.click(); });
}

function wishlistPreview() {
  const items = data.wishlists.filter(w => w.owner_id === profile.id);
  if (!items.length) return `<span class="wishlist-empty">♡ <span>No gift ideas added yet</span></span>`;
  return items.slice(0, 3).map(x => `<span class="wish-tag">♡ ${esc(x.title)}</span>`).join('') + (items.length > 3 ? `<span class="wish-tag more-tag">+${items.length - 3}</span>` : '');
}

async function joinGame() {
  const { error } = await db.rpc('set_participation', { wants_in: true });
  if (error) return notify(error.message, true);
  notify('You’re in! Your name has been added to the draw.'); await refresh();
}

async function withdrawGame() {
  if (!confirm('Withdraw from the Christmas draw? You can opt in again until the super admin starts the draw.')) return;
  const { error } = await db.rpc('set_participation', { wants_in: false });
  if (error) return notify(error.message, true);
  notify('You have withdrawn from the draw.'); await refresh();
}

function directoryView() {
  const pc = document.querySelector('#page-content');
  const people = data.participants;
  pc.innerHTML = `<div class="subpage-head"><div><p class="eyebrow">THE YI CIRCLE</p><h1>Member <em>directory.</em></h1><p>Get to know everyone taking part. Select a member to see their wish list.</p></div><div class="member-count"><strong>${people.length.toString().padStart(2, '0')}</strong><span>PARTICIPANTS</span></div></div><div class="directory-tools"><label class="search-box"><span>⌕</span><input id="member-search" placeholder="Find a member" autocomplete="off"></label><span class="directory-caption">PARTICIPATING MEMBERS</span></div><div class="member-grid" id="member-grid">${people.map(personCard).join('')}</div><div class="page-endnote"><span>✳</span> A community that gives together.</div>`;
  document.querySelector('#member-search').oninput = e => { const q = e.target.value.toLowerCase(); document.querySelector('#member-grid').innerHTML = people.filter(p => p.full_name.toLowerCase().includes(q)).map(personCard).join('') || `<p class="empty-search">No members found.</p>`; bindPersonCards(); };
  bindPersonCards();
}

function personCard(p) { return `<button class="member-card" data-member="${esc(p.id)}"><span class="avatar large">${esc(initials(p.full_name))}</span><span class="member-card-info"><strong>${esc(p.full_name)}</strong><small>Yi member${p.id === profile.id ? ' · You' : ''}</small></span><span class="member-arrow">↗</span></button>`; }
function bindPersonCards() { document.querySelectorAll('[data-member]').forEach(btn => btn.onclick = () => showMember(btn.dataset.member)); }

function showMember(id) {
  const person = data.participants.find(p => p.id === id); if (!person) return;
  const wishes = data.wishlists.filter(w => w.owner_id === id);
  const modal = document.createElement('div'); modal.className = 'modal-backdrop'; modal.innerHTML = `<section class="modal"><button class="modal-close" aria-label="Close">×</button><div class="profile-modal-head"><span class="avatar huge">${esc(initials(person.full_name))}</span><div><small>YI PARTICIPANT</small><h2>${esc(person.full_name)}</h2><p>Taking part in the Christmas draw</p></div></div><div class="modal-section-title"><span>GIFT IDEAS</span><small>${wishes.length} of 5</small></div>${wishes.length ? `<div class="wish-list">${wishes.map(w => `<div class="wish-row"><span class="wish-heart">♡</span><span><strong>${esc(w.title)}</strong>${w.url ? `<a href="${esc(w.url)}" target="_blank" rel="noopener noreferrer">View idea <span>↗</span></a>` : ''}</span></div>`).join('')}</div>` : `<div class="empty-wishlist">No gift ideas shared just yet.</div>`}</section>`;
  document.body.append(modal); modal.querySelector('.modal-close').onclick = () => modal.remove(); modal.onclick = e => { if (e.target === modal) modal.remove(); };
}

function messagesView() {
  const pc = document.querySelector('#page-content');
  if (!['drawn', 'complete'].includes(data.game?.status)) { pc.innerHTML = `<div class="subpage-head"><div><p class="eyebrow">A NOTE, FROM THE HEART</p><h1>Messages <em>of kindness.</em></h1><p>Once the draw begins, you can send anonymous notes to the person you’re surprising and to your Secret Santa.</p></div></div><div class="locked-card"><span>✉</span><h3>Messages open after the draw</h3><p>When the admin starts the draw, you’ll be able to send a little encouragement to your Christmas child or your Secret Santa.</p></div>`; return; }
  pc.innerHTML = `<div class="subpage-head"><div><p class="eyebrow">A NOTE, FROM THE HEART</p><h1>Messages <em>of kindness.</em></h1><p>Send a thoughtful note anonymously. Your identity stays hidden from the recipient.</p></div></div><section class="message-compose-grid"><button class="message-destination" data-destination="child"><span class="destination-icon">✧</span><small>WRITE A NOTE TO</small><strong>Your Christmas child</strong><span class="destination-desc">A kind word for the person you’re surprising.</span><i>↗</i></button><button class="message-destination" data-destination="santa"><span class="destination-icon gold">✦</span><small>WRITE A NOTE TO</small><strong>Your Secret Santa</strong><span class="destination-desc">Send a message. Their name stays secret.</span><i>↗</i></button></section><section class="section-card inbox-card"><div class="card-heading"><div><span class="eyebrow">YOUR NOTES</span><h3>Message history</h3></div><span class="heading-icon">✉</span></div><div class="message-list">${data.messages.length ? data.messages.map(messageRow).join('') : `<div class="empty-wishlist">No messages just yet. Send a little kindness to start.</div>`}</div></section>`;
  document.querySelectorAll('[data-destination]').forEach(b => b.onclick = () => composeMessage(b.dataset.destination));
}

function messageRow(m) { return `<div class="message-row"><span class="message-dot ${m.incoming ? 'incoming' : ''}">${m.incoming ? '↓' : '↑'}</span><div><strong>${m.incoming ? 'A note for you' : `Your note to ${m.kind === 'santa' ? 'your Secret Santa' : 'your Christmas child'}`}</strong><small>${new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(m.created_at))}</small><p>${esc(m.body)}</p></div><span class="anonymous-tag">ANONYMOUS</span></div>`; }

function composeMessage(kind) {
  const modal = document.createElement('div'); modal.className = 'modal-backdrop'; const label = kind === 'santa' ? 'your Secret Santa' : 'your Christmas child';
  modal.innerHTML = `<section class="modal compose-modal"><button class="modal-close" aria-label="Close">×</button><p class="eyebrow">A LITTLE KINDNESS</p><h2>Send a note to<br><em>${label}.</em></h2><p class="compose-sub">Your name will stay hidden. Write something warm and thoughtful.</p><form id="message-form"><label for="message-body">YOUR MESSAGE</label><textarea id="message-body" maxlength="1000" required placeholder="Write your message here…"></textarea><div class="compose-footer"><small><span id="char-count">0</span> / 1000</small><button class="button primary" type="submit">Send anonymously <span>↗</span></button></div></form></section>`;
  document.body.append(modal); const text = modal.querySelector('textarea'); text.oninput = () => modal.querySelector('#char-count').textContent = text.value.length; modal.querySelector('.modal-close').onclick = () => modal.remove(); modal.onclick = e => { if (e.target === modal) modal.remove(); };
  modal.querySelector('#message-form').onsubmit = async e => { e.preventDefault(); const body = text.value.trim(); if (!body) return; const { error } = await db.rpc('send_anonymous_message', { destination: kind, message_body: body }); if (error) return notify(error.message, true); modal.remove(); notify('Your anonymous note has been sent.'); await refresh(); messagesView(); };
}

function adminView() {
  const pc = document.querySelector('#page-content'); const g = data.game || {};
  pc.innerHTML = `<div class="subpage-head"><div><p class="eyebrow">SUPER ADMIN</p><h1>Game <em>settings.</em></h1><p>Manage the important dates, participant access and the draw.</p></div><span class="admin-badge">✦ ADMIN</span></div><div class="admin-grid"><section class="section-card admin-card"><div class="card-heading"><div><span class="eyebrow">DATES MEMBERS CAN SEE</span><h3>Game timeline</h3></div><span class="heading-icon">▦</span></div><form id="date-form" class="settings-form"><label>Registration closes<input type="date" id="close-date" value="${esc(g.registration_closes_at?.slice(0, 10) || '2026-12-26')}"></label><label>Christmas gathering<input type="date" id="event-date" value="${esc(g.event_date?.slice(0, 10) || '2026-12-27')}"></label><button class="button outline" type="submit">Save dates</button><p class="settings-note">Members can opt in now. Opt-in closes only when you manually start the draw. No scheduler runs.</p></form></section><section class="section-card admin-card draw-admin"><div class="card-heading"><div><span class="eyebrow">MANUAL CONTROL</span><h3>${g.status === 'registration' ? 'Start the draw' : g.status === 'drawn' ? 'Draw is complete' : 'Game complete'}</h3></div><span class="heading-icon">✦</span></div><p class="card-copy">${g.status === 'registration' ? `There are ${data.participants.length} opted-in members. Starting the draw closes participation and assigns each member exactly one Christmas child.` : 'Assignments are locked. Participants can see their own child, but the app will not reveal their Secret Santa.'}</p>${g.status === 'registration' ? `<button class="button danger" id="draw-now" ${data.participants.length < 2 ? 'disabled' : ''}>Draw now <span>↗</span></button>` : ''}${g.status === 'drawn' ? `<button class="button outline" id="complete-game">Mark game complete</button>` : ''}<div class="draw-status"><span class="status-dot ${g.status === 'registration' ? 'open' : ''}"></span><span>${g.status === 'registration' ? 'ACCEPTING MEMBERS UNTIL DRAW' : g.status === 'drawn' ? 'DRAWN · PAIRINGS HIDDEN IN APP' : 'COMPLETE · REVEAL HAPPENS IN PERSON'}</span></div></section></div><section class="section-card admin-card"><div class="card-heading"><div><span class="eyebrow">MEMBER ACCESS</span><h3>Super admins</h3></div><span class="heading-icon">♙</span></div><p class="card-copy">Promote a verified member account to super admin. Only existing users can be promoted.</p><div class="admin-member-list">${data.adminUsers.map(p => `<div class="admin-member-row"><span class="avatar">${esc(initials(p.full_name))}</span><strong>${esc(p.full_name)}${p.email ? `<small class="admin-email">${esc(p.email)}</small>` : ''}</strong>${p.role === 'super_admin' ? `<span class="admin-pill">SUPER ADMIN</span>` : `<button class="text-button" data-promote="${esc(p.id)}">Make admin ↗</button>`}</div>`).join('') || '<p class="empty-wishlist">No verified accounts yet.</p>'}</div></section><section class="section-card admin-card admin-audit"><div class="card-heading"><div><span class="eyebrow">PRIVATE ADMIN VIEW</span><h3>Draw & message log</h3></div><span class="heading-icon">⌕</span></div><p class="card-copy">This information is visible to super admins only. Members never see their Secret Santa’s identity in the app.</p><div class="audit-subhead">PAIRINGS</div><div class="admin-member-list">${data.adminPairings.map(x => `<div class="audit-row"><strong>${esc(x.santa_name)}</strong><span>→</span><strong>${esc(x.child_name)}</strong></div>`).join('') || '<p class="empty-wishlist">Pairings appear after the draw.</p>'}</div><div class="audit-subhead">MESSAGES · SENDER → RECIPIENT</div><div class="admin-member-list">${data.adminMessages.map(x => `<div class="audit-message"><div><strong>${esc(x.sender_name)} <span>→</span> ${esc(x.recipient_name)}</strong><small>${new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short'}).format(new Date(x.created_at))}</small></div><p>${esc(x.body)}</p></div>`).join('') || '<p class="empty-wishlist">No messages yet.</p>'}</div></section>`;
  document.querySelector('#date-form').onsubmit = async e => { e.preventDefault(); const { error } = await db.rpc('update_game_dates', { close_date: document.querySelector('#close-date').value || null, gathering_date: document.querySelector('#event-date').value || null }); if (error) return notify(error.message, true); notify('Dates saved.'); await refresh(); adminView(); };
  document.querySelector('#draw-now')?.addEventListener('click', async () => { if (!confirm(`Start the draw for ${data.participants.length} members? This permanently locks participation.`)) return; const { error } = await db.rpc('start_game_draw'); if (error) return notify(error.message, true); notify('The draw is complete. Assignments are locked.'); await refresh(); adminView(); });
  document.querySelector('#complete-game')?.addEventListener('click', async () => { if (!confirm('Mark the game complete? Pairings will remain private in the app.')) return; const { error } = await db.rpc('complete_game'); if (error) return notify(error.message, true); notify('Game marked complete.'); await refresh(); adminView(); });
  document.querySelectorAll('[data-promote]').forEach(b => b.onclick = async () => { if (!confirm('Make this verified Yi member a super admin?')) return; const { error } = await db.rpc('promote_super_admin', { target_user: b.dataset.promote }); if (error) return notify(error.message, true); notify('Super admin access granted.'); await refresh(); adminView(); });
}

function wishlistModal() {
  const wishes = data.wishlists.filter(w => w.owner_id === profile.id);
  const modal = document.createElement('div'); modal.className = 'modal-backdrop'; modal.innerHTML = `<section class="modal wishlist-editor"><button class="modal-close" aria-label="Close">×</button><p class="eyebrow">OPTIONAL, ALWAYS THOUGHTFUL</p><h2>Your gift <em>ideas.</em></h2><p class="compose-sub">Add up to five ideas. A name is required; a link is optional.</p><div class="wish-editor-list">${wishes.map((w, i) => `<div class="wish-editor-row"><span>${String(i + 1).padStart(2, '0')}</span><div><strong>${esc(w.title)}</strong>${w.url ? `<small>${esc(w.url)}</small>` : ''}</div><button data-delete-wish="${esc(w.id)}" aria-label="Remove ${esc(w.title)}">×</button></div>`).join('')}</div>${wishes.length < 5 ? `<form id="wish-form" class="wish-form"><input name="title" maxlength="100" placeholder="Gift idea name" required><input name="url" type="url" placeholder="Link (optional)"><button class="button outline" type="submit">Add idea <span>＋</span></button></form>` : `<p class="muted-small">You’ve added five ideas. Remove one to make room.</p>`}<p class="settings-note">Your Secret Santa sees your gift ideas. They won’t see your email address.</p></section>`;
  document.body.append(modal); modal.querySelector('.modal-close').onclick = () => modal.remove(); modal.onclick = e => { if (e.target === modal) modal.remove(); };
  modal.querySelector('#wish-form')?.addEventListener('submit', async e => { e.preventDefault(); const fd = new FormData(e.target); const { error } = await db.rpc('add_wishlist_item', { item_title: fd.get('title').trim(), item_url: fd.get('url').trim() || null }); if (error) return notify(error.message, true); modal.remove(); await refresh(); wishlistModal(); });
  modal.querySelectorAll('[data-delete-wish]').forEach(b => b.onclick = async () => { const { error } = await db.rpc('remove_wishlist_item', { item_id: b.dataset.deleteWish }); if (error) return notify(error.message, true); modal.remove(); await refresh(); wishlistModal(); });
}

async function refresh() { await loadData(); renderApp(); }

async function start() {
  if (!db) return render();
  const { data: auth } = await db.auth.getSession(); session = auth.session;
  db.auth.onAuthStateChange((_event, next) => { session = next; setTimeout(async () => { try { if (session) await loadData(); else profile = null; render(); } catch (err) { notify(err.message, true); } }, 0); });
  if (session) { try { await loadData(); } catch (err) { app.innerHTML = `<main class="center-state"><h2>We couldn’t load your account</h2><p>${esc(err.message)}</p><button class="button outline" onclick="location.reload()">Try again</button></main>`; return; } }
  render();
  if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('/sw.js').catch(() => {});
}

start();
