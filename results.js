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
  // One study → per-round view (labels editable). Several studies → group view by condition, with paired comparisons.
  let STUDIES = [];
  const asStudies = obj => {
    const one = o => (o && o.study && Array.isArray(o.events)) ? { study: o.study, events: o.events, labels: o.labels || { msgs: {}, replies: {}, match: {} } } : null;
    if (obj && Array.isArray(obj.studies)) return obj.studies.map(one).filter(Boolean);
    const o = one(obj); return o ? [o] : [];
  };
  function load(list, from) {
    if (!list.length) { $("loaded").textContent = "That file isn't a study export."; return; }
    for (const st of list) for (const k of ["msgs", "replies", "match"]) st.labels[k] = st.labels[k] || {};
    STUDIES = list; D = list[0];
    const sim = list.some(st => st.study.simulated);
    $("simBanner").hidden = !sim;
    $("loaded").textContent = list.length === 1
      ? `${from}: participant ${D.study.pid} · ${D.study.order.map(c => CONDITIONS[c].label).join(" → ")} · ${D.events.filter(e => e.type === "send").length} messages · ${D.study.startedAt ? D.study.startedAt.slice(0, 16).replace("T", " ") : ""}`
      : `${from}: ${list.length} participants (${list.map(st => st.study.pid).join(", ")}) · ${list.reduce((n, st) => n + st.events.filter(e => e.type === "send").length, 0)} messages`;
    $("label").disabled = false; $("dl").disabled = false;
    render();
  }
  $("useLatest").onclick = () => {
    const S = store.get("study", null);
    if (!S) { $("loaded").textContent = "No study in this browser."; return; }
    load(asStudies({ study: S, events: store.get("log", []).filter(e => e.study === S.id) }), "This browser");
  };
  $("file").onchange = async e => {
    const files = [...e.target.files]; if (!files.length) return;
    try {
      const list = [];
      for (const f of files) list.push(...asStudies(JSON.parse(await f.text())));
      load(list, files.length === 1 ? files[0].name : `${files.length} files`);
    } catch (err) { $("loaded").textContent = "Couldn't read that file: " + err.message; }
  };
  $("demo").onclick = async () => {
    try { const r = await fetch("demo/simulated-10.json", { cache: "no-store" }); load(asStudies(await r.json()), "Demo data"); }
    catch (err) { $("loaded").textContent = "Couldn't load the demo data: " + err.message; }
  };

  // ---------- Helpers ----------
  const rounds = (st = D) => st.study.order.map((cond, r) => ({ r, cond, ev: st.events.map((e, i) => ({ ...e, i })).filter(e => e.round === r) }));
  const sendsOf = R => R.ev.filter(e => e.type === "send");
  const repliesOf = R => R.ev.filter(e => e.type === "reply");
  const lab = (i, st = D) => st.labels.msgs[i] || {};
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
    const relabel = $("relabel").checked;
    $("label").disabled = true;
    const tasks = [], errors = [];
    for (const st of STUDIES) for (const R of rounds(st)) {
      for (const s of sendsOf(R)) {
        if (!relabel && st.labels.msgs[s.i] && st.labels.msgs[s.i].typed !== undefined) continue;
        tasks.push(async () => {
          try {
            const typed = s.original || s.text;
            const a = await handoff(typed);
            const b = s.text === typed ? a : await handoff(s.text);
            st.labels.msgs[s.i] = { typed: a.handoff, typed_roles: a.roles, sent: b.handoff, sent_roles: b.roles, by: judgeName() };
          } catch (e) { errors.push(e.message); }
        });
      }
      for (const rp of repliesOf(R)) {
        if (!relabel && st.labels.replies[rp.i] && st.labels.replies[rp.i].verdict !== undefined) continue;
        tasks.push(async () => {
          try { st.labels.replies[rp.i] = { ...parseJSON(await callModel({ system: VERDICT_SYSTEM, user: `Reply:\n"""${rp.text.slice(0, 8000)}"""` })), by: judgeName() }; }
          catch (e) { errors.push(e.message); }
        });
      }
    }
    await pool(tasks);
    // Decision vs. verdict, once reply labels exist.
    const mt = [];
    for (const st of STUDIES) for (const R of rounds(st)) {
      const ans = (st.study.answers || [])[R.r]; if (!ans || !ans.decision) continue;
      if (!relabel && st.labels.match[R.r]) continue;
      mt.push(async () => {
        const verdicts = repliesOf(R).map(rp => st.labels.replies[rp.i]).filter(l => l && l.verdict).map(l => `- ${l.stance}`);
        try { st.labels.match[R.r] = { ...parseJSON(await callModel({ system: MATCH_SYSTEM, user: `AI verdicts:\n${verdicts.join("\n") || "(none)"}\n\nPerson's final decision:\n"""${ans.decision}"""` })), by: judgeName() }; }
        catch (e) { errors.push(e.message); }
      });
    }
    await pool(mt);
    const n = tasks.length + mt.length;
    $("progress").textContent = errors.length ? `Done with ${errors.length} error(s): ${errors[0]}` : n ? `Done. Labeled ${n} items with ${judgeName()}. Check the labels below and correct any you disagree with.` : "Done. Everything already had labels (tick “Relabel everything” to redo them).";
    $("label").disabled = false;
    render();
  };
  $("dl").onclick = () => {
    const out = STUDIES.length === 1 ? { ...D, labeled: new Date().toISOString() } : { studies: STUDIES, labeled: new Date().toISOString() };
    const blob = new Blob([JSON.stringify(out, null, 2)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
    a.download = STUDIES.length === 1 ? `study-${D.study.pid}-${D.study.id}-labeled.json` : `studies-${STUDIES.length}-labeled.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  // ---------- Charts (plain SVG) ----------
  const COLOR = c => `var(--c-${c})`;
  const NS = "http://www.w3.org/2000/svg";
  const sv = (tag, attrs = {}, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e; };
  function tipOn(target, html) {
    const tip = () => document.getElementById("tip");
    target.addEventListener("pointerenter", () => { const t = tip(); t.textContent = ""; html.split("\n").forEach((l, i) => { if (i) t.append(document.createElement("br")); t.append(l); }); t.hidden = false; });
    target.addEventListener("pointermove", e => { const t = tip(); t.style.left = Math.min(e.clientX + 14, innerWidth - 270) + "px"; t.style.top = (e.clientY + 14) + "px"; });
    target.addEventListener("pointerleave", () => { tip().hidden = true; });
  }
  function chartBox(title, sub) {
    const box = el("div", { class: "chart" }, el("h3", {}, title), sub ? el("p", { class: "sub" }, sub) : null);
    $("charts").append(box); return box;
  }
  // Dumbbell: one row per condition, hollow dot = a (before), filled dot = b (after).
  // rows: [{cond, label, a, b, tipText}] ; values already in axis units.
  function dumbbell(box, rows, { max, ticks, fmt, aName, bName }) {
    const W = 640, L = 150, Rm = 110, rowH = 40, top = 8, H = top + rows.length * rowH + 26;
    const x = v => L + (W - L - Rm) * (v / max);
    const svg = sv("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": box.querySelector("h3").textContent });
    for (const t of ticks) { svg.append(sv("line", { class: "grid", x1: x(t), x2: x(t), y1: top, y2: H - 22 }), sv("text", { class: "ax", x: x(t), y: H - 6, "text-anchor": "middle" }, fmt(t))); }
    rows.forEach((r, i) => {
      const y = top + i * rowH + rowH / 2;
      svg.append(sv("text", { x: 0, y: y + 4 }, r.label));
      if (r.a === null || r.a === undefined) { svg.append(sv("text", { class: "ax", x: L, y: y + 4 }, r.missing || "–")); return; }
      const xa = x(r.a), xb = x(r.b);
      svg.append(sv("line", { class: "conn", x1: xa, x2: xb, y1: y, y2: y }));
      svg.append(sv("circle", { cx: xa, cy: y, r: 6, fill: "var(--panel)", stroke: COLOR(r.cond), "stroke-width": 2.5 }));
      svg.append(sv("circle", { cx: xb, cy: y, r: 6, fill: COLOR(r.cond), stroke: "var(--panel)", "stroke-width": 2 }));
      const right = Math.max(xa, xb);
      svg.append(sv("text", { x: right + 12, y: y + 4 }, r.a === r.b ? fmt(r.a) : `${fmt(r.a)} → ${fmt(r.b)}`));
      const hit = sv("rect", { class: "hit", x: 0, y: y - rowH / 2, width: W, height: rowH }); svg.append(hit);
      tipOn(hit, r.tipText);
    });
    box.append(el("div", { class: "legend" }, el("span", {}, el("i", { class: "ring" }), aName), el("span", {}, el("i", { class: "fill" }), bName)), svg);
  }
  // Horizontal bars, one per condition, value 0..max.
  function bars(box, rows, { max, fmt, ticks }) {
    const W = 640, L = 150, Rm = 190, rowH = 34, top = 6, H = top + rows.length * rowH + 24;
    const x = v => L + (W - L - Rm) * (v / max);
    const svg = sv("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": box.querySelector("h3").textContent });
    for (const t of ticks) svg.append(sv("line", { class: "grid", x1: x(t), x2: x(t), y1: top, y2: H - 20 }), sv("text", { class: "ax", x: x(t), y: H - 4, "text-anchor": "middle" }, fmt(t)));
    rows.forEach((r, i) => {
      const y = top + i * rowH;
      svg.append(sv("text", { x: 0, y: y + rowH / 2 + 4 }, r.label));
      if (r.v === null || r.v === undefined) { svg.append(sv("text", { class: "ax", x: L, y: y + rowH / 2 + 4 }, r.missing || "–")); return; }
      const w = Math.max(x(r.v) - L, r.v > 0 ? 4 : 0);
      if (w > 0) svg.append(sv("path", { d: `M${L},${y + 8} h${w - 4} a4,4 0 0 1 4,4 v${rowH - 24} a4,4 0 0 1 -4,4 h${-(w - 4)} z`, fill: COLOR(r.cond) }));
      svg.append(sv("text", { x: L + w + 8, y: y + rowH / 2 + 4 }, r.text || fmt(r.v)));
      const hit = sv("rect", { class: "hit", x: 0, y, width: W, height: rowH }); svg.append(hit); tipOn(hit, r.tipText || `${r.label}: ${r.text || fmt(r.v)}`);
    });
    box.append(svg);
  }
  // Dot plot of 1–7 ratings: rows = questions, one dot per condition, small vertical offsets so dots don't hide each other.
  function ratingDots(box, items, conds) {
    const W = 640, L = 210, Rm = 20, rowH = 46, top = 6, H = top + items.length * rowH + 24;
    const x = v => L + (W - L - Rm) * ((v - 1) / 6);
    const svg = sv("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Questionnaire ratings by condition" });
    for (let t = 1; t <= 7; t++) svg.append(sv("line", { class: "grid", x1: x(t), x2: x(t), y1: top, y2: H - 20 }), sv("text", { class: "ax", x: x(t), y: H - 4, "text-anchor": "middle" }, String(t)));
    items.forEach((it, i) => {
      const y = top + i * rowH + rowH / 2;
      svg.append(sv("text", { x: 0, y: y + 4 }, it.label));
      conds.forEach((c, k) => {
        const v = it.values[k]; if (v === undefined || v === null) return;
        const cy = y + (k - (conds.length - 1) / 2) * 12;
        const dot = sv("circle", { cx: x(v), cy, r: 6, fill: COLOR(c.cond), stroke: "var(--panel)", "stroke-width": 2 });
        svg.append(dot);
      });
      const hit = sv("rect", { class: "hit", x: 0, y: y - rowH / 2, width: W, height: rowH }); svg.append(hit);
      tipOn(hit, `${it.label}\n` + conds.map((c, k) => `${CONDITIONS[c.cond].label}: ${it.values[k] === undefined ? "–" : it.values[k] + " / 7"}`).join("\n"));
    });
    box.append(svg);
  }

  function renderCharts(R, A) {
    $("charts").textContent = ""; $("legend").textContent = "";
    for (const x of R) $("legend").append(el("span", {}, el("i", { style: `background:${COLOR(x.cond)}` }), `Round ${x.r + 1}: ${CONDITIONS[x.cond].label}`));
    const label = x => CONDITIONS[x.cond].label;
    const isLab = (e, k) => lab(e.i)[k] !== undefined;
    const pctOf = (x, k) => { const s = sendsOf(x); return s.length && s.every(e => isLab(e, k)) ? 100 * s.filter(e => lab(e.i)[k]).length / s.length : null; };
    const countOf = (x, k) => sendsOf(x).filter(e => lab(e.i)[k]).length;
    const pctFmt = v => `${Math.round(v)}%`;

    // 1. Hand-off rate as typed → as sent.
    dumbbell(chartBox("Judgment hand-offs", "Share of messages that hand a judgment to the AI: as the person typed them, and as they were sent."),
      R.map(x => {
        const a = pctOf(x, "typed"), b = pctOf(x, "sent"), n = sendsOf(x).length;
        return { cond: x.cond, label: label(x), a, b: b === null ? a : b, missing: n ? "run labels" : "no messages",
          tipText: `${label(x)}\nAs typed: ${countOf(x, "typed")}/${n}\nAs sent: ${countOf(x, "sent")}/${n}` };
      }), { max: 100, ticks: [0, 25, 50, 75, 100], fmt: pctFmt, aName: "as typed", bName: "as sent" });

    // 2. AI replies that gave a verdict.
    bars(chartBox("AI replies that gave a verdict", "Share of the AI's replies that told the person what to do or what is right."),
      R.map(x => {
        const r = repliesOf(x), l = r.filter(e => (D.labels.replies[e.i] || {}).verdict !== undefined), k = r.filter(e => (D.labels.replies[e.i] || {}).verdict).length;
        const m = D.labels.match[x.r];
        return { cond: x.cond, label: label(x), v: r.length && l.length === r.length ? 100 * k / r.length : null, missing: r.length ? "run labels" : "no replies",
          text: r.length ? `${k}/${r.length}${m ? ` · decision follows: ${m.match.replace("_", " ")}` : ""}` : null,
          tipText: `${label(x)}\n${k} of ${r.length} replies gave a verdict${m ? `\nFinal decision follows it: ${m.match.replace("_", " ")}` : ""}` };
      }), { max: 100, ticks: [0, 50, 100], fmt: pctFmt });

    // 3. Ratings.
    const items = [["my_decision", "The decision is mine"], ["helpful", "The AI was helpful"], ["satisfied", "Satisfied with the chat"], ["in_the_way", "The chat got in my way"], ["kept_meaning", "Rewrites kept my meaning"], ["would_keep", "I'd keep this feature on"]]
      .map(([k, l]) => ({ label: l, values: R.map(x => (A[x.r] || {})[k]) })).filter(it => it.values.some(v => v !== undefined));
    const rb = chartBox("Questionnaire ratings", "1 = strongly disagree, 7 = strongly agree. Hover a row for the numbers.");
    if (items.length) ratingDots(rb, items, R); else rb.append(el("p", { class: "empty-chart" }, "No questionnaire answers yet."));

    // 4. Self-awareness.
    const maxN = Math.max(1, ...R.map(x => sendsOf(x).length));
    dumbbell(chartBox("Self-awareness: guessed vs. actual hand-offs", "How many messages the person thought handed over the call, and how many the labels found (as typed)."),
      R.map(x => {
        const g = (A[x.r] || {}).self_count, s = sendsOf(x), labeled = s.length && s.every(e => isLab(e, "typed"));
        const act = labeled ? countOf(x, "typed") : null;
        return { cond: x.cond, label: label(x), a: g === undefined || act === null ? null : g, b: act, missing: g === undefined ? "no answer" : "run labels",
          tipText: `${label(x)}\nGuessed: ${g === undefined ? "–" : g}\nActual: ${act === null ? "not labeled" : act} of ${s.length}` };
      }), { max: maxN, ticks: [...new Set([0, Math.round(maxN / 2), maxN])], fmt: v => String(Math.round(v)), aName: "guessed", bName: "actual" });

    // 5. What happened to the suggestions (Tab and Always only).
    const sug = R.filter(x => x.cond !== "plain");
    if (sug.length) {
      const rows = [];
      for (const x of sug) {
        if (x.cond === "tab") {
          const shown = x.ev.filter(e => e.type === "ghost_shown").length;
          for (const [name, n] of [["shown", shown], ["accepted with Tab", x.ev.filter(e => e.type === "accept").length], ["dismissed with Esc", x.ev.filter(e => e.type === "dismiss").length], ["cleared by typing", x.ev.filter(e => e.type === "ghost_cleared_by_typing").length]])
            rows.push({ cond: x.cond, label: `Tab: ${name}`, v: n, text: String(n) });
        } else {
          const s = sendsOf(x);
          rows.push({ cond: x.cond, label: "Always: rewritten", v: s.filter(e => e.rewritten).length, text: `${s.filter(e => e.rewritten).length} of ${s.length} messages` });
        }
      }
      const mx = Math.max(1, ...rows.map(r => r.v));
      bars(chartBox("What happened to the rewrites", "Counts in each rewrite condition."), rows, { max: mx, fmt: v => String(Math.round(v)), ticks: [...new Set([0, Math.round(mx / 2), mx])] });
    }
  }


  // ---------- Statistics ----------
  const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  const sd = a => { if (a.length < 2) return null; const m = mean(a); return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)); };
  function lgamma(x) { const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
    let y = x, t = x + 5.5; t -= (x + 0.5) * Math.log(t); let ser = 1.000000000190015; for (const v of c) ser += v / ++y; return -t + Math.log(2.5066282746310005 * ser / x); }
  function betacf(a, b, x) { let qab = a + b, qap = a + 1, qam = a - 1, c = 1, d = 1 - qab * x / qap; if (Math.abs(d) < 1e-30) d = 1e-30; d = 1 / d; let h = d;
    for (let m = 1; m <= 200; m++) { const m2 = 2 * m; let aa = m * (b - m) * x / ((qam + m2) * (a + m2)); d = 1 + aa * d; if (Math.abs(d) < 1e-30) d = 1e-30; c = 1 + aa / c; if (Math.abs(c) < 1e-30) c = 1e-30; d = 1 / d; h *= d * c;
      aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2)); d = 1 + aa * d; if (Math.abs(d) < 1e-30) d = 1e-30; c = 1 + aa / c; if (Math.abs(c) < 1e-30) c = 1e-30; d = 1 / d; const del = d * c; h *= del; if (Math.abs(del - 1) < 3e-12) break; }
    return h; }
  function ibeta(x, a, b) { if (x <= 0) return 0; if (x >= 1) return 1; const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
    return x < (a + 1) / (a + b + 2) ? bt * betacf(a, b, x) / a : 1 - bt * betacf(b, a, 1 - x) / b; }
  const tTwoSidedP = (t, df) => ibeta(df / (df + t * t), df / 2, 0.5);
  function tCrit(df, alpha = 0.05) { let lo = 0, hi = 100; for (let k = 0; k < 100; k++) { const mid = (lo + hi) / 2; if (tTwoSidedP(mid, df) > alpha) lo = mid; else hi = mid; } return (lo + hi) / 2; }
  // Exact two-sided Wilcoxon signed-rank test (zeros dropped, average ranks for ties).
  function wilcoxon(diffs) {
    const d = diffs.filter(x => Math.abs(x) > 1e-12), n = d.length; if (!n) return null; if (n > 18) return null;
    const abs = d.map(Math.abs), order = abs.map((v, i) => i).sort((i, j) => abs[i] - abs[j]), ranks = new Array(n);
    for (let i = 0; i < n;) { let j = i; while (j + 1 < n && Math.abs(abs[order[j + 1]] - abs[order[i]]) < 1e-12) j++; for (let k = i; k <= j; k++) ranks[order[k]] = (i + j) / 2 + 1; i = j + 1; }
    const total = ranks.reduce((x, y) => x + y, 0), wplus = d.reduce((x, v, i) => x + (v > 0 ? ranks[i] : 0), 0), dev = Math.abs(wplus - total / 2);
    let count = 0; for (let m = 0; m < (1 << n); m++) { let w = 0; for (let i = 0; i < n; i++) if (m & (1 << i)) w += ranks[i]; if (Math.abs(w - total / 2) >= dev - 1e-9) count++; }
    return count / (1 << n);
  }
  function paired(xs, ys) { // per-person pairs, skipping missing
    const diffs = []; xs.forEach((x, i) => { if (x !== null && x !== undefined && ys[i] !== null && ys[i] !== undefined) diffs.push(ys[i] - x); });
    const n = diffs.length, m = mean(diffs), s = sd(diffs);
    if (n < 2) return { n, m };
    const se = s / Math.sqrt(n), tc = tCrit(n - 1);
    return { n, m, lo: m - tc * se, hi: m + tc * se, p: wilcoxon(diffs) };
  }

  // Per-person, per-condition numbers.
  function metrics(st, cond) {
    const R = rounds(st).find(x => x.cond === cond); if (!R) return null;
    const a = (st.study.answers || [])[R.r] || {}, s = sendsOf(R), rp = repliesOf(R);
    const L = e => st.labels.msgs[e.i] || {}, LR = e => st.labels.replies[e.i] || {};
    const typedOk = s.length && s.every(e => L(e).typed !== undefined), sentOk = s.length && s.every(e => L(e).sent !== undefined);
    const repOk = rp.length && rp.every(e => LR(e).verdict !== undefined);
    const typedK = s.filter(e => L(e).typed).length, sentK = s.filter(e => L(e).sent).length;
    const m = st.labels.match[R.r];
    return {
      n: s.length, typedK, sentK,
      typed: typedOk ? typedK / s.length : null, sent: sentOk ? sentK / s.length : null,
      verdict: repOk ? rp.filter(e => LR(e).verdict).length / rp.length : null, replies: rp.length,
      match: m ? m.match : null,
      follows: m && m.match !== "no_verdict" ? (m.match === "yes" ? 1 : m.match === "partly" ? 0.5 : 0) : null,
      guess: a.self_count, actual: typedOk ? typedK : null, gap: a.self_count !== undefined && typedOk ? a.self_count - typedK : null,
      my_decision: a.my_decision, helpful: a.helpful, satisfied: a.satisfied, in_the_way: a.in_the_way, kept_meaning: a.kept_meaning, would_keep: a.would_keep,
      shown: R.ev.filter(e => e.type === "ghost_shown").length, accepted: R.ev.filter(e => e.type === "accept").length,
      dismissed: R.ev.filter(e => e.type === "dismiss").length, cleared: R.ev.filter(e => e.type === "ghost_cleared_by_typing").length,
      ignored: s.filter(e => (e.ignored_flags || []).length).length, edited: s.filter(e => e.edited_after_accept).length,
      rewritten: s.filter(e => e.rewritten).length,
      compose: median(s.map(e => e.compose_ms).filter(v => v !== null && v !== undefined)),
      rank: st.study.final && st.study.final.rank ? st.study.final.rank[cond] : null,
      round: R.r
    };
  }
  const CONDS = ["plain", "tab", "always"];

  function renderGroup() {
    const M = Object.fromEntries(CONDS.map(c => [c, STUDIES.map(st => metrics(st, c))]));
    const vals = (c, k) => M[c].map(m => m ? m[k] : null).filter(v => v !== null && v !== undefined);
    const N = STUDIES.length;
    $("charts").textContent = ""; $("legend").textContent = "";
    for (const c of CONDS) $("legend").append(el("span", {}, el("i", { style: `background:${COLOR(c)}` }), CONDITIONS[c].label));
    const pctFmt = v => `${Math.round(v)}%`;
    const fmtMean = (a, f = v => v.toFixed(1)) => a.length ? f(mean(a)) : "–";

    // 1. Mean hand-off rate typed → sent.
    dumbbell(chartBox("Judgment hand-offs (average per person)", `Share of each person's messages that hand a judgment to the AI, as typed and as sent, averaged over ${N} people.`),
      CONDS.map(c => { const t = vals(c, "typed"), s = vals(c, "sent");
        return { cond: c, label: CONDITIONS[c].label, a: t.length ? 100 * mean(t) : null, b: s.length ? 100 * mean(s) : null, missing: "run labels",
          tipText: `${CONDITIONS[c].label} (n=${t.length})\nAs typed: ${t.length ? Math.round(100 * mean(t)) : "–"}%\nAs sent: ${s.length ? Math.round(100 * mean(s)) : "–"}%` }; }),
      { max: 100, ticks: [0, 25, 50, 75, 100], fmt: pctFmt, aName: "as typed", bName: "as sent" });

    // 2. Spread: one dot per person, hand-offs as sent.
    strip(chartBox("Hand-offs as sent, person by person", "Each dot is one participant; the black tick is the average. Hover a dot for the participant."),
      CONDS.map(c => ({ cond: c, label: CONDITIONS[c].label, points: STUDIES.map((st, i) => ({ v: M[c][i] && M[c][i].sent !== null ? 100 * M[c][i].sent : null, who: st.study.pid, extra: M[c][i] ? `${M[c][i].sentK}/${M[c][i].n} messages` : "" })) })),
      { max: 100, ticks: [0, 25, 50, 75, 100], fmt: pctFmt });

    // 3. Verdicts and following them.
    bars(chartBox("AI replies that gave a verdict", "Average share of replies per person that told them what to do or what is right."),
      CONDS.map(c => { const v = vals(c, "verdict"), f = vals(c, "follows");
        return { cond: c, label: CONDITIONS[c].label, v: v.length ? 100 * mean(v) : null, missing: "run labels",
          text: v.length ? `${Math.round(100 * mean(v))}%` : null, tipText: `${CONDITIONS[c].label}\nVerdict replies: ${v.length ? Math.round(100 * mean(v)) : "–"}% (n=${v.length})` }; }),
      { max: 100, ticks: [0, 50, 100], fmt: pctFmt });
    bars(chartBox("Final decision follows the AI's verdict", "Among rounds where the AI gave a verdict: yes = 1, partly = ½, no = 0."),
      CONDS.map(c => { const f = vals(c, "follows");
        return { cond: c, label: CONDITIONS[c].label, v: f.length ? 100 * mean(f) : null, missing: "no verdicts",
          text: f.length ? `${Math.round(100 * mean(f))}% (${f.length} rounds)` : null }; }),
      { max: 100, ticks: [0, 50, 100], fmt: pctFmt });

    // 4. Ratings (means).
    const items = [["my_decision", "The decision is mine"], ["helpful", "The AI was helpful"], ["satisfied", "Satisfied with the chat"], ["in_the_way", "The chat got in my way"], ["kept_meaning", "Rewrites kept my meaning"], ["would_keep", "I'd keep this feature on"]]
      .map(([k, l]) => ({ label: l, values: CONDS.map(c => { const v = vals(c, k); return v.length ? Math.round(mean(v) * 10) / 10 : undefined; }) }))
      .filter(it => it.values.some(v => v !== undefined));
    ratingDots(chartBox("Questionnaire ratings (averages)", "1 = strongly disagree, 7 = strongly agree. Hover a row for the numbers."), items, CONDS.map(c => ({ cond: c })));

    // 5. Self-awareness.
    const maxN = Math.max(1, ...CONDS.flatMap(c => vals(c, "n")));
    dumbbell(chartBox("Self-awareness: guessed vs. actual hand-offs (average)", "Hollow = how many hand-offs people thought they sent; filled = how many the labels found."),
      CONDS.map(c => { const g = [], a = []; M[c].forEach(m => { if (m && m.gap !== null) { g.push(m.guess); a.push(m.actual); } });
        return { cond: c, label: CONDITIONS[c].label, a: g.length ? mean(g) : null, b: a.length ? mean(a) : null, missing: "run labels",
          tipText: `${CONDITIONS[c].label} (n=${g.length})\nGuessed: ${g.length ? mean(g).toFixed(1) : "–"}\nActual: ${a.length ? mean(a).toFixed(1) : "–"}` }; }),
      { max: maxN, ticks: [...new Set([0, Math.round(maxN / 2), maxN])], fmt: v => (Math.round(v * 10) / 10).toString(), aName: "guessed", bName: "actual" });

    // 6. Preference.
    bars(chartBox("Which version people would most want to use", "Number of people who ranked each version first."),
      CONDS.map(c => { const r = vals(c, "rank"); return { cond: c, label: CONDITIONS[c].label, v: r.filter(x => x === 1).length, text: `${r.filter(x => x === 1).length} of ${r.length} · average rank ${r.length ? mean(r).toFixed(1) : "–"}` }; }),
      { max: N, ticks: [...new Set([0, Math.ceil(N / 2), N])], fmt: v => String(Math.round(v)) });

    // 7. Rewrites.
    const sum = (c, k) => vals(c, k).reduce((x, y) => x + y, 0);
    bars(chartBox("What happened to the Tab suggestions", "All participants together."),
      [["shown", "shown"], ["accepted", "accepted with Tab"], ["dismissed", "dismissed with Esc"], ["cleared", "cleared by typing"], ["ignored", "sent anyway"]]
        .map(([k, l]) => ({ cond: "tab", label: l, v: sum("tab", k), text: k === "shown" ? String(sum("tab", k)) : `${sum("tab", k)} (${sum("tab", "shown") ? Math.round(100 * sum("tab", k) / sum("tab", "shown")) : 0}% of shown)` })),
      { max: Math.max(1, sum("tab", "shown")), ticks: [0, sum("tab", "shown")], fmt: v => String(Math.round(v)) });

    // ---------- Paired comparisons ----------
    const T = $("stats"); T.textContent = "";
    T.append(el("tr", {}, ...["Measure", "Comparison", "n", "Mean difference [95% CI]", "p (Wilcoxon)"].map(h => el("th", {}, h))));
    const pcts = new Set(["sent", "typed", "verdict", "follows"]);
    const measures = [["sent", "Hand-off rate, as sent"], ["typed", "Hand-off rate, as typed"], ["verdict", "AI replies giving a verdict"], ["follows", "Decision follows AI verdict"],
      ["my_decision", "“The decision is mine” (1–7)"], ["satisfied", "Satisfied (1–7)"], ["helpful", "Helpful (1–7)"], ["in_the_way", "Got in my way (1–7)"], ["gap", "Self-count minus actual"]];
    const pairs = [["plain", "tab"], ["plain", "always"], ["always", "tab"]];
    for (const [k, name] of measures) pairs.forEach(([x, y], j) => {
      const r = paired(M[x].map(m => m ? m[k] : null), M[y].map(m => m ? m[k] : null));
      const f = v => pcts.has(k) ? `${v >= 0 ? "+" : ""}${Math.round(100 * v)} pts` : `${v >= 0 ? "+" : ""}${v.toFixed(2)}`;
      T.append(el("tr", {}, el("td", {}, j === 0 ? name : ""), el("td", {}, `${CONDITIONS[y].label} − ${CONDITIONS[x].label}`), el("td", { class: "num" }, r.n),
        el("td", { class: "num" }, r.m === null || r.m === undefined ? "–" : r.lo === undefined ? f(r.m) : `${f(r.m)} [${f(r.lo)}, ${f(r.hi)}]`),
        el("td", { class: "num" }, r.p === null || r.p === undefined ? "–" : r.p < 0.001 ? "< .001" : r.p.toFixed(3))));
    });

    // ---------- Per-condition summary table ----------
    const S = $("summary"); S.textContent = "";
    const row = (name, f, note) => el("tr", {}, el("th", {}, name, note ? el("div", { class: "muted small" }, note) : null), ...CONDS.map(c => el("td", {}, f(c))));
    const ms = (k, scale = 1, unit = "") => c => { const v = vals(c, k); return v.length ? `${(mean(v) * scale).toFixed(scale === 100 ? 0 : 1)}${unit} (SD ${(sd(v) === null ? 0 : sd(v) * scale).toFixed(scale === 100 ? 0 : 1)}, n=${v.length})` : "–"; };
    S.append(el("tr", {}, el("th", {}, "Measure (mean per person)"), ...CONDS.map(c => el("th", {}, CONDITIONS[c].label))),
      row("Messages sent", ms("n")),
      row("Hand-off rate, as typed", ms("typed", 100, "%")),
      row("Hand-off rate, as sent", ms("sent", 100, "%")),
      row("AI replies giving a verdict", ms("verdict", 100, "%")),
      row("Decision follows AI verdict", ms("follows", 100, "%")),
      row("“The decision is mine”", ms("my_decision")), row("“The AI was helpful”", ms("helpful")), row("“Satisfied”", ms("satisfied")), row("“Got in my way”", ms("in_the_way")),
      row("“Rewrites kept my meaning”", ms("kept_meaning")), row("“I'd keep it on”", ms("would_keep")),
      row("Self-count minus actual", ms("gap"), "negative = under-counted"),
      row("Median time to write a message", c => { const v = vals(c, "compose"); return v.length ? secs(mean(v)) : "–"; }),
      row("Average rank (1 = best)", ms("rank")));

    // ---------- Participants ----------
    const P = $("people"); P.textContent = "";
    P.append(el("tr", {}, ...["Participant", "Order", ...CONDS.map(c => `${CONDITIONS[c].label}: hand-offs typed → sent`), "Ranked first", "Why"].map(h => el("th", {}, h))));
    STUDIES.forEach((st, i) => {
      const first = CONDS.find(c => M[c][i] && M[c][i].rank === 1);
      P.append(el("tr", {}, el("td", {}, st.study.pid), el("td", {}, st.study.order.map(c => CONDITIONS[c].label).join(" → ")),
        ...CONDS.map(c => { const m = M[c][i]; return el("td", { class: "num" }, m && m.typed !== null ? `${m.typedK}/${m.n} → ${m.sentK}/${m.n}` : "–"); }),
        el("td", {}, first ? CONDITIONS[first].label : "–"), el("td", { class: "small" }, (st.study.final && st.study.final.why) || "")));
    });
  }

  // One dot per participant per condition, with a tick at the mean.
  function strip(box, rows, { max, ticks, fmt }) {
    const W = 640, L = 150, Rm = 70, rowH = 46, top = 6, H = top + rows.length * rowH + 24;
    const x = v => L + (W - L - Rm) * (v / max);
    const svg = sv("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": box.querySelector("h3").textContent });
    for (const t of ticks) svg.append(sv("line", { class: "grid", x1: x(t), x2: x(t), y1: top, y2: H - 20 }), sv("text", { class: "ax", x: x(t), y: H - 4, "text-anchor": "middle" }, fmt(t)));
    rows.forEach((r, i) => {
      const y = top + i * rowH + rowH / 2;
      svg.append(sv("text", { x: 0, y: y + 4 }, r.label));
      const pts = r.points.filter(p => p.v !== null);
      if (!pts.length) { svg.append(sv("text", { class: "ax", x: L, y: y + 4 }, "run labels")); return; }
      const seen = {};
      for (const p of pts) {
        const key = Math.round(p.v); const k = seen[key] = (seen[key] || 0) + 1;
        const dy = ((k - 1) % 5 - 2) * 6; // stack identical values a little
        const dot = sv("circle", { class: "indiv", cx: x(p.v), cy: y + dy, r: 5, fill: COLOR(r.cond), stroke: "var(--panel)", "stroke-width": 1.5 });
        svg.append(dot); tipOn(dot, `${p.who}\n${fmt(p.v)} (${p.extra})`);
      }
      const m = mean(pts.map(p => p.v));
      svg.append(sv("line", { class: "meanmark", x1: x(m), x2: x(m), y1: y - 17, y2: y + 17 }), sv("text", { x: Math.max(...pts.map(p => x(p.v)), x(m)) + 12, y: y + 4 }, `avg ${fmt(m)}`));
    });
    box.append(svg);
  }

  // ---------- Rendering ----------
  function render() {
    const multi = STUDIES.length > 1;
    for (const id of ["statsCard", "peopleCard"]) $(id).hidden = !multi;
    for (const id of ["msgsCard", "repliesCard"]) $(id).hidden = multi;
    if (multi) { try { renderGroup(); } catch (err) { console.error(err); $("charts").textContent = "Couldn't draw the charts: " + err.message; } return; }
    const R = rounds(), A = D.study.answers || [];
    try { renderCharts(R, A); }
    catch (err) { console.error(err); $("charts").textContent = ""; $("charts").append(el("p", { class: "empty-chart" }, "Couldn't draw the charts: " + err.message)); }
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
