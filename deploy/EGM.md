# Deploy

## Overview

The deploy directory holds the admission, deployment and verification tooling for a Sbarbase host installation. host-preflight.sh admits the host and Docker daemon before any effect, compose.sh pins every container operation to the checkout's compose.yaml and project name, and ci-docker.sh gates CI runs behind the same admission and runs an offsite object storage container. ci-artifacts.py packages CI evidence under docs/evidence, and check_plan.py validates the planning documents without changing the checkout.

console-tls-proxy.ts terminates TLS on loopback in front of the console and bridges realtime WebSocket connections. server-acceptance.sh drives the full server acceptance run, installs sbarbase.service and restores it on exit; sbarbase.service runs lab/dev.py as the long-running supervisor behind ordered read-only start steps. functions-egress.sh wraps the egress rules helper.

Three subdirectories with their own contracts extend this boundary: container holds the control-plane container entrypoint, uptime-worker is a standalone Cloudflare Worker that watches the installation's public health route from outside, and verify is the portable source verification harness. Two more hold no code and are linked only: capabilities, the capability registry data with its README and schemas, and agent-skill, the sbarbase agent skill file.

## Interface

### Planning integrity

- [deploy/check_plan.py:check] check(root) returns every planning-integrity error string for a checkout without changing it.
- [deploy/check_plan.py:main] CLI entry: checks the repo root two directories up, prints errors or a PASS line, exits 1 when errors exist.
- [deploy/check_plan.py:DOCUMENTS] Six planning documents validated: PROJECT_GOAL.md, COMPLIANCE.md, the plans README, two 2026-10-03 plan docs and the docker portability review.

### CI evidence and CI Docker gating

- [deploy/ci-artifacts.py:contracts] contracts(name) maps 'docker' to 13 step, filename, schema tuples and 'empty-host' to 6; unknown names raise ValueError.
- [deploy/ci-artifacts.py:report_state] report_state(data, schema) validates evidence JSON for the checks, console-build or supervisor-unit schema and returns its state; raises ValueError on refusal.
- [deploy/ci-artifacts.py:read_report] read_report(path) returns raw report bytes or None when absent; refuses symlinks, non regular files and size over LIMIT.
- [deploy/ci-artifacts.py:digest] digest(raw) is the sha256 hexdigest of report bytes, or None for a missing report.
- [deploy/ci-artifacts.py:prepare] prepare(root, directory, run, attempt, head, contract='docker') creates a 0o700 evidence directory holding baseline.json, a collector.py copy of this script and an empty staging directory.
- [deploy/ci-artifacts.py:collect] collect(root, directory, outcomes) classifies each report against baseline hashes, writes run-manifest.json, publishes staging as reports and returns True when no errors.
- [deploy/ci-artifacts.py:main] CLI: action prepare or collect; required --root and --directory; --run, --attempt, --head; --contract docker or empty-host, default docker.
- [deploy/ci-artifacts.py:REPORTS] REPORTS maps 13 CI step names to `docker-*.json` evidence filenames under docs/evidence.
- [deploy/ci-artifacts.py:LIMIT] LIMIT is 65536 bytes, the maximum evidence report size accepted.
- [deploy/ci-artifacts.py:HISTORICAL] HISTORICAL is docker-install-checks.json, hashed as baseline but never uploaded as current evidence.
- [deploy/ci-docker.sh:ci_require] Admission guard: SBARBASE_ROOT equals GITHUB_WORKSPACE, profile local-v1, project matches sbarbase-ci-N-M, socket /run/docker.sock, absolute data root, nonempty SBARBASE_CI_RUN.
- [deploy/ci-docker.sh:ci_env] Runs a command under sudo env -i with only the declared variables, console port 8790 and upload limit defaulting to 50.
- [deploy/ci-docker.sh:ci_admit] ci_admit runs ci_env on deploy/host-preflight.sh; ci_route runs ci_env on deploy/compose.sh with the given arguments.
- [deploy/ci-docker.sh:ci_compose] Admits only ps, logs and exec docker compose subcommands, others return 2; pins project directory, project name, --env-file /dev/null and the checkout compose.yaml.
- [deploy/ci-docker.sh:ci_exec] Re-admits then runs compose exec -T, passing SBARBASE_LIVE_AUTH_FILE explicitly across Compose.
- [deploy/ci-docker.sh:ci_docker] Runs sudo docker against unix:///run/docker.sock.
- [deploy/ci-docker.sh:ci_cleanup_call] Computes remaining budget from SBARBASE_CI_CLEANUP_DEADLINE minus 3 seconds, capped by the argument, then runs the command under timeout with SIGTERM and 1 s kill-after.
- [deploy/ci-docker.sh:ci_offsite_cleanup] Verifies, stops and removes the project's minio or s3mock container, matching id, name, owner label and recorded image before and after the stop.
- [deploy/ci-docker.sh:ci_offsite_start] Pulls quay.io/minio/minio:latest or falls back to adobe/s3mock:latest, records the image id, then creates and starts a capped container publishing 127.0.0.1:9100.

### Host admission and Compose wrapper

