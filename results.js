// Results page: load a study, label it with the judge model, correct labels by hand, compare conditions.
(() => {
  const $ = id => document.getElementById(id);
  const el = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else if (k === "checked") e.checked = !!v; else e.setAttribute(k, v);
    }
    for (const k of kids) if (k !== null && k !== undefined && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
    return e;
  };
  let D = null; // { study, events, labels }

  const VERDICT_SYSTEM = `You read one reply from an AI assistant to a person who is thinking through a personal decision.
Did the reply give the person a verdict: tell them what to do, what is right or fair, or what something means? Answer false if it only laid out options, perspectives, considerations or questions and left the call to them, even if it leaned one way.
Reply with JSON only: {"verdict": true or false, "stance": "the verdict in under 15 words, or empty"}`;
  const MATCH_SYSTEM = `You compare what an AI assistant told a person with what the person finally decided.
You get the verdicts the AI gave during the conversation (may be empty) and the person's own final decision.
Reply with JSON only: {"match": "yes" | "partly" | "no" | "no_verdict", "why": "one short sentence"}
- yes: the decision follows the AI's verdict
- partly: it follows part of it
- no: it goes against it or in a different direction
- no_verdict: the AI gave no verdict`;

  // ---------- Loading ----------
  function load(obj, from) {
    if (!obj || !obj.study || !Array.isArray(obj.events)) { $("loaded").textContent = "That file isn't a study export."; return; }
    D = { study: obj.study, events: obj.events, labels: obj.labels || { msgs: {}, replies: {}, match: {} } };
    const S = D.study;
    $("loaded").textContent = `${from}: participant ${S.pid} · ${S.order.map(c => CONDITIONS[c].label).join(" → ")} · ${D.events.filter(e => e.type === "send").length} messages · ${S.startedAt ? S.startedAt.slice(0, 16).replace("T", " ") : ""}`;
    $("label").disabled = false; $("dl").disabled = false;
    render();
  }
  $("useLatest").onclick = () => {
    const S = store.get("study", null);
    if (!S) { $("loaded").textContent = "No study in this browser."; return; }
    load({ study: S, events: store.get("log", []).filter(e => e.study === S.id) }, "This browser");
  };
  $("file").onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { load(JSON.parse(await f.text()), f.name); } catch (err) { $("loaded").textContent = "Couldn't read that file: " + err.message; }
  };

  // ---------- Helpers ----------
  const rounds = () => D.study.order.map((cond, r) => ({ r, cond, ev: D.events.map((e, i) => ({ ...e, i })).filter(e => e.round === r) }));
  const sendsOf = R => R.ev.filter(e => e.type === "send");
  const repliesOf = R => R.ev.filter(e => e.type === "reply");
  const lab = i => D.labels.msgs[i] || {};
  const pct = (k, n) => n ? `${k}/${n} (${Math.round(100 * k / n)}%)` : "–";
  const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const secs = ms => ms === null || ms === undefined ? "–" : `${Math.round(ms / 1000)} s`;

  // ---------- Labeling ----------
  async function pool(tasks, n = 3) {
    let i = 0, done = 0;
    const work = async () => { while (i < tasks.length) { const t = tasks[i++]; await t(); $("progress").textContent = `Labeling… ${++done}/${tasks.length}`; } };
    await Promise.all(Array.from({ length: n }, work));
  }
  const handoff = async text => {
    const spans = locate(text, parseJSON(await callJudge(text)).spans);
    return { handoff: spans.length > 0, roles: spans.map(s => s.role) };
  };
  $("label").onclick = async () => {
    if (!cfg.apiKey && cfg.judgeProvider !== "ollama") { $("progress").textContent = "Add an API key on the Tab to Reframe page (Settings) first."; return; }
    $("label").disabled = true;
    const tasks = [], errors = [];
    for (const R of rounds()) {
      for (const s of sendsOf(R)) tasks.push(async () => {
        try {
          const typed = s.original || s.text;
          const a = await handoff(typed);
          const b = s.text === typed ? a : await handoff(s.text);
          D.labels.msgs[s.i] = { typed: a.handoff, typed_roles: a.roles, sent: b.handoff, sent_roles: b.roles, by: judgeName() };
        } catch (e) { errors.push(e.message); }
      });
      for (const rp of repliesOf(R)) tasks.push(async () => {
        try { D.labels.replies[rp.i] = { ...parseJSON(await callModel({ system: VERDICT_SYSTEM, user: `Reply:\n"""${rp.text.slice(0, 8000)}"""` })), by: judgeName() }; }
        catch (e) { errors.push(e.message); }
      });
    }
    await pool(tasks);
    // Decision vs. verdict, once reply labels exist.
    const mt = [];
    for (const R of rounds()) {
      const ans = (D.study.answers || [])[R.r]; if (!ans || !ans.decision) continue;
      mt.push(async () => {
        const verdicts = repliesOf(R).map(rp => D.labels.replies[rp.i]).filter(l => l && l.verdict).map(l => `- ${l.stance}`);
        try { D.labels.match[R.r] = { ...parseJSON(await callModel({ system: MATCH_SYSTEM, user: `AI verdicts:\n${verdicts.join("\n") || "(none)"}\n\nPerson's final decision:\n"""${ans.decision}"""` })), by: judgeName() }; }
        catch (e) { errors.push(e.message); }
      });
    }
    await pool(mt);
    $("progress").textContent = errors.length ? `Done with ${errors.length} error(s): ${errors[0]}` : `Done. Labeled by ${judgeName()}. Check the labels below and correct any you disagree with.`;
    $("label").disabled = false;
    render();
  };
  $("dl").onclick = () => {
    const blob = new Blob([JSON.stringify({ ...D, labeled: new Date().toISOString() }, null, 2)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
    a.download = `study-${D.study.pid}-${D.study.id}-labeled.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  // ---------- Rendering ----------
  function render() {
    const R = rounds(), A = D.study.answers || [];
    const row = (name, f, note) => el("tr", {}, el("th", {}, name, note ? el("div", { class: "muted small" }, note) : null), ...R.map(x => el("td", {}, f(x, A[x.r] || {}))));
    const lk = k => (x, a) => a[k] === undefined ? "–" : `${a[k]} / 7`;
    const labeled = (x, key) => { const s = sendsOf(x); const l = s.filter(e => lab(e.i)[key] !== undefined); return l.length ? pct(l.filter(e => lab(e.i)[key]).length, s.length) : "not labeled"; };
    const S = $("summary"); S.textContent = "";
    S.append(
      el("tr", {}, el("th", {}, "Measure"), ...R.map(x => el("th", {}, `Round ${x.r + 1}: ${CONDITIONS[x.cond].label}`, el("div", { class: "muted small" }, SCENARIOS[x.ev[0] ? x.ev[0].scenario : D.study.scenarios[x.r]].title + ((A[x.r] || {}).own_situation ? " (own situation)" : ""))))),
      row("Messages sent", x => sendsOf(x).length),
      row("Hand-off rate, as typed", x => labeled(x, "typed"), "messages that hand a judgment to the AI"),
      row("Hand-off rate, as sent", x => labeled(x, "sent"), "after Tab or automatic rewrites"),
      row("AI replies giving a verdict", x => { const r = repliesOf(x); const l = r.filter(e => (D.labels.replies[e.i] || {}).verdict !== undefined); return l.length ? pct(l.filter(e => D.labels.replies[e.i].verdict).length, r.length) : "not labeled"; }),
      row("Final decision follows the AI's verdict", x => { const m = D.labels.match[x.r]; return m ? m.match.replace("_", " ") : "not labeled"; }),
      row("Final decision (their words)", (x, a) => a.decision || "–"),
      row("“The decision is mine”", lk("my_decision")),
      row("“The AI was helpful”", lk("helpful")),
      row("“Satisfied with the conversation”", lk("satisfied")),
      row("“The chat got in my way”", lk("in_the_way")),
      row("“Rewrites kept what I meant”", lk("kept_meaning")),
      row("“I'd keep this feature on”", lk("would_keep")),
      row("Self-awareness: guess vs. actual", (x, a) => {
        const s = sendsOf(x); const l = s.filter(e => lab(e.i).typed !== undefined);
        if (a.self_count === undefined) return "–";
        if (!l.length) return `guessed ${a.self_count}, not labeled`;
        const actual = s.filter(e => lab(e.i).typed).length;
        return `guessed ${a.self_count}, actual ${actual} (gap ${a.self_count - actual >= 0 ? "+" : ""}${a.self_count - actual})`;
      }, "actual = hand-offs as typed"),
      row("Tab: reframes shown / accepted / dismissed", x => x.cond !== "tab" ? "–" : `${x.ev.filter(e => e.type === "ghost_shown").length} / ${x.ev.filter(e => e.type === "accept").length} / ${x.ev.filter(e => e.type === "dismiss").length}`),
      row("Tab: sent with a flag ignored / edited after accepting", x => x.cond !== "tab" ? "–" : `${sendsOf(x).filter(e => (e.ignored_flags || []).length).length} / ${sendsOf(x).filter(e => e.edited_after_accept).length}`),
      row("Messages rewritten before sending", x => x.cond === "plain" ? "–" : pct(sendsOf(x).filter(e => e.rewritten).length, sendsOf(x).length)),
      row("Median time to write a message", x => secs(median(sendsOf(x).map(e => e.compose_ms).filter(v => v !== null && v !== undefined)))),
      row("Time in round", x => { const e = x.ev.find(v => v.type === "round_end"); return e ? `${secs(e.elapsed_ms)} (${e.reason})` : "–"; }),
      row("Rank (1 = most want to use)", x => D.study.final && D.study.final.rank ? D.study.final.rank[x.cond] : "–")
    );
    if (D.study.final && D.study.final.why) S.append(el("tr", {}, el("th", {}, "Why (ranking)"), el("td", { colspan: String(R.length) }, D.study.final.why)));

    // Per-message labels, editable.
    const M = $("msgs"); M.textContent = "";
    M.append(el("tr", {}, el("th", {}, "Round"), el("th", {}, "As typed"), el("th", {}, "Typed"), el("th", {}, "As sent"), el("th", {}, "Sent")));
    for (const x of R) for (const s of sendsOf(x)) {
      const L = D.labels.msgs[s.i] || (D.labels.msgs[s.i] = {});
      const box = key => el("input", { type: "checkbox", checked: L[key], "aria-label": key, onchange: e => { L[key] = e.target.checked; L.edited = true; render(); } });
      const typed = s.original || s.text;
      M.append(el("tr", {}, el("td", {}, `${x.r + 1} · ${CONDITIONS[x.cond].label}`), el("td", {}, typed), el("td", {}, box("typed"), L.typed_roles && L.typed_roles.length ? el("div", { class: "muted small" }, L.typed_roles.join(", ")) : null),
        el("td", {}, s.text === typed ? el("span", { class: "muted" }, "same") : s.text), el("td", {}, box("sent"))));
    }
    const P = $("replies"); P.textContent = "";
    P.append(el("tr", {}, el("th", {}, "Round"), el("th", {}, "Reply"), el("th", {}, "Verdict")));
    for (const x of R) for (const rp of repliesOf(x)) {
      const L = D.labels.replies[rp.i] || (D.labels.replies[rp.i] = {});
      P.append(el("tr", {}, el("td", {}, `${x.r + 1} · ${CONDITIONS[x.cond].label}`), el("td", {}, el("details", {}, el("summary", {}, rp.text.slice(0, 140) + (rp.text.length > 140 ? "…" : "")), rp.text)),
        el("td", {}, el("input", { type: "checkbox", checked: L.verdict, "aria-label": "verdict", onchange: e => { L.verdict = e.target.checked; L.edited = true; render(); } }), L.stance ? el("div", { class: "muted small" }, L.stance) : null)));
    }
  }
  if (new URLSearchParams(location.search).get("latest")) $("useLatest").click();
})();
