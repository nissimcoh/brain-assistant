# Changelog

All notable changes to Brain are documented here, newest first.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/). To update, see [Updating and uninstalling](README.md#updating-and-uninstalling).
Versions marked **Requires `npm run apple:setup`** change Brain Helper: run the command after updating and approve the permissions again.

## [0.23.1] - 2026-12-06

### Fixed
- Number ranges in answers showed backwards inside Hebrew text ("°10–18°" instead of "10°–18°"). Ranges of temperatures,
  times, percents and prices, and phone numbers, now stay left-to-right.
- The phone kept showing the previous version of the app after 0.23.0 (the weather card and the rates were missing):
  the app's offline copy is now renewed with every change, and a test makes sure it stays that way.

## [0.23.0] - 2026-12-06

### Added
- **The weather** ("מה מזג האוויר מחר?", "יירד גשם בחיפה?"): now, the next 12 hours and 7 days, for your city or any
  place, from Open-Meteo (public, no key). Israel's cities are built in; other places are looked up by name.
- **Prices and exchange rates** ("כמה הדולר?", "מה המחיר של ביטקוין?"): crypto prices in dollars and shekels, and the
  Bank of Israel's representative rates for any currency it publishes (public, no key).
- Home shows the weather (now, the next hours and the next three days) and the dollar, euro and pound beside the coins.
- The morning summary now opens with the day's weather and ends with the dollar and euro.
- Routines → Morning summary: **City for the weather** (default ירושלים). Home and "what's the weather" use it too.

### Changed
- The README (English and Hebrew), the setup guide and the privacy policy were rewritten for the tabbed app: Home, Tasks,
  Routines, WhatsApp sending (with the Accessibility step and its troubleshooting), the weather and prices, and new
  screenshots and a new 40-second demo video (`docs/demo.mp4`, `docs/demo.gif`) of the current app with made-up data.

### Fixed
- The local model sometimes stopped without a word right after a tool result (often one that failed) and the user saw
  "the model returned an empty answer". It now gets one more try from the same cached start before an error is shown.

## [0.22.5] - 2026-12-05

**Requires `npm run apple:setup`** (Brain Helper changed).

### Fixed
- Listening and talking at once could stop the live view: with echo cancellation on, the Mac's microphone changes its
  format, and the helper insisted on the old one. It now takes the format the microphone really gives, and if macOS
  refuses echo cancellation, sound goes on without it instead of stopping.

## [0.22.4] - 2026-12-04

### Changed
- Mail, contacts, calendar and messages are offered from the first message of every conversation (when connected),
  and the new-conversation pre-read includes them. Before, the first mail or calendar request in a conversation
  added these tools mid-conversation, which made the Mac model re-read the whole conversation (25–60 s on an M4).
  The pre-read of a new conversation now takes a few seconds longer, in the background.

## [0.22.3] - 2026-12-04

**Requires `npm run apple:setup`** (Brain Helper changed).

### Changed
- Listening and talking work at the same time, like a call: the Mac cancels the echo of the phone's voice from its
  microphone (Apple's voice processing), and the phone cancels its own. The sound from home is no longer muted while
  you talk. Technical details show whether echo cancellation is on.

## [0.22.2] - 2026-12-04

**Requires `npm run apple:setup`** (Brain Helper changed).

### Added
- Technical details show how loud the sound is on the Mac and on the phone (dB), and whether it's muted, so silence
  from the Mac's microphone can be told apart from sound the phone doesn't play.
- **Speaker test on the phone**: a short tone through the same path as the sound from home.

## [0.22.1] - 2026-12-04

**Requires `npm run apple:setup`** (Brain Helper changed).

### Added
- **Technical details** in the live view: the Mac's microphone permission and input device, when sound and the camera
  were ready, how much sound was recorded and sent, how much reached the phone and in what state its speaker is,
  and how many pieces of speech were sent, arrived and played. Refreshed every second while open.

### Changed
- Sound starts before the camera, so talking works as soon as the view opens.
- Talking is sent in eighth-of-a-second pieces (was a quarter), the Mac plays them within 50 ms (was 100),
  and the phone's audio is woken up after the microphone opens (iPhone can leave it suspended, so nothing was sent).

## [0.22.0] - 2026-12-04

**Requires `npm run apple:setup`** (Accessibility permission for Brain Helper).

### Added
- **Sending on WhatsApp** ("תשלח לדני בוואטסאפ ש…"): Brain prepares the message, you approve (and can edit) it on the
  card, and Brain Helper sends it through the official WhatsApp app on the Mac: it opens the chat with the text and
  presses Return there. Sending only; Brain doesn't read WhatsApp. Needs WhatsApp installed and signed in on the Mac,
  the Accessibility permission, and the Mac unlocked (a locked Mac is detected and nothing is sent).
- Settings → Apple shows the camera, the microphone and WhatsApp sending, each with what's missing.

## [0.21.0] - 2026-12-04

### Added
- **Updates from Claude Code and Codex as they happen.** Routines → "Updates from coding agents" → **Connect** adds
  Brain's hook to `~/.claude/settings.json` (Stop and Notification) and `notify` to `~/.codex/config.toml` (a copy of
  each original is kept as `*.before-brain`). When an agent finishes, you get its last message; when it needs your
  approval, you're told at once. By default only when you're away from the Mac (no keyboard or mouse for 2 minutes).
- **Answer an agent in your own words** from the Tasks tab (an empty message sends "continue"). Tap its last message
  to read all of it.
- Each routine shows whether it's working and when it last did something.

### Fixed
- The app was laid out shorter than the screen on iPhone, with the tab bar floating above a strip.
- Cards in a tab could overlap on iPhone when the page was longer than the screen.
- Listening in the live view: sound now plays through the speaker even in silent mode, after talking (when iOS
  moves sound to the earpiece), and at the phone's own sample rate. If no sound arrives, the screen says which side
  is silent.
- A coin that barely moved showed "−0.0%" in red.
- The Tasks tab no longer refreshes while you're writing to an agent.

## [0.20.0] - 2026-12-04

**Requires `npm run apple:setup`** (guard mode in Brain Helper).

### Added
- **Guard mode** (My Mac tab): the Mac's camera watches the room, and when someone comes in (or, if you choose,
  anything moves) the phone gets a notification and the picture is kept on the Mac. Detection runs on the Mac with
  Apple's Vision; nothing goes to the cloud. Watching pauses during a live view or a photo and starts again after.