- [deploy/host-preflight.sh:refuse] Refusal protocol: prints 'Docker profile refused [code]: message. Action: hint.' to stderr and exits 1; success prints the local-v1 preflight passed line.
- [deploy/host-preflight.sh:--runtime] Modes: no argument admits the host, --runtime admits from inside the runtime container; any other argument is refused.
- [deploy/host-preflight.sh:scalar] Rejects control characters in every declared environment value before parsing.
- [deploy/host-preflight.sh:canonical] canonical(path) requires an absolute path without colon, backslash or control characters, not the filesystem root, that already exists; it is never created.
- [deploy/host-preflight.sh:probe] probe runs `docker --host <endpoint>` through env -i with a 15 s timeout; used for info and, in host mode, compose version.
- [deploy/host-preflight.sh:format] Fixed 20-line docker info projection ending in the SBARBASE-PREFLIGHT-V1 sentinel.
- [deploy/compose.sh:refuse] Prints 'Docker profile refused [code]: message. Action: hint.' to stderr and exits 1.
- [deploy/compose.sh:command] Commands: check, up, build, pull, start, restart, ps, logs, down, bootstrap, smoke take no argument; upgrade requires exactly one release tag; anything else is refused.
- [deploy/compose.sh:scalar] scalar(name, value) refuses any declared environment value that loses characters to control-byte stripping.
- [deploy/compose.sh:up] Fixed compose arguments per command: up --detach --build, logs --tail 100; bootstrap, smoke and upgrade exec into the sbarbase container running lab/bootstrap.py, lab/install_server.py smoke or lab/upgrade.py start --release <tag> --allow-class rebuild; smoke and upgrade exec with -T, bootstrap without.

### Console TLS proxy

- [deploy/console-tls-proxy.ts:parseArguments] Flags: --cert, --key and --public-host required; --https-port 8443, --http-port 8080, --upstream, --max-body, --studio-host and --retry-window optional; SBARBASE_PROXY_RETRY_MS and SBARBASE_UPLOAD_LIMIT_MB read as defaults.
- [deploy/console-tls-proxy.ts:secure] HTTPS Bun.serve on 127.0.0.1:httpsPort with TLS terminating in front of the loopback console, reverse proxying served hosts and bridging realtime WebSocket connections.
- [deploy/console-tls-proxy.ts:redirect] Plain HTTP Bun.serve on 127.0.0.1:httpPort answering 308 https redirects for served hosts and 421 otherwise.
- [deploy/console-tls-proxy.ts:classify] classify(host, publicHost, studio) returns console for the public host or loopback names, studio for a studio runtime host, otherwise nothing is served.
- [deploy/console-tls-proxy.ts:REALTIME_SOCKET] Realtime WebSocket path pattern `/^\/[a-z][a-z0-9_]{1,30}\/realtime\/v1\/websocket$/` is upgraded and bridged to the upstream ws endpoint.
- [deploy/console-tls-proxy.ts:forwardWithRetry] fetch wrapper that retries only refused upstream connections under the window and waiting cap, and reports the retry count.
- [deploy/console-tls-proxy.ts:readBoundedBody] readBoundedBody(request, limit) buffers bodies up to 1 MiB whole, streams larger ones and flags refusal past the cap.
- [deploy/console-tls-proxy.ts:resolveUpstream] resolveUpstream(declared) trims the --upstream value or reads url from .lab/upstream/server.json, failing when the file or url is absent.
- [deploy/console-tls-proxy.ts:assertPrivate] assertPrivate refuses a TLS key readable by group or others; assertRegular requires the certificate to be a regular file.
- [deploy/console-tls-proxy.ts:assertLoopbackUpstream] Refuses any upstream that is not plain http to 127.0.0.1, localhost or [::1].
- [deploy/console-tls-proxy.ts:securityHeaders] Returns strict-transport-security max-age 31536000 includeSubDomains, x-content-type-options nosniff, referrer-policy no-referrer, x-forwarded-proto https and the public host as x-forwarded-host.
- [deploy/console-tls-proxy.ts:stop] SIGINT and SIGTERM stop both servers and exit 0.
- [deploy/console-tls-proxy.ts:refused] refused(error) is the exported retry decision: true only when the thrown error carries the code ConnectionRefused (Bun 1.3.14) or ECONNREFUSED (Bun 1.4.5 and 1.5.0); the module binds no port and parses no argument when imported, because the program body runs under import.meta.main.

### Server acceptance

