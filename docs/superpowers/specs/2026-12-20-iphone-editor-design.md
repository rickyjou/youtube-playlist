# iPhone editor — design

Date: 2026-12-20 · Status: draft for approval

## Intent

Users on iPhone (Chrome for iOS, which runs on WebKit) report that they can't do
on their phone what they do on desktop: paste a YouTube playlist link and get a
share link. Almost everyone's job is just that: **paste a playlist, then share
the link**. Trimming a clip's start/end is rare.

Today the iPhone gets the desktop editor as-is. There is no responsive CSS, the
start/end row wraps across several lines in portrait, and the share step has
three weak spots on iOS:

- **Copy:** no fallback if the clipboard API is missing or refuses, and no
  success feedback.
- **Open in New Tab:** `window.open` is unreliable in Chrome for iOS, and it's
  the wrong action on a phone.
- **Generate:** the shortener request has no timeout, so the button can stay on
  "Generating..." forever.

The emulated WebKit iPhone could not reproduce a hard failure, so the design
removes all three weak spots.

## Goals

- On iPhone, the editor is a new phone-first screen (mockup **B**): **1 · Paste
  playlist**, then **2 · Share**. The share link is made automatically right
  after a successful Load, with large **Share…** and **Copy** buttons.
- A compact video list below the share card: one line per video (thumbnail,
  title, clip length). Tapping a row expands it in place to show Start and End,
  each on one line, plus move up/down and delete.
- A link made on iPhone is byte-for-byte the same format as one made on desktop.

## Non-goals

- Shared-link player page on iPhone. Out of scope, including the known iPhone
  bug where "Go fullscreen" crashes because `requestFullscreen` doesn't exist
  on iPhone. That's a separate follow-up.
- YouTube Shorts links (`/shorts/ID`). They're rejected today on all platforms,
  and fixing that means changing the shared parser.
- The advanced JSON editor and the video preview player are left out of the
  iPhone editor.
- iPad and Android keep the desktop layout.
- Fixing HTTPS on `go.apexarkai.com`. Port 443 doesn't answer today, so short
  links are `http://` only. That belongs to the shortener service, not this
  repo; it's listed here so it isn't forgotten.

## Anti-goals

- Any behavior change for desktop users. The desktop components (`PlaylistView`,
  `AddClipInput`, `ShareLink`, `RawJsonPanel`) and the `lib/` helpers keep their
  behavior; existing tests pass unchanged.
- A second copy of the playlist state, saving or metadata fetching. Those stay
  in `App.jsx` (see the two gotchas in CLAUDE.md).

## Approaches considered

1. **New `MobileEditor` component + one branch in `App.jsx` (chosen).** It
   reuses App's state and handlers and the `lib/` helpers, so desktop runs the
   same code as today.
2. **Responsive CSS on the existing components.** Rejected: it edits the
   desktop components, and CSS alone can't auto-make the link after load.
3. **Separate mobile page/build.** Rejected: it duplicates state, saving and
   fetching, which means more code and more bug surface.

## Design

### Detection (in `App.jsx`)

- New export `isIPhone(nav = navigator)` in `lib/platform.js`:
  `/iPhone|iPod/.test(nav.userAgent)`. Additive only; `isIOS` is unchanged.
- It is evaluated once, at first render (`useState` initializer). Landscape
  iPhone still counts as iPhone. iPad reports itself as a Mac, so it stays on
  desktop.

### Changes to `App.jsx` (the only existing file whose behavior is touched)

- In the editor branch:
  - **iPhone:** render `<MobileEditor …>` in place of
    `{player}` + `.page-sections`.
  - **Otherwise:** exactly today's JSX.
- Add a root class `iphone` on iPhone, so phone-only CSS can shrink the
  three-line `h1` in the top bar. The title text, theme toggle and footer are
  unchanged.
- `MobileEditor` receives `playlist`, `metadata`, `totalSeconds`, `apiKey` and
  the existing handlers: `handleAddClips`, `handleLoadPlaylist`,
  `handleUpdateClip`, `handleDeleteClip`, `handleMoveClip`.
- No player is mounted on iPhone, so `playbackErrors` stays empty there. Clip
  warnings still come from metadata via `describeClipProblem`.

### `components/MobileEditor.jsx` (new)

**1 · Paste playlist**
- Reuses `AddClipInput` unchanged, restyled by phone-only CSS: 16px input to
  stop iOS zoom on focus, full-width.
- `MobileEditor` wraps `onLoadPlaylist` / `onAddClips` so that, after a
  successful Load or Add, it also starts making the share link.
- Error and unplayable-video messages come from `AddClipInput` as on desktop.

**2 · Share card**

| State | Shows |
|---|---|
| Empty playlist | "Paste a playlist above to get a share link." |
| Saved playlist on open, no link yet | Summary + **Get share link** button. No auto-generate on page open, to avoid making a short link per visit. |
| Generating | Summary + "Making link…" |
| Ready | Summary + link (read-only, selectable) + **Share…** (primary) + **Copy** |
| Playlist edited after link made | Link hidden + **Update share link** button |

