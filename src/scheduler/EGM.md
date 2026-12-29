# Scheduler

## Overview

This directory is the platform's scheduled jobs engine, the server side of pg_cron and pg_net (docs/engineering/SCHEDULED-JOBS.md). Each environment's cron and interval jobs run on that environment's database alone, through the scheduler's own PostgreSQL client in src/scheduler/wire.ts, never Bun's driver: that one signs in again on its own after a backend is ended and derives the SCRAM key on this thread at any iteration count a job could set. One bookkeeping session reads cron.job, writes cron.job_run_details, takes requests from net.http_request_queue and writes net._http_response, one statement at a time, with its search path pinned and every lock wait and statement bounded, so tenant code holding a lock delays only this runner. Nothing here waits for another environment.

src/scheduler/cron.ts reimplements pg_cron 1.6.4's schedule syntax and due-time rules, with two deliberate differences: text after the fifth field, or an unparsable character inside a field, is refused here where pg_cron ignores it, and `@yearly` runs on 1 January where pg_cron 1.6.4 never runs it; the plpgsql validator in lab/scheduled_jobs.py (`cron.schedule_valid`) accepts the same schedules. src/scheduler/wire.ts keeps a job's rows and notices counted or dropped, never held, so a job returning gigabytes costs its environment's scheduler process nothing. src/scheduler/egress.ts performs `net.http_*` requests on the server itself: the name is resolved once, every answer is checked, the connection goes to the checked address with the original name for TLS and Host, and each redirect is checked again from the start. Each run gets a connection of its own, which keeps no rows, takes the developer role and is closed after the run; at its deadline the run's backend is terminated from a connection opened for that alone, so a bookkeeping session that tenant code keeps failing cannot stop the kill.

## Interface

- [src/scheduler/cron.ts:parseSchedule] Parses a schedule into a Schedule, or null when pg_cron 1.6.4 would refuse it; also refuses text after the fifth field and unparsable characters inside fields, which pg_cron ignores.
- [src/scheduler/cron.ts:parseSchedule] Accepts `N seconds` intervals (two digits, 1 to 59), the yearly, monthly, weekly, daily, midnight and hourly macros, and five-field cron with names, ranges, steps, comma lists and `$` for the last day of the month.
- [src/scheduler/cron.ts:due] pg_cron's ShouldRunTask for the minute that starts at `at` (GMT); `wild` and `fixed` select jobs whose minute or hour field starts with `*` and the others, as its doWild and doNonWild do.
- [src/scheduler/cron.ts:catchUp] The minutes a runner should look at when the clock moved from `last` to `now`, following pg_cron's StartPendingRuns; a job due in several minutes looked at runs once.
- [src/scheduler/cron.ts:minuteStart, MINUTE] minuteStart trims a timestamp to its minute start; MINUTE is 60000 ms.
- [src/scheduler/cron.ts:MAX_SCHEDULE] 1000, the longest schedule text parseSchedule accepts.
- [src/scheduler/cron.ts:Schedule, CronSchedule, IntervalSchedule] Types: a cron schedule as boolean bitsets for minute, hour, dom, month, dow plus domStar, dowStar, domLast and wild; an interval schedule as seconds.
- [src/scheduler/wire.ts:WireSession] PostgreSQL simple query protocol session: open connects (connectMs, default 10 s), query counts and drops rows, rows keeps the last result as text, close ends the socket; pid and ended are exposed.
- [src/scheduler/wire.ts:query] One simple query, which may hold several statements; only the last command's tag and the first error are kept.
- [src/scheduler/wire.ts:rows] One simple query whose rows are kept as text for the platform's own bookkeeping; the query fails when the kept result is too large.
- [src/scheduler/wire.ts:Outcome, Row, Rows, WireOptions] Result and option types: ok with tag, row count and tuples, or a message; Row is a name to text-or-null record.
- [src/scheduler/wire.ts:MAX_ITERATIONS] 100000, the SCRAM iteration cap.
- [src/scheduler/egress.ts:perform] Performs one queued request under the policy: only http and https, at most five redirects, each checked again from the start, response body cut at MAX_BODY, timeout clamped to MAX_TIMEOUT_MS.
- [src/scheduler/egress.ts:policy] Builds the outgoing request Policy: allowed ports (80 and 443 by default), the public origin from publicUrl, and the server's own addresses and Docker network subnets.
- [src/scheduler/egress.ts:refusal] Why an address may not be reached, or null: IANA special-purpose ranges are refused, and the server's own addresses and Docker subnets unless publicOrigin lifts them.
- [src/scheduler/egress.ts:systemResolver] Names through c-ares, which waits on sockets with its own timeout; /etc/hosts is not read.
- [src/scheduler/egress.ts:parseAddress] An address as {v, value} or null when it is not an IP address; bracketed IPv6 and IPv4-mapped forms handled.
- [src/scheduler/egress.ts:HttpRequest, HttpResult, NameResolver, Policy] Request and result types: method GET, POST or DELETE, url, headers, body, timeoutMs; the result carries status or timedOut and error.
- [src/scheduler/egress.ts:MAX_BODY, MAX_REDIRECTS, MAX_TIMEOUT_MS, LOOKUP_MS] 1 MiB, 5 redirects, 60 s timeout, 5 s lookup.
- [src/scheduler/runner.ts:EnvironmentRunner] One environment's scheduled jobs and outgoing requests: start runs the loop, stop starts nothing new, ends the runs in flight (recorded as failed) and closes every connection.
- [src/scheduler/runner.ts:tag] The status line pg_cron records for a succeeded command: "N rows" when the last statement returned rows or was empty, its command tag otherwise.
- [src/scheduler/runner.ts:literal, integer] SQL value helpers: literal is a dollar-quoted literal under a random tag the value does not contain; integer is a checked integer as SQL text.
- [src/scheduler/runner.ts:prepare] A queued net.http_request_queue row as an HttpRequest, or why it is refused before any connection.
- [src/scheduler/runner.ts:bounded] Wraps a NameResolver to run at most `limit` lookups at once for one environment.
- [src/scheduler/runner.ts:MAX_RUNNING, RUN_MS, MAX_REQUESTS, MAX_URL, MAX_HEADERS] 2 runs in flight, 10 minutes per run, 8 requests in flight, 8 KiB URL, 100 headers.
- [src/scheduler/runner.ts:HISTORY, RESPONSES, MESSAGE] 7 days of run history, 6 hours of responses, 2000-character messages.
- [src/scheduler/runner.ts:OpenRun] Opens a WireSession for an application name; due and catchUp are re-exported from cron.ts.

