# Control plane (src/control)

## Overview

This directory is the management control plane of sbarbase. [application.ts](./application.ts) composes one request handler that serves the management identity realm, the /management/v1 routes, the Supabase compatible /v1 API authenticated by access tokens, the /mcp endpoint, storage credential issuance and the Studio session routes; the browser facing Studio proxy itself is [studio.ts](./studio.ts) studioProxy, wired outside this directory by lab/upstream-app.ts and fronted by deploy/console-tls-proxy.ts.

[catalog.ts](./catalog.ts) is the SQLite catalog of the whole plane: organizations, memberships, projects, environments, provisioning, lifecycle, invitations, notifications, per environment service settings, audit events and management security. ManagementSecurity shares its database; HTTP handlers read and write it through publication bindings that re-check authorization before an answer is published.

The remaining files are focused modules around this core: access tokens and the agent surface, per environment settings routes backed by private files under .secrets/upstream, Edge Functions deploys, Studio proxying and adaptation, lifecycle and transfer machinery driven by python scripts in lab/, and the console side of platform updates.

## Interface

### Composition, identity and the HTTP frame

- [src/control/application.ts:application, AgentOptions] Composes the whole request handler: management identity realm, control routes, login, observed gateway, token routes, Supabase compatible /v1, /mcp, /e_*/storage-credentials; agents off when the optional AgentOptions are absent.
- [src/control/handler.ts:controlHandler] Control plane dispatcher routing by path regex to studio, deployment-setup, sign-in, smtp, mail-templates, sms, auth-admin, share, invitations, services, realtime, scheduled-jobs, data-api, metrics/logs, functions, database, signing, keys and management metadata.
- [src/control/http.ts:managementHandler, body] Management metadata API under /management/v1: server health, capacity, organizations, members, audit, projects and environments with lifecycle, notifications, telegram channel, updates, mail, archived projects, relink, provision state; bounded JSON body reader.
- [src/control/auth.ts:ManagementIdentity, authenticate, managementPasswordIdentity, hasManagementAccess] Management identity: bearer verified at the dedicated management Supabase endpoint; access through MFA (aal2) or an audited password login within the management session window.
- [src/control/auth-config.ts:REGISTRY, ConfigField, authConfigView] Read-only Authentication view built from the imported auth config registry; saved values or pinned defaults, secrets shown only as set or not.
- [src/control/auth-admin.ts:AuthAnswer, authAdminThrough, authAdminHandler] Bounded proxy to one environment's Auth admin (audit listing, SAML SSO provider management) for owners and admins; never throws, answers unavailable when Auth is unreachable.
- [src/control/management-auth.ts:managementAuth] Proxies the management Auth realm: token, user, logout, settings, policy and TOTP factor routes with per route rate limits and lease guarded policy changes.
- [src/control/management-context.ts:withManagementAuthorization, requireCurrentManagement, refreshCurrentManagement] AsyncLocalStorage scope carrying a synchronous authorization check and an optional native refresh.
- [src/control/management-publication.ts:bindManagementPublication, managementPublication, publishManagementResponse] Binds read-only management state to a Response and republishes the same render after the final authorization lookup.
- [src/control/management-session.ts:managementSessionSeconds] Management session length from SBARBASE_MANAGEMENT_SESSION_SECONDS; default 2592000, minimum 3600, maximum 2592000.
- [src/control/management-security.ts:ManagementSecurity] Management auth policy, password and MFA grants, rate buckets, 60 second leases and session and token epochs over the shared catalog database.
- [src/control/bootstrap.ts:BootstrapState, BootstrapAuth, bootstrapOperator] First local operator: validates input, journalling intent, creates or recovers the Auth identity, verifies credentials and initializes the catalog; caller must hold the bootstrap lock.

### Catalog

- [src/control/catalog.ts:Catalog, CATALOG_SCHEMA_VERSION] Bun SQLite catalog of the whole control plane, schema version 10: organizations, memberships, projects, environments, provisioning, lifecycle, invitations, notifications, per environment service settings, audit events and management security; also exports the invitation, notification, service and lifecycle types and the bounded email and audit helpers.

### Access tokens and the agent surface

- [src/control/access-token-http.ts:accessTokenHandler] Routes /management/v1/access-tokens: GET list, POST create, DELETE /{id}, POST /revoke-all; signed-in person only, plaintext token returned once at creation.
- [src/control/access-tokens.ts:ACCESS_TOKEN, TOKEN_NAME, MAX_TOKEN_DAYS, AccessToken, AccessTokenStore] sbp_ plus 40 hex access tokens; SQLite store of digests with issue, resolve, alive, get, list, revoke, revokeAll; lifetime up to 365 days.
- [src/control/agent-admin.ts:AGENT_OPERATIONS, AgentOperation, availableAgentOperations] Fixed catalog of 39 agent operations mapping names to management routes; availability filtered by permission and scope, route field withheld.
- [src/control/agent-mcp.ts:isAgentMcpTool, agentMcpHandler] MCP server adding get_sbarbase_operations and execute_sbarbase_operation to the official tool list; executes through loopback GET /v1/agent/operations or POST /v1/agent/execute.
- [src/control/agent-permissions.ts:AGENT_PERMISSIONS, READ_PERMISSIONS, DANGEROUS_PERMISSIONS, SAFE_ADMIN_PERMISSIONS, parseAgentPermissions, hasAgentPermission] Twenty capability strings across projects, organization, auth, database, functions, storage, keys, logs, realtime; the read list is the default grant.
- [src/control/agent-sql.ts:SqlRefusal, SqlTarget, SqlRunner, developerSql] SQL runner as the environment developer login: bounded read-only cursor queries, writable multi-statement queries, migration history; 1 MiB query cap, 5 MiB result cap.
- [src/control/mcp.ts:MCP_FEATURES, mcpEndpoint] POST /mcp serving the official Supabase MCP server, stateless, both protocol generations, authenticated per request by access token.
- [src/control/supabase-api.ts:AgentDispatch, supabaseApi] Supabase compatible /v1 management API authenticated by sbp_ access tokens: organizations, projects, api-keys, database query and migrations, advisors, logs, functions, secrets, config.
- [src/control/capabilities.ts:CAPABILITIES] Static integration manifest: version 1, installation policy scope, console, /v1 and /mcp interfaces, pgmq and pg_stat_statements policies, available and unsupported lists.

### Organizations, invitations and API keys

- [src/control/invitations.ts:InvitationAccounts, invitationHandler] Unauthenticated invitation redeem plus owner/admin invitation management; joining needs a matching session email or account creation with a 12 to 256 character password.
- [src/control/keys.ts:KeyRecord, KEY_NAME, KeyStore] SQLite API key metadata store: sb_publishable_ and sb_secret_ tokens from 32 random bytes, digests only for secrets, runtime epoch bound, revoke, revokeAll, revokeBeforeEpoch.
- [src/control/key-http.ts:keyHandler] POST/GET /management/v1/environments/{uuid}/keys, DELETE /keys/{keyId}, GET /connection; raw key material returned once at creation.

### Environment settings, services and observation

- [src/control/data-api.ts:MAX_SCHEMAS, DataApiError, validateDataApi, mergeDataApi, dataApiHandler] GET and PUT /management/v1/environments/{uuid}/data-api; 1 to 16 exposed schemas, maxRows up to 1,000,000; an empty list means off via the sbarbase_empty schema.
- [src/control/database.ts:connection, savePassword, databaseHandler, externalDatabaseHandler] Direct database access routes: enable or reset with a fresh password shown once, external listener toggle; connections use user {runtime}_developer.
- [src/control/database-publication.ts:bindDatabasePublication, publishDatabaseResponse] Attaches tenant publication authority to a trusted Response and republishes after a final state reread.
- [src/control/database-workflow.ts:budgetStatus, databaseTunnel, databaseWorkflow, connectionDiagnostic] Picks the ready database endpoint for a purpose's connection mode; returns url, guidance, budget fit, an ssh tunnel command and PostgreSQL error code diagnostics.
- [src/control/deployment-setup.ts:DeploymentIntent, DeploymentRefusal, prepareDeployment, DeploymentSetupStore, deploymentSetupHandler] GET/PUT/POST deployment setup: repository validator as a python preview, DNS records preview, private SQLite store with If-Match revisions.
- [src/control/server-health.ts:parseServerMemory, serverDisk, createServerHealthReader] Host memory and disk snapshot reader with a 5 second cache; reads /proc/meminfo and statfs.
- [src/control/capacity.ts:Capacity, composeCapacity, capacityHandler] GET /management/v1/server/capacity and POST build-cache for installation operators; merges health snapshot, supervisor stats and host action into per filesystem levels.
- [src/control/observe.ts:observeHandler, dockerReader, redact, serviceLines, parseStats] GET metrics and logs per environment: docker CLI log and stats sources, secret redaction, per environment storage filtering.
- [src/control/placement.ts:validatePlacement, resolveRuntimePlacement, placementServices, validatePlacementTransition] Legacy and native dedicated placement validation and resolution; native transport stays closed (PlacementUnavailable).
- [src/control/ready-publication.ts:bindReadyEnvironmentPublication, publishReadyEnvironmentResponse] Binds tenant access to a Response and rechecks role and runtime synchronously before publishing.
- [src/control/realtime.ts:realtimeHandler] GET and PUT /management/v1/environments/{id}/realtime for owners and admins.
- [src/control/scheduled-jobs.ts:scheduledJobsHandler] GET and PUT scheduled jobs (cron, net.http) on or off for owners and admins.
- [src/control/services.ts:readStats, composeServices, servicesHandler, installationServicesHandler] The Services page: per environment service rows from catalog state plus gateway stats; installation wide settings for operators.
- [src/control/service-mode-http.ts:parseServiceChange, SERVICE_CHANGE_HELP] Parses service change bodies, exactly one key "enabled" boolean or "mode" with optional idle_minutes.
- [src/control/service-hints.ts:UNUSED_DEFAULT_DAYS, unusedDays, unusedHint, checkUnusedServices] Hourly look for plainly unused optional services; one info notice per service every 14 days; never changes a service.
- [src/control/on-demand.ts:Outcome, OnDemandOptions, OnDemand] Wake, hold and sweep logic for On demand services: per environment hold caps, hourly wake caps, minute cadence sleep decisions, kill switch.
- [src/control/on-demand-policy.ts:IDLE_FLOOR_MINUTES, WAKES_PER_HOUR, HOLD_MS, idleMinutes, DEFAULT_IDLE_MINUTES, DEFAULT_NEW_MODE] On demand policy constants: idle bounds 5 minutes to 7 days, 6 wakes per hour, 20 second hold with retry-after 2, 64 held max, 10 second functions drain, service idle defaults of 30 minutes (realtime) and 15 (functions), and On demand by default for Edge Functions but not Realtime.
- [src/control/settings-route.ts:SettingsRoute, settingsHandler, readPrivateJson, writePrivateFile] Shared private settings route machinery: spacing, revision and publication rules, 0600 writes into 0700 directories.
- [src/control/share.ts:shareHandler] GET and PUT gateway share per environment; invalid share 400, shares exceeding gateway capacity 409.
- [src/control/signing.ts:signingHandler] GET /management/v1/environments/{id}/signing-key and POST rotate; the secret never appears.
- [src/control/saml-key.ts:ensureSamlKey] Creates or validates the runtime's RSA 2048 SAML signing key file, mode 0600, never returned.
- [src/control/sign-in.ts:SignInSettings, settingsFromInput, view, signInHandler] Sign in settings: 20 OAuth providers plus the telegram custom provider, session lifetimes, site and redirect URLs, SAML key on enable; file version 2.
- [src/control/smtp.ts:SmtpError, readMail, smtpHandler] Custom SMTP settings for one environment; enabled false removes the mail file.
- [src/control/sms.ts:PROVIDERS, readSms, smsFromInput, smsHandler] SMS provider settings (twilio, twilio_verify, messagebird, textlocal, vonage); secrets written once, answers say only whether set.
- [src/control/mail-templates.ts:KINDS, readTemplates, templatesFromInput, mailTemplatesHandler, mailTemplateRoute] Auth mail template customization (six kinds) and the internal route serving applied bodies to the Auth container.
- [src/control/storage-credentials.ts:storageCredentialIssuer, StorageIssuerOptions] POST storage-credentials issuer: sb_storage_refresh_ bearer matched against enabled policies, HS256 tokens expiring after 3600 seconds.
- [src/control/storage-credentials-private.ts:validateStorageCredentialPolicies, readStorageCredentialPolicies] Bounded, ownership checked read of the storage credential policy file and validation of fanio_ roles, purposes and windows.

### Edge Functions

- [src/control/function-contract.mjs:ENTRYPOINTS] Accepted function entrypoints index.ts, index.js, index.tsx, index.jsx, index.mjs; typed in function-contract.d.mts.
- [src/control/functions.ts:FUNCTION_NAME, DeployError, deployment, stageVersion, commitVersion, changeSecrets, functionsHandler] Function deploys: atomic staged versions behind the manifest, 10 MiB body, 500 files, 100 secrets, secrets.json 0600; console routes list, source, download, metrics, logs, usage, output.
- [src/control/functions-read.ts:functionFiles, functionSource, functionArchive, secretDigest, functionNames, redactCallPath] Reads deployed function files for source view and ZIP download; HMAC secret digests kept outside the mounted folder; call path redaction for logs.
- [src/control/functions-read.ts:DEFAULT_SECRETS] The secrets view ships a fixed default catalog of ten names: SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY marked provided; SUPABASE_DB_URL, SUPABASE_PUBLISHABLE_KEYS, SUPABASE_SECRET_KEYS and SUPABASE_JWKS marked not provided; SB_REGION, SB_EXECUTION_ID and DENO_DEPLOYMENT_ID unknown until checked.
- [src/control/functions-write.ts:BootResult, bootThrough, bootResultOf, settingsChange] Boot checks a staged function on the worker (POST /_sb_boot); a refused version never goes live; settings accept exactly verify_jwt.
- [src/control/functions-worker.ts:UsageAnswer, usageThrough, usageView, maskValues] Per function usage from the worker's /_sb_stats route (1440 buckets, 200 lines) rendered as chart points; secret masking.
- [src/control/functions-storage.ts:functionsStorage, functionsStorageListeners] Per environment loopback listeners forwarding storage paths to the shared Storage with x-forwarded-host {runtime}.storage.internal; only in-subnet sources admitted.

### Studio

