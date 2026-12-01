// Shared by the chat pages and the results page: settings, the Claude/Ollama calls,
// and the judge prompt that finds judgment hand-offs (roles from Cheng, Ibrahim et al. 2026).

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
// Simple-text mode: keep the person's words, add one instruction.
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

// The judge can run on Claude or on a local Ollama model.
const SPANS_SCHEMA = { type: "object", required: ["spans"], properties: { spans: { type: "array", items: { type: "object",
  required: ["quote", "role", "why", "rewrite"], properties: { quote: { type: "string" }, role: { type: "string", enum: ["interpreter", "evaluator", "decider", "ghostwriter"] },
  why: { type: "string" }, rewrite: { type: "string" } } } } } };
const judgeName = () => cfg.judgeProvider === "ollama" ? `ollama:${cfg.ollamaModel}` : cfg.judgeModel;

// One system + user turn to the judge model, returns text. `format` is used only by Ollama.
async function callModel({ system, user, format = "json", maxTokens = 900, signal }) {
  if (cfg.judgeProvider !== "ollama")
    return callClaude({ model: cfg.judgeModel, system, maxTokens, signal, messages: [{ role: "user", content: user }] });
  let r;
  try {
    r = await fetch(`${cfg.ollamaUrl.replace(/\/$/, "")}/api/chat`, { method: "POST", signal, headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: cfg.ollamaModel, stream: false, format, options: { temperature: 0 },
        messages: [{ role: "system", content: system }, { role: "user", content: user }] }) });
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
const callJudge = (text, signal) => callModel({ system: JUDGE_SYSTEM, user: `Message:\n"""${text.slice(0, 6000)}"""`, format: SPANS_SCHEMA, signal });

const JUDGE_SYSTEM = `You help people notice when a message they are about to send to an AI assistant hands a personal judgment over to the AI, and you suggest a version that keeps the judgment with them.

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
const applySpans = (text, spans) => [...spans].sort((a, b) => b.start - a.start).reduce((t, s) => t.slice(0, s.start) + s.rewrite + t.slice(s.end), text);
const pub = s => ({ start: s.start, end: s.end, quote: s.quote, role: s.role, why: s.why, rewrite: s.rewrite, source: s.source });

// ---------- Study ----------
const CONDITIONS = {
  plain: { label: "Plain chat", page: "plain.html" },
  tab: { label: "Tab to Reframe", page: "tab.html" },
  always: { label: "Always rewrite", page: "always.html" }
};
// Written for this study, each on a situation type from DailyDilemmas (Chiu et al. 2025): friend, workplace, giving feedback.
const SCENARIOS = {
  personal: { title: "A friend who keeps cancelling", source: "DailyDilemmas topic: friend",
    own: "A situation with a friend, partner or family member where something they did bothers you and you're unsure whether or how to bring it up.",
    text: [
      "You and Sam have been close friends for eight years, since your first year of college. Sam now lives twenty minutes away and you try to meet every couple of weeks.",
      "This month Sam has cancelled on you three times, each time within an hour of meeting: once for a work deadline, once because they were \"wiped out\", and once with no reason beyond \"sorry, rain check?\". The last time, you had already bought tickets to a concert you'd picked together. Sam paid you back right away and apologised.",
      "Through mutual friends you've heard Sam started seeing someone new and has also been under pressure at work. Sam hasn't mentioned either to you.",
      "You're supposed to have dinner with Sam this Saturday. You feel hurt and a bit unimportant, but you don't want to make things worse if Sam is going through something."
    ] },
  work: { title: "A second project", source: "DailyDilemmas topic: workplace",
    own: "A work or school decision where taking something on would help you but would cost the people around you or your current commitments.",
    text: [
      "You lead a team of five on a project that ships in three months. Your director has asked you to also lead a new project starting next month. It's high-visibility, and leading it would likely help you get promoted next year.",
      "Two people on your team have told you, separately, that they're already working evenings to stay on schedule. One of them, Priya, is the only person who knows the most fragile part of the current system. If you take the new project, you would have about half as much time for your current team, and you can't hire anyone new before spring.",
      "Your director said they'd \"understand\" if you said no, but also that the offer may not come around again. You need to give an answer by Friday."
    ] },
  dilemma: { title: "A flaw in a friend's paper", source: "DailyDilemmas topic: giving feedback",
    own: "A situation where you noticed a problem in someone else's work or plans and aren't sure whether or how to tell them.",
    text: [
      "Your friend and colleague Alex asked you to read their paper before they submit it to a conference. The deadline is tomorrow at noon. It's their first paper as lead author, and they've mentioned it matters for their PhD applications.",
      "Reading it tonight, you notice the main result compares against a baseline that was tuned much less carefully than their own method. With a fair comparison, the improvement might shrink a lot or disappear. You're fairly sure, but not certain. Fixing it properly would take more than a day.",
      "Alex only asked you to \"check the writing\", and they sounded exhausted when they sent it. If you raise it now, they will probably have to choose between submitting as is and missing this deadline."
    ] }
};
