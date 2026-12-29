# HTTP listeners

## Overview

`src/http` is the network edge of a sbarbase console process. [src/http/local-server.ts](./local-server.ts) provides `serveLocal`, the loopback HTTP listener: a Bun TCP front bound with SO_REUSEPORT feeds an inner node:http server, with explicit backpressure, host checks, controlled request bodies and optional WebSocket upgrade piping. [src/http/health.ts](./health.ts) serves `GET /health` on it.

The database listeners live here too. [src/http/database-proxy.ts](./database-proxy.ts) accepts PostgreSQL clients, reads their startup message, admits only an environment developer login asking for its own database, and forwards the connection to the shared database; with a certificate it serves TLS through an in-process loopback server. [src/http/database-external.ts](./database-external.ts) guards the external, TLS-only listener with attempt budgets and per-environment lockouts, and [src/http/database-tls.ts](./database-tls.ts) creates and renews the private CA and server certificate with the system openssl under `.secrets/upstream/database-tls`.

[src/http/handover.ts](./handover.ts) is the console process's side of the in-place handover: a candidate binds the fixed listeners with SO_REUSEPORT, steers new connections to itself with a one instruction reuseport BPF program, records its listeners for the supervisor and publishes `server.json` once promoted. [src/http/cached-json.ts](./cached-json.ts) is a shared utility that parses a JSON file once per version of the file.

## Interface

