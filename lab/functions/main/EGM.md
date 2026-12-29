# Edge Functions Main Service

## Overview

The main service of one environment's Edge Functions, run by the upstream edge-runtime. Sbarbase's gateway checks the API key and sends `/<function>/...` here; this service finds the function's current version in the functions manifest, checks its JWT when the function asks for that, and runs it in its own worker with the environment's variables and secrets, as Supabase does.

`/_sb/<auth|rest|storage>/v1/...` is the address functions reach the environment's own API at (SUPABASE_URL). Auth and REST are that environment's services on its own network, the only internal one this container joins. Storage is shared and takes its tenant from a header, which code in this container could set to anything, so it is reached through the host listener at the network's gateway, which sets the tenant itself. The gateway never sends a name that starts with an underscore, so the `/_sb*` routes are not reachable from outside.

[index.ts](./index.ts) holds the routes and the worker permission contract. [usage.ts](./usage.ts) is what the runtime's event worker learns about each function: one bucket a minute for a day per function and the last log lines it wrote, kept in memory only. It has no imports and no Deno globals, so the control plane's tests load the same file.

## Interface

- [lab/functions/main/index.ts:Deno.serve] Route `/<name>/...`: resolves the function's current version from `${FUNCTIONS}/functions.json`, verifies the JWT when the entry sets verify_jwt, runs it in its own EdgeRuntime worker with the environment's secrets and returns the worker's response.
- [lab/functions/main/index.ts:events] Route `POST /_sb_events`: takes an event worker batch signed with role sb_events; 204 on success (also for a body that parses as JSON but is not an array: nothing is added), 405 non POST, 401 bad JWT or role, 413 when the content-length header is over 1 MiB, 400 for a body that is not JSON.
- [lab/functions/main/index.ts:stats] Route `GET /_sb_stats/<name>`: one function's buckets and lines for a caller with role service_role; 400 on an invalid name; an unheard of function returns known false with empty buckets and lines.
- [lab/functions/main/index.ts:boot] Route `POST /_sb_boot/<name>/<version>`: creates a worker on a written but not live version folder to surface boot errors (syntax error, unresolvable import, missing entry point) before a deploy; `{ok:true}` on success, 422 `{ok:false, message}` with the runtime message cut to 1000 characters.
- [lab/functions/main/index.ts:proxy] Route `/_sb/<auth|rest|storage>/v1/...`: forwards to the matching upstream with hop by hop headers stripped and redirects not followed; 404 when the route is unknown or its upstream URL is unset.
- [lab/functions/main/index.ts:PERMISSIONS] The permission object passed to every `userWorkers.create`: allow_net, allow_env and allow_import open to everything; allow_read and allow_write limited to /tmp; deny_net lists literal metadata addresses.
- [lab/functions/main/usage.ts:Usage] Class keeping per function usage in memory: `add(events)` folds a batch into per minute buckets and log lines, `of(name)` returns a copy, `bucketCount()` totals buckets; the constructor takes the clock.
- [lab/functions/main/usage.ts:functionOf] Returns the function name from a service path of the form `/functions/<version>/<name>`, else null; the name must pass the name pattern.
- [lab/functions/main/usage.ts:UsageEvent] Type of one event worker event: timestamp, event_type, event (boot_time, reason, cpu_time_used, msg, level, memory_used) and metadata.service_path.
- [lab/functions/main/usage.ts:Bucket, Line, FunctionUsage] Types of one minute bucket (boots, cpu and memory sums and maxima, errors), of one kept log line (at, level, msg) and of one function's record (since, buckets, lines).

## Invariants

