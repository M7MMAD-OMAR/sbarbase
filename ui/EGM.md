# ui

## Overview

ui is the browser console of sbarbase. The entry point applies the stored theme before the first render and renders App into #root with createRoot; App restores or awaits the Supabase session and routes to Checking, AcceptInvitation, Login or ManagementGate, and ManagementGate enforces the installation MFA policy before the Console renders. Views are role gated: team and activity need owner or admin, settings needs owner, updates, server and notifications need operator, and unavailable views fall back to projects.

Every screen talks to the management API at location.origin+'/management' through the one request function built by [ui/api.ts:api], with a single token refresh on 401, fixed refusal wording and typed errors ([ui/api.ts:ApiError], [ui/api.ts:UpdateError]). Pure view modules beside the components hold the wording, validation and state machines: capacity-view.ts, data-api-view.ts, services-view.ts, releases.ts, mail.ts, validation.ts, settings-validation.ts, theme.ts, mfa-state.ts and session-storage.ts. Console state that survives reloads lives in localStorage under 'sbarbase.management.session', 'sbarbase.theme' and 'sbarbase.updates.dismissed'.

The per-environment pages (database, authentication, services, studio, sign-in settings, signing key, SMS, SMTP, mail templates, SSO, data API, keys, deployment setup, metrics, logs) are sections rendered under Connection.tsx and its sibling components; the Edge Functions pages are the child directory functions-workspace. Operator surfaces cover updates with a poll and backoff watch engine, Telegram notifications, and server health and capacity.

## Interface

### App shell, entry and shared chrome

- [ui/main.tsx:root] Imports style.css, applies the stored theme before render, then renders App into #root with createRoot.
- [ui/App.tsx:App] Root component: restores or awaits the session, subscribes to auth state, routes to Checking, AcceptInvitation, Login or ManagementGate.
- [ui/Attribution.tsx:Attribution] GitHub repository link shown on public and signed-in screens.
- [ui/Brand.tsx:Brand, CactusArtwork] Wordmark with the 96px mark image; decorative picture with AVIF and WebP sources at 384w and 768w over an inline GIF placeholder.
- [ui/ProviderIcon.tsx:ProviderIcon] Provider SVG for 18 known names, monogram fallback otherwise.
- [ui/components.tsx:ThemeControl, ErrorMessage, Loading, Empty, Refresh, NameForm] Button cycling system, light, dark that stores and applies the choice; alert paragraph rendered when the message is non-empty; 'Loading' status paragraph; container for empty state content; secondary refresh button; name form validated by nameError, busy guarded, onSubmit receives the trimmed name.
- [ui/AwSwitch.tsx:Switch] Labelled on or off switch row: props id, checked, disabled, label, hint, onChange.
- [ui/env.d.ts:vite/client] Triple slash reference to Vite client types only; no runtime symbol.

### Management API client and session storage

- [ui/api.ts:auth] Supabase client for location.origin+'/management' with publishable key sb_publishable_sbarbase_local_management; persists the session, auto refresh on, URL session detection off.
- [ui/api.ts:Organization, Project, Environment, Api, MfaPolicy] Shared types: organization (id, name, role of owner, admin or viewer), project (id, name), environment (project plus optional state string and failure of capacity_exceeded or runtime_failed), the request function shape (path, method, body, signal) returning a promise of parsed JSON, and the MFA policy (mfa_required, epoch, needs_mfa, authorized, can_manage_policy).
- [ui/api.ts:ApiError, UpdateError] Errors carrying the HTTP status with the server's own message as serverMessage, and an update outcome (any Outcome except ok).
- [ui/api.ts:api] Builds the request function every screen shares: exchange, refusal mapping to ApiError, JSON parsing.
- [ui/api.ts:managementPolicy] Reads or patches /management/auth/v1/policy; PATCH body is {mfa_required}; throws worded errors on 403 or failure.
- [ui/api.ts:download] Returns a Download that fetches a file with session handling and returns blob plus filename from content-disposition.
- [ui/api.ts:useData] Hook that loads with an AbortSignal and exposes data, error, loading and a refresh counter.
- [ui/api.ts:UpdatesApi, updatesApi] Client for the /management/v1/updates routes: get, check, apply(version, acknowledged), rollback, saveSettings; reads the token on every call and classifies failures as UpdateError outcomes.
- [ui/session-storage.ts:SESSION_STORAGE_KEY, createSessionStorage, startingSession] Constant 'sbarbase.management.session'; factory for a Storage-like backing (getItem, setItem, removeItem) for the Auth client with a memory fallback built in; 'checking' when a stored session exists, 'signed-out' otherwise.

### Organizations, projects, team and access tokens

- [ui/Projects.tsx:Projects] Lists, searches, creates and restores organization projects; props {organization, request, onSelect(project, environment?, tab?)}.
- [ui/Environments.tsx:Environments] Environment list for a project: create, rename, delete, retry; auto-opens a requested or the production environment.
- [ui/OrganizationSettings.tsx:OrganizationSettings] Owners rename the organization or delete it once it holds no projects.
- [ui/Team.tsx:Team, Members, Invitations] Page combining Members and Invitations for one organization (props organization and request); private member table with role select (owner, admin, viewer) and confirm-guarded removal for owners; private invitation creator with a one-time link and pending list; both cited by Team.
- [ui/Activity.tsx:Activity] Organization audit feed: GET /organizations/:id/audit, newest first, plain words per action.
- [ui/AuditPanel.tsx:AuditPanel] Auth audit log table from path+/auth-audit with page and per_page query, 50 entries per page.
- [ui/AccessTokens.tsx:AccessTokens] Agent token console: list, issue and revoke /access-tokens; one time token display plus MCP snippets for JSON clients, Codex and Claude Code.

### Environment workspace and sections

