import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInAnonymously, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, sendPasswordResetEmail, signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc, collection,
  query, where, orderBy, limit, onSnapshot, serverTimestamp, writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

/* ---------- small helpers ---------- */

const app = document.getElementById("app");
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const BLOCKS = [["morning", "Morning", "🌅"], ["afternoon", "Afternoon", "☀️"], ["evening", "Evening", "🌙"]];

const ls = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
};

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  const p = props || {};
  Object.keys(p).forEach((k) => {
    const v = p[k];
    if (k === "class") el.className = v;
    else if (k.indexOf("on") === 0 && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, "");
    else if (v !== false && v != null) el.setAttribute(k, v);
  });
  kids.flat(Infinity).forEach((kid) => {
    if (kid == null || kid === false) return;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  });
  return el;
}

function fill(el, ...nodes) {
  el.textContent = "";
  nodes.flat(Infinity).forEach((n) => { if (n != null && n !== false) el.append(n); });
}

function show(...nodes) { fill(app, ...nodes); }

let toastTimer = null;
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}

function todayStr() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 characters, no look-alikes
function makeCode() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let s = "";
  bytes.forEach((b) => { s += CODE_CHARS[b % 32]; });
  return s;
}
function normCode(s) { return String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, ""); }
function fmtCode(s) { return s.replace(/(.{4})(?=.)/g, "$1-"); }

function friendlyError(e) {
  const c = (e && e.code) || "";
  if (c.indexOf("auth/invalid-credential") >= 0 || c.indexOf("auth/wrong-password") >= 0 || c.indexOf("auth/user-not-found") >= 0) return "Wrong email or password.";
  if (c.indexOf("auth/email-already-in-use") >= 0) return "That email already has an account. Use Sign in.";
  if (c.indexOf("auth/weak-password") >= 0) return "Password needs at least 6 characters.";
  if (c.indexOf("auth/invalid-email") >= 0) return "That email doesn't look right.";
  if (c.indexOf("auth/operation-not-allowed") >= 0) return "That sign-in method isn't switched on in Firebase yet (see README step 2).";
  if (c.indexOf("permission-denied") >= 0) return "Not allowed. Check the Firestore rules were published (README step 4).";
  return (e && e.message) || "Something went wrong.";
}

/* ---------- messages (shared by kid and parent) ---------- */

function msgMs(m) { const t = m.createdAt; return t && t.toMillis ? t.toMillis() : Date.now(); }
// Messages only live for one day: anything from before today is hidden everywhere,
// and deleted for good whenever a parent has the app open (only a parent may delete).
function startOfToday() { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
function isToday(m) { return msgMs(m) >= startOfToday(); }

function readKey(me, kidId) { return "read_" + me + "_" + kidId; }
function unreadCount(msgs, me, kidId) {
  const last = Number(ls.get(readKey(me, kidId))) || 0;
  return msgs.filter((m) => m.kidId === kidId && m.from !== me && msgMs(m) > last).length;
}
function markRead(msgs, me, kidId) {
  let latest = Number(ls.get(readKey(me, kidId))) || 0;
  msgs.forEach((m) => { if (m.kidId === kidId && m.from !== me) latest = Math.max(latest, msgMs(m)); });
  ls.set(readKey(me, kidId), String(latest));
}
function fmtTime(ms) {
  const d = new Date(ms);
  const t = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  return d.toDateString() === new Date().toDateString() ? t : DAY_NAMES[d.getDay()] + " " + d.getDate() + "/" + (d.getMonth() + 1) + " " + t;
}

/* Message sound: a short two-note chime made with the Web Audio API (no sound file).
   Browsers only allow sound after the person has touched the page once, so we unlock on the first tap. */
let audioCtx = null;
function unlockAudio() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!audioCtx && AC) audioCtx = new AC();
    if (audioCtx && audioCtx.state === "suspended") audioCtx.resume();
  } catch (e) { /* ignore */ }
}
["pointerdown", "keydown", "touchstart"].forEach((ev) => document.addEventListener(ev, unlockAudio, { passive: true }));

function chime() {
  try { if (navigator.vibrate) navigator.vibrate([120, 60, 120]); } catch (e) { /* ignore */ }
  if (!audioCtx || audioCtx.state !== "running") return;
  const t0 = audioCtx.currentTime;
  [[880, 0], [1318.5, 0.14]].forEach(([freq, at]) => {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0 + at);
    gain.gain.exponentialRampToValueAtTime(0.35, t0 + at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.45);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(t0 + at);
    osc.stop(t0 + at + 0.5);
  });
}

/* Phone notifications. These work while the app is open or recently in the background.
   (Reaching a fully closed app would need a server; this app has none.) */
function notificationsAvailable() { return "Notification" in window; }

function showNotice(title, body) {
  if (!notificationsAvailable() || Notification.permission !== "granted") return;
  try {
    if (navigator.serviceWorker && navigator.serviceWorker.ready) {
      navigator.serviceWorker.ready.then((reg) => reg.showNotification(title, {
        body: body, icon: "icon-192.png", badge: "icon-192.png", tag: "family-chores-msg", renotify: true
      })).catch(() => {});
    }
  } catch (e) { /* ignore */ }
}

// Number on the app icon (installed app on Android / desktop).
function setBadge(n) {
  try {
    if (n > 0 && navigator.setAppBadge) navigator.setAppBadge(n).catch(() => {});
    else if (navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {});
  } catch (e) { /* ignore */ }
}

// A card with a button that asks permission to show notifications. Null if not needed.
function notifyPrompt(redraw) {
  if (!notificationsAvailable() || Notification.permission !== "default") return null;
  return h("div", { class: "card row" },
    h("div", { class: "grow small" }, "🔔 Get a notification when a new message arrives."),
    h("button", { class: "small", onclick: () => {
      Promise.resolve(Notification.requestPermission()).then(redraw, redraw);
    } }, "Turn on"));
}

// Returns a snapshot handler for messages. When a message from the other side arrives
// it chimes, and shows a phone notification if the app is in the background.
// (The first snapshot is just the existing history, so it stays silent.)
function messageNotifier(me, who) {
  let first = true;
  return (snap) => {
    if (!first) {
      const fresh = snap.docChanges().filter((c) => c.type === "added" && !c.doc.metadata.hasPendingWrites && c.doc.data().from !== me);
      if (fresh.length) {
        chime();
        if (document.hidden) {
          const m = fresh[fresh.length - 1].doc.data();
          showNotice("New message from " + who(m), m.text);
        }
      }
    }
    first = false;
  };
}

// A chat between one kid and the parent. `me` is "kid" or "parent".
function buildThread(fid, me, kidId, otherName) {
  const chat = h("div", { class: "chat" });
  const input = h("input", { type: "text", placeholder: "Message " + otherName + "…", maxlength: "500", autocomplete: "off" });
  const send = async () => {
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    try {
      await addDoc(col(fid, "messages"), { kidId: kidId, from: me, text: text, createdAt: serverTimestamp() });
    } catch (e) { input.value = text; toast(friendlyError(e)); }
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); send(); } });
  const el = h("div", null, chat, h("div", { class: "sendrow" }, input, h("button", { onclick: send }, "Send")));
  let first = true;
  const update = (msgs) => {
    const mine = msgs.filter((m) => m.kidId === kidId).sort((a, b) => msgMs(a) - msgMs(b));
    const nearBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 80;
    fill(chat, mine.length ? mine.map((m) => h("div", { class: "bubble " + (m.from === me ? "mine" : "theirs") },
      h("div", null, m.text),
      h("div", { class: "time" }, fmtTime(msgMs(m))))) : h("p", { class: "muted center" }, "No messages today. Say hi! 👋"));
    if (first || nearBottom) chat.scrollTop = chat.scrollHeight;
    first = false;
  };
  return { el, update };
}

/* ---------- routine step form (used by kids for their own steps) ---------- */

function stepFields(init) {
  const i = init || {};
  const title = h("input", { type: "text", placeholder: "e.g. Read for 10 minutes", maxlength: "60", value: i.title || "" });
  const block = h("select", null, BLOCKS.map(([k, l]) => h("option", { value: k }, l)));
  block.value = i.block || "morning";
  const have = i.days || ALL_DAYS;
  const boxes = ALL_DAYS.map((d) => h("input", { type: "checkbox", value: String(d), checked: have.indexOf(d) >= 0 }));
  const skip = h("input", { type: "checkbox", checked: !!i.skipHol });
  const err = h("p", { class: "error" });
  const el = h("div", null,
    h("label", null, "Step"), title,
    h("label", null, "When"), block,
    h("label", null, "Days"),
    h("div", { class: "days" }, ALL_DAYS.map((d) => h("label", null, boxes[d], DAY_NAMES[d]))),
    h("label", { class: "check" }, skip, "🏖️ Skip on holiday"),
    err);
  return {
    el,
    read() {
      fill(err, "");
      const t = title.value.trim();
      const days = boxes.filter((b) => b.checked).map((b) => Number(b.value));
      if (!t) { fill(err, "Give the step a name."); return null; }
      if (!days.length) { fill(err, "Pick at least one day."); return null; }
      return { title: t, block: block.value, days: days, skipHol: skip.checked };
    },
    reset() { title.value = ""; skip.checked = false; boxes.forEach((b) => { b.checked = true; }); }
  };
}

/* ---------- one-off jobs and wallets ---------- */