- [src/control/studio.ts:SESSION_MS, studioCookie, signStudio, verifyStudio, studioHandler, studioProxy, studioUpstream] Studio session cookies, one minute enter tickets, the browser facing proxy with streamed re authorization, and the /e_*/(auth|rest|storage) upstream proxy admitting only the environment's service key.
- [src/control/studio-host.ts:studioHosts, proxyStudioHosts] Studio host pattern from SBARBASE_STUDIO_HOST, default {id}.studio.localhost; public unless ending .localhost.
- [src/control/studio-identity.ts:identifyStudioDocument, studioIdentityJs] Rewrites the Studio document with no-store headers and an injected identity script labeling the tab from /__sbarbase/navigation.
- [src/control/studio-progress.ts:STUDIO_STEPS, studioProgress] Reads the worker written Studio start progress file with strict shape checks.
- [src/control/studio-smtp.ts:studioSmtpConfig] Pinned Studio Emails screens backed by the smtp and mail-templates handlers; authorization rechecked around every response.
- [src/control/studio-smtp-assets.ts:transformStudioSmtpAsset, studioSmtpCacheJs] Patches pinned Studio chunks for the SMTP screens; sha256 pinned, fails closed with 503 on any mismatch.
- [src/control/studio-workspace.ts:studioWorkspaceHtml, studioWorkspaceAsset] Optional environment selector page (/__sbarbase/workspace assets) with self-only CSP and no-store.
- [src/control/telegram-notifications.ts:TOKEN, TelegramNotifications] Telegram notification channel: bot token validated with getMe, 30 minute chat link, test message, disconnect; state over three private files.

### Lifecycle and transfer

- [src/control/lifecycle-contract.ts:softCoverage, RETENTION_MS, validateResources, validateDurableInventory, validateLifecycleCoverage] Lifecycle type vocabulary and inventory validators: coverage dispatch, 7 day retention, SHA-256 digests; shared coverage refused.
- [src/control/lifecycle.ts:LifecycleAdapter, enrollLifecycleResources, runLifecycleOperation] Drives adapter actions (inspect, quarantine, restore, purge, migrations, readiness) under validated coverage and refreshed authorization.
- [src/control/lifecycle-authority.ts:LifecycleAuthorizationStore, NativeLifecycleAuthority, captureLifecycleAuthorization, requireLifecycleAuthorization] Immutable private-file credential store and concrete native authority for lifecycle operations; realm read through lab/lifecycle_auth_realm.py.
- [src/control/lifecycle-recovery.ts:installedLifecycleAdmission] Purge admission running lab/lifecycle_recovery.py; returns a 64 hex receipt or null.
- [src/control/durable-lifecycle.ts:PythonRun, durableInventoryDeriver, durableAdapter, runNextDurableOperation] Runs lab/durable_inventory.py and lab/durable_lifecycle.py to derive inventories and execute durable lifecycle operations with journalled effects.
- [src/control/storage-settlement-contract.ts:validateSourceSettlementReceipt, compareSourceSettlementReceipt, requireNativeStorageSettlement] Source side checks of storage write settlement receipts against expected context and live observations; native authority always refused.
- [src/control/transfer-contract.ts:validateTransferBinding, sameTransferBinding] Transfer operation binding vocabulary (16 fields, per role OIDs and digests) with pure validation and comparison.
- [src/control/transfer-history.ts:CurrentTransferHistoryQuery, TransferHistoryError] Proves current transfer history: identity, catalog row state, hash chained inventory generations, maintenance fence, authority proof inside one transaction.
- [src/control/transfer-store.ts:TransferInventoryStore, TransferInventoryError] Immutable hash chained inventory generations with CAS head advance, trusted publication capabilities and immutability triggers.
- [src/control/store-version.ts:refuseNewer, migrateStore, hasSchema, storeVersion] SQLite store version ladder helpers: refuse newer stores, migrate under an IMMEDIATE transaction.

### Platform updates

- [src/control/updates.ts:UPDATES_DIRECTORY, UpdatesView, updatesView, requestUpdate, validateSettings] Console side of platform updates: reads supervisor state files under .lab/upgrades, validates settings and records apply, rollback or check requests.

## Invariants

### Access tokens and the agent surface

- [src/control/access-token-http.ts:accessTokenHandler] A token cannot make, list or revoke tokens; only a signed-in person passes authenticate before any token action.
- [src/control/access-token-http.ts:accessTokenHandler] Organization or project scope must exist in the caller's current reach, else 404; TokenRefusal answers 400, Forbidden 403, anything else 500.
- [src/control/access-token-http.ts:accessTokenHandler] If the activity log write fails after issuance, the just issued token is revoked and the error rethrown.
- [src/control/access-tokens.ts:AccessTokenStore.issue] Actor at most 200 characters, name matches TOKEN_NAME, days an integer 1 to 365, non-all scope a UUID, at most 50 live tokens.
- [src/control/access-tokens.ts:AccessTokenStore] Only the SHA-256 digest is stored; the plaintext token is returned once and never recoverable.
- [src/control/access-tokens.ts:AccessTokenStore.resolve] A token resolves only while unrevoked, unexpired and its owner's token and policy epoch are unchanged.
- [src/control/access-tokens.ts:AccessTokenStore.migrate] Schema 0 tokens migrate to read capability sets only: existing broad tokens get READ_PERMISSIONS, write grants must be reissued explicitly.
- [src/control/agent-permissions.ts:parseAgentPermissions] Permissions must be distinct known capabilities, no more than the total count; a read-only token cannot grant write capabilities.
- [src/control/agent-admin.ts:AGENT_OPERATIONS] Fixed routes only: no arbitrary management URL, no account security, no token minting, no purge.
- [src/control/agent-mcp.ts:agentMcpHandler] Requests without an authenticated caller binding throw; unknown tools, unknown argument fields and operation names over 100 characters are refused.
- [src/control/agent-sql.ts:developerSql] Read-only queries run as one prepared statement inside a READ ONLY transaction that is always rolled back, so nothing persists.
- [src/control/agent-sql.ts:developerSql] At most 1000 parameters; results read in 500-row cursor batches refused past 5 MiB; statement_timeout 120s plus a 130s deadline cancelling from a second connection.
- [src/control/agent-sql.ts:password] Runtime id must be e_ plus 24 hex; the saved password must be 24 to 128 url-safe characters, else 409 without disclosure.
- [src/control/agent-sql.ts:failure] Error answers carry only the PostgreSQL message truncated to 2000 characters, never connection details; unreachable databases answer 503.
- [src/control/agent-sql.ts:migrate] The migration and its history row commit together; UTC timestamp versions are bumped one second past the latest to stay ordered.

### Supabase compatible API, MCP and capabilities

- [src/control/supabase-api.ts:find] Project refs must match /^[a-p]{20}$/ and resolve to exactly one in-scope directory entry, else 404.
- [src/control/supabase-api.ts:writer] A viewer role is refused 403 for any write shaped call.
- [src/control/supabase-api.ts:currentDatabase] Before effects the token must still be alive (401) and the environment unchanged in runtime and state (409).
- [src/control/supabase-api.ts:route] A read-only token may only read; /database/query is the one write shaped call it may make and then runs read only.
- [src/control/supabase-api.ts:executeOperation] Write risk operations apply only with explicit dry_run false; otherwise the answer is a preview that checks permission and target but changes nothing.
- [src/control/supabase-api.ts:executeOperation] Input admits only operation, project_ref, organization_id, input, dry_run; auth.sso.delete and keys.revoke need exactly one UUID field.
- [src/control/supabase-api.ts:executeOperation] logs.read GET input admits only source from a whitelist, lines 1 to 1000, and a boolean errors flag.
- [src/control/supabase-api.ts:deploy] Deploys need ?slug= matching FUNCTION_NAME, multipart/form-data, at most 10 MiB, and an entry point file (index.ts).
- [src/control/supabase-api.ts:splitDeployFiles] File names may not be empty, absolute, or contain . or .. segments; _shared names go to the shared bundle.
- [src/control/supabase-api.ts:databaseReady] Only a write capable call turns database access on; a read never enables it, and enabling answers 409 'try again in a minute'.
- [src/control/supabase-api.ts:route] /postgrest PATCH keeps db_pool fixed at 3 and starts partial changes from the last applied settings, never the served view.
- [src/control/supabase-api.ts:supabaseApi] Rate limits: 600 invalid token requests and 300 per token requests per minute, else 429.
- [src/control/supabase-api.ts:route] One publishable key issuance per environment at a time via the issuing promise map; created only for write capable non-viewer tokens.
- [src/control/supabase-api.ts:supabaseApi] The token's liveness is re-checked after the route ran, so a token revoked mid-request still answers 401.
- [src/control/mcp.ts:mcpEndpoint] Requests without a live access token answer 401 naming the sbp_ bearer scheme; when admit refuses, 429.
- [src/control/mcp.ts:mcpEndpoint] The body is read within a 10 MiB cap, then the token is re-resolved; a token expired or revoked mid request gets 401 and no tool uses the old grant.
- [src/control/mcp.ts:mcpEndpoint] Nothing is kept between requests: each request builds its own server for its token; a read-only token gets the read-only tool set.
- [src/control/mcp.ts:mcpEndpoint] queryLogs and getHealthAdvisors are removed from the platform; getProjectUrl revalidates the token before and after resolving a project URL.
- [src/control/capabilities.ts:CAPABILITIES] Declares that every operation still checks token scope, membership, read-only status and current environment readiness; the manifest does not report installed extension state.

### Management identity and the HTTP frame

- [src/control/auth.ts:passwordClaims] Claims parsed only after Auth validated the token: sub equals the actor, session a UUID, future expiry, aal aal1 or aal2; headers over 8192 bytes and anonymous users give null.
- [src/control/auth.ts:hasManagementAccess] aal1 requires zero verified factors plus an audited password login confirmed by security.passwordGranted within management session seconds; aal2 requires a granted totp.
- [src/control/application.ts:application] The management Auth endpoint must be http or https with no userinfo, query or hash and path exactly /.
- [src/control/application.ts:application] Management routes rate limit 1200 per minute globally and 120 per actor, answering 429 'Too many management requests' past either; except invitation redemption every route needs a password identity passing hasManagementAccess, else 401 or 403 mfa_required.
- [src/control/application.ts:application] Before publication the exact bearer is re-fetched and must match every identity field, else Forbidden; the response publishes only while still current.
- [src/control/application.ts:application] Token dispatch re-checks liveness and scope before and after the call; dead token 401, out of scope 403.
- [src/control/application.ts:application] Token routes sit on a separate table: an access token cannot reach the token routes themselves.
- [src/control/application.ts:application] Environment restore, purge and resume go through NativeLifecycleAuthority; a mismatched authority actor answers 403.
- [src/control/application.ts:application] The MCP endpoint admits 300 requests per minute per valid token and 600 per minute for invalid bearers; project URL resolution needs projects.read and an in-scope project.
- [src/control/bootstrap.ts:bootstrapOperator] Email at most 254 and well formed, password 12 to 1024 characters, organization at most 100 without control characters.
- [src/control/bootstrap.ts:bootstrapOperator] Intent is journalled before Auth creation so recovery can work across a crash via the Auth-side marker.
- [src/control/bootstrap.ts:bootstrapOperator] A recorded identity that disappears refuses instead of silently creating another owner; credentials must verify to the same identity id.
- [src/control/bootstrap.ts:bootstrapOperator] No password or token belongs in the journal or the catalog.
- [src/control/management-security.ts:ManagementSecurity] management_auth_policy is enforced to one row (singleton=1); mfa_required defaults to 1.
- [src/control/management-security.ts:ManagementSecurity.grantPassword] Password and MFA grants are refused while the actor is recovering, on actor epoch mismatch, or stale policy epoch; MFA also refuses when verified is not after the revoked watermark.
- [src/control/management-security.ts:ManagementSecurity] management_token_epoch is seeded once from management_mfa_epoch and never again: sign out ends sessions but leaves access tokens alive; revoke ends both.
- [src/control/management-security.ts:ManagementSecurity.lease] Leases expire after 60 seconds; renew extends only a lease still held and never resurrects an expired operation.
- [src/control/management-security.ts:ManagementSecurity.promote] First verified enrollment bumps the epoch, ending password and Studio sessions without rejecting the new verification.
- [src/control/management-security.ts:ManagementSecurity.rate] Expired password grants, MFA grants and rate buckets are pruned inside the same transaction that writes.
- [src/control/management-auth.ts:managementAuth] apikey header must equal the realm publishable key; bodies over 8192 bytes or slower than 5 seconds refused; only the listed original Auth routes are reachable.
- [src/control/management-auth.ts:managementAuth] Rate limits: global 600 per minute, password 60, per account 10 per 10 minutes, refresh 120, actor 120, enroll 5 per hour, challenge 30, verify 10, unenroll 5 per hour.
- [src/control/management-auth.ts:managementAuth] Policy changes need an installation owner with a fresh verified code within 300 seconds holding the security lease; one security operation per account at a time, else 409.
- [src/control/management-auth.ts:managementAuth] Unenrolling a verified factor requires management MFA and, when policy demands, another verified factor; grants revoked and removal recorded either way.
- [src/control/management-auth.ts:managementAuth] Password and verify grants are reidentified from the upstream access token before recording; responses drop access-control and set-cookie headers and are no-store.
- [src/control/management-publication.ts:publishManagementResponse] No await separates current scope, rows and serialized response; a bound response from another catalog answers 403; Forbidden 403, not ready 409, else 503.
- [src/control/management-session.ts:managementSessionSeconds] A missing, malformed or out of range value falls back to the default; only 1 to 8 digit values within the bounds are honored.
- [src/control/http.ts:body] Bodies must be application/json, at most 4096 bytes, read within 5 seconds, with exactly the allowed keys and a string name; violations answer 400 Invalid request.
- [src/control/http.ts:refusal] UpdateRefusal keeps its status; InventoryRefusal 409 with reason; InputError and invalid messages 400; Forbidden 403; listed conflict messages 409; anything else 500.
- [src/control/http.ts:mailEntries] A missing mail state file means every environment unconfigured; an existing unreadable file is an error, never silently unconfigured; only recorded fields are copied, credentials reduced to set or none.
- [src/control/http.ts:notificationState] An event counts undelivered while any channel has not reached delivered; at most 50 recent events, owner and admin roles only.
- [src/control/http.ts:/management/v1/environments/{id}/restore|purge|resume] The catalog commits the new epoch before keys are revoked; restore revokes only keys of earlier epochs, so duplicate requests preserve the restored epoch's keys.
- [src/control/http.ts:/management/v1/organizations|projects|environments/{id}] Environment deletion answers 202 turning_off while optional services are on; the catalog commits before key revocation; failed revocation still answers 500 after deletion.
- [src/control/http.ts:/management/v1/projects/{id}/move] Ownership commits only after every source runtime key has been revoked, via a callback during the transfer.
- [src/control/http.ts:/management/v1/organizations] Only installation operators create organizations, and only owners and admins of the bootstrap organization; the creator becomes the new organization's owner.
- [src/control/http.ts:/management/v1/organizations/{id}/members/{member}] Role must be owner, admin or viewer; removing the last owner answers 409; unknown member 404.
- [src/control/http.ts:/management/v1/updates] Operators only; apply requires a semver version and acknowledged true confirms the database migration warning; settings are revalidated and the operator rechecked after the body.
- [src/control/http.ts:/management/v1/notifications/telegram] Only installation owners change the channel; linking discards the telegram backlog from before the link time so a new chat never receives old events.
- [src/control/auth-admin.ts:authAdminThrough] Only /admin/audit and /admin/sso/providers paths are callable; not a general proxy; nothing throws, failures answer unavailable.
- [src/control/auth-admin.ts:ALLOWED] The callable path shapes are exactly /admin/audit, /admin/sso/providers and /admin/sso/providers/<id> with an id of 36 hex or dash characters; a path that does not start with a single slash, or matches none of these, answers unavailable.
- [src/control/auth-admin.ts:auditEntry] Auth admin answers are projected to fixed field sets (audit: id, created_at, ip_address, actor, action, log_type; provider: id, entity_id, domains, created_at, updated_at); every other field Auth returns, such as traits, is dropped.
- [src/control/auth-admin.ts:ssoInput] A metadata URL is refused; metadata_xml must carry an EntityDescriptor with no DOCTYPE or ENTITY; domains are 1 to 20 hostnames, deduplicated.
- [src/control/auth-admin.ts:authAdminHandler] Auth's refusal message passes through truncated to 200 characters; audit page up to 100000, per_page up to 100.
- [src/control/auth-admin.ts:authAdminHandler] A failure recording the SSO provider in the activity log must not fail the answer; the error is swallowed.