- Summary line: "N videos · H:MM:SS" (`formatTime`).
- **Generating:**
  - Check the playlist with `isValidPlaylist`; on failure show the same message
    as desktop.
  - Build the long URL with `buildShareUrl`.
  - Shorten with `shortenUrl`, raced against a 10 s timeout that lives in
    `MobileEditor` (`lib/urlShortener.js` is untouched). If the timeout wins or
    shortening fails, use the long URL and show "Couldn't shorten link —
    showing full link".
  - A result that arrives after the playlist changed is dropped (request
    counter), so a stale link is never shown.
- **Auto-copy:** the made link is copied to the clipboard automatically.
  - iOS only allows clipboard writes during the user's tap (transient user
    activation), and the link is ready only after the playlist fetch and the
    shortener, which is too late for a plain `writeText`. So the copy starts
    synchronously in the tap:
    `navigator.clipboard.write([new ClipboardItem({ 'text/plain': linkBlobPromise })])`.
    The promise resolves with the link once it's made.
  - Which taps start it:
    - **Load / Add:** `MobileEditor` listens for the form's `submit` event on
      a wrapper element (`onSubmit` bubbles from the reused `AddClipInput`,
      unchanged), still inside the tap.
    - **Get share link / Update share link:** the button's own click.
  - If the load or link-making fails, the promise rejects and the clipboard is
    left alone.
  - "✓ Link copied" is shown only after `clipboard.write` resolves. If it's
    missing (`ClipboardItem` undefined) or rejects, there is no claim of
    success: the link shows with "Tap Copy to copy the link."
- **Share…:** `navigator.share({ url })`. The button is hidden when
  `navigator.share` doesn't exist. `AbortError` (user cancelled) is ignored.
- **Copy** (always shown with a ready link, so the user can re-copy after
  putting something else on the clipboard):
  - Try `navigator.clipboard.writeText`.
  - If it's missing or rejects, select the read-only input and run
    `document.execCommand('copy')`.
  - On success show "✓ Copied" for 2 s. If both fail: "Couldn't copy — press
    and hold the link to copy it."

**Videos (optional trim)**
- One row per clip: thumbnail, title (ellipsis), clip length (`end - start`),
  ⚠ when `describeClipProblem` flags it.
- Tapping a row toggles it open; one row is open at a time.
- An open row shows:
  - Start: `[min] : [sec] Reset`
  - End: `[min] : [sec] Reset` (resets to the video's full duration)
  - ↑ ↓ Delete
- Time inputs reuse `TimeField` from `PlaylistView.jsx`. Its only change is
  adding `export`, with no behavior change. Phone CSS gives the inputs 16px
  text and ≥ 40px tap targets.

### Styles

- New `components/MobileEditor.css`, imported only by `MobileEditor.jsx`. Every
  rule is scoped under `.iphone` or `.mobile-editor`, so desktop is unaffected.
- Uses the existing CSS variables, so dark mode works.
- Assumes a 320–430px portrait width with no horizontal scroll.

## Testing

- **Unit (vitest + Testing Library):** `MobileEditor.test.jsx` covers:
  - auto-generate after Load
  - auto-copy starts in the submit/click with a `ClipboardItem` whose promise
    resolves to the final link
  - "Link copied" only after `clipboard.write` resolves
  - the "Tap Copy" hint when `ClipboardItem` is missing or `write` rejects
  - the clipboard is untouched when Load fails
  - no auto-generate on open
  - stale result dropped
  - 10 s timeout → long URL
  - Share… calls `navigator.share`, and is hidden without it
  - Copy via clipboard, Copy via the `execCommand` fallback, Copy failure
    message
  - "Update share link" after an edit
  - row expand/trim/delete calls the handlers
- **`platform.test.js`:** `isIPhone` with iPhone, iPad and desktop user agents.
- **`App.test.jsx`:** an iPhone user agent renders the mobile editor; the
  default renders desktop. Existing tests must pass unchanged.
- **Loop until green — Playwright WebKit, `devices['iPhone 15']` (and
  `iPhone SE` for 320px), local dev server, YouTube API and shortener
  mocked.** Paste a playlist URL → link appears automatically → Copy shows
  Copied → Share calls `navigator.share`. Repeat with:
  - clipboard API removed
  - clipboard rejecting
  - `navigator.share` missing
  - shortener hanging (falls back at 10 s)
  - shortener failing

  Screenshots are checked at 320 and 390px for wrapping or overflow. Each loop
  pass fixes what fails and re-runs the unit tests, then the WebKit run.
- **Final check is manual, on a real iPhone in Chrome, after deploy.** It is the
  only way to confirm auto-copy, because emulators don't enforce iOS's
  user-activation rule for the clipboard. Pushing
  to `main` deploys, so push only when asked.

## Calls made by the designer (check these)

- iPhone detection by user agent, not screen width; landscape iPhone also gets
  the mobile editor.
- Auto-make the link only right after Load/Add, not on page open.
- Auto-copy rides on the Load/Add tap (or the Get/Update link tap) via a
  promised `ClipboardItem`. The Copy button stays for re-copying.
- 10 s shortener timeout, mobile only.
- Reuse `AddClipInput` and `TimeField` rather than rewriting them; the only
  edit to `PlaylistView.jsx` is adding `export`.
- No preview player and no JSON editor on iPhone.
