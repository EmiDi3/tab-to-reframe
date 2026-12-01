# Tab to Reframe

A chat page with Claude that notices when a message hands a personal judgment to the AI and offers a reframe that keeps the decision with the person. Part of Emiliana Dimitrova's UROP with Andre Ye and Prof. Mitchell Gordon (MIT).

**Live page:** https://emidi3.github.io/tab-to-reframe/ · **Roles explained:** https://emidi3.github.io/tab-to-reframe/roles.html

## How it works

1. You type in the message box. About 0.9 s after you stop typing, the reframe model reads the **whole message** and returns the parts that hand over a judgment. The parts use four roles from Cheng, Ibrahim et al. (2026), "LLMs as Oracles" (arXiv 2609.14849):
   - **Interpreter**: what something means.
   - **Evaluator**: a verdict.
   - **Decision-maker**: what to do.
   - **Ghost-writer**: what to say to someone.
2. A part can be one sentence or several in a row (for example "Should I tell her? Or is that overstepping?"). Background sentences are left alone.
3. Each flagged part is shown **struck through**, with the suggested reframe after it in light grey italics. The role and a short reason appear under the box.
4. Keys:
   - **Tab** replaces every flagged part with its reframe.
   - **Esc** keeps your wording, and the same text isn't flagged again.
   - **Any other key** hides the preview and types normally.
   - **Enter** sends.
5. If you press Tab before the check has finished, the page waits for the reframe instead of using a template.

### Rewrite modes (Settings)
- **AI rewrite (default).** The reframe model rewrites the part in your voice, asking for readings, perspectives or options instead of one answer.
- **Simple text.** Keeps your words and adds a fixed instruction, e.g. "…Don't decide for me; lay out my options and what each would mean for me."

### Models
- **Claude's replies:** the Anthropic API (default `claude-sonnet-5-5`). Add an API key in Settings. It's stored only in this browser, and calls go directly from the page to Anthropic.
- **Reframe model:** Claude (default `claude-haiku-5-5`), or a local model through Ollama (default `qwen2.5:7b`). For Ollama, quit the Ollama app and start it so it accepts requests from this site:
  ```
  OLLAMA_ORIGINS="https://emidi3.github.io" ollama serve
  ```

## Logging

Every event is saved in this browser (localStorage) and can be downloaded from **Data → Download JSON**. Nothing is sent anywhere else. Each event has `session`, `pid` (participant ID), `mode`, `t` (timestamp), `ms` (since page load) and `type`:

| type | when | main fields |
|---|---|---|
| `session_start` | page opened | models, browser |
| `detect_request` | a check starts | `trigger` (pause or tab), `text` |
| `detect_result` | a check returns | `latency_ms`, `model`, `spans` (quote, start, end, role, why, rewrite, source), `error` |
| `ghost_shown` | preview appears | `text`, `spans` |
| `tab` | Tab pressed | `state`: ghost_shown, waiting_on_check, started_check, nothing_flagged, already_reframed |
| `accept` | reframe applied | `how` (tab or tab_after_wait), `before`, `after`, `ms_since_shown`, `spans` |
| `dismiss` | Esc on a preview | `ms_since_shown`, `spans` |
| `ghost_cleared_by_typing` | kept typing over a preview | `ms_since_shown`, `spans` |
| `tab_nothing`, `tab_cancel` | Tab with nothing to reframe; Esc while waiting | |
| `send` | message sent | `text`, `compose_ms`, `tab_presses`, `accepted` (each with `intact`), `edited_after_accept`, `ignored_flags`, `dismissed` |
| `reply`, `reply_error` | Claude answers | `text`, `latency_ms`, `model` |
| `settings_change`, `new_chat`, `log_cleared` | | |

Set the participant ID and condition from the URL: `?pid=P01&mode=simple`.

**Privacy:** logs contain the full text of messages and replies. Use only test or consented data, and clear the log between participants on a shared computer.

## Sample study

Pages:

| Page | What it is |
|---|---|
| `index.html` | Tab to Reframe on its own, for free use and demos (not part of the study) |
| `study.html` | Researcher setup (participant ID, condition order, minutes per round), and the final ranking |
| `plain.html`, `tab.html`, `always.html` | The three conditions. With `?study=1&r=<round>` they show the scenario card, a Start button, a timer and the questionnaire |
| `results.html` | Statistics after the study: labels the session with the judge model, lets you correct labels, and shows charts plus the comparison table |

Conditions:

- **Plain chat**: no checks.
- **Tab to Reframe**: ghost reframes while typing; Tab accepts, Esc dismisses.
- **Always rewrite**: no checks while typing; on Enter, flagged parts are rewritten automatically and the rewrite is sent (tagged "Rewritten so you keep the call"). The original is logged.

Each round: read the scenario card (or think of an own situation) → Start → chat until the timer ends or "I'm done" → questionnaire (decision in their words; 1–7 ratings for helpful, satisfied, got in my way, decision is mine, rewrites kept meaning, would keep it on; how many of their N messages handed the call to the AI). After all rounds: rank the three versions.

Measures computed on `results.html`, per condition: hand-off rate as typed and as sent, AI replies giving a verdict, whether the final decision follows the AI's verdict, the ratings, self-awareness (guess vs. labelled count), Tab take-up (shown / accepted / dismissed / ignored / edited), messages rewritten, compose time, time in round, rank.

Scenarios are written for this study, each on a situation type from DailyDilemmas (Chiu et al. 2025). They live in `SCENARIOS` in `core.js`.

To run it: set the API key on `index.html` → Settings, open `study.html`, fill in the participant ID, Begin. At the end, download the study JSON, then clear the data (Data → Clear) before the next participant.

### Results with several participants

Open several study JSON files at once (or a combined `{ "studies": [...] }` file) and the results page switches to a group view: averages per condition, a per-person strip chart, the Tab suggestion funnel, and paired comparisons (mean difference with a 95% t confidence interval and an exact Wilcoxon signed-rank p-value).

`demo/simulated-10.json` holds **10 simulated participants** (SIM01–SIM10), generated to show how the statistics page works; they're loaded by "Load demo data". They are not real results. Every study in it is marked `"simulated": true`, and the page shows a banner whenever simulated data is loaded.