### Catalog

- [src/control/catalog.ts:invitationEmail] Rejects empty or over 254 character addresses and anything failing the plain email regex; throws Error('Invalid email').
- [src/control/catalog.ts:CATALOG_SCHEMA_VERSION] Must be bumped with each step of Catalog.migrate(); currently 10.
- [src/control/catalog.ts:DataApiState] A saved change that was refused stays unserved forever, even after a restart; served reflects what the runtime last wrote.
- [src/control/catalog.ts:NOTIFICATION_DETAIL_KEYS, notify] Detail keys are closed per kind, so a caller cannot add a field and cannot add a secret; unexpected or missing fields throw before any row exists.
- [src/control/catalog.ts:NotificationReason] Exit code 75 is the whole protocol a refused child may publish; a capacity refusal keeps the producer's fine reason, or records unrecorded.
- [src/control/catalog.ts:NOTIFICATION_WINDOW_SECONDS] Severity windows for collapsing repeats: info 3600s, warning 1800s, critical 300s.
- [src/control/catalog.ts:NOTIFICATION_MAX_ATTEMPTS, NOTIFICATION_BACKOFF_SECONDS, settleNotification] Notification delivery caps at 8 attempts; backoff steps through 15, 60, 300, 1800 then 7200 seconds, clamped at the last tier.
- [src/control/catalog.ts:NOTIFICATION_RETENTION_MS] Notifications are retained 30 days.
- [src/control/catalog.ts:NOTIFICATION_LEASE_MS] A delivery claim lease lasts 30 seconds.
- [src/control/catalog.ts:credentialShape] Fail closed: matching a credential shape means no bytes leave the process and the delivery settles failed.
- [src/control/catalog.ts:NOTIFICATION_IDENTIFIER] e_ identifiers and uuids are rewritten to 'id' before credential scanning, so catalog identifiers cannot be mistaken for keys.
- [src/control/catalog.ts:INVITATION_TTL_MS] Invitations expire after 7 days.
- [src/control/catalog.ts:tokenHash] Hashes invitation tokens with sha256 via node:crypto createHash.
- [src/control/catalog.ts:ENVIRONMENT_LIMIT] Actor IDs must come from verified management authentication, never request bodies or application JWTs; internal control-plane boundary, not an HTTP API.
- [src/control/catalog.ts:GatewayShareState] total and allocated describe the whole installation, so only installation operators receive them.
- [src/control/catalog.ts:InstallationServices] Realtime on demand needs operator opt in because its measured wake (12.3 to 14.8 s) exceeds the 10 seconds supabase-js allows a channel to join; gateway limits shown read only, not console changeable.
- [src/control/catalog.ts:NOTIFICATION_SUBJECT_PREFIX] Notification subject identifiers carry the e_ prefix.
- [src/control/catalog.ts:StudioNavigation] The authorized Studio switcher reads metadata only, without starting another runtime.
- [src/control/catalog.ts:constructor] A file backed catalog is chmodSync'd to 0o600; ':memory:' is skipped.
- [src/control/catalog.ts:constructor] Notification channels must be non-empty and each in email, webhook, telegram; duplicates are removed.
- [src/control/catalog.ts:migrate] A catalog whose user_version exceeds CATALOG_SCHEMA_VERSION is refused, never read with rules it was not written for.
- [src/control/catalog.ts:migrate] Migration is one immediate transaction that stamps PRAGMA user_version to 10 at the end.
- [src/control/catalog.ts:migrate] project_archives must exist after migration or construction throws 'Project archive migration unavailable'.
- [src/control/catalog.ts:migrate] A catalog with duplicate project names stays at version 1: the unique index is deferred and new duplicates are refused by writes.
- [src/control/catalog.ts:allowTelegramDeliveries] Widening the channel CHECK rebuilds notification_delivery with its rows in one transaction; idempotent, skipped when telegram already allowed.
- [src/control/catalog.ts:requireEnvironmentCapacity] Environments holding a slot (queued, running, succeeded, not purged) must stay below ENVIRONMENT_LIMIT else throw.
- [src/control/catalog.ts:name] Names must be non-empty after trim, at most 100 characters, with no control characters.
- [src/control/catalog.ts:actor] Actors must be non-empty, at most 200 characters, without whitespace or control characters, and requireCurrentManagement must pass.
- [src/control/catalog.ts:require] The actor's membership role must be among the required roles else Forbidden; unknown memberships too.
- [src/control/catalog.ts:environmentProject] An unknown environment or one with non active lifecycle answers Forbidden exactly like an out of role environment.
- [src/control/catalog.ts:notify] Every notification string is scanned for credential shapes; content refusal fails closed inside the caller's transaction.
- [src/control/catalog.ts:notify] Detail field names ending _secret, _password or _token are always refused.
- [src/control/catalog.ts:notify] The runtime subject must match 'e_' plus 24 hex characters; other subjects are capped at 64 characters.
- [src/control/catalog.ts:notify] An open dedupe window suppresses: occurrences and last_at are bumped instead of inserting a new row; the window lives in the catalog, not a process.
- [src/control/catalog.ts:notify] Kind, severity and reason must be known values; window_until comes from the severity keyed window and expires_at from the retention constant.
- [src/control/catalog.ts:initializeInstallation] Bootstrap happens once; a retry must match the recorded operation and actor and still hold the owner role, so revoked authority is not resurrected.
- [src/control/catalog.ts:setMember] The last owner cannot be demoted or removed.
- [src/control/catalog.ts:changeMember] Demoting or removing a member cancels their unused invitations, so old invitation links lose the inviter's authority.
- [src/control/catalog.ts:createInvitation] Only owners invite to the owner role, and only owners bring anyone into the bootstrap organization; only the token's SHA-256 is stored.
- [src/control/catalog.ts:acceptInvitation] The inviter must still be able to grant the role now; a joining member keeps the higher of their current and invited role.
- [src/control/catalog.ts:invitationFor] Unknown, used, cancelled and expired tokens all return undefined, so callers cannot distinguish them.
- [src/control/catalog.ts:auditEvents] Limit must be a safe integer from 1 to 500; the same bound applies to managementSecurityAudit.
- [src/control/catalog.ts:auditEvents] Events are shown only while their subject belongs to the organization; a transferred project shows only events since arrival; non member actors are shown as 'outside'.
- [src/control/catalog.ts:setGatewayShare] Only an installation operator may set a share ('Forbidden' otherwise); it must be a safe integer 1 to GATEWAY.ceiling for an environment that is ready (its provision job succeeded and its runtime is not deleted, else 'Environment is not ready'); a raise is refused when total allocated shares would exceed GATEWAY.total.
- [src/control/catalog.ts:setInstallationServices] Out of range values are refused, never clamped; unusedDays within floor and ceiling, idle minutes validated, defaultMode only off or on_demand.
- [src/control/catalog.ts:withReadyEnvironment] Ready means the provision job succeeded and the runtime is not deleted; otherwise 'Environment is not ready'.
- [src/control/catalog.ts:requestDataApi] A change is refused while the previous one is pending; the same guard applies to realtime, scheduled jobs, functions, database access and signing rotation.
- [src/control/catalog.ts:setServiceMode] On demand is selectable only when available for the service; idle minutes must be valid (floor 5); a pending change blocks the request.
- [src/control/catalog.ts:DATA_API_DEFAULT] The default Data API settings, used when none are saved, are schemas ['public'], extra_search_path ['public'] and maxRows null, which is no row cap.
- [src/control/catalog.ts:requestServiceChange] Returns pending while a change runs, noop when already as asked (force re-asks), requested otherwise; every request is an audit event with actor and reason.
- [src/control/catalog.ts:cancelSleep] Only a pending stop with actor 'system:idle' is cancelled; one row must change exactly.
- [src/control/catalog.ts:requestHostAction] Only 'build_cache_clear' is valid; one at a time; an unfinished pending or running request stops blocking after 30 minutes.
- [src/control/catalog.ts:setExternalDatabase] Opening external database access requires direct database access with desired on and state on.
- [src/control/catalog.ts:requestDatabasePasswordLocal] Needs database access already desired on and refuses while a change is pending.
- [src/control/catalog.ts:databaseWorkflowState] Requires managementSecurity.epoch(actor) to equal the given epoch and, when given, the runtime to match.
- [src/control/catalog.ts:beginSoleOwnerRecovery] Target, factor and receipt must be UUID shaped and the reason known; only one pending host recovery per target; no HTTP handler admits it.
- [src/control/catalog.ts:grantManagementMfa] Host recovery completion requires a pending requested recovery row and a matching epoch; the target must be the sole owner.
- [src/control/catalog.ts:withManagementPublication] Management publication is serialized with membership and ownership writes; the operation must return a Response and the management context must hold before and after.
- [src/control/catalog.ts:recoverProvisioning] The caller must hold the installation's exclusive worker lock across recovery, claim, effects and completion; no time-based lease stealing.
- [src/control/catalog.ts:recordAgentOperation] Token must be UUID shaped, operation a lowercase dotted name of at most 100 chars, and the subject must belong to the organization.
- [src/control/catalog.ts:requestSignIn] The audit entry keeps changed setting key names only, never values.
- [src/control/catalog.ts:finishProvision] Failure code must be capacity_exceeded or runtime_failed; refusalReason must be a known notification reason; settlement requires the running claim to match exactly or throws Stale provisioning claim.
- [src/control/catalog.ts:applyProvisionReceipt] Provisioning outcome is only exit code 0 or 75; receipt replays must match runtime, claim and exit code exactly or throw Provisioning receipt mismatch.
- [src/control/catalog.ts:recoverPreflightReceipt] Preflight recovery allows at most two retries per environment; the third decision fails the job and emits a critical retry_limit notification.
- [src/control/catalog.ts:deleteEnvironment] Epoch increments must stay safe integers (Runtime epoch exhausted); deletion requires a recorded non-empty exact ownership inventory that passes coverage validation.
- [src/control/catalog.ts:restoreEnvironment] Lifecycle operation ids are UUIDs and never reused across environment_lifecycle or lifecycle_effects; restore fails after retain_until, purge fails before it.
- [src/control/catalog.ts:purgeEnvironment] Purge requires the installation operator and a non-null recovery receipt from lifecycleAdmission; durable coverage is refused because shared writer isolation is unavailable.
- [src/control/catalog.ts:finishLifecycle] A lifecycle operation cannot finish successfully until every recorded resource has a done effect; a finished deletion extends retain_until to at least now plus RETENTION_MS.
- [src/control/catalog.ts:transferProject] Requires owner authority in source and destination; refuses while any lifecycle operation is active or a provision job is running; queued jobs are cancelled visibly with reason project_transferred.
- [src/control/catalog.ts:deleteOrganization] The installation bootstrap organization can never be deleted; an organization that still has projects can never be deleted.
- [src/control/catalog.ts:deleteProject] Archiving requires schema version at least 10 and every environment already deleted or purged without failure; lifecycle runtimes must be unheld.
- [src/control/catalog.ts:registerDurableInventory] A recorded ownership inventory is immutable; changes are refused while coverage differs or a lifecycle operation is active.
- [src/control/catalog.ts:claimProvision] The idle poll checks for queued work outside the write lock; an authority mismatch cancels the job instead of blocking the queue.
- [src/control/catalog.ts:claimNotifications] Only the process holding the installation worker lock calls this, so no lease stealing rule is needed; expired claims past the lease are reclaimed.
- [src/control/catalog.ts:settleNotification] Only the attempt holding the current claim can move a delivery row; older replays are rejected as stale; settlement never touches provision_jobs or audit events.
- [src/control/catalog.ts:pruneNotifications] An event with a pending or claimed delivery is never pruned; undelivered events age visibly instead of being deleted.
- [src/control/catalog.ts:changeRuntimeRouting] Routing revision is an optimistic CAS, a stale revision is refused; pause only from unmaintained, stage and resume only from maintenance; revision must stay a safe integer.
- [src/control/catalog.ts:relinkEnvironment] Matching is by id only; an organization or project with the same name and another id is refused, nothing is ever attached by name; every refusal changes nothing.
- [src/control/catalog.ts:deletionPreflight] Deletion refuses while provisioning is queued or running, while any runtime service is still on, or when no provisioning operation exists.
- [src/control/catalog.ts:assertLifecycleOperation] Every lifecycle mutation and assertion checks transfer_runtime_guards first; a held runtime throws Lifecycle authority revoked.
- [src/control/catalog.ts:settleNotification] A notification error token must be null or a string of at most 60 characters matching [a-z0-9_]+.

### Environment settings, services and observation