- [ui/Connection.tsx:Connection] Environment workspace: overview, database, authentication, services, functions, usage and keys sections; viewer role hides write sections.
- [ui/DataApi.tsx:DataApiSection] Exposed schemas editor: GET and PUT path+/data-api; empty schema list turns the Data API off.
- [ui/data-api-view.ts:DataApiSettings, DataApiView, dataApiDisplay] Settings type (schemas, extraSearchPath, maxRows, null means no limit), settings plus state view (default, pending, applied, failed) with failure, served settings and report, and the derivation of label, tone, notices and the schemas actually served.
- [ui/Database.tsx:DatabaseSection] Direct database access: GET path+/database, PUT to enable or disable, POST path+/database/password to rotate; SSH tunnel command shown.
- [ui/DatabaseWorkflow.tsx:DatabaseWorkflow] Connection chooser over databaseWorkflow and connectionDiagnostic from src/control/database-workflow; shows the measured connection budget.
- [ui/DeploymentSetup.tsx:DeploymentSetupClient, deploymentSetupClient, DeploymentSetup] Client type (load, preview(intent), save(intent, revision), each taking an AbortSignal), client for /management/v1/environments/:id/deployment-setup with bearer and if-match headers, and the domain and email setup form: preview then save with revision; renders DNS records, OAuth callback and required checks.
- [ui/EmailsTab.tsx:EmailsTab] SMTP Settings and Templates sub-pages; both panels stay mounted.
- [ui/TemplatesPanel.tsx:TemplatesPanel, Template, Answer, problem, save, preview] Mail templates panel (props path, request, onSaved): edits the subject and body of the environment's templates, validates each edited template (problem), saves only changed templates with base_revision (save) and renders a sandboxed preview (preview); re-polls every 3 seconds while the state is pending.
- [ui/ApiKeys.tsx:ApiKeysSection] Publishable and secret keys of one environment: GET, POST, DELETE on path+/keys; secret values shown once.
- [ui/FunctionsWorkspace.tsx:FunctionsWorkspace] Edge Functions console: functions and secrets pages; per function overview, logs, code, settings, test and download.
- [ui/HooksPanel.tsx:HooksPanel, hookErrors] Auth hooks editor: one switch plus schema and function fields per hook, saved as pg-functions://postgres/<schema>/<function>; pre-save validation of enabled hooks' schema and function names.
- [ui/Observe.tsx:MetricsSection, LogsSection] GET {path}/metrics: request window stats, per-minute SVG chart, per-service memory and CPU table; GET {path}/logs?source={source}&lines=200, plus errors=1 for errors only: request table or raw log lines.
- [ui/Services.tsx:arrow, ServicesPage] Arrow-key choice over a radio group, RTL aware, wrapping around and moving focus; services page (props path, request, go(section)): overview and per-service tabs with switches and Off/On/On demand modes.
- [ui/services-view.ts:ServiceId, ServiceState, Mode, Service, Services] Types: service ids realtime, functions, database, cron, studio; states off, starting, stopping, on, failed, sleeping, waking; modes off, on, on_demand; one service (state, failure, memory figures, costBytes, lastUsedAt, tracked, inUse, unused?, mode?, idleMinutes?, onDemandAvailable?); the GET /environments/{id}/services answer (runtime, services, canChange, killSwitch?, limits?, stats, capacity).
- [ui/services-view.ts:SWITCH_ROUTE, NAMES, ABOUT, COST_NOTE, STATE_LABEL, STATE_CLASS, STATE_NOTE] Records: per-service switch routes (realtime '/realtime', functions '/functions', cron '/scheduled-jobs'), display names, one-sentence descriptions, what turning each service on adds or stops, human labels and CSS classes per state, plain-word notes for sleeping and waking.
- [ui/services-view.ts:memory, memoryText, costText, lastUsedText, onDemandLine, modeEffect, limitsText, confirmOff, changing, staleText, unusedText] Display functions: bytes as whole MiB below a GiB and one decimal GiB above; the memory sentence; the cost of a service against free memory, or null; the last-use sentence ('Not recorded', 'Never used'); one line on On demand behaviour for a quiet period; words for what choosing a mode will do; the wake-limits sentence; the confirm question for a service in use; changing, stale and unused hints.
- [ui/ServicesDefaults.tsx:ServicesDefaults] GET /installation/services; kill switch, Realtime On demand allowance, new-environment defaults, shown limits.
- [ui/SignIn.tsx:PROVIDERS, SignInSection] Record of the 20 Auth providers with display labels, marking which take their own server address, optional or required; tabbed Auth settings with one save bar (props path, request): GET {path}/sign-in and {path}/auth-config, PUT {path}/sign-in.
- [ui/Signing.tsx:SigningSection] GET {path}/signing-key; confirm then POST {path}/signing-key/rotate.
- [ui/SmsPanel.tsx:SmsPanel] GET and PUT {path}/sms; phone sign-in provider, confirmations and rate limit; props path, request, onSaved.
- [ui/SmtpPanel.tsx:SmtpPanel] GET and PUT {path}/smtp; custom SMTP sender, relay, confirm email and mail limits; props path, request, onSaved.
- [ui/SsoPanel.tsx:SsoPanel, DOMAIN] Panel managing the environment's SAML identity providers (props path, request, enabled, applying, callbackBase): shows the metadata URL callbackBase+'/sso/saml/metadata' and ACS URL callbackBase+'/sso/saml/acs', each with a copy button; private domain regex (lowercase labels of alphanumerics and hyphens, each 1 to 63 chars, at least two labels) gating every entered domain.
- [ui/Studio.tsx:StudioSection, Studio, STEPS, StartSteps] Section that starts Supabase Studio and opens it in a tab when the worker confirms readiness (props path, request, ready, compact, environmentName, autoOpen, autoOpenTab, onAutoOpenFinished); data shape with desired 'running'|'stopped', state 'stopped'|'starting'|'running'|'failed', failure, and a GET answer that may add public and progress; ordered start steps checks, database, network, studio, meta, serving, warm, route with reader-facing labels; private progress list with an elapsed-seconds counter, cited by StudioSection.
- [ui/capacity-view.ts:size, LEVEL_LABEL, LEVEL_CLASS, Action, memoryNote, diskNote, swapNote, cacheText, filesystemLabel, CACHE_GUARANTEE, actionText, busy] Capacity wording helpers: bytes as MiB or GiB or 'Unavailable' for null; words per level (Enough, Getting low, Too low, Not known yet) and CSS class per level (applied, pending, failed, empty string); the capacity action state union (build cache clear); sentences on memory headroom, free disk thresholds and what stops when the disk is full, host and container swap being off, and build cache size, reclaimable part and measurement age; label for the checkout or docker filesystem; the guarantee that clearing removes only the build cache, never images, containers or volumes; words for a cache clear action's state, failure or freed result; whether a clear request still counts as in progress.
- [ui/ServerCapacity.tsx:ServerCapacity] GET /server/capacity; memory and filesystem room, Docker build cache with a clear action.
- [ui/ServerHealth.tsx:ServerHealth] GET /server; processor, memory, disk and uptime cards, embeds ServerCapacity and ServicesDefaults.

### Sign-in, invitations and MFA

