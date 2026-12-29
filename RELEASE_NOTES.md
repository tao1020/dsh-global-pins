# v1.9.0

- Automatic sidebar badges show readable project and module names on up to two lines at the same 18 px height. Manual aliases, colors and filters are preserved.
- Conversations lose their pin after five days of inactivity. Background bookkeeping does not extend the deadline. Unpinning does not delete the conversation or change its workspace.
- On DSH 0.4.1-alpha.1, adding a folder inside the installation directory now warns that updates can replace its files. Only an explicit confirmation retries the same folder, once. Canceling leaves it unopened.
- Ordinary folders, older hosts and tool permissions are unchanged.

# v1.8.0

- Open Activity to find conversations waiting for input, failed runs, unread replies and running tasks across workspaces. Each conversation appears once.
- Finished replies stay in Activity even when no answer is required. Keep the end of the latest reply in view for 0.8 seconds in the focused window, or right-click to mark it as read. Hovering over a preview or scrolling past does not count.
- These extra reminders last only in the current window. Reloading restores the status reported by DSH. Clearing a local reminder automatically does not change shared reading state.
- Use the back arrow to return to the previous conversation, or press Cmd/Ctrl+F with an empty search to switch among recent visits. Pins, Recent, Activity and Workspaces each remember their scroll position.
- The transparent toolbar blends into the desktop sidebar. Project labels line up and conversation titles stay on one line. Restart DSH after updating.

# v1.7.1

- On hosts with native search, keep supplemental matches in memory instead of writing a second plaintext index. Existing caches are not deleted; keep them private.
- Apply session filters before reading logs. Exclude side and subagent sessions, approvals, tool data and reasoning. Cancel stale requests when the scope or native service changes.
- Limit previews to the latest 512 events. Skip supplemental reads and previews for logs over 8 MiB or of unknown size. Report partial coverage and count matches rather than neighboring messages.
- Restart DSH after updating so the Host and sidebar use the same version. Older hosts without the native service retain the compatibility index.

# v1.7.0

- Global search now streams results from the DSH native search service when available. Pinyin initials, cross-message terms and typo matching use the compatibility index on demand. Older hosts retain local search.
- In-conversation find adds indexed history to visible matches. Both search entry points load and highlight the matched message and report navigation failures.
- Edit workspace folders and names with the native DSH dialog when permitted. Recent now offers three calendar days separately from three working days.
- Includes the session ID search, grouped navigation and restore fixes prepared for v1.6.0 below.
- Restart DSH after updating so the Host and sidebar run the same version. Keep both search caches private; they can contain plaintext conversation text. Older messages without user source metadata may not appear in native search.

# v1.6.0 (included in v1.7.0)

- Find loaded conversations by full session ID or a prefix of at least six characters. Page through local results beyond the first 50 and keep the selection when message hits arrive.
- Changing the query or selection during archive restoration no longer opens the old result. Retry message search separately from restoration.
- Use Alt+Up or Alt+Down to move a conversation within its group. Rapid fold changes preserve earlier clicks. History errors are distinct from reaching the oldest message.
- Tested on Node 22 against DeepSeek Harness 0.4.0-alpha.2. The local search index contains plaintext; keep it private.

# v1.5.3

- Declare compatibility with DeepSeek Harness 0.4.0-alpha.1 (`engines.dsh: ^0.3.0-rc.4 || ^0.4.0-alpha.1`). No runtime code changes.
- All 219 automated tests pass on Node 22 against the installed DSH 0.4.0-alpha.1 host packages.

# v1.5.2

- Message search hits now jump straight to the matched message: older history is loaded through the Host session binding, the chat node for the matched event seq is located, collapsed process groups are revealed, and the whole message flashes while matched terms stay highlighted. If the message is not found, the search preview remains available.
- Clicking an archived conversation in the global search restores it to its workspace before opening; a rejected restore keeps the search palette open and shows the reason inline.
- The conversation header magnifier is an in-conversation find bar again: it searches only the current conversation, shows the match counter, switches between matches with Enter/Shift+Enter, closes with Escape, and can load older messages through the Host session API.
- The Cmd/Ctrl+F shortcut and the sidebar magnifier still open the global search palette.

All 219 automated tests pass on Node 22, plus Prettier, syntax checks and package dry-run. Tested against DeepSeek Harness 0.3.0-rc.3.

# v1.5.1

- Split `@local/session-title-format` back into its own bundle. Global Pins keeps the sidebar, search, workspace navigation and native context menu actions; install the standalone title plugin alongside it when automatic main-line titles are wanted.
- Global Pins no longer disables the shipped title provider, injects `llm` / `sessionTitle`, or carries the title modules and configuration; its metadata, locales and README are restored to describe Global Pins only.
- Upgrading from v1.5.0: reinstall the standalone `@local/session-title-format` plugin if you still want main-line session titles.