- [src/control/data-api.ts:names] Schema lists need 1 to 16 names matching ^[a-z_][a-z0-9_]{0,62}$, no duplicates; graphql_public is refused, as are platform schemas (internal set, pg_, sbarbase, supabase prefixes) unless whitelisted.
- [src/control/data-api.ts:validateDataApi] maxRows must be an integer from 1 to 1_000_000 or null; with no schemas or only sbarbase_empty the settings store [sbarbase_empty], turning the Data API off.
- [src/control/database.ts:savePassword] Runtime must match ^e_[a-f0-9]{24}$; a password is made only when the login is turned on or reset and is shown only in that answer, written 0600 inside a 0700 directory.
- [src/control/database.ts:databaseHandler] PUT takes exactly {'enabled': boolean} (one key); password reset answers 409 unless access is already on; a pending change answers 409 'Database access change in progress'.
- [src/control/database.ts:externalDatabaseHandler] State is pinned to the management epoch captured at authentication and revalidated after awaits; PUT also requires database access to be on.
- [src/control/database-publication.ts:publishDatabaseResponse] Publication authority exists only for the exact Response a trusted handler bound; state is reread at publication and 'Environment is not ready' becomes 409, everything else 403.
- [src/control/database-workflow.ts:endpointUrl] Endpoints need port 1..65535, database equal to the runtime id, user runtime_developer (direct) or runtime_developer.runtime (pooled), and a DNS or bracketed IP host without embedded credentials.
- [src/control/database-workflow.ts:endpointUrl] Every workflow and tunnel URL carries the literal `[YOUR-PASSWORD]` where the password goes; the module computes from admitted endpoints and holds no secret.
- [src/control/database-workflow.ts:budgetStatus] Every budget number must be a safe integer, operationsReserve at least 10, and developer and poolClients at least poolBackends; otherwise refusal.
- [src/control/database-workflow.ts:databaseWorkflow] Runtime must match ^e_[a-f0-9]{24}$ and purpose be one of five values; endpoint modes unique, ready a boolean; mode is transaction for serverless, session for session-state, else direct.
- [src/control/data-api.ts:splitNames] A partial Data API change may give schemas or extra_search_path as one comma separated string; it is split on commas, trimmed and emptied entries dropped, as Supabase's API and config.toml join them; a non-string is refused.
- [src/control/deployment-setup.ts:boundedBody] Body capped at 32768 bytes from content-length and again while streaming, 10 second read timeout; aborted, timed out or oversized reads are refused before parsing.
- [src/control/deployment-setup.ts:prepareDeployment] Validator stdout capped at 65536 and stderr at 4096; nonzero exit refuses 'configuration'; any other failure becomes 'validator_unavailable'; the child is killed after 10 seconds.
- [src/control/deployment-setup.ts:openDirectory] The directory must be absolute and resolved; each component is opened O_NOFOLLOW through /proc/self/fd and the final inode must be process owned with no group or other permission bits.
- [src/control/deployment-setup.ts:DeploymentSetupStore] The store file is opened O_NOFOLLOW and must be a regular, uid owned, 0600, single link file; save refuses a stale revision with revision_conflict.
- [src/control/deployment-setup.ts:deploymentSetupHandler] PUT requires a decimal If-Match revision; the actor is re-derived after body and probe awaits and must still match, with epoch, operator, runtime and routing rechecked at every await.
- [src/control/invitations.ts:json] Redeem bodies are capped at 8192 bytes by declared content-length and actual read; larger or unparseable bodies yield the invalid invitation answer.
- [src/control/invitations.ts:invitationHandler] Only failed redeem attempts count toward 20 per minute, so noise never blocks a valid token; over the limit answers 429.
- [src/control/invitations.ts:/management/invitations/redeem] Joining with an existing session requires the session email to equal the invited email; passwords below 12 or above 256 characters are refused.
- [src/control/invitations.ts:invitationHandler] Owner invitations, and any invitation in the bootstrap organization, publish only to owners; others allow owner and admin.
- [src/control/keys.ts:KeyStore.issue] Environment must match a lowercase name pattern, kind publishable or secret, name KEY_NAME, epoch a safe nonnegative integer; violations throw.
- [src/control/keys.ts:KeyStore.resolve] Lookup requires an unrevoked key whose digest and runtime epoch equal the current epoch; tokens longer than 8192 bytes are refused without a query.
- [src/control/keys.ts:KeyStore] Secret keys are stored only as SHA-256 digests and shown once; publishable tokens are stored but the digest decides every lookup; the database file is chmod 0600.
- [src/control/key-http.ts:keyHandler] A key whose audit record cannot be written is revoked again, so no key exists that the audit log does not show; clients never supply runtime, role or actor.
- [src/control/mail-templates.ts:normalize] Version 1 with a 64 hex token; kinds limited, only subject and body, subject 200 bytes single line, body 32768 bytes, no NUL, malformed Unicode refused.
- [src/control/mail-templates.ts:field] Go template braces must pair correctly in order; a lone or unbalanced marker refuses the field.
- [src/control/mail-templates.ts:mailTemplateRoute] Token compared in constant time and every failure answers the same 404, so unknown environment, kind or token cannot be distinguished.
- [src/control/observe.ts:observeHandler] Logs need the write role (owners and admins), metrics any member; both need a ready environment.
- [src/control/observe.ts:observeHandler] lines must be an integer 1 to 1000 and source one of SOURCES, else 400; unknown routes 404, non GET 405.
- [src/control/observe.ts:observeHandler] After reading, readiness and the runtime epoch are rechecked; any change answers 409 instead of the data.
- [src/control/observe.ts:containerName] The runtime must match e_ plus 24 hex digits or containerName throws.
- [src/control/observe.ts:serviceLines] Storage lines are kept only when they name this environment's runtime; lines are cut at 4000 characters and redacted before leaving the server.
- [src/control/observe.ts:run] A docker exit is empty for 'no such container'; any other failure raises 'Docker is unavailable', which the logs route answers 503.
- [src/control/observe.ts:observeHandler] Metrics stats are cached per runtime for 10 seconds; a stats failure becomes an empty list.
- [src/control/on-demand.ts:OnDemand.ensure] Nothing runs for a service saved Off or On; On demand mode off answers 404; an on-demand service already up returns at once.
- [src/control/on-demand.ts:OnDemand.ensure] Held requests are capped per environment (MAX_HELD_PER_ENVIRONMENT) and each waits at most HOLD_MS, then 503 with retry-after.
- [src/control/on-demand.ts:OnDemand.wake] One wake at a time installation wide: later wakes queue on a promise tail and their wait counts against their own hold.
- [src/control/on-demand.ts:OnDemand.wakeNow] Wakes per service and environment per hour are capped (WAKES_PER_HOUR); over the cap answers 429 with retry-after 600.
- [src/control/on-demand.ts:OnDemand.sweep] Sleep needs the whole idle period quiet, judged in one synchronous step with the request that sleeps it; sleep decisions run at most once a minute.
- [src/control/on-demand.ts:OnDemand.sweep] The kill switch means On: sleeping services wake one at a time and nothing sleeps; a failed start is retried only after ten minutes.
- [src/control/on-demand.ts:OnDemand.ensure] An Edge Functions pending stop is cancelled when a wake arrives; a woken service is marked used so it is not slept before its request is served.
- [src/control/on-demand.ts:OnDemand.isOnDemand] The on demand answer is cached two seconds, the cache cleared past 5000 entries; catalog errors answer false.
- [src/control/on-demand-policy.ts:idleMinutes] Idle minutes clamp to safe integers between 5 and 10080; anything else becomes the service default, so a wrong value cannot flap a service.
- [src/control/on-demand-policy.ts:DEFAULT_IDLE_MINUTES] That service default is 30 minutes for realtime and 15 for functions.
- [src/control/on-demand-policy.ts:DEFAULT_NEW_MODE] A new environment gets Edge Functions On demand and Realtime Off; Realtime cannot be chosen as On demand unless an operator allows it (realtimeOnDemand), because its wake is slower than a client's channel join wait.
- [src/control/placement.ts:validatePlacement] Endpoints must be http or https origins only: no credentials, query, hash, or path beyond the root.
- [src/control/placement.ts:validatePlacement] Native placement: the application database must be named postgres and differ from maintenance in name and oid (oid at most 4294967295); credential references must differ.
- [src/control/placement.ts:validatePlacement] Only version 1, profile native-dedicated; engine container, image and network are 64 hex (image sha256 prefixed); runtime, ownership, declaration and credentials match strict patterns.
- [src/control/placement.ts:placementServices] Native dedicated transport stays closed: placementServices throws PlacementUnavailable; declaration references are not verified runtime evidence.
- [src/control/placement.ts:resolveRuntimePlacement] An observed placement must JSON equal the declared one; a legacy route with an observation or a foreign runtime throws.
- [src/control/placement.ts:validatePlacementTransition] Transitions refuse native reverting to legacy, require initial generation 1, matching ownership, identical identity within a generation, and generation exactly current plus one.
- [src/control/ready-publication.ts:publishReadyEnvironmentResponse] A response bound to another catalog answers 403; a changed runtime or epoch answers 409 before anything is published.
- [src/control/realtime.ts:realtimeHandler] PUT needs a parsed service change, else 400 with SERVICE_CHANGE_HELP; changes answer 202; not ready or change in progress answers 409.
- [src/control/scheduled-jobs.ts:scheduledJobsHandler] The PUT body must be exactly {"enabled": boolean} with no other key, else 400.
- [src/control/saml-key.ts:ensureSamlKey] An existing key file must be a regular file, mode 0600, at most 16384 bytes, JSON version 1 with a base64 key of at least 600 bytes, else 'saml_key'.
- [src/control/saml-key.ts:ensureSamlKey] The key outlives SAML being turned off; it is written mode 0600 by pending rename and is never returned, logged or sent anywhere.
- [src/control/server-health.ts:parseServerMemory] Duplicate or non integer counters become null; available must not exceed total and swapFree must not exceed swapTotal.
- [src/control/server-health.ts:serverDisk] A zero block size, unsafe integers, or free beyond total yield the empty disk; byte products must stay precise, never truncated.
- [src/control/server-health.ts:createServerHealthReader] Nothing is read until first call after authorization; one snapshot is reused for 5000 ms.
- [src/control/service-hints.ts:unusedHint] Only a plainly on service hints: not starting, stopping, failed, on demand or in use; the clock starts at the later of last use and turned on.
- [src/control/service-hints.ts:checkUnusedServices] Hints never change a service; the catalog keeps at most one notice per service every 14 days.
- [src/control/service-mode-http.ts:parseServiceChange] Exactly one key "enabled" boolean, or "mode" with optional idle_minutes; any other key returns null.
- [src/control/services.ts:readStats] A stats file over 256 KiB, wrong version, or unknown container name is refused; a sample older than 3 minutes is reported stale, never current.
- [src/control/services.ts:installationServicesHandler] Installation services GET and PUT are installation operators only; PUT keys are limited to unusedDays, killSwitch, defaultMode, idleMinutes, realtimeOnDemand, with at least one.
- [src/control/services.ts:composeServices] An on demand service that is off is shown sleeping and a pending start waking, never as a failure.
- [src/control/settings-route.ts:cleanText] Setting text is single line, no NUL, no lone surrogate, within max characters; control mode refuses every other control character.
- [src/control/settings-route.ts:readPrivateJson] A symlink, group or other readable bits, an oversized file or invalid JSON refuse via fail(); only a missing file is not an error.
- [src/control/settings-route.ts:settingsHandler] A base_revision behind the row answers 409; a save inside saveInterval answers 429 with retry-after; a clock stepped back never locks a save out.
- [src/control/settings-route.ts:settingsHandler] Everything that can refuse is read and checked before anything is written; the private file and sign-in row move to one new revision.
- [src/control/settings-route.ts:writePrivateFile] Private files are written mode 0600 through a pending rename into a 0700 directory; a symlink at the path is never followed.
- [src/control/share.ts:shareHandler] PUT accepts exactly one key "share" with a number; an invalid share answers 400, shares exceeding gateway capacity 409.
- [src/control/signing.ts:signingHandler] GET returns rotation state, never the secret; rotation answers 202 and 409 while another rotation is in progress.
- [src/control/sign-in.ts:webAddress] Site and provider URLs must be http or https, at most 2048 characters, without whitespace or control characters, with a hostname and no user or password.
- [src/control/sign-in.ts:redirectAddress] Redirect URLs are at most 2048 characters, hold no whitespace or comma, and must start with a scheme://.
- [src/control/sign-in.ts:SESSION_RANGE] Session values are integers: access_token_seconds 60 to 86400, timebox_seconds 3600 to 315360000, inactivity_seconds 300 to 315360000; null means no cap.
- [src/control/sign-in.ts:sessionFromInput] Unknown session keys are refused; an omitted object or member keeps the saved value, so an unrelated save cannot wipe sessions.
- [src/control/sign-in.ts:configFromInput] Only registry config-store keys are accepted; retired keys are dropped; text must match the registry pattern and length; integers are bounded; null or empty text clears.
- [src/control/sign-in.ts:settingsFromInput] Unknown top-level keys, unknown providers and unknown provider keys are refused; an enabled provider needs client_id and secret; nonce skip only for apple and google.
- [src/control/sign-in.ts:settingsFromInput] Google's client id is a comma list, trimmed, no empty entry, at most 2048 characters; other client ids at most 512; secrets at most 4096; no whitespace allowed.
- [src/control/sign-in.ts:settingsFromInput] A provider URL is only allowed for PROVIDER_URL names; an enabled keycloak without one is refused; telegram's client id must be 1 to 20 digits.
- [src/control/sign-in.ts:BASE_SITE_URL] Before any sign-in setting is saved an environment's Auth site URL is http://localhost; the nothing-saved settings mirror what Auth runs with, so writing them changes nothing by itself.
- [src/control/sign-in.ts:readPrivate] Refuses symlinks and non-regular files, and any file whose mode grants group or other permissions.
- [src/control/sign-in.ts:readSettings] A file with version above FILE_VERSION 2 is refused; a missing session reads as no cap; retired config keys are dropped on read.
- [src/control/sign-in.ts:writeSettings] The telegram file is written, or removed, before the main file, so a reader never pairs a new main file with a stale telegram entry.
- [src/control/sign-in.ts:fileForm] Writes the version 1 file shape when no version 2 switch (manual linking, config, nonce skip, email optional) is on, so older builds still read it.
- [src/control/sign-in.ts:signInHandler] A PUT whose base_revision misses the current revision returns 409; saves within SAVE_INTERVAL_MS of the last return 429 with retry-after; a negative wait never blocks.
- [src/control/sign-in.ts:signInHandler] The saved revision is at least the catalog's current revision plus 1, so a save driven by the SMTP route is never rolled back.
- [src/control/sign-in.ts:signInHandler] Enabling SAML runs ensureSamlKey once; failure returns 409 and the key is kept when SAML is turned off.
- [src/control/sign-in.ts:signInHandler] Error mapping: SettingsError file or saml_key gives 409, other SettingsError 400, Forbidden 403, environment not ready 409, anything else 500.
- [src/control/sign-in.ts:changedKeys] The audit list holds key names only, never values, and is capped at 60 entries plus AND_MORE.
- [src/control/sign-in.ts:file] Runtime must match e_ plus 24 hex characters, else 'Invalid runtime' throws.
- [src/control/smtp.ts:mailFromInput] The serialized mail file must stay under 8192 bytes, the loader's limit, or the environment's Auth could not start.
- [src/control/smtp.ts:internalHost] The SMTP host may not be localhost, a *.localhost name, an sbarbase- name, a decimal or hex number, or IPv4 127.x, 0.x, 169.254.x.
- [src/control/smtp.ts:mailFromInput] Limits: admin_email 254 and an address, sender_name 200 without angle brackets or quotes, host 253, user 512, password 1024, port 1 to 65535.
- [src/control/smtp.ts:mailFromInput] An empty password keeps the saved one; no password anywhere is refused.
- [src/control/smtp.ts:sharedFromInput] Shared limits are integers: rate limits 1 to 1000000, min_interval 1 to 86400; confirm_email is a boolean; null restores the default.
- [src/control/smtp.ts:sharedSettings] Turning custom SMTP on from nothing or off writes confirm_email explicitly, so the mail file coming or going changes nothing.
- [src/control/smtp.ts:keepPrior] One prior copy of the mail file is kept for rollback of a failed apply; a second pending save keeps the first copy; 'none' marks there was no file.
- [src/control/smtp.ts:smtpHandler] Unknown keys or a non-boolean enabled are refused before anything is written; enabled false deletes the mail file.
- [src/control/smtp.ts:smtpView] Each shared mail setting is read from the sign-in settings first, else the mail file, else what this environment runs with; with no mail file the view answers SMTP disabled on port 587. Confirm email follows the saved sign-in choice when there is one (off when that choice is autoconfirm), else the mail file's own setting, and is off when neither exists.
- [src/control/sms.ts:readSms] The saved SMS file must be version 1, a known provider, boolean enabled, at most 8192 bytes; anything else raises SmsError('file').
- [src/control/sms.ts:smsFromInput] Unknown body or credential keys refuse; the rate limit must be an integer 1 to 1000000; the serialized file must stay within 8192 bytes.
- [src/control/sms.ts:smsFromInput] Saved credentials carry over only within the same provider; a secret is written once and never read back, answers say only whether it is set.
- [src/control/sms.ts:smsHandler] enabled false removes the SMS file; saves go through the shared spacing, revision and publication rules.
- [src/control/storage-credentials-private.ts:validateStorageCredentialPolicies] Roles must equal fanio_<environment>_<original_reader or evidence_runtime>; builtin, pg_ and supabase_ prefixed roles refuse; purposes are originals and evidence only.
- [src/control/storage-credentials-private.ts:validateStorageCredentialPolicies] A reused secret hash or duplicate environment, purpose and hash pair refuses as ambiguous; notBefore is 0 or later and expiresAt after it.
- [src/control/storage-credentials-private.ts:readStorageCredentialPolicies] The policy file must be a regular 0600 file with one link, owned by the current user, at most 65536 bytes, unchanged during the read; symlinks refused.
- [src/control/storage-credentials-private.ts:validateStorageCredentialPolicies] The policy file carries version 1 and at most 64 credentials; before the exact role shape is checked, the role names anon, authenticated, service_role, postgres, authenticator and storage_control, and any pg_ or supabase_ prefix, are refused.
- [src/control/storage-credentials.ts:storageCredentialIssuer] Only POST; requests must be direct or proxied by the exact local 127.0.0.1 listener with matching forwarded host and https; no query, origin, fetch site header or body.
- [src/control/storage-credentials.ts:storageCredentialIssuer] The bearer must be sb_storage_refresh_ plus 43 characters, matched constant time against an enabled policy inside its validity window.
- [src/control/storage-credentials.ts:storageCredentialIssuer] Rate limits run after credential matching (1200 per minute global, 600 per environment, purpose and generation) so invalid public requests cannot exhaust admission.
- [src/control/storage-credentials.ts:storageCredentialIssuer] Tokens expire after 3600 seconds, refresh after 1800; policy, epoch, secret, expiry and abort state are rechecked immediately before publication; no cache or TTL.
- [src/control/capacity.ts:composeCapacity] Stats older than 15 minutes are stale: thresholds null and every level unknown.