- [lab/functions/main/index.ts:NAME] A function name must match `/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/`, so a name never starts with an underscore; the gateway only sends such names, which is what keeps the `/_sb` routes unreachable from outside the container.
- [lab/functions/main/index.ts:jwtClaims] Only a three part Bearer token whose header alg is HS256, signed with SB_JWT_SECRET, verifies, and SB_JWT_SECRET must be set; exp must be missing or in the future.
- [lab/functions/main/index.ts:eventSecret] The events route verifies under an HMAC-SHA256 of the JWT secret under the fixed label `sbarbase event worker v1` with claim role sb_events; a function holding the service role key cannot mint such a token.
- [lab/functions/main/index.ts:events] 413 only when the content-length header is over 1,048,576 bytes, so a request without that header is never refused for size; the body that is read is cut to 1,048,576 characters (not bytes, so multibyte content can pass 1 MiB) and the array to its first 500 events; a batch refused with a 4xx is dropped by the worker; the worker sends at most 256 KiB.
- [lab/functions/main/index.ts:boot] At most two boots at once (429, retry after 1 s): each creates a worker of up to 150 MiB in a 384 MiB container; the version must match `/^[a-z0-9-]{1,64}$/`.
- [lab/functions/main/index.ts:PERMISSIONS] Every permission key is an explicit allow list; a key left out is denied, not defaulted (without allow_import a jsr import fails at boot); deny_net takes literal addresses only, a CIDR range makes worker creation fail.
- [lab/functions/main/index.ts:PERMISSIONS] Egress is not limited here; its boundary is the host firewall (lab/functions_egress.py); 127.0.0.1 and the gateway stay allowed because SUPABASE_URL is this service and Storage is the gateway listener.
- [lab/functions/main/index.ts:Deno.serve] Invocation worker limits: memory 150 MiB, timeout 150 s, cpu soft 10 s, cpu hard 20 s; boot workers: timeout 15 s, cpu soft 5 s, cpu hard 10 s.
- [lab/functions/main/index.ts:Deno.serve] Worker envVars carry the secrets file's string values except keys starting with SUPABASE_; SUPABASE_URL is this service's `/_sb` address and the anon and service role keys come from this service's own environment.
- [lab/functions/main/index.ts:boot] The boot route is only reachable from inside the container: the gateway never sends underscore names, and a caller holding the service role key can ask for a boot of a folder of this environment and nothing else.
- [lab/functions/main/usage.ts:Usage.slot] At most 100 functions are held; when full, the function least recently heard from is evicted, so deleted functions do not keep a place.
- [lab/functions/main/usage.ts:Usage.bucket] Buckets stay in time order and cover one day (1440 minutes); a late or retried event lands in the minute it came from, never in the future; a timestamp that does not parse or is older than 1440 minutes becomes now.
- [lab/functions/main/usage.ts:Usage.add] Only the kinds Boot, Shutdown, Log and UncaughtException count; events without a function name or a string event_type are ignored; Error level lines and UncaughtException raise the bucket's errors.
- [lab/functions/main/usage.ts:Usage.add] Lines are capped at 200 per function with the oldest dropped, messages at 1000 characters and level strings at 12; negative or non finite numbers count as 0.
- [lab/functions/main/usage.ts:Usage] State is memory only and starts empty with the container; the file has no imports and no Deno globals so the control plane's tests load the same file.

## Side Effects

- [lab/functions/main/index.ts:Deno.serve] Reads `${FUNCTIONS}/functions.json` on every function request and the secrets file on every invocation.
- [lab/functions/main/index.ts:Deno.serve] Creates an EdgeRuntime `userWorkers` worker per function request (forceCreate false) with a 64 MiB per worker tmpfs quota, then serves it the request.
- [lab/functions/main/index.ts:boot] Creates a boot check worker (forceCreate true, empty envVars) on the staged folder; it does not run the function.
- [lab/functions/main/index.ts:proxy] Sends each matched request to the upstream in SB_AUTH_URL, SB_REST_URL or SB_STORAGE_URL, dropping hop by hop headers including `x-forwarded-*` and not following redirects.
- [lab/functions/main/index.ts:events] Adds accepted batches to the in-memory Usage store; nothing is persisted.
- [lab/functions/main/index.ts:Deno.serve] Logs worker failures with console.error (function name and message); the client receives a generic 500 message.
- [lab/functions/main/index.ts:FUNCTIONS, SECRETS, SELF, JWT_SECRET] Reads environment at startup with defaults: SB_FUNCTIONS_DIR /home/deno/functions, SB_SECRETS_FILE /run/sbarbase/secrets.json, SB_SELF_URL http://127.0.0.1:9000, SB_JWT_SECRET empty.
- [lab/functions/main/index.ts:UPSTREAMS] Reads SB_AUTH_URL, SB_REST_URL and SB_STORAGE_URL for the `/_sb` proxy upstreams; an unset upstream makes that route return 404.
- [lab/functions/main/index.ts:Deno.serve] Reads SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY from its own environment for each invocation and hands them to the worker.
- [lab/functions/main/usage.ts:Usage] Mutates only its own in-memory Maps; no disk, network or Deno API use.

## Verification

- Run: `bun test`