- [deploy/server-acceptance.sh:--rehearse] Flag enabling the full rehearsal; without it the script runs host admission, prerequisites and preflight only, then exits 0.
- [deploy/server-acceptance.sh:--skip-install] Flag forwarded as --skip-install to lab/deployment_rehearsal.py.
- [deploy/server-acceptance.sh:--install-unit] Flag installing sbarbase.service via lab/install_server.py --apply; requires root, uses --defer-start on an inactive unit or --timeout otherwise.
- [deploy/server-acceptance.sh:--first-project] Flag running bun lab/first-project-check.ts against the running supervised installation; requires --bootstrap-file, an active unit and console answers.
- [deploy/server-acceptance.sh:--bootstrap-file] Flag taking the operator bootstrap JSON path; it must exist and be mode 600, its contents are never printed, and it is passed to the rehearsal and first-project check.
- [deploy/server-acceptance.sh:--service-user] Flag naming the account that owns the installation; defaults to the checkout owner from stat -c %U of the repository root.
- [deploy/server-acceptance.sh:--home] Flag taking the service home path, forwarded to lab/install_server.py supervise arguments.
- [deploy/server-acceptance.sh:--bun-dir] Flag taking a directory holding bun; it is prepended to PATH and exported for every step and forwarded to the unit arguments; it must contain an executable bun.
- [deploy/server-acceptance.sh:--docker-host] Flag taking a Docker endpoint exported as DOCKER_HOST; it must be a single token with no whitespace.
- [deploy/server-acceptance.sh:--console-timeout] Flag taking the loopback console wait in seconds; must be a positive whole number, default 300.
- [deploy/server-acceptance.sh:--python] Flag taking the interpreter path, default /usr/bin/python3; the interpreter must be Python 3.12 or newer.
- [deploy/server-acceptance.sh:--help] Flag printing lines 2-33 of the script itself via sed and exiting 0.
- [deploy/server-acceptance.sh:run_as_installation] Runs a command as SERVICE_USER via sudo -u -H env when invoked as root, directly otherwise; forwards PATH, DOCKER_HOST and the three SBARBASE_DOCKER variables; fails if the account does not exist.
- [deploy/server-acceptance.sh:console_answers] Waits for the console over loopback by running python lab/install_server.py wait-console --timeout CONSOLE_WAIT as the installation account.
- [deploy/server-acceptance.sh:unit_control] systemctl wrapper: direct call when root, sudo -n systemctl otherwise; used for stop, start and is-active on sbarbase.service.
- [deploy/server-acceptance.sh:restore_unit_on_exit] EXIT trap: when STOPPED_UNIT is 1 it starts sbarbase.service and requires the unit active plus console answers within CONSOLE_WAIT, printing FAIL otherwise.
- [deploy/server-acceptance.sh:unit_state] Prints the systemctl is-active word for sbarbase.service verbatim, discarding stderr and the exit status; it must not append anything of its own.
- [deploy/server-acceptance.sh:fail] Private helper every refusal routes through: prints FAIL plus the message to stderr and exits 1.
- [deploy/server-acceptance.sh:sbarbase.service] Systemd unit name this script installs, stops, starts and observes; it is installed enabled but deferred, or installed active with a verified console.

### Systemd unit and helpers

- [deploy/sbarbase.service:ExecStart] ExecStart runs /usr/bin/python3 lab/dev.py as the long-running supervisor, Type=simple, User and Group sbarbase, WorkingDirectory /opt/sbarbase.
- [deploy/sbarbase.service:ExecStartPre] Four ordered start steps: host-preflight.sh --runtime, the upgrade guard (.lab/upgrades/guard.py, else lab/upgrade_guard.py), lab/leftover_runtime.py when present, lab/install_server.py check.
- [deploy/sbarbase.service:Environment] Sets HOME=/home/sbarbase, a PATH including /home/sbarbase/.bun/bin, and SBARBASE_GUARDED=1 telling lab/dev.py the upgrade guard already ran.
- [deploy/sbarbase.service:Unit] Requires=docker.service; After=docker.service and network-online.target; Wants=network-online.target; installed WantedBy=multi-user.target.
- [deploy/sbarbase.service:Restart] Restart=on-failure after 10 s, RestartForceExitStatus=42, StartLimitIntervalSec=0.
- [deploy/functions-egress.sh:plan] Documented subcommands: plan, verify-plan and apply with --output FILE for the nft ruleset path.

### Operator command, tunnel and Hyperdrive

- [deploy/sbarbase:top level] The sbarbase operator command launcher, run from the installation directory: finds bun, changes to the repository root and execs `bun lab/sbarbase.ts` with the caller's arguments; meant to be run as the service account and linkable onto PATH.
- [deploy/db-tunnel:top level] Opens an SSH tunnel from the operator's own computer to a server's database listener: `db-tunnel [user@]server [local-port] [server-port]`, both ports 6543 by default, forwarding 127.0.0.1:<local-port> to the server's 127.0.0.1:<server-port>; reconnects when the link drops and stops with Ctrl+C; installs nothing on the server.
- [deploy/hyperdrive:usage] Creates a Cloudflare Hyperdrive for one environment from the operator's computer: `hyperdrive you@server <environment> <name> --tunnel-id ID`, or --service-id to reuse a Workers VPC service, with --save-url FILE and --remote-cmd CMD; prints the usage (lines 2 to 13 of the script) and exits 2 on a wrong call.
- [deploy/release-signers:top level] Allowed signers file read by lab/release_channel.py through `git verify-tag` with gpg.format=ssh: one `<principal> namespaces="git" ssh-ed25519 ...` line per key allowed to sign releases; with no key line every release is refused as unsigned.

### Children

- [container](./container/EGM.md): Container entrypoint start.sh: validates SBARBASE_ROOT, runs the upgrade guard, installs dependencies and pinned images, then execs lab/dev.py as the foreground supervisor.
- [uptime-worker](./uptime-worker/EGM.md): Cloudflare Worker checking the installation's public health route on a cron schedule; two failed checks send one Telegram alert, recovery sends one message, state lives in a KV namespace.
- [verify](./verify/EGM.md): Portable source verification harness: builds pinned Docker images with the public source baked in and runs Python probes in constrained containers, writing per-run evidence and admitting only pinned immutable images.

