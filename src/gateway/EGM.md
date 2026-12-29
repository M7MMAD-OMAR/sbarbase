# Gateway

## Overview

src/gateway is the tenant data plane. It admits and proxies each environment's application traffic under `/<environment>/(auth|rest|storage|realtime|functions)/v1`: public Auth, REST, Storage, Realtime's broadcast API and Edge Functions ([src/gateway/handler.ts](./handler.ts)). Realtime WebSocket upgrades are decided separately for the listener ([src/gateway/realtime.ts](./realtime.ts)).

Admission is in-process only ([src/gateway/concurrency.ts](./concurrency.ts)). Each environment has a guaranteed share of 8 of 64 total in-flight calls and may borrow up to 24 while the neighbours' shares stay free; Edge Functions are capped at 4 calls with a 150 s deadline ([src/gateway/shares.ts](./shares.ts)). The managed gateway resolves routing, keys and placement from the catalog on every request and can wake services saved as On demand ([src/gateway/managed.ts](./managed.ts)).

While an upgrade awaits its post-start health checks, a hold stops application traffic and pauses management changes, and the supervisor's health probe still passes ([src/gateway/hold.ts](./hold.ts), [src/gateway/hold-bypass.ts](./hold-bypass.ts)). Service activity, per-minute request metrics and saturation reports are kept in memory; activity last-use times are persisted through the catalog at most once a minute ([src/gateway/activity.ts](./activity.ts), [src/gateway/observe.ts](./observe.ts), [src/gateway/pressure.ts](./pressure.ts)).

## Interface

