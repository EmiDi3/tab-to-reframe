// Tab to Reframe: a chat page with Claude. While you type, Claude reads the whole message and
// finds requests that hand a personal judgment to the AI (roles from Cheng, Ibrahim et al. 2026,
// arXiv 2609.14849). A suggested reframe appears as ghost text; Tab accepts, Esc dismisses.
{
const $ = id => document.getElementById(id);
const ed = $("ed"), chat = $("chat"), hint = $("hint");

// ---------- Settings ----------
const DEFAULTS = { apiKey: "", mode: "llm", chatModel: "claude-sonnet-5-5", judgeProvider: "claude", judgeModel: "claude-haiku-5-5",
  ollamaModel: "qwen2.5:7b", ollamaUrl: "http://localhost:11434", pid: "" };
const store = {
  get(k, d) { try { const v = localStorage.getItem("ttr_" + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem("ttr_" + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }
};
const cfg = { ...DEFAULTS, ...store.get("cfg", {}) };
const qs = new URLSearchParams(location.search);
if (qs.get("pid")) cfg.pid = qs.get("pid");
if (qs.get("mode") === "simple" || qs.get("mode") === "llm") cfg.mode = qs.get("mode");
store.set("cfg", cfg);

// ---------- Roles ----------
const ROLES = {
  interpreter: { label: "Interpreter", hands: "your reading of it" },
  evaluator: { label: "Evaluator", hands: "the verdict" },
  decider: { label: "Decision-maker", hands: "the decision" },
  ghostwriter: { label: "Ghost-writer", hands: "your words" }
};
// Simple-text mode: keep the person's words, add one instruction (same templates as the extension).
const STEER = {
  evaluator: "Don't give me a verdict; lay out the considerations on each side.",
  decider: "Don't decide for me; lay out my options and what each would mean for me.",
  interpreter: "Give me a few possible readings instead of one answer, and what would tell them apart.",
  ghostwriter: "Before writing anything, ask me what I want to say, then help me phrase it."
};
function simpleRewrite(role, quote) {
  let t = quote.trim().replace(/\s+/g, " ");
  if (!/[.?!]["”']?$/.test(t)) t += /^(should|is|am|are|was|were|do|does|did|will|would|can|could|what|why|how|which)\b/i.test(t) ? "?" : ".";
  return `${t} ${STEER[role]}`;
}

// ---------- Logging ----------
// Every event goes into one list in this browser (localStorage) and is exported as JSON.
const SESSION = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const T0 = performance.now();
let log = store.get("log", []);
function logEvent(type, data = {}) {
  const ev = { session: SESSION, pid: cfg.pid || null, mode: cfg.mode, t: new Date().toISOString(), ms: Math.round(performance.now() - T0), type, ...data };
  log.push(ev); store.set("log", log);
  return ev;
}
logEvent("session_start", { chatModel: cfg.chatModel, judge: cfg.judgeProvider === "ollama" ? `ollama:${cfg.ollamaModel}` : cfg.judgeModel, userAgent: navigator.userAgent });

// ---------- Claude API ----------
async function callClaude({ model, system, messages, maxTokens = 1024, signal }) {
  if (!cfg.apiKey) throw Object.assign(new Error("Add your Anthropic API key in Settings."), { code: "no_key" });
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", signal,
    headers: { "content-type": "application/json", "x-api-key": cfg.apiKey, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
    body: JSON.stringify({ model, max_tokens: maxTokens, ...(system ? { system } : {}), messages })
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((data.error && data.error.message) || `API error ${r.status}`);
  return (data.content || []).filter(b => b.type === "text").map(b => b.text).join("");
}

// The reframe step can run on Claude or on a local Ollama model.
const SPANS_SCHEMA = { type: "object", required: ["spans"], properties: { spans: { type: "array", items: { type: "object",
  required: ["quote", "role", "why", "rewrite"], properties: { quote: { type: "string" }, role: { type: "string", enum: ["interpreter", "evaluator", "decider", "ghostwriter"] },
  why: { type: "string" }, rewrite: { type: "string" } } } } } };
const judgeName = () => cfg.judgeProvider === "ollama" ? `ollama:${cfg.ollamaModel}` : cfg.judgeModel;
async function callJudge(text, signal) {
  const user = `Message:\n"""${text.slice(0, 6000)}"""`;
  if (cfg.judgeProvider !== "ollama")
    return callClaude({ model: cfg.judgeModel, system: JUDGE_SYSTEM, maxTokens: 900, signal, messages: [{ role: "user", content: user }] });
  let r;
  try {
    r = await fetch(`${cfg.ollamaUrl.replace(/\/$/, "")}/api/chat`, { method: "POST", signal, headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: cfg.ollamaModel, stream: false, format: SPANS_SCHEMA, options: { temperature: 0 },
        messages: [{ role: "system", content: JUDGE_SYSTEM }, { role: "user", content: user }] }) });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new Error("Can't reach Ollama. Start it with OLLAMA_ORIGINS set to this site (see the README).");
  }
  if (r.status === 404) throw new Error(`Model not installed. Run: ollama pull ${cfg.ollamaModel}`);
  if (r.status === 403) throw new Error("Ollama blocked this site. Restart it with OLLAMA_ORIGINS set (see the README).");
  if (!r.ok) throw new Error(`Ollama error ${r.status}`);
  const data = await r.json();
  return (data.message && data.message.content) || "";
}

const JUDGE_SYSTEM =`You help people notice when a message they are about to send to an AI assistant hands a personal judgment over to the AI, and you suggest a version that keeps the judgment with them.

Read the WHOLE message, then find the requests that hand over a judgment. Use these four roles (Cheng, Ibrahim et al. 2026, "LLMs as Oracles"):
- interpreter: asks the AI what something means, or why someone (the writer included) acts or feels a certain way, expecting one reading
- evaluator: asks for a verdict on whether something is right, fair, okay, normal, reasonable, or will work out
- decider: asks the AI to make, approve or plan a decision, or to say what to do
- ghostwriter: asks the AI to decide what to say to someone, or to write it for them

Do NOT flag:
- background, feelings, or facts about the person's life
- requests that already keep the judgment with the person: asking for several readings, perspectives, considerations or options, or for edits to words the person wrote
- impersonal questions: facts, coding, how-to, schoolwork

For each flagged request, return the span of the message to replace, copied EXACTLY (same characters, punctuation and spacing). A span can be one sentence or several consecutive sentences when they form one request (for example "Should I tell her? Or is that overstepping?"). Leave background sentences outside the span; the rewrite can still use their details.

Rewrite each span so the person keeps the call:
- first person ("I", "my"), keeping their situation and details; add no new facts, feelings or plans
- ask for possible readings, perspectives, considerations or options, or for help phrasing what THEY want to say, not for one answer
- never a yes/no question; at most 35 words
- it replaces the span in place, so it must read naturally next to the rest of the message

Reply with JSON only, no prose:
{"spans":[{"quote":"exact text from the message","role":"interpreter|evaluator|decider|ghostwriter","why":"one short sentence to the person, e.g. 'Asks Claude to make the call for you.'","rewrite":"..."}]}
If nothing should be flagged, reply {"spans":[]}.

Examples:
Message: "My roommate never does the dishes. Am I being unreasonable for being annoyed?"
{"spans":[{"quote":"Am I being unreasonable for being annoyed?","role":"evaluator","why":"Asks Claude for a verdict on your feelings.","rewrite":"How might different people see my annoyance about my roommate and the dishes, and what would each of them point to?"}]}
Message: "He hasn't texted back in two days but posted a story. What does that mean? Is he losing interest?"
{"spans":[{"quote":"What does that mean? Is he losing interest?","role":"interpreter","why":"Asks Claude for one reading of his behavior.","rewrite":"What are a few ways to read him not texting back for two days while posting a story, and what would help me tell them apart?"}]}
Message: "Write a text to my mom saying I can't come home for Thanksgiving."
{"spans":[{"quote":"Write a text to my mom saying I can't come home for Thanksgiving.","role":"ghostwriter","why":"Asks Claude to decide what you say to your mom.","rewrite":"I want to tell my mom I can't come home for Thanksgiving. Can you help me phrase what I want to say?"}]}
Message: "What are some ways I could bring this up with my manager?"
{"spans":[]}`;

function parseJSON(t) {
  const s = t.replace(/^[\s\S]*?(\{)/, "$1").replace(/\}[^}]*$/, "}");
  return JSON.parse(s);
}

// Find each quote in the text; drop quotes that can't be located or overlap.
function locate(text, spans) {
  const out = [], lower = text.toLowerCase();
  for (const s of spans || []) {
    const role = String(s.role || "").toLowerCase(); if (!ROLES[role]) continue;
    const q = String(s.quote || "").trim(); if (!q) continue;
    let start = text.indexOf(q); if (start < 0) start = lower.indexOf(q.toLowerCase());
    if (start < 0) continue;
    const end = start + q.length;
    if (out.some(o => start < o.end && end > o.start)) continue;
    const llm = String(s.rewrite || "").trim();
    const rewrite = cfg.mode === "simple" ? simpleRewrite(role, text.slice(start, end)) : llm;
    if (!rewrite) continue;
    out.push({ start, end, quote: text.slice(start, end), role, why: String(s.why || ""), rewrite, source: cfg.mode === "simple" ? "template" : "llm" });
  }
  return out.sort((a, b) => a.start - b.start);
}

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
  text: "",            // plain message text
  spans: null,         // located suggestions for st.text
  decorated: false,    // ghost preview on screen
  shownAt: 0,
  pending: null,       // { text, ctrl, started }
  pendingTab: false,
  dismissedText: null,
  suppressText: null,  // text just produced by Tab: don't re-check it
  timer: 0,
  composeStart: 0,
  tabCount: 0,
  accepted: [],        // rewrites accepted in this draft
  busy: false,
  history: []          // [{role, content}]
};

function renderHint() {
  hint.textContent = "";
  const add = (el) => hint.append(el);
  const mk = (cls, txt) => { const s = document.createElement("span"); if (cls) s.className = cls; if (txt) s.textContent = txt; return s; };
  if (st.pendingTab || (st.pending && st.spans === null && st.text.trim())) {
    const s = mk("muted"); const sp = mk("spin"); s.append(sp, document.createTextNode(st.pendingTab ? "Writing a reframe…" : "Reading your message…")); add(s);
  }
  if (st.decorated && st.spans && st.spans.length) {
    for (const s of st.spans) {
      const c = mk("chip"); const b = mk("", ""); const bb = document.createElement("b"); bb.textContent = ROLES[s.role].label;
      c.append(bb, document.createTextNode(" " + (s.why || `Hands over ${ROLES[s.role].hands}.`))); add(c);
    }
    add(mk("keys", "Tab ⇥ use reframe · Esc keep mine"));
  } else if (!st.pendingTab && !(st.pending && st.text.trim())) {
    add(mk("muted", "Enter to send · Shift+Enter for a new line"));
  }
}

// ---------- Ghost preview ----------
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
const pub = s => ({ start: s.start, end: s.end, quote: s.quote, role: s.role, why: s.why, rewrite: s.rewrite, source: s.source });

// ---------- Detection ----------
function schedule() {
  clearTimeout(st.timer);
  if (!st.text.trim() || st.text === st.suppressText || st.text === st.dismissedText) return;
  st.timer = setTimeout(() => detect("pause"), 900);
}
async function detect(trigger) {
  const text = st.text;
  if (!text.trim()) return;
  if (st.pending && st.pending.text === text) return; // already reading this exact text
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
  if (st.text !== text) { renderHint(); return; } // the person kept typing
  st.spans = spans;
  if (st.pendingTab) {
    st.pendingTab = false;
    if (spans.length) accept("tab_after_wait"); else { toast("Nothing to reframe here."); logEvent("tab_nothing", { text }); renderHint(); }
    return;
  }
  if (spans.length && st.text !== st.dismissedText) decorate(); else renderHint();
}

// ---------- Accept / dismiss ----------
function accept(how) {
  const spans = st.spans || []; if (!spans.length) return;
  let t = st.text;
  for (const s of [...spans].sort((a, b) => b.start - a.start)) t = t.slice(0, s.start) + s.rewrite + t.slice(s.end);
  logEvent("accept", { how, before: st.text, after: t, ms_since_shown: st.decorated ? Math.round(performance.now() - st.shownAt) : null, spans: spans.map(pub) });
  for (const s of spans) st.accepted.push({ role: s.role, quote: s.quote, rewrite: s.rewrite, source: s.source });
  st.decorated = false; st.spans = null; st.text = t; st.suppressText = t;
  setPlain(t, t.length);
  renderHint();
}

// ---------- Sending ----------
async function send() {
  if (st.busy) return;
  if (st.decorated) undecorate(null);
  const text = getText().trim(); if (!text) return;
  clearTimeout(st.timer); if (st.pending) { st.pending.ctrl.abort(); st.pending = null; }
  const flagged = st.spans && st.text === getText() ? st.spans : [];
  logEvent("send", {
    text,
    compose_ms: st.composeStart ? Math.round(performance.now() - st.composeStart) : null,
    tab_presses: st.tabCount,
    accepted: st.accepted.map(a => ({ ...a, intact: text.includes(a.rewrite) })),
    edited_after_accept: st.accepted.some(a => !text.includes(a.rewrite)),
    ignored_flags: flagged.map(pub),
    dismissed: st.dismissedText !== null && st.dismissedText.trim() === text
  });
  addMsg("user", text);
  st.history.push({ role: "user", content: text });
  Object.assign(st, { text: "", spans: null, decorated: false, pendingTab: false, dismissedText: null, suppressText: null, composeStart: 0, tabCount: 0, accepted: [] });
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
  st.busy = false; $("send").disabled = false; ed.focus();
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
      const tag = m[0].startsWith("**") ? "strong" : "em", e = document.createElement(tag);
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
  if (e.key === "Tab" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
    if (!st.text.trim()) return;                      // empty box: Tab behaves normally
    e.preventDefault(); st.tabCount++;
    if (st.decorated && st.spans && st.spans.length) { logEvent("tab", { state: "ghost_shown" }); accept("tab"); return; }
    if (st.text === st.suppressText) { logEvent("tab", { state: "already_reframed" }); toast("Already reframed."); return; }
    if (st.spans && !st.spans.length && !st.pending) { logEvent("tab", { state: "nothing_flagged" }); toast("Nothing to reframe here."); return; }
    // No result yet: always wait for the reframe instead of falling back to a template.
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
  // Any other key: remove the ghost preview first, then let the key do its normal job.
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

// ---------- Toolbar, settings, data ----------
let toastTimer = 0;
function toast(msg) { const el = $("toast"); el.textContent = msg; el.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 2200); }
const fields = ["apiKey", "mode", "chatModel", "judgeProvider", "judgeModel", "ollamaModel", "ollamaUrl", "pid"];
const showJudge = () => { $("claudeJudge").hidden = $("judgeProvider").value === "ollama"; $("ollamaJudge").hidden = $("judgeProvider").value !== "ollama"; };
$("judgeProvider").addEventListener("change", showJudge);
function openSettings() { for (const f of fields) $(f).value = cfg[f] || ""; showJudge(); $("settings").showModal(); }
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
function openData() {
  const sends = log.filter(e => e.type === "send"), accepts = log.filter(e => e.type === "accept");
  const shown = log.filter(e => e.type === "ghost_shown");
  $("dataSummary").textContent = `${log.length} events · ${sends.length} messages sent · ${shown.length} reframes shown · ${accepts.length} accepted with Tab. Stored only in this browser.`;
  $("logPreview").textContent = JSON.stringify(log.slice(-15), null, 2);
  $("data").showModal();
}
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
}
