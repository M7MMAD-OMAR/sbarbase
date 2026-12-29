# Docker engine inventory — sbarbase (phase 1 input, Podman migration)

Written 2026-12-29, read-only inventory of branch `main` at /home/sbarah/R/Projects/P/sbarbase.
Scope: `src/`, `lab/`, `deploy/` (host-preflight.sh, compose.sh, container/start.sh, sbarbase.service,
ci-docker.sh, server-acceptance.sh, functions-egress.sh, verify/), `scripts/`. `docs/evidence/**` source
snapshots (e.g. `docs/evidence/storage-protocol-source-2026-10-06/source-red-v1/lab/durable_runtime.py`)
are historical copies and are excluded from the tables. `scripts/` holds no docker call at all
(verified: `grep -rn docker scripts/` — only release/hooks scripts, zero hits).
The controller image copies the real CLI: Dockerfile:9 `COPY --from=docker:29-cli@sha256:b1805116…/usr/local/bin/docker /usr/local/bin/docker`;
`deploy/verify/Dockerfile.identity:3`, `Dockerfile.profile:4`, `Dockerfile.reference:4` copy the same pinned `docker:29-cli`.
Endpoint transport is the Unix socket via `DOCKER_HOST`: compose.yaml:30 (`DOCKER_HOST: unix:///var/run/docker.sock`),
compose.yaml:68-72 (socket bind mount), lab/docker_profile.py:13 (`CONTROLLER_ENDPOINT`), and `docker --host unix://$socket` in
deploy/compose.sh:101 and deploy/ci-docker.sh:23,32,43.

Helper map used by section 1 ("helper" column):
- `docker_command()` — lab/docker_profile.py:163-166, returns `['docker','--host',endpoint,*args]`; used by lab/run.py:31,
  lab/install_server.py:51, lab/host_watch.py:62, lab/build_cache.py:29, lab/resource_admission.py:42.
- `lab.docker()` — lab/run.py:27-38 (`def docker(*args, data=None, check=True, timeout=None)`), the canonical lab wrapper.
- `lab.docker(..., timeout=N)` — lab/durable_probe.py:36-37 wraps with per-call timeouts.
- `native(argv)` / `native(args)` / `call([...])` — deploy/verify harness doubles (definitions listed in section 4).
- "inline" = built as a literal argv list and passed to `subprocess.run`/`Bun.spawn`/`sudo docker` directly.

---

## 1. CLI invocations

Every distinct (verb, flag set) built by the code. "helper" names the wrapper the argv goes through.

### run / create (container creation)

| # | Verb and flags | Helper | Where |
|---|---|---|---|
| 1 | `run -d --pull=never --name N --label io.sbarbase.owner=… --label io.sbarbase.tier=… --network NET --label io.sbarbase.spec=… [--stop-timeout S (db only)] --memory M --memory-swap M --cpus C --pids-limit P --cpu-shares S --blkio-weight W --device-read-bps/--device-write-bps/--device-read-iops/--device-write-iops DEV:VAL [--user uid:gid --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=32m --tmpfs /deno-dir:…,size=32m,mode=0700,uid=…,gid=…] --log-opt max-size=5m --log-opt max-file=2 --env-file F -v VOL:DEST -v SRC:DEST:RO IMAGE [command]` | `lab.docker` (lab/run.py) | lab/durable_runtime.py:961-974 (flags built inline in `Runtime.launch`); hardening flags from lab/resource_policy.py:139-150; io flags lab/resource_policy.py:391-406 |
| 2 | `create --pull=never --name N --label owner --label tier --network NET [--ip ADDR] --memory M --memory-swap M --cpus C --pids-limit P --cpu-shares S --blkio-weight W --device-*-bps/iops --log-opt x2 [--health-cmd … --health-interval 30s --health-timeout 10s --health-retries 3] --env-file F IMAGE` | `lab.docker` | lab/studio.py:293-299 (`create`), health flags lab/studio.py:275-277; followed by `network connect` (304) and `start` (305) |
| 3 | `run -d --pull never (two args) --name N --label owner --label tier --cpu-shares --blkio-weight --device-*-bps/iops (from resource_policy.labels) --network NET|--network none --memory M --memory-swap M --cpus C --pids-limit P --log-opt x2 --env-file F [-v VOL:/var/lib/postgresql/data] IMAGE [args]` | `lab.docker` / local `docker()` | lab/cluster_rebuild.py:360-364; lab/recovery-restore-db.py:146; lab/recovery-check-services.py:70 |
| 4 | `run --rm --pull never --network none --memory 64m --memory-swap 64m --cpus 0.25 --pids-limit 32 [--label owner] --entrypoint sh -v VOL:/target:ro|-v VOL:/data:ro IMAGE -c SCRIPT` (read-only volume probe) | `lab.docker` / local `docker()` | lab/recovery-restore-db.py:138; lab/hba_migration.py:194-197 |
| 5 | `run -d --rm --pull=never --name N --network NET --label io.sbarbase.owner=… [-e K=V] IMAGE` (disposable check fixtures) | local `docker()` doubles | lab/import_project.py:93; lab/pgmq-check.py:17,109; lab/pgmq-access-check.py:164; lab/developer-login-lock-check.py:71 |
| 6 | `run -d --pull=never --restart=no --cidfile F --name N --label owner [--network none] …` (crash checks that read the cidfile) | local `docker()` | lab/target-hba-check.py:71; lab/hba_adoption_crash_check.py:51; lab/hba-authority-check.py:88 |
| 7 | `run -d --name N --label io.sbarbase.owner=component-lab --network sbarbase-lab --memory M --memory-swap M --cpus C --pids-limit 128 --log-opt x2 --env-file F [extra -v VOL:/var/lib/postgresql/data] IMAGE` (component lab) | `run.py docker()` (inline in `launch`) | lab/run.py:78-84, volume extra at 276-277 |
| 8 | `run --rm --pull=never -i --network none --memory 256m --cpus .5 --label io.sbarbase.owner=backup -v VOL:/data[:ro] --entrypoint sh IMAGE -c SCRIPT` (storage data tool helper) | `backup.run()` inline | lab/backup.py:280-282 |
| 9 | `run -d --pull=never --name N --label owner --network NET --memory 512m --memory-swap 512m --cpus .5 --pids-limit 128 --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,mode=1777,size=64m --env K=V --mount type=volume,source=V,target=/var/lib/postgresql/data --mount type=volume,source=V,target=/etc/postgresql-custom --cap-add CHOWN --cap-add SETUID --cap-add SETGID --cap-add DAC_OVERRIDE --cap-add FOWNER [--env POSTGRES_INITDB_ARGS=…] IMAGE` | `native()` | deploy/verify/native_defaults_inspect.py:334-350 |
| 10 | `create --name N --init --network none --memory 512m --memory-swap 512m --cpus 0.5 --pids-limit 128 --cap-drop ALL --security-opt no-new-privileges --label io.sbarbase.owner=sbarbase-lifecycle-verifier --label io.sbarbase.verifier=RUN --label io.sbarbase.stage=NAME --env … --entrypoint ARGV0 [--user 0 --mount type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock] IMAGE args` | `command([*docker,…])` with `docker=['docker','--host',ENDPOINT]` | deploy/verify/lifecycle_checks.py:108-122 (socket mount at 118), endpoint list at 59 |
| 11 | `create --pull=never --name N --label owner [--network none] [--memory --cpus --pids-limit --security-opt no-new-privileges] IMAGE` (verify fixtures) | `native()` / `self.call([...])` | deploy/verify/native_factory_startup_inspect.py:206,394,719; deploy/verify/native_worker_inspect.py:919; deploy/verify/native_bootstrap_inspect.py:281; deploy/verify/native_config_metadata_inspect.py:159 (adds `--network none --read-only --user 10001:10001 --no-healthcheck`) |
| 12 | `run -d --name N --network NET [--network container:DB] --memory M [-e POSTGRES_PASSWORD=…] [--label LABEL] IMAGE` (mail/auth/distro check fixtures) | local `docker()` / `sh()` | lab/mail-check.py:280-287; lab/auth-names-check.py:99,144,337,421; lab/telegram-oidc-check.py:79,106; lab/distro-check.py:49 and 87 (`--network f'container:{name}'` shares the db netns) |
| 13 | `run -d --pull=never --name N --label owner=recovery-target --label io.sbarbase.cleanup-fixture=PFX --network none --memory 64m --memory-swap 64m --cpus 0.25 --pids-limit 16 --entrypoint sleep IMAGE 120` | `lab.docker` | lab/recovery-cleanup-check.py:26 |
| 14 | `create --name N --label io.sbarbase.ci.owner=PROJECT --memory 512m --memory-swap 512m --cpus .5 --pids-limit 128 -p 127.0.0.1:9100:9000 -e MINIO_ROOT_USER=… -e MINIO_ROOT_PASSWORD=… IMAGE server /data` (offsite peers) | `ci_docker()` (`sudo docker --host unix:///run/docker.sock`) | deploy/ci-docker.sh:82-85 (minio, `-p 127.0.0.1:9100:9000`) and 94-96 (s3mock, no `-e`, port 9090) |
| 15 | `run -d --name N --pull=never --network NET [--memory 128m] --env-file/-e …` (disposable storage backup drill) | `patch.object(backup,'run',…)` harness | lab/disposable-storage-backup-drill.py:108 |

