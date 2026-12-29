# Event Worker

## Overview

The runtime's event worker, the script Deno runs with `--event-worker` (docs/engineering/EDGE-FUNCTIONS.md, "Event worker"). It receives an event for every worker that boots, logs or shuts down, keeps only the few fields the console shows, and sends them in small batches to the main service of the same container at http://127.0.0.1:9000/_sb_events.

Batches are signed with a key derived from the environment's JWT secret, so that no function can pass for the worker: a function worker is given only the variables the main service chooses, never SB_JWT_SECRET. If the main service does not answer (it starts after this worker does), the batch waits and is tried again; at most 1000 events wait, the oldest are dropped, and a failure here never reaches a function.

The directory holds two files: [index.ts](./index.ts), the worker entry and sender, and [batch.ts](./batch.ts), the batch size logic, written with no imports and no Deno globals so the control plane's tests load the same file.

## Interface

- [lab/functions/event-worker/index.ts:manager] the entry loop iterates the runtime's EventManager and queues a slimmed copy of every nonempty event for workers that boot, log or shut down.
- [lab/functions/event-worker/index.ts:flush] async flush() sends the oldest batch (at most 200 events, 256 KiB of JSON) to TARGET with a Bearer token; a network error or 5xx or 429 keeps it, any other answer drops it.
- [lab/functions/event-worker/index.ts:slim] slim(data) keeps only the fields the console shows: timestamp, event_type, metadata.service_path, and event boot_time, reason, cpu_time_used, level, msg (sliced to 2000 characters) and memory_used (total, heap, external).
- [lab/functions/event-worker/index.ts:token] token() mints an HS256 JWT with role sb_events and iss sbarbase, exp 120 seconds after minting, signed with the derived key.
- [lab/functions/event-worker/index.ts:derived] derived() signs the literal 'sbarbase event worker v1' with SB_JWT_SECRET as an HMAC-SHA-256 key and returns the hex digest as the signing key (the same HMAC as eventSecret in main/index.ts).
- [lab/functions/event-worker/index.ts:JWT_SECRET, TARGET, MAX_QUEUE, BATCH, BATCH_BYTES, EVERY_MS] module configuration: the JWT secret from the environment (empty when unset), target http://127.0.0.1:9000/_sb_events, queue cap 1000, batches of 200 events and 256 KiB, flush every 2000 ms.
- [lab/functions/event-worker/batch.ts:takeBatch] export function takeBatch(queue: unknown[], maxCount: number, maxBytes: number): unknown[] takes the oldest events off queue, at most maxCount and at most maxBytes of JSON, but always at least one; size is measured on the JSON.

## Invariants

- [lab/functions/event-worker/index.ts:flush] a network error or a 5xx or 429 status keeps the batch for the next try; any other answer drops it, so one batch the main service refuses cannot block the rest.
- [lab/functions/event-worker/index.ts:flush] the queue holds at most 1000 events (MAX_QUEUE); when it overflows the oldest are spliced off the front, on both push and failed send.
- [lab/functions/event-worker/index.ts:flush] flush runs one at a time (the sending flag) and does nothing when the queue is empty or JWT_SECRET is empty.
- [lab/functions/event-worker/index.ts:flush] batches are at most 200 events (BATCH) and 256 KiB of JSON (BATCH_BYTES), measured on the JSON because quotes or Arabic letters grow when JSON encoded.
- [lab/functions/event-worker/index.ts:derived] the signing key is the HMAC-SHA-256 of 'sbarbase event worker v1' under SB_JWT_SECRET (same HMAC as eventSecret in main/index.ts), not the secret itself: a function cannot mint a token that verifies under this key.
- [lab/functions/event-worker/index.ts:token] the minted token has role sb_events, iss sbarbase and expires 120 seconds after minting.
- [lab/functions/event-worker/index.ts:slim] log messages are sliced to at most 2000 characters.
- [lab/functions/event-worker/batch.ts:takeBatch] a batch is at most maxCount events and at most maxBytes of JSON, but always at least one event: an event too large to share a batch goes alone.
- [lab/functions/event-worker/batch.ts:takeBatch] the file has no imports and no Deno globals so the control plane's tests load this same file.

## Side Effects

- [lab/functions/event-worker/index.ts:JWT_SECRET] reads the environment variable SB_JWT_SECRET, falling back to an empty string.
- [lab/functions/event-worker/index.ts:flush] POSTs a JSON batch to http://127.0.0.1:9000/_sb_events with an authorization Bearer token and content-type application/json; the response body is cancelled without being read.
- [lab/functions/event-worker/index.ts:EVERY_MS] registers a 2000 ms interval that calls flush.
- [lab/functions/event-worker/index.ts:manager] subscribes to the runtime's EventManager (async iteration) for worker boot, log and shutdown events.
- [lab/functions/event-worker/index.ts:flush] mutates the module-level queue: takeBatch shifts events off the front and a failed send unshifts the batch back.

## Verification

- Run: `bun test`