### Edge Functions

- [src/control/functions-read.ts:found] Runtime, version and function name shapes are validated before any filesystem path is built; the walk never follows symlinks or special files.
- [src/control/functions-read.ts:zip] Archive names must match the shape regex, contain no '.' or '..' part and stay under 300 characters, so extraction cannot escape the target folder.
- [src/control/functions-read.ts:digestKey] Secret digests are HMAC keyed, not plain hashes, and the key and update times live outside the folder mounted into the functions container.
- [src/control/functions.ts:deployment] Deploy paths must match FILE_PATH with no '.' or '..' part, at most 200 characters, no file and folder collision, and one ENTRYPOINTS file; at most 500 files combined.
- [src/control/functions.ts:commitVersion] The 100 function cap is rechecked at commit because staging and committing can straddle a slow boot check; the manifest switch is an atomic rename.
- [src/control/functions.ts:prune] Only version folders no function references and older than five minutes are removed, so a request that started on the previous version still finds its files.
- [src/control/functions.ts:changeSecrets] Secret names must match ^[A-Z_][A-Z0-9_]{0,127}$ and not start SUPABASE_ or SB_; at most 100 secrets, values at most 65536 bytes, file mode 0600.
- [src/control/functions.ts:functionsHandler] A version the boot check refuses is discarded and never goes live (422); an unreachable check does not block the deploy; state is reread because body reads may outlive membership changes.
- [src/control/functions.ts:functionsHandler] Logs search filters the redacted call path, never the stored one; output lines are masked against the environment's secret values before redaction.
- [src/control/functions.ts:entryOf] Function entries are looked up with an own-property check, so a function named like an Object prototype member (constructor, toString) resolves to its own entry and no prototype member is ever taken for one.
- [src/control/functions.ts:isPublicFunction] Only a function saved with verify_jwt false may be woken by a Functions call that carries no API key (the managed gateway asks through publicFunction); the manifest behind that answer is reread at most once every 2 seconds per environment.
- [src/control/functions-write.ts:bootMessage] A refused boot's message is cleaned before it reaches the caller: worker error prefixes, container and host file paths (shown as [file] and [path]) and ANSI colour codes are removed, whitespace before line ends trimmed, and the result capped at 600 characters.

### Studio

- [src/control/studio.ts:verifyStudio] Token at most 2048 chars with exactly body.signature; the signature must be the canonical base64url spelling and match under timingSafeEqual; kind, runtime, actor, future expiry and safe integer epochs checked.
- [src/control/studio.ts:spend] A ticket works once, tracked by nonce which must match /^[A-Za-z0-9_-]{8,64}$/; the spent map is bounded at 10000 with oldest first eviction.
- [src/control/studio.ts:studioKey] Key file content must be exactly 64 hex digits, else throws 'Invalid Studio session key'.
- [src/control/studio.ts:studioProxy] Construction validates limits: requestBodyLimit 1 to 64 MiB and requestBodyTimeoutMs 1 to 120000 ms, else throws.
- [src/control/studio.ts:studioBody] Mutation bodies are fully read before their upstream effect: over limit is 413, past timeout 408, an aborted request 400.
- [src/control/studio.ts:studioProxy] Tickets expire after 60 seconds (TICKET_MS); entering sets an HttpOnly SameSite=Lax session cookie, Secure with the __Host- prefix on public addresses.
- [src/control/studio.ts:studioProxy] On public hosts, same-site or cross-site requests pass only as plain GET or HEAD navigations to /project/default without a query; a navigation to another path or with a query is redirected with 303 to /project/default, and a request that is not a plain navigation is 403.
- [src/control/studio.ts:studioProxy] Non GET, HEAD or OPTIONS requests need Origin equal to the Studio origin or sec-fetch-site same-origin, else 403.
- [src/control/studio.ts:studioProxy] /__sbarbase/switch requires POST, a matching origin, JSON content type, a body of at most 512 bytes and a single 36 hex environment field.
- [src/control/studio.ts:studioProxy] Access is re-checked before and during every streamed response, so a revoked member's response stops mid-flight.
- [src/control/studio.ts:studioProxy] SMTP template PATCH bodies are capped at 128 KiB since JSON escaping can triple a 32 KiB template; the spam check body is never read.
- [src/control/studio.ts:studioProxy] HTML project documents are decoded, bounded to 2 MiB, passed through identifyStudioDocument and re-materialized before publication.
- [src/control/studio.ts:studioUpstream] Only a service_role JWT valid for that runtime's own secret is admitted via the authorization or apikey header; missing secret, endpoints or an inactive runtime answers 503.
- [src/control/studio.ts:studioHandler] Management studio routes take no request body (400); unknown path 404, disallowed method 405; Forbidden maps to 403 and 'Environment is not ready' to 409.
- [src/control/studio.ts:renewedSession] Renewal never extends past 7 days from started and only fires when it gains at least 5 minutes of new life.
- [src/control/studio-host.ts:studioHosts] The pattern must hold {id} exactly once and produce a sample of at most 253 characters, valid labels, at least two labels, else throws.
- [src/control/studio-host.ts:studioHosts] public is true unless the sample ends with .localhost; host(runtime) rejects anything but e_ plus 24 hex.
- [src/control/studio-host.ts:proxyStudioHosts] A tunnel pattern means undefined, no Studio addresses; an explicitly given non-public flag throws.
- [src/control/studio-identity.ts:identifyStudioDocument] Scripts are injected only when the CSP has a nonce, allows 'self', or names no script source; no new script source is granted.
- [src/control/studio-identity.ts:studioIdentityJs] Names are stripped of control and bidi characters and capped at 120 characters; the workspace slug is capped at 100 characters.
- [src/control/studio-progress.ts:studioProgress] Files over 4096 bytes, unknown steps, non-finite started or a missing steps array return null; runtime must be e_ plus 24 hex.
- [src/control/studio-smtp-assets.ts:transform] The pinned module's sha256 must match and each anchor occur exactly once, else the transform throws and the asset fails closed.
- [src/control/studio-smtp-assets.ts:transformStudioSmtpAsset] Known assets fail closed with a 503 no-store message on any error, non-200 status or non-Javascript type; assets over 256 KiB fail.
- [src/control/studio-smtp-assets.ts:versionStudioSmtpAsset] Only same-origin http or https URLs of pinned paths without credentials are versioned; anything else keeps native behavior.
- [src/control/studio-smtp.ts:studioSmtpConfig] The environment comes from the caller's Studio session runtime, never a project ref or body; authorization is rechecked before every response and after internal saves.
- [src/control/studio-smtp.ts:studioSmtpConfig] Security notification keys must be false or absent; template and SMTP keys cannot mix in one save; SMTP fields clear only when disabling all at once.
- [src/control/studio-smtp.ts:studioSmtpConfig] The MASK password '********' is refused; PATCH requires application/json giving 415 otherwise; unknown SMTP keys give 400; spam validate always returns no rules.
- [src/control/studio-smtp.ts:studioSmtpConfig] Resets are only for known template kinds, setting subject and body to null; an unreadable templates file blocks template edits, not the SMTP screen.
- [src/control/studio-workspace.ts:studioWorkspaceAsset] Asset responses carry no-store, nosniff, a self-only CSP with frame-ancestors and object-src none, and no-referrer.
- [src/control/studio-workspace.ts:studioWorkspaceJs] Open requires a ready, running environment; a switch destination must be same protocol and port, path /__sbarbase/enter, with a ticket parameter.
- [src/control/telegram-notifications.ts:TelegramNotifications.connect] The token must match TOKEN and getMe must confirm a bot with a username of 5 to 32 letters, digits or underscores.
- [src/control/telegram-notifications.ts:TelegramNotifications.complete] Only the chat whose exact /start message names the link code is bound; more than one matching chat spends the link and refuses with 409.
- [src/control/telegram-notifications.ts:TelegramNotifications.complete] Read updates are acknowledged with offset last plus 1, so a retry never rereads them; acknowledgement errors are ignored.
- [src/control/telegram-notifications.ts:writePrivate] The temp file is O_EXCL and O_NOFOLLOW, mode 0600, fsynced then renamed; failure unlinks it so no token copy survives a full disk.
- [src/control/telegram-notifications.ts:readPrivate] Non-regular files and files not owned by this uid are refused with 409; a malformed document is refused too.
- [src/control/telegram-notifications.ts:TelegramNotifications.writeConfig] The config file is removed when no channel, email, webhook or telegram, is enabled, so the drain waits instead of refusing.
- [src/control/telegram-notifications.ts:TelegramNotifications.call] The token appears only in the request URL; Telegram or network error text is never passed on; 401 and 404 mean a bad token, 409 a webhook conflict.
- [src/control/telegram-notifications.ts:TelegramNotifications.status] Only the bot name, the token's last four characters and the chat's last four are exposed; the one-time link requires owner.

### Lifecycle and transfer