### compose

| # | Verb and flags | Helper | Where |
|---|---|---|---|
| 16 | `docker --host unix://SOCKET compose --project-directory ROOT --project-name P --env-file /dev/null -f ROOT/compose.yaml {up --detach --build \| build \| pull \| start \| restart \| ps \| logs --tail 100 \| down \| exec sbarbase python3 lab/bootstrap.py \| exec -T sbarbase python3 lab/install_server.py smoke \| exec -T sbarbase python3 lab/upgrade.py start --release TAG --allow-class rebuild}` | none — inline `exec env -i …` | deploy/compose.sh:76-88 (subcommand table), 90-102 (final exec) |
| 17 | `docker --host unix:///run/docker.sock compose --project-directory … --project-name … --env-file /dev/null -f … compose.yaml {ps\|logs\|exec}` and `compose exec -T -e SBARBASE_LIVE_AUTH_FILE=…` | `ci_compose()` / `ci_exec()` | deploy/ci-docker.sh:20-26, 27-31 |
| 18 | `docker compose version --short` (admission probe only) | `probe()` | deploy/host-preflight.sh:224 (version floor 2.20 checked at 225-226) |

### exec

| # | Verb and flags | Helper | Where (count if many) |
|---|---|---|---|
| 19 | `exec [-i] DB psql -X [-q|-qAt|-At] -v ON_ERROR_STOP=1 [-1] [-h 127.0.0.1] -U supabase_admin -d DB [SQL via stdin/data]` | `lab.docker` | lab/durable_runtime.py:899 (Runtime.sql), 308; lab/studio.py:175; lab/import_project.py:186; lab/distro-check.py:47,106; lab/target_runtime.py:88,91,94; lab/fresh-worker-sdk.ts:19; lab/durable-check.ts:28; lab/cutover-sdk-check.ts:14; lab/agent-sql-check.ts:24; ~162 `exec` sites in lab/*.py total (90 plain + 72 `-i`) |
| 20 | `exec DB pg_isready [-h 127.0.0.1] [-U postgres]` (readiness) | `lab.docker` | lab/durable_runtime.py:2111; lab/run.py:279; lab/backup.py:244; lab/distro-check.py:56; lab/target_runtime.py:80; lab/cluster_rebuild.py:244; lab/agent-sql-check.ts:35; lab/developer-schema-check.ts:46 |
| 21 | `exec DB sh -c 'cat > "$PGDATA/pg_hba.conf"'` with `data=` on stdin | `run.py docker()` | lab/run.py:292 |
| 22 | `exec admitted_db pg_dump -U supabase_admin -Fc --snapshot=SNAP -d DB [table args]` / `exec -i DB pg_restore -l` | `backup.run()` | lab/backup.py:453,529,562,745 |
| 23 | `exec --user 100:101 db_id /bin/sh -ec SCRIPT` / `exec db_id cat PATH` | `native()` | deploy/verify/native_bootstrap_inspect.py:89,189,234 |
| 24 | `exec cid node -e CODE [action name …]` (fenced-files probes) | `native()` | deploy/verify/fenced_files_inspect.py:59,63; fixture result readers deploy/verify/native_worker_inspect.py:64,158,811 |
| 25 | `exec -i [-e PGPASSWORD=PW] name psql …` (TypeScript checks) | `spawnSync('docker',…)` inline | lab/data-api-check.ts:35,169,185,203,215,226; lab/developer-schema-check.ts:23; lab/agent-sql-check.ts:24 |
| 26 | `exec name sh -c FUNCTIONS_READABLE` with client timeout | `lab.docker(…, timeout=)` | lab/durable_runtime.py:2242 |
| 27 | `exec CONTAINER cat /sys/fs/cgroup/{cpu,io,memory}.pressure` (cgroup pressure inside the container) | `pressure_admission.docker()` | lab/pressure_admission.py:94-96 |

### inspect (objects)

| # | Verb and flags | Helper | Where |
|---|---|---|---|
| 28 | `inspect NAME` (plain JSON array) — the dominant read; ownership checked on the record | `durable_runtime.inspect()` lab/durable_runtime.py:676-691 (fallback listings at 680-683); raw `lab.docker('inspect',…)` at lab/combined_admission.py:94,144,155,162; lab/run.py:95,96,107 | 65+ plain `inspect` sites in lab/*.py |
| 29 | `inspect --format '{{index .Config.Labels "io.sbarbase.owner"}}' NAME` / `'{{.State.Running}}'` / `'{{.State.StartedAt}}'` / `'{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}'` / `'{{json .HostConfig}}'` | `lab.docker` / local doubles | lab/run.py:42; lab/upstream-environments.py:73,164; lab/storage_probe.py:57; lab/distro-check.py:60,95,113,117; lab/install_server.py:300; lab/telegram-oidc-check.py:50; lab/pressure_admission.py:90; lab/pressure-response-check.py:130 |
| 30 | `container inspect [--format '{{.Id}}\|{{.Name}}\|{{index .Config.Labels "io.sbarbase.ci.owner"}}\|{{.Image}}' / CONTAINER_PROJECTION template] CID` | `ci_cleanup_docker()` / `self.call([...])` | deploy/ci-docker.sh:59,63,65,100; deploy/verify/native_startup_guardian.py:275; deploy/verify/native_bootstrap_inspect.py:338; lab/backup.py:179,225,964; deploy/verify/data_tools_inspect.py and fenced_restore_inspect.py argv guards (106-113) |
| 31 | `container ls -aq --no-trunc --filter name=^/NAME$` / `--filter id=CID` (absence proof) | `ci_cleanup_docker()` / guardian | deploy/ci-docker.sh:51,68; deploy/verify/native_startup_guardian.py:278-279,334; deploy/verify/native_worker_inspect.py:290 |
| 32 | `image inspect [--format '{{json .Config.Env}}' \| plain] REFERENCE` — identity proof (Id + RepoDigests) | `lab.docker(check=False)` | lab/durable_runtime.py:904 (Runtime.image), 2278 (`{{json .Config.Env}}`); lab/studio.py:205,218,285; lab/install_server.py:131,414; lab/upgrade.py:489,498; lab/run.py:96; lab/distro-check.py:27; 26 `image inspect` sites in lab/*.py; deploy/verify/image_identity_inspect.py:15-16 helper |
| 33 | `image inspect --format '{{json .RepoDigests}}' REFERENCE` | local `docker()` | lab/notification-check.py:138 |
| 34 | `images --format '{{.ID}}' REFERENCE` (fallback local image id) | local `docker()` | lab/notification-check.py:132 |
| 35 | `network inspect [--format '{{(index .IPAM.Config 0).Gateway}}' / '{{range .IPAM.Config}}{{.Subnet}} {{end}}' / custom template] NET [NETS…]` | `lab.docker` / `Bun.spawn` / `native()` | lab/durable_runtime.py:373; lab/studio.py:105; src control-plane twin lab/scheduler.ts:50-52 (`network ls -q` then inspect subnets); deploy/verify/fixture_subnet.py:147-152 |
| 36 | `volume inspect VOLUME` (labels / existence) | `lab.docker(check=False)` | lab/durable_runtime.py:885 (`inspect('volume',…)`); lab/run.py:271-275; deploy/verify/fenced_files_inspect.py:83,160; identity-run.sh:60; deploy/verify/native_defaults_inspect.py (volume create at 330, inspect later) |
| 37 | `volume ls --format '{{.Name}}'` (absence fallback) | `lab.docker` | lab/durable_runtime.py:681; deploy/verify/lifecycle_checks.py:227,238 |
| 38 | `volume rm VOLUME` | `lab.docker` / `ci_cleanup_docker` / `native()` | deploy/verify/lifecycle_checks.py:237; deploy/verify/fenced_files_inspect.py:163; deploy/verify/identity-run.sh:61 |
| 39 | `network ls [--format '{{.Name}}' / '--format {{.ID}}' / -q / --quiet --no-trunc] [--no-trunc] [--filter label=io.sbarbase.functions \| --filter name=^NAME$ \| --filter label=io.sbarbase.owner=…]` | `lab.docker` / `docker()` / `Bun.spawn` | lab/functions_egress.py:415; lab/on-demand-check.py:148,221; lab/notification-check.py:525,537-539; lab/management-mfa-fixture.py:63,235; lab/durable_runtime.py:682; lab/scheduler.ts:50; deploy/verify/fixture_subnet.py:147 |
| 40 | `network create [--internal] [--label io.sbarbase.owner=…] [--label io.sbarbase.functions=E] [--opt com.docker.network.bridge.enable_icc=false] [--subnet S --gateway G] NAME` | `lab.docker` | lab/durable_runtime.py:614 (outbound, `--opt`), 1047, 2194 (env networks), lab/studio.py:247,258 (`--subnet/--gateway`), lab/run.py:268; deploy/verify/fenced_files_inspect.py:79; lab/functions_egress consumes these networks at 404-419 |
| 41 | `network connect [--alias NAME] NET CONTAINER` / `network disconnect --force NET CONTAINER` | `lab.docker` | connect: lab/durable_runtime.py:640,671,2215; lab/rolling.py:527 (`--alias`, Functions-net canonical alias); disconnect: lab/durable_runtime.py:673,2203,2350 |
| 42 | `network rm NET` | `lab.docker` | lab/durable_runtime.py:619,2351; lab/studio.py:251; lab/run.py (network cleanup), lab/upstream-environments.py:174; deploy/verify/fenced_files_inspect.py:158 |

### lifecycle verbs

| # | Verb and flags | Helper | Where |
|---|---|---|---|
| 43 | `start CID` / `start --attach CID` / `start --attach --interactive CID` | `lab.docker` / `self.call([...])` / `command()` | lab/durable_runtime.py:949; lab/run.py:74; lab/backup.py:242,878; lab/target_runtime.py:77,100; deploy/verify/native_factory_startup_inspect.py:460,737; deploy/verify/native_bootstrap_inspect.py:312; deploy/verify/lifecycle_checks.py:133; deploy/verify/run.sh:45; deploy/verify/runtime-run.sh:39 |
| 44 | `stop NAME…` / `stop -t N …` / `stop --time N CID` / `stop --timeout 5 CID…` | `lab.docker` / `subprocess.run(['docker',…])` / `native()` | lab/durable_runtime.py:940,1000,2710,2723,2726 (`-t STOP_DATABASE_SECONDS`); lab/rolling.py:624,659; lab/backup.py:994; lab/target_runtime.py:62; lab/leftover_runtime uses installation_runtime stop; deploy/verify/lifecycle_checks.py:136,217; deploy/verify/native_bootstrap_inspect.py (`docker stop` guard at 115); deploy/verify/fenced_restore_inspect.py:115; lab/storage_native_authority.py:391 (`stop --timeout 5`) |
| 45 | `restart -t 10 NAME` / `restart -t 60 DB` / `restart --time 10 db_id` | `lab.docker` / `native()` | lab/durable_runtime.py:1861,2152; deploy/verify/native_bootstrap_inspect.py:250 |
| 46 | `rm -f NAME/CID` / `rm CID` / `rm -fv` | `lab.docker` | lab/durable_runtime.py:941,1625,1642,1714,1735,1753,2329,2395,2711; lab/rolling.py:625,655,660,750,759; lab/studio.py:233; deploy/verify runs (`docker rm -f` cleanup) deploy/verify/run.sh:23, identity-run.sh:53-57,65, reference-run.sh:24; 40+ `rm -f` sites in lab/*.py |
| 47 | `rename OLD NEW` (canonical-name swap during replace/rollback) | `lab.docker` | lab/durable_runtime.py:1643,1716,1736; lab/rolling.py:626,661,669,764 |
| 48 | `kill -s SIGUSR1 NAME` (REST drain) / `kill --signal=KILL CID` (guardian) | `lab.docker` / `self.call([...])` | lab/durable_runtime.py:1366; deploy/verify/native_startup_guardian.py:406 |
| 49 | `wait CID` (exit code proof in verify harnesses) | `self.call([...])` | deploy/verify/native_factory_startup_inspect.py:461,758 |
| 50 | `logs --tail 60 NAME` / `logs --timestamps --tail N NAME` / `logs NAME` | local `docker()` / `Bun.spawn` / `native()` | lab/mail-check.py:201; src/control/observe.ts:100; lab/storage_probe.py:59; deploy/verify/native_worker_inspect.py:282 |
| 51 | `docker events` — **not used anywhere** in scoped code (grep over lab/deploy/src found none) | — | — |
| 52 | `stats --no-stream --format '{{.MemUsage}}' NAMES…` / `--no-stream --format '{{.Name}}\t{{.MemUsage}}'` / `--no-stream --no-trunc --format '{{.Name}}\t{{.MemUsage}}'` / `--no-stream --format '{{json .}}' NAMES…` | `lab.docker` / `docker()` / `Bun.spawn` | lab/durable_runtime.py:145; lab/installation_runtime.py:35; lab/service_stats.py:132; lab/soak.py:89; lab/environment-limit-check.ts:32; src/control/observe.ts:104 (15 s kill timer) |
| 53 | `update --pids-limit N DB` (live idle-limit change on the running database) | `lab.docker` | lab/durable_runtime.py:2131 |
| 54 | `cp CONTAINER:SRC DEST` / `cp SRC/. CONTAINER:DEST` / `cp CID:/evidence/. OUT` | `lab.docker` / `native()` / `command()` | lab/hba_migration.py:415; lab/recovery-check-storage.py:85; lab/storage_restore_probe.py:27; lab/studio.py:468; deploy/verify/lifecycle_checks.py:139,153; deploy/verify/run.sh:46 |
| 55 | `pull REFERENCE` (only when a pinned image is missing) | `lab.docker(check=False)` / `subprocess.run(['docker','pull',…])` / `ci_docker` | lab/studio.py:214; lab/install_server.py:397 (timeout 3600, backoff 15/45/90); deploy/ci-docker.sh:76,89 |
| 56 | `build [--iidfile F] [--no-cache] [--file Dockerfile] [--build-arg K=V] [--label owner] [--tag T] CONTEXT` | `command()` / inline | deploy/verify/run.sh:31; deploy/verify/reference-run.sh:33,40; deploy/verify/runtime-run.sh:28; deploy/verify/lifecycle_checks.py:244-246 |
| 57 | `info --format '{{json .}}'` / `--format '{{.DockerRootDir}}'` / 20-field fixed template (see section 2) / `--format '{{.Name}} {{.OSType}}'` / `--format '{{.OSType}}'` / `--format '{{.ID}}'` | `docker_json()` / `docker()` / `probe()` | lab/docker_profile.py:232; lab/install_server.py:108; lab/combined_admission.py:151; lab/host_watch.py:114; lab/service_stats.py:90; lab/target-hba-check.py:51; lab/partial-database-crash-check.py:76; lab/pressure-response-check.py:79; lab/recovery-restore-db.py:105; lab/storage_native_authority.py:404; deploy/host-preflight.sh:116-119; deploy/server-acceptance.sh:153-154; deploy/verify/lifecycle_checks.py:260 |
| 58 | `version` (daemon) — **not used**; only `compose version --short` (row 18) | — | — |
| 59 | `system df --format '{{.Type}}\t{{.Size}}\t{{.Reclaimable}}'` (build-cache size) / `system df -v --format '{{json .Volumes}}'` (soak) | `build_cache.docker()` / local `docker()` | lab/build_cache.py:23-24,27-33; lab/soak.py:79 |
| 60 | `builder prune --force` (the only prune; never image/system prune) | `build_cache.docker()` | lab/build_cache.py:4,23 |
| 61 | `context inspect [NAME] --format '{{(index .Endpoints "docker").Host}}'` (effective endpoint resolution) | `docker()` / inline | lab/install_server.py:98-101; deploy/verify/identity-run.sh:7,11 |
| 62 | `ps` variants (see also rows 28-31): `ps -q --filter label=…` / `ps -q --no-trunc --filter label=… [--filter name=^/DB$]` / `ps -aq --filter network=NET` / `ps -a --filter label=io.sbarbase.owner --format '{{.Names}}'` / `ps -a --filter label=…=V --format '{{.Names}}\t{{.State}}'` / `ps -a --filter label=… --format '{{.Names}}\t{{.Status}}'` / `ps -a --no-trunc --format '{{.ID}} {{.Names}}'` / `ps --format '{{.Names}}'` / `ps --all --no-trunc --format '{{.ID}}'` / `ps -a --format '{{.Names}} {{.Id}} {{.State}}'` / `ps --format '{{.Names}} {{.Id}} {{.State}}'` (mail) / `ps -a --format '{{.Names}}'` / `ps --format '{{.Names}}' --filter label=…` | `lab.docker` / `subprocess.run` / `Bun.spawn` | lab/durable_runtime.py:136-139,618,2717,2720; lab/kept_runtime.py:71; lab/leftover_runtime.py:79; lab/combined_admission.py:78; lab/install_server.py:190,309-311; lab/host_watch.py:148-149; lab/resource_policy.py:221-222; lab/installation_runtime.py:66; lab/run.py:315,319; lab/storage_native_authority.py:380; lab/mail-check.py:214; lab/recovery_reconcile.py:27; lab/retire_recovery_target.py:44; lab/recovery-export.py:120,125; lab/soak.py:87; src/control/observe.ts:102; deploy/ci-docker.sh:51,68 |

Compose-file side (the controller's own container spec, relevant to row 16): compose.yaml:15 `init: true`, :16 `cgroup: host`,
:17 `network_mode: host`, :20 `restart: unless-stopped`, :22 `stop_grace_period: 3m`, :68-84 three bind mounts each with
`bind: create_host_path: false` (socket, read-only data root, checkout). Dockerfile:12 `ADD --checksum=sha256:… https://…` is the
pinned checksum line the plan names for the compose-build probe.

---

## 2. Fields read from the engine

| Field | Object / source | Where |
|---|---|---|
| `Id` | container inspect | lab/durable_runtime.py:677,885,940-941,949-951,1000,2710-2711 (stop/rm by Id); lab/combined_admission.py:147,163; lab/target_runtime.py:62; deploy/ci-docker.sh:59 (`{{.Id}}`) |
| `Name` (`/name`, `.lstrip('/')`) | container inspect | lab/kept_runtime.py:76-87 (`{{.Name}}`); deploy/ci-docker.sh:59; deploy/verify/native_defaults_inspect.py:352 (`record['Name']`) |
| `Image` (container's image id) | container inspect | lab/durable_runtime.py:924,929-933 (pin drift check); lab/studio.py:307; deploy/ci-docker.sh:59; deploy/verify/native_defaults_inspect.py:352 |
| `Config.Env` | container inspect | lab/durable_runtime.py:916 (configured env compare), 2278 (`image inspect --format {{json .Config.Env}}`) |
| `Config.Labels` (`io.sbarbase.owner`, `io.sbarbase.tier`, `com.docker.compose.project`, `com.docker.compose.service`, `io.sbarbase.ci.owner`) | container inspect | lab/durable_runtime.py:688-689 (ownership gate), lab/combined_admission.py:95,119,146; lab/run.py:42,97; lab/upstream-environments.py:164; lab/docker_profile.py:105-112; deploy/ci-docker.sh:59; deploy/verify/native_startup_contract.py:28 (projection) |
| `Config.User`, `Config.Entrypoint`, `Config.Cmd`, `Config.Healthcheck`, `Config.WorkingDir` | container inspect | deploy/verify/native_startup_contract.py:24-28 (CONTAINER_PROJECTION); lab/docker_profile.py:146 (WorkingDir); lab/lifecycle_resources.py:109,529,553 and lab/lifecycle_shared.py:175 (Healthcheck.Test presence); deploy/verify/native_config_metadata_inspect.py:169 |
| `State.Running` / `State.Status` / `State.OOMKilled` / `State.ExitCode` | container inspect | lab/durable_runtime.py:939,998,2709; lab/combined_admission.py:99,163; lab/upstream-environments.py:73; lab/storage_probe.py:57; deploy/ci-docker.sh:63; deploy/verify/native_bootstrap_inspect.py:315; projection deploy/verify/native_startup_contract.py:21-22 |
| `State.StartedAt` (starts `0001-01-01` = never started) | container inspect --format | lab/install_server.py:298-301 (`never_started`) |
| `HostConfig.Memory`, `MemorySwap`, `NanoCpus`, `CpuShares`, `BlkioWeight`, `PidsLimit` (finite-limit contract, swap==memory) | container inspect | lab/combined_admission.py:60-64,122-128 (FINITE_LIMITS); lab/resource_policy.py:179-183 (retained_limits); lab/kept_runtime.py:76 (`{{.HostConfig.Memory}}`); deploy/verify/native_defaults_inspect.py:355-359; deploy/verify/native_startup_contract.py:32-37 |
| `HostConfig.CgroupnsMode` (`private` required for pressure, `host` required for the controller) | container inspect | lab/pressure_admission.py:88-92; lab/pressure-response-check.py:130; lab/docker_profile.py:134 |
| `HostConfig.Privileged`, `SecurityOpt`, `CapAdd`, `CapDrop`, `Runtime`, `UsernsMode`, `NetworkMode`, `ReadonlyRootfs`, `PidMode`, `IpcMode`, `ShmSize`, `RestartPolicy`, `PortBindings`, `Binds`, `Devices`, `LogConfig` | container inspect | lab/docker_profile.py:128-136 (controller security); deploy/verify/native_startup_contract.py:30-38; deploy/verify/native_defaults_inspect.py:356-359 (PortBindings must be empty) |
| `AppArmorProfile` (`''` or `docker-default`) | container inspect | lab/docker_profile.py:135 |
| `Mounts[]` `{Type, Name, Source, Destination, RW, Propagation}` | container inspect | lab/durable_runtime.py:944-946 (volume set compare); lab/docker_profile.py:106-123 (data-root RO bind, socket bind), 139-147 (checkout bind); deploy/verify/lifecycle_checks.py:82 (socket bind match); deploy/verify/native_startup_contract.py:25-27; deploy/verify/fenced_files_inspect / restore fixtures |
| `NetworkSettings.Networks` `{NET: {IPAddress}}` (and the network-name key set) | container inspect | lab/durable_runtime.py:947,1004,637,668; lab/run.py:108; lab/upstream-environments.py:64; lab/telegram-oidc-check.py:50; deploy/verify/native_startup_contract.py:39 |
| `Id`, `RepoDigests`, `Config.Env`, `Config.Healthcheck` (full record) | image inspect | lab/image_identity.py:70-79 (resolved_id: Id must be `sha256:[a-f0-9]{64}` and RepoDigests must contain the requested `repo@sha256:…`), lab/durable_runtime.py:2278 (Config.Env); deploy/verify/native_config_metadata_inspect.py:169 (Config.Healthcheck); deploy/verify/lifecycle_checks.py:250-252 (Id) |
| `Id`, `Labels`, `Options` (`com.docker.network.bridge.name`), `IPAM.Config[]` `{Subnet, Gateway}`, `IPAM.Driver` (must be `default`/`''`), `Driver` (bridge/overlay/macvlan/ipvlan/host/null), `Internal` | network inspect | lab/durable_runtime.py:615-616 (Options enable_icc + Internal), 373 (gateway); lab/studio.py:250-254 (Subnet/Gateway); lab/functions_egress.py:377-399 (bridge name + IPAM); deploy/verify/fixture_subnet.py:40-60 (driver allowlist + IPAM driver check); lab/scheduler.ts:52 (subnets) |
| `Labels` | volume inspect | lab/run.py:274; deploy/verify/identity-run.sh:60 |
| `ID` (daemon UUID) | `docker info` | deploy/host-preflight.sh:118,129-133 (field 5 of the fixed template); lab/docker_profile.py:92-95; lab/storage_native_authority.py:404-417; deploy/verify/lifecycle_checks.py:260 |
| `Name` (must equal `socket.gethostname()`), `OSType` (must be `linux`), `OperatingSystem` (no Desktop, no placeholder), `Architecture` (must be `x86_64`), `DockerRootDir` (must equal the declared data root), `CgroupVersion` (must be `2`), `CgroupDriver` (systemd or cgroupfs), `Driver` (overlay2/overlayfs/btrfs/zfs/vfs), `SecurityOptions[]` (apparmor optional; `name=seccomp,profile=builtin` and `name=cgroupns` required; anything else refused), `MemoryLimit`, `SwapLimit`, `CPUCfsPeriod`, `CPUCfsQuota`, `CPUShares`, `PidsLimit` (all must be `true`), `DriverStatus[]` (XFS `Supports d_type=true` required for overlay2 on xfs), `ServerVersion` (>= 25), `DefaultRuntime` (must be `runc`) | `docker info` (20-line fixed template, deploy/host-preflight.sh:118) and `info --format '{{json .}}'` | deploy/host-preflight.sh:118-226; lab/docker_profile.py:78-95 (OSType, OperatingSystem, SecurityOptions rootless check, DockerRootDir, ID); lab/combined_admission.py:151-152 (Name, OSType); lab/install_server.py:118 (OSType); lab/host_watch.py:114 (DockerRootDir); lab/service_stats.py:90 (DockerRootDir) |
| `.Names`, `.ID`, `.State`, `.Status`, `.MemUsage`, `.CPUPerc` (and `{{json .}}` rows with `Name`/`CPUPerc`/`MemUsage`) | `docker ps --format` / `docker stats --format` | rows 50-52 above; parse in src/control/observe.ts:84-97; lab/installation_runtime.py:35-55; lab/durable_runtime.py:143-149; lab/host_watch.py:148-153 (Names\tState) |
| `.Type`, `.Size`, `.Reclaimable` (`Build Cache` row), `{{json .Volumes}}` | `docker system df --format` | lab/build_cache.py:33-45; lab/soak.py:79 |
| `.Endpoints.docker.Host` | `docker context inspect --format` | lab/install_server.py:100; deploy/verify/identity-run.sh:7,11 |
| stderr text `no such container` (exit-transport classification) | docker CLI stderr | src/control/observe.ts:67; error text `Error response from daemon: No such image: <ref>` parsed by lab/image_identity.py:82-91 (`is_missing`) |

---

## 3. Engine assumptions

### (a) The daemon `ID` from `docker info`

- Validated as a non-empty safe token in the preflight: deploy/host-preflight.sh:129-133 (field 5).
- Returned as the admission identity by lab/docker_profile.py:92-95 (`validate_daemon`) and lab/docker_profile.py:228-243
  (`validated_identity`); lab/docker_profile.py:224 pins `DOCKER_HOST` to the endpoint afterwards.
- Used as a cache key: lab/resource_policy.py:377-388 — `device()` keys the block-device cache by `(profile.data_root, daemon_id)`;
  a per-call-changing ID (Podman 6.2.1) makes the cache never hit (re-resolution per call, behavior change but not corruption).
- Bound into evidence and compared across calls: lab/storage_native_authority.py:404-417 digests
  `{id: info['ID'], socket_device, socket_inode, boot_id, namespaces}` and refuses when `context['daemon']` differs — an installed
  daemon must be the *same* daemon across operations; deploy/verify/lifecycle_checks.py:260-264 reads `info --format {{.ID}}` and
  passes it as `--daemon-id` into the stage run.
- Podman fact to reconcile: `ID` is a different UUID on every call, so (a) breaks the "same daemon" proof and the cache key, while
  host-preflight's format check (non-empty token) would still pass.

### (b) The daemon data root and `/var/lib/docker`

- Defaults and admission: lab/docker_profile.py:11 (`DEFAULT_ROOT='/var/lib/docker'`), 65; deploy/host-preflight.sh:63
  (`root=$(canonical "${SBARBASE_DOCKER_DATA_ROOT-/var/lib/docker}")`), 140-141 (daemon `DockerRootDir` must equal it),
  167-190 (findmnt FSTYPE/OPTIONS: ext4/btrfs ok, xfs only with overlay2 d_type=true at 183, everything layered/remote refused; ro/rw rules at 171-179).
- The controller mounts the data root read-only to see the disk behind it: compose.yaml:73-79 (bind RO, `create_host_path: false`);
  preflight runtime mode asserts the mount is ro: deploy/host-preflight.sh:175-176.
- Block IO device lookup: lab/resource_policy.py:287 (`VOLUME_ROOT='/var/lib/docker'`), 298-322 (`io_device`: findmnt SOURCE,
  btrfs subvolume bracket strip, `/sys/dev/block/<maj:min>` fallback, whole-disk via `/sys/class/block/<name>/partition`),
  325-374 (`_numbers`, `device_by_numbers` refuses major 0, `known_block_device` sysfs fallback for containerized control planes,
  `whole_disk`); cached per (data_root, daemon_id) at 377-388.
- Disk watching uses the daemon root as a second filesystem: lab/host_watch.py:110-125 (`info --format {{.DockerRootDir}}`,
  st_dev comparison, one `docker`-labelled filesystem), 133-144 (10 %/5 GiB warning, 5 %/2 GiB critical); the same `checkout|docker`
  filesystem naming surfaces in src/control/capacity.ts:20,49 and src/control/services.ts:45,73.
- Podman fact to reconcile: graph root `/var/lib/containers/storage`, `Driver` reported as `overlay` (not in the
  overlay2/overlayfs/btrfs/zfs/vfs allowlist), and the preflight's `DriverStatus` d_type row differs — admission (b) must be re-measured,
  and the RO bind + io_device lookup move to the Podman graph root.

### (c) Cgroup path discovery and writing

- The controller container runs with `cgroup: host` (compose.yaml:16) and its inspect must show `CgroupnsMode: host`
  (lab/docker_profile.py:134).
- The controller's own container id is recovered from `/proc/self/cgroup` by the regex
  `(?:^|/)(?:docker/|docker-)([a-f0-9]{64})(\.scope)?(?:/|$)` — lab/docker_profile.py:150-160 (`controller_id`); a Podman container
  lives under `/machine.slice/libpod-<id>.scope/container`, which this regex does not match → `controller_identity_ambiguous`.
- Pressure admission requires `HostConfig.CgroupnsMode == 'private'` so `/sys/fs/cgroup` inside the container is the container's own,
  then reads `cpu.pressure`/`io.pressure`/`memory.pressure` through `docker exec`: lab/pressure_admission.py:88-96;
  the same pattern in lab/pressure-response-check.py:130.
- The start-admission credit reads container memory accounting from the host hierarchy:
  lab/kept_runtime.py:199-202 (`CGROUP=/sys/fs/cgroup`, `CGROUP_PATHS=('system.slice/docker-{id}.scope','docker/{id}')`) and
  223-246 (`credit_mib` reads `memory.stat` `anon`+`shmem`; a container not found under either path credits 0 — the strict side).
- Host prerequisites: cgroup v2 (`field 7`), cgroup driver systemd|cgroupfs, and `/sys/fs/cgroup/cgroup.controllers` containing
  cpu, memory, pids and io: deploy/host-preflight.sh:142-143 (template fields 7-8), 163-165.
- Podman fact to reconcile: limits land under `/machine.slice/libpod-<id>.scope/container`; `docker info` shows no `name=cgroupns`
  SecurityOptions entry (preflight requires it, deploy/host-preflight.sh:152-155); whether `HostConfig.CgroupnsMode` reads `private`
  through the compatibility API, and whether the pressure files are readable via exec, must be measured.

### (d) Image identity

- Pins: `lab/images.lock.json` plus `distro-image.lock.json`, `storage-image.lock.json`, `realtime-image.lock.json`,
  `functions-image.lock.json` (lab/durable_runtime.py:877-880); every reference is `repo@sha256:…` with repo-digest proof required:
  lab/image_identity.py:42-57 (`reference`), 18-39 (`repository`, `immutable`).
- Proof: `docker image inspect REFERENCE` → exactly one record (lab/image_identity.py:60-67) → `resolved_id` (70-79) requires
  `Id` = `sha256:[a-f0-9]{64}` and `RepoDigests` to contain the requested immutable reference. Used at
  lab/durable_runtime.py:901-907, lab/studio.py:198-222,285-288, lab/install_server.py:125-144,407-424, lab/upgrade.py:482-508,
  lab/run.py:95-103 (lab pins recorded with `Id`+`RepoDigests` at 253-254).
- Absence: `--pull=never` on every runtime `run`/`create` (rows 1,2,3,5,8,9,11,13,15) plus split-flag `--pull never`
  (rows 3,4); a missing image is accepted only from the native error text
  `Error response from daemon: No such image: <ref>` matched against the exact reference — lab/image_identity.py:82-91
  (`is_missing`); anything else is `inspection_failure` (94-100). Plain `pull` happens only in the three install paths (row 55).
- Drift refusal: a retained container whose `Image` differs from the pin is replaced only through the upgrade/rolling paths
  (lab/durable_runtime.py:924-941); the component lab refuses instead (lab/run.py:99-100).
- `docker images --format '{{.ID}}'` as a secondary local-id lookup: lab/notification-check.py:132.
- Podman facts to reconcile: does `image inspect` populate `RepoDigests` equivalently; what exact absence text does the
  compatibility API return (`is_missing` would otherwise turn every missing pin into a blocker instead of a pull);
  `--pull=never`/`--pull never` support on `run` and `create`.

### (e) Labels and name conventions used to find owned containers

- Label key `io.sbarbase.owner`, values: `durable-upstream` (lab/durable_runtime.py:181, applied at 961; queried at 136,2717,2720;
  lab/leftover_runtime.py:47; lab/kept_runtime.py:41; lab/install_server.py:190,309,311; lab/host_watch.py:148;
  lab/combined_admission.py:78 lists every container carrying the key whatever its value);
  `recovery-target` (lab/resource_policy.py:170,221-222; lab/install_server.py:310; lab/recovery-cleanup-check.py:26);
  `component-lab` (lab/run.py:19,42-44,97,269,274); `backup` (lab/backup.py:281); `upstream-environment-probe`
  (lab/upstream-environments.py:168-173); `sbarbase-lifecycle-verifier` (deploy/verify/lifecycle_checks.py:112);
  `sbarbase-fixture-$run` (deploy/verify/identity-run.sh:56); `io.sbarbase.ci.owner=$PROJECT` (deploy/ci-docker.sh:82,94).
- Other labels: `io.sbarbase.tier=<class>` (lab/resource_policy.py:421; checked lab/combined_admission.py:119-121),
  `io.sbarbase.spec=<launch receipt>` on every durable service container (lab/durable_runtime.py:962),
  `io.sbarbase.functions=<env>` on networks (lab/durable_runtime.py:2194; queried lab/functions_egress.py:116,415),
  `io.sbarbase.cleanup-fixture` (lab/recovery-cleanup-check.py:26).
- Name conventions: `sbarbase-durable-*` (PREFIX lab/durable_runtime.py:182; db `sbarbase-durable-db`, net `sbarbase-durable-net`,
  watched regex lab/host_watch.py:39 and lab/kept_runtime.py:208), `sbarbase-lab-*` (lab/run.py:20-21), recovery target prefix from
  `.lab/upstream/recovery-target.json` (lab/resource_policy.py:186-206), compose project `sbarbase` (deploy/compose.sh:69).
- Ownership gate: any `inspect` of a container/network/volume not labelled with the caller's owner is a collision refusal —
  lab/durable_runtime.py:688-690, lab/run.py:42-44,97,269,274; network name filters `--filter name=^…$` before reuse
  (lab/on-demand-check.py:148; lab/management-mfa-fixture.py:63).
- Compose labels on the controller container itself: `com.docker.compose.project` and `com.docker.compose.service=sbarbase` are
  required matches (lab/docker_profile.py:110-112) — Podman compose must set the same labels for `podman-v1` admission to work.

### (f) Restart policies / what brings containers back after a reboot

- The controller container: compose.yaml:20 `restart: unless-stopped`; the unit requires docker.service so the daemon is up first:
  deploy/sbarbase.service:4-5 (`Requires=docker.service`, `After=docker.service network-online.target`), :54
  (`SupplementaryGroups=docker`), :46-51 (Restart=on-failure, RestartForceExitStatus=42).
- Owned services are created without any `--restart` flag (row 1) — after a reboot they stay down by design; the supervisor start
  recreates/starts them (lab/durable_runtime.py:943-952).
- Unclean stops: lab/leftover_runtime.py:1-31 (an owned runtime a killed supervisor left is stopped before the preflight; query is
  `docker ps -q --filter label=io.sbarbase.owner=durable-upstream` at 76-82); planned upgrade restarts keep containers with a
  record that is judged before adoption: lab/kept_runtime.py:105-191 (record holds container ids + image + name; age cap 1800 s).
- Start chain: deploy/sbarbase.service:23,29,36,38,39 (preflight --runtime → upgrade guard → leftover_runtime → install_server
  check → dev.py); the same chain inside the container: deploy/container/start.sh:9-27 (docker_profile check/runtime, upgrade
  guard, bun install, install images, exec dev.py).
- Check files/exes: `findmnt` on the data root, no docker call. Podman fact to reconcile: `unless-stopped` needs
  `podman-restart.service` (the plan's phase-1 restart probe) and the unit's docker.service dependency must go for `podman-v1`.

### (g) Security expectations

- Daemon admission: SecurityOptions must contain `name=seccomp,profile=builtin` and `name=cgroupns`; `name=apparmor` or
  `name=apparmor,profile=default` is accepted when present; any other option refuses: deploy/host-preflight.sh:151-157.
  AppArmor is never loaded by name anywhere; there is no custom seccomp profile file in the repo.
- `DefaultRuntime` must be `runc` (deploy/host-preflight.sh:219-220) and the controller container must report
  `HostConfig.Runtime == 'runc'` (lab/docker_profile.py:134). ServerVersion floor 25 (deploy/host-preflight.sh:221-222).
- Rootless refused: lab/docker_profile.py:88-89 refuses any SecurityOptions entry containing `rootless`.
- Controller container profile: privileged false, no SecurityOpt/CapAdd/CapDrop, no UsernsMode, NetworkMode host, CgroupnsMode host,
  AppArmorProfile '' or 'docker-default' (lab/docker_profile.py:126-136); plus exact bind mounts (114-123) and checkout WorkingDir
  (139-147).
- Tenant-code tiers (Edge Functions) get `--user uid:gid --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:…
  --tmpfs /deno-dir:…` enforced at launch: lab/resource_policy.py:124-150; a hardened tier without hardening refuses
  (lab/durable_runtime.py:954-956); measured evidence cited at lab/resource_policy.py:126-132.
- Verify fixtures assert the same posture on test containers (`--cap-drop ALL --security-opt no-new-privileges`,
  `--read-only --user 10001:10001 --no-healthcheck`, cap-add limited to CHOWN/SETUID/SETGID/DAC_OVERRIDE/FOWNER on the db fixture):
  deploy/verify/lifecycle_checks.py:109-111,118; deploy/verify/native_defaults_inspect.py:337-350; deploy/verify/native_config_metadata_inspect.py:159.
- Podman facts to reconcile: SecurityOptions `name=seccomp,profile=default|name=selinux` (no cgroupns entry) → the allowlist at
  deploy/host-preflight.sh:151-157 refuses both on the seccomp name and the extra selinux entry; `DefaultRuntime crun` refuses the
  runc check; `overlay` driver refuses the driver allowlist (see (b)); SELinux on the host means a confined controller cannot
  connect to the socket without `label=disable` (measured fact), which interacts with the exact-mount checks in (e)/(g).

### (h) Daemon-level behaviours

- `docker events`: never used (grep across lab/, deploy/, src/ — no call site). Nothing subscribes to daemon events.
- `docker stats --no-stream`: memory accounting for admission (lab/durable_runtime.py:129-150), sampled source-stage footprint
  (lab/installation_runtime.py:33-55), service stats page (lab/service_stats.py:99-132), soak checks (lab/soak.py:89),
  console metrics (src/control/observe.ts:99-106, JSON format, 15 s kill).
- `docker logs`: console log viewer with `--timestamps --tail N` (src/control/observe.ts:100), mail check `logs --tail 60`
  (lab/mail-check.py:201), probe dump (lab/storage_probe.py:59), verify harnesses (deploy/verify/native_worker_inspect.py:282).
- `docker update`: one live mutation, `update --pids-limit` on the running database (lab/durable_runtime.py:2131).
- `docker system df` + `builder prune --force`: build cache size and clear, requested from the console via a host_actions row
  applied by the supervisor (lab/build_cache.py:1-45; src/control/capacity.ts:12 comment names the same flow).
- Live-restore: not configured or referenced anywhere in code (only a historical COMPLIANCE.md correction note); the code assumes
  the daemon restarts containers per policy and that a daemon restart does not keep an installation alive (lab/leftover_runtime.py
  treats containers as surviving the supervisor, not the daemon).
- Whole-daemon enumeration: lab/scheduler.ts:50-52 lists every network (`docker network ls -q` + subnets) to build the cron
  scheduler's egress policy, failing closed when docker is unavailable; deploy/verify/fixture_subnet.py:32-60 does the same for
  subnet allocation and refuses unknown drivers.
- Watchdog: lab/host_watch.py:162-176 steps once a minute; container-stopped detection by `ps -a --filter label=…
  --format '{{.Names}}\t{{.State}}'` with a 5-minute persistence rule (146-160).

---

## 4. The duplicated Python helper

Every production `def docker(` definition (test doubles excluded; the graft grep found 93 `def docker` hits in 73 files, of which
~35 are `lab/test_*` doubles and 1 is under docs/evidence):

| File:line | Signature |
|---|---|
| lab/run.py:27 | `def docker(*args, data=None, check=True, timeout=None):` — canonical wrapper, uses `docker_profile.docker_command`, no echo of errors |
| lab/install_server.py:50 | `def docker(*args,**kwargs):` — `run(docker_profile.docker_command(*args),…)` with 600 s timeout |
| lab/host_watch.py:60 | `def docker(*args):` — `docker_profile.docker_command`, 5 s timeout, returns stdout only |
| lab/build_cache.py:27 | `def docker(*args, timeout=600):` — `docker_profile.docker_command`, raises RuntimeError on rc |
| lab/resource_admission.py:41 | `def docker(*args):` — `docker_profile.docker_command`, 10 s timeout, returns stdout |
| lab/durable_probe.py:36 | `def docker(self, *args):` (LiveProbe method) — `lab.docker(*args, timeout=DOCKER_TIMEOUT)` |
| lab/disposable-recovery-drill.py:196 | `def docker(self, *args, **kwargs):` (Disposable method) |
| lab/on-demand-check.py:144 | `def docker(self, *args, check=True, data=None):` (Harness method) — delegates to `dr.lab.docker` |
| lab/mail-check.py:103 | `def docker(*args, data=None, check_result=True):` — delegates to `lab.docker` |
| lab/notification-check.py:127 | `def docker(*arguments, check=True):` — bare `command('docker', …)` |
| lab/hba_adoption_crash_check.py:32 | `def docker(*args,data=None,check=True,env=None):` |
| lab/hba-authority-check.py:28 | `def docker(*args,data=None):` |
| lab/hba_generation_migration_check.py:60 | `def docker(*args,data=None):` |
| lab/hba_apply_crash_check.py:22 | `def docker(*args,data=None):` |
| lab/hba_journal_crash_check.py:21 | `def docker(*args,data=None):` |
| lab/hba_worker_crash_check.py:96 | `def docker(*args,data=None):` (run.docker) |
| lab/management-mfa-fixture.py:30 | `def docker(*args, data=None):` |
| lab/pgmq-check.py:7 | `def docker(*args,input=None,check=True):` |
| lab/pgmq-access-check.py:57 | `def docker(*args, data=None, check=True, binary=False):` |
| lab/target_placement_rehearsal.py:24 | `def docker(*args):` |
| lab/admission-check.py:34 | `def docker(*args, data=None):` |
| lab/adopt-retained.py:39 | `def docker(*args,data=None,check=True):` |
| lab/cluster_rebuild.py:69 | `def docker(*args, data=None, check=True):` — delegates to `lab.docker` |
| lab/developer-login-lock-check.py:31 | `def docker(*args, **options):` |
| lab/fresh-worker-check.py:46 | `def docker(*args):return command(['docker',*args],label='docker')` |
| lab/partial-database-crash-check.py:22 | `def docker(*args,data=None,check=True,env=None):` |
| lab/signing-revoke-check.py:48 | `def docker(*args, data=None, check=True, env=None):` |
| lab/soak.py:31 | `def docker(*args):` — bare `subprocess.run(['docker',*args])`, 120 s, stdout only |
| lab/target-hba-check.py:30 | `def docker(*args,data=None,check=True,env=None):` |
| lab/migrate-generation.py:71 | `def docker(*args,data=None,check=True):` |
| lab/pinned_images_check.py:22 | `def docker(*args):` |
| lab/verify_retained.py:35 | `def docker(*args):` |
| lab/provisioning_inspection.py:39 | `def docker(*args,data=None):` |
| lab/recovery_reconcile.py:12 | `def docker(*args,check=True):` — bare `['docker',*args]`, 60 s |
| lab/retire_recovery_target.py:37 | `def docker(*args,check=True):` — bare `['docker',*args]`, 60 s |
| lab/functions_egress.py:355 | `def docker(*args):` — bare `['docker',*args]`, 30 s, raises DiscoveryError |
| lab/functions_egress.py:365 | `def docker_json(*args):` — JSON-list parse of the above |
| deploy/verify/image_identity_inspect.py:15 | `def docker(*args):` — bare `['docker',*args]`, 60 s |
| lab/leftover_runtime.py:76 | `def docker_ps():` — bare `['docker','ps','-q','--filter',OWNED]`, 60 s, None on failure |
| lab/docker_profile.py:163 | `def docker_command(*args):` — the endpoint-pinning argv builder |
| lab/docker_profile.py:169 | `def docker_json(*args):` — 15 s, JSON or ProfileError |

Other repeated wrappers:
- `native()` doubles in deploy/verify (argv-list executors used as the docker "engine" in acceptance fixtures):
  deploy/verify/native_defaults_inspect.py:141, deploy/verify/backup_workflow_inspect.py:56, deploy/verify/data_tools_inspect.py:39,
  deploy/verify/durable_identity_inspect.py:31, deploy/verify/fenced_files_inspect.py:48, deploy/verify/fenced_restore_inspect.py:78,
  deploy/verify/fenced_session_inspect.py:36, deploy/verify/native_config_metadata_inspect.py:121,
  deploy/verify/native_config_preservation_inspect.py:532; plus `call()` executors in
  deploy/verify/native_factory_startup_inspect.py:460-461 and deploy/verify/native_startup_guardian.py:275-409.
- Bare `subprocess.run(['docker', …])` sites that rely on a previously pinned `DOCKER_HOST` instead of `docker_command`:
  lab/kept_runtime.py:71,76; lab/install_server.py:397 (pull); lab/backup.py:129,162,179,225,242,244,253,280,453,529,562,745,878,964,994;
  lab/storage_native_authority.py (`self._run(('ps'|'inspect'|'image'|'stop'|'info',…))` at 379-417);
  lab/leftover_runtime.py:79; lab/soak.py:32; TypeScript: src/control/observe.ts:61, lab/scheduler.ts:50-52,
  lab/data-api-check.ts:34-35, lab/agent-sql-check.ts:23-24, lab/developer-schema-check.ts:22-23, lab/environment-limit-check.ts:32,
  lab/cutover-sdk-check.ts:14, lab/fresh-worker-sdk.ts:19, lab/durable-check.ts:28.
- Shell invocations: deploy/host-preflight.sh:116 (`probe()` = `env -i … timeout 15 docker --host "$endpoint" "$@"`),
  deploy/compose.sh:101, deploy/ci-docker.sh:23,32,43 (`ci_compose`/`ci_docker`/`ci_cleanup_docker`),
  deploy/server-acceptance.sh:153-154, deploy/verify/{run,reference-run,runtime-run,identity-run}.sh (inline `docker …`).

The plan's phase-3 note is confirmed: the def count is >30 in lab/ alone (37 production defs above, of which 35 under lab/),
and they disagree in three dimensions that matter for an engine switch — endpoint resolution (docker_command vs bare `docker`),
timeout (5 s to 600 s), and error handling (raise / return stdout / return CompletedProcess / return None).

---

## 5. Test gates

| Gate | Where | What it gates |
|---|---|---|
| `shutil.which('docker')` blocker | lab/install_server.py:78 (`versions()`) | The installer preflight refuses with blocker 'docker CLI not found'; part of `lab/install_server.py check` run by server-acceptance and the unit |
| `@unittest.skipUnless(shutil.which('docker'), 'needs docker for a real PostgreSQL')` | lab/test_connection_budget.py:62 | The only unittest skip gate on docker in the tree; class-level, plus a `SkipTest` when the pinned image is absent (lab/test_connection_budget.py:72) |
| `command -v "$tool"` for docker and friends | deploy/host-preflight.sh:10-12 | `refuse prerequisite_missing` before any probe |
| `command -v "$tool"` for docker/bun/git + `docker --version` print | deploy/server-acceptance.sh:140-148 | Acceptance prerequisite step |
| `docker info --format '{{.Name}} {{.OSType}}'` reachable | deploy/server-acceptance.sh:153-154 | 'Docker daemon unavailable or not native Linux' fail |
| `ci_require` environment gate (`SBARBASE_DOCKER_PROFILE=local-v1`, `SBARBASE_DOCKER_SOCKET=/run/docker.sock`, `SBARBASE_CI_RUN`) | deploy/ci-docker.sh:4-9 | Every `ci_env/ci_docker/ci_compose` call in CI |
| Source-only caller checks (no daemon) | lab/host_caller_checks.py:4-14 (module list) | The admission source suites (`test_docker_profile`, `test_container_start`, `test_install_server`, `test_supervisor_unit`, `test_resource_policy`, …) run without docker by design; lab/test_install_server.py:1 docstring 'no docker required' |
| `SBARBASE_CONTAINER` env marker (profile input, not availability) | lab/docker_profile.py:52,60-64; deploy/host-preflight.sh:19,59,65,175; compose.yaml:26; tests: lab/test_docker_profile.py:9,114-118, lab/test_host_preflight.py:391,473, lab/test_handover.py:2237-2740 | Selects controller (in-container) admission: endpoint pinned to `unix:///var/run/docker.sock`, daemon inspect of the controller container required |
| Harness hard requirements (no skip) | deploy/verify/*.py `native()` helpers, deploy/verify/run.sh:31+ | Acceptance fixtures fail loudly rather than skip when docker is missing |

Note: the plan (docs/engineering/plans/2026-12-29-podman-engine-plan.md:9) says "The test suites gate on `shutil.which('docker')`";
in the current tree that is exactly one unittest gate (lab/test_connection_budget.py:62) plus the installer blocker
(lab/install_server.py:78) and the two shell `command -v` checks — phase 4's gate rewrite is therefore small in gate count but the
verify harnesses additionally assume docker throughout.

---

## 6. Open questions for Podman compatibility (ordered by risk)

1. The preflight's 20-field `docker info` template (deploy/host-preflight.sh:118) fails wholesale on rootful Podman 6.2.1: SwapLimit/CPUCfsPeriod/CPUCfsQuota/CPUShares/PidsLimit report false (refused by the boolean loop at 159-162), `Driver` is `overlay` (refused by the allowlist at 145), SecurityOptions lack `name=cgroupns` and add `name=selinux` (refused at 150-157), and `DefaultRuntime` is `crun` (refused at 219-220) — which of these are `podman-v1` admission rows versus genuine capability gaps the runtime depends on?
2. The daemon `ID` changes on every Podman call: lab/resource_policy.py:377-388 keys its block-device cache by it, and lab/storage_native_authority.py:404-417 plus deploy/verify/lifecycle_checks.py:260-264 bind it into evidence as "the same daemon" — what replaces daemon identity in `podman-v1` receipts and evidence?
3. The controller's own container identity is derived from `/proc/self/cgroup` with the regex `docker/|docker-<id>` (lab/docker_profile.py:150-160) while Podman places the container at `/machine.slice/libpod-<id>.scope/container` — `controller_identity_ambiguous` on every `podman-v1` start unless the regex gains the libpod form; and kept_runtime's memory credit paths (lab/kept_runtime.py:199-202) will silently credit 0 for every container under `/machine.slice/libpod-<id>.scope/container`.
4. `--opt com.docker.network.bridge.enable_icc=false` on the outbound network (lab/durable_runtime.py:410,614) and the bridge-name convention `br-<id[:12]>` (lab/functions_egress.py:377-382) are Docker driver specifics — does netavark reject the option (breaking `ensure_egress`) or silently ignore it (leaving container-to-container traffic open on the egress network, a security regression), and what bridge name do Podman networks report for the nft rules at lab/functions_egress.py:618+?
5. `image_identity.is_missing` (lab/image_identity.py:82-91) accepts only the exact text `Error response from daemon: No such image: <ref>` as absence proof — with Podman's different error text every missing pinned image becomes a blocker instead of a pull (rows 32, 55), and `RepoDigests` must carry the registry-qualified digest for `resolved_id` to admit anything.
6. The 20-field format probe itself cannot run through the `podman-docker` shim (measured fact), so `deploy/host-preflight.sh:116` must always use the real `docker:29-cli` binary against `/run/podman/podman.sock` — is `docker --host unix:///run/podman/podman.sock info --format …` with the pinned CLI 100% template-compatible (field count, `DriverStatus` d_type row, empty SecurityOptions rendering)?
7. Compose on the Podman socket: compose.yaml's `cgroup: host`, `network_mode: host`, `init: true`, `restart: unless-stopped`, `stop_grace_period: 3m`, three `create_host_path: false` bind mounts and the Dockerfile's `ADD --checksum` build (compose.yaml:15-22,68-84, Dockerfile:12) all go through `docker compose` (deploy/compose.sh:101) — does the compose plugin against podman.socket accept every one, and do the compose project/service labels (lab/docker_profile.py:110-112) still land on the controller container?
8. `HostConfig.CgroupnsMode == 'private'` (lab/pressure_admission.py:88-96) plus in-container reads of `/sys/fs/cgroup/{cpu,io,memory}.pressure` via `docker exec`, and `docker update --pids-limit` on the running database (lab/durable_runtime.py:2131): does the compatibility API report the field, do the pressure files exist through crun, and does live `update` apply on Podman?
9. SELinux on the second machine: the confined controller cannot connect to `/run/podman/podman.sock` without `label=disable` (measured fact) — the exact-mount admission (lab/docker_profile.py:114-123) and the socket stat checks (deploy/host-preflight.sh:72-75) need a measured verdict on whether `podman-v1` admits with labels or must refuse SELinux hosts in phase 2.
10. The block IO chain: `io_device` resolves the device from findmnt on the data root (lab/resource_policy.py:298-322) — under `/var/lib/containers/storage` does the same findmnt/sysfs resolution yield a whole disk Podman accepts in `--device-read-bps/-iops` (rows 1-3), and does Podman honour per-device io.max at all under crun?
11. `--pull=never` (rows 1,2,5,8,13,15) and the split `--pull never` (rows 3,4) on `run`/`create`, plus `create --pull=never`: does Podman's flag parser accept both spellings and refuse to hit the registry?
12. `docker update --pids-limit` on a running container is the database idle-limit mechanism (row 53) — unsupported verbs here change runtime behaviour, not just admission.
13. Stats surface formats: `stats --no-stream --format '{{.MemUsage}}'`, `'{{.Name}}\t{{.MemUsage}}'` and `'{{json .}}'` are parsed with strict regexes (lab/durable_runtime.py:143-149, lab/installation_runtime.py:35-55, src/control/observe.ts:75-97) — do Podman's units and formatting match (`MiB`, `%`, `MemUsage` `used / limit`) so admission and the console metrics keep working?
14. `ps` variants include the non-Docker-word flag `ps --all` (lab/storage_native_authority.py:380) and `--no-trunc` id/name filters (`name=^/name$`, rows 28-31, 62) — does Podman's `ps` accept `--all` and produce identical `{{.ID}} {{.Names}}`/`{{.Names}}\t{{.State}}` renderings, and do name filters keep the leading-slash convention?
15. `docker context inspect --format '{{(index .Endpoints "docker").Host}}'` (lab/install_server.py:98-101, deploy/verify/identity-run.sh:7,11) has no Podman equivalent via the shim — what should `resolved_endpoint` and the identity fixture answer on a `podman-v1` host?
16. `volume create` defaults and `--driver local` (deploy/verify/native_factory_startup_inspect.py:524,712) plus named-volume label persistence (`io.sbarbase.owner` on volumes, row 36): does Podman's local volume driver keep labels and support `--driver local` spelling, and does the phase-6 runbook's volume migration story hold for `sbarbase-durable-*` volumes?
17. `stop` semantics: the runtime stops services first and the database last with `-t STOP_DATABASE_SECONDS` (lab/durable_runtime.py:2714-2726) and CI asserts "Docker must never escalate to SIGKILL" with `stop --time -1` (deploy/ci-docker.sh:61-62) — does Podman's `--time -1` and its stop grace handling behave identically (row 44)?
18. The leftover/kept reboot chain (section 3f) depends on `restart: unless-stopped` being applied by a daemon at boot; on `podman-v1` the equivalent is `podman-restart.service` — does a reboot rehearsal show the controller and the owned services returning exactly as deploy/sbarbase.service:4-5,23-39 plus compose.yaml:20 produce today under Docker?