- **Siri and the Action button**: `POST /api/ask` answers one question without streaming, for a Shortcut that
  dictates, asks and speaks the answer. Settings → Siri creates a key of its own (a new key replaces the old one).
  A follow-up within 10 minutes continues the same conversation; a long answer arrives as a notification.
- **Important mail** routine: a notification for new mail that Gmail marks important, checked every 5 minutes,
  with quiet hours (22:00–07:00 by default) after which the night's mail arrives together.

### Changed
- Faster Home: it appears at once from the last copy on the phone and refreshes in place; calendar, reminders and
  mail counts are kept on the Mac for a minute or two (cleared when you approve an action), and a second request
  while one is on its way waits for it instead of starting Brain Helper again.
- Claude Code / Codex conversation files are read again only when they change (they're large, and Home, Tasks and
  the routines ask often).
- The live view encodes only the frames it sends (5 a second instead of every camera frame).
- The mail alert fetches only messages it hasn't seen.
- The Tasks tab refreshes itself every 8 seconds while it's open.

### Fixed
- A type error when creating an Apple calendar event without Brain Helper.

## [0.19.0] - 2026-12-03

**Requires `npm run apple:setup`** (microphone permission).

### Added
- Sound in the live view of the Mac's camera: **Listen** plays the Mac's microphone on the phone, and **Talk** plays
  what you say into the phone on the Mac's speakers. While you talk, the sound from the house is muted, so there's no echo.
  Nothing is recorded; the activity log notes that you listened and whether you talked.
