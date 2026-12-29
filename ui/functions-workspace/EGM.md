# Functions Workspace

## Overview

The Functions Workspace is the browser side of the console's Edge Functions pages. `List` shows the functions of one environment with the runtime on and off switch, `AddFunction` and `FileEditor` write or replace a function's files and deploy them, `Overview`, `Logs` and `TestPanel` show gateway metrics, runtime output and one test call, and `Secrets` and `Settings` manage function secrets and per function configuration.

The workspace renders with no component library, no browser default controls and no inline style, because the console's content security policy refuses both a runtime style sheet and a style attribute; `Editor` builds code editing from a textarea over a highlighted copy, and `highlight.ts` and `chart.ts` supply tokens and SVG geometry as plain data. The rules a deploy must satisfy (file names, entry file, file count) are enforced in pure functions in [deploy.ts](./deploy.ts) that mirror the server's checks, so a request is checked in the browser with the same limits the server applies.

A deploy goes to the functions route, which starts the new version in the runtime before it goes live and refuses it with 422 and the runtime's own words when it cannot start. Files written `../_shared/name.ts` travel in the deploy body's `shared` record, and the templates are complete starter projects, including shared files.

## Interface

### Pages and panels

- [ui/functions-workspace/List.tsx:List] One environment's functions: runtime state chip, turn on or off switch, search, sort choice and direction, refresh, rows with the URL and a copy button.
- [ui/functions-workspace/AddFunction.tsx:AddFunction] Two ways to add a function: in the editor from a template, or a deploy command for a whole project folder; `guard` wraps every change.
- [ui/functions-workspace/Code.tsx:Code] The running version's files: a tree plus `FileEditor` when every file loaded, else a read only viewer with a notice about oversized files.
- [ui/functions-workspace/FileEditor.tsx:FileEditor] Editable files of one function: add, rename and delete files, name and Verify JWT fields for a new function, deploy bar; reports `Deployed` with `boot_check`.
- [ui/functions-workspace/Overview.tsx:Overview] Gateway numbers for one function: invocation totals, 5xx and 4xx rates, response time charts, errors since the last deploy, runtime usage per worker.
- [ui/functions-workspace/Logs.tsx:Logs] Calls to one function, its own output when the runtime reports it, otherwise the environment output; range, errors only, search and Live controls.
- [ui/functions-workspace/Secrets.tsx:Secrets] Environment function secrets: add or replace rows with `.env` paste, a list with HMAC digests, delete, and the default secrets table.
- [ui/functions-workspace/Settings.tsx:Settings] Per function: Verify JWT switch, invoke snippets per client language with an optional publishable key, local deploy command, delete with name confirm.
- [ui/functions-workspace/TestPanel.tsx:TestPanel] Modal drawer that sends one request to the function from the browser with the environment's publishable key; shows status, headers and body.
- [ui/functions-workspace/Editor.tsx:Editor] Code editor: a textarea with transparent text over a highlighted copy and a line number column, one scroll container for all three.

### Shared controls ([kit.tsx](./kit.tsx))

- [ui/functions-workspace/kit.tsx:Choice, Tabs, Segmented] Popup combobox with arrow keys, Home, End, Enter, Escape and Tab; tabs with the WAI tabs pattern; a radiogroup row of buttons.
- [ui/functions-workspace/kit.tsx:CopyButton, Chip, Notice, Problem, Nothing] Clipboard copy button with a Copied state, toned chip, status or alert notice, failed request box with an optional retry, empty block.
- [ui/functions-workspace/kit.tsx:ConfirmByName] Delete confirmation that needs the exact name typed.

### Hooks ([live.ts](./live.ts))

- [ui/functions-workspace/live.ts:useLive] Abortable load hook: keeps the previous data on screen until the new answer arrives, optional `every` milliseconds self reload, `refresh`.
- [ui/functions-workspace/live.ts:useDebounced] The value after it has stopped changing for `delay` milliseconds, default 300.

### Pure logic