- [src/control/lifecycle-authority.ts:fileIdentity] Credential files must be regular, not symbolic links, hard link count 1, owned by the current uid, with no group or other permission bits; otherwise authority is refused.
- [src/control/lifecycle-authority.ts:LifecycleAuthorizationStore] The credential root must be a 0700 real directory owned by the current user, outside the catalog tree; material is written 0600 via O_EXCL O_NOFOLLOW temp files and atomic link.
- [src/control/lifecycle-authority.ts:LifecycleAuthorizationStore.load] Material must hash to its digest, be version 1, name this catalog path and identity, bind exactly to the operation row, and stay within 32768 bytes.
- [src/control/lifecycle-authority.ts:lifecycleIdentity] The native transport accepts only same origin /auth/v1/ paths of an http or https root realm URL without userinfo, query, hash or redirect; anything else is refused.
- [src/control/lifecycle-authority.ts:NativeLifecycleAuthority.refresh] The realm must hash identically before and after reauthentication and actor, session, expiry, password time, verification time and aal must be unchanged, else revoked.
- [src/control/lifecycle-authority.ts:assertCurrent] Policy epoch, actor security epoch, original grant including the captured MFA factor, stored material digest and lifecycle ownership must all hold, else refusal.
- [src/control/lifecycle-authority.ts:capture] Fixture stores may capture only disposable-fixture coverage; the actor must match the binding unless the capture renews.
- [src/control/lifecycle-contract.ts:validateResources] 1 to 100 resources, unique resource and kind:id identities, one installation, runtime match, per kind identity formats; shared databases require matching tenant files.
- [src/control/lifecycle-contract.ts:validateDurableInventory] 3 to 8 resources, exactly one tenant, unique containers named sbarbase-durable-runtime-service, roles runtime-prefixed from the fixed list and including auth, rest, storage.
- [src/control/lifecycle-contract.ts:validateLifecycleCoverage] Shared coverage or any shared-database resource is refused as unavailable; dedicated coverage needs exactly one container each for database, auth, rest, storage plus volume and directory.
- [src/control/lifecycle-recovery.ts:installedLifecycleAdmission] Checkout and receipt must be absolute paths; the verifier gets 30 seconds and a 64 KiB output cap; only a 64 hex receipt counts.
- [src/control/lifecycle.ts:enrollLifecycleResources] Enrollment requires every resource to answer present on inspect; otherwise it refuses and registers nothing.
- [src/control/lifecycle.ts:runAuthorizedLifecycleOperation] Coverage validated and operation asserted around every adapter call, authorization refreshed between steps, effects durable before external mutation; failures block with a fixed message and rethrow.
- [src/control/lifecycle.ts:runAuthorizedLifecycleOperation] Purge requires a recorded measurement per resource and accepts absent only with a prior effect; restore demands per resource readiness and full runtime readiness for non fixtures.
- [src/control/durable-lifecycle.ts:pythonRunner] A python run killed at its timeout fails the operation closed; every effect journals its intent before it runs, so a repeat of a pending operation does not run a journaled effect again.
- [src/control/durable-lifecycle.ts:DERIVE_TIMEOUT_MS] That timeout is 120000 ms for an inventory derivation and 300000 ms for an effect; the child is killed with SIGKILL.
- [src/control/durable-lifecycle.ts:runNextDurableOperation] A blocked operation keeps its recorded failure and is retried only after retryMs (default 60 seconds); the authorization store is installed lazily and only for a pending operation.
- [src/control/storage-settlement-contract.ts:descriptors] Inputs must be plain objects: no arrays, no prototype besides Object.prototype or null, no symbol keys, no getters or non-enumerable properties.
- [src/control/storage-settlement-contract.ts:object] The key set must equal the schema exactly; every value passes its field check; the result is frozen.
- [src/control/storage-settlement-contract.ts:jsonClone] Depth capped at 100; cycles, lone surrogates, non-safe integers and -0 are refused; results are deeply frozen with null prototypes.
- [src/control/storage-settlement-contract.ts:inventory] Inventories are arrays of 1 to 100 plain objects.
- [src/control/storage-settlement-contract.ts:compareSourceSettlementReceipt] Structural agreement never authenticates: journal and live observations need an independent native owner; nativeAdmitted is always false.
- [src/control/store-version.ts:refuseNewer] A store whose user_version is newer than this release is refused before the caller changes file mode or journal mode.
- [src/control/store-version.ts:migrateStore] The version is re-read inside the IMMEDIATE transaction, so migration runs under the write lock; version 0 steps must be idempotent.
- [src/control/transfer-contract.ts:validateTransferBinding] Requires exactly the 16 known fields; operation, project, source, destination, environment, installation and actor are non-zero UUIDs; source differs from destination.
- [src/control/transfer-contract.ts:validateTransferBinding] Runtime matches e_ plus 24 hex; inventory, daemon and engine digests are 64 hex; runtime_epoch positive; management_epoch and routing_revision non-negative; database_oid a canonical OID up to 4294967295.
- [src/control/transfer-contract.ts:validateTransferBinding] Roles: 3 to 6 entries named runtime_suffix including auth, rest and storage; OIDs valid and unique; the admitted binding and its roles are frozen.
- [src/control/transfer-contract.ts:uuid] [src/control/transfer-store.ts:uuid] The all-zero UUID is rejected in addition to the format check; OIDs are canonical decimal without leading zeros.
- [src/control/transfer-contract.ts:sameTransferBinding] Both sides are validated before comparison, so a malformed binding never compares equal.
- [src/control/transfer-history.ts:CurrentTransferHistoryQuery] The constructor requires a live catalog connection (inventory.usesConnection) and installed ports with a UUID authority, else it fails with a code.
- [src/control/transfer-history.ts:query] Runs outside a Catalog transaction; requires a Bearer header up to 8192 chars; the snapshot is read in an immediate transaction.
- [src/control/transfer-history.ts:#identity] Identity needs UUID actor and session, aal1 or aal2, a password within managementSessionSeconds(); aal2 adds a verified totp factor; at most 16 factors.
- [src/control/transfer-history.ts:#tokenExpiry] Reads the bearer JWT expiry only after native verification; claims must match the actor and session and exp must be in the future.
- [src/control/transfer-history.ts:#read] aal1 requires mfa_required 0, no verified factors, and a grant matching session, password, management epoch, current epoch and policy epoch.
- [src/control/transfer-history.ts:#read] aal2 requires an unexpired MFA grant with verifiedAt after revocation, matching epochs, and a verified totp factor id.
- [src/control/transfer-history.ts:#read] The live catalog row must show owner membership, succeeded provision, lifecycle state restoring, and the same operation and epochs, else CURRENT_OPERATION_AUTHORITY_REFUSED.
- [src/control/transfer-history.ts:#read] Inventory history: 1 to 128 generations, at most 2 MiB total, each manifest at most 128 KiB with 1 to 100 items, digestVersion sb07-json-v1, hash chained digests.
- [src/control/transfer-history.ts:#read] The claimed source generation must match its recorded epoch, inventory digest and placement digest, else CLAIMED_SOURCE_HISTORY_REFUSED.
- [src/control/transfer-history.ts:#read] runtime_routing must hold maintenance 1 for the runtime, else CURRENT_RUNTIME_FENCE_REQUIRED.
- [src/control/transfer-history.ts:query] The proof must come from the trusted authority, carry a matching bindingDigest and a future expiresAt; identity is re-verified and must be unchanged.
- [src/control/transfer-history.ts:query] After the proof, assertCurrentHistory and a fresh read must reproduce the same bindingDigest inside one immediate transaction, else CURRENT_HISTORY_CHANGED.
- [src/control/transfer-history.ts:assertCurrentInTransaction] Requires an open transaction, a stored capability, an unexpired proof and an unchanged re-read binding digest; nativeRetirementAdmitted stays false.
- [src/control/transfer-history.ts:synchronous] Any throw or defined result from assertCurrentHistory fails as CURRENT_HISTORY_AUTHORITY_REFUSED.
- [src/control/transfer-store.ts:fields] Every payload must have exactly the expected key set: non-object, array, missing or extra keys all fail INVENTORY_SHAPE_INVALID.
- [src/control/transfer-store.ts:candidate] Inventory max 131072 bytes, a JSON array of 1 to 100 items; inventoryDigest must equal sha256 of inventory; digests must be 64 hex and coverage must be one of three known values.
- [src/control/transfer-store.ts:candidate] Parsed inventory must JSON.stringify back to the exact stored string, rejecting duplicate keys or alternate encodings to preserve SB07 byte order.
- [src/control/transfer-store.ts:snapshot] Requires runtime matching e_ plus 24 hex, uuid environment and installation, safe non-negative generation and epoch, and digestVersion 'sb07-json-v1'.
- [src/control/transfer-store.ts:mutation] Requires uuid operation, heldEpoch equal to sourceEpoch plus 1, sourceGeneration and sourceEpoch below MAX_SAFE_INTEGER, and sha-format digests.
- [src/control/transfer-store.ts:TransferInventoryStore] Constructor requires all four ports to be functions, else INVENTORY_AUTHORITY_UNAVAILABLE; the ports object is frozen.
- [src/control/transfer-store.ts:#authority] Port calls must return undefined synchronously; any throw or thenable result becomes INVENTORY_AUTHORITY_REFUSED, and a promise rejection is swallowed.
- [src/control/transfer-store.ts:#transaction] adoptInTransaction and appendInTransaction require an active transaction on the store's own connection, else CATALOG_TRANSACTION_REQUIRED.
- [src/control/transfer-store.ts:verifyPublication] Must run outside a transaction (NATIVE_VERIFICATION_OUTSIDE_TRANSACTION_REQUIRED) and re-runs assertMutation after the awaited verification so a stale guard cannot survive.
- [src/control/transfer-store.ts:verifyPublication] The verifier result must repeat every mutation field, match the candidate digest, placement digest and coverage, and carry a sha proofDigest, else NATIVE_INVENTORY_VERIFICATION_DIFFERS.
- [src/control/transfer-store.ts:verifyPublication] Candidate coverage must equal the previous generation's coverage, else INVENTORY_COVERAGE_CHANGED.
- [src/control/transfer-store.ts:#checkPrevious] CAS: head generation, previousDigest, environment, installation and sourcePlacementDigest must match and head epoch must not exceed sourceEpoch, else INVENTORY_CAS_REFUSED.
- [src/control/transfer-store.ts:#publicationState] Operation idempotency: an existing generation must equal request and candidate exactly, carry a sha proofDigest and be the head, else INVENTORY_OPERATION_REUSED.
- [src/control/transfer-store.ts:adoptInTransaction] Adoption requires generation 0 (INVENTORY_BOOTSTRAP_INVALID); a differing existing head fails INVENTORY_BOOTSTRAP_DIFFERS; history without a head fails INVENTORY_HEAD_MISSING.
- [src/control/transfer-store.ts:appendInTransaction] Capability must be an object previously returned by verifyPublication, else TRUSTED_INVENTORY_VERIFICATION_REQUIRED; a proofDigest mismatch fails INVENTORY_OPERATION_REUSED.
- [src/control/transfer-store.ts:appendInTransaction] Head advance is CAS: UPDATE transfer_inventory_heads WHERE generation=source must change exactly 1 row, else INVENTORY_CAS_REFUSED.
- [src/control/transfer-store.ts:TransferInventoryStore] Schema: PRIMARY KEY(runtime,generation), UNIQUE(runtime,operation), and BEFORE UPDATE or DELETE triggers that RAISE(ABORT), making history immutable.

### Platform updates

- [src/control/updates.ts:validateSettings] Settings need exactly keys automatic, check, window; window exactly end, start; both switches boolean; HH:MM clock times; start different from end; automatic requires check on.
- [src/control/updates.ts:readSettings] Invalid or missing settings.json silently falls back to the defaults; the console never judges installability itself, it answers with the supervisor's verdict.
- [src/control/updates.ts:DEFAULT_SETTINGS] The defaults are check on, automatic off and a maintenance window from 03:00 to 05:00.
- [src/control/updates.ts:requestUpdate] Apply requires the supervisor's verdict in current.json for that exact version, possible, and acknowledgement when the verdict demands it; each miss throws UpdateRefusal.
- [src/control/updates.ts:requestUpdate] Rollback requires the supervisor's rollback verdict recorded for the current state's started_at to say possible.
- [src/control/updates.ts:requestUpdate] request.json is linked into place; EEXIST means another request holds the slot, so two requests can never both be recorded (busy refusal).
- [src/control/updates.ts:temporary] Temp files are created exclusively with 'wx' and mode 0600, and the JSON is fsynced before the handle closes.
- [src/control/updates.ts:saveSettings] settings.json replacement is atomic: private temp file, fsync, rename; the temp is unlinked when rename fails.
- [src/control/updates.ts:rollbackVerdict] Rollback is offered only when the last phase is 'confirmed' and the recorded verdict's started_at matches the state's; otherwise a sentence explains why not.
- [src/control/updates.ts:install] Install is possible only for the offered release with a matching supervisor verdict and no apply or rollback underway; a check does not hold the slot.
- [src/control/updates.ts:serverZone] Supervisor zone accepted only with a name of at most 64 chars and offset matching [+-]HH:MM; otherwise the process's own zone is shown.
- [src/control/updates.ts:read] State files that are missing or not JSON objects read as null and are treated as absent by every caller.
- [src/control/updates.ts:applyVerdict] Undefined means the supervisor wrote no verdict yet (server still starting); null means it has nothing to install.

## Side Effects

### Access tokens and the agent surface

- [src/control/mcp.ts:mcpEndpoint] The Supabase MCP platform calls this server's own Supabase compatible API over loopback with the caller's bearer token.
- [src/control/mcp.ts:mcpEndpoint] Reads the Authorization header, admits via the injected limiter, buffers the request body up to 10 MiB, JSON parses it to detect agent tools.
- [src/control/access-token-http.ts:accessTokenHandler] Writes activity log entries access_token.created and access_token.revoked through catalog.recordAccessToken.
- [src/control/access-tokens.ts:AccessTokenStore] Creates and opens a SQLite database at the given path, chmod 0600 unless :memory:, busy_timeout 5000, journal_mode DELETE; writes rows on issue, resolve, revoke.
- [src/control/access-tokens.ts:AccessTokenStore.issue] Generates the token secret with node:crypto randomBytes and the id with randomUUID.
- [src/control/access-tokens.ts:AccessTokenStore.resolve] Updates last_used_at in the store at most once a minute per token.
- [src/control/agent-mcp.ts:agentMcpHandler] Proxies tool calls over the network to the caller's loopback URL carrying the bearer; 30 second timeout, redirects refused.
- [src/control/agent-sql.ts:developerSql] Reads the developer password file .secrets/upstream/database/{runtime}.json from disk on each call.
- [src/control/agent-sql.ts:developerSql] Opens one PostgreSQL connection per call as the environment developer login, host and port from connection(), and closes it afterwards.
- [src/control/agent-sql.ts:developerSql] Takes connection details from process.env by default through connection(runtime, env).
- [src/control/agent-sql.ts:developerSql] NOTIFY pgrst 'reload schema' after writable statements and migrations so PostgREST re-reads the schema.
- [src/control/agent-sql.ts:developerSql] On the deadline runs pg_cancel_backend against the query backend from a second connection; logs a console.error when cancellation keeps failing.
- [src/control/agent-sql.ts:migrate] Creates supabase_migrations.schema_migrations when missing and inserts one history row per applied migration.
- [src/control/supabase-api.ts:call] Console management dispatch to /management/v1/... on the token's behalf for projects, keys, functions, database state, logs, secrets and data-api.
- [src/control/supabase-api.ts:route] SQL runs through the injected SqlRunner: sql.query for /database/query and advisor lints, sql.migrations and sql.migrate for migrations.
- [src/control/supabase-api.ts:route] Audit records: catalog.recordAgentOperation for write agent operations and catalog.recordAgentSql before SQL, logging the query hash prefix (16 hex) or migration name (100 chars).
- [src/control/supabase-api.ts:supabaseApi] Token resolution and liveness via tokens.resolve and tokens.alive; rate limiter state via catalog.managementSecurity.rate.
- [src/control/supabase-api.ts:functionBody] Disk reads under functionsRoot (default .lab/upstream/functions): readManifest, walk and readFileSync of function and _shared files.
- [src/control/supabase-api.ts:route] Reads the gateway upload limit via uploadLimit() for GET /config/storage.
- [src/control/supabase-api.ts:bounded] Bounded body reads with a 30 second timer, cleared afterwards; multipart deploy bodies up to 10 MiB and JSON up to 2 MiB are buffered in memory.

### Management identity and the HTTP frame

- [src/control/handler.ts:controlHandler] At construction wires keys.useRuntimeEpoch to catalog.runtimeEpoch and builds every route handler; smtp, mail templates and sms default to .secrets/upstream.
- [src/control/auth-admin.ts:authAdminThrough] Sends HTTP requests to the environment's Auth admin address with its service role token; 10 second timeout per call.
- [src/control/auth-admin.ts:authAdminHandler] Records sso_provider.created and sso_provider.removed activity entries through catalog.recordSsoProvider.
- [src/control/auth.ts:managementPasswordIdentity] Calls the management Supabase endpoint auth.getUser over the network per request; no session persistence; 5 second timeout.
- [src/control/application.ts:application] Caches identity lookups per Request in a WeakMap.
- [src/control/application.ts:application] Consults catalog.managementSecurity for rate limits, epochs, factor grants and password grants on management and agent calls.
- [src/control/application.ts:application] Token dispatch builds an internal Request to http://sbarbase.internal and re-enters the control handler; answers pass through management, ready-environment and database publications.
- [src/control/application.ts:application] The observed gateway counts answers per environment into the RequestLog for logs and metrics; function names read under agents.functionsRoot, default .lab/upstream/functions.
- [src/control/application.ts:application] Lifecycle mutations may request native lifecycle authorization, which performs its own exchange with the given transport.
- [src/control/bootstrap.ts:bootstrapOperator] Reads and writes the bootstrap journal, creates and verifies the operator identity at management Auth, and initializes the installation in the catalog.
- [src/control/bootstrap.ts:bootstrapOperator] Generates the operation uuid with node:crypto randomUUID.
- [src/control/management-security.ts:ManagementSecurity] Creates or upgrades tables on the shared catalog SQLite database: management_auth_policy, management_password_grant, management_rate, management_mfa_epoch, management_mfa_grant, management_mfa_lease, management_mfa_recovery, management_token_epoch; adds the revoked column when missing.
- [src/control/management-security.ts:ManagementSecurity] All mutations run immediate SQLite transactions on the shared database; expiry checks read the wall clock.
- [src/control/management-security.ts:ManagementSecurity.lease] Lease nonces come from randomUUID (node:crypto).
- [src/control/management-auth.ts:managementAuth] Proxies each request to the realm auth URL with a 5 second abort and redirects refused; rate, lease and grant state mutated in the security store; factor and logout events recorded in the catalog.
- [src/control/management-auth.ts:managementAuth] Reidentifies issued access tokens with further identity calls and clones upstream JSON bodies to read them.
- [src/control/management-context.ts:withManagementAuthorization] Runs work inside an AsyncLocalStorage scope.
- [src/control/management-publication.ts:bindManagementPublication] Stores bindings in a module level WeakMap keyed by response.
- [src/control/management-session.ts:managementSessionSeconds] Reads SBARBASE_MANAGEMENT_SESSION_SECONDS from the environment on every call.
- [src/control/http.ts:mailEntries] Reads the cached mail state JSON at .lab/upstream/mail-state.json.
- [src/control/http.ts:/management/v1/notifications/telegram] Telegram connect, link and test perform external network calls through TelegramNotifications built from the checkout; channel changes recorded in the catalog and backlog discarded.
- [src/control/http.ts:/management/v1/updates] Update requests and settings are written under updatesDirectory; the supervisor's time zone is read from it.
- [src/control/http.ts:/management/v1/environments/{id}/restore|purge|resume] Key revocation writes to the key store; catalog rows are mutated through Catalog calls on every route.
- [src/control/http.ts:body] Sets a 5 second timer per read and cancels the request stream on expiry.

### Catalog

- [src/control/invitations.ts:invitationHandler] Keeps an in-memory failure counter windowed by minute; creates, accepts and cancels invitations in the catalog; account creation and session lookup go through the InvitationAccounts callbacks.
- [src/control/catalog.ts:constructor] Opens or creates the SQLite database file at the given path (bun:sqlite Database, create:true, strict:true); no network I/O in this range.
- [src/control/catalog.ts:constructor] Sets PRAGMA foreign_keys=ON, busy_timeout=5000 and journal_mode=DELETE, then executes its own DDL: 33 tables (5 with a UNIQUE constraint), 1 unique index and 9 further indexes, and migrate() adds project_archives and, when no project names are duplicated, the projects_organization_name unique index (duplicates hold the catalog at user_version 1 until the names differ; a delivery table older than Telegram is rebuilt by allowTelegramDeliveries, which recreates its notification_due index); the ManagementSecurity store built first creates 8 tables of its own.
- [src/control/catalog.ts:constructor] chmodSync(path, 0o600) on a file backed catalog.
- [src/control/catalog.ts:migrate] Reads and stamps PRAGMA user_version; may ALTER TABLE provision_jobs to add the failure column and create the unique projects_organization_name index.
- [src/control/catalog.ts:allowTelegramDeliveries] Renames notification_delivery, rebuilds it with the widened CHECK, copies all rows, drops the old table and recreates the due index.
- [src/control/catalog.ts:record] Inserts an audit_events row with actor, action, subject, JSON detail and Date.now() for every state change.
- [src/control/catalog.ts:notify] Inserts a notification_outbox row plus one pending notification_delivery row per configured channel; a suppressed event bumps occurrences and last_at.
- [src/control/catalog.ts:discardNotificationBacklog] Bulk UPDATE marking pending telegram deliveries failed with last_error channel_disabled.
- [src/control/catalog.ts:touchStudio] Upserts studio_activity with the seen_at timestamp.
- [src/control/catalog.ts:saveServiceActivity] Upserts service_activity rows keeping the maximum last_at per (runtime, service).
- [src/control/catalog.ts:createEnvironment] Inserts an environments row and a queued provision_jobs row whose runtime is 'e_' plus 12 random bytes hex.
- [src/control/catalog.ts:createOrganization] Inserts organizations and memberships rows.
- [src/control/catalog.ts:initializeInstallation] Inserts organizations, memberships and installation_bootstrap rows on first run.
- [src/control/catalog.ts:createInvitation] Generates a 32 byte base64url token with node:crypto randomBytes and inserts an invitations row holding only its SHA-256 (tokenHash).
- [src/control/catalog.ts:acceptInvitation] Upserts memberships (keeping the higher role) and marks the invitation used with used_at and used_by.
- [src/control/catalog.ts:setMember] Inserts, updates or deletes memberships rows and cancels unused invitations via UPDATE.
- [src/control/catalog.ts:requestStudio] Upserts studio_sessions (desired, actor, updated_at, failure cleared when starting).
- [src/control/catalog.ts:requestSignIn] Upserts auth_settings as pending with the new revision.
- [src/control/catalog.ts:requestDataApi] Upserts data_api_settings as pending with the new schemas, search path and max rows.
- [src/control/catalog.ts:requestRealtime] Upserts realtime_settings as pending and writes the matching service_modes row via saveMode.
- [src/control/catalog.ts:requestFunctions] Upserts functions_settings as pending and writes the matching service_modes row via saveMode.
- [src/control/catalog.ts:saveMode] Upserts service_modes (mode, idle_minutes, actor) and records a mode_changed audit event for real changes and once for defaults.
- [src/control/catalog.ts:writeRequest] Upserts the service settings row (realtime_settings or functions_settings) to pending and records the requested or stop_requested audit event.
- [src/control/catalog.ts:cancelSleep] UPDATEs the settings row to desired on, state on with actor system:wake.
- [src/control/catalog.ts:requestHostAction] Upserts host_actions as pending, clearing finished_at, reclaimed_bytes and failure.
- [src/control/catalog.ts:requestDatabaseAccess] Upserts database_access as pending and DELETEs the database_external row when turning off.
- [src/control/catalog.ts:setExternalDatabaseLocal] Upserts database_external with actor 'local:operator'.
- [src/control/catalog.ts:requestDatabasePasswordLocal] UPDATEs database_access to pending with actor 'local:operator'.
- [src/control/catalog.ts:requestSigningRotation] Upserts signing_keys as pending rotate.
- [src/control/catalog.ts:setGatewayShare] Upserts gateway_shares (share, actor, updated_at).
- [src/control/catalog.ts:setInstallationServices] Upserts installation_services keys and records a services.settings_changed audit event per change.
- [src/control/catalog.ts:noticeUnusedService] Writes a service_hints row and one info notification for an unused service.
- [src/control/catalog.ts:beginSoleOwnerRecovery] Inserts or updates management_mfa_recovery rows (table owned by ManagementSecurity) and revokes the target's sessions.
- [src/control/catalog.ts:grantManagementMfa] Updates management_mfa_recovery state and mutates management security grants, epochs and policy through ManagementSecurity.
- [src/control/catalog.ts:recoverProvisioning] UPDATEs provision_jobs setting state queued and claim NULL for running jobs.
- [src/control/catalog.ts:notify] All writes are local SQLite statements inside the caller's transaction; system actors used in audit rows include system:host, system:gateway, system:wake, system:idle, system:default and local:operator.
- [src/control/catalog.ts:claimProvision] Reads and writes SQLite tables provision_jobs and environments inside immediate transactions on the catalog database.
- [src/control/catalog.ts:claimProvision] Generates random UUID claims per claimed job via node crypto.
- [src/control/catalog.ts:deleteEnvironment] Upserts environment_lifecycle rows with state deleting, epoch, retain_until and management epoch; writes lifecycle_authorizations digest rows.
- [src/control/catalog.ts:lifecycleEffect] Upserts lifecycle_effects rows keyed by operation and resource; records audit events lifecycle.resource_<outcome>.
- [src/control/catalog.ts:deleteOrganization] Deletes rows from invitations, memberships and organizations.
- [src/control/catalog.ts:deleteProject] Inserts project_archives rows (INSERT OR IGNORE) or deletes the projects row.
- [src/control/catalog.ts:claimNotifications] Writes notification_delivery claim state, claim UUID, claim_at and incremented attempts.
- [src/control/catalog.ts:settleNotification] Updates notification_delivery state, delivered_at, last_error and next_attempt_at and clears the claim.
- [src/control/catalog.ts:pruneNotifications] Deletes expired rows from notification_outbox and notification_delivery, at most limit per call.
- [src/control/catalog.ts:changeRuntimeRouting] Upserts runtime_routing revision, maintenance flag and placement JSON; records audit events as system:placement.
- [src/control/catalog.ts:transferProject] Updates projects.organization and provision_jobs.organization; cancels queued jobs; invokes the revokeRuntime callback per runtime before commit to revoke API keys.
- [src/control/catalog.ts:relinkEnvironment] Inserts organizations, memberships, projects, environments and queued provision_jobs rows as needed.
- [src/control/catalog.ts:prepareDeletion] Calls the durableInventory callback, an external observation of the durable runtime, before any database write.
- [src/control/catalog.ts:purgeEnvironment] Calls the lifecycleAdmission callback to obtain and store a purge recovery receipt.
- [src/control/catalog.ts:finishProvision] Emits notifications provision.failed (critical) and provision.capacity_refused (warning) through the internal notify pipeline.
- [src/control/catalog.ts:changeRuntimeRouting] Emits routing.paused (warning) and routing.resumed (info) notifications when the runtime has a provision job.
- [src/control/catalog.ts:retryProvision] Emits a provision.retried info notification; recoverPreflightReceipt emits provision.retry_limit critical at the retry cap.
- [src/control/catalog.ts:turnOffServicesForDeletion] Requests studio stop and turns off realtime, functions, scheduled jobs and database access through their request methods; errors from already changing services are swallowed.
- [src/control/catalog.ts:runtimeServicesActive] Reads realtime_settings, functions_settings, database_access, scheduled_jobs, studio_sessions, auth_settings, data_api_settings, signing_keys and runtime_routing tables.
- [src/control/catalog.ts:close] Closes the SQLite database connection.

### Environment settings, services and observation

- [src/control/capacity.ts:capacityHandler] Reads supervisor statistics through readStats; the POST asks for the build_cache_clear host action through catalog.requestHostAction.
- [src/control/capacity.ts:capacityHandler] Answers carry Cache-Control no-store and are bound to management publication requiring operator publication.
- [src/control/data-api.ts:dataApiHandler] PUT records a pending Data API change through catalog.requestDataApi; GET reads catalog.dataApi; responses bound to the ready environment publication.
- [src/control/database.ts:connection] Reads environment variables SBARBASE_DATABASE_PORT (default 6543) and SBARBASE_DATABASE_BIND (default 127.0.0.1).
- [src/control/database.ts:savePassword] Writes .secrets/upstream/database/{runtime}.json (default directory) from 24 random bytes via a .pending file and rename, directory 0700, file 0600.
- [src/control/database.ts:databaseHandler] Requests access changes through catalog.requestDatabaseAccess; the fresh password appears only in that response body.
- [src/control/deployment-setup.ts:prepareDeployment] Spawns python3 lab/domain_transport.py preview with the body on stdin, cwd checkout, scrubbed env (PATH plus PYTHONDONTWRITEBYTECODE), killing at 10 seconds.
- [src/control/deployment-setup.ts:DeploymentSetupStore] Opens or creates setup.sqlite in the private directory, sets busy_timeout 3000 and journal DELETE, migrates tables, writes setup and events rows.
- [src/control/deployment-setup.ts:deploymentSetupHandler] Creates .secrets/deployment (mode 0700) only when absent and after validating the parent directory by descriptor.
- [src/control/key-http.ts:keyHandler] Issues and revokes keys in the KeyStore and writes audit records through catalog.recordApiKey.
- [src/control/keys.ts:KeyStore] Opens or creates a SQLite database at its path, sets busy_timeout 5000 and journal_mode DELETE, chmods the file 0600, runs schema DDL, key inserts and revocation updates.
- [src/control/keys.ts:KeyStore.issue] Generates randomBytes(32) tokens, randomUUID ids and SHA-256 digests.
- [src/control/mail-templates.ts:readTemplates] Reads the environment's private templates files through readPrivateJson with a 262144 byte cap; writePrivateFile writes the saved file; readMail reads custom SMTP settings.
- [src/control/mail-templates.ts:templatesFromInput] Generates a 32 byte random hex token when first saved.
- [src/control/mail-templates.ts:mailTemplateRoute] Serves HTML bodies to the runtime network for the Auth container to fetch; no-store and nosniff.
- [src/control/observe.ts:run] Spawns the docker CLI: logs --timestamps --tail, ps listing, stats --no-stream JSON; kills the child at 10 seconds (stats 15).
- [src/control/observe.ts:observeHandler] Reads source, errors and lines query parameters; caches per runtime stats promises in a Map.
- [src/control/observe.ts:observeHandler] Reads gateway request totals through the injected RequestLog.
- [src/control/on-demand.ts:OnDemand.wakeNow] Writes wake rows through catalog.requestServiceChange (actor 'system:wake', reason 'wake') and polls service rows every pollMs, 200 by default.
- [src/control/on-demand.ts:OnDemand.sweep] Writes 'system:kill-switch' wakes and 'system:idle' sleeps through requestServiceChange; reads the installation kill switch each sweep.
- [src/control/on-demand.ts:OnDemand.ensure] Marks ServiceActivity used on wake and use; keeps mode caches in memory; hold waits use unref'd setTimeout timers.
- [src/control/ready-publication.ts:bindReadyEnvironmentPublication] Stores one frozen binding per Response object in a module level WeakMap.
- [src/control/realtime.ts:realtimeHandler] Reads and writes the catalog (realtime, requestRealtime, setServiceMode, serviceMode, installationServices); refreshes management context before each PUT.
- [src/control/scheduled-jobs.ts:scheduledJobsHandler] Reads and writes the catalog (scheduledJobs, requestScheduledJobs); refreshes management context before each PUT.
- [src/control/saml-key.ts:ensureSamlKey] Generates an RSA 2048 key pair with node:crypto when no key exists.
- [src/control/saml-key.ts:ensureSamlKey] Disk access: mkdir 0700 directory, lstat and read of the existing key, write of a mode 0600 pending file renamed to <runtime>-saml.json.
- [src/control/server-health.ts:collectServerHealth] Reads /proc/meminfo, statfsSync of the working directory, /.dockerenv, /run/.containerenv, /proc/1/cgroup; uses node:os cpus, loadavg, uptime; stamps Date.now.
- [src/control/service-hints.ts:checkUnusedServices] Reads catalog runtimes, service states, modes and installation settings and gateway activity; writes unused service notices through the catalog.
- [src/control/services.ts:readStats] Reads .lab/upstream/service-stats.json with statSync and readFileSync.
- [src/control/services.ts:servicesHandler] Authenticates, reads catalog services and installation settings, and binds ready environment publication on answers.
- [src/control/services.ts:installationServicesHandler] Writes installation service settings through catalog.setInstallationServices after refreshCurrentManagement.
- [src/control/settings-route.ts:writePrivateFile] Disk writes under the private directory: mkdir 0700, mode 0600 pending write, rename, rm removal; lstat and readFileSync for private reads.
- [src/control/settings-route.ts:settingsHandler] Reads and writes the sign-in row and sign-in settings file (catalog.signIn, requestSignIn, readSettings, writeSettingsFile); refreshes management context on PUT; uses Date.now for spacing.
- [src/control/share.ts:shareHandler] Reads and writes gateway share state (gatewayShareState, setGatewayShare); refreshes management context before each PUT.
- [src/control/signing.ts:signingHandler] Reads signing state or requests rotation through the catalog.
- [src/control/sign-in.ts:readSettings] Reads <directory>/<runtime>-auth.json and <runtime>-auth.telegram.json, default directory .secrets/upstream.
- [src/control/sign-in.ts:writeSettings] Creates the directory with mode 0700, writes files through a 0600 pending file renamed into place, removes the telegram file when telegram is absent.
- [src/control/sign-in.ts:signInHandler] PUT refreshes the management context, ensures the SAML key file when enabling SAML, writes settings, and records the save through catalog.requestSignIn with changed key names.
- [src/control/sign-in.ts:signInHandler] Responses pass through bindReadyEnvironmentPublication, binding the ready-environment publication.
- [src/control/sign-in.ts:publicUrl] Reads the SBARBASE_PUBLIC_URL environment variable.
- [src/control/smtp.ts:readMail] Reads <directory>/<runtime>-mail.json from disk.
- [src/control/smtp.ts:keepPrior] Creates the directory mode 0700 and copies the mail file to -mail.prior, or writes a 'none' marker mode 0600, before the first pending save.
- [src/control/smtp.ts:smtpHandler] Writes the mail file via writePrivateFile and records pending revisions through the shared settingsHandler and catalog.
- [src/control/sms.ts:smsHandler] Writes <runtime>-sms.json through writePrivateFile; answers 400 naming the setting, 409 for an unreadable saved file.
- [src/control/storage-credentials-private.ts:readStorageCredentialPolicies] Opens and reads the policy file with O_NOFOLLOW (openSync, readSync, fstatSync, lstatSync, closeSync) and checks the current euid.
- [src/control/storage-credentials.ts:storageCredentialIssuer] Calls the injected rate limiter, policies, epoch and secret providers; hashes the bearer with sha256, signs HS256 with the environment secret, and mints a randomUUID jti.
- [src/control/storage-credentials.ts:storageCredentialIssuer] Every reply carries 'cache-control: private, no-store' and 'x-content-type-options: nosniff'.

### Edge Functions

- [src/control/durable-lifecycle.ts:pythonRunner] Spawns /usr/bin/python3 with piped stdio and PYTHONDONTWRITEBYTECODE=1 (otherwise process.env), SIGKILL at the timeout.
- [src/control/durable-lifecycle.ts:durableInventoryDeriver] Runs lab/durable_inventory.py derive, which reads docker and database state on this host.
- [src/control/durable-lifecycle.ts:durableAdapter] Runs lab/durable_lifecycle.py --catalog {catalogPath} with the operation JSON on stdin.
- [src/control/durable-lifecycle.ts:runNextDurableOperation] Executes pending lifecycle operations and logs blocked ones with console.error, naming the state and environment.
- [src/control/functions-read.ts:digestKey] Creates and reads {function-digests}/{runtime}.key and {runtime}.json, random 32 byte key, writes 0600 via atomic rename.
- [src/control/functions-read.ts:functionSource] Reads deployed version files from disk under {codeRoot}/{runtime}/{version}/ for inline contents; functionArchive reads them all for the ZIP.
- [src/control/functions-storage.ts:functionsStorage] Forwards the request by fetch to the shared Storage URL with rewritten path and query, redirect manual.
- [src/control/functions-storage.ts:functionsStorageListeners] Opens and stops loopback listeners through the injected open callback; failures logged via options.log.
- [src/control/functions-worker.ts:usageThrough] Outbound GET /_sb_stats/{name} with Bearer token and a 5 second AbortSignal timeout.
- [src/control/functions-write.ts:bootThrough] Outbound POST /_sb_boot/{name}/{version} with Bearer token and a 20 second AbortSignal timeout.
- [src/control/functions.ts:stageVersion] Writes version folders and _shared files atomically under .lab/upstream/functions/{runtime}/ (default codeRoot), directories created as needed.
- [src/control/functions.ts:commitVersion] Rewrites functions.json atomically and removes unused version folders with rmSync during prune.
- [src/control/functions.ts:changeSecrets] Writes .secrets/upstream/functions/{runtime}/secrets.json (default secretsRoot, directory 0700, file 0600) and records secret update times outside the mounted folder.
- [src/control/functions.ts:functionsHandler] Records catalog events (deployed, deleted, settings_changed, secrets_changed, deploy_refused), starts functions on first deploy, drains running calls via activity before stopping, updates RequestLog counters.
- [src/control/functions.ts:body] Streams the request body with a 10 MiB cap and awaits refreshCurrentManagement before the caller rechecks state.

### Studio

- [src/control/studio.ts:studioKey] Disk write and read: creates the key file with writeFileSync mode 0600 plus chmodSync, then reads it with readFileSync.
- [src/control/studio.ts:signStudio] randomBytes(9) per ticket nonce.
- [src/control/studio.ts:studioProxy] Outbound fetch (or injected transport) to the environment's Studio upstream for every proxied request; transport failure answers 502.
- [src/control/studio.ts:studioProxy] Calls options.touch(runtime) at most once per 5 minutes per runtime to record that Studio is in use.
- [src/control/studio.ts:studioProxy] Sets cookies: the session cookie on enter and renewal, and a per version smtp assets marker; may send clear-site-data "cache" once per adapter version.
- [src/control/studio.ts:studioProxy] Reads the installation public address via publicUrl() (SBARBASE_PUBLIC_URL) to build the console way back origin.
- [src/control/studio.ts:studioProxy] Forwards upstream headers minus the hop-by-hop set and strips the studio session cookie from the forwarded Cookie header; sets x-frame-options SAMEORIGIN.
- [src/control/studio.ts:studioUpstream] Outbound fetch to the runtime's auth, rest or storage endpoint; sets x-forwarded-host from the storage tenantHost.
- [src/control/studio-host.ts:studioHosts] Reads SBARBASE_STUDIO_HOST from the process environment; proxyStudioHosts reads the same variable.
- [src/control/studio-identity.ts:identifyStudioDocument] Rewrites response headers and injects script tags into head with HTMLRewriter; deletes content-encoding, content-length, etag and sets no-store.
- [src/control/studio-identity.ts:studioIdentityJs] In the browser it fetches /__sbarbase/navigation, wraps history.pushState and replaceState, listens for popstate, observes document.head, and rewrites the workspace query parameter and document title.
- [src/control/studio-progress.ts:studioProgress] Reads .lab/upstream/studio-progress/<runtime>.json with statSync and readFileSync.
- [src/control/studio-smtp-assets.ts:studioSmtpCacheJs] In the browser it patches Element.prototype.getAttribute and setAttribute and the script src and link href setters, keeping state on globalThis under a symbol key.
- [src/control/studio-smtp-assets.ts:transformStudioSmtpAsset] Reads the response body fully, capped at 256 KiB, hashes the pinned module with sha256, and cancels unconsumed streams.
- [src/control/studio-smtp.ts:studioSmtpConfig] Performs in-process requests to the smtp and mail-templates handlers reusing the Studio session authorization, and sets x-sbarbase-settings-state on replies.
- [src/control/studio-workspace.ts:studioWorkspaceJs] In the browser it fetches /__sbarbase/navigation and POSTs /__sbarbase/switch with the environment id, then navigates; 401 and 403 clear the local selection.
- [src/control/telegram-notifications.ts:TelegramNotifications.call] POSTs to https://api.telegram.org or SBARBASE_TELEGRAM_API_BASE with the token in the URL path, a 10 second timeout and redirects refused.
- [src/control/telegram-notifications.ts:TelegramNotifications.connect] Writes .secrets/upstream/telegram.json and .lab/upstream/telegram-link.json.
- [src/control/telegram-notifications.ts:TelegramNotifications.complete] Reads Telegram getUpdates, writes the telegram channel into .lab/upstream/notifications.json keeping other channels, then sends a confirmation message.
- [src/control/telegram-notifications.ts:TelegramNotifications.disconnect] Removes the link file, the token file and the telegram section; reads SBARBASE_TELEGRAM_API_BASE and checks file ownership against process.getuid.

### Lifecycle and transfer

- [src/control/lifecycle-authority.ts:LifecycleAuthorizationStore.installed] Spawns /usr/bin/python3 lab/lifecycle_auth_realm.py, asynchronously for the realm and synchronously with --material for factor sync; 15 second timeout, 8 KiB cap, PYTHONDONTWRITEBYTECODE set.
- [src/control/lifecycle-authority.ts:LifecycleAuthorizationStore] Creates the 0700 credential root and writes material through temp files with fsync of file and directory, then link and unlink.
- [src/control/lifecycle-authority.ts:lifecycleIdentity] Performs HTTP identity requests against the realm auth origin using the transport.
- [src/control/lifecycle-recovery.ts:installedLifecycleAdmission] Spawns /usr/bin/python3 lab/lifecycle_recovery.py per admission, feeding binding and inventory JSON on stdin; 30 second timeout, 64 KiB cap.
- [src/control/lifecycle.ts:runAuthorizedLifecycleOperation] Drives adapter calls that quarantine, restore or purge external resources and records effects, blocks and completion in the catalog.
- [src/control/transfer-store.ts:TransferInventoryStore] Constructor runs DDL on the given bun:sqlite Database: CREATE TABLE IF NOT EXISTS for transfer_inventory_generations and transfer_inventory_heads, plus two immutability triggers.
- [src/control/transfer-store.ts:head] Reads SQLite: joins transfer_inventory_generations with transfer_inventory_heads for the runtime's head row.
- [src/control/transfer-store.ts:history] Reads SQLite: SELECT of all generations for a runtime ordered by generation.
- [src/control/transfer-store.ts:#insert] INSERTs one generation row into transfer_inventory_generations.
- [src/control/transfer-store.ts:adoptInTransaction] Opens a nested db.transaction, inserts the bootstrap generation row and a transfer_inventory_heads row (runtime, 0).
- [src/control/transfer-store.ts:appendInTransaction] Inserts the next generation and UPDATEs transfer_inventory_heads inside a nested db.transaction.
- [src/control/transfer-store.ts:#publicationState] Reads SQLite: looks up an existing generation by (runtime, operation) and the previous generation by (runtime, generation).
- [src/control/transfer-store.ts:verifyPublication] Calls the injected ports: assertMutation, validateManifest, and the async verifyReplacement native verifier, outside the transaction.
- [src/control/transfer-store.ts:#prepared] Mutates a private WeakMap keyed by the frozen capability, caching mutation, candidate and proofDigest between verifyPublication and appendInTransaction.
- [src/control/transfer-store.ts:#authority] A thenable port result has its rejection silently swallowed via Promise.resolve(result).catch(()=>{}).
- [src/control/transfer-history.ts:CurrentTransferHistoryQuery] SQLite reads via bun:sqlite: management_mfa_grant, management_password_grant, management_auth_policy, management_mfa_epoch, environments, projects, provision_jobs, memberships, environment_lifecycle, transfer_inventory_generations, runtime_routing.
- [src/control/transfer-history.ts:query] Opens immediate SQLite transactions for the snapshot read and the proof assertion; reads inside #read require an open transaction.
- [src/control/transfer-history.ts:query] Calls ports.identify twice per query with a synthesized Request carrying the original Authorization header, plus verifyCurrentHistory and assertCurrentHistory on the authority.
- [src/control/transfer-history.ts:CurrentTransferHistoryQuery] Reads inventory generations via TransferInventoryStore.history and .head; caches capabilities in a WeakMap keyed by the capability object.
- [src/control/transfer-history.ts:CurrentTransferHistoryQuery] SHA-256 hashing of sessions, placements, inventory and the whole state for bindingDigest via node:crypto.
- [src/control/transfer-contract.ts:validateTransferBinding] None: pure validation and comparison, no I/O or state.

### Platform updates

- [src/control/updates.ts:read] Disk reads through readJsonCached (one stat when unchanged) of .lab/upgrades files: current.json, available.json, state.json, request.json, last-request.json, check.json, settings.json.
- [src/control/updates.ts:current] Falls back to reading release.json from the checkout root when the supervisor has not published a version and commit.
- [src/control/updates.ts:privateDirectory] mkdirSync recursive with mode 0o700 plus chmodSync 0o700 on the updates directory.
- [src/control/updates.ts:temporary] Creates .console.<randomUUID>.tmp via openSync 'wx' mode 0o600, writeSync of the JSON, fsyncSync, closeSync.
- [src/control/updates.ts:saveSettings] renameSync of the temp file onto settings.json; unlinkSync of the temp when rename fails.
- [src/control/updates.ts:requestUpdate] linkSync of the temp file to request.json, unlinkSync of the temp in finally; the request carries a randomUUID id and trigger 'console'.
- [src/control/updates.ts:processZone] Reads this process's time zone via Date getTimezoneOffset and Intl.DateTimeFormat; used only until the supervisor publishes its own zone.
- [src/control/store-version.ts:migrateStore] Runs the caller's steps and PRAGMA user_version in one IMMEDIATE transaction, taking the SQLite write lock.
- [src/control/store-version.ts:hasSchema] Runs read-only PRAGMA table_info and sqlite_master queries.

## Verification

- Run: `bun test`