- The notification on the Mac says when sound is on, and macOS shows its orange microphone indicator.

### Changed
- The live view stream carries the kind of each piece (picture or sound). Older apps keep receiving pictures only.

## [0.18.0] - 2026-12-03

### Added
- Five tabs instead of one chat screen: **Home**, **Tasks**, **Routines**, **Chats** and **My Mac**.
- Home: what waits for your approval, today's calendar and reminders, unread mail in each account, and a coin watch list.
- Tasks: approvals waiting for you, what Brain is working on at the Mac, Claude Code / Codex conversations with a
  **Continue** button, and what was done today.
- Routines: a morning summary at 08:00 (calendar, reminders, mail, coins), written from a template without a model;
  an alert when a coin moves more than 5% in a day; an alert when a coding agent has waited for you for 10 minutes.
  Each can be turned off, and its time or threshold changed.
- A switch for the automatic "continue" after a coding agent's usage limit resets.
- Coin prices from CoinGecko's public API: no account, no key, no amounts (see the privacy policy).

### Changed
- The app opens on Home. The conversation list moved to the Chats tab, and memory, settings and the activity log to
  the **⋯** button on Home.
- My Mac is a tab, with the live view of the camera at the top.

## [0.17.2] - 2026-11-27

### Added
- Instant answers to "what time is it?" and "what's the date?" from the Mac's clock, without a model.
- A progress indicator while the local model reads a long conversation.
- A demo video, a speed table measured on a MacBook Air M4, update and uninstall instructions, and this changelog.

### Changed
- Asking to write to someone ("tell Omer that…", "text him") now brings in the messaging tools, even without the word "message".
- The local model receives only the current message's photos, so later messages in the conversation stay fast.
- The first message of a new conversation continues the prompt read that has already started, instead of restarting it.

### Fixed
- Both models said they had no access to messages when they did.
- A stalled local answer could run indefinitely. It now has length and time limits, and stops with a clear message.
- Phone numbers in approval cards were displayed backwards in right-to-left text.
- Bold text in the Hebrew README was rendered as asterisks.

## [0.17.1] - 2026-11-26

### Added
- Downloading email attachments (invoices, receipts, documents) from Gmail to the phone.

## [0.17.0] - 2026-11-23

**Requires `npm run apple:setup`** (camera permission).

### Added
- Sending photos and files from the phone, with the **+** button next to the message box.
- Taking a photo with the Mac's camera after approval. The photo is never sent to the cloud.
- Live view of the Mac's camera, for up to 5 minutes.
- MIT license.

### Fixed
- The content security policy blocked images on the iPhone.

## [0.16.1] - 2026-11-23

### Added
- README in English and Hebrew, with screenshots.
- Setup and usage guide.
- Privacy policy.

### Fixed
- Calendar event times were displayed in reverse order.
- A list directly after a line of text was not rendered as a list.
- The header showed "local" in cloud conversations.

## [0.16.0] - 2026-11-23

### Added
- iPhone notifications: an answer is ready, an action is waiting for approval, a coding agent has finished.
- Notifications are encrypted on the Mac before they leave it (Web Push, RFC 8291).

## [0.15.0] - 2026-11-23

**Requires `npm run apple:setup`** (Felipe Helper is replaced by Brain Helper).

### Changed
- Renamed from Felipe to Brain.
- Data moves automatically from `~/.felipe` to `~/.brain`.

[0.17.2]: https://github.com/nissimcoh/brain-assistant/releases/tag/v0.17.2
[0.17.1]: https://github.com/nissimcoh/brain-assistant/commit/0b05aba
[0.17.0]: https://github.com/nissimcoh/brain-assistant/commit/d85aa58
[0.16.1]: https://github.com/nissimcoh/brain-assistant/commit/7c01143
[0.16.0]: https://github.com/nissimcoh/brain-assistant/commit/67ec478
[0.15.0]: https://github.com/nissimcoh/brain-assistant/commit/3891d49