- [ui/functions-workspace/deploy.ts:FILE_PATH, FUNCTION_NAME, SHARED, MAX_FILES] File path and function name patterns, the `../_shared/` prefix, and the 500 file cap.
- [ui/functions-workspace/deploy.ts:collides, fileNameError] Folder collision test, and the problem with a typed file name or `''` when it is fine.
- [ui/functions-workspace/deploy.ts:Built, buildDeploy] Splits own and shared files and returns the deploy body, or why it cannot be sent.
- [ui/functions-workspace/deploy.ts:rename, checkText] A file renamed in place; the words for a deploy answer's `boot_check`.
- [ui/functions-workspace/editing.ts:Edit, tab, enter, lineCount] Keyboard edits as pure functions: Tab indents, Shift+Tab unindents, Enter keeps indentation and splits bracket pairs.
- [ui/functions-workspace/env.ts:Pair, parseEnv, looksLikeEnv] Reads pasted `KEY=value` text the way a `.env` file is written; tells env-like paste from plain text.
- [ui/functions-workspace/highlight.ts:Kind, Token, languageOf, tokenize, lines] Small tokenizer for TypeScript, JavaScript and JSON; tokens grouped per line for the viewer.
- [ui/functions-workspace/format.ts:ago, bytes, milliseconds, percent, clock] Plain text for ages, sizes, durations, percentages and 12 hour clock time.
- [ui/functions-workspace/format.ts:FunctionRow, SortKey, visibleFunctions] One function's list row; filter by name and sort by name, created or updated.
- [ui/functions-workspace/tree.ts:TreeRow, treeRows] File names as tree rows: folders first, then files, alphabetical.
- [ui/functions-workspace/chart.ts:Bar, bars, line] Bar geometry and polyline point strings for the metrics charts.
- [ui/functions-workspace/snippets.ts:Language, LANGUAGES, KEY_PLACEHOLDER, projectUrl, snippet] Client languages, the key placeholder, the project URL behind a function path, and the per language call example.
- [ui/functions-workspace/templates.ts:Template, TEMPLATES] Four complete starter projects: hello, webhook, supabase-js and cors, each with files and a Verify JWT default.
- [ui/functions-workspace/types.ts:RuntimeState, Range, RANGES, Metrics, Usage, Output] Runtime and range types plus the server answers the pages render.
- [ui/functions-workspace/types.ts:Point, Call, SourceFile, SecretRow, DefaultSecret, ApiKey, UsagePoint, OutputLine] Row types for metrics points, calls, source files, secrets, keys and usage points.
- [ui/functions-workspace/types.ts:usageNote, mebibytes, cpuTime, share] The Usage note when there is nothing to draw, and number formatting.

## Invariants

