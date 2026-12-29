# lab/functions

## Overview

lab/functions has no files of its own; it groups the two Deno services of one environment's container. [main](./main/EGM.md) routes /<function>/... calls to per function workers with the environment's secrets, proxies /_sb to the environment's auth, rest and storage upstreams, and keeps per function usage in memory. [event-worker](./event-worker/EGM.md) is the script Deno runs with --event-worker: it receives an event for every worker that boots, logs or shuts down, keeps the few fields the console shows, and sends signed batches to the main service of the same container at /_sb_events.

Boundary: only the gateway and in container callers reach main; event-worker is one of those in container callers, POSTing its batches to http://127.0.0.1:9000/_sb_events. Failed batches retry and the worker's queue keeps at most 1000 events, dropping the oldest.

## Subdirectories & Boundaries

- [main](./main/EGM.md): The main Edge Functions service of one environment's container: routes /<function>/... calls to per function workers with the environment's secrets, proxies /_sb to the auth, rest and storage upstreams.
- [event-worker](./event-worker/EGM.md): The runtime's event worker, the script Deno runs with --event-worker: it queues slimmed worker boot, log and shutdown events and sends signed batches to the main service at /_sb_events.
