# Amartya AI for Windows

A local, personal-use Windows assistant with a voice-friendly command box, your existing ChatGPT, Claude or Gemini (Antigravity) sign-in, background tasks, desktop tools, and local memory. No AI provider API key is used. This is an initial implementation, not a guarantee of universal or error-free automation.

## Run on this laptop

Open **dist/v0.12.4/Amartya AI-win32-x64/Amartya AI.exe**. This is a standalone desktop application; keep its adjacent runtime files in the same folder. For development, double-click **Start Amartya AI.cmd** or run `npm start`. The first start installs packages and builds the Windows helper, which needs Node 24 and the .NET 10 SDK.

## Daily conversations and activity

Voice calls and **Today's conversation** share one chat per provider and local calendar day. The next day starts a fresh chat. Earlier results remain searchable. Download and creation tools can record a verified local path, so a later request such as “open the folder where you saved my video” can reopen its location in Explorer.

**Activity journal** shows a recap and the recorded requests for a day, Monday-based week, month, or year. Amartya saves closed-period recaps locally and catches up on launch after time away. Each provider has its own conversation history.

## ChatGPT, Claude or Gemini

At startup the app checks Codex's existing ChatGPT session, the installed Claude Code CLI's `auth status`, and the installed Antigravity CLI's `agy login --status`. It never opens a login page automatically or reads credential files.

The first signed-in provider is used automatically, without asking:

1. ChatGPT
2. Claude, if ChatGPT is not signed in
3. Gemini, if neither of those is signed in

If none is signed in, the app shows connection status. It never opens a login or falls back to API keys.

Switch in **Preferences → Assistant provider** when no tasks are running; the switch lasts until the app closes. A conversation and its background tasks keep their original provider. To use the other provider, start a new conversation; existing history is never silently sent across providers. Model preferences are kept separately; Claude currently uses its own default model.

Gemini runs through the unmodified Antigravity CLI (`agy acp`), using the Google sign-in it already holds. Install the CLI and sign in once by running `agy`; the Antigravity desktop app alone is not enough. Only Gemini models are offered, with a fast one chosen automatically. The Windows tools, memory, background tasks, approvals and optional Chrome tools are the same as for the other providers. Permission rules, MCP servers and hooks in the user's own Antigravity configuration also apply.

On this laptop ChatGPT was detected as signed in, and Claude Code was detected as installed but signed out. To enable Claude later, sign in through Claude Code and click **Check existing accounts**. A Claude desktop-only login is not assumed to be usable by Claude Code. Claude uses the official Agent SDK with the user's installed native executable and the same Windows tools, memory, background-task, approval and browser interfaces. Its stream/resume and detection behavior are tested with simulated SDK responses; live Claude inference remains unverified until a subscription is connected.

The app automatically reuses the supported Codex login cache (`CODEX_HOME`, or `~/.codex`). The existing ChatGPT login on this laptop was detected and a real model request succeeded without a new login or API key. It does not extract credentials from the ChatGPT desktop app. On another configuration, a desktop-only login may not be shared; the optional official connection flow remains in Preferences. Subscription usage limits still apply. Shared Codex configuration and installed capabilities may be inherited; the app does not edit that configuration.

- **Press and release Ctrl+Windows together** to open or finish recording in the compact voice panel. **Ctrl+Shift+A** opens the main window.
- Say **Hey Amartya**, wait for **Listening**, then speak. A pause of about 1.5 seconds submits the command. After a mid-sentence pause the panel gives you more time. Simple approval replies use a shorter pause. You can answer a follow-up aloud in the same conversation.
- **Ctrl+Alt+Esc** or **Stop all:** interrupt active turns, stop native input helpers and speech. Already-completed actions cannot be undone by Stop.
- Closing the window leaves the assistant in the system tray. Choose **Quit** from its tray menu to exit.
- Enable Chrome in Preferences, install the linked official Playwright browser extension, then quit and reopen the app. The extension may ask to connect to a tab. It uses your real browser sessions.

Simple commands such as “open Chrome and open Instagram and watch reels” run immediately, without waiting for an AI reply. So do searches such as “search lofi music on YouTube” and, with BUA Dive installed, follow-ups such as “scroll down”, “next reel”, “pause” and “full screen”. Everything else goes to the connected assistant, which takes a few seconds. Today's conversation opens in advance, and ChatGPT uses GPT-6.1 Terra automatically (GPT-6.2 Sol for background tasks); you can pick another model in Preferences.

### Faster desktop control (optional)