- [src/http/cached-json.ts:readJsonCached] Parses a JSON file once per version of it: the identity (dev, ino, size, mtimeNs, ctimeNs) changes on every rename and in-place write, so a replaced or rewritten file is read again; a missing file throws as readFileSync does.
- [src/http/local-server.ts:serveLocal] The loopback HTTP listener: a Bun TCP front with SO_REUSEPORT feeding an inner node:http server. Returns the port, connection and in-flight counts, drain and stop; behind a front also innerPort, trackedHops, admittedHops and closeInnerForTest.
- [src/http/local-server.ts:Upgrade, UpgradeDecision] A WebSocket upgrade for a path and headers is accepted with host, port, head and an onOpen close callback, or refused with a status and message.
- [src/http/local-server.ts:localRequestOrigin] The transport-owned ingress origin of a request; host and forwarding headers cannot create it.
- [src/http/local-server.ts:consolePort] The pinned loopback port from SBARBASE_CONSOLE_PORT, or 0 for an ephemeral one; a value outside 1024 to 65535 throws.
- [src/http/local-server.ts:DRAIN_MS_DEFAULT, drainDeadline] The stop deadline: 15000 ms by default; SBARBASE_DRAIN_MS sets 0 to 19000.
- [src/http/local-server.ts:ACCEPT_GRACE_MS, SETTLE_MS_MAX, MAX_FRONT_CONNECTIONS] A draining listener keeps accepting 300 ms, waits at most 1000 ms for a free event loop turn, and holds at most 1024 client connections.
- [src/http/local-server.ts:Drainable, pause, drainListeners, bindWithRetry, stopOnSignals] Stop plumbing: Drainable drains then settles and stop(true) closes the rest; drainListeners drains all listeners under a deadline and force-stops; bindWithRetry retries a failed bind; stopOnSignals drains on the first SIGINT or SIGTERM and finishes on a second.
- [src/http/health.ts:healthHandler] GET/HEAD /health on the loopback console: 200 with status ok and the held flag once the control catalog and key store read, 503 when they do not, 405 for other methods.
- [src/http/handover.ts:handoverEnabled, candidateRequested] Handover is on unless SBARBASE_HANDOVER=0; a candidate is requested with SBARBASE_CANDIDATE=1.
- [src/http/handover.ts:PROMOTION_FAILED, STATE_DIRECTORY] Exit status 75 when a fixed listener does not bind or cannot be steered at promotion; the state directory is .lab/upstream.
- [src/http/handover.ts:protocolOf, readProtocol] The PROTOCOL of lab/handover.py read as text: exactly one line `PROTOCOL = <n>`, else it throws.
- [src/http/handover.ts:procAddress, listeningInodes, ownDescriptor] A bind address as /proc/net/tcp or tcp6 prints it, the listen-state (0A) socket inodes at host:port, and this process's own descriptor for its listener; ownDescriptor throws unless exactly one descriptor matches.
- [src/http/handover.ts:Steering, libcSteering] setsockopt through bun:ffi: the attach passes a one instruction CBPF filter (BPF_RET|BPF_K 1) so every new reuseport connection goes to this process; the detach passes a 4 byte 0.
- [src/http/handover.ts:ListenerRecord, FixedListener] The listeners record listeners-<pid>.json in .lab/upstream that the supervisor reads: pid, protocol, role serving or candidate, frozen, and the listeners; written atomically, remove unlinks.
- [src/http/handover.ts:processStart, namedForHandover, coordinated] A process's start time in clock ticks since boot; whether handover.json names this pid with that start time; whether this process takes part in a handover now.
- [src/http/handover.ts:withPidHeader] Adds x-sbarbase-pid to a /health response, only for a direct loopback caller.
- [src/http/handover.ts:publishPromoted] Writes server.json (url, pid, protocol, private, promoted) once every fixed listener is bound and steered.
- [src/http/handover.ts:candidateSignals] The candidate's signal sequence: the first SIGUSR2 promotes, the next releases the steering, any later one is ignored; a release asked during promotion waits.
- [src/http/database-proxy.ts:DEVELOPER_LOGIN, startupFields, decide] The login shape e_<24 hex>_developer, startup message field parsing, and the admission rule: only an environment developer login asking for its own database is admitted.
- [src/http/database-proxy.ts:ConnectionGuard] accept(remote), admit(runtime, remote), outcome(runtime, remote, ok or bad-password) and optional session(runtime, close): decides before a byte reaches PostgreSQL.
- [src/http/database-proxy.ts:databaseProxy] The PostgreSQL startup proxy: reads the startup message, forwards an admitted connection to target(), serves TLS through an inner loopback server when a certificate is given; returns a handle with port, stop and drain.
- [src/http/database-proxy.ts:DirectDatabase] One application's listener lifetime: start (the direct listener), startExternal (the TLS-only external listener plus its CA), reloadTls, drain and stop.
- [src/http/database-proxy.ts:directDatabaseEndpoint, externalDatabaseEndpoint, innerTlsPort] The observed direct and external endpoints (host, port, ready; the external adds ca), and the inner TLS port, tests only.
- [src/http/database-proxy.ts:databaseListen] The direct listener's address from SBARBASE_DATABASE_PORT (6543 by default, as Supabase's pooler) and SBARBASE_DATABASE_BIND (127.0.0.1 by default); off turns it off.
- [src/http/database-external.ts:GuardLimits, DEFAULT_LIMITS] Budgets: 30 attempts per address and 120 total per 10 s window; 10 failed logins lock an environment for 60 s.
- [src/http/database-external.ts:ExternalGuard] The external listener's guard: accept spends the budgets, admit checks enabled and the lock, session registers closes for a 1 s sweeper, outcome counts failed passwords.
- [src/http/database-external.ts:externalListen] The external listener's address from SBARBASE_DATABASE_EXTERNAL_PORT (6545 by default, off disables) and SBARBASE_DATABASE_EXTERNAL_BIND (127.0.0.1 by default).
- [src/http/database-tls.ts:DatabaseTls, tlsNames] The certificate set (cert, key, ca, names) and the names from SBARBASE_DATABASE_TLS_NAMES plus localhost, 127.0.0.1 and ::1, deduplicated and sorted.
- [src/http/database-tls.ts:ensureDatabaseTls] Ensures the private CA and server certificate under .secrets/upstream/database-tls with the system openssl; remade when under 30 days left, unverified, key mismatched or names changed.
- [src/http/database-tls.ts:databaseCa] Reads only the public ca.pem, for the console and `GET .../database/external`; undefined when absent.
- [src/http/database-tls.ts:watchDatabaseTls] Checks the certificate every 6 hours and hands a renewed one to renewed; returns the stop function.

## Invariants

