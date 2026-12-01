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