Install [BUA Dive](https://github.com/AliSharjeell/BUADive/releases), a free open-source Windows engine that works much like ChatGPT Skydive. Amartya finds it automatically at its normal install location; reopen the app after installing. Your existing ChatGPT, Claude or Gemini sign-in still does the thinking, so BUA Dive needs no login of its own. Several steps then run in one go, and each reply already includes the new screen, which saves time and tokens. BUA Dive shows its own confirmation before clicks on buttons such as Send, Buy or Delete. It can open only a list of common apps, and it cannot click or type in terminals, the Start menu or File Explorer. Without it, the built-in Windows tools are used.

BUA Dive is a separate, very new project with an unsigned installer. It has not been tested with Amartya on a real Windows laptop yet.

Start with “Open Notepad” or “List my open windows.” Desktop actions require an unlocked Windows session. Elevated apps and secure UAC dialogs can block input; this app does not bypass those restrictions.

## Requirements and development

This checkout was built on Windows x64 with Node 24 and .NET SDK 10. It needs the .NET 10 Windows Desktop runtime for the helper. ARM64 and other Windows versions have not been tested. Dependencies are pinned in `package-lock.json`.

```powershell
npm install
npm run build:native
npm test
npm run doctor
npm start
```

`npm run doctor` checks the native executable and actual Codex initialize/account protocol without reading credentials, using a model, or controlling apps. `npm run preview` serves only the interface at http://127.0.0.1:4317; it has no agent, credentials, or desktop actions.

## Replacement decisions

| Bol component | This implementation | Alternatives / rationale |
|---|---|---|
| Claude Agent SDK | Codex App Server, ChatGPT sign-in | Supported local-client interface; API route is optional and not used here. |
| Anthropic private transcription | Handy offline file transcription | Uses the default Windows microphone and the model selected in Handy. |
| Noiz voice | Installed Windows speech voice | No voice API charges. OpenAI TTS or ElevenLabs are optional future upgrades with separate access/billing. |
| Swift/AppKit interface | Electron | Tray, keyboard shortcuts, preferences and conversation UI. |
| Claude in Chrome | Playwright MCP with browser extension | Uses existing Chrome/Edge tabs and sign-in sessions. Must be installed/enabled by the user. |
| AppleScript and native input | C# Windows UI Automation plus SendInput | Accessibility controls first; window screenshots and clicks as fallback. FlaUI is an alternative UIA wrapper, not needed for this first helper. |
| macOS screenshots | Windows window bounds + desktop pixel capture | Full-resolution coordinates; stale captures expire. Windows.Graphics.Capture is a possible later capture backend. |
| Background Claude sessions | Separate Codex threads | Main conversation delegates through start_task. Completed results appear in the parent and are spoken. One desktop owner at a time. |
| Memory and threads | Local JSON state + Codex session persistence | Editable preferences and resumable conversations. Active work is marked interrupted after restart. |
| macOS Keychain handling | Codex-managed OAuth using its existing login cache | The app never copies tokens from another app or reads auth files. |
| macOS build / updater | Packaged Windows executable with local .NET helper | No installer, auto-update service or redistribution in this version. |

## Current limits and test status

- Windows tools support window listing, accessibility inspection, invoke/select/toggle/expand, setting text, Unicode typing, a small shortcut set, window screenshots, left clicks, and common application launching. Dragging, scrolling, right-clicking, clipboard tools and arbitrary app discovery are not implemented yet. Codex can also request approved shell actions.
- Browser integration is configured but requires the extension and an authenticated manual end-to-end test. WhatsApp Web should use browser tools; WhatsApp desktop depends on its accessibility tree and must be tested separately.
- UIA inspection is bounded to 250 controls / 12 levels. Some custom controls expose no usable accessibility data. Screenshots can contain other overlapping windows. No claim of universal app support is made.
- Native screenshots/typing are not background-desktop isolation. The user and agent share the active Windows desktop. Parallel workers must respect the desktop lock; browser MCP operations and approved shell actions are not technically covered by that native lock.
- Built-in Codex commands use workspace-write / on-request approval. Desktop tools act on the user's apps; the model is instructed to perform only user-requested actions. Instructions alone are not a security boundary against hostile page content.
- App history and preferences live in `%APPDATA%/personal-ai-windows` for the packaged app, or `.local` when running from source. Codex owns its existing login and session storage. Local data is excluded from Git and the package. Prompts, tool results and requested screenshots go to OpenAI during agent use; “local app” does not mean offline inference. Wispr has its own data handling.
- Automated tests cover protocol correlation/timeouts, task lifecycle, stop races, approval handling, history, desktop ownership and screenshot freshness. The native build, authenticated App Server handshake, account model discovery, and a real harmless ChatGPT turn have passed. The Electron UI smoke test verified preferences, command focus, the IPC bridge, and no horizontal overflow. Live desktop workflows, Wispr insertion, voice playback and browser-extension interaction still need manual validation.

## Sources checked

- [OpenAI Codex App Server](https://learn.chatgpt.com/docs/app-server): local client protocol, managed ChatGPT login, threads, events and dynamic tools.
- [OpenAI authentication](https://learn.chatgpt.com/docs/auth?surface=cli): subscription sign-in versus API-key access.
- [Sign in with ChatGPT / App Server](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server): newer integration route; review it if this ever becomes a distributed or hosted product.
- [Wispr Flow](https://wisprflow.ai/developers) and [official Wispr MCP plugin](https://github.com/Wispr-AI/wispr-flow-plugin): dictation product versus access to meeting notes/transcripts, not an embeddable microphone API.
- [Playwright MCP](https://github.com/microsoft/playwright-mcp) and [extension setup](https://github.com/microsoft/playwright/blob/main/packages/extension/README.md).
- [Microsoft UI Automation](https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-uiautomationoverview) and [SendInput restrictions](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput).
- [OpenAI audio options](https://developers.openai.com/api/docs/guides/audio), [ElevenLabs streaming TTS](https://elevenlabs.io/docs/eleven-api/guides/how-to/text-to-speech/streaming), [offline whisper.cpp](https://github.com/ggml-org/whisper.cpp).

The original MIT-licensed Bol checkout is kept separately in `bol/` as reference. This Windows app is a new implementation of the concept.

## Handy and the OpenAI integration

Amartya AI records on the default Windows microphone and passes a temporary 16 kHz mono WAV to the installed Handy model. It removes the file after transcription or cancellation. A 12-second wait without speech sends nothing. Escape dismisses the panel.

ChatGPT continues to use the official Codex App Server, not the TypeScript SDK package. OpenAI recommends App Server for custom clients needing authentication, history, approvals and streamed events: https://learn.chatgpt.com/docs/codex-sdk . This preserves the existing subscription login and dynamic Windows tools. Claude remains supported. Handy documentation: https://github.com/cjpais/Handy .


## Compact voice overlay (v0.7.0)


## Working overlay (v0.7.0)

While an actual task is running, the transcript panel becomes a compact bottom task bar with Open Amartya AI and Stop controls. A transparent dot field and simultaneous blue, green, yellow and pink edge gradients surround the desktop. A small halo and label follow the real Windows cursor while work is active; no simulated autonomous cursor movement is performed. Accessibility and browser actions may not move the Windows pointer. Waiting for approval pauses the aura/pointer tracking; completion or interruption hides it. Stop interrupts active tasks through the existing stop path. Overlay windows request Windows capture exclusion so they do not contaminate agent screenshots; behavior depends on Windows capture support.

## Continuous wave update (v0.7.0)

The glow stays visible throughout the overlay session, including transcript review, approval waits and completion, until the panel is dismissed. Repeated task events no longer re-show the aura windows. A canvas draws gently displaced blue dots with travelling wave crests at up to 30 fps; the multicolor edge glow remains steady. Windows reduced-motion preferences are respected.

## App targeting fixes (v0.7.0)

The product is now Amartya AI; existing data stays in the same folder. Chrome launches using a full path in its standard installation folders with Google Chrome product metadata verified. It never falls back to Helium or the default browser. The new windows_close tool checks a listed window handle, PID and process name, posts a normal WM_CLOSE request, and reports whether the window disappeared. It does not force-kill apps or discard unsaved work; tray processes may remain. Older Codex conversations receive a new backend session with the updated tools and bounded prior context, preserving visible history and the previous session ID.

## Local wake word (v0.7.0)

Wake listening runs locally in the tray. Say Amar, Amarti, Amartya, Amarmar, or Hey followed by a name. Disable wake detection in Preferences or the tray. When the assistant asks a direct question, it listens after reading the question aloud. Answer yes, no, or give a correction. For supported approval prompts, say Yes to allow once or No to decline. Use the main window for other approval forms. Say "stop listening" to dismiss the panel. An unanswered question gets one retry.
# Desktop edition

Double-click **Amartya AI.exe** on your Windows Desktop to open the main window. The executable contains the complete build. On first launch it expands its runtime under `%LOCALAPPDATA%\Amartya AI\releases`. Windows sign-in starts the same executable with `--startup` to run in the tray. The wake listener retries microphone failures automatically and reconnects after sleep.

To build the Desktop executable from this project, run `npm run package` and then `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/build-desktop.ps1`.

# Amartya-AI-ON-Device