- [src/gateway/handler.ts:EnvironmentRoute] One environment's upstream configuration: auth, rest, optional storage, realtime and functions endpoints, keys, anonymousToken, optional serviceToken and realtimeServiceToken, enabled, optional per-service serviceConcurrency.
- [src/gateway/handler.ts:RouteRegistry] ReadonlyMap of environment name to EnvironmentRoute.
- [src/gateway/handler.ts:KeyVerdict] Key check answer: 'publishable', 'secret', a boolean (the older publishable answer) or null.
- [src/gateway/handler.ts:looksLikeBrowser, SECRET_IN_BROWSER] Browser heuristic (Mozilla/ user agent, Origin or Sec-Fetch-* header) and the message refusing secret API keys in a browser.
- [src/gateway/handler.ts:uploadLimit] Parses SBARBASE_UPLOAD_LIMIT_MB: whole number 1 to 5120, default 50; returns the limit in bytes.
- [src/gateway/handler.ts:withCors] Adds the browser access headers to every gateway answer, upstream's or its own.
- [src/gateway/handler.ts:createGateway] Binds registry, transport, key verification, body read timeout (10 s), a ConcurrencyGate and the upload limit into one CORS-wrapped handler.
- [src/gateway/handler.ts:gatewayKeyAccess] Shared admission: function name and realtime broadcast route checks, bearer storage scope, API key verification, browser refusal, keyless exceptions; an error Response or {apiKey, kind, keylessFunction}.
- [src/gateway/concurrency.ts:BorrowPolicy, EnvironmentPressure] Borrow above the guaranteed share (ceiling, headroom, optional recentMs) and the per environment sample (refused, squeezed, peak, active, guarantee).
- [src/gateway/concurrency.ts:ConcurrencyGate] In-process admission gate: pause(environment) with waitForDrain and resume; inFlight(environment, service); pressure() per-sample map; run(environment, request, forward, budget?) proxying with deadlines.
- [src/gateway/activity.ts:ActivityStore, TrackedService, InFlight] Last-use persistence interface (load, save); the tracked services 'realtime' and 'functions'; the callback returning the gateway's in-flight Functions count.
- [src/gateway/activity.ts:ServiceActivity] Last use and open sockets per environment: touch, socketOpened, beginDrain, endDrain, isDraining, waitForCalls, openSockets, inFlightCalls, lastUsed, quietFor, flush, start, stop.
- [src/gateway/hold.ts:HOLD_MARKER, UPGRADE_STATE, WINDOW_MARKER, WINDOW_MAX_MS, PAUSED_CHANGES] Hold marker, upgrade state and database window paths under UPDATES_DIRECTORY; window cap 600000 ms; the paused-changes sentence.
- [src/gateway/hold.ts:HoldScope, DATA_PLANE] 'all' or 'management' hold scope; the runtime data-plane path regex (e_ plus 24 hex digits).
- [src/gateway/hold.ts:windowOpen, holdScope] Whether the database window marker is open now; the marker's scope, failing closed to 'all'.
- [src/gateway/hold.ts:upgradeHoldScope, upgradeHold] The hold in force, cached 1 s on a monotonic clock, as scope or as boolean.
- [src/gateway/hold.ts:passesHold, holdApplication] Which management requests pass while held, and the wrapper that holds application traffic and answers paused changes with 409.
- [src/gateway/hold-bypass.ts:PROBE_TOKEN, PROBE_HEADER] Probe token file path under UPDATES_DIRECTORY and the x-sbarbase-upgrade-probe header name.
- [src/gateway/hold-bypass.ts:confirmationProbe] Supervisor probe matcher: matches(request) and key(value), accepted only while held, from this host, with the token.
- [src/gateway/hold-bypass.ts:holdExceptProbe] holdApplication wrapper that lets the supervisor's probe reach the gateway.
- [src/gateway/managed.ts:OnDemandGate] What the gateway needs of On demand mode: isOnDemand, ensure, optional publicFunction.
- [src/gateway/managed.ts:applicationConcurrency, pauseManagedEnvironment] The process's application gate (share 8, total 64, 30 s timeouts, ceiling 24, headroom 8) and the operator hook pausing one environment: from then on this process answers that environment's calls 503 Environment temporarily paused (retry-after 1) until the returned lease's resume; pausing an empty name or an environment already paused throws 'Environment already paused or invalid' [src/gateway/concurrency.ts:pause] [src/gateway/concurrency.ts:run].
- [src/gateway/managed.ts:routeWithPlacement] Merges staged placement over the configured route, storage included; throws on native dedicated placement.
- [src/gateway/managed.ts:managedGateway] The managed gateway: catalog readiness, epoch and routing per request, KeyStore key resolution, maintenance and drain refusals, On demand wake, activity touch, then createGateway.
- [src/gateway/observe.ts:RequestLog] Per environment in-memory log: record, recent, metrics over the last hour; per function recordFunction, deployedFunction, forgetFunction, functionCalls, functionMetrics, functionBucketCount.
- [src/gateway/observe.ts:FUNCTION_RANGES, FunctionRange] Function metric windows '15m', '1h', '3h' and '1d' with their step minutes.
- [src/gateway/observe.ts:RequestEntry, Metrics, FunctionCall, FunctionPoint, FunctionMetrics] Entry and metrics shapes: method, service, path, status, ms; per minute totals with p50 and p95; per function points and deploy totals.
- [src/gateway/observe.ts:observedGateway] Wraps the gateway so each answer is counted for its environment and deployed Function, gateway refusals included.
- [src/gateway/pressure.ts:Saturation, PressureMonitor] A saturation run (minutes, refused, peak, guarantee) and the minute sampler that reports once after the window; start, stop.
- [src/gateway/realtime.ts:RealtimeDecision, isRealtimeSocket] Upgrade verdict (host, port, handshake head, optional onOpen closer, or status and message) and the websocket path test.
- [src/gateway/realtime.ts:catalogRealtimeRoute, RealtimeWake] The socket route reader (undefined until ready, 'maintenance' while paused) and the On demand wake hook.
- [src/gateway/realtime.ts:realtimeUpgrade] Decides a socket upgrade: verifies the key, refuses browser secret keys, wakes On demand Realtime after verification, returns the upstream host, port and handshake head with the token swapped in.
- [src/gateway/shares.ts:ENVIRONMENT_LIMIT, GATEWAY, FUNCTION_CONCURRENCY, FUNCTION_DEADLINE_MS] 8 environments per installation; fair share 8 of 64 total, ceiling 24, headroom 8, recentMs 60000; 4 in-flight Function calls; 150000 ms Function deadline.