// Money is stored in cents, screen time in minutes. Change the symbol to suit your currency.
const CURRENCY = "R";
const fmtMoney = (c) => (c < 0 ? "-" : "") + CURRENCY + (Math.abs(c) / 100).toFixed(2);
const fmtAmount = (type, a) => (type === "time" ? a + " min" : fmtMoney(a));
const fmtSigned = (type, a) => (a > 0 ? "+" : "") + fmtAmount(type, a);
function fmtDay(s) { const d = dayToDate(s); return DAY_NAMES[d.getDay()] + " " + d.getDate() + "/" + (d.getMonth() + 1); }
function walletTotals(txs, kidId) {
  const t = { time: 0, money: 0 };
  txs.filter((x) => x.kidId === kidId).forEach((x) => { t[x.type] = (t[x.type] || 0) + (Number(x.amount) || 0); });
  return t;
}
function parseAmount(type, str) {
  const v = parseFloat(str);
  if (!(v > 0)) return 0;
  return type === "time" ? Math.round(v) : Math.round(v * 100);
}

// Form for proposing a job. Pass true to include a "For" kid picker (parent side).
function jobFields(withKid) {
  const kidSel = withKid ? h("select") : null;
  const title = h("input", { type: "text", placeholder: "e.g. Wash the car", maxlength: "60" });
  const date = h("input", { type: "date", value: todayStr() });
  const type = h("select", null,
    h("option", { value: "time" }, "⏱ Screen time (minutes)"),
    h("option", { value: "money" }, "💵 Money"));
  const amtLabel = h("label", null, "Minutes");
  const amount = h("input", { type: "number", min: "1", step: "any", placeholder: "e.g. 15" });
  type.addEventListener("change", () => { fill(amtLabel, type.value === "time" ? "Minutes" : "Amount (" + CURRENCY + ")"); });
  const err = h("p", { class: "error" });
  const el = h("div", null,
    withKid ? [h("label", null, "For"), kidSel] : null,
    h("label", null, "Job"), title,
    h("label", null, "Date"), date,
    h("label", null, "Reward"), type,
    amtLabel, amount, err);
  return {
    el,
    setKids(kids) {
      if (!kidSel) return;
      const prev = kidSel.value;
      fill(kidSel, kids.map((k) => h("option", { value: k.id }, k.name)));
      if (prev && kids.some((k) => k.id === prev)) kidSel.value = prev;
    },
    read() {
      fill(err, "");
      const t = title.value.trim();
      const amt = parseAmount(type.value, amount.value);
      if (kidSel && !kidSel.value) { fill(err, "Add a kid first (Kids tab)."); return null; }
      if (!t) { fill(err, "Give the job a name."); return null; }
      if (!date.value || date.value < todayStr()) { fill(err, "Pick today or a day in the future."); return null; }
      if (!amt) { fill(err, "Type how much it is worth."); return null; }
      const out = { title: t, date: date.value, type: type.value, amount: amt };
      if (kidSel) out.kidId = kidSel.value;
      return out;
    },
    reset() { title.value = ""; amount.value = ""; }
  };
}

/* ---------- holiday mode ---------- */

// holiday = { on: true, until: "YYYY-MM-DD" or "" }. Ends by itself after the "until" date.
function isHoliday(hol, day) { return !!(hol && hol.on && (!hol.until || day <= hol.until)); }

/* ---------- home screen tiles ---------- */

// items: [{ label, emoji, color, badge, go }]
function tileGrid(items) {
  return h("div", { class: "tiles" }, items.map((t) =>
    h("button", { class: "tile " + t.color, onclick: t.go },
      h("span", { class: "emoji" }, t.emoji),
      h("span", { class: "tlabel" }, t.label),
      t.badge ? h("span", { class: "badge" }, t.badge) : null)));
}
const homeBtn = (go) => h("button", { class: "homebtn", onclick: go }, "🏠 Home");

/* ---------- weekly rotation ---------- */

// Three jobs that rotate between kids every Monday, in this order.
const ROT = [
  { id: "kitchen", name: "Kitchen" },
  { id: "pet", name: "Pet Cleanup" },
  { id: "dog", name: "Dog food and Water" }
];
const rotName = (id) => { const c = ROT.find((x) => x.id === id); return c ? c.name : id; };

function dayToDate(s) { const p = s.split("-"); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 12); }
function dateToDay(d) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function mondayOf(s) { const d = dayToDate(s); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return dateToDay(d); }
function addWeeks(s, n) { const d = dayToDate(s); d.setDate(d.getDate() + 7 * n); return dateToDay(d); }
function weeksBetween(a, b) { return Math.round((dayToDate(b) - dayToDate(a)) / (7 * 86400000)); }

// Each kid moves on to the next job in the list.
function rotateAssign(assign, n) {
  const out = {};
  ROT.forEach((c, i) => { if (assign[c.id]) out[ROT[(i + n) % ROT.length].id] = assign[c.id]; });
  return out;
}

// Who does what in the week starting `week` (a Monday). `rots` are the saved weeks.
// A saved week wins. Otherwise carry on from the latest earlier saved week.
function effectiveAssign(rots, week) {
  const exact = rots.find((r) => r.id === week);
  if (exact) return { assign: exact.assign || {}, source: "set" };
  const earlier = rots.filter((r) => r.id < week).sort((a, b) => b.id.localeCompare(a.id))[0];
  if (earlier) return { assign: rotateAssign(earlier.assign || {}, weeksBetween(earlier.id, week)), source: "auto" };
  return { assign: {}, source: "none" };
}

/* ---------- state ---------- */

const configMissing = String(firebaseConfig.apiKey || "").indexOf("PASTE") === 0;
let auth = null;
let db = null;
const S = { user: null, authReady: false, token: 0, day: todayStr(), signingIn: false };
let unsubs = [];

function clearSubs() { unsubs.forEach((u) => { try { u(); } catch (e) { /* ignore */ } }); unsubs = []; }
function sub(q, cb) {
  unsubs.push(onSnapshot(q, cb, (err) => toast("Sync problem: " + friendlyError(err))));
}
function col(fid, name) { return collection(db, "families", fid, name); }
function cdoc(fid, name, id) { return doc(db, "families", fid, name, id); }

/* ---------- routing ---------- */

function render() {
  clearSubs();
  S.day = todayStr();
  const token = ++S.token;
  if (configMissing) return showConfigHelp();
  if (!S.authReady) return show(h("p", { class: "muted center" }, "Loading…"));
  const role = ls.get("role");
  let p;
  if (role === "kid") p = kidFlow(token);
  else if (role === "parent") p = parentFlow(token);
  else p = homeScreen();
  if (p && p.catch) p.catch((e) => { if (token === S.token) showError(e); });
}

function showError(e) {
  show(
    h("h1", null, "Oops"),
    h("p", { class: "error" }, friendlyError(e)),
    h("button", { onclick: render }, "Try again"),
    " ",
    h("button", { class: "grey", onclick: () => { ls.del("role"); render(); } }, "Start over")
  );
}

function showConfigHelp() {
  show(
    h("h1", null, "Almost there"),
    h("div", { class: "card" },
      h("p", null, "This app isn't connected to Firebase yet."),
      h("p", { class: "muted" }, "Open public/firebase-config.js and paste in your Firebase web app settings (README step 5), then redeploy.")
    )
  );
}

function homeScreen() {
  show(
    h("h1", { class: "center" }, "Family Chores"),
    h("p", { class: "muted center" }, "Who is using this phone?"),
    h("button", { class: "big", onclick: chooseKid }, "I'm a kid"),
    h("button", { class: "big grey", onclick: chooseParent }, "I'm a parent")
  );
}

async function chooseKid() {
  ls.set("role", "kid");
  try { if (S.user && !S.user.isAnonymous) await signOut(auth); } catch (e) { /* ignore */ }
  render();
}
function chooseParent() { ls.set("role", "parent"); render(); }

function resetDevice() {
  ls.del("role"); ls.del("familyId"); ls.del("kidId"); ls.del("kidName");
  render();
}

/* ---------- KID ---------- */

async function kidFlow(token) {
  if (!S.user) {
    if (S.signingIn) return;
    S.signingIn = true;
    try { await signInAnonymously(auth); } finally { S.signingIn = false; }
    return; // onAuthStateChanged will render again
  }
  const fid = ls.get("familyId");
  const kidId = ls.get("kidId");
  if (!fid) return kidJoin();
  if (!kidId) return kidPick(fid);
  return kidHome(fid, kidId);
}

function kidJoin() {
  const input = h("input", { type: "text", placeholder: "ABCD-EFGH-JKLM", autocapitalize: "characters", autocomplete: "off" });
  const msg = h("p", { class: "error" });
  const go = async () => {
    const code = normCode(input.value);
    if (code.length < 8) { fill(msg, "Type the family code from the parent's phone."); return; }
    fill(msg, "");
    try {
      const snap = await getDoc(doc(db, "families", code));
      if (!snap.exists()) { fill(msg, "No family found with that code."); return; }
      ls.set("familyId", code);
      render();
    } catch (e) { fill(msg, friendlyError(e)); }
  };
  show(
    h("h1", null, "Join your family"),
    h("p", { class: "muted" }, "Ask a parent for the family code (it's on their phone, Family tab)."),
    h("label", null, "Family code"), input, msg,
    h("button", { class: "big", onclick: go }, "Join"),
    h("p", { class: "center" }, h("button", { class: "grey small", onclick: resetDevice }, "Back"))
  );
}

function kidPick(fid) {
  const list = h("div");
  show(
    h("h1", null, "Who are you?"),
    list,
    h("p", { class: "center" }, h("button", { class: "grey small", onclick: resetDevice }, "Back"))
  );
  sub(col(fid, "kids"), (snap) => {
    const kids = snap.docs.map((d) => ({ id: d.id, name: d.data().name }));
    if (!kids.length) { fill(list, h("p", { class: "muted" }, "No kids added yet. A parent needs to add you first.")); return; }
    fill(list, kids.map((k) => h("button", {
      class: "big",
      onclick: () => { ls.set("kidId", k.id); ls.set("kidName", k.name); render(); }
    }, k.name)));
  });
}