## Invariants

- [src/scheduler/cron.ts:parseSchedule] Schedule text must be a non-empty string shorter than MAX_SCHEDULE (1000); a step after a single number is refused, as in pg_cron.
- [src/scheduler/cron.ts:parseSchedule] `@reboot` is refused; `@yearly` runs on 1 January where pg_cron 1.6.4 never runs it.
- [src/scheduler/cron.ts:sunday] Day-of-week 0 and 7 are both Sunday.
- [src/scheduler/cron.ts:due] The day matches when both, or either, of dom and dow match, according to whether those fields are starred (pg_cron's rule).
- [src/scheduler/cron.ts:catchUp] Follows StartPendingRuns: 1 to 5 passed minutes each looked at; 5 to 180: fixed each minute, wildcard current only; over 3 hours: current only; a clock that went back looks at nothing, keeping `last`.
- [src/scheduler/wire.ts:authenticate] Only SCRAM-SHA-256 is supported, and only when the server offers it; the server's signature is verified with timingSafeEqual.
- [src/scheduler/wire.ts:MAX_ITERATIONS] A SCRAM iteration count above 100000 is refused before any work: a job that ran RESET ROLE may have rewritten the scheduler login's password.
- [src/scheduler/wire.ts:result] COPY is refused as pg_cron refuses it: CopyIn fails with 'COPY not supported'; CopyOut and CopyBoth close the session.
- [src/scheduler/wire.ts:rows] Kept results are bounded: any message above 2 MiB (MAX_MESSAGE) is skipped as it streams in, and a kept result above 24 MiB (MAX_KEPT) fails the query.
- [src/scheduler/wire.ts:result] The result loop gives way to the event loop every 5 ms and pauses the socket meanwhile, so the server waits (TCP backpressure) instead of the process buffering what it sends.
- [src/scheduler/wire.ts:start] Connecting fails after connectMs (default 10 s) and destroys the socket, rejecting everything waiting.
- [src/scheduler/egress.ts:target] Only http and https; credentials in the URL are refused; the port must be allowed unless the URL is exactly the policy's publicOrigin.
- [src/scheduler/egress.ts:target] The name is resolved once, every answer is checked against the policy, and the connection goes to the checked address with the original name for TLS and Host.
- [src/scheduler/egress.ts:perform] At most MAX_REDIRECTS (5) redirects; a redirect from https to http is refused; authorization and cookie headers are dropped on a cross-origin redirect; 303, and 301 or 302 of a POST, become GET without a body.
- [src/scheduler/egress.ts:once] The response body is cut at MAX_BODY (1 MiB) and the connection destroyed; the result reports the cut.
- [src/scheduler/egress.ts:perform] The timeout is clamped to 1 to 60000 ms, default 5000; the name lookup gets at most LOOKUP_MS (5 s) or the remaining budget.
- [src/scheduler/runner.ts:EnvironmentRunner] The runtime id must match `e_` followed by 24 hex characters.
- [src/scheduler/runner.ts:SESSION] The bookkeeping session pins search_path to pg_catalog, pg_temp, sets ROLE NONE, lock_timeout 5 s, statement_timeout 15 s and idle_in_transaction_session_timeout 60 s; one statement at a time.
- [src/scheduler/runner.ts:tick] At most MAX_RUNNING (2) runs in flight; an interval job holds at most one waiting run; at most 100 jobs are considered per tick, ordered by jobid.
- [src/scheduler/runner.ts:execute] A job's command may be at most 65536 octets and its username 128; the run's statement_timeout is the run limit, and a missing developer role fails the run.
- [src/scheduler/runner.ts:execute] Developer role settings are applied with set_config, skipping role, session_authorization and statement_timeout; never a role switch.
- [src/scheduler/runner.ts:end] A run's backend is terminated at its deadline from a connection opened for that alone, tried three times, then through the bookkeeping session (SET ROLE NONE), then the platform's last resort.
- [src/scheduler/runner.ts:open] Runs a stopped or crashed scheduler left, or a restored database carried, are terminated and marked failed, only when no run of this runner is in flight.
- [src/scheduler/runner.ts:run] A tick error records nothing and retries after 5 s; the minutes missed meanwhile are not run later; the runner resumes at the next whole minute.
- [src/scheduler/runner.ts:prepare] Only GET, POST and DELETE; at most 100 headers, token keys, no CR, LF or NUL values; URL at most 8 KiB, body 1 MiB, header text 64 KiB; refused before any connection.
- [src/scheduler/runner.ts:finish] The recorded message is cut to MESSAGE (2000) characters with NUL stripped; a failed record update leaves the run as running, marked failed at the next session open.
- [src/scheduler/runner.ts:literal] Values go into SQL as dollar-quoted literals under a random tag checked absent from the value; NUL is refused; integer accepts only safe integers of at most 15 digits.

## Side Effects

- [src/scheduler/wire.ts:start] Opens a TCP connection to the database host and port, speaks the PostgreSQL simple query protocol without TLS, and sends startup, SCRAM, query and terminate messages.
- [src/scheduler/wire.ts:authenticate] The SCRAM exchange derives keys with pbkdf2Sync on the process's own thread.
- [src/scheduler/wire.ts:collect] After 32 MiB of dropped bytes, Bun.gc(false) runs.
- [src/scheduler/wire.ts:start] A connect timer destroys the socket with an error after connectMs (default 10 s).
- [src/scheduler/egress.ts:perform] Sends outgoing HTTP or HTTPS requests through node:http and node:https with agent:false, to the checked address; the response connection is destroyed when the body passes MAX_BODY.
- [src/scheduler/egress.ts:systemResolver] Resolves names with c-ares Resolver sockets (2 s timeout, 2 tries), A and AAAA together.
- [src/scheduler/egress.ts:perform] Sets timers: the request abort timer and per-stage withTimeout timers; the abort controller fires in finally.
- [src/scheduler/runner.ts:tick] Reads cron.job (active, schedule under 1000 octets, ordered by jobid, limit 100) every second; deletes cron.job_run_details older than 7 days and net._http_response older than 6 hours every 60 s.
- [src/scheduler/runner.ts:execute] Inserts into cron.job_run_details with status 'starting' returning runid, updates it to 'running' with job_pid, then to 'succeeded' or 'failed' with return_message and end_time.
- [src/scheduler/runner.ts:drain] Claims queued requests by deleting them from net.http_request_queue (DELETE ... RETURNING, ordered by id).
- [src/scheduler/runner.ts:request] Inserts each outcome into net._http_response, as an error (id, timed_out, error_msg) or a response (status_code, content, headers, content_type); a failure to record is logged only.
- [src/scheduler/runner.ts:end] Terminates run backends with pg_terminate_backend from a dedicated 'sbarbase scheduler stop' connection, from the bookkeeping session, or through lastResort.
- [src/scheduler/runner.ts:open] On the first session with no run in flight, terminates leftover `<e>_cron` backends and marks their runs failed ('server restarted').
- [src/scheduler/runner.ts:execute] Opens the run's session as the developer role, applies its role settings with set_config and runs the job's command.
- [src/scheduler/runner.ts:literal] Draws randomBytes(8) for every dollar-quoted tag.
- [src/scheduler/runner.ts:run] Runs timers: a 1 s pause between ticks, a 5 s retry after an error, the run deadline timer and 2 s waits between kill attempts; logs lines through the log callback.

## Verification

- Run: `bun test`