- [src/http/database-proxy.ts:decide] Every login except an environment's own developer login, the superuser included, is refused before a byte reaches PostgreSQL; PostgreSQL still checks the password itself.
- [src/http/database-proxy.ts:databaseProxy] Without a certificate TLS is declined; with one, SSLRequest is answered with S and TLS 1.2 or newer is served; requireTls refuses a cleartext startup.
- [src/http/database-proxy.ts:databaseProxy] A startup message shorter than 8 or longer than 10000 bytes is refused; bytes after an SSLRequest in the same read are refused as injected plaintext.
- [src/http/database-proxy.ts:databaseProxy] Startup and the TLS handshake each have a 10 s bound; a TLS connection that did not come through the outer listener (no pending entry from its address) is dropped.
- [src/http/database-proxy.ts:databaseProxy] A cancel request carries no login and cannot be admitted; on a TLS-only listener it must arrive over TLS.
- [src/http/database-proxy.ts:watchOutcome] The guard learns the password outcome from the server stream without changing a byte: AuthenticationOk is success, SQLSTATE 28P01 a failed password, at most 16 messages watched.
- [src/http/database-proxy.ts:databaseProxy] The listener binds with SO_REUSEPORT: drain keeps accepting for the grace and lets every session and starting connection run to its end; stop closes the rest.
- [src/http/database-proxy.ts:DirectDatabase.start] A listener starts once: start throws when already started or stopped, and a stop or drain during start leaves no listener behind.
- [src/http/database-external.ts:ExternalGuard] An environment is reachable externally only while its access is on; its sessions end within a second of it turning off; a successful login does not clear the failed-password count.
- [src/http/database-external.ts:externalListen] The external port must be 1024 to 65535 or off and the bind an IP form, else it throws.
- [src/http/database-proxy.ts:databaseListen] The direct port must be 1024 to 65535 or off and the bind an IP form, else it throws.
- [src/http/database-tls.ts:tlsNames] A certificate name that is neither a valid DNS name nor an IP address throws.
- [src/http/database-tls.ts:ensureDatabaseTls] The certificate directory is mode 0o700 and private keys 0o600; files are renamed in with the key before the certificate, so a reader that sees the new certificate finds its key.
- [src/http/database-tls.ts:ensureDatabaseTls] The CA is kept across renewals, so a renewed server certificate does not change what clients trust.
- [src/http/database-tls.ts:watchDatabaseTls] A renewed certificate is recorded only after the listeners took it; a failed reload is retried at the next check.
- [src/http/handover.ts:protocolOf] lab/handover.py must declare exactly one PROTOCOL line.
- [src/http/handover.ts:ownDescriptor] Exactly one descriptor of the process must match the listener's inode at host:port, else it throws.
- [src/http/handover.ts:namedForHandover] A handover.json record counts only when the recorded start time matches the named pid's current start time; a recycled pid does not count.
- [src/http/handover.ts:withPidHeader] The pid header is withheld when a request carries forwarded or any x-forwarded-* header, so a proxied caller learns nothing.
- [src/http/handover.ts:publishPromoted] server.json is written only once every fixed listener is bound and steered.
- [src/http/handover.ts:candidateSignals] A release asked while the promotion is still running waits for it.
- [src/http/local-server.ts:serveLocal] The Host must be 127.0.0.1, localhost, the bind address, or allowed by hostnames; anything else answers 403 Invalid host.
- [src/http/local-server.ts:serveLocal] admit and upgrade are mutually exclusive; behind a front the source check runs at accept and again per request from the origins map, so a direct connection to the inner port is refused.
- [src/http/local-server.ts:serveLocal] Only Content-Length or Transfer-Encoding frames a request body; GET and HEAD never carry one.
- [src/http/local-server.ts:serveLocal] An unread declared body of at most 64 KB is read and discarded for at most 1 s, so the connection carries the next request.
- [src/http/local-server.ts:serveLocal] An answer before the body was read in full forces connection: close and the connection ends right after the answer; a client still sending is destroyed after 1 s.
- [src/http/local-server.ts:serveLocal] In a drain every answer says connection: close; Realtime sockets close at once; quiet kept-alive connections close at the end of the grace.
- [src/http/local-server.ts:frontListener] A request head above 16384 bytes answers 400; a connection that sends no head within 10 s closes; only a GET with an upgrade: websocket header on an allowed path is taken as an upgrade.
- [src/http/local-server.ts:frontListener] In a drain a WebSocket upgrade is answered 503 (Sbarbase is restarting; try again shortly).
- [src/http/local-server.ts:Client, pipe] A client that takes none of its answer for 30 s is closed; above 256 KB waiting the front stops reading the inner server; an inner close ends the client's side, not reset.
- [src/http/local-server.ts:serveLocal] The inner server allows 256 connections and 100 headers, with a 10 s headers timeout, a 30 s request timeout and a 5 s keep-alive timeout.
- [src/http/local-server.ts:drainDeadline] SBARBASE_DRAIN_MS must fit under lab/dev.py's 20 s SIGKILL window (at most 19000), leaving time for the rest of the stop.
- [src/http/cached-json.ts:readJsonCached] The cached value is shared across callers; callers must not mutate it.
- [src/http/health.ts:healthHandler] The health endpoint is unauthenticated and says nothing beyond whether the process serves and whether application traffic is held.