All 214 automated tests pass on Node 22, plus Prettier, syntax checks and package dry-run. Tested against DeepSeek Harness 0.3.0-rc.2.

# v1.5.0

- Right-click a conversation to mark it read or unread, copy its Session ID, or fork it. Reading state stays synchronized with the Host, follows `sessionStatus/mark` permissions, and is hidden for archived conversations; clipboard copy confirms in the sidebar and keeps the legacy fallback.
- Right-click a pinned or recent conversation and choose "Go to workspace" to unhide, expand, focus and flash its workspace.
- Merge the standalone `@local/session-title-format` plugin into Global Pins. Automatic titles stay `[<project>]<task>` without numbers; local follow-ups do not replace the main line, manual renames stay pinned, and a sustained move to another project needs three supporting new messages. Details are in `docs/TITLES.md`.
- The bundle now disables the shipped free-form title provider (`optional-session-title-all-prompts`) and carries the title configuration in `cordis.patch.yml`. Uninstall the old `@local/session-title-format` bundle before enabling this version so only one provider is registered.
- Plugin metadata, locale descriptions and README updated for the combined sidebar and title capabilities.

All 268 automated tests pass on Node 22 (including the 51 title tests), plus Prettier, syntax checks and package dry-run. Tested against DeepSeek Harness 0.3.0-rc.2.

# v1.4.0

- Project badges, one-line titles, local aliases and delayed conversation previews replace permanent timestamps. Existing session titles are not rewritten.
- Pins and Recent are shortcuts. Workspace rows remain in place. Recent defaults to seven calendar days; custom groups, fixed-first sorting, workspace order, visibility and folds are configurable.
- Select multiple conversations with Cmd/Ctrl-click, Shift-click or the context menu. Bulk archive requires confirmation, skips active work and reports refusals without stopping any activity.
- Local settings support JSON export/import and revision-checked writes. Back up the settings file privately; never back up the plaintext search cache.
- Search supports project/workspace/date filters, pinyin initials, approximate matches and message context navigation. DSH 0.3.0-rc.1 can open a session but cannot scroll to a message; navigate hits in the preview instead. Older local search caches rebuild once on upgrade.
- Search titles and chat text locally with Cmd/Ctrl+F. Exact phrases rank ahead of scattered matches. All shows each conversation once; title and content filters can both include the same conversation.
- The private local cache contains **plaintext** user and assistant text. Do not share it. Unlike the earlier development build, this version excludes tool calls, tool output, reasoning and subagent sessions.
- The sidebar follows the host's light and dark themes. On desktop, hover or focus a row to reveal pin and archive actions.
- Click a workspace title to toggle its sessions, or collapse and expand all workspaces at once. Pins and Recent stay independent.
- Add workspace opens the native folder picker when available. Cancel leaves the workspace list unchanged.

# v1.3.0 (development snapshot, superseded by v1.4.0)

- There is one search now. Cmd/Ctrl+F (or the magnifier in the conversation header) opens the sidebar
  search palette and focuses its query field, instead of a second, transcript-only find bar. The old bar,
  its match stepping, its highlight colours and its "load earlier messages" button are gone, so a search
  never pages older history in behind your back.
- The palette finds conversations by their display title as well as by message content, and it indexes
  the tool calls a session made (tool name plus the first 400 characters of the arguments). Tool results
  are left out on purpose: they are the bulk of a log, and holding them would multiply the memory the
  local index keeps.
- One answer now carries up to 50 conversations instead of 20, and pressing Cmd/Ctrl+F while the palette
  is open refocuses the field instead of throwing the query away.

All 103 automated tests pass on Node 22, prettier and syntax checks pass. The new checks drive the chord
and the header trigger through the VM harness, and cover tool-call indexing, title-only matches and
argument clipping; two older recent-window tests were made weekday-independent after failing only on
Mondays. The real layout, focus order and desktop key handling still need a visual check.

# v1.2.0

- The search overlay is now a bottom-tabbed palette instead of one merged list: the query field sits on
  top, results fill the middle, and a row of category tabs (All, Chats, Workspaces, Content) closes the
  panel. Each tab shows how many rows it holds; picking one shows only that category, and only All keeps
  the small "Chats"/"Workspaces"/"Content" headings. A category with no hits says so rather than showing
  an empty list.
- Workspace-name matches are their own category now, so "chats" means the conversation title matched.
- Every query term is marked in the result title and snippet with an underline, and arrow keys cycle the
  tabs while one is focused.