## Invariants

- [src/gateway/handler.ts:gatewayHandler] Route shape is fixed: `/<environment>/(auth|rest|storage|realtime|functions)/v1/...`; anything else is 404. Realtime's HTTP side is only POST /api/broadcast; its sockets are proxied by the listener.
- [src/gateway/handler.ts:gatewayHandler] A function name must match `[A-Za-z0-9][A-Za-z0-9_-]{0,63}`; a name starting with an underscore is the runtime's own, so 404. Methods beyond GET, HEAD, POST, PUT, PATCH, DELETE are 405.
- [src/gateway/handler.ts:gatewayKeyAccess] Every request needs a verified API key except public Storage reads, the browser Auth steps (authorize, verify, callback, SAML metadata, acs, slo) and keyless Functions; otherwise 401.
- [src/gateway/handler.ts:gatewayKeyAccess] An API key over 8192 characters is 401; a throwing key verification is 503; a secret key sent by a browser is refused with SECRET_IN_BROWSER.
- [src/gateway/handler.ts:bearerStorageScope] Decoding a bearer token is not authentication: the reserved sbarbase:storage audience only removes routes; decode is bounded (token 8192, payload 4096) and malformed tokens stay ordinary.
- [src/gateway/handler.ts:gatewayKeyAccess] A storage-scoped bearer credential must ride beside a separate publishable API key, never the same value, else 401.
- [src/gateway/handler.ts:gatewayHandler] A path carrying a backslash, %2f, %5c or %00 is refused with 400, so a forwarded path can never choose the upstream host.
- [src/gateway/handler.ts:gatewayHandler] The upstream URL must be http or https without username or password, else 503 Invalid upstream; the target keeps only the gateway's path and search.
- [src/gateway/handler.ts:gatewayHandler] Storage's tenantHost must match `[a-z0-9_][a-z0-9_.-]{0,252}` and Realtime's 24 hex digits plus .realtime, else 503.
- [src/gateway/handler.ts:uploadLimit] SBARBASE_UPLOAD_LIMIT_MB must be a whole number from 1 to 5120, default 50 MB; an upload over the limit fails with 413.
- [src/gateway/handler.ts:boundedStream] An upload streams through chunk by chunk, failing once past the limit or stalled for bodyReadTimeoutMs*3; nothing is held in memory beyond the chunk in flight.
- [src/gateway/handler.ts:gatewayHandler] Other bodies are read whole before dispatch, capped at 1 MiB and bodyReadTimeoutMs (10 s), so a slow client never holds an upstream connection; uploads get a 15 minute transport deadline, others deadlineMs ?? 15 s.
- [src/gateway/concurrency.ts:ConcurrencyGate] In-process admission only: no queue and no per-key bypass of tenant limits.
- [src/gateway/concurrency.ts:ConcurrencyGate] The constructor rejects non-positive or non-integer limits and a borrow policy whose ceiling is outside the share to maximum range or whose headroom is negative or at the maximum.
- [src/gateway/concurrency.ts:useShares] A catalog share that is not a whole number from 1 to the maximum, or a throwing lookup, means the default share.
- [src/gateway/concurrency.ts:admission] Below its share an environment is admitted unless the gateway is at its maximum (503); at the share or above it is 429 without a borrow policy or past the ceiling.
- [src/gateway/concurrency.ts:reserve] A borrow is admitted only while free slots exceed both the waking headroom and the unused recent shares of the other environments.
- [src/gateway/concurrency.ts:run] A service budget's maximum and deadlineMs must be positive whole numbers, else 503; over a service cap a call is refused 429.
- [src/gateway/concurrency.ts:run] A response deadline on a still-connected client must fail the stream, never truncate silently; a disconnected client's stream closes cleanly.
- [src/gateway/concurrency.ts:run] A 503 from a full gateway is charged as squeezed to every environment currently borrowing above its guarantee.
- [src/gateway/concurrency.ts:pause] A pause lease is per process; a drained gateway does not prove upstream SQL stopped; resume or waitForDrain on an expired lease throws.
- [src/gateway/activity.ts:ServiceActivity] [src/gateway/managed.ts:managedGateway] A request that failed authentication never counts as service use; preflights and keyless calls never touch.
- [src/gateway/activity.ts:quietFor] A service is idle only when nothing is open, nothing is in flight, no use within idleMs, and this process has itself been up at least idleMs.
- [src/gateway/activity.ts:flush] An open socket keeps its runtime in use: each flush refreshes it, so a restart never sees an old open socket as idle.
- [src/gateway/activity.ts:beginDrain] A drain refusal lapses by itself after forMs, so a stop that never happens cannot refuse calls for good.
- [src/gateway/hold.ts:windowOpen] A window marker holds only while its until lies ahead and within 600000 ms; unreadable, expired or implausible markers hold nothing, so a stale marker never wedges an installation.
- [src/gateway/hold.ts:holdScope] A marker scope this version does not know fails closed to 'all'.
- [src/gateway/hold.ts:upgradeHoldScope] The marker counts only while the upgrade state reads as pending confirmation; everything else fails open; the 1 s cache runs on a monotonic clock so a stepped-back wall clock cannot keep a stale answer.
- [src/gateway/hold.ts:DATA_PLANE] Only the runtime name form (e_ plus 24 hex digits) is data plane; /v1 and /mcp never match, and a route added later is held until named here.
- [src/gateway/hold.ts:passesHold] While held, management reads, the management Auth realm, rollback, check now and update settings pass; every other management change waits.
- [src/gateway/hold-bypass.ts:confirmationProbe] The probe passes only while the hold is on, only from this host (any x-forwarded-* or forwarded header disqualifies), only on rest or auth routes, and only with the token.
- [src/gateway/hold-bypass.ts:confirmationProbe] The token must match `[A-Za-z0-9_-]{32,256}` and is compared with timingSafeEqual, reread at most once per ttlMs (1 s).
- [src/gateway/hold-bypass.ts:holdExceptProbe] The management API is never the probe's path, so the hold decides for it as before.
- [src/gateway/managed.ts:routeWithPlacement] Native dedicated placement is not admitted: it throws, and managedGateway answers 503.
- [src/gateway/managed.ts:managedGateway] Routing is resolved on every request from trusted installer configuration, never HTTP input, so it never outlives its control-plane state; any routing error answers 503 Environment routing unavailable.
- [src/gateway/managed.ts:managedGateway] A deleted environment answers 401 Invalid API key, the revoked-key answer; an unknown or not ready environment answers 404; maintenance routing answers 503.
- [src/gateway/managed.ts:managedGateway] The catalog epoch is checked before and after each transport call and per body chunk, so a revoked or moved runtime stops mid-response.
- [src/gateway/managed.ts:managedGateway] Only a verified key, or a keyless call to a public function, may wake an On demand service; nothing else ever wakes anything.
- [src/gateway/observe.ts:RequestLog] The log holds no key, token, header or query string: only method, service, path without query (capped at 200 characters), status and duration.
- [src/gateway/observe.ts:RequestLog] Memory is capped: 500 recent requests and 60 minutes per environment, 2000 environments, 2000 durations a minute; function buckets cover a day with 400000 total and per environment eviction, never taking another environment's room.
- [src/gateway/observe.ts:observedGateway] Only known runtimes are recorded and Function counters only for deployed names; OPTIONS is never counted; ms is time to the response headers, not the end of the body.
- [src/gateway/pressure.ts:PressureMonitor] Borrowing idle room alone is never saturation; a minute without saturation ends the run; the report callback is guarded so a notice cannot take the gateway down.
- [src/gateway/realtime.ts:realtimeUpgrade] The socket key must be a live key of that environment, at most 8192 characters; a secret key from a browser is refused; an open socket keeps its token until it closes, even when the key is revoked.
- [src/gateway/realtime.ts:realtimeUpgrade] The Realtime upstream must be http and its tenantHost 24 hex digits plus .realtime; handshake headers are limited to the WebSocket set and values with CR or LF are dropped.