function kidHome(fid, kidId) {
  let chores = [];
  let comps = [];
  let routines = [];
  let rlogs = [];
  const name = ls.get("kidName") || "there";
  let msgs = [];
  let tab = "home";
  const rlist = h("div");
  const list = h("div");
  const summary = h("p", { class: "muted" });
  let rots = [];
  let rotToday = [];
  const rotList = h("div");
  const choresView = h("div", null,
    h("div", { class: "topbar" },
      h("h1", null, "Hi " + name + "!"),
      h("button", { class: "grey small", onclick: () => { if (confirm("Switch to a different kid on this phone?")) resetDevice(); } }, "Not me")
    ),
    summary,
    rotList,
    list
  );
  let holiday = null;
  const holBar = h("div");
  const addF = stepFields();
  const ownList = h("div");
  const ownBox = h("div", null,
    h("h2", null, "My own steps"),
    h("p", { class: "muted small" }, "Add extra things to your routine. You can change or delete these any time."),
    h("div", { class: "card" }, addF.el, h("button", { onclick: () => addOwn() }, "Add my step")),
    ownList);
  const routineView = h("div", null, h("h1", null, "My Routine 🌅"), holBar, rlist, ownBox);
  let editingOwn = null;
  const thread = buildThread(fid, "kid", kidId, "your parents");
  const msgView = h("div", null, h("h1", null, "Messages"), thread.el);
  const homeView = h("div");
  const content = h("div");
  const tabbar = h("nav", { class: "tabs" });
  let jobs = [];
  let wallet = [];
  const jf = jobFields(false);
  const jobsTop = h("div");
  const jobsList = h("div");
  const jobsDoc = (id) => cdoc(fid, "jobs", id);
  const kidAct = async (j, patch) => {
    try { await updateDoc(jobsDoc(j.id), patch); } catch (e) { toast(friendlyError(e)); }
  };
  const suggestJob = async () => {
    const v = jf.read();
    if (!v) return;
    try {
      await addDoc(col(fid, "jobs"), Object.assign({ kidId: kidId, createdBy: "kid", status: "proposed", createdAt: serverTimestamp() }, v));
      jf.reset();
      toast("Sent! A parent needs to say yes first.");
    } catch (e) { toast(friendlyError(e)); }
  };
  const jobsView = h("div", null,
    h("h1", null, "Jobs & Wallet 💰"), jobsTop,
    h("div", { class: "card" }, h("p", { class: "title" }, "Suggest a job"), jf.el,
      h("button", { onclick: suggestJob }, "Send to a parent")),
    jobsList);
  const jobInfo = (j) => h("div", { class: "muted small" }, fmtDay(j.date) + " · " + fmtAmount(j.type, j.amount));
  const drawJobs = () => {
    const t = walletTotals(wallet, kidId);
    fill(jobsTop, h("div", { class: "wallets" },
      h("div", { class: "wcard" }, h("div", { class: "small" }, "⏱ Time wallet"), h("div", { class: "wnum" }, t.time + " min")),
      h("div", { class: "wcard" }, h("div", { class: "small" }, "💵 Money wallet"), h("div", { class: "wnum" }, fmtMoney(t.money)))));
    const by = (f) => jobs.filter(f).sort((a, b) => a.date.localeCompare(b.date));
    const parts = [];
    const card = (j, ...right) => h("div", { class: "card" }, h("div", { class: "row" },
      h("div", { class: "grow" }, h("div", { class: "title" }, j.title), jobInfo(j)), right));

    const offers = by((j) => j.createdBy === "parent" && j.status === "proposed");
    if (offers.length) parts.push(h("h2", null, "A parent offers you a job"));
    offers.forEach((j) => parts.push(card(j,
      h("button", { class: "green small", onclick: () => kidAct(j, { status: "accepted", acceptedAt: serverTimestamp() }) }, "Accept"),
      h("button", { class: "grey small", onclick: () => kidAct(j, { status: "declined", acceptedAt: serverTimestamp() }) }, "No"))));

    const today = by((j) => j.status === "accepted" && j.date === S.day);
    if (today.length) parts.push(h("h2", null, "Today's jobs"));
    today.forEach((j) => parts.push(card(j,
      h("button", { class: "green", onclick: () => kidAct(j, { status: "done", doneAt: serverTimestamp() }) }, "I did it ✓"))));

    const later = by((j) => j.status === "accepted" && j.date > S.day);
    if (later.length) parts.push(h("h2", null, "Coming up"));
    later.forEach((j) => parts.push(card(j, h("span", { class: "pill" }, "Not yet"))));

    const checking = by((j) => j.status === "done");
    if (checking.length) parts.push(h("h2", null, "Waiting for a parent to check"));
    checking.forEach((j) => parts.push(card(j, h("span", { class: "pill wait" }, "Checking"))));

    const mine = by((j) => j.createdBy === "kid" && (j.status === "proposed" || j.status === "declined"));
    if (mine.length) parts.push(h("h2", null, "Your suggestions"));
    mine.forEach((j) => parts.push(card(j,
      h("span", { class: "pill " + (j.status === "declined" ? "" : "wait") }, j.status === "declined" ? "Said no" : "Waiting for a parent"),
      h("button", { class: "grey small", onclick: async () => {
        try { await deleteDoc(jobsDoc(j.id)); } catch (e) { toast(friendlyError(e)); }
      } }, j.status === "declined" ? "Remove" : "Cancel"))));

    const txs = wallet.slice().sort((a, b) => msgMs(b) - msgMs(a)).slice(0, 10);
    if (txs.length) {
      parts.push(h("h2", null, "Wallet activity"));
      txs.forEach((x) => parts.push(h("div", { class: "card" }, h("div", { class: "row" },
        h("div", { class: "grow" }, h("div", { class: "title" }, x.note || "Wallet"), h("div", { class: "muted small" }, fmtTime(msgMs(x)))),
        h("span", { class: "pill " + (x.amount < 0 ? "wait" : "ok") }, fmtSigned(x.type, x.amount))))));
    }
    fill(jobsList, parts);
    drawTabs();
  };

  const go = (key) => () => { tab = key; showTab(); };
  const drawTabs = () => {
    const n = unreadCount(msgs, "kid", kidId);
    fill(homeView,
      h("div", { class: "topbar" },
        h("h1", null, "Hi " + name + "! 👋"),
        h("button", { class: "grey small", onclick: () => { if (confirm("Switch to a different kid on this phone?")) resetDevice(); } }, "Not me")),
      h("p", { class: "muted" }, "What do you want to do?"),
      notifyPrompt(drawTabs),
      tileGrid([
        { label: "My Routine", emoji: "🌅", color: "c-orange", go: go("routine") },
        { label: "My Chores", emoji: "✅", color: "c-green", go: go("chores") },
        { label: "Jobs & Wallet", emoji: "💰", color: "c-gold", badge: jobs.filter((j) => (j.createdBy === "parent" && j.status === "proposed") || (j.status === "accepted" && j.date === S.day)).length, go: go("jobs") },
        { label: "Messages", emoji: "💬", color: "c-blue", badge: n || 0, go: go("msgs") }
      ]));
    tabbar.hidden = tab === "home";
    fill(tabbar, homeBtn(go("home")));
    setBadge(n);
  };
  const showTab = () => {
    fill(content, tab === "home" ? homeView : tab === "chores" ? choresView : tab === "routine" ? routineView : tab === "jobs" ? jobsView : msgView);
    if (tab === "msgs") { markRead(msgs, "kid", kidId); thread.update(msgs); }
    drawTabs();
  };
  show(content, tabbar);
  showTab();

  const drawRot = () => {
    const week = mondayOf(S.day);
    const assign = effectiveAssign(rots, week).assign;
    const mine = ROT.filter((c) => assign[c.id] === kidId);
    if (!mine.length) { fill(rotList); return; }
    const parts = [h("h2", null, "⭐ This week's job")];
    mine.forEach((c) => {
      const logs = rotToday.filter((l) => l.chore === c.id).sort((a, b) => msgMs(a) - msgMs(b));
      parts.push(h("div", { class: "card" },
        h("div", { class: "row" },
          h("div", { class: "grow title" }, c.name),
          h("button", { class: "green", onclick: () => logRot(c, week) }, "I did it ✓")),
        logs.map((l) => h("div", { class: "row small logrow" },
          h("div", { class: "grow muted" }, "Done at " + fmtTime(msgMs(l))),
          l.status === "rated" ? h("span", { class: "pill ok" }, l.percent + "%")
            : [h("span", { class: "pill wait" }, "Waiting"), " ",
               h("button", { class: "grey small", onclick: () => undoRot(l) }, "Undo")]))));
    });
    fill(rotList, parts);
  };

  const logRot = async (c, week) => {
    try {
      await addDoc(col(fid, "rotLogs"), {
        kidId: kidId, chore: c.id, date: S.day, weekStart: week, status: "pending", createdAt: serverTimestamp()
      });
    } catch (e) { toast(friendlyError(e)); }
  };
  const undoRot = async (l) => {
    try { await deleteDoc(cdoc(fid, "rotLogs", l.id)); } catch (e) { toast(friendlyError(e)); }
  };

  const addOwn = async () => {
    const v = addF.read();
    if (!v) return;
    try {
      await addDoc(col(fid, "routines"), Object.assign({ kidId: kidId, createdBy: "kid", order: Date.now(), createdAt: serverTimestamp() }, v));
      addF.reset();
    } catch (e) { toast(friendlyError(e)); }
  };
  const removeOwn = async (r) => {
    if (!confirm("Delete \"" + r.title + "\"?")) return;
    try { await deleteDoc(cdoc(fid, "routines", r.id)); } catch (e) { toast(friendlyError(e)); }
  };
  const drawOwn = () => {
    const mine = routines.filter((r) => r.createdBy === "kid")
      .sort((a, b) => (a.order || 0) - (b.order || 0) || a.title.localeCompare(b.title));
    fill(ownList, mine.map((r) => {
      if (editingOwn === r.id) {
        const f = stepFields(r);
        return h("div", { class: "card" }, f.el,
          h("button", { class: "green", onclick: async () => {
            const v = f.read();
            if (!v) return;
            try { await updateDoc(cdoc(fid, "routines", r.id), v); editingOwn = null; drawOwn(); }
            catch (e) { toast(friendlyError(e)); }
          } }, "Save"), " ",
          h("button", { class: "grey", onclick: () => { editingOwn = null; drawOwn(); } }, "Cancel"));
      }
      const blk = BLOCKS.find((b) => b[0] === r.block);
      const dayText = (r.days || ALL_DAYS).length === 7 ? "Every day" : r.days.map((d) => DAY_NAMES[d]).join(" ");
      return h("div", { class: "card" }, h("div", { class: "row" },
        h("div", { class: "grow" },
          h("div", { class: "title" }, r.title),
          h("div", { class: "muted small" }, (blk ? blk[1] + " · " : "") + dayText + (r.skipHol ? " · 🏖️ skipped on holiday" : ""))),
        h("button", { class: "grey small", onclick: () => { editingOwn = r.id; drawOwn(); } }, "Edit"),
        h("button", { class: "red small", onclick: () => removeOwn(r) }, "Delete")));
    }));
  };

  const drawRoutine = () => {
    drawOwn();
    const wd = new Date().getDay();
    const onHol = isHoliday(holiday, S.day);
    fill(holBar, onHol ? h("div", { class: "card holiday" }, "🏖️ Holiday mode: some steps are skipped. Enjoy!") : null);
    const todays = routines.filter((r) => (r.days || ALL_DAYS).indexOf(wd) >= 0 && !(onHol && r.skipHol));
    const done = {};
    rlogs.forEach((l) => { done[l.routineId] = l; });
    const sections = [];
    BLOCKS.forEach(([key, label, icon]) => {
      const items = todays.filter((r) => r.block === key)
        .sort((a, b) => (a.order || 0) - (b.order || 0) || a.title.localeCompare(b.title));
      if (!items.length) return;
      const n = items.filter((r) => done[r.id]).length;
      sections.push(h("h2", null, icon + " " + label + " (" + n + "/" + items.length + ")"));
      items.forEach((r) => {
        const on = !!done[r.id];
        sections.push(h("div", { class: "card" }, h("div", { class: "row" },
          h("div", { class: "grow title" }, (on ? "✓ " : "") + r.title),
          on ? h("button", { class: "grey small", onclick: () => toggleRoutine(r, true) }, "Undo")
             : h("button", { class: "green", onclick: () => toggleRoutine(r, false) }, "Done ✓"))));
      });
    });
    fill(rlist, sections);
  };

  const toggleRoutine = async (r, isDone) => {
    const ref = cdoc(fid, "routineLogs", S.day + "_" + kidId + "_" + r.id);
    try {
      if (isDone) await deleteDoc(ref);
      else await setDoc(ref, { routineId: r.id, kidId: kidId, date: S.day, createdAt: serverTimestamp() });
    } catch (e) { toast(friendlyError(e)); }
  };

  const draw = () => {
    const wd = new Date().getDay();
    const todays = chores.filter((c) => (c.days || ALL_DAYS).indexOf(wd) >= 0);
    const byChore = {};
    comps.forEach((c) => { byChore[c.choreId] = c; });

    const earned = comps.filter((c) => c.status === "approved" || c.status === "granted")
      .reduce((n, c) => n + (Number(c.minutes) || 0), 0);
    fill(summary, earned > 0 ? "Earned today: " + earned + " min 🎉" : todays.length ? "Finish your chores to earn screen time." : "");

    if (!todays.length) { fill(list, h("div", { class: "card center" }, "No chores today. Enjoy! 🎉")); return; }

    fill(list, todays.sort((a, b) => a.title.localeCompare(b.title)).map((c) => {
      const comp = byChore[c.id];
      let right;
      if (!comp) {
        right = h("button", { class: "green", onclick: () => markDone(c) }, "Done ✓");
      } else if (comp.status === "pending") {
        right = [h("span", { class: "pill wait" }, "Waiting for a parent"), " ",
          h("button", { class: "grey small", onclick: () => undo(comp) }, "Undo")];
      } else if (comp.status === "approved") {
        right = h("span", { class: "pill ok" }, "Approved ✓");
      } else {
        right = h("span", { class: "pill done" }, "Time added 🎉");
      }
      return h("div", { class: "card" },
        h("div", { class: "row" },
          h("div", { class: "grow" },
            h("div", { class: "title" }, c.title),
            h("div", { class: "muted small" }, "+" + c.minutes + " min")),
          h("div", null, right)));
    }));
  };

  const markDone = async (c) => {
    try {
      await setDoc(cdoc(fid, "completions", S.day + "_" + kidId + "_" + c.id), {
        choreId: c.id, kidId: kidId, date: S.day, title: c.title,
        minutes: c.minutes, status: "pending", createdAt: serverTimestamp()
      });
    } catch (e) { toast(friendlyError(e)); }
  };
  const undo = async (comp) => {
    try { await deleteDoc(cdoc(fid, "completions", comp.id)); } catch (e) { toast(friendlyError(e)); }
  };

  sub(query(col(fid, "chores"), where("kidId", "==", kidId)), (snap) => {
    chores = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    draw();
  });
  sub(query(col(fid, "completions"), where("kidId", "==", kidId), where("date", "==", S.day)), (snap) => {
    comps = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    draw();
  });
  sub(query(col(fid, "routines"), where("kidId", "==", kidId)), (snap) => {
    routines = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    drawRoutine();
  });
  sub(query(col(fid, "routineLogs"), where("kidId", "==", kidId), where("date", "==", S.day)), (snap) => {
    rlogs = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    drawRoutine();
  });
  sub(doc(db, "families", fid), (snap) => {
    holiday = snap.exists() ? snap.data().holiday || null : null;
    drawRoutine();
  });
  sub(col(fid, "rotation"), (snap) => {
    rots = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    drawRot();
  });
  sub(query(col(fid, "rotLogs"), where("kidId", "==", kidId), where("date", "==", S.day)), (snap) => {
    rotToday = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    drawRot();
  });
  sub(query(col(fid, "jobs"), where("kidId", "==", kidId)), (snap) => {
    jobs = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    drawJobs();
  });
  sub(query(col(fid, "wallet"), where("kidId", "==", kidId)), (snap) => {
    wallet = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    drawJobs();
  });
  const kidNotify = messageNotifier("kid", () => "your parents");
  sub(query(col(fid, "messages"), where("kidId", "==", kidId)), (snap) => {
    kidNotify(snap);
    msgs = snap.docs.map((d) => Object.assign({ id: d.id }, d.data())).filter(isToday);
    thread.update(msgs);
    if (tab === "msgs") markRead(msgs, "kid", kidId);
    drawTabs();
  });
}