- [ui/Login.tsx:Login] Password sign-in via auth.auth.signInWithPassword with client-side validation.
- [ui/Invite.tsx:inviteToken, AcceptInvitation, JoinInvitation] Reads the invitation token from a location.hash of the form #invite=<43 chars>; account creation from an invite: redeem token and password, then password sign-in; confirmation dialog that joins an organization while signed in with an invite link open.
- [ui/Mfa.tsx:MfaGate, MfaSettings] Full screen TOTP gate: lists factors, verifies a code or enrolls via Supabase Auth MFA; account security page: add and remove authenticators, change the installation MFA policy.
- [ui/mfa-state.ts:sessionHasMfa, consoleAccess, mfaError] Decodes the JWT payload and reports aal==='aal2'; true only for a session whose token shows native MFA; maps an MFA error status or code to a sentence.
- [ui/validation.ts:emailError, invitationEmailError, loginPasswordError, nameError, newPasswordError, signInError] Validators: login email (required, 254 chars max, no control characters, exactly one @, allowed local-part characters, valid domain labels); invitation email per management API policy (no spaces or quotes or brackets, domain ending in a 2-plus-letter TLD); non-empty login password; name (required, no control characters, 100 characters max); new password (required, at least 12, at most 256); sign-in failure mapping (429 means too many attempts, 5xx or AuthRetryableFetchError means server unreachable, code email_not_confirmed, otherwise generic).

### Notifications and updates

- [ui/Notifications.tsx:TelegramStatus, telegramClient, TelegramClient, Notifications] Telegram channel status type (state 'off'|'pending'|'linked' with optional bot, tokenHint, chat, link, expiresAt); factory taking a token getter and returning a client over /management/v1/notifications/telegram; the client type alias; component rendering the Telegram connect, pending link, linked, disconnect and test-message flows.
- [ui/releases.ts:UpdateClass, UpdateSettings, UpdatePhase, UpdateRecord, UpdateRequest, AvailableRelease, NewestRelease, ServerZone, InstallVerdict, UpdatesView, ClockTime, Outcome, Watch, PollEvent, Stage, Banner] Update domain types: classes 'safe'|'attended'|'rebuild'|'manual'; settings {check, automatic, window:{start, end}}; phases applied, confirmed, rolling_back, rolled_back, rollback_failed, failed; upgrade records (phase, from, to, version?, startedAt, finishedAt?, automatic, failure?, trigger?) and route requests {kind, version?, state, requestedAt, detail?}; the available release (version, tag, commit, class, signed, reasons, notes {en, ar}, changes) and the newest release the check passed over; server clock zone {name, offset}; install verdict {possible, reason, acknowledgement}; the view mirroring GET /management/v1/updates; twelve hour clock {hour, minute, period}; outcome 'ok'|'restarting'|'forbidden'|'refused'|'failed'; watch progress state and poll events; progress stages; banner union (available, newest, confirmed, rolled_back, rollback_failed) with dismissal keys.
- [ui/releases.ts:UPGRADES_GUIDE, BACKUP_GUIDE, CLASS_WORDS, ACKNOWLEDGEMENT, POLL_MS, MAX_BACKOFF_MS, STAGE_TEXT] Constants: upgrades guide and backup and restore guide URLs; per-class label, status phrase and explanation, always text so the class never depends on colour alone; the sentence an operator must accept before an attended release is sent; watch poll 2000 ms and backoff cap 15000 ms; one sentence per stage for the progress view.
- [ui/releases.ts:availableText, newestText, checkedText, releaseNotes, banners, readDismissed, dismiss, installable, installState, openRequest, watchStage] View functions: banner text for an available release and for a newer release this installation cannot install; the status line after a check (failure, an available release, skipped only, nothing newer); release notes in the reader's language, falling back to English; the operator's banners, most urgent first, filtered by dismissed keys; dismissed banner keys read from a Storage-like backend, empty when absent or unparseable; dismiss adds a key, keeps the last 20, persists; installable only for the safe and attended classes; install enabled only on the server's verdict with its reason; the open 'apply' or 'rollback' request, else undefined; the stage of a watch.
- [ui/releases.ts:parseClock, toClock24, formatClock, zoneText, describeWindow, settingsKey, windowError, formatWhen] Clock helpers: strict HH:MM into ClockTime, undefined when it does not match; ClockTime back to an HH:MM string; HH:MM as twelve hour text, invalid input echoed unchanged; zone as name with UTC offset, or offset alone for UTC; one sentence for the daily maintenance window in server time; comparison key of saved settings; validation text for a maintenance window, empty when valid; ISO time as a twelve hour locale string, 'Never' when empty.
- [ui/releases.ts:classifyStatus, startWatch, stepWatch] Watch engine: maps an HTTP status code to an Outcome; starts a watch from the view seen before the request, counting a request already under way at load as a resume; one poll result in, next Watch and delay out, a null delay stops the watch.
- [ui/Updates.tsx:UpdatesController, UpdatesProvider, UpdateBanners, Updates] Update-state shape (view, error, loading, progress, dismissed, refresh(), begin(kind, version?, acknowledged?), close(), dismiss(key), saveSettings(settings)); context provider holding update state for the console shell (props client, enabled, children); app-wide operator banners (in progress, confirmed apply reload prompt, rollback_failed, rolled_back, confirmed, newest, available; props onOpen, onPage); updates page (operator only): installed version, available release with class badge, notes, changes and refusals, install or rollback confirms, last update, settings.
- [ui/Updates.tsx:begin, Progress, Settings, ClockPicker, Newest, PHASE_WORDS, CLASS_STATE] Controller action kinds ('apply' calls client.apply(version, acknowledged), 'rollback' calls client.rollback(), anything else calls client.check(), then a watch starts); private watch-progress section with stage text, reload prompt on confirmed, backup guide link on rollback_failed; private settings form with check-for-releases and automatic-install toggles and the maintenance window; private 12-hour picker (hours, 5-minute steps plus the current minute, AM/PM) emitting 24-hour time via toClock24; private section on the newest release when it is not the one on offer; wording for the last update phases; class-to-state words and icons (ShieldCheck, ShieldAlert, Wrench, TriangleAlert).

### Theme, mail and form validation

- [ui/theme.ts:ThemeMode, storedTheme, applyTheme, storeTheme, nextTheme] Mode 'system'|'light'|'dark'; the stored mode ('system' unless storage holds light or dark); sets data-theme to the mode and deletes it for system; stores or removes the theme in localStorage; cycles system, light, dark, then back to system.
- [ui/mail.ts:MailEntry, mailState, mailDetails, notificationText] The runtime's non secret mail summary type (state, credentials, host, port, sender fields, rate limits, templates); maps a MailEntry state to label and sentence, unknown or absent means unconfigured; display rows for the applied mail facts, skipping the summary's 'empty' and 'default' markers; returns 'Undelivered notifications: N'.
- [ui/settings-validation.ts:FieldErrors, shareError, secretErrors, signInErrors] Validation messages keyed by field id; error text unless the share value is a whole number from 1 to ceiling; name and value rules for an environment secret; validates the site URL, redirect list and each provider's client ID, secret and server address.