- Keyboard selection and Enter follow the selected tab instead of the merged list, so opening a result
  never jumps to a row from another category.

All 97 automated tests pass on Node 22, prettier and syntax checks pass. The new test drives tab counts,
per-category filtering, the empty-category note, term marking and Enter inside a tab through the VM
harness; the real layout, tab wrapping at narrow widths and paint still need a desktop look.

# v1.1.0

- The sidebar header is now one banded toolbar with a "Global pins" / "Recent" tab pair, so the two
  lists read as a switch instead of stacked sections. The active tab is an inset pill on the toolbar
  surface and each section keeps its own bordered heading band below it.
- Add in-conversation find: a magnifier in the conversation header, or Cmd/Ctrl+F inside a session,
  searches the open conversation. Matches are painted with the CSS Custom Highlight API, the current
  match in a second colour; Up/Down or Enter and Shift+Enter step through matches with wraparound, the
  counter reads n/total, and "load earlier messages" pages older history in when the snapshot does not
  hold it yet. Escape closes and clears every highlight, switching sessions clears them, and the
  shortcut never fires while Alt or Shift is held.
- Search now reaches conversation content, including Chinese text. The plugin keeps its own index in the
  Host: it reads every session log under the Harness session directory (archived conversations included,
  subagent runs excluded) on first use, then extends entries incrementally and rescans every 20 seconds.
  No deployment setting has to be enabled — the previous build depended on the session-query index, which
  a profile or deployment can switch off, and whose FTS5 `unicode61` tokenizer cannot split Chinese text,
  so a phrase like `海悦花园` never matched anything.
- Matching is a case-insensitive substring test, so a Chinese phrase works exactly as typed and English is
  case-insensitive; several space-separated words must all appear. Queries are clamped to 200 UTF-16 units
  (was 500, which the Host transport cannot carry reliably).
- Add an "Include archived" switch at the right end of the search field. It is on by default (archived
  conversations are findable) and remembered in this browser; with it off, rows archived in the sidebar
  drop out of both the name and content groups. Archived hits carry an "Archived" chip.
- Instant name and workspace matches still work while the index is being built; the status line reports
  indexing progress instead of spinning on "searching" forever. Each search counts the matches in a
  conversation and orders results by last update, then by hit count.
- The status area distinguishes building, no matches, failures and (no longer) a disabled index.