Subdirectories without code, linked only:

- [capabilities](./capabilities/README.md): the capability registry contract: registry.json and registry.schema.json, evidence.schema.json and the README that names the validation commands; data only, validated by deploy/verify/capability_registry.py and guarded by lab/test_registry_bindings.py.
- [agent-skill](./agent-skill/sbarbase/SKILL.md): the sbarbase agent skill, instructions for deploying or connecting an app to a self-hosted server; a skill file only.

## Invariants

- [deploy/check_plan.py:check] Every planning document must end with a newline, contain no en or em dash, and carry no trailing whitespace on any line.
- [deploy/sbarbase:top level] Runs under set -eu; bun is looked for in order in SBARBASE_BUN, PATH, ~/.bun/bin/bun under HOME or the account's home, then the PATH of the installed /etc/systemd/system/sbarbase.service; when none is found it prints one line to stderr and exits 1 without running anything.
- [deploy/db-tunnel:top level] Takes one to three arguments; any other count prints the usage to stderr and exits 2, and a port that is not numeric prints 'db-tunnel: ports are numbers' to stderr and exits 2.
- [deploy/hyperdrive:top level] Needs --tunnel-id or --service-id, else a one-line error and exit 2 (any other wrong call prints the usage and exits 2); exits 3 when --save-url names a file that already holds DATABASE_URL and nothing was changed, 4 when the server's answer is not the environment's developer login, 5 when the VPC service was not created, 6 when the Hyperdrive create fails, 7 when its id cannot be read.
- [deploy/hyperdrive:top level] The run replaces the environment's developer password and the old one stops working; the new password is written to a remote file that is shredded after one read, never printed, and filtered out of any wrangler error output; it reaches Cloudflare alone unless --save-url also appends the connection string, password included, to a local file created 0600.
- [deploy/check_plan.py:check] Relative markdown link targets must stay inside the repository root and exist; absolute URLs and pure fragments are skipped.
- [deploy/check_plan.py:check] The portability plan must contain sections '## 1.' through '## 11.'; the plans README index must list both plan documents.
- [deploy/check_plan.py:check] The gauntlet ledger needs schema 1 and exactly the slice ids G0 through G12, unique; statuses are unproven, in-progress, passed or failed.
- [deploy/verify/capability_registry.py:load_registry] deploy/capabilities/registry.json must carry the release version package.json declares (0.13.12 at this revision) and exactly the REQUIRED_BINDINGS inventory, each binding recording the sha256 of its file; one stale digest refuses every registry load and every proof.
- [lab/test_registry_bindings.py:stale_bindings] The guard hashes every bound file without Docker and fails once, naming each stale or missing binding with the recorded and actual digest and the refresh command.
- [deploy/check_plan.py:check] Non-passed slices need a next action; passed slices need evidence and valid coverage proof from capability_registry.coverage; a complete ledger allows no unpassed slice.
- [deploy/check_plan.py:check] Source record needs schema 1, a 40 hex commit, a non-empty files list, each with 64 hex sha256 and a URL containing the full commit.
- [deploy/ci-artifacts.py:prepare] Root and directory must be absolute; the directory is created with exactly mode 0o700 or prepare refuses.
- [deploy/ci-artifacts.py:read_report] Reports open with O_NOFOLLOW and must be regular files of at most 65536 bytes; reading more than LIMIT refuses.
- [deploy/ci-artifacts.py:report_state] checks schema: non-empty list of at most 1000 checks, count equals its length, and passed requires every check ok or passed true.
- [deploy/ci-artifacts.py:report_state] console-build: passed equals no problems plus build exit 0 or absent. supervisor-unit: passed requires verify passed, applied true and running_as_root true.
- [deploy/ci-artifacts.py:collect] A report missing or unchanged from baseline under a successful step is an error; unreadable or invalid evidence under a successful step likewise.
- [deploy/ci-artifacts.py:collect] empty-host contract: on success both acceptance copies must be included with identical observed sha256, else acceptance_copy_mismatch.
- [deploy/ci-artifacts.py:collect] docker-install-checks.json is always excluded as checked-in history, never a current probe output.
- [deploy/ci-artifacts.py:collect] Staging files are created exclusively and the reports directory is published by a single rename; packaging_valid is false when any error exists.
- [deploy/ci-docker.sh:ci_compose] Only ps, logs and exec pass ci_compose; every other docker compose subcommand returns 2.
- [deploy/ci-docker.sh:ci_offsite_cleanup] Docker stop uses --time -1 so it never escalates to SIGKILL; a stalled stop stays negative.
- [deploy/ci-docker.sh:ci_offsite_cleanup] The cleanup gives itself a fresh deadline of 120000 ms (SBARBASE_CI_CLEANUP_DEADLINE, read from python time.monotonic) instead of reusing the run's remaining budget.
- [deploy/ci-docker.sh:ci_offsite_cleanup] The image record must be a regular non-symlink file holding sha256 plus 64 hex; container ids must be 64 hex; inspect marks must match before and after stop.
- [deploy/ci-docker.sh:ci_offsite_start] Offsite containers are capped at 512 MiB memory and swap, 0.5 CPUs, 128 pids, and publish only on 127.0.0.1:9100.
- [deploy/compose.sh:scalar] All declared environment values are opaque scalars: any control byte refuses the deployment.
- [deploy/compose.sh:upgrade] The upgrade release tag must be one line matching vN.N.N with an optional prerelease suffix.
- [deploy/compose.sh:check] compose.yaml must exist in the checkout and SBARBASE_ROOT must resolve to it; preflight runs for every command except ps, logs and down; check exits 0 after admission only.
- [deploy/compose.sh:refuse] Docker endpoint overrides (DOCKER_CONTEXT, DOCKER_TLS, DOCKER_TLS_VERIFY, DOCKER_CERT_PATH, DOCKER_API_VERSION) and Compose overrides (COMPOSE_FILE, COMPOSE_PROFILES, COMPOSE_ENV_FILES, COMPOSE_DISABLE_ENV_FILE) must be empty.
- [deploy/compose.sh:socket] The declared socket must resolve to a Unix socket; DOCKER_HOST, when set, must be unix:// pointing at the same socket.
- [deploy/compose.sh:project] The project name must match ^[a-z0-9][a-z0-9_-]*$ (a lowercase letter or digit first, then letters, digits, underscore or hyphen; the refusal hint says lowercase) and agree with COMPOSE_PROJECT_NAME when both are set.
- [deploy/compose.sh:exec] Only declared interpolation inputs cross into Compose through env -i; no .env is sourced and --env-file /dev/null is pinned.
- [deploy/console-tls-proxy.ts:classify] Only the public host, 127.0.0.1, localhost and studio runtime hosts are served; any other Host gets 421 with no-store on both listeners.
- [deploy/console-tls-proxy.ts:VALID_HOST] A host used in a Location header or forwarded upstream must match the strict pattern: no whitespace, slashes or scheme, digits only in the port.
- [deploy/console-tls-proxy.ts:parseArguments] Ports must be integers 0 to 65535, max-body a positive integer, retry window an integer 0 to 60000 ms (default 15000, 0 disables retries).
- [deploy/console-tls-proxy.ts:assertLoopbackUpstream] When an upstream is configured it must be plain http on 127.0.0.1, localhost or [::1], whatever its source, so this proxy forwards only to a loopback address.
- [deploy/console-tls-proxy.ts:readBoundedBody] A Content-Length above maxBody is refused before reading; a body passing the cap mid-stream gets 413 with the stream cancelled; only the first MiB buffers whole, so large uploads are never sent twice.
- [deploy/console-tls-proxy.ts:forwardWithRetry] Only a refused connect is retried, recognised by the error code ConnectionRefused or ECONNREFUSED; resets are never retried; streamed bodies, a departed client, a passed deadline or 256 waiting requests stop retrying.
- [deploy/console-tls-proxy.ts:open] WebSocket upstream retry needs a refused connect: a ConnectionRefused or ECONNREFUSED error recorded on the upstream socket's error event (ECONNREFUSED on Bun 1.4.5), or close code 1006 with reason 'Failed to connect' (Bun 1.3.14); at most 64 sockets wait, others close 1011 immediately; backoff is 100 ms doubling to 1 s.
- [deploy/console-tls-proxy.ts:open] A Realtime message above SOCKET_MESSAGE_MAX (4 MiB) never reaches the upstream: Bun drops the socket itself, without a close frame on Bun 1.3.14 (the client sees 1006) and with the standard's 1009 frame on Bun 1.4.5.
- [deploy/console-tls-proxy.ts:message] Messages queued while the upstream connects are capped at 64 messages or 1 MiB total, else the client gets 1013; close codes normalize to 1000, 3000 to 4999, or 1011.
- [deploy/console-tls-proxy.ts:STRIP_HEADERS] Host, hop-by-hop, framing and client forwarding headers are stripped; the proxy sets x-forwarded-proto and x-forwarded-host itself, so a spoofed header never reaches the console.
- [deploy/console-tls-proxy.ts:fetch] Upstream content-length and transfer-encoding are deleted from responses because bodies are re-framed; decompress stays false so bytes and content-encoding stay together.
- [deploy/console-tls-proxy.ts:fetch] Log lines carry method, path, status and retry count only; bodies, query strings, cookies and authorization headers are never logged.
- [deploy/host-preflight.sh:refuse] Admission is read-only: configured host paths must already exist and are never created.
- [deploy/host-preflight.sh:refuse] Profile must be empty or local-v1; SBARBASE_CONTAINER empty or 1; Docker context, TLS and API overrides must be unset; host mode also requires Compose overrides unset.
- [deploy/host-preflight.sh:refuse] Host and daemon must be Linux x86_64 and not Docker Desktop; host mode requires the daemon node name to equal uname -n, refusing remote daemons.
- [deploy/host-preflight.sh:format] The info record must be exactly 20 lines ending in the sentinel with no control characters in text fields; the daemon identity must be one line matching ^[a-zA-Z0-9][a-zA-Z0-9:_-]*$ and is refused as missing or invalid otherwise.
- [deploy/host-preflight.sh:refuse] The declared data root must be an existing directory equal to the daemon's reported root; the endpoint must be a Unix socket and DOCKER_HOST must select the same socket.
- [deploy/host-preflight.sh:refuse] The daemon must expose cgroup v2 with cpu, memory, pids and io controllers present, driver systemd or cgroupfs, and all six resource limit features true.
- [deploy/host-preflight.sh:refuse] Storage driver must be overlay2, overlayfs, btrfs, zfs or vfs, else admission is unproven; security options allow only apparmor, builtin seccomp and cgroupns without duplicates.
- [deploy/host-preflight.sh:refuse] Data root filesystem must be ext4 or btrfs; xfs needs d_type true under overlay2; tmpfs, ramfs, overlay, nfs, cifs and similar transient or remote mounts are refused.
- [deploy/host-preflight.sh:refuse] The data root mount must be writable on the host; in runtime controller mode it must be read only and the endpoint pins to /var/run/docker.sock.
- [deploy/host-preflight.sh:refuse] The data root must resolve to one unambiguous whole block device through sysfs, by source path or MAJ:MIN numbers.
- [deploy/host-preflight.sh:refuse] The default OCI runtime must be runc, Docker Engine at least 25, and host mode requires Compose at least 2.20.
- [deploy/host-preflight.sh:refuse] Host mode: ports numeric, distinct, 1 to 65535; database bind plain IPv4; public and release URLs http or https without credentials or query; backup hour 0 to 23, keep 1 to 3650; upload limit 1 to 5120 MiB.
- [deploy/sbarbase.service:StartLimitIntervalSec] Zero start limit and RestartForceExitStatus=42: never stop restarting, so dev.py's RESTART_FOR_UPGRADE exit and a failed upgrade moving back stay possible.
- [deploy/sbarbase.service:ExecStartPre] Read-only host admission precedes every lock, upgrade or runtime cleanup effect; the guard counts starts and moves the checkout back when the earlier version keeps failing.
- [deploy/sbarbase.service:TimeoutStartSec] TimeoutStartSec=600 leaves room for the guard's bun install; TimeoutStopSec=150 covers dev.py's 90 second stop budget; KillMode=mixed.
- [deploy/sbarbase.service:ProtectSystem] NoNewPrivileges=yes, PrivateTmp=yes, ProtectSystem=full with ReadWritePaths=/opt/sbarbase only; SupplementaryGroups=docker for socket access.
- [deploy/functions-egress.sh:plan] The wrapper never changes a firewall; it only prints rules or writes a file.
- [deploy/server-acceptance.sh:--console-timeout] Rejected unless it is a positive whole number of seconds; empty, non-digit or 0 values fail.
- [deploy/server-acceptance.sh:--bun-dir] Fails unless the directory holds an executable bun; missing bun under sudo gets a hint naming --bun-dir because sudo replaces PATH.
- [deploy/server-acceptance.sh:--docker-host] Fails if the endpoint contains any whitespace; it must be a single endpoint.
- [deploy/server-acceptance.sh:--bootstrap-file] The file must exist and be exactly mode 600; its contents are never printed, only its presence and privacy are reported.
- [deploy/server-acceptance.sh:--python] The interpreter must report version 3.12 or newer; the lab runtime needs PEP 701 f-strings.
- [deploy/server-acceptance.sh:docker-info] `docker info --format '{{.Name}} {{.OSType}}'` must answer in the prerequisites step, before the preflight and rehearsal steps proceed (its failure message names an unavailable daemon or one that is not native Linux); the OSType is printed on the ok line.
- [deploy/server-acceptance.sh:prerequisites] lab/install_server.py and deploy/sbarbase.service must exist: the script only runs from the sbarbase checkout root.
- [deploy/server-acceptance.sh:--install-unit] Requires uid 0; a non-root run is refused with a directive to run the whole script under sudo.
- [deploy/server-acceptance.sh:host-preflight] deploy/host-preflight.sh --runtime must pass before prerequisites or any rehearsal effect; admission is read-only at this stage.
- [deploy/server-acceptance.sh:SBARBASE_DOCKER_SOCKET] The socket (default /var/run/docker.sock) must resolve via readlink -e; DOCKER_HOST is then forced to unix:// of that canonical socket so context cannot override admission.
- [deploy/server-acceptance.sh:run_as_installation] Every step touching the installation runs as the owning account because the state refuses a uid that does not match its files (HBA ownership inode mismatch); root is used only for unit steps.
- [deploy/server-acceptance.sh:console_answers] A unit start is only treated as done after the console answers over loopback, bounded by CONSOLE_WAIT seconds.
- [deploy/server-acceptance.sh:--install-unit] When the unit is not active, it is installed with --apply --defer-start and enabled but not started until after the rehearsal, so it cannot fail-restart on an empty host.
- [deploy/server-acceptance.sh:release-step] The rehearsal refuses a live installation: an active or activating unit is stopped and must reach inactive within 120 one-second polls, otherwise the run fails.
- [deploy/server-acceptance.sh:restore_unit_on_exit] The unit is restored on any exit via the trap; after the explicit mid-script restore STOPPED_UNIT is zeroed so the trap never starts it a second time.
- [deploy/server-acceptance.sh:deployment_rehearsal] Rehearsal always runs with --attempts 3 --require-unit and writes docs/evidence/server-acceptance-rehearsal.json; success requires that evidence file to exist. The script's header comment still names deployment-rehearsal.json; the code writes the server-acceptance file.
- [deploy/server-acceptance.sh:evidence-summary] The summary exits non-zero when the rehearsal record's passed field is false, failing the script even if the child exited zero.
- [deploy/server-acceptance.sh:--first-project] Requires --bootstrap-file, an active sbarbase.service and console answers before running the check.
- [deploy/server-acceptance.sh:fail] Every failing step stops the run and exits non-zero, enforced by set -euo pipefail plus explicit fail calls on each child.
- [deploy/server-acceptance.sh:unit_control] A non-root run may only control the unit through sudo -n, which fails rather than prompting.
- [deploy/server-acceptance.sh:unit_state] systemctl is-active exits non-zero for a stopped unit, so the wrapper swallows the status and prints only systemctl's own word.