## Side Effects

- [src/http/local-server.ts:serveLocal] Binds the console listener: the front on the given port and host with SO_REUSEPORT, and behind a front an inner HTTP server on a private loopback port.
- [src/http/local-server.ts:frontListener] An accepted WebSocket upgrade opens a TCP connection to the decided host and port and sends the head; onOpen counts open sockets for the Services page.
- [src/http/local-server.ts:frontListener] A stall interval (10 ms to 1 s, unref'd) flushes queued answers and closes clients that take none of theirs.
- [src/http/local-server.ts:stopOnSignals] Installs SIGINT and SIGTERM handlers.
- [src/http/local-server.ts:reply] Early refusals are JSON answers with cache-control: no-store and access-control-allow-origin: *.
- [src/http/local-server.ts:serveLocal] Drain timers: 1 s destroy after an ended answer, a 1 s bound on discarding an unread body, and a 5 s flush bound for a quiet connection left to the inner server in a drain.
- [src/http/database-proxy.ts:databaseProxy] Listens on the configured direct address and an ephemeral inner TLS port on 127.0.0.1; forwards admitted connections to target() and logs refusals and database connections.
- [src/http/database-proxy.ts:makeInner] The inner TLS server presents the certificate with a minimum of TLS 1.2 and a 10 s handshake timeout.
- [src/http/database-external.ts:ExternalGuard] A 1 s unref'd sweeper interval runs while sessions are registered and stops when none remain; lockout and sweep lines go through the log callback.
- [src/http/database-external.ts:externalListen] [src/http/database-proxy.ts:databaseListen] [src/http/database-tls.ts:tlsNames] Reads SBARBASE_DATABASE_EXTERNAL_PORT, SBARBASE_DATABASE_EXTERNAL_BIND, SBARBASE_DATABASE_PORT, SBARBASE_DATABASE_BIND and SBARBASE_DATABASE_TLS_NAMES.
- [src/http/database-tls.ts:ensureDatabaseTls] Runs the system openssl (Bun.spawnSync) and writes ca.key, ca.pem, server.key, server.pem and names.txt under .secrets/upstream/database-tls.
- [src/http/database-tls.ts:watchDatabaseTls] A 6 hour unref'd renewal interval; renewal and renewal failures are logged.
- [src/http/handover.ts:libcSteering] setsockopt attach and detach on the listener descriptor through libc, loaded with bun:ffi dlopen.
- [src/http/handover.ts:ListenerRecord] Writes listeners-<pid>.json into .lab/upstream (mode 0600) through a .pending rename; reads handover.json from it.
- [src/http/handover.ts:publishPromoted] Writes server.json into the state directory through a .pending rename.
- [src/http/handover.ts:readProtocol, listeningInodes, ownDescriptor, processStart] Reads lab/handover.py, /proc/net/tcp and tcp6, /proc/<pid>/fd and /proc/<pid>/stat.
- [src/http/handover.ts:handoverEnabled, candidateRequested] Reads SBARBASE_HANDOVER and SBARBASE_CANDIDATE.
- [src/http/cached-json.ts:readJsonCached] statSync and readFileSync on the given path; parsed values are kept in a module-level Map.

## Verification

- Run: `bun test`
