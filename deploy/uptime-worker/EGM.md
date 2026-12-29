# Uptime Worker

## Overview

A standalone Cloudflare Worker that checks a Sbarbase installation's public health route from the outside, because the installation's own notifications cannot report that the whole server is down. Cloudflare triggers it on a schedule; the shipped example [wrangler.example.toml](./wrangler.example.toml) runs one check a day (crons = ["0 4 * * *"]), and its comment gives the reason: with no customers on the platform yet an hourly check only burns the account's daily free request quota. Two failed checks in a row send one Telegram message, and the first good check after that sends another; nothing repeats while the state holds.

Deploy it by copying wrangler.example.toml to wrangler.toml (ignored by git), creating the KV namespace with `bunx wrangler kv namespace create sbarbase-uptime`, deploying with `bunx wrangler deploy`, and setting the secrets with `wrangler secret put TELEGRAM_TOKEN` and `wrangler secret put CHAT_ID`. The bot token and chat id live only as Worker secrets, never in a file; without either one the Worker only records the state. The code points to docs/reference/configuration.md, "Checking from outside".

[worker.d.ts](./worker.d.ts) carries the types for the tests that import [worker.js](./worker.js).

## Interface

- [deploy/uptime-worker/worker.d.ts:UptimeState] Persisted state shape: {down: boolean, failures: number, at: number, last: string | null, since?: number}.
- [deploy/uptime-worker/worker.js:run] run(env, now = Date.now()) runs one health check against env.HEALTH_URL, updates the state in env.STATE under key 'state', sends alert and recovery messages, and returns the new state.
- [deploy/uptime-worker/worker.js:scheduled, fetch] Default export: scheduled runs run(env) through context.waitUntil on the cron trigger; fetch answers with the recorded state JSON whatever the request method and never runs a check or sends anything.

## Invariants

- [deploy/uptime-worker/worker.js:run] An alert fires only after two failed checks in a row (failures >= 2) while not already down; the first good check while down sends one recovery message; nothing repeats while the state holds.
- [deploy/uptime-worker/worker.js:check] A check is good only for HTTP 200 with JSON body status === 'ok'; any other status or body, a 10 second timeout, or a network error is a failure.
- [deploy/uptime-worker/worker.js:tell] A Telegram message is sent only when both env.TELEGRAM_TOKEN and env.CHAT_ID are set; without either, tell returns false and the Worker only records the state.
- [deploy/uptime-worker/worker.js:run] The bot token and chat id live only as Worker secrets (wrangler secret put TELEGRAM_TOKEN and CHAT_ID), never in a file.
- [deploy/uptime-worker/worker.js:run] Every run writes the new state back to env.STATE; previous.since is carried forward while the down state continues.
- [deploy/uptime-worker/worker.js:fetch] The fetch handler never runs a check or sends a message; it only reads the recorded state, which it answers to any caller with cache-control no-store; the example configuration sets workers_dev false and no route, so the state is reachable only where an operator adds a route.
- [deploy/uptime-worker/wrangler.example.toml:crons] The example schedule is one check a day (crons = ["0 4 * * *"]); the comment says an hourly check would burn the account's daily free request quota while there are no customers. The first comment line of worker.js says every five minutes, which differs from the example; the deployed wrangler.toml, copied from the example, is what sets the schedule.
- [deploy/uptime-worker/worker.js:tell] A Telegram send that gets no answer or a non-ok answer is not retried: tell returns false and the run still records the down or recovered state, so a lost alert is never sent later.
- [deploy/uptime-worker/worker.js:run] The alert text carries HEALTH_URL and the failure reason; the recovery text carries the downtime in whole minutes rounded from previous.since, or no duration when since was never recorded.

## Side Effects

- [deploy/uptime-worker/worker.js:check] Outbound HTTPS GET to env.HEALTH_URL with redirect: 'manual', AbortSignal.timeout(10_000) and cf cacheTtl: 0.
- [deploy/uptime-worker/worker.js:tell] Outbound HTTPS POST to https://api.telegram.org/bot<TELEGRAM_TOKEN>/sendMessage with {chat_id, text, disable_web_page_preview: true} and a 10 second timeout.
- [deploy/uptime-worker/worker.js:run] Reads and writes the env.STATE KV namespace under key 'state', storing JSON-encoded state.
- [deploy/uptime-worker/worker.js:run] Reads env.TELEGRAM_TOKEN, env.CHAT_ID and env.HEALTH_URL from the Worker environment.
- [deploy/uptime-worker/worker.js:scheduled] Executes on the Cloudflare cron trigger set by the crons entry of the deployed wrangler.toml, which is copied from wrangler.example.toml.
- [deploy/uptime-worker/wrangler.example.toml:kv_namespaces] Binds a KV namespace under the binding name STATE; the id comes from wrangler kv namespace create sbarbase-uptime.
- [deploy/uptime-worker/wrangler.example.toml:HEALTH_URL] Sets the var HEALTH_URL to https://sbarbase.example.com/health.

## Verification

- Run: `bun test`
