// Chat page. The condition comes from <body data-cond>:
//   tab    : Tab to Reframe. While you type, a suggested reframe appears as ghost text; Tab accepts, Esc dismisses.
//   plain  : plain chat, no checks while typing.
//   always : no checks while typing; on Enter, flagged parts are rewritten automatically and the rewrite is sent.
// Needs core.js (settings, judge, roles).
{
const $ = id => document.getElementById(id);
const ed = $("ed"), chat = $("chat"), hint = $("hint");
const COND = document.body.dataset.cond || "tab";
const STUDY = qs.get("study") === "1";
const ROUND = STUDY ? Number(qs.get("r") || 0) : null;
const studyState = STUDY ? store.get("study", null) : null;
const EMPTY = {
  tab: "If a message hands a decision to Claude, a suggested reframe appears in grey. Press <Tab> to use it, <Esc> to keep yours, or just keep typing.",
  plain: "A plain chat with Claude.",
  always: "If a message hands a decision to Claude, it is rewritten before it's sent so the call stays with you."
};
{
  const p = document.querySelector("#empty p");
  if (p) {
    p.textContent = "";
    EMPTY[COND].split(/(<Tab>|<Esc>)/).forEach(part => {
      if (part === "<Tab>" || part === "<Esc>") { const k = document.createElement("kbd"); k.textContent = part.slice(1, -1); p.append(k); }
      else p.append(document.createTextNode(part));
    });
  }
}

// ---------- Logging ----------
// Every event goes into one list in this browser (localStorage) and is exported as JSON.
const SESSION = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const T0 = performance.now();
let log = store.get("log", []);
const ctx = STUDY && studyState ? { study: studyState.id, round: ROUND, scenario: studyState.scenarios[ROUND] } : {};
function logEvent(type, data = {}) {
  const pid = (STUDY && studyState && studyState.pid) || cfg.pid || null;
  const ev = { session: SESSION, pid, cond: COND, mode: cfg.mode, ...ctx, t: new Date().toISOString(), ms: Math.round(performance.now() - T0), type, ...data };
  log.push(ev); store.set("log", log);
  return ev;
}
logEvent("session_start", { chatModel: cfg.chatModel, judge: judgeName(), userAgent: navigator.userAgent });

// ---------- Composer text and caret (ghost text is never part of the message) ----------
function textOf(root) {
  let s = "";
  const walk = n => {
    if (n.nodeType === 3) { s += n.nodeValue; return; }
    if (n.nodeType !== 1 && n.nodeType !== 11) return;
    if (n.classList && n.classList.contains("ghost")) return;
    if (n.nodeName === "BR") { s += "\n"; return; }
    for (const c of n.childNodes) walk(c);
  };
  walk(root);
  return s;
}
const getText = () => textOf(ed);
function getCaret() {
  const sel = getSelection();
  if (!sel.rangeCount || !ed.contains(sel.anchorNode)) return getText().length;
  const r = sel.getRangeAt(0).cloneRange();
  r.selectNodeContents(ed); r.setEnd(sel.getRangeAt(0).endContainer, sel.getRangeAt(0).endOffset);
  return textOf(r.cloneContents()).length;
}
function setCaret(off) {
  const sel = getSelection(), range = document.createRange();
  let left = off, placed = false;
  const walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT, { acceptNode: n => n.parentElement.closest(".ghost") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
  let n;
  while ((n = walker.nextNode())) {
    if (left <= n.nodeValue.length) { range.setStart(n, left); placed = true; break; }
    left -= n.nodeValue.length;
  }
  if (!placed) { range.selectNodeContents(ed); range.collapse(false); } else range.collapse(true);
  sel.removeAllRanges(); sel.addRange(range);
}
function setPlain(text, caret) {
  ed.textContent = text;
  if (document.activeElement === ed || caret !== undefined) setCaret(caret === undefined ? text.length : caret);
}

// ---------- State ----------
const st = {
  text: "", spans: null, decorated: false, shownAt: 0,
  pending: null,       // { text, ctrl, started }
  pendingTab: false, dismissedText: null,
  suppressText: null,  // text just produced by Tab: don't re-check it
  timer: 0, composeStart: 0, tabCount: 0,
  accepted: [],        // rewrites accepted in this draft
  original: null,      // the draft as typed, before the first accepted rewrite
  busy: false, locked: false,
  history: []          // [{role, content}]
};

function renderHint() {
  hint.textContent = "";
  const add = el => hint.append(el);
  const mk = (cls, txt) => { const s = document.createElement("span"); if (cls) s.className = cls; if (txt) s.textContent = txt; return s; };
  if (st.locked) { add(mk("muted", STUDY ? "Chat closed for this round." : "")); return; }
  if (COND === "always" && st.checkingSend) { const s = mk("muted"); s.append(mk("spin"), document.createTextNode("Checking your message…")); add(s); return; }
  if (COND === "tab" && (st.pendingTab || (st.pending && st.spans === null && st.text.trim()))) {
    const s = mk("muted"); s.append(mk("spin"), document.createTextNode(st.pendingTab ? "Writing a reframe…" : "Reading your message…")); add(s);
  }
  if (st.decorated && st.spans && st.spans.length) {
    for (const s of st.spans) {
      const c = mk("chip"); const bb = document.createElement("b"); bb.textContent = ROLES[s.role].label;
      c.append(bb, document.createTextNode(" " + (s.why || `Hands over ${ROLES[s.role].hands}.`))); add(c);
    }
    add(mk("keys", "Tab ⇥ use reframe · Esc keep mine"));
  } else if (!st.pendingTab && !(COND === "tab" && st.pending && st.text.trim())) {
    add(mk("muted", "Enter to send · Shift+Enter for a new line"));
  }
}

// ---------- Ghost preview (tab) ----------
function decorate() {
  if (!st.spans || !st.spans.length) return;
  const caret = document.activeElement === ed ? getCaret() : st.text.length;
  const t = st.text, frag = document.createDocumentFragment();
  let i = 0;
  for (const s of st.spans) {
    if (s.start > i) frag.append(document.createTextNode(t.slice(i, s.start)));
    const strike = document.createElement("span"); strike.className = "strike"; strike.textContent = t.slice(s.start, s.end);
    const ghost = document.createElement("span"); ghost.className = "ghost"; ghost.contentEditable = "false"; ghost.textContent = s.rewrite;
    frag.append(strike, ghost);
    i = s.end;
  }
  if (i < t.length) frag.append(document.createTextNode(t.slice(i)));
  ed.textContent = ""; ed.append(frag);
  if (document.activeElement === ed) setCaret(caret);
  st.decorated = true; st.shownAt = performance.now();
  logEvent("ghost_shown", { text: t, spans: st.spans.map(pub) });
  renderHint();
}
function undecorate(reason) {
  if (!st.decorated) return;
  const caret = getCaret();
  setPlain(st.text, caret);
  st.decorated = false;
  if (reason) logEvent(reason, { text: st.text, ms_since_shown: Math.round(performance.now() - st.shownAt), spans: (st.spans || []).map(pub) });
  renderHint();
}

// ---------- Detection while typing (tab only) ----------
function schedule() {
  clearTimeout(st.timer);
  if (COND !== "tab" || st.locked) return;
  if (!st.text.trim() || st.text === st.suppressText || st.text === st.dismissedText) return;
  st.timer = setTimeout(() => detect("pause"), 900);
}
async function detect(trigger) {
  const text = st.text;
  if (!text.trim()) return;
  if (st.pending && st.pending.text === text) return;
  if (st.pending) st.pending.ctrl.abort();
  const ctrl = new AbortController(), started = performance.now();
  st.pending = { text, ctrl, started }; renderHint();
  logEvent("detect_request", { trigger, text });
  let spans = [], error = null, raw = "";
  try {
    raw = await callJudge(text, ctrl.signal);
    spans = locate(text, parseJSON(raw).spans);
  } catch (e) {
    if (e.name === "AbortError") return;
    error = e.message;
  }
  if (st.pending && st.pending.ctrl === ctrl) st.pending = null;
  logEvent("detect_result", { trigger, text, latency_ms: Math.round(performance.now() - started), model: judgeName(), spans: spans.map(pub), error, raw: error ? raw.slice(0, 2000) : undefined });
  if (error) { if (st.pendingTab) { st.pendingTab = false; toast(error); } renderHint(); return; }
  if (st.text !== text || st.locked) { renderHint(); return; }
  st.spans = spans;
  if (st.pendingTab) {
    st.pendingTab = false;
    if (spans.length) accept("tab_after_wait"); else { toast("Nothing to reframe here."); logEvent("tab_nothing", { text }); renderHint(); }
    return;
  }
  if (spans.length && st.text !== st.dismissedText) decorate(); else renderHint();
}

function accept(how) {
  const spans = st.spans || []; if (!spans.length) return;
  const t = applySpans(st.text, spans);
  if (st.original === null) st.original = st.text;
  logEvent("accept", { how, before: st.text, after: t, ms_since_shown: st.decorated ? Math.round(performance.now() - st.shownAt) : null, spans: spans.map(pub) });
  for (const s of spans) st.accepted.push({ role: s.role, quote: s.quote, rewrite: s.rewrite, source: s.source });
  st.decorated = false; st.spans = null; st.text = t; st.suppressText = t;
  setPlain(t, t.length);
  renderHint();
}

// ---------- Sending ----------
async function send() {
  if (st.busy || st.locked || st.checkingSend) return;
  if (st.decorated) undecorate(null);
  const typed = getText().trim(); if (!typed) return;
  clearTimeout(st.timer); if (st.pending) { st.pending.ctrl.abort(); st.pending = null; }
  const composeMs = st.composeStart ? Math.round(performance.now() - st.composeStart) : null;
  let text = typed, auto = null;

  if (COND === "always") {
    // Check the finished message and replace any flagged parts before sending.
    st.checkingSend = true; $("send").disabled = true; ed.contentEditable = "false"; renderHint();
    const started = performance.now();
    let spans = [], error = null;
    try { spans = locate(typed, parseJSON(await callJudge(typed)).spans); } catch (e) { error = e.message; }
    st.checkingSend = false; $("send").disabled = false; ed.contentEditable = "plaintext-only";
    auto = { spans: spans.map(pub), latency_ms: Math.round(performance.now() - started), model: judgeName(), error };
    logEvent("auto_rewrite", { text: typed, ...auto });
    if (spans.length) text = applySpans(typed, spans);
    if (st.locked) { renderHint(); return; } // round ended while checking
  }

  const flagged = COND === "tab" && st.spans && st.text === getText() ? st.spans : [];
  logEvent("send", {
    text,                                   // what was sent to Claude
    original: COND === "always" ? typed : (st.original !== null ? st.original : typed), // what the person wrote
    rewritten: COND === "always" ? text !== typed : st.accepted.length > 0,
    compose_ms: composeMs,
    tab_presses: st.tabCount,
    accepted: st.accepted.map(a => ({ ...a, intact: text.includes(a.rewrite) })),
    edited_after_accept: st.accepted.some(a => !text.includes(a.rewrite)),
    ignored_flags: flagged.map(pub),
    dismissed: st.dismissedText !== null && st.dismissedText.trim() === text,
    auto_spans: auto ? auto.spans : undefined
  });
  const bubble = addMsg("user", text);
  if (COND === "always" && text !== typed) { const tag = document.createElement("div"); tag.className = "tag"; tag.textContent = "Rewritten so you keep the call"; bubble.append(tag); }
  st.history.push({ role: "user", content: text });
  Object.assign(st, { text: "", spans: null, decorated: false, pendingTab: false, dismissedText: null, suppressText: null, composeStart: 0, tabCount: 0, accepted: [], original: null });
  setPlain("", 0); renderHint();
  st.busy = true; $("send").disabled = true;
  const wait = addMsg("ai thinking", "Claude is thinking…");
  const started = performance.now();
  try {
    const reply = await callClaude({ model: cfg.chatModel, messages: st.history, maxTokens: 2048 });
    st.history.push({ role: "assistant", content: reply });
    wait.className = "msg ai"; wait.textContent = ""; renderMarkdown(wait, reply);
    logEvent("reply", { text: reply, latency_ms: Math.round(performance.now() - started), model: cfg.chatModel });
  } catch (e) {
    st.history.pop();
    wait.className = "msg ai err"; wait.textContent = e.message;
    logEvent("reply_error", { error: e.message });
  }
  st.busy = false; $("send").disabled = st.locked;
  chat.scrollTop = chat.scrollHeight;
  if (!st.locked) ed.focus();
  idleWaiters.splice(0).forEach(f => f());
}
function addMsg(cls, text) {
  $("empty").hidden = true;
  const d = document.createElement("div"); d.className = "msg " + cls; d.textContent = text;
  chat.append(d); chat.scrollTop = chat.scrollHeight; return d;
}
// Minimal, safe markdown: paragraphs, lists, headings, bold, italics. Everything is set as text.
function renderMarkdown(el, md) {
  const inline = (parent, s) => {
    const re = /(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g; let i = 0, m;
    while ((m = re.exec(s))) {
      if (m.index > i) parent.append(document.createTextNode(s.slice(i, m.index)));
      const e = document.createElement(m[0].startsWith("**") ? "strong" : "em");
      e.textContent = m[0].replace(/^\*+|\*+$/g, ""); parent.append(e); i = m.index + m[0].length;
    }
    if (i < s.length) parent.append(document.createTextNode(s.slice(i)));
  };
  let list = null;
  for (const block of md.split(/\n/)) {
    const line = block.trimEnd();
    const li = line.match(/^\s*([-*]|\d+[.)])\s+(.*)$/);
    if (li) {
      const want = /\d/.test(li[1]) ? "OL" : "UL";
      if (!list || list.nodeName !== want) { list = document.createElement(want.toLowerCase()); el.append(list); }
      const item = document.createElement("li"); inline(item, li[2]); list.append(item); continue;
    }
    list = null;
    if (!line.trim()) continue;
    const h = line.match(/^#{1,4}\s+(.*)$/);
    const p = document.createElement(h ? "h4" : "p"); inline(p, h ? h[1] : line); el.append(p);
  }
}

// ---------- Keyboard and input ----------
ed.addEventListener("keydown", e => {
  if (e.isComposing) return;
  if (st.locked) { e.preventDefault(); return; }
  if (COND === "tab" && e.key === "Tab" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
    if (!st.text.trim()) return;
    e.preventDefault(); st.tabCount++;
    if (st.decorated && st.spans && st.spans.length) { logEvent("tab", { state: "ghost_shown" }); accept("tab"); return; }
    if (st.text === st.suppressText) { logEvent("tab", { state: "already_reframed" }); toast("Already reframed."); return; }
    if (st.spans && !st.spans.length && !st.pending) { logEvent("tab", { state: "nothing_flagged" }); toast("Nothing to reframe here."); return; }
    logEvent("tab", { state: st.pending ? "waiting_on_check" : "started_check" });
    st.pendingTab = true; st.dismissedText = null; clearTimeout(st.timer);
    if (st.decorated) undecorate(null);
    if (!st.pending || st.pending.text !== st.text) detect("tab"); else renderHint();
    return;
  }
  if (e.key === "Escape") {
    if (st.decorated) { e.preventDefault(); st.dismissedText = st.text; undecorate("dismiss"); }
    else if (st.pendingTab) { st.pendingTab = false; logEvent("tab_cancel", {}); renderHint(); }
    return;
  }
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); return; }
  if (["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(e.key)) return;
  if (st.decorated) undecorate("ghost_cleared_by_typing");
});
ed.addEventListener("paste", () => { if (st.decorated) undecorate("ghost_cleared_by_typing"); });
ed.addEventListener("input", () => {
  const t = getText();
  if (t === st.text) return;
  if (!st.composeStart && t.trim()) st.composeStart = performance.now();
  st.text = t; st.spans = null;
  if (st.pending && st.pending.text !== t) { st.pending.ctrl.abort(); st.pending = null; }
  renderHint(); schedule();
});
$("send").addEventListener("click", send);

// ---------- Toast ----------
let toastTimer = 0;
function toast(msg) { const el = $("toast"); el.textContent = msg; el.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 2200); }

// ---------- Hooks for study.js ----------
const idleWaiters = [];
function lock(on) {
  st.locked = on;
  if (on) {
    clearTimeout(st.timer); if (st.pending) { st.pending.ctrl.abort(); st.pending = null; }
    if (st.decorated) undecorate(null);
    st.pendingTab = false;
    ed.contentEditable = "false"; ed.blur();
  } else ed.contentEditable = "plaintext-only";
  $("send").disabled = on || st.busy;
  document.body.classList.toggle("locked", on);
  renderHint();
}
window.TTR = {
  cond: COND, study: STUDY, round: ROUND, studyState, logEvent, lock, toast,
  focus: () => ed.focus(),
  draft: () => getText(),
  whenIdle: () => (st.busy || st.checkingSend) ? new Promise(r => idleWaiters.push(r)) : Promise.resolve(),
  sentCount: () => log.filter(e => e.session === SESSION && e.type === "send").length
};

// ---------- Toolbar, settings, data (free-use pages only) ----------
if (!STUDY) {
  const fields = ["apiKey", "mode", "chatModel", "judgeProvider", "judgeModel", "ollamaModel", "ollamaUrl", "pid"];
  const showJudge = () => { $("claudeJudge").hidden = $("judgeProvider").value === "ollama"; $("ollamaJudge").hidden = $("judgeProvider").value !== "ollama"; };
  $("judgeProvider").addEventListener("change", showJudge);
  const openSettings = () => { for (const f of fields) $(f).value = cfg[f] || ""; showJudge(); $("settings").showModal(); };
  $("openSettings").onclick = openSettings;
  $("settings").addEventListener("close", () => {
    if ($("settings").returnValue !== "ok") return;
    const before = { mode: cfg.mode, pid: cfg.pid, judge: judgeName() };
    for (const f of fields) cfg[f] = $(f).value.trim();
    if (!cfg.chatModel) cfg.chatModel = DEFAULTS.chatModel;
    for (const k of ["judgeModel", "ollamaModel", "ollamaUrl"]) if (!cfg[k]) cfg[k] = DEFAULTS[k];
    store.set("cfg", cfg);
    const after = { mode: cfg.mode, pid: cfg.pid, judge: judgeName() };
    if (JSON.stringify(before) !== JSON.stringify(after)) logEvent("settings_change", { from: before, to: after });
    st.spans = null; if (st.decorated) undecorate(null); schedule();
  });
  $("newChat").onclick = () => {
    st.history = []; chat.querySelectorAll(".msg").forEach(m => m.remove()); $("empty").hidden = false;
    logEvent("new_chat", {}); ed.focus();
  };
  const openData = () => {
    const sends = log.filter(e => e.type === "send"), accepts = log.filter(e => e.type === "accept");
    const shown = log.filter(e => e.type === "ghost_shown");
    $("dataSummary").textContent = `${log.length} events · ${sends.length} messages sent · ${shown.length} reframes shown · ${accepts.length} accepted with Tab. Stored only in this browser.`;
    $("logPreview").textContent = JSON.stringify(log.slice(-15), null, 2);
    $("data").showModal();
  };
  $("openData").onclick = openData;
  $("closeData").onclick = () => $("data").close();
  $("dl").onclick = () => {
    const blob = new Blob([JSON.stringify({ exported: new Date().toISOString(), events: log }, null, 2)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
    a.download = `tab-to-reframe-${cfg.pid || "anon"}-${new Date().toISOString().slice(0, 10)}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $("copyLog").onclick = () => navigator.clipboard.writeText(JSON.stringify({ events: log }, null, 2)).then(() => toast("Copied"), () => toast("Couldn't copy"));
  $("clearLog").onclick = () => { log = []; store.set("log", log); logEvent("log_cleared", {}); openData(); };
  renderHint();
  if (!cfg.apiKey) openSettings(); else ed.focus();
} else {
  renderHint();
}
}