## Side Effects

- [deploy/check_plan.py:check] Reads the six planning documents, docs/engineering/gauntlet-ledger.json and docs/engineering/benchmarks/supabase-v0.8.2.source.json from disk.
- [deploy/sbarbase:top level] Reads the installed unit's Environment=PATH line with sed only when bun was not found in SBARBASE_BUN, PATH or the account's ~/.bun/bin; then execs bun, replacing the shell.
- [deploy/db-tunnel:top level] Runs `ssh -N -L 127.0.0.1:<local-port>:127.0.0.1:<server-port>` with ExitOnForwardFailure=yes, ServerAliveInterval=30 and ServerAliveCountMax=3 in a loop that sleeps 3 seconds between attempts; progress lines go to stderr.
- [deploy/hyperdrive:top level] Over ssh runs `sbarbase database-external <environment> on` and `sbarbase database-password <environment> --output <remote file>`, reads and shreds that file, then runs wrangler (WRANGLER, default `bunx wrangler`) to create a Workers VPC service (tcp, port 6545, postgresql, 127.0.0.1, certificate verification disabled) unless --service-id is given, and a Hyperdrive with caching disabled and an origin connection limit of 8; --save-url appends DATABASE_URL=<connection string> to the file under umask 077, and the Hyperdrive id and the Worker config snippet are printed.
- [deploy/check_plan.py:_spec] Loads deploy/verify/capability_registry.py by file path and executes its module top level at import.
- [deploy/check_plan.py:main] Writes its findings to stdout only; the checkout is not modified.
- [deploy/ci-artifacts.py:prepare] Creates the evidence and staging directories with mode 0o700, writes baseline.json with workflow run, attempt, head, contract and sha256 map, and copies itself to collector.py.
- [deploy/ci-artifacts.py:collect] Reads docs/evidence reports, hashes them, writes changed reports and run-manifest.json into staging, then renames staging to reports.
- [deploy/ci-artifacts.py:main] Reads the CI_EVIDENCE_STEP_OUTCOMES environment variable as JSON for collect; exits nonzero when a successful step lacks valid changed evidence.
- [deploy/ci-docker.sh:ci_offsite_start] Pulls, creates and starts a Docker container over unix:///run/docker.sock via sudo, from quay.io/minio/minio:latest or adobe/s3mock:latest.
- [deploy/ci-docker.sh:ci_offsite_start] Writes RUNNER_TEMP image record files under umask 077 with noclobber; the minio container receives MINIO_ROOT_USER and MINIO_ROOT_PASSWORD from OFFSITE_KEY_ID and OFFSITE_SECRET.
- [deploy/ci-docker.sh:ci_offsite_cleanup] Inspects, stops and removes the offsite container via sudo docker, verifying against the RUNNER_TEMP record.
- [deploy/ci-docker.sh:ci_cleanup_call] Spawns python3 one-liners under timeout to compute monotonic cleanup deadlines.
- [deploy/ci-docker.sh:ci_admit] Executes deploy/host-preflight.sh and deploy/compose.sh under the sanitized ci_env environment.
- [deploy/compose.sh:exec] Ends by exec'ing docker compose against the resolved socket with the checkout as project directory, pinned project name, --env-file /dev/null and compose.yaml; up builds and starts detached.
- [deploy/compose.sh:check] Runs deploy/host-preflight.sh before check, up, build, pull, start, restart, bootstrap, smoke and upgrade.
- [deploy/compose.sh:bootstrap] bootstrap, smoke and upgrade exec into the sbarbase container running lab/bootstrap.py, lab/install_server.py smoke or lab/upgrade.py start with the release tag.
- [deploy/compose.sh:command] The environment handed to Compose is rebuilt with env -i from declared inputs only (no .env is sourced or loaded); unset values fall back to SBARBASE_CONSOLE_PORT 8790, SBARBASE_DATABASE_PORT 6543, SBARBASE_DATABASE_BIND 127.0.0.1, SBARBASE_BACKUP_HOUR 3, SBARBASE_BACKUP_KEEP 7 and SBARBASE_UPLOAD_LIMIT_MB 50, and the other SBARBASE_* inputs fall back to empty.
- [deploy/console-tls-proxy.ts:secure] Listens with TLS on 127.0.0.1:httpsPort and plain HTTP on 127.0.0.1:httpPort, loading the certificate and key files.
- [deploy/console-tls-proxy.ts:fetch] Proxies requests by fetch to the loopback upstream, or ws:// for realtime sockets; logs one line per request plus MISDIRECTED, REDIRECT and WEBSOCKET lines.
- [deploy/console-tls-proxy.ts:resolveUpstream] Reads .lab/upstream/server.json when --upstream is absent.
- [deploy/console-tls-proxy.ts:parseArguments] Reads environment SBARBASE_UPLOAD_LIMIT_MB and SBARBASE_PROXY_RETRY_MS, and the studio hosts setting through proxyStudioHosts.
- [deploy/console-tls-proxy.ts:open] Applies server.timeout of retry window plus 15 s to requests waiting on the upstream and setTimeout backoff to websocket retries.
- [deploy/console-tls-proxy.ts:stop] SIGINT and SIGTERM handlers stop both servers and exit the process.
- [deploy/host-preflight.sh:probe] Queries the Docker daemon over the declared Unix socket: info with a 15 s timeout always, compose version in host mode.
- [deploy/host-preflight.sh:refuse] Reads host state: uname, findmnt on the data root, stat and readlink on socket, paths and sysfs block entries, and /sys/fs/cgroup/cgroup.controllers.
- [deploy/host-preflight.sh:refuse] Reads the declared environment variables; writes refusal lines to stderr and the pass line to stdout, warning ambiguous mount device numbers to stderr.
- [deploy/sbarbase.service:ExecStartPre] At start spawns host-preflight --runtime, the upgrade guard, leftover_runtime cleanup and install_server check, then dev.py as supervisor; the guard may run bun install on the rollback path.
- [deploy/functions-egress.sh:exec] Executes /usr/bin/python3 lab/functions_egress.py with all arguments, replacing the shell process.
- [deploy/server-acceptance.sh:top level] Executes sh deploy/host-preflight.sh --runtime as the first admission step.
- [deploy/server-acceptance.sh:preflight] Runs python lab/install_server.py check as the installation account for the read-only preflight.
- [deploy/server-acceptance.sh:console_answers] Repeatedly runs python lab/install_server.py wait-console --timeout N as the installation account, polling the console over loopback.
- [deploy/server-acceptance.sh:--install-unit] Runs python lab/install_server.py supervise with --apply --defer-start or --apply --timeout, installing and enabling the sbarbase.service systemd unit; without the flag it only renders and verifies the unit.
- [deploy/server-acceptance.sh:console-build] Runs bun install --frozen-lockfile when node_modules is absent, contacting the package registry.
- [deploy/server-acceptance.sh:console-build] Runs python lab/console_build_check.py, or --verify-only when .lab/ui/index.html already exists; failure evidence is docs/evidence/console-build.json.
- [deploy/server-acceptance.sh:console-serve] Runs bun lab/console-serve-check.ts; on failure it reports docs/evidence/console-serve.json when present.
- [deploy/server-acceptance.sh:tls-check] Runs python lab/tls_termination_check.py; on failure it reports docs/evidence/tls-termination.json when present.
- [deploy/server-acceptance.sh:rehearsal] Runs python lab/deployment_rehearsal.py with --attempts 3 --require-unit --evidence docs/evidence/server-acceptance-rehearsal.json plus optional --bootstrap-file and --skip-install, as the installation account.
- [deploy/server-acceptance.sh:--first-project] Runs bun lab/first-project-check.ts BOOTSTRAP --evidence docs/evidence/first-project-check.json against the running installation.
- [deploy/server-acceptance.sh:unit_control] Stops and starts sbarbase.service via systemctl (direct as root, sudo -n otherwise); stopping waits up to 120 one-second polls for inactive.
- [deploy/server-acceptance.sh:evidence] Copies docs/evidence/server-acceptance-rehearsal.json to docs/evidence/server-acceptance-latest.json via cp run as the installation account.
- [deploy/server-acceptance.sh:evidence-summary] Reads docs/evidence/server-acceptance-rehearsal.json and docs/evidence/supervisor-unit.json with inline python here-docs; prints pass state, host versions, pin digests truncated to 19 characters, and install_commands when the unit is not applied.
- [deploy/server-acceptance.sh:prerequisites] Queries the Docker daemon with docker info for name and OSType through the declared socket, and prints docker, bun, git and python versions.
- [deploy/server-acceptance.sh:environment] Exports PATH with BUN_DIR prepended, DOCKER_HOST as unix:// of the canonical socket, and SBARBASE_DOCKER_SOCKET; forwards PATH, DOCKER_HOST and SBARBASE_DOCKER_PROFILE, SBARBASE_DOCKER_SOCKET, SBARBASE_DOCKER_DATA_ROOT into the installation account via sudo -u env.
- [deploy/server-acceptance.sh:run_as_installation] Spawns commands as SERVICE_USER through sudo -u with -H, including a check that the account exists via id -u.
- [deploy/server-acceptance.sh:top level] Reads the environment: SBARBASE_DOCKER_SOCKET and SBARBASE_DOCKER_DATA_ROOT declared by the operator, SUDO_USER for the bun hint, and DOCKER_HOST which is overwritten.
- [deploy/server-acceptance.sh:top level] stat reads the repository root owner and the bootstrap file mode; readlink -e canonicalizes the Docker socket path.
- [deploy/server-acceptance.sh:--help] Prints lines 2-33 of the script itself to stdout via sed.
- [deploy/server-acceptance.sh:trap] Installs restore_unit_on_exit as an EXIT trap that may start sbarbase.service and wait for its console.

## Verification

- Run: `bun test`