/* ---------- PARENT ---------- */

async function parentFlow(token) {
  if (!S.user || S.user.isAnonymous) return parentAuth();
  const fid = await ensureFamily(S.user);
  if (token !== S.token) return;
  return parentHome(fid);
}

function parentAuth() {
  const email = h("input", { type: "email", placeholder: "you@example.com", autocomplete: "email" });
  const pass = h("input", { type: "password", placeholder: "Password (6+ characters)", autocomplete: "current-password" });
  const msg = h("p", { class: "error" });
  const run = (fn) => async () => {
    fill(msg, "");
    try { await fn(auth, email.value.trim(), pass.value); } catch (e) { fill(msg, friendlyError(e)); }
  };
  const forgot = async () => {
    const e = email.value.trim();
    if (!e) { fill(msg, "Type your email above first, then tap Forgot password."); return; }
    try {
      await sendPasswordResetEmail(auth, e);
      fill(msg, "");
      toast("If that email has an account, a reset link is on its way. Check spam too.");
    } catch (err) { fill(msg, friendlyError(err)); }
  };
  show(
    h("h1", null, "Parent sign in"),
    h("p", { class: "muted" }, "First time? Enter an email and password and tap Create account."),
    h("label", null, "Email"), email,
    h("label", null, "Password"), pass,
    msg,
    h("button", { class: "big", onclick: run(signInWithEmailAndPassword) }, "Sign in"),
    h("button", { class: "big grey", onclick: run(createUserWithEmailAndPassword) }, "Create account"),
    h("p", { class: "center" }, h("button", { class: "grey small", onclick: forgot }, "Forgot password?")),
    h("p", { class: "center" }, h("button", { class: "grey small", onclick: resetDevice }, "Back"))
  );
}

async function ensureFamily(user) {
  const pref = doc(db, "parents", user.uid);
  const snap = await getDoc(pref);
  if (snap.exists()) return snap.data().familyId;
  const fid = makeCode();
  await setDoc(doc(db, "families", fid), { parentUid: user.uid, createdAt: serverTimestamp() });
  await setDoc(pref, { familyId: fid });
  return fid;
}

