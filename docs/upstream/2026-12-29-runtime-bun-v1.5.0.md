# Upstream review: runtime oven/bun 1.5.0

- Date: 2026-12-29
- Component: runtime (the Bun of the control image and of the console build)
- Pin: unchanged, 1.3.14

## What changed

1.5.0 is the newest stable release of Bun (the GitHub stable list; nothing was released between 1.4.5 and 1.5.0). It was downloaded on the second machine and its archive verified (`sha256sum -c` printed `OK` for `a88270d43012c3dd0bf41f1977af753851c383b179c889ae1dba822c43533b8e`). Both lock files were accepted unchanged by `bun install --frozen-lockfile` under 1.5.0.

Everything below was measured on the second machine on `main` at `a300696`, once unless a count is given. The probe scripts were session scratch and were not committed; a later measurement writes its own.

Idle cost and build:

| Measurement | 1.3.14 | 1.5.0 |
|---|---|---|
| RSS of a `Bun.serve` process with a fixed JSON answer, at start | 29220 kB | 16772 kB |
| CPU of that process over 60 s idle (ticks of `/proc`, 100 per second) | 10 | 7 |
| CPU per request at one request a second | 7.7 ms | 0.5 ms |
| `build:ui`, cold, and the main chunk | 3668 ms, 169714 bytes | 3613 ms, the same 169714 bytes |

The three differences recorded under 1.4.5:

- Handshake timeout (`src/http/database-proxy.ts`): the `handshakeTimeout` of `tls.createTlsServer` is still not enforced. 1.5.0 emits `tlsClientError` with `TLS handshake timeout` at the bound and keeps the socket open, where 1.3.14 does neither. The compensating timer stays needed.
- Graceful stop and connection accounting (`src/http/local-server.ts`, `node:http`): identical in the four measured phases (the `connection` event fires only after a full request head; `server.close()` closes answered keep-alive connections and not silent ones; a request during the drain grace is answered with `connection: close`; an in-flight request still gets its answer). The compensating code stays needed in full.
- Early answer close (`src/http/local-server.ts`): under 1.5.0 `res.close` fires when the client aborts mid-answer (22 ms), where 1.3.14 fires neither `finish` nor `close`. The socket-close fallback becomes redundant and stays harmless; it is still required under the pin.

The suites under 1.5.0: the whole `bun test` ran 1742 pass and 5 fail (1747 tests, 140 files, 192.63 s); the five files around the three differences ran 126 pass and 2 fail under 1.5.0 and 128 pass and 0 fail under 1.3.14 on the same machine.

1. `tests/database-external.test.ts`: the handshake-slot compensation no longer reaches a paused peer. The compensating timer fires and `destroy()` runs, but under 1.5.0 the close never reaches a raw client with no `data` listener, which stays open; with `resume()` or a `data` listener the close arrives under both versions. Deterministic in 3 of 3 runs; passes under 1.3.14.
2. `tests/graceful-stop.test.ts`: the front holds 769 instead of 1024 connections. The obvious causes were ruled out by probes (silent clients, the `maxConnections` of raw `net`, the file descriptor limit); the root cause was not pinned.
3. `tests/local-server.test.ts` and its WebSocket-front twin: an answer sent after a large unread request body is truncated to the size of that body (128000 bytes).
4. `tests/scheduler-wire.test.ts`: a `read ECONNRESET` escapes uncaught instead of ending the query with a handled error.

`typecheck:ui` passes under both versions. `typecheck:control` failed under both with the same four errors in `lab/ui-static.ts`: a defect of that snapshot of `main`, fixed by pull request #36, not a difference between the versions.

## Affected surfaces

The console and gateway runtime (the control image `docker.io/oven/bun:1.3.14` with its digest in the `Dockerfile`, in `compose.yaml` and in the pins of the capability registry), the console build, and the three compensated paths under `src/http/`.

## Breaking changes and migrations

No migration. Adoption means the image `docker.io/oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8` (an OCI image index for four platforms, its digest verified against the `Docker-Content-Digest` header of the registry) everywhere the runtime is pinned, and an answer for each of the four failures above.

## Decision

Defer. The pin stays at 1.3.14. The savings are real and small in absolute terms (about 12 MB of RSS and a third of the idle CPU of one process), while two of the failures sit on the paths the code already compensates and one of them defeats that compensation. Measure again with the next release of the 1.5 line.