## Side Effects

- [src/gateway/handler.ts:gatewayHandler] Proxies each admitted request to the environment's configured upstream (Auth, REST, Storage, Realtime broadcast, Edge Functions) over http or https, redirect 'manual', decompress false, accept-encoding identity.
- [src/gateway/handler.ts:gatewayHandler] Storage calls carry x-forwarded-host set to the tenant host; Realtime broadcast carries the tenant Host header and the signed token as apikey; the caller's authorization is swapped for the environment's token unless it is the API key itself.
- [src/gateway/handler.ts:gatewayHandler] Function calls forward the caller's own headers minus the dropped hop-by-hop, forwarding and authorization set; a keyless function keeps only the caller's own authorization.
- [src/gateway/handler.ts:withCors] Sets CORS headers on every gateway answer, upstream's and its own; OPTIONS is answered 204 with no key and no data; access-control-request-headers reflected only when well formed and at most 2048 characters.
- [src/gateway/handler.ts:uploadLimit] Reads the SBARBASE_UPLOAD_LIMIT_MB environment variable, at import and per call.
- [src/gateway/concurrency.ts:run] Answers 429 and 503 with retry-after 1 and cache-control no-store, 408 for a cancelled request, 504 for an upstream deadline; aborts the upstream on client disconnect or deadline.
- [src/gateway/concurrency.ts:run] Drains an abandoned REST response to the end without buffering when drainOnCancel is set, keeping the admission slot until it ends.
- [src/gateway/activity.ts:flush] Persists last-use rows through the ActivityStore at most once a minute (60 s unref'd interval timer); stop() flushes once more.
- [src/gateway/activity.ts:lastUsed] Reads stored last-use rows from the ActivityStore when answering lastUsed.
- [src/gateway/hold.ts:upgradeHoldScope] Reads the hold marker, the upgrade state.json (cached reader) and the database window marker from UPDATES_DIRECTORY, at most once a second.
- [src/gateway/hold.ts:holdApplication] Holds application traffic with 503 retry-after 5 and refuses paused management changes with 409 while a hold is in force.
- [src/gateway/hold-bypass.ts:confirmationProbe] Reads the probe token file from disk at most once per ttlMs (1 s).
- [src/gateway/managed.ts:managedGateway] Consults the catalog per request (readiness, epoch, routing, deletion), wires KeyStore epochs to the catalog, resolves keys through KeyStore, wakes On demand services, reports activity touches and drain state.
- [src/gateway/managed.ts:epochBody] Cancels the upstream response body when the runtime epoch changes mid-response.
- [src/gateway/observe.ts:RequestLog] Keeps all metrics in this process's memory only: no disk, no network; a restart starts both empty.
- [src/gateway/pressure.ts:start] Samples on a 60 s unref'd setInterval and calls the report callback for each finished saturation run.
- [src/gateway/realtime.ts:realtimeUpgrade] Returns the upstream hostname, port and a raw HTTP/1.1 handshake head (GET /socket/websocket with the query carried over) for the listener to connect, apikey set to the signed token.

## Verification

- Run: `bun test`