All 96 automated tests pass on Node 22 (Electron's bundled runtime), including a new `search.js` suite and
Host route tests. Verified against this machine's real data: 431 session logs, 202 indexed after excluding
229 subagent runs, `海悦花园` finds the conversation it was typed in, `TKE` finds 56, `changefeed` finds 20,
each search takes about 1ms. Not yet validated in the running desktop app.

# v1.0.7

- Archiving a conversation that still owns live work now asks once instead of failing. Harness
  refuses the archive with `workspace/session-active`; the plugin reads which work it named (a
  running turn, a subagent, a background job, a scheduled task) and opens a confirmation that
  lists it, naming each scheduled task. Cancelling is the focused choice and stops nothing.
  Confirming retries the archive with `stopActivity`, which cancels the turn, its subagents and
  background jobs and deletes that conversation's scheduled tasks — those deletions cannot be
  undone, so the dialog says so. Both the row's archive button and the right-click menu go
  through the same confirmation.
- Activity comes from the Host error's structured `details.activity`; if a carrier drops that
  payload, the stable refusal text still names the kinds instead. Failures unrelated to active
  work keep showing their own message.

All 75 automated tests pass on Node 22. Syntax and package checks pass. The four new tests drive
the refusal, the confirm, the cancel path and the text-only fallback through the VM harness; they
do not prove the dialog's real layout, focus order or the deletion of a real scheduled task. The
user has not yet confirmed this dialog in the desktop app.

# v1.0.6

- Add a "Recent" section under the global pins. Conversations used today that are not pinned
  collect there newest-first from every workspace, so a new conversation is reachable without
  opening its workspace. The list refreshes at local midnight and when the window becomes visible
  again, so yesterday's unpinned conversations fall back into their own workspace. Rows there
  cannot be dragged or moved up/down; rename, fork, archive/restore and pin still work.
- "Today" means the local calendar day of the `updatedAt` value Harness exposes to plugins, so a
  conversation created earlier but used today also counts as recent. Pinned, archived and blank
  conversations never enter the section.
- The "Global pins" heading now has the same fold triangle as workspace headings, and folding
  keeps the clicked heading where it was on screen instead of jumping the list to the top.
  Collapsed sections keep only a small gap, so several folded workspaces stay compact.

All 71 automated tests pass on Node 22. Syntax, formatting and package checks pass. The user has
not yet confirmed the recent section, the fold buttons or the tighter spacing in the desktop app;
the VM tests do not prove real layout, scroll anchoring or paint.

# v1.0.5

- Add a target button beside the magnifier that jumps to the current session. It expands that
  session's workspace when folded, turns on archived rows when the session is archived, scrolls
  the row to the middle and flashes it once.
- Give every section heading a translucent grey glass band, slightly darker than the sidebar
  background, so the pinned block and each workspace are easier to tell apart. Conversation rows
  keep their normal background instead of a white card.
- Shrink conversation rows to 13px text on 32px tracks so more sessions fit without clipping
  titles or actions.

All 65 automated tests pass on Node 22. Syntax and formatting checks pass. The user confirmed
the locator, the glass section band and the compact rows in the desktop app; the VM tests do not
prove real layout or paint.

# v1.0.4

- Add a search overlay behind the magnifier beside the "Global pins" heading. It searches conversation titles and workspace names locally, then the Host message-content index, with the same 20-result bound as the native browser.
- Title matches list first under a small "Sessions" heading in last-updated order; content-only hits follow under a "Content" heading with a snippet, and duplicates appear once. Queries are trimmed, stripped of NUL and clamped to 500 UTF-16 units; typing is debounced by 250ms and superseded or closed requests abort. When a deployment turns the session-query index off (openAt "never"), the overlay keeps the name matches and shows a short note instead of a failure.
- Up/Down select, Enter opens the highlighted conversation and closes the overlay, Escape closes and returns focus to the magnifier, and Tab stays inside the dialog. Loading, empty, error and "narrow your search" states are announced.
- Archived conversations and blank drafts stay out of results.

All 62 automated tests pass on Node 22. Syntax, formatting, package checks, and independent engineering review pass. Automated tests exercise the VM harness only; the real overlay layout, snippets from the Host index, and focus behavior in the desktop app still need the user's visual confirmation.

Download the `.tgz` asset and install its URL in Harness. Tested with DeepSeek Harness 0.2.1-rc.5. No build step is needed.

This plugin replaces the workspace browser. The native search dialog's filter tabs, saved searches and result grouping, workspace tree mode, custom row slots, child-activity/scheduled-task indicators, and approval/question badges are not preserved; see README compatibility limits. Sorting preferences are browser-local. Disable the bundle to restore the original browser.

# v1.0.3

- Running conversations show a continuously animated spinning ring on the row's right instead of the faint "◌" glyph before the title.
- While running, the ring is the only trailing control until the row is hovered or focused; then the pin and archive buttons take its place in the same 48px slot, so the title never shifts.
- Remove the per-row three-dot button. The same action menu (rename, fork, archive/restore, move up/down) stays on right-click or Shift+F10 / the context-menu key, with keyboard navigation, Escape focus restoration, and focus-out dismissal.
- Rename still opens with the whole title selected, so typing replaces it directly.

All 54 automated tests pass on Node 22. Syntax, formatting, package checks, and independent engineering review pass. The user confirmed the spinning ring, hover swap, right-click menu and whole-title selection in the desktop app; automated hook tests alone do not prove real animation timing or hit-testing.

Download the `.tgz` asset and install its URL in Harness. Tested with DeepSeek Harness 0.2.1-rc.5. No build step is needed.

This plugin replaces the workspace browser. Content search, workspace tree mode, custom row slots, child-activity/scheduled-task indicators, and approval/question badges are not preserved; see README compatibility limits. Sorting preferences are browser-local. Disable the bundle to restore the original browser.

# v1.0.2

- Fix session rename dependency injection and edit titles directly in their conversation row. Enter saves, Escape cancels, and failures preserve the draft.
- Share the action menu between right-click and the ellipsis, with keyboard navigation and focus restoration.
- Restore small pin/archive actions and full-row hover highlighting without changing selected-row behavior.
- Preserve global pins, drag insertion hints, sorting, workspace membership, and completion-unread dots.

All 50 automated tests pass on Node 22. Syntax, formatting, and independent engineering review pass. The user confirmed the repaired desktop interactions work before approving this release; automated hook tests alone do not establish end-to-end visual coverage.

Download the `.tgz` asset and install its URL in Harness. Tested with DeepSeek Harness 0.2.1-rc.5. No build step is needed.

This plugin replaces the workspace browser. Content search, workspace tree mode, custom row slots, child-activity/scheduled-task indicators, and approval/question badges are not preserved; see README compatibility limits. Sorting preferences are browser-local. Disable the bundle to restore the original browser.
