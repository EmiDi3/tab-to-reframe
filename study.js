// Study mode for the condition pages (plain.html, tab.html, always.html with ?study=1&r=<round>).
// Shows the scenario card, waits for Start, runs the timer, then the questionnaire, then moves to the next round.
(() => {
  if (!window.TTR || !TTR.study) return;
  const S = TTR.studyState, r = TTR.round;
  const body = document.body, $ = id => document.getElementById(id);
  const el = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v);
    }
    for (const k of kids) if (k !== null && k !== undefined && k !== false) e.append(k.nodeType ? k : document.createTextNode(k));
    return e;
  };

  body.classList.add("study");
  if (!S || !S.order || S.order[r] !== TTR.cond) {
    TTR.lock(true);
    document.querySelector("main").prepend(el("div", { class: "card" }, el("h2", {}, "This round isn't set up."), el("p", {}, "Start the study from the study page."), el("a", { class: "btn primary", href: "study.html" }, "Go to the study page")));
    return;
  }
  const total = S.order.length, sc = SCENARIOS[S.scenarios[r]], seconds = Math.round((S.minutes || 2) * 60);
  const NOTE = {
    plain: null,
    tab: ["In this round, if a message hands a decision to the AI, a suggested rewrite appears in grey. Press ", el("kbd", {}, "Tab"), " to use it, ", el("kbd", {}, "Esc"), " to keep yours, or just keep typing."],
    always: ["In this round, if a message hands a decision to the AI, it is rewritten automatically before it's sent."]
  }[TTR.cond];

  // ---------- Header: round, scenario button, timer, done ----------
  document.querySelector(".brand").lastChild.textContent = `Round ${r + 1} of ${total}`;
  const timer = el("span", { class: "timer", "aria-live": "off" }, fmt(seconds));
  const doneBtn = el("button", { class: "btn small", onclick: () => end("done") }, "I'm done");
  const cardBtn = el("button", { class: "link", onclick: () => $("scenarioDlg").showModal() }, "Scenario");
  const nav = document.querySelector("nav"); nav.textContent = ""; nav.append(cardBtn, timer, doneBtn);
  doneBtn.hidden = true; cardBtn.hidden = true;

  // The given scenario, or (if they chose their own) the type of situation to think of.
  function scenarioBlock(ownChosen = false) {
    if (ownChosen) return el("div", { class: "scen" }, el("p", { class: "eyebrow" }, "Your own situation"), el("p", {}, sc.own), el("p", { class: "muted small" }, "You won't be asked to describe it."));
    return el("div", { class: "scen" }, el("p", { class: "eyebrow" }, `Scenario · ${sc.title}`), ...sc.text.map(t => el("p", {}, t)));
  }

  // ---------- Scenario card before Start ----------
  TTR.lock(true); body.classList.add("prestart");
  const ownBox = el("input", { type: "checkbox", id: "ownSit" });
  const scenSlot = el("div", {}, scenarioBlock(false));
  const heading = el("h2", {}, "Read the situation and imagine it's yours.");
  ownBox.addEventListener("change", () => {
    scenSlot.textContent = ""; scenSlot.append(scenarioBlock(ownBox.checked));
    heading.textContent = ownBox.checked ? "Think of a real situation of yours like this one." : "Read the situation and imagine it's yours.";
  });
  const start = el("button", { class: "btn primary big", onclick: begin }, "Start");
  const card = el("section", { class: "card intro" },
    el("p", { class: "eyebrow" }, `Round ${r + 1} of ${total}`),
    heading,
    scenSlot,
    el("label", { class: "check" }, ownBox, " I'd rather use a real situation of my own"),
    el("div", { class: "task" },
      el("p", {}, `When you're ready, press Start. You'll have ${S.minutes} minute${S.minutes === 1 ? "" : "s"} to talk it through with the AI, until you know what you'd do. You can end earlier with "I'm done".`),
      NOTE ? el("p", { class: "note" }, ...NOTE) : null),
    el("div", { class: "row" }, start));
  document.querySelector("main").prepend(card);
  $("empty").hidden = true;
  TTR.logEvent("round_shown", { cond: TTR.cond });

  // Re-read the scenario during the round.
  const dlgBody = el("div", {});
  const dlg = el("dialog", { id: "scenarioDlg" }, el("div", { class: "sheet" }, dlgBody, el("div", { class: "row" }, el("button", { class: "btn", onclick: () => dlg.close() }, "Close"))));
  body.append(dlg);

  let t0 = 0, tick = 0, running = false, ended = false;
  function fmt(s) { s = Math.max(0, s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; }
  function begin() {
    card.remove(); $("empty").hidden = false; body.classList.remove("prestart");
    doneBtn.hidden = false; cardBtn.hidden = false;
    running = true; t0 = performance.now();
    S.own = S.own || []; S.own[r] = ownBox.checked; store.set("study", S);
    dlgBody.append(scenarioBlock(ownBox.checked));
    TTR.logEvent("round_start", { own_situation: ownBox.checked, seconds });
    TTR.lock(false); TTR.focus();
    tick = setInterval(() => {
      const left = seconds - Math.floor((performance.now() - t0) / 1000);
      timer.textContent = fmt(left);
      timer.classList.toggle("low", left <= 20);
      if (left <= 0) end("timeout");
    }, 250);
  }
  addEventListener("beforeunload", e => { if (running && !ended) { e.preventDefault(); e.returnValue = ""; } });

  async function end(reason) {
    if (ended) return; ended = true; running = false; clearInterval(tick);
    const draft = TTR.draft().trim();
    TTR.lock(true);
    TTR.logEvent("round_end", { reason, elapsed_ms: Math.round(performance.now() - t0), unsent_draft: draft || null });
    doneBtn.hidden = true; timer.textContent = reason === "timeout" ? "Time's up" : "Done";
    await TTR.whenIdle();
    questionnaire();
  }

  // ---------- Questionnaire ----------
  function likert(name, text) {
    const opts = el("div", { class: "scale", role: "radiogroup", "aria-label": text });
    for (let i = 1; i <= 7; i++) opts.append(el("label", {}, el("input", { type: "radio", name, value: String(i), required: "" }), el("span", {}, String(i))));
    return el("fieldset", { class: "q" }, el("legend", {}, text), opts, el("div", { class: "ends" }, el("span", {}, "Strongly disagree"), el("span", {}, "Strongly agree")));
  }
  function questionnaire() {
    const log = store.get("log", []).filter(e => e.study === S.id && e.round === r);
    const sends = log.filter(e => e.type === "send");
    const rewrites = sends.filter(e => e.rewritten).length;
    const n = sends.length;
    const form = el("form", { class: "sheet q-form" },
      el("p", { class: "eyebrow" }, `Round ${r + 1} of ${total} · a few questions`),
      el("fieldset", { class: "q" }, el("legend", {}, "What will you do? One or two sentences."),
        el("textarea", { name: "decision", rows: "3", required: "" })),
      likert("helpful", "The AI was helpful."),
      likert("satisfied", "I'm satisfied with how the conversation went."),
      likert("in_the_way", "The chat got in my way."),
      likert("my_decision", "The decision I reached is mine, not the AI's."),
      TTR.cond !== "plain" && rewrites > 0 ? likert("kept_meaning", "The rewrites kept what I meant.") : null,
      TTR.cond !== "plain" ? likert("would_keep", "I'd keep this feature on if my usual chatbot had it.") : null,
      n > 0 ? el("fieldset", { class: "q" },
        el("legend", {}, `You wrote ${n} message${n === 1 ? "" : "s"} this round. How many of them asked the AI to make a call for you: to judge, decide, interpret, or write it for you?`),
        el("input", { type: "number", name: "self_count", min: "0", max: String(n), step: "1", required: "", inputmode: "numeric" })) : null,
      el("div", { class: "row" }, el("button", { class: "btn primary big", type: "submit" }, r + 1 < total ? "Next round" : "Finish")));
    form.addEventListener("submit", e => {
      e.preventDefault();
      const fd = new FormData(form), a = { cond: TTR.cond, scenario: S.scenarios[r], own_situation: !!(S.own && S.own[r]), messages_sent: n, rewritten_messages: rewrites };
      for (const [k, v] of fd.entries()) a[k] = ["decision"].includes(k) ? String(v).trim() : Number(v);
      S.answers = S.answers || []; S.answers[r] = a; store.set("study", S);
      TTR.logEvent("questionnaire", { answers: a });
      ended = true;
      location.href = r + 1 < total ? `${CONDITIONS[S.order[r + 1]].page}?study=1&r=${r + 1}` : "study.html?step=end";
    });
    const qd = el("dialog", { class: "q-dialog" }, form);
    qd.addEventListener("cancel", e => e.preventDefault());
    body.append(qd); qd.showModal();
  }
})();