function parentHome(fid) {
  const D = { kids: [], chores: [], comps: [], routines: [], rlogs: [], msgs: [], rots: [], rotPending: [], rotHist: [], holiday: null, compsToday: [], jobs: [], wallet: [] };
  let tab = "home";
  let openKid = null;
  let drawList = null;
  const tabs = [["approve", "Approve", "✅", "c-green"], ["routineview", "Routine", "📋", "c-orange"], ["routine", "Routine Setup", "⚙️", "c-amber"], ["jobs", "Jobs & Wallets", "💰", "c-gold"], ["choresview", "Chores", "🧹", "c-purple"], ["chores", "Chores Setup", "🛠️", "c-slate"],
    ["msgs", "Messages", "💬", "c-blue"], ["kids", "Kids", "🧒", "c-pink"], ["family", "Family", "🏠", "c-teal"]];
  const content = h("div");
  const tabbar = h("nav", { class: "tabs" });

  const kidName = (id) => { const k = D.kids.find((x) => x.id === id); return k ? k.name : "?"; };
  const pendingCount = () => D.comps.filter((c) => c.status === "pending").length + D.rotPending.length;

  const jobsWaiting = () => D.jobs.filter((j) => (j.createdBy === "kid" && j.status === "proposed") || j.status === "done").length;
  const unreadAll = () => D.kids.reduce((t, k) => t + unreadCount(D.msgs, "parent", k.id), 0);
  const goTab = (key) => () => { tab = key; openKid = null; build(); };

  function drawTabbar() {
    tabbar.hidden = tab === "home";
    fill(tabbar, homeBtn(goTab("home")));
    setBadge(unreadAll());
  }

  function buildHome() {
    const box = h("div");
    const promptBox = h("div");
    fill(content, h("h1", null, "Family Chores 🏡"), h("p", { class: "muted" }, "What do you want to do?"), promptBox, box);
    drawList = () => {
      const badges = { approve: pendingCount(), msgs: unreadAll(), jobs: jobsWaiting() };
      fill(promptBox, notifyPrompt(drawList));
      fill(box, tileGrid(tabs.map(([key, label, emoji, color]) =>
        ({ label, emoji, color, badge: badges[key] || 0, go: goTab(key) }))));
    };
  }

  function refresh() { if (drawList) drawList(); drawTabbar(); }

  function build() {
    drawList = null;
    if (tab === "home") buildHome();
    else if (tab === "approve") buildApprove();
    else if (tab === "routineview") buildRoutineView();
    else if (tab === "routine") buildRoutine();
    else if (tab === "jobs") buildJobs();
    else if (tab === "choresview") buildChoresView();
    else if (tab === "chores") buildChores();
    else if (tab === "msgs") buildMessages();
    else if (tab === "kids") buildKids();
    else buildFamily();
    refresh();
  }

  /* --- Approve tab --- */
  function buildApprove() {
    const list = h("div");
    fill(content, h("h1", null, "To approve"), list);
    drawList = () => {
      const sections = [];
      D.kids.forEach((k) => {
        const mine = D.comps.filter((c) => c.kidId === k.id);
        const pending = mine.filter((c) => c.status === "pending");
        const approved = mine.filter((c) => c.status === "approved");
        if (!pending.length && !approved.length) return;
        const total = approved.reduce((n, c) => n + (Number(c.minutes) || 0), 0);
        const parts = [h("h2", null, k.name)];
        pending.sort((a, b) => a.date.localeCompare(b.date)).forEach((c) => {
          parts.push(h("div", { class: "card" }, h("div", { class: "row" },
            h("div", { class: "grow" },
              h("div", { class: "title" }, c.title),
              h("div", { class: "muted small" }, (c.date === S.day ? "Today" : c.date) + " · +" + c.minutes + " min")),
            h("button", { class: "green small", onclick: () => approve(c) }, "Approve"),
            h("button", { class: "grey small", onclick: () => reject(c) }, "✕"))));
        });
        if (pending.length > 1) {
          parts.push(h("button", { class: "green small", onclick: () => pending.forEach(approve) }, "Approve all for " + k.name));
        }
        if (approved.length) {
          parts.push(h("div", { class: "card" },
            h("div", { class: "title" }, "Give " + k.name + " " + total + " min in Family Link"),
            h("div", { class: "muted small" }, approved.map((c) => c.title).join(", ")),
            h("p", null, h("button", { onclick: () => granted(approved) }, "Done: I added " + total + " min bonus time"))));
        }
        sections.push(parts);
      });
      if (D.rotPending.length) {
        sections.push(h("h2", null, "Rotating jobs: how well was it done?"));
        D.rotPending.slice().sort((a, b) => msgMs(a) - msgMs(b)).forEach((l) => {
          sections.push(h("div", { class: "card" },
            h("div", { class: "row" },
              h("div", { class: "grow" },
                h("div", { class: "title" }, kidName(l.kidId) + ": " + rotName(l.chore)),
                h("div", { class: "muted small" }, "Done " + fmtTime(msgMs(l)))),
              h("button", { class: "grey small", onclick: () => rejectRot(l) }, "✕")),
            h("div", { class: "rate" }, [100, 75, 50, 25, 0].map((p) =>
              h("button", { class: (p === 0 ? "red" : "green") + " small", onclick: () => rateRot(l, p) }, p + "%")))));
        });
      }
      fill(list, sections.length ? sections : h("div", { class: "card center" }, "Nothing waiting 🎉"));
    };
  }

  async function rateRot(l, p) {
    try { await updateDoc(cdoc(fid, "rotLogs", l.id), { status: "rated", percent: p, ratedAt: serverTimestamp() }); }
    catch (e) { toast(friendlyError(e)); }
  }
  async function rejectRot(l) {
    try { await deleteDoc(cdoc(fid, "rotLogs", l.id)); } catch (e) { toast(friendlyError(e)); }
  }

  async function approve(c) {
    const ch = D.chores.find((x) => x.id === c.choreId);
    const minutes = ch ? ch.minutes : c.minutes;
    try { await updateDoc(cdoc(fid, "completions", c.id), { status: "approved", minutes: minutes }); }
    catch (e) { toast(friendlyError(e)); }
  }
  async function reject(c) {
    try { await deleteDoc(cdoc(fid, "completions", c.id)); } catch (e) { toast(friendlyError(e)); }
  }
  async function granted(list) {
    try {
      const b = writeBatch(db);
      list.forEach((c) => b.update(cdoc(fid, "completions", c.id), { status: "granted" }));
      await b.commit();
    } catch (e) { toast(friendlyError(e)); }
  }

  /* --- Jobs & wallets --- */
  function buildJobs() {
    const jf = jobFields(true);
    const walletBox = h("div");
    const listBox = h("div");
    const adjKid = h("select");
    const adjDir = h("select", null,
      h("option", { value: "out" }, "Take out (spent, paid out, or added in Family Link)"),
      h("option", { value: "in" }, "Add (bonus or correction)"));
    const adjType = h("select", null, h("option", { value: "time" }, "⏱ Time (minutes)"), h("option", { value: "money" }, "💵 Money"));
    const adjAmt = h("input", { type: "number", min: "0", step: "any", placeholder: "Amount" });
    const adjNote = h("input", { type: "text", placeholder: "Note, e.g. Added to Family Link", maxlength: "60" });
    const adjErr = h("p", { class: "error" });
    const act = async (fn) => { try { await fn(); } catch (e) { toast(friendlyError(e)); } };
    const jref = (j) => cdoc(fid, "jobs", j.id);

    const send = () => act(async () => {
      const v = jf.read();
      if (!v) return;
      await addDoc(col(fid, "jobs"), Object.assign({ createdBy: "parent", status: "proposed", createdAt: serverTimestamp() }, v));
      jf.reset();
      toast("Sent. " + kidName(v.kidId) + " needs to accept it.");
    });
    const adjust = () => act(async () => {
      fill(adjErr, "");
      const amt = parseAmount(adjType.value, adjAmt.value);
      if (!adjKid.value) { fill(adjErr, "Add a kid first (Kids tab)."); return; }
      if (!amt) { fill(adjErr, "Type an amount."); return; }
      const note = adjNote.value.trim() || (adjDir.value === "out" ? "Taken out" : "Added");
      await addDoc(col(fid, "wallet"), {
        kidId: adjKid.value, type: adjType.value, amount: adjDir.value === "out" ? -amt : amt,
        note: note, createdAt: serverTimestamp()
      });
      adjAmt.value = ""; adjNote.value = "";
    });
    const approvePay = (j) => act(async () => {
      const b = writeBatch(db);
      b.update(jref(j), { status: "paid", paidAt: serverTimestamp() });
      b.set(cdoc(fid, "wallet", "job_" + j.id), {
        kidId: j.kidId, type: j.type, amount: j.amount, jobId: j.id, note: j.title, createdAt: serverTimestamp()
      });
      await b.commit();
    });

    fill(content,
      h("h1", null, "Jobs & Wallets 💰"),
      walletBox,
      h("div", { class: "card" },
        h("p", { class: "title" }, "Offer a job"),
        h("p", { class: "muted small" }, "The kid has to accept it before they can do it."),
        jf.el, h("button", { onclick: send }, "Send to kid")),
      listBox,
      h("div", { class: "card" },
        h("p", { class: "title" }, "Change a wallet"),
        h("label", null, "Kid"), adjKid, h("label", null, "What"), adjDir,
        h("label", null, "Type"), adjType, h("label", null, "Amount"), adjAmt,
        h("label", null, "Note"), adjNote, adjErr,
        h("button", { onclick: adjust }, "Save")));

    drawList = () => {
      jf.setKids(D.kids);
      const prev = adjKid.value;
      fill(adjKid, D.kids.map((k) => h("option", { value: k.id }, k.name)));
      if (prev && D.kids.some((k) => k.id === prev)) adjKid.value = prev;

      fill(walletBox, D.kids.map((k) => {
        const t = walletTotals(D.wallet, k.id);
        return h("div", { class: "card" },
          h("div", { class: "title" }, k.name + "'s wallet"),
          h("div", { class: "wallets" },
            h("div", { class: "wcard" }, h("div", { class: "small" }, "⏱ Time"), h("div", { class: "wnum" }, t.time + " min")),
            h("div", { class: "wcard" }, h("div", { class: "small" }, "💵 Money"), h("div", { class: "wnum" }, fmtMoney(t.money)))));
      }));

      const by = (f) => D.jobs.filter(f).sort((a, b) => a.date.localeCompare(b.date));
      const info = (j) => h("div", { class: "muted small" }, kidName(j.kidId) + " · " + fmtDay(j.date) + " · " + fmtAmount(j.type, j.amount));
      const card = (j, ...right) => h("div", { class: "card" }, h("div", { class: "row" },
        h("div", { class: "grow" }, h("div", { class: "title" }, j.title), info(j)), right));
      const parts = [];

      const asked = by((j) => j.createdBy === "kid" && j.status === "proposed");
      if (asked.length) parts.push(h("h2", null, "Kids suggest these jobs"));
      asked.forEach((j) => parts.push(card(j,
        h("button", { class: "green small", onclick: () => act(() => updateDoc(jref(j), { status: "accepted", acceptedAt: serverTimestamp() })) }, "Accept"),
        h("button", { class: "grey small", onclick: () => act(() => updateDoc(jref(j), { status: "declined" })) }, "No"))));

      const done = by((j) => j.status === "done");
      if (done.length) parts.push(h("h2", null, "Done: check and pay"));
      done.forEach((j) => parts.push(card(j,
        h("button", { class: "green small", onclick: () => approvePay(j) }, "Pay " + fmtAmount(j.type, j.amount)),
        h("button", { class: "grey small", onclick: () => act(() => updateDoc(jref(j), { status: "accepted" })) }, "Not done"))));

      const offered = by((j) => j.createdBy === "parent" && j.status === "proposed");
      if (offered.length) parts.push(h("h2", null, "Waiting for the kid to accept"));
      offered.forEach((j) => parts.push(card(j,
        h("span", { class: "pill wait" }, "Offered"),
        h("button", { class: "grey small", onclick: () => act(() => deleteDoc(jref(j))) }, "Cancel"))));

      const accepted = by((j) => j.status === "accepted");
      if (accepted.length) parts.push(h("h2", null, "Accepted"));
      accepted.forEach((j) => parts.push(card(j,
        h("span", { class: "pill " + (j.date < S.day ? "" : "ok") }, j.date === S.day ? "Today" : j.date < S.day ? "Missed" : "Coming up"),
        h("button", { class: "grey small", onclick: () => act(() => deleteDoc(jref(j))) }, "✕"))));

      const declined = by((j) => j.status === "declined");
      if (declined.length) parts.push(h("h2", null, "Said no"));
      declined.forEach((j) => parts.push(card(j,
        h("button", { class: "grey small", onclick: () => act(() => deleteDoc(jref(j))) }, "Remove"))));

      const txs = D.wallet.slice().sort((a, b) => msgMs(b) - msgMs(a)).slice(0, 15);
      if (txs.length) parts.push(h("h2", null, "Wallet activity"));
      txs.forEach((x) => parts.push(h("div", { class: "card" }, h("div", { class: "row" },
        h("div", { class: "grow" },
          h("div", { class: "title" }, kidName(x.kidId) + ": " + (x.note || "Wallet")),
          h("div", { class: "muted small" }, fmtTime(msgMs(x)))),
        h("span", { class: "pill " + (x.amount < 0 ? "wait" : "ok") }, fmtSigned(x.type, x.amount)),
        h("button", { class: "grey small", onclick: () => {
          if (confirm("Delete this wallet entry?")) act(() => deleteDoc(cdoc(fid, "wallet", x.id)));
        } }, "✕")))));
      fill(listBox, parts);
    };
  }

  /* --- Chores view: one column per kid, with today's chores and rotating job --- */
  function buildChoresView() {
    const cols = h("div", { class: "cols nostrike" });
    fill(content, h("h1", null, "Chores today 🧹"), cols);
    const ICON = { pending: "⏳", approved: "✅", granted: "🎉" };
    drawList = () => {
      if (!D.kids.length) { fill(cols, h("p", { class: "muted" }, "Add a kid first (Kids tab).")); return; }
      const wd = new Date().getDay();
      const week = mondayOf(S.day);
      const assign = effectiveAssign(D.rots, week).assign;
      fill(cols, D.kids.map((k) => {
        const parts = [h("h2", null, k.name)];
        const byChore = {};
        D.compsToday.filter((c) => c.kidId === k.id).forEach((c) => { byChore[c.choreId] = c; });
        const todays = D.chores.filter((c) => c.kidId === k.id && (c.days || ALL_DAYS).indexOf(wd) >= 0)
          .sort((a, b) => a.title.localeCompare(b.title));
        const earned = D.compsToday.filter((c) => c.kidId === k.id && (c.status === "approved" || c.status === "granted"))
          .reduce((n, c) => n + (Number(c.minutes) || 0), 0);
        parts.push(h("div", { class: "muted small" }, earned + " min earned"));

        parts.push(h("div", { class: "blk" }, "Chores"));
        if (!todays.length) parts.push(h("p", { class: "muted small" }, "None today."));
        todays.forEach((c) => {
          const comp = byChore[c.id];
          parts.push(h("div", { class: "step" + (comp && comp.status !== "pending" ? " done" : "") },
            h("span", null, comp ? ICON[comp.status] || "✅" : "⬜"),
            h("span", { class: "t" }, c.title + " (+" + c.minutes + ")")));
        });

        const jobs = ROT.filter((r) => assign[r.id] === k.id);
        if (jobs.length) {
          parts.push(h("div", { class: "blk" }, "⭐ Weekly job"));
          jobs.forEach((j) => {
            parts.push(h("div", { class: "title small" }, j.name));
            const logs = D.rotHist.filter((l) => l.kidId === k.id && l.chore === j.id && l.date === S.day)
              .sort((a, b) => msgMs(a) - msgMs(b));
            if (!logs.length) parts.push(h("div", { class: "step" }, h("span", null, "⬜"), h("span", { class: "t" }, "Not done yet")));
            logs.forEach((l) => parts.push(h("div", { class: "step" + (l.status === "rated" ? " done" : "") },
              l.status === "rated" ? null : h("span", null, "⏳"),
              h("span", { class: "t" }, fmtTime(msgMs(l)) + (l.status === "rated" ? " · " + l.percent + "%" : " · waiting")))));
          });
        }
        return h("div", { class: "col" }, parts);
      }));
    };
  }

  /* --- Routine view: one column per kid, ticked off as they finish --- */
  function buildRoutineView() {
    const cols = h("div", { class: "cols" });
    const banner = h("div");
    fill(content, h("h1", null, "Routine today 📋"), banner, cols);
    drawList = () => {
      const onHol = isHoliday(D.holiday, S.day);
      fill(banner, onHol ? h("div", { class: "card holiday" }, "🏖️ Holiday mode is on: skipped steps are hidden.") : null);
      const wd = new Date().getDay();
      const done = {};
      D.rlogs.forEach((l) => { done[l.kidId + "_" + l.routineId] = true; });
      if (!D.kids.length) { fill(cols, h("p", { class: "muted" }, "Add a kid first (Kids tab).")); return; }
      fill(cols, D.kids.map((k) => {
        const todays = D.routines.filter((r) => r.kidId === k.id && (r.days || ALL_DAYS).indexOf(wd) >= 0 && !(onHol && r.skipHol));
        const n = todays.filter((r) => done[k.id + "_" + r.id]).length;
        const parts = [h("h2", null, k.name), h("div", { class: "muted small" }, n + "/" + todays.length + " done")];
        BLOCKS.forEach(([key, label, icon]) => {
          const items = todays.filter((r) => r.block === key)
            .sort((a, b) => (a.order || 0) - (b.order || 0) || a.title.localeCompare(b.title));
          if (!items.length) return;
          parts.push(h("div", { class: "blk" }, icon + " " + label));
          items.forEach((r) => {
            const on = !!done[k.id + "_" + r.id];
            parts.push(h("div", { class: "step" + (on ? " done" : "") },
              h("span", null, on ? "✅" : "⬜"), h("span", { class: "t" }, r.title)));
          });
        });
        if (!todays.length) parts.push(h("p", { class: "muted small" }, "No steps today."));
        return h("div", { class: "col" }, parts);
      }));
    };
  }

  /* --- Routine setup tab --- */
  function buildRoutine() {
    const title = h("input", { type: "text", placeholder: "e.g. Brush teeth" });
    const kidSel = h("select");
    const blockSel = h("select", null, BLOCKS.map(([k, l]) => h("option", { value: k }, l)));
    const dayBoxes = ALL_DAYS.map((d) => h("input", { type: "checkbox", value: String(d), checked: true }));
    const days = h("div", { class: "days" }, ALL_DAYS.map((d) => h("label", null, dayBoxes[d], DAY_NAMES[d])));
    const msg = h("p", { class: "error" });
    const list = h("div");
    let editingId = null;
    const skipBox = h("input", { type: "checkbox" });
    const holBox = h("div", { class: "card" });
    let holUntil = null;

    const setHoliday = async (hol) => {
      try { await updateDoc(doc(db, "families", fid), { holiday: hol }); }
      catch (e) { toast(friendlyError(e)); }
    };
    const drawHoliday = () => {
      const hol = D.holiday || {};
      if (holUntil === null) holUntil = hol.until || "";
      const active = isHoliday(hol, S.day);
      const ended = hol.on && !active;
      const date = h("input", { type: "date", value: holUntil, onchange: (e) => {
        holUntil = e.target.value;
        if (active) setHoliday({ on: true, until: holUntil });
      } });
      fill(holBox,
        h("p", { class: "title" }, "🏖️ Holiday mode"),
        h("p", { class: "muted small" }, active
          ? "ON" + (hol.until ? " until " + hol.until : "") + ". Steps marked \"skip on holiday\" are hidden from the kids."
          : ended ? "Ended on " + hol.until + ". Turn it on again for the next holiday."
          : "Off. Turn it on to hide the steps marked \"skip on holiday\"."),
        h("label", null, "Last day of holiday (optional, it switches off by itself after this day)"), date,
        active
          ? h("button", { class: "grey", onclick: () => { holUntil = ""; setHoliday({ on: false, until: "" }); } }, "Turn holiday mode off")
          : h("button", { class: "green", onclick: () => setHoliday({ on: true, until: holUntil }) }, "Turn holiday mode on"));
    };


    const editCard = (r) => {
      const t = h("input", { type: "text", value: r.title });
      const k = h("select", null, D.kids.map((x) => h("option", { value: x.id }, x.name)));
      k.value = r.kidId;
      const b = h("select", null, BLOCKS.map(([key, l]) => h("option", { value: key }, l)));
      b.value = r.block;
      const have = r.days || ALL_DAYS;
      const boxes = ALL_DAYS.map((d) => h("input", { type: "checkbox", value: String(d), checked: have.indexOf(d) >= 0 }));
      const skip = h("input", { type: "checkbox", checked: !!r.skipHol });
      const err = h("p", { class: "error" });
      const save = async () => {
        const title2 = t.value.trim();
        const chosen = boxes.filter((x) => x.checked).map((x) => Number(x.value));
        if (!title2) { fill(err, "Give the step a name."); return; }
        if (!chosen.length) { fill(err, "Pick at least one day."); return; }
        try {
          await updateDoc(cdoc(fid, "routines", r.id), { title: title2, kidId: k.value, block: b.value, days: chosen, skipHol: skip.checked });
          editingId = null;
          drawList();
        } catch (e) { fill(err, friendlyError(e)); }
      };
      return h("div", { class: "card" },
        h("label", null, "Step"), t,
        h("label", null, "For"), k,
        h("label", null, "When"), b,
        h("label", null, "Days"),
        h("div", { class: "days" }, ALL_DAYS.map((d) => h("label", null, boxes[d], DAY_NAMES[d]))),
        h("label", { class: "check" }, skip, "🏖️ Skip on holiday"),
        err,
        h("button", { class: "green", onclick: save }, "Save"), " ",
        h("button", { class: "grey", onclick: () => { editingId = null; drawList(); } }, "Cancel"));
    };

    const add = async () => {
      fill(msg, "");
      const t = title.value.trim();
      const chosen = dayBoxes.filter((b) => b.checked).map((b) => Number(b.value));
      if (!kidSel.value) { fill(msg, "Add a kid first (Kids tab)."); return; }
      if (!t) { fill(msg, "Give the step a name."); return; }
      if (!chosen.length) { fill(msg, "Pick at least one day."); return; }
      try {
        await addDoc(col(fid, "routines"), {
          title: t, kidId: kidSel.value, block: blockSel.value, days: chosen,
          skipHol: skipBox.checked, order: Date.now(), createdAt: serverTimestamp()
        });
        title.value = "";
        skipBox.checked = false;
      } catch (e) { fill(msg, friendlyError(e)); }
    };

    fill(content,
      h("h1", null, "Routine setup"),
      holBox,
      h("div", { class: "card" },
        h("label", null, "Step"), title,
        h("label", null, "For"), kidSel,
        h("label", null, "When"), blockSel,
        h("label", null, "Days"), days,
        h("label", { class: "check" }, skipBox, "🏖️ Skip on holiday"),
        msg,
        h("button", { onclick: add }, "Add step")),
      list);

    drawList = () => {
      drawHoliday();
      const prev = kidSel.value;
      fill(kidSel, D.kids.map((k) => h("option", { value: k.id }, k.name)));
      if (prev && D.kids.some((k) => k.id === prev)) kidSel.value = prev;

      const onHol = isHoliday(D.holiday, S.day);
      const wd = new Date().getDay();
      const sections = [];
      D.kids.forEach((k) => {
        const mine = D.routines.filter((r) => r.kidId === k.id);
        if (!mine.length) return;
        const doneIds = {};
        D.rlogs.filter((l) => l.kidId === k.id).forEach((l) => { doneIds[l.routineId] = true; });
        sections.push(h("h2", null, k.name));
        BLOCKS.forEach(([key, label, icon]) => {
          const items = mine.filter((r) => r.block === key)
            .sort((a, b) => (a.order || 0) - (b.order || 0) || a.title.localeCompare(b.title));
          if (!items.length) return;
          const todays = items.filter((r) => (r.days || ALL_DAYS).indexOf(wd) >= 0 && !(onHol && r.skipHol));
          const n = todays.filter((r) => doneIds[r.id]).length;
          sections.push(h("p", { class: "muted small" }, icon + " " + label + " · today " + n + "/" + todays.length));
          items.forEach((r) => {
            if (editingId === r.id) { sections.push(editCard(r)); return; }
            const dayText = (r.days || ALL_DAYS).length === 7 ? "Every day" : r.days.map((d) => DAY_NAMES[d]).join(" ");
            sections.push(h("div", { class: "card" }, h("div", { class: "row" },
              h("div", { class: "grow" },
                h("div", { class: "title" }, (doneIds[r.id] ? "✓ " : "") + r.title),
                h("div", { class: "muted small" }, dayText + (r.skipHol ? " · 🏖️ skipped on holiday" : "") + (r.createdBy === "kid" ? " · added by kid" : ""))),
              h("button", { class: "grey small", onclick: () => { editingId = r.id; drawList(); } }, "Edit"),
              h("button", { class: "red small", onclick: () => removeRoutine(r) }, "Delete"))));
          });
        });
      });
      fill(list, sections.length ? sections : h("p", { class: "muted" }, "No routine steps yet."));
    };
  }

  async function removeRoutine(r) {
    if (!confirm("Delete \"" + r.title + "\"?")) return;
    try { await deleteDoc(cdoc(fid, "routines", r.id)); } catch (e) { toast(friendlyError(e)); }
  }

  /* --- Chores tab --- */
  function buildChores() {
    const title = h("input", { type: "text", placeholder: "e.g. Make your bed" });
    const kidSel = h("select");
    const minutes = h("input", { type: "number", value: "15", min: "1", max: "240" });
    const dayBoxes = ALL_DAYS.map((d) => h("input", { type: "checkbox", value: String(d), checked: true }));
    const days = h("div", { class: "days" }, ALL_DAYS.map((d) => h("label", null, dayBoxes[d], DAY_NAMES[d])));
    const msg = h("p", { class: "error" });
    const list = h("div");

    const add = async () => {
      fill(msg, "");
      const t = title.value.trim();
      const m = parseInt(minutes.value, 10);
      const chosen = dayBoxes.filter((b) => b.checked).map((b) => Number(b.value));
      if (!kidSel.value) { fill(msg, "Add a kid first (Kids tab)."); return; }
      if (!t) { fill(msg, "Give the chore a name."); return; }
      if (!(m > 0)) { fill(msg, "Minutes must be more than 0."); return; }
      if (!chosen.length) { fill(msg, "Pick at least one day."); return; }
      try {
        await addDoc(col(fid, "chores"), { title: t, kidId: kidSel.value, minutes: m, days: chosen, createdAt: serverTimestamp() });
        title.value = "";
      } catch (e) { fill(msg, friendlyError(e)); }
    };

    const rotBox = h("div", { class: "card" });
    const histBox = h("div");
    let rotOff = 0;
    let draft = null;
    let draftWeek = null;

    const drawRotation = () => {
      const week = addWeeks(mondayOf(S.day), rotOff);
      const eff = effectiveAssign(D.rots, week);
      if (draftWeek !== week) { draft = null; draftWeek = week; }
      const cur = draft || eff.assign;
      const selects = ROT.map((c) => {
        const s = h("select", { onchange: () => { draft = values(); } },
          h("option", { value: "" }, "— nobody —"),
          D.kids.map((k) => h("option", { value: k.id }, k.name)));
        s.value = cur[c.id] || "";
        return s;
      });
      const values = () => {
        const out = {};
        ROT.forEach((c, i) => { if (selects[i].value) out[c.id] = selects[i].value; });
        return out;
      };
      const d = dayToDate(week);
      const note = draft ? "Not saved yet."
        : eff.source === "set" ? "Saved for this week."
        : eff.source === "auto" ? "Pre-selected: everyone moved on to the next job. Tap Save to confirm, or change it first."
        : "Nothing set yet. Choose who starts on each job, then Save. After that it rotates by itself every Monday.";
      const save = async () => {
        try {
          await setDoc(cdoc(fid, "rotation", week), { assign: values(), updatedAt: serverTimestamp() });
          draft = null;
          drawRotation();
        } catch (e) { toast(friendlyError(e)); }
      };
      fill(rotBox,
        h("p", { class: "title" }, "Weekly rotation"),
        h("div", { class: "row" },
          h("button", { class: (rotOff === 0 ? "" : "grey ") + "small", onclick: () => { rotOff = 0; drawRotation(); } }, "This week"),
          h("button", { class: (rotOff === 1 ? "" : "grey ") + "small", onclick: () => { rotOff = 1; drawRotation(); } }, "Next week"),
          h("div", { class: "grow muted small" }, "From Mon " + d.getDate() + "/" + (d.getMonth() + 1))),
        ROT.map((c, i) => [h("label", null, c.name), selects[i]]),
        h("p", { class: "muted small" }, note),
        h("button", { class: "green", onclick: save }, "Save"));

      const hist = D.rotHist.slice().sort((a, b) => msgMs(b) - msgMs(a)).slice(0, 50);
      fill(histBox,
        h("h2", null, "Rotating job history"),
        hist.length ? hist.map((l) => h("div", { class: "card" }, h("div", { class: "row" },
          h("div", { class: "grow" },
            h("div", { class: "title" }, kidName(l.kidId) + ": " + rotName(l.chore)),
            h("div", { class: "muted small" }, fmtTime(msgMs(l)))),
          l.status === "rated" ? h("span", { class: "pill ok" }, l.percent + "%") : h("span", { class: "pill wait" }, "Waiting"))))
          : h("p", { class: "muted" }, "Nothing recorded yet."));
    };

    fill(content,
      h("h1", null, "Chores setup"),
      rotBox,
      h("div", { class: "card" },
        h("label", null, "Chore"), title,
        h("label", null, "For"), kidSel,
        h("label", null, "Bonus minutes when done"), minutes,
        h("label", null, "Days"), days,
        msg,
        h("button", { onclick: add }, "Add chore")),
      list,
      histBox);

    drawList = () => {
      drawRotation();
      const prev = kidSel.value;
      fill(kidSel, D.kids.map((k) => h("option", { value: k.id }, k.name)));
      if (prev && D.kids.some((k) => k.id === prev)) kidSel.value = prev;

      const sections = [];
      D.kids.forEach((k) => {
        const mine = D.chores.filter((c) => c.kidId === k.id).sort((a, b) => a.title.localeCompare(b.title));
        if (!mine.length) return;
        sections.push(h("h2", null, k.name));
        mine.forEach((c) => {
          const dayText = (c.days || ALL_DAYS).length === 7 ? "Every day" : (c.days || []).map((d) => DAY_NAMES[d]).join(" ");
          sections.push(h("div", { class: "card" }, h("div", { class: "row" },
            h("div", { class: "grow" },
              h("div", { class: "title" }, c.title),
              h("div", { class: "muted small" }, "+" + c.minutes + " min · " + dayText)),
            h("button", { class: "red small", onclick: () => removeChore(c) }, "Delete"))));
        });
      });
      fill(list, sections.length ? sections : h("p", { class: "muted" }, "No chores yet."));
    };
  }

  async function removeChore(c) {
    if (!confirm("Delete \"" + c.title + "\"?")) return;
    try { await deleteDoc(cdoc(fid, "chores", c.id)); } catch (e) { toast(friendlyError(e)); }
  }

  /* --- Messages tab --- */
  function buildMessages() {
    const kid = openKid && D.kids.find((k) => k.id === openKid);
    if (kid) {
      const thread = buildThread(fid, "parent", kid.id, kid.name);
      fill(content,
        h("div", { class: "topbar" },
          h("h1", null, kid.name),
          h("button", { class: "grey small", onclick: () => { openKid = null; build(); } }, "‹ Back")),
        thread.el);
      drawList = () => {
        markRead(D.msgs, "parent", kid.id);
        thread.update(D.msgs);
      };
      return;
    }
    openKid = null;
    const list = h("div");
    fill(content, h("h1", null, "Messages"), list);
    drawList = () => {
      fill(list, D.kids.length ? D.kids.map((k) => {
        const mine = D.msgs.filter((m) => m.kidId === k.id).sort((a, b) => msgMs(b) - msgMs(a));
        const last = mine[0];
        const n = unreadCount(D.msgs, "parent", k.id);
        return h("div", { class: "card tap", onclick: () => { openKid = k.id; build(); } }, h("div", { class: "row" },
          h("div", { class: "grow" },
            h("div", { class: "title" }, k.name),
            h("div", { class: "muted small ellip" }, last ? (last.from === "parent" ? "You: " : "") + last.text : "No messages yet")),
          n ? h("span", { class: "pill wait" }, n + " new") : null));
      }) : h("p", { class: "muted" }, "Add a kid first (Kids tab)."));
    };
  }

  /* --- Kids tab --- */
  function buildKids() {
    const name = h("input", { type: "text", placeholder: "Kid's name" });
    const msg = h("p", { class: "error" });
    const list = h("div");
    const add = async () => {
      fill(msg, "");
      const n = name.value.trim();
      if (!n) { fill(msg, "Type a name."); return; }
      try { await addDoc(col(fid, "kids"), { name: n, createdAt: serverTimestamp() }); name.value = ""; }
      catch (e) { fill(msg, friendlyError(e)); }
    };
    fill(content,
      h("h1", null, "Kids"),
      h("div", { class: "card" }, h("label", null, "Name"), name, msg, h("button", { onclick: add }, "Add kid")),
      list);
    drawList = () => {
      fill(list, D.kids.length ? D.kids.map((k) => h("div", { class: "card" }, h("div", { class: "row" },
        h("div", { class: "grow title" }, k.name),
        h("button", { class: "red small", onclick: () => removeKid(k) }, "Delete")))) : h("p", { class: "muted" }, "No kids yet."));
    };
  }

  async function removeKid(k) {
    if (!confirm("Delete " + k.name + " and their chores?")) return;
    try {
      const b = writeBatch(db);
      b.delete(cdoc(fid, "kids", k.id));
      D.chores.filter((c) => c.kidId === k.id).forEach((c) => b.delete(cdoc(fid, "chores", c.id)));
      D.routines.filter((r) => r.kidId === k.id).forEach((r) => b.delete(cdoc(fid, "routines", r.id)));
      D.msgs.filter((m) => m.kidId === k.id).forEach((m) => b.delete(cdoc(fid, "messages", m.id)));
      await b.commit();
    } catch (e) { toast(friendlyError(e)); }
  }

  /* --- Family tab --- */
  function buildFamily() {
    fill(content,
      h("h1", null, "Family"),
      h("div", { class: "card" },
        h("p", { class: "title" }, "Family code"),
        h("div", { class: "code" }, fmtCode(fid)),
        h("p", { class: "muted small" }, "Kids type this once on their phone (I'm a kid → code). Keep it within the family.")),
      h("div", { class: "card" },
        h("p", { class: "title" }, "Giving bonus time"),
        h("p", { class: "muted small" },
          "Approve chores here, then add the minutes in the Family Link app: pick the child, Screen time, Bonus time. " +
          "Then tap the \"Done\" button so the list clears.")),
      h("button", { class: "grey", onclick: async () => { ls.del("role"); await signOut(auth); render(); } }, "Sign out"));
  }

  show(content, tabbar);

  sub(col(fid, "kids"), (snap) => {
    D.kids = snap.docs.map((d) => ({ id: d.id, name: d.data().name })).sort((a, b) => a.name.localeCompare(b.name));
    refresh();
  });
  sub(col(fid, "chores"), (snap) => {
    D.chores = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    refresh();
  });
  sub(col(fid, "routines"), (snap) => {
    D.routines = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    refresh();
  });
  sub(query(col(fid, "jobs"), orderBy("date", "desc"), limit(300)), (snap) => {
    D.jobs = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    refresh();
  });
  sub(col(fid, "wallet"), (snap) => {
    D.wallet = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    refresh();
  });
  sub(query(col(fid, "completions"), where("date", "==", S.day)), (snap) => {
    D.compsToday = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    refresh();
  });
  sub(doc(db, "families", fid), (snap) => {
    D.holiday = snap.exists() ? snap.data().holiday || null : null;
    refresh();
  });
  sub(col(fid, "rotation"), (snap) => {
    D.rots = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    refresh();
  });
  sub(query(col(fid, "rotLogs"), where("status", "==", "pending")), (snap) => {
    D.rotPending = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    refresh();
  });
  sub(query(col(fid, "rotLogs"), orderBy("createdAt", "desc"), limit(100)), (snap) => {
    D.rotHist = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    refresh();
  });
  const parentNotify = messageNotifier("parent", (m) => { const k = D.kids.find((x) => x.id === m.kidId); return k ? k.name : "a kid"; });
  sub(col(fid, "messages"), (snap) => {
    parentNotify(snap);
    const all = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    D.msgs = all.filter(isToday);
    const old = all.filter((m) => !isToday(m));
    if (old.length && !snap.metadata.fromCache) {
      for (let i = 0; i < old.length; i += 400) {
        const b = writeBatch(db);
        old.slice(i, i + 400).forEach((m) => b.delete(cdoc(fid, "messages", m.id)));
        b.commit().catch(() => {});
      }
    }
    refresh();
  });
  sub(query(col(fid, "routineLogs"), where("date", "==", S.day)), (snap) => {
    D.rlogs = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    refresh();
  });
  sub(query(col(fid, "completions"), where("status", "in", ["pending", "approved"])), (snap) => {
    D.comps = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    refresh();
  });
  build();
}

/* ---------- start ---------- */

if (!configMissing) {
  const fbApp = initializeApp(firebaseConfig);
  auth = getAuth(fbApp);
  db = getFirestore(fbApp);
  onAuthStateChanged(auth, (user) => {
    S.user = user;
    S.authReady = true;
    render();
  });
  // Refresh when the date rolls over or the app comes back to the foreground.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && S.day !== todayStr()) render();
  });
  setInterval(() => { if (S.authReady && S.day !== todayStr()) render(); }, 60000);
} else {
  render();
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => { navigator.serviceWorker.register("sw.js").catch(() => {}); });
}