### Children

- [functions-workspace](./functions-workspace/EGM.md): Browser UI of the console's Edge Functions pages: function list, editor and deploy workspace, metrics, logs, usage, secrets, settings and a test panel.

## Invariants

- [ui/api.ts:exchange] A 401 triggers one token refresh and retry; a refused refresh or a second 401 signs out locally and throws 'Your session expired. Sign in again.'
- [ui/api.ts:exchange] A 403 whose body code is mfa_required signs out and throws 'Verify your authenticator again'.
- [ui/api.ts:serverMessage] The server's own message is surfaced only when it is a string of at most 700 characters.
- [ui/api.ts:refusal] 409 answers map to fixed console wording; an unknown 409 falls back to 'This environment is not provisioned yet.'
- [ui/api.ts:refusal] Other refusals also get fixed wording: 403 'You no longer have permission for this action.', 400 and 422 'Check the entered values and try again.', 429 'Too many requests. Wait a moment and try again.', 5xx 'The server is temporarily unavailable. Try again.', anything else 'The request failed. Refresh and try again.'
- [ui/api.ts:exchange] A network failure that is not an abort becomes the fixed sentence 'Unable to reach the server. Check your connection and try again.', for the first send and for the retry after a refresh alike.
- [ui/api.ts:updatesApi] Update calls never sign the operator out; network errors or gateway answers classify as 'restarting', not as a failure.
- [ui/api.ts:updatesApi] Each update call reads the token fresh and defaults to a 10 second timeout when no signal is given.
- [ui/session-storage.ts:createSessionStorage] Storage that is missing or throws falls back to a memory Map; an empty stored value reads as absent, so sign-out leaves no session behind.
- [ui/session-storage.ts:createSessionStorage] removeItem marks the key removed and, if deletion fails, overwrites the stored value with an empty string.
- [ui/session-storage.ts:createSessionStorage] A stored session grants nothing by itself: the module's own note states that the server checks every request, so the stored sign-in lasts only as long as the server accepts it.
- [ui/App.tsx:navigate] Navigation runs only when no listener cancels the cancelable 'sbarbase:before-navigate' event.
- [ui/App.tsx:Console] Team and activity views need owner or admin, settings needs owner, updates, server and notifications need operator; unavailable views fall back to projects.
- [ui/App.tsx:Console] The New organization button and its name form render only when the /organizations answer carries operator:true; creating posts /organizations with {name} and selects the new organization.
- [ui/App.tsx:Console] The environment switcher only selects environments whose state is 'succeeded'.
- [ui/App.tsx:Console] Breadcrumb document.title strips control and bidi characters from organization, project and environment names.
- [ui/App.tsx:ManagementGate] While the policy loads, a previously authorized session keeps rendering the Console.
- [ui/App.tsx:ManagementGate] An unauthorized policy without needs_mfa forces a fresh sign-in instead of the MFA gate.
- [ui/main.tsx:root] Throws 'Missing app root' when the #root element is absent.
- [ui/main.tsx:root] The stored theme is applied before the first render so an explicit override never flashes the system theme.
- [ui/theme.ts:storedTheme] Only 'light' and 'dark' are accepted from storage; anything else, including nothing, reads as 'system'.
- [ui/components.tsx:NameForm] Submit is ignored while busy; an invalid name focuses the input and blocks the submit.
- [ui/AccessTokens.tsx:create] Issuing is blocked until name, scope targets, permissions and, for dangerous permissions, risk acknowledgement are all present; a saving ref blocks double submit.
- [ui/AccessTokens.tsx:create] read_only is true only when every selected permission ends in '.read'.
- [ui/AccessTokens.tsx:AccessTokens] Token name is capped at 64 characters and expiry is restricted to 7, 30, 90, 180 or 365 days.
- [ui/ApiKeys.tsx:NAME] Key names must match /^[a-z_][a-z0-9_]{3,63}$/; a secret key value is shown once only; a publishable key can be copied again, except one issued before 0.5.0, of which only a digest was kept.
- [ui/AuditPanel.tsx:PER_PAGE] Fixed page size of 50 entries; the next page button stops at the computed last page when the total is known.
- [ui/Projects.tsx:Projects] Viewers never load the archive, see no New project button and cannot restore; the restore button appears for the owner role only.
- [ui/Projects.tsx:Projects] Create and restore are guarded by a saving ref against double submits; the name is required, at most 100 characters.
- [ui/Projects.tsx:Projects] A 409 whose serverMessage is 'Name already used' produces a message pointing to the archive as the way to reclaim the name.
- [ui/Environments.tsx:remove] Delete re-requests every 2 seconds while the server answers deleted:false, gives up after 90 attempts with 'Turning the services off is taking longer than expected. Try Delete again in a minute.', and stops if the component unmounted.
- [ui/Environments.tsx:remove] Deletion drains first: the server turns the dashboard, Realtime, Edge Functions and direct database access off before it deletes, which is what the deleted:false answers mean; the confirmation lists that API keys stop working right away and that the data stays on the server, and the status line says the wait can take up to a minute.
- [ui/Environments.tsx:ProjectSettings] The move confirmation states that the project's API keys stop working and must be issued again; the delete confirmation states that a project keeping records of deleted environments moves to the archive, where the owner can restore it, while a project with no environment records is deleted permanently.
- [ui/Environments.tsx:Environments] Provisioning failure notices differ by cause and role: capacity_exceeded says the installation cannot admit another environment within its capacity limits and asks the installation owner to review capacity; any other failure tells a viewer to ask an owner or admin to retry, and an owner or admin to retry and, if it fails again, ask the installation owner to inspect the worker.
- [ui/Environments.tsx:ProjectSettings] Rename needs owner or admin; move and delete need owner; move targets only organizations the user owns; delete requires no environments.
- [ui/OrganizationSettings.tsx:OrganizationSettings] Delete is enabled only once the organization holds no projects.
- [ui/Team.tsx:Members] Role changes and removal are gated on organization.role==='owner'; removal needs an explicit confirm step.
- [ui/Team.tsx:invite] The invitation is blocked until invitationEmailError returns empty; on error the email input is focused.
- [ui/Team.tsx:Invitations] The invite link is shown once and works once for 7 days; the owner role option appears only for owners.
- [ui/Connection.tsx:leave] Leaving Edge Functions with undeployed edits requires a window.confirm, both on back navigation and on the global before-navigate event.
- [ui/Connection.tsx:ShareSection] The share value is validated against the ceiling before saving; save is disabled when invalid, unchanged or busy.
- [ui/data-api-view.ts:dataApiDisplay] Settings may read 'Applied' only when the console is sure PostgREST serves them; a partial report shows 'Partly served' or a failed tone.
- [ui/DataApi.tsx:DataApiSection] Save is disabled while a change is pending; the form re-syncs only when saved settings change, keeping typed input during pending.
- [ui/Database.tsx:DatabaseSection] The rotated database password is displayed once; mutations are disabled while pending.
- [ui/DeploymentSetup.tsx:deploymentSetupClient] The environment id must match 36 hex digits or dashes, otherwise the client throws 'Invalid environment'.
- [ui/DeploymentSetup.tsx:deploymentSetupClient] Save carries the revision in if-match; 409 means reload before saving, 401 or 403 means verify MFA again.
- [ui/DeploymentSetup.tsx:DeploymentSetup] Preparation can be saved only after a successful preview; the form never accepts a password or private key.
- [ui/FunctionsWorkspace.tsx:go] Any navigation that would discard unsaved editor changes first shows a discard confirmation dialog.
- [ui/HooksPanel.tsx:hookErrors] An enabled hook requires a schema and function name each matching /^[A-Za-z_][A-Za-z0-9_]{0,62}$/; inputs are capped at 63 characters.
- [ui/HooksPanel.tsx:HooksPanel] Turning a hook off drops a half typed URI locally, never sends it; off with nothing persisted counts as no change.
- [ui/Observe.tsx:LogsSection] Log source is one of requests, auth, rest, storage, realtime, functions; always 200 lines; errors only adds errors=1.
- [ui/Observe.tsx:MetricsSection] Metrics counting restarts when Sbarbase restarts; response times are shown as median and 95th percentile.
- [ui/Observe.tsx:Chart] Bars scale against the busiest minute; client and server errors are drawn as a separate error bar.
- [ui/Observe.tsx:LogsSection] Status cells are classed status-bad at 500 or more, status-warn from 400 to 499.
- [ui/Services.tsx:ServicesPage] Turning a service off re-fetches /services and asks confirmOff from the fresh answer before any PUT; the confirm dialog takes focus when it opens.
- [ui/Services.tsx:ServicesPage] While any service is starting, stopping or waking the page re-fetches every 3 seconds, otherwise once a minute; the last answer stays visible during a refresh.
- [ui/Services.tsx:ServicesPage] When the installation kill switch is on and any service is On demand, a notice says such services are kept running and choices are preserved.
- [ui/Services.tsx:ModeControl] The On demand quiet period must be a whole number of at least 5 minutes; the on_demand option is hidden when onDemandAvailable is false.
- [ui/Services.tsx:ModeControl] A mode or idle period saved from outside replaces the draft; Apply is enabled only when something changed and the value is valid.
- [ui/Services.tsx:arrow] Arrow keys wrap around the options; Right and Left swap in right-to-left layouts; Down and Up always step forward and back.
- [ui/services-view.ts:confirmOff] Asks only when the service is on and inUse is at least 1; Realtime warns open connections close; Functions warns it waits up to 10 seconds for running calls.
- [ui/services-view.ts:memoryText] database and cron always report 'No container of its own'; a running service shows 'x of y'; on but unmeasured shows 'Not measured yet'.
- [ui/services-view.ts:limitsText] The wake limits are shown and cannot be changed from the console.
- [ui/ServicesDefaults.tsx:ServicesDefaults] Quiet periods must be whole numbers from 5 to 10080 minutes; unused days from 1 to 365; Save is enabled only when valid and changed.
- [ui/ServicesDefaults.tsx:ServicesDefaults] Turning the kill switch on requires a confirm dialog: it starts every sleeping On demand service one at a time and keeps them running.
- [ui/ServicesDefaults.tsx:ServicesDefaults] Draft fields are replaced only when the server's own value changed, so a refresh never drops unsaved input.
- [ui/SignIn.tsx:sessionErrors] Access token expiry is 60 to 86400 whole seconds; timebox and inactivity are whole hours 1 to 87600; empty keeps the default or no cap.
- [ui/SignIn.tsx:SignInSection] Save sends base_revision and only savedProviders entries, so an opened but empty provider is dropped; loaded secrets are blanked and never echoed back.
- [ui/SignIn.tsx:SignInSection] A refresh of the same revision never resets the form; the save bar lights only when the snapshot differs from the loaded baseline.
- [ui/SignIn.tsx:SignInSection] Validation failure switches to the tab of the first error, opens its provider drawer and focuses the field.
- [ui/SignIn.tsx:SignInSection] Saving is refused while state is pending or the schema failed to load; saving restarts this environment's Auth while users and sessions are kept.
- [ui/SignIn.tsx:configErrors] Registry int fields must be whole numbers within each page's min and max; hook fields are validated by hookErrors as well.
- [ui/SignIn.tsx:ConfigFields] A field marked invert displays the flipped value but stores the platform key's own value; settings never touched stay unset so Auth keeps its defaults.
- [ui/SignIn.tsx:NONCE_PROVIDERS] Only apple and google offer a skip nonce checks switch; telegram has no allow-without-email switch.
- [ui/Signing.tsx:SigningSection] Rotation needs an explicit confirm that everyone is signed out; the button is disabled while a rotation is pending; the page refreshes every 3 seconds while pending.
- [ui/SmsPanel.tsx:SmsPanel] When enabled, every provider field is required unless that secret is already stored for the active provider; the rate limit is a whole number from 1 to 1000000.
- [ui/SmsPanel.tsx:SmsPanel] A stored secret counts only for the provider it was saved for; saving with the switch off removes the stored provider credentials.
- [ui/SmsPanel.tsx:SmsPanel] Save is refused while pending, or when unchanged unless the last apply failed; same-revision polls never reset the form.
- [ui/SmtpPanel.tsx:SmtpPanel] Sender address must match an address pattern; sender name forbids angle brackets, quotes and line breaks; host forbids scheme and port; port is 1 to 65535; password required unless stored.
- [ui/SmtpPanel.tsx:SmtpPanel] Limits are whole numbers 1 to 1000000, minimum interval up to 86400 seconds; an empty limit sends null, restoring the default.
- [ui/SmtpPanel.tsx:SmtpPanel] Only fields that changed are sent; enabling custom SMTP also sends confirm_email when never chosen, or the server would pick the file's default.
- [ui/SmtpPanel.tsx:SmtpPanel] Saving with custom SMTP off removes the stored settings and password while confirm email and mail limits remain; save refused while pending or unchanged unless failed.
- [ui/TemplatesPanel.tsx:problem] Subject must be one line (no CR or LF) and at most 200 bytes; body at most 32768 bytes; subject and body need balanced {{ }} pairs; save is blocked while any problem remains.
- [ui/TemplatesPanel.tsx:save] The PUT carries base_revision (optimistic concurrency) and only the templates whose edited values differ from the loaded snapshot.
- [ui/TemplatesPanel.tsx:TemplatesPanel] The form is reset from server data only when the revision changes, so polls never clobber edits.
- [ui/TemplatesPanel.tsx:save] Save is disabled while state is 'pending' or nothing changed; saving restarts this environment's Auth.
- [ui/TemplatesPanel.tsx:TemplatesPanel] While state is 'pending' the panel re-polls every 3 seconds.
- [ui/SsoPanel.tsx:add] Add is rejected unless the pasted XML matches /<(?:\w+:)?EntityDescriptor[\s>]/ and the domains are 1 to 20 labels all matching DOMAIN.
- [ui/SsoPanel.tsx:remove] Removal asks window.confirm warning that people signing in with that provider lose access; add and remove do nothing while busy.
- [ui/SsoPanel.tsx:SsoPanel] A metadata web address is never fetched; a provider is added only by pasting its metadata XML.
- [ui/Studio.tsx:STEPS] Step ids and order mirror lab/studio.py STEPS; the labels are what the person sees.
- [ui/Studio.tsx:StudioSection] Status is re-fetched every 1 second while waiting or opening; the timer is cleared when the state changes.
- [ui/Studio.tsx:enter] A Studio host without a public address is unusable off-box: enter shows SSH tunnel guidance instead of opening a tab unless on localhost.
- [ui/Studio.tsx:release] The placeholder tab's title and body text are rewritten before closing, because a browser may refuse window.close.
- [ui/Studio.tsx:StudioSection] On unmount the opened tab is closed and further updates are skipped through the mounted ref.
- [ui/Studio.tsx:StudioSection] Auto-open runs once per mount (autoStarted ref); if the given tab is already closed it only reports onAutoOpenFinished.
- [ui/Invite.tsx:inviteToken] The invite token must be exactly 43 characters of letters, digits, underscore or hyphen in the hash.
- [ui/Invite.tsx:JoinInvitation] Joining happens only after an explicit confirmation; an opened link alone never adds membership.
- [ui/Invite.tsx:AcceptInvitation] The password must be at least 12 characters and typed identically twice before redemption.
- [ui/Login.tsx:Login] Submit is blocked until email and password pass emailError and loginPasswordError; the first invalid field is focused.
- [ui/mfa-state.ts:sessionHasMfa] Any JWT decode failure counts as no MFA; console access is recomputed from the session, never remembered.
- [ui/Mfa.tsx:Authenticator] The code must be exactly 6 digits; abandoned unverified TOTP factors are removed before enrolling because Auth never returns a secret twice.
- [ui/Mfa.tsx:MfaSettings] Removing an authenticator is blocked while the installation requires MFA and fewer than two verified factors exist.
- [ui/Mfa.tsx:MfaSettings] Changing the sign-in policy requires verifying a fresh code, then all console and dashboard sessions are signed out.
- [ui/validation.ts:emailError] Every validator returns '' for valid input; an empty string means valid.
- [ui/capacity-view.ts:busy] A cache clear counts as busy only while pending or running and requested less than 30 minutes ago.
- [ui/capacity-view.ts:size] Sizes render in binary units with one decimal above a GiB, null as 'Unavailable'.
- [ui/ServerCapacity.tsx:ServerCapacity] Clear build cache is disabled while working or an action is busy, when a previous clear is recorded (beforeClear), or when reclaimableBytes is 0; a confirm dialog guards the POST.
- [ui/ServerHealth.tsx:ServerHealth] The health snapshot is cached for five seconds and refreshed manually; counters may be host-wide and do not report container limits.
- [ui/ServerHealth.tsx:bytes] Null renders 'Unavailable'; bytes display as one decimal GiB at or above 1 GiB, else whole MiB.
- [ui/Notifications.tsx:telegramClient] Requests abort after 20000 ms; network errors become 'Unable to reach the server'; 401 says the session expired; 403 says only an owner may change notifications.
- [ui/Notifications.tsx:telegramClient] A call succeeds only when the response is ok and body.data exists; owner is true only when body.owner===true.
- [ui/Notifications.tsx:Notifications] Test message, confirm link, cancel and disconnect render only for an owner; disconnect requires window.confirm and warns the bot token is forgotten.
- [ui/Notifications.tsx:Notifications] In pending state the Telegram link works once and expires after 30 minutes; only the chat that opens it is connected.
- [ui/Notifications.tsx:Notifications] Connect requires a non-empty trimmed token, sends it once by PUT then clears the field; only the stored token's ending is displayed.
- [ui/releases.ts:POLL_MS] Watches poll every 2000 ms; after unreachable polls the delay doubles up to 2^4 times, capped at 15000 ms.
- [ui/releases.ts:LIMIT_MS] Watches expire: apply and rollback after 10 minutes, check after 2 minutes, yielding timed_out.
- [ui/releases.ts:FINAL] A watch finishes when its request failed, or a check is done or checkedAt changed, or last.phase enters confirmed, rolled_back, rollback_failed or failed with a changed signature.
- [ui/releases.ts:classifyStatus] Statuses 401, 500, 502, 503 and 504 mean 'restarting', never a failure; 403 forbidden; 400 and 409 refused; other 2xx ok.
- [ui/releases.ts:banners] A rollback_failed banner can never be dismissed; only an automatic rollback shows a rolled_back banner; an unsigned newest release stays quiet.
- [ui/releases.ts:dismiss] Dismissed keys keep the last 20; storage that is missing or throws is tolerated, so banners simply show again.
- [ui/releases.ts:installable] Only safe and attended classes offer an install button; attended requires the ACKNOWLEDGEMENT sentence first.
- [ui/releases.ts:installState] Install is enabled only on the server's InstallVerdict.possible; the console shows the server's reason and never judges again.
- [ui/releases.ts:parseClock] Strict two digit HH:MM; hours above 23 or minutes above 59 are invalid.
- [ui/releases.ts:windowError] The window needs both times parseable and different start and end times.
- [ui/releases.ts:releaseNotes] Arabic notes are chosen only when the language starts with 'ar' and the Arabic text is non-empty; otherwise English.
- [ui/releases.ts:settingsKey] The settings form resets to saved values only when this key changes, not on every poll that hands over an equal object.
- [ui/Updates.tsx:refresh] A 403 (UpdateError outcome 'forbidden') clears view and error: someone who is not the operator sees nothing about updates.
- [ui/Updates.tsx:useUpdates] Background refresh runs every 5 minutes and is skipped while a watch is in progress; the interval is cleared on disable or unmount.
- [ui/Updates.tsx:useUpdates] Watch polls use AbortSignal.timeout(10000); a failed or slow poll becomes an 'unreachable' event for stepWatch.
- [ui/Updates.tsx:begin] begin() reads fresh state first so an older request is never mistaken for the new watch.
- [ui/Updates.tsx:useUpdates] A page loaded while an upgrade is under way resumes the watch from openRequest(view) once, with a 2 s initial delay.
- [ui/Updates.tsx:useUpdatesState] Throws 'The update state is read inside UpdatesProvider only.' when used outside the provider.
- [ui/Updates.tsx:Updates] The install confirm is disabled until the acknowledgement checkbox is checked when the release demands acknowledgement; rollback uses a danger confirm.
- [ui/Updates.tsx:Settings] Automatic installs require checking enabled and a valid maintenance window (windowError); save is enabled only when changed and valid.
- [ui/Updates.tsx:Settings] The form resets only when the saved settings key changes, since each poll hands over a new, equal object.