- [ui/functions-workspace/deploy.ts:FUNCTION_NAME] A function name is 1 to 64 characters of letters, digits, `-` and `_`, starting with a letter or digit.
- [ui/functions-workspace/deploy.ts:FILE_PATH] A file path is at most 200 characters, only letters, digits, `.`, `_`, `-`, `@`, `+` and `/` between folders, no `.` or `..` segment; shared files start with `../_shared/`.
- [ui/functions-workspace/deploy.ts:buildDeploy] A deploy needs an `index.ts` or `index.js`, carries at most 500 files own plus shared, every path must match `FILE_PATH`, and no name may be both a file and a folder.
- [ui/functions-workspace/deploy.ts:collides] A new file name must not be a folder of another file, or sit inside one (`lib` next to `lib/util.ts`).
- [ui/functions-workspace/FileEditor.tsx:FileEditor] Deploy is disabled while a deploy runs or there are no changes; while dirty the page warns on unload and the deploy bar says changes are not deployed.
- [ui/functions-workspace/FileEditor.tsx:deploy] A 422 answer is shown with the runtime's own words as a failed start; the deploy route starts the new version before it goes live and refuses it if it cannot start.
- [ui/functions-workspace/Editor.tsx:keys] Editing keys are ignored while an input method composition runs (`isComposing` or keyCode 229).
- [ui/functions-workspace/Editor.tsx:keys] Escape followed by Tab leaves the editor.
- [ui/functions-workspace/Editor.tsx:apply] An edit that changes nothing must not touch the text or the browser's undo history.
- [ui/functions-workspace/Editor.tsx:HIGHLIGHT_LIMIT] Text over 150000 characters is highlighted as plain, not tokenized.
- [ui/functions-workspace/env.ts:parseEnv] A name given twice keeps its last value, as a shell would.
- [ui/functions-workspace/Secrets.tsx:Secrets] A paste of more than 100 pairs keeps the first 100 and leaves the rest out with a note; rows added by hand are not capped in the editor, so a save of more than 100 secrets is refused by the server's 100 secret limit; a duplicate name, or a row with only a name or only a value, is invalid.
- [ui/functions-workspace/Secrets.tsx:Secrets] A secret value is written once and never read back; the digest is an HMAC with a key that belongs to this environment; names at most 128, values at most 65536 characters.
- [ui/functions-workspace/live.ts:useLive] Answers that arrive after the request was aborted change no state; a reload keeps the old data on screen until the new ones arrive.
- [ui/functions-workspace/kit.tsx:ConfirmByName] The destructive button stays disabled until the typed name equals the function name.
- [ui/functions-workspace/Logs.tsx:Logs] At most 200 calls or output lines per request; statuses 500 and above render bad, 400 to 499 warn.
- [ui/functions-workspace/TestPanel.tsx:send] The test request times out after 160 seconds, omits credentials, and the body shown is cut at 200000 characters.
- [ui/functions-workspace/TestPanel.tsx:TestPanel] The modal keeps keyboard focus inside (siblings inert); Escape closes it unless a list inside used the key first; focus returns to the opener.
- [ui/functions-workspace/format.ts:visibleFunctions] Sort ties are broken by name.
- [ui/functions-workspace/chart.ts:bars] The largest value, or an explicit scale so a second series shares the first one's scale, fills the box.

## Side Effects

- [ui/functions-workspace/Code.tsx:Code] GET `{path}/functions/{name}/source` with an AbortSignal, reloaded when the function's `updated_at` changes.
- [ui/functions-workspace/FileEditor.tsx:FileEditor] PUT `{path}/functions/{target}` with `{files, shared, verify_jwt}` to deploy; adds a `beforeunload` listener on window while dirty.
- [ui/functions-workspace/Logs.tsx:Logs] GET `{path}/functions/{name}/logs`, `{path}/logs?source=functions` and `{path}/functions/{name}/output`, limits 200; polls every 5000 ms while Live is on.
- [ui/functions-workspace/Overview.tsx:Overview] GET `{path}/functions/{name}/metrics` and `{path}/functions/{name}/usage` with a range; refreshes every 30000 ms.
- [ui/functions-workspace/Secrets.tsx:Secrets] GET and PUT `{path}/function-secrets`; the PUT body carries `{secrets}`, null deletes a name.
- [ui/functions-workspace/Settings.tsx:Settings] PATCH and DELETE `{path}/functions/{name}`; GET `{path}/keys` to reveal a publishable key.
- [ui/functions-workspace/TestPanel.tsx:TestPanel] GET `{path}/keys`; a browser `fetch` to the function URL with `apikey` and `Authorization: Bearer` headers, credentials omitted, 160 second AbortSignal timeout.
- [ui/functions-workspace/TestPanel.tsx:TestPanel] Portal into `document.body`; sets `inert` on the page behind and removes it on close; a document keydown listener for Escape.
- [ui/functions-workspace/kit.tsx:CopyButton] Writes to `navigator.clipboard`; shows Copied for 1500 ms.
- [ui/functions-workspace/kit.tsx:Choice] A document mousedown listener while the popup is open, removed on close.
- [ui/functions-workspace/Editor.tsx:apply] `document.execCommand` insertText or delete, so the browser keeps its undo history and scrolls the caret into view.
- [ui/functions-workspace/live.ts:useLive, useDebounced] An AbortController per load, a `setInterval` timer while `every` is above 0, and a `setTimeout` per debounced change.

## Verification

- Run: `bun test`
