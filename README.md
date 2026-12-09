# Brain · בריין

**A private, Hebrew-speaking personal assistant that runs on your Mac and that you talk to from your iPhone.**

[▶ Video demo](https://www.youtube.com/shorts/A-kpDUjJwlY) · [📖 Setup guide](docs/GUIDE.md) · [🔒 Privacy policy](PRIVACY.md) · [📝 Changelog](CHANGELOG.md) · [עברית](README.he.md)

![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![Runs on: macOS with Apple Silicon](https://img.shields.io/badge/runs%20on-macOS%20%C2%B7%20Apple%20Silicon-lightgrey)
![Node 24, no npm dependencies](https://img.shields.io/badge/node-24%2B%20%C2%B7%20no%20dependencies-brightgreen)
![Local model: Ollama](https://img.shields.io/badge/local%20model-Ollama-black)

<p align="center">
  <img src="docs/demo.gif" width="300" alt="A 40-second demo: Home, a question about the weather, a WhatsApp message sent after approval, Claude Code, Routines and My Mac">
  <br>
  <sub>The real app, with made-up people and data. <a href="https://www.youtube.com/shorts/A-kpDUjJwlY">Watch the demo on YouTube</a></sub>
</p>

Brain lives on your Mac. It reads your mail, calendar, reminders, notes, contacts and files, searches the web,
tells you the weather, prices and exchange rates, and keeps an eye on your coding agents (Claude Code and Codex).
You talk to it in Hebrew from an app on your iPhone's Home Screen, from anywhere, over your own private network.

It sees everything, but it never changes anything on its own. Every email, message, event, reminder, note,
deleted file or message to a coding agent is shown to you first on a card, with the recipient and the exact text,
and happens only after you tap **Approve**.

> [!IMPORTANT]
> **🔒 Your data stays on your Mac.** There is no Brain server and no Brain account, and the author never receives your data.
> Nothing is sent, changed or deleted without your approval. A cloud model is used only when you ask for it, and sees only
> the kinds of data you allow. No analytics, no telemetry. **[Read the privacy policy →](PRIVACY.md)**

---

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [How it works](#how-it-works)
- [Privacy and security](#privacy-and-security)
- [Performance](#performance)
- [Getting started](#getting-started)
- [Connecting your accounts](#connecting-your-accounts)
- [The cloud (optional)](#the-cloud-optional)
- [Notifications and routines](#notifications-and-routines)
- [Photos, files and the Mac's camera](#photos-files-and-the-macs-camera)
- [Siri and the Action button](#siri-and-the-action-button)
- [Claude Code and Codex from your phone](#claude-code-and-codex-from-your-phone)
- [Configuration](#configuration)
- [Commands](#commands)
- [Updating and uninstalling](#updating-and-uninstalling)
- [Development](#development)
- [Roadmap](#roadmap)
- [License](#license)

## Features

### Five tabs

| Tab | What's there |
| --- | --- |
| **Home** | The weather, today's events and reminders, unread mail per account, coin prices and exchange rates, and anything waiting for your approval |
| **Tasks** | Actions waiting for approval, answers still being written, and your Claude Code and Codex conversations, with a box to answer them |
| **Routines** | Things Brain does by itself: a morning summary, alerts for important mail and big coin moves, coding-agent updates |
| **Chats** | Your conversations with Brain: search, pin, rename, delete |
| **My Mac** | Battery, storage, memory and open apps; the Mac's camera live, and guard mode |

### What you can ask

| Area | Brain can… | Needs your approval |
| --- | --- | --- |
| **Mail (Gmail)** | Search and read mail across several accounts, and bring attachments (an invoice, a receipt) to the phone | Sending, replying, marking as read |
| **Calendar** | Read the iPhone/Mac calendar (iCloud) and Google Calendar together | Creating an event |
| **Reminders** | List open reminders | Creating one (it rings on the iPhone) or completing one |
| **Notes** | Search and read Apple Notes | Creating a note |
| **Messages** | Find a contact's number. Just say *"tell Omer I'm on my way"* | Sending an iMessage, SMS or WhatsApp message from the Mac |
| **Weather** | Now, the next hours and the week, for your city or anywhere | — |
| **Prices and rates** | Crypto prices in dollars and shekels; the Bank of Israel's exchange rates | — |
| **Files** | Search (Spotlight), read (text, PDF, Word, Pages…), list folders, send a file to the phone | Moving to the Trash (never deleting) |
| **Web** | Search (Tavily, or DuckDuckGo without a key) and read pages | — |
| **Memory** | Remember lasting facts about you, search past conversations | Forgetting a fact |
| **Your Mac** | Battery, storage, memory, open apps | Showing a notification, quitting an app |
| **Coding agents** | Summarize what Claude Code or Codex did and where it stopped | Sending it a message ("tell it to continue") |
| **Photos and documents** | See photos you take or pick, and read documents you attach | — |
| **The Mac's camera** | A live view on the phone, with sound both ways, while you watch | Taking a photo |

### And also

- **Works while you're away.** Ask something, lock the phone, and the answer waits in the conversation, with a notification.
- **Answers on the Mac by default.** A local model (Ollama) runs on the Mac; a cloud model only when you ask, or accept its offer for a complex task.
- **Catches false claims.** If an answer says "sent" or "scheduled" but no action ran, a warning appears under it.
- **Answers the time at once.** "What time is it?" and "what's the date?" come from the Mac's clock, without a model.
- **Never hangs silently.** While the Mac is still reading a long conversation, the app says so. A stalled local answer is stopped
  with a clear message and an offer to try the cloud; an empty one is retried once.
- **Opens offline.** The app starts even when the Mac is unreachable, showing the last known Home, and files it already received stay viewable.
- **Siri.** "Hey Siri, Ask Brain", or the Action button, without opening the app.

## Screenshots

| <img src="docs/screenshots/home.jpg" width="180" alt="Home: the weather, today's events and reminders, unread mail and something waiting for approval"> | <img src="docs/screenshots/mail.jpg" width="180" alt="New mail, listed and summarized"> | <img src="docs/screenshots/approve.jpg" width="180" alt="A WhatsApp message waiting for approval"> | <img src="docs/screenshots/tasks.jpg" width="180" alt="Tasks: what waits for you, and Claude Code and Codex on the Mac"> |
| :---: | :---: | :---: | :---: |
| Home | New mail, summarized | A WhatsApp message to approve | Tasks and coding agents |
| <img src="docs/screenshots/home-dark.jpg" width="180" alt="Home in dark mode"> | <img src="docs/screenshots/weather.jpg" width="180" alt="The weather for tomorrow"> | <img src="docs/screenshots/calendar.jpg" width="180" alt="Tomorrow's events from iCloud and Google"> | <img src="docs/screenshots/agents.jpg" width="180" alt="What Claude Code did"> |
| Home, dark mode | The weather | Tomorrow's calendar | A coding agent's summary |
| <img src="docs/screenshots/routines.jpg" width="180" alt="Routines"> | <img src="docs/screenshots/mac.jpg" width="180" alt="My Mac"> | <img src="docs/screenshots/choice.jpg" width="180" alt="Offering the cloud for a complex task"> | <img src="docs/screenshots/settings-cloud.jpg" width="180" alt="What the cloud may see"> |
| Routines | My Mac | Offering the cloud | What the cloud may see |

More screens, step by step, are in the [setup guide](docs/GUIDE.md).

## How it works

```mermaid
flowchart LR
  phone["iPhone app<br/>(Home Screen PWA)"] -- "Tailscale (HTTPS,<br/>your devices only)" --> server
  subgraph mac["Your Mac"]
    server["Brain service<br/>127.0.0.1:8787"]
    db[("~/.brain<br/>conversations, memory,<br/>activity log")]
    ollama["Ollama<br/>local model"]
    helper["Brain Helper<br/>Calendar, Reminders, Contacts,<br/>Notes, Messages, WhatsApp, camera"]
    agents["Claude Code / Codex<br/>conversations"]
    server --- db
    server --- ollama
    server --- helper
    server --- agents
  end
  server -. "only what you allow" .-> cloud["Cloud model<br/>(Anthropic / OpenAI)"]
  server -. "your own Google app" .-> google["Gmail, Calendar,<br/>Contacts"]
  server -. "a city, coin symbols" .-> pub["Open-Meteo, Bank of Israel,<br/>CoinGecko (public)"]
  server -. "sealed for your device" .-> apns["Apple push service"] -.-> phone
```

- **The Mac does everything.** It holds every credential, runs every tool and stores every conversation. The phone is a window onto it.
- **The server** is Node 24 with TypeScript and **no npm dependencies**: `node:http`, `node:sqlite` and `node:crypto` only.
- **The model proposes, the server decides.** Tools that only read run at once. Tools that change something become a card
  you can edit, and run once, only after you approve.
- **Tools join when they're needed.** Mail, calendar, contacts and messages are ready from the first message; the rest (weather,
  reminders, notes, the camera…) join a conversation when it asks for them, which keeps the local model fast.
- **Brain Helper** is a tiny windowless Mac app (Swift, no network access) that holds macOS's permissions for Calendar,
  Reminders, Contacts, the camera and Accessibility, and drives Notes, Messages and WhatsApp. macOS gives these permissions to apps, not to Node.
- **Routines are templates, not prompts.** The morning summary and alerts are written on the Mac from your data, without a model.

## Privacy and security

The full details, including what each outside service receives and how to delete everything, are in the
**[privacy policy](PRIVACY.md)**.

- **Nothing is exposed to the internet.** The server listens on `127.0.0.1` only. Your phone reaches it through
  [Tailscale](https://tailscale.com), over HTTPS, and only devices on your own tailnet can connect.
- **Every device is paired.** A one-time code valid for 10 minutes gives a device its token; tokens are stored only as hashes.
  Five wrong codes cancel all open codes. You can disconnect any device from the app.
- **Credentials stay on the Mac.** Google permissions are in the macOS Keychain; cloud keys are in `~/.brain/config.json`
  (readable by you only). None of them ever reaches the phone or the model. Keys are entered with hidden input, never in chat.
- **Secrets are off limits.** Brain cannot read `.ssh`, `.gnupg`, `.aws`, the Keychain, browser data, Messages, Mail
  or its own `~/.brain`. Paths are checked after resolving symlinks. It has no tool that edits files; "delete" means the Trash, after approval.
- **Outside content is data, not instructions.** Text from mails, web pages, files and events reaches the model marked as such.
  If an email "asks" Brain to forward your mail, nothing is sent without your approval.
- **Memory refuses sensitive data.** Passwords, card and account numbers and ID numbers are blocked in code,
  not only by instructions to the model.
- **The cloud gets only what you allow,** per category (memory and past conversations; calendar, reminders, contacts, notes
  and messages; files and coding agents; mail). A category that's off is never sent: its tools aren't offered
  and its results are removed before the conversation leaves the Mac.
- **WhatsApp is send-only.** Brain types an approved message into the WhatsApp app on the Mac and never reads your chats.
- **Notifications are end-to-end encrypted** for one device ([RFC 8291](https://www.rfc-editor.org/rfc/rfc8291)), signed with the
  Mac's own key ([RFC 8292](https://www.rfc-editor.org/rfc/rfc8292)). Apple only carries them.
- **The camera only when you ask.** A photo after you approve it; a live view only while you watch, up to 5 minutes.
  macOS lights the green light, the Mac shows a notification, and photos from the Mac's camera never go to the cloud.
- **Public data needs no account.** The weather, exchange rates and coin prices come from public services that get a city
  or coin symbols, never anything about you.
- **Everything is logged.** The activity log (**⋯** on Home → Activity) shows every tool, approval and cloud request,
  with what was allowed and an estimated cost.

Recommended: turn on FileVault, and set a monthly spending limit with your cloud provider.

## Performance

Measured on a MacBook Air M4 with 16 GB and `gemma4:12b`:

| What | On the Mac | In the cloud |
| --- | --- | --- |
| "What time is it?" | at once (the Mac's clock) | at once |
| The next message in a conversation | 2–5 s | 2–4 s |
| The first message of a new conversation | a few seconds once Brain has read its instructions, which starts when you open a new conversation (about 30 s); sooner, it waits for that | 2–4 s |
| A question that brings in new tools (the first weather or reminders question in a conversation) | 15–30 s, once per conversation | 2–4 s |
| A question about a photo | 30–60 s | photos from the Mac's camera never go to the cloud |

Reading the prompt is the slow part: about 140 tokens a second on this chip with a 12B model. The Mac keeps what it already read,
so the next messages are fast. A Pro or Max chip is much faster. For long or complex requests the cloud is the quick option,
and Brain offers it when it fits.

## Getting started

**You need:** a Mac with Apple Silicon and 16 GB of memory or more; [Node.js](https://nodejs.org) 24+; [Ollama](https://ollama.com);
the Command Line Tools (`xcode-select --install`); [Tailscale](https://tailscale.com/download) on the Mac and the iPhone, same account;
and an iPhone with iOS 16.4 or later.

About 15 minutes, all in Terminal on the Mac except the iPhone part. The **[setup guide](docs/GUIDE.md)** has the same steps
with screenshots and what to do when something goes wrong.

```bash
# 1. Get the code
git clone https://github.com/nissimcoh/brain-assistant.git ~/Projects/brain
cd ~/Projects/brain

# 2. Download the local model (about 8 GB)
ollama pull gemma4:12b

# 3. Run the tests (they should end with "fail 0")
npm test

# 4. Install the background service (starts at login, restarts if it crashes)
npm run service:install

# 5. Reach it from your devices through Tailscale (prints an https://…ts.net address)
npm run remote:enable

# 6. Create a pairing code for the iPhone
npm run pair

# 7. Check everything
npm run doctor
```

On the iPhone, with Tailscale on: open the `https://…ts.net` address in Safari, type the pairing code, then
Share → **Add to Home Screen**. From then on, open Brain from the Home Screen icon.
On the Mac too: open `http://127.0.0.1:8787` in Safari, pair with a new code, then File → **Add to Dock**.

## Connecting your accounts

Each one is optional; Settings in the app shows what isn't connected yet.

### Gmail, Google Calendar and Contacts

Google requires your own (free) app in Google Cloud. It belongs to you only, and nothing goes through any other server.
Every screen is described in the [setup guide](docs/GUIDE.md#5-connect-gmail-and-google-calendar).

1. In <https://console.cloud.google.com>, create a project (for example `Brain`) and enable the **Gmail API**,
   **Google Calendar API** and **People API**.
2. **Google Auth Platform** → **Get started**: app name `Brain`, your email, Audience **External**.
3. **Clients** → **Create client** → **Desktop app** → **Download JSON** (Brain finds it in Downloads).
4. **Audience** → **Test users** → add your Gmail address (and your work address, if you'll connect it).
5. On the Mac: `npm run google:connect`, choose the account, continue past "Google hasn't verified this app", and tick **all** the boxes.
   Run it again to add another account or to renew.

While your Google app is in *Testing*, Google cancels the permission after 7 days. Brain reminds you a day before;
renewing is `npm run google:connect` again.

### Apple: Calendar, Reminders, Contacts, Notes, Messages, WhatsApp and the camera

```bash
npm run apple:setup
```

It builds **Brain Helper** (`~/Applications/Brain Helper.app`, under a minute), and macOS asks for each permission in turn:
Calendar and Reminders (**Allow Full Access**), Contacts, the camera and microphone, and control of Notes and Messages.
**Sending on WhatsApp** also needs **Accessibility**: System Settings → Privacy & Security → Accessibility → turn on Brain Helper,
then run `npm run apple:setup` again until every line shows ✔. WhatsApp must be installed and signed in on the Mac, and the Mac unlocked.

Run it again after updating Brain when the [changelog](CHANGELOG.md) says so. Whatever is on the Mac syncs with the iPhone through iCloud.

### Web search

Works without setup (DuckDuckGo, from the Mac). For steadier results, get a free key at [app.tavily.com](https://app.tavily.com):
`npm run web:key -- tvly-…`

### Weather, prices and exchange rates

Nothing to set up. Choose your city under Routines → Morning summary → **City for the weather**, and your coins under
Routines → **My coins**.

## The cloud (optional)

Without a key, everything stays on the Mac. With one, a cloud model can answer, but the tools, the approvals
and the keys stay on the Mac: the cloud model can only ask for a tool, and anything that changes something still waits for your card.

```bash
npm run cloud:key -- anthropic     # or: openai
```

The key is pasted without being shown, checked with the provider, and Brain restarts. Default models: `claude-sonnet-5-5`
(Anthropic) and `gpt-6-luna` (OpenAI). Settings → Cloud has three modes:

| Mode | What happens |
| --- | --- |
| **When I ask** (default) | The Mac answers. A complex request (a summary, an analysis, a long letter…) shows a "Move to the cloud?" card, and nothing is sent until you choose. |
| **Always in the cloud** | Every conversation is answered in the cloud; if it's unavailable, the Mac answers and says why. |
| **Local only** | Nothing is ever sent. |

In any mode you can write "תעבור לענן" (move to the cloud) or "תחזור למק" (back to the Mac), or tap the **Mac / Cloud** switch
next to the message box. Each answer is labeled, and Settings shows this month's estimated spend.

## Notifications and routines

Settings → Notifications → **Turn on notifications** (from the Home Screen app). You're notified when an answer is ready after you
left the app, when something waits for your approval, and when Google needs renewing. The **Routines** tab adds:

| Routine | What it sends |
| --- | --- |
| **Morning summary** (default 08:00) | The day's weather, the first event, reminders, unread mail, your coins, and the dollar and euro |
| **Important mail** | A new mail that Gmail marks important; quiet hours collect night mail for the morning |
| **Coin alert** | A coin on your list moved more than your threshold in 24 hours |
| **Coding-agent updates** | Claude Code or Codex finished or needs your approval (by default only while you're away from the Mac) |
| **Continue after a usage limit** | A request Brain sent to an agent goes on by itself when the limit resets |

## Photos, files and the Mac's camera

**From the phone:** the **+** next to the message box offers the photo library, the camera or a file (up to 6, up to 15 MB each).
Photos are kept on the Mac with the conversation and the local model sees them. Documents (PDF, Word, Pages, RTF, text) are read on
the Mac, and their text reaches the model marked as data. Deleting a conversation deletes its files.

**The Mac's camera:**

- *"Take a photo of what's going on at home"* shows an approval card; Brain then takes one photo and describes it. It never goes to the cloud.
- **My Mac** → **Live camera view**: live while that screen is open, up to 5 minutes at a time, nothing recorded.
  **Listen** plays the Mac's microphone on the phone and **Talk** plays your voice on the Mac, with echo cancelled.
- **Guard mode** (My Mac) watches the room and sends a notification with a picture when someone comes in. Detection runs on the Mac.

The green light next to the camera turns on, the Mac shows a notification when a live view starts, and everything is in the activity log.
The camera works only while the Mac is awake with its lid open. Let the people you live with know it can be used this way.

## Siri and the Action button

1. In the app: **⋯** on Home → **Settings** → **Siri and the Action button** → **Create a key**. Copy the address and the key.
2. In **Shortcuts**, create **Ask Brain** with three actions: **Dictate Text** (Hebrew); **Get Contents of URL** (the address,
   method **POST**, header `Authorization` = the key, JSON body with `text` = the dictated text); **Speak Text** (the result).
3. Optional: Settings → Action Button → Shortcut → **Ask Brain**.

A follow-up within 10 minutes continues the same conversation. A long answer arrives as a notification, and anything that needs
approval waits in the app.

## Claude Code and Codex from your phone

Brain never works on your code itself. It reads your Claude Code and Codex conversations on the Mac
(`~/.claude/projects`, `~/.codex/sessions`) and relays messages to them when you ask.

- *"What about Claude, did it finish?"* summarizes the latest conversation: what you asked, what it did, which files it changed, where it stopped.
- *"Tell it to continue and fix the bug"* shows a card with the agent, the project and the message. After you approve, the message goes
  into the same conversation (`claude -p --resume` / `codex exec resume`), with the permissions the agent already had there.
- **Tasks** shows every recent agent conversation; write the next instruction under its last message (empty = "continue").
- **Instant updates:** Routines → *Updates from coding agents* → **Connect** adds a hook to Claude Code and Codex
  (originals kept as `*.before-brain`).
- **Usage limits:** a message waits for the reset, and work Brain sent continues by itself (up to five times per request).
- It never sends into a conversation that is active on the Mac right now, and only one message at a time.

## Configuration

Optional settings go in `~/.brain/config.json`:

```json
{
  "localModel": "gemma4:12b",
  "keepAlive": "2h",
  "extraFileRoots": ["/Volumes/Backup"],
  "extraBlockedPaths": ["/Users/me/Private"],
  "cloudModels": { "anthropic": "claude-haiku-5-5" }
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `localModel` | `gemma4:12b` | The Ollama model (also selectable in the app) |
| `keepAlive` | `2h` | How long Ollama keeps the model in memory |
| `contextLength` | `16384` | The model's context window, in tokens |
| `extraFileRoots` | `[]` | Folders Brain may read besides your home folder |
| `extraBlockedPaths` | `[]` | Folders Brain must never read |
| `cloudModels` | `claude-sonnet-5-5`, `gpt-6-luna` | The cloud model per provider |
| `googleRenewDays` | `7` | Set to `0` once your Google app is published |
| `port` | `8787` | The local port (Tailscale forwards to it) |

The keys (`tavilyKey`, `anthropicKey`, `openaiKey`) are written to the same file by the commands below.

## Commands

| Command | What it does |
| --- | --- |
| `npm run service:install` | Install or restart the background service |
| `npm run service:uninstall` | Remove the background service |
| `npm run service:logs` | Follow the service log |
| `npm run remote:enable` | Reach Brain from your devices through Tailscale |
| `npm run pair` | A pairing code for a new device |
| `npm run doctor` | Check disk, Ollama, the model, the service, remote access, a Mac notification and file access |
| `npm run google:connect` | Connect a Google account, add another, or renew (`-- --label name` to name it) |
| `npm run apple:setup` | Build Brain Helper and ask for the Apple permissions |
| `npm run cloud:key -- anthropic` | Add a cloud key (or `openai`); `--remove` to remove it |
| `npm run web:key -- tvly-…` | Add a Tavily key for web search; `--remove` to remove it |
| `npm run memory:import -- private/facts.txt` | Import facts into memory, one per line, after you confirm them |
| `npm run agents:probe` | Show how Claude Code and Codex conversations are stored (no content) |
| `npm run compare -- model1 model2…` | Compare local models on tool accuracy, speed and Hebrew; report in `reports/` |
| `npm run bench` / `speed` / `cache` | Model benchmark, real-use speed test, and prompt-cache behavior |
| `npm start` / `npm test` | Run in the terminal / run the tests |

## Updating and uninstalling

**Update:**

```bash
cd ~/Projects/brain
git pull
npm test
npm run service:install
```

If the [changelog](CHANGELOG.md) marks a version **Requires `npm run apple:setup`**, run it too. Your conversations, memory and
settings in `~/.brain` stay as they are; the phone app updates itself when you open it (sometimes on the second time).

**Uninstall:**

```bash
npm run service:uninstall
tailscale serve reset
rm -rf ~/.brain ~/Applications/"Brain Helper.app"
```

Then remove the Home Screen icon and, if you connected Google, remove Brain at <https://myaccount.google.com/permissions>.
`rm -rf ~/.brain` deletes your conversations and memory for good.

## Development

```
server/    HTTP server, database (node:sqlite), pairing, tools, Ollama, cloud, Google, Apple, agents,
           notifications, routines, weather and prices
helper/    Brain Helper (Swift): macOS permissions, Notes, Messages, WhatsApp, the camera
web/       The app: a right-to-left Hebrew PWA, the same one on the phone and on the Mac
scripts/   Setup, pairing, keys, diagnostics and benchmarks
test/      Tests (node:test)
```

```bash
npm start          # run in the terminal instead of the service
npm test           # all tests
```

The tests start their own fake Ollama, cloud providers, Brain Helper, push service and public data services, and use temporary
folders, so they never touch your data or the network. [TESTING.md](TESTING.md) has the manual checklist for the iPhone (in Hebrew).
Personal files (for example facts to import into memory) belong in `private/`, which is never committed.

## Roadmap

- A local model fine-tuned on Brain's own requests (better Hebrew and tool use on the Mac)
- Stock market indices on Home
- Reading SMS and iMessage (today Brain only sends)
- Voice: speaking to Brain and hearing answers in the app
- Saving an email attachment straight to a folder on the Mac (after approval)

Questions, bugs and ideas: [open an issue](https://github.com/nissimcoh/brain-assistant/issues).

## License

[MIT](LICENSE) © 2026 Nissim Cohen.