## Side Effects

- [ui/api.ts:auth] Network calls to location.origin+'/management' (Supabase Auth); the session is persisted via createSessionStorage and tokens auto refresh.
- [ui/api.ts:exchange] fetch to /management/v1 plus path with bearer header; on 401 performs refreshSession and may call auth.signOut with scope 'local'.
- [ui/api.ts:managementPolicy] fetch GET or PATCH of /management/auth/v1/policy with apikey and bearer headers and a JSON body on PATCH.
- [ui/api.ts:useData] Aborts in-flight requests with an AbortController on unmount or dependency change.
- [ui/api.ts:updatesApi] fetch to /management/v1/updates routes: get, check, apply, rollback, settings, each with a fresh bearer header.
- [ui/session-storage.ts:createSessionStorage] Reads and writes localStorage (or an injected backing), keeps a memory Map fallback and a removed-key set; no network.
- [ui/App.tsx:NotificationCount] Polls GET /notifications every 60 seconds via setInterval, cleared on unmount.
- [ui/App.tsx:Console] GET /organizations, /organizations/:id/projects and /projects/:id/environments; POST /organizations creates an organization.
- [ui/App.tsx:Console] Closes the auto-opened dashboard window on unmount and on workspace resets.
- [ui/App.tsx:Console] Sets and restores document.title from organization, project and environment names.
- [ui/App.tsx:App] Subscribes to auth.onAuthStateChange and unsubscribes on unmount; the footer sign out calls auth.signOut with scope 'local'.
- [ui/main.tsx:root] Imports style.css, applies the stored theme before render, then renders App into #root with createRoot.
- [ui/theme.ts:storedTheme] Reads localStorage key 'sbarbase.theme'.
- [ui/theme.ts:storeTheme] Writes or removes localStorage key 'sbarbase.theme'.
- [ui/theme.ts:applyTheme] Sets or deletes the data-theme attribute on document.documentElement.
- [ui/components.tsx:ThemeControl] storeTheme persists the theme choice and applyTheme applies it to the document.
- [ui/AccessTokens.tsx:AccessTokens] GET, POST and DELETE on /access-tokens; the POST body carries name, scope, permissions, read_only and days.
- [ui/AccessTokens.tsx:copy] Writes the issued token and client configuration to the clipboard via navigator.clipboard.
- [ui/Activity.tsx:Activity] GET /organizations/:id/audit.
- [ui/ApiKeys.tsx:ApiKeysSection] GET, POST and DELETE on path+/keys; clipboard copies of key values.
- [ui/AuditPanel.tsx:AuditPanel] GET of path+/auth-audit with page and per_page query parameters.
- [ui/Projects.tsx:Projects] GET /organizations/{id}/projects and /organizations/{id}/archived-projects (skipped for viewers); POST /organizations/{id}/projects; POST /projects/{id}/restore.
- [ui/Projects.tsx:Projects] window.open('about:blank') tab with opener nulled and placeholder text written into it; closed again when creation fails.
- [ui/Projects.tsx:Projects] Moves keyboard focus to the new-project input on open and to the restored project card after restore.
- [ui/Environments.tsx:Environments] GET and POST of /projects/:id/environments; PATCH, DELETE and retry POST of /environments/:id; 3 second refresh while queued or running.
- [ui/Environments.tsx:ProjectSettings] GET of /organizations; PATCH and DELETE of /projects/:id; POST of /projects/:id/move with the target organization.
- [ui/OrganizationSettings.tsx:OrganizationSettings] GET of the organization's projects; PATCH and DELETE of /organizations/:id.
- [ui/Team.tsx:Members] GET /organizations/{id}/members; PUT or DELETE /organizations/{id}/members/{encodeURIComponent(actor)} for role change or removal.
- [ui/Team.tsx:invite] POST /organizations/{id}/invitations with {email, role} returns {token}; GET and DELETE /organizations/{id}/invitations manage pending ones.
- [ui/Team.tsx:copy] Copies the invite link via navigator.clipboard.writeText, with a manual-copy fallback message on failure.
- [ui/Connection.tsx:Connection] GET of path+/connection and path+/mail; GET and PUT of path+/share.
- [ui/Connection.tsx:Connection] Copies the project URL and host mail commands to the clipboard; window.confirm before leaving with undeployed editor changes.
- [ui/DataApi.tsx:DataApiSection] GET and PUT of path+/data-api; a 3 second refresh poll while the state is pending.
- [ui/Database.tsx:DatabaseSection] GET of path+/database; PUT to enable or disable access; POST of path+/database/password rotates the password; 3 second poll while pending.
- [ui/Database.tsx:ExternalAccess] GET and PUT of path+/database/external with {enabled}; clipboard copies of the CA.
- [ui/Database.tsx:ExternalAccess] Builds a blob URL for the CA PEM, triggers a download named sbarbase-database-ca.pem, then revokes the URL.
- [ui/DeploymentSetup.tsx:deploymentSetupClient] fetch GET, POST and PUT of /management/v1/environments/:id/deployment-setup with bearer, content-type and if-match headers; AbortController per operation.
- [ui/FunctionsWorkspace.tsx:FunctionsWorkspace] GET of path+/functions polled every 3 seconds while pending; PUT of path+/functions toggles enabled.
- [ui/FunctionsWorkspace.tsx:save] Fetches the function ZIP with the current bearer via download and triggers a browser download through a temporary object URL, revoked after 1 second.
- [ui/Observe.tsx:MetricsSection] GET {path}/metrics on mount and on refresh.
- [ui/Observe.tsx:LogsSection] GET {path}/logs?source={source}&lines=200, optionally with errors=1, on mount, control change and refresh.
- [ui/Services.tsx:ServicesPage] GET {path}/services, plus a fresh GET before each turn-off; PUT {path}/realtime, /functions or /scheduled-jobs with enabled, or mode and idle_minutes.
- [ui/Services.tsx:ServicesPage] Refresh timers: every 3 seconds while a service changes, otherwise every 60 seconds; requestAnimationFrame refocuses the checked radio after arrow keys.
- [ui/ServicesDefaults.tsx:ServicesDefaults] GET /installation/services on mount; PUT /installation/services for killSwitch, realtimeOnDemand, defaultMode, idleMinutes and unusedDays.
- [ui/SignIn.tsx:SignInSection] GET {path}/sign-in and {path}/auth-config on mount; PUT {path}/sign-in with settings and provider credentials; 3 second polling while state is pending.
- [ui/SignIn.tsx:SignInSection] navigator.clipboard.writeText copies the OAuth callback URL; a window keydown listener closes the provider drawer on Escape and refocuses its opener.
- [ui/Signing.tsx:SigningSection] GET {path}/signing-key on mount; POST {path}/signing-key/rotate after confirm; a 3 second refresh timer while pending.
- [ui/SmsPanel.tsx:SmsPanel] GET {path}/sms on mount; PUT {path}/sms with base_revision, provider, phone_confirmations, rate_limit_sms_sent and credentials, or enabled false; calls onSaved; 3 second polling while pending.
- [ui/SmtpPanel.tsx:SmtpPanel] GET {path}/smtp on mount; PUT {path}/smtp with base_revision and only changed fields plus the password when enabled; calls onSaved; 3 second polling while pending.
- [ui/TemplatesPanel.tsx:save] GET {path}/mail-templates; PUT {path}/mail-templates with {base_revision, templates}; refreshes and calls onSaved() after saving.
- [ui/TemplatesPanel.tsx:preview] Renders the preview in a sandboxed iframe: sandbox='', CSP default-src 'none' with inline styles and data images, via srcDoc.
- [ui/SsoPanel.tsx:SsoPanel] GET {path}/sso-providers through useData when enabled; when disabled it skips the call and shows an empty list.
- [ui/SsoPanel.tsx:add] POST {path}/sso-providers with {metadata_xml, domains}; refreshes the provider list afterwards.
- [ui/SsoPanel.tsx:remove] DELETE {path}/sso-providers/+provider.id after confirm; refreshes the list.
- [ui/SsoPanel.tsx:SsoPanel] Copies the metadata and ACS URLs via navigator.clipboard.writeText (optional chained).
- [ui/Studio.tsx:StudioSection] GET {path}/studio status (answer carries public and progress) when ready; idle resolve when not ready.
- [ui/Studio.tsx:open] POST {path}/studio starts Studio when desired is not 'running' or state is 'failed'.
- [ui/Studio.tsx:enter] POST {path}/studio/session returns {host, path, public}; builds an https URL for public hosts, a same-origin URL otherwise.
- [ui/Studio.tsx:stop] DELETE {path}/studio stops the dashboard, then refreshes.
- [ui/Studio.tsx:StudioSection] Opens a tab with window.open(url,'_blank','noopener'), sets opener=null, rewrites its location, title and body text, closes it on cancel, failure or unmount.
- [ui/Studio.tsx:StartSteps] setInterval ticking every 1 s to update the elapsed seconds display; cleared on unmount.
- [ui/Invite.tsx:redeem] POST of /management/invitations/redeem with optional bearer; history.replaceState removes the invite hash; password sign-in after account creation.
- [ui/Login.tsx:Login] auth.auth.signInWithPassword with the entered email and password.
- [ui/Mfa.tsx:Authenticator] Supabase Auth MFA calls: listFactors, mfa.enroll, challengeAndVerify and unenroll.
- [ui/Mfa.tsx:MfaSettings] managementPolicy PATCH changes the installation policy then signs out; refreshSession after unenrolling a factor.
- [ui/Notifications.tsx:telegramClient] fetch to /management/v1/notifications/telegram with a Bearer token and optional JSON body; GET load, PUT connect, POST /test, POST /link, DELETE disconnect; 20 second timeout.
- [ui/Notifications.tsx:Notifications] window.confirm before disconnect; opens the pending Telegram link in a new tab with noopener.
- [ui/releases.ts:readDismissed] Reads and writes browser storage key 'sbarbase.updates.dismissed' through the injected KeyStore as JSON; failures swallowed.
- [ui/ServerCapacity.tsx:ServerCapacity] GET /server/capacity on mount and refresh; POST /server/build-cache after confirm; a 3 second refresh timer while an action is busy.
- [ui/ServerHealth.tsx:ServerHealth] GET /server on mount and manual refresh; renders an external link to the Beszel setup guide at beszel.dev.
- [ui/Updates.tsx:useUpdates] Polls UpdatesApi client.get() immediately, every 5 minutes, and per watch step with a 10 s timeout.
- [ui/Updates.tsx:begin] Network calls through UpdatesApi: client.apply(version, acknowledged), client.rollback(), client.check(), client.saveSettings(settings).
- [ui/Updates.tsx:useUpdates] Reads and writes window.localStorage via readDismissed and dismiss; storage() swallows access errors and returns undefined.
- [ui/Updates.tsx:UpdateBanners] Calls location.reload() from the confirmed-update reload prompt; Progress shows the same button.
- [ui/Updates.tsx:notesLanguage] Reads navigator.languages, preferring ar or en tags, defaulting to 'en'.
- [ui/Updates.tsx:Confirm] Moves keyboard focus to the dialog heading on open, restores focus to the trigger after close via requestAnimationFrame, Escape cancels unless a request is being sent (busy), when the Cancel button is disabled too.

## Verification

- Run: `bun test`
