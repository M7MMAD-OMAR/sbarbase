# Podman compatibility, measured: the phase 1 table

Recorded 2026-12-29. This is the output that phase 1 of the [Podman engine plan](plans/2026-12-29-podman-engine-plan.md) calls for: one row per Docker CLI verb, flag and engine field the controller uses, with the answer measured from rootful Podman through its Docker-compatible socket. Every later phase of that plan reads this table. The controller's side of each row (the code site and the field it reads) comes from the same day's source inventory, [docker-inventory.md](../evidence/podman-compatibility-2026-12-29/docker-inventory.md); its line numbers refer to main at 1d42058 and may be off by a line or two here, so sites are cited as approximate.

Standing caveat, carried from the plan: nothing under `podman-v1` is proven until the empty-server evidence of phase 6 exists. This table measures behaviour on one machine on one day, not support.

## 1. Scope and method

| Item | Value |
|---|---|
| Date | 2026-12-29, one day of probing |
| Machine 1, the workstation | the main checkout on Docker Engine; source of the inventory; ran no probe |
| Machine 2, pc2 | Fedora 45 Server, hostname pc2, kernel 7.3.11-300.fc45; rootful Podman 6.2.1, SELinux enforcing, netavark, firewalld active, crun 1.31-1.fc45, systemd 262 (262.1-1.fc45); graph root `/var/lib/containers/storage` on xfs |
| CLI | the real `docker:29-cli` 29.8.2 (build 7fc2dff) run as `docker --host unix:///run/podman/podman.sock`; the `podman-docker` shim was measured only to show why the preflight refuses it |
| Compose | the Compose plugin v5.8.1 on pc2; podman-compose 1.6.0 was the provider during the first pass |
| Objects | probes created, inspected and removed only `sbr-probe-*` containers, networks, volumes and one nft table; each probe ends with a leftover count of zero |
| Privilege | probes ran the CLI through `sudo env -i` with 15 to 40 second timeouts, so every answer is the rootful engine's |

Evidence names below map to the files of [the evidence directory](../evidence/podman-compatibility-2026-12-29/README.md), listed in section 11: `probe` = podman-probe.out, `probe2` = podman-probe2.out, `probe3` = podman-probe3.out, `verb` = podman-verb-probe.out, `verb2` = podman-verb-probe2.out, `net` = podman-net-probe.out, `runtime` = podman-runtime-probe.out, `units` = podman-units.out, `preflight` = podman-preflight-run.out, `build-names` = podman-build-short-names.out, `build-forms` = podman-build-forms.out.

Two passes exist and disagree in one place. The first pass had a probe bug: its r1 container asked the device throttle flags with `/dev/null` as the device and the engine answered `container create: /dev/null: not a block device` (verb, line 2), so r1 never existed. Every FAIL line naming `sbr-probe-r1` in `verb` (logs, stats, update, cp, the exec that reads the copied file) is a consequence of that probe bug, not an engine answer. The targeted second pass (`verb2`, `net`) re-ran the full flag set with the real block device behind the graph root (`/dev/mapper/fedora-root` to `/dev/dm-0`) and is authoritative for the flag set, stats, update, cp, logs, error texts and network options. The first pass also ran while `podman.socket` was being enabled, so its permission denied lines are the socket not yet reachable, not engine facts (`probe`); trust `probe2` for `docker info`. The `preflight` probe ran `deploy/host-preflight.sh` from the admission change that adds the `podman-v1` rows to [HOST-PREFLIGHT.md](HOST-PREFLIGHT.md); that contract owns the admission decision, this table stays with the measured facts. The net probe enabled br_netfilter and left it loaded (its nft table was removed; the sysctl stays until reboot).

## 2. `docker info` through the Podman socket

The preflight's fixed 20 field projection (about deploy/host-preflight.sh:118) asks one field per line with the sentinel `SBARBASE-PREFLIGHT-V1` as line 20. Podman's socket renders all 20 lines through the real CLI (`probe2`, exit 0). The Docker column is what the `local-v1` contract expects on a Docker Engine.

| # | Field | Docker expectation (local-v1) | Podman measured | What the controller must do |
|---|---|---|---|---|
| 1 | `OSType` | linux | linux | nothing (`probe2`) |
| 2 | `Architecture` | x86_64 | amd64 | local-v1 refuses with `daemon_architecture_unvalidated`, measured (`preflight`); podman-v1 accepts amd64 |
| 3 | `OperatingSystem` | real distro, no Desktop | fedora | nothing (`probe2`) |
| 4 | `Name` | the host name | pc2 | nothing (`probe2`) |
| 5 | `ID` | one stable daemon UUID | a different UUID on every call: `78e3659f...`, then `ade4a2f4...`, then `a2c06405...`, and `21c63a0a...` on the raw API (`probe2`, `verb`) | the non-empty-token check passes, but every "same daemon" proof and cache key breaks; assumption (a), phase 3 |
| 6 | `DockerRootDir` | the declared data root | /var/lib/containers/storage | declare it as `SBARBASE_DOCKER_DATA_ROOT` under podman-v1 (`probe2`) |
| 7 | `CgroupVersion` | 2 | 2 | nothing (`probe2`) |
| 8 | `CgroupDriver` | systemd or cgroupfs | systemd | nothing (`probe2`) |
| 9 | `Driver` | overlay2, overlayfs, btrfs, zfs or vfs | overlay | local-v1's allowlist refuses; podman-v1 adds `overlay` (`probe2`) |
| 10 | `SecurityOptions` | `name=seccomp,profile=builtin` and `name=cgroupns`; anything else refused | `name=seccomp,profile=default`, `name=selinux`; no cgroupns entry | podman-v1 admits seccomp default plus selinux and drops the cgroupns requirement (`probe2`) |
| 11 | `MemoryLimit` | true | true | nothing (`probe2`) |
| 12 | `SwapLimit` | true | false, while `memory.swap.max` is enforced in the container cgroup (section 5) | the boolean lies, the limit does not; podman-v1 accepts the false (`probe2`, `verb2`) |
| 13 | `CPUCfsPeriod` | true | false; the raw API does not carry the key at all (`probe2`: missing of the 19) | `cpu.max` is enforced; accept the false |
| 14 | `CPUCfsQuota` | true | false; key absent from the raw API (`probe2`) | same as line 13 |
| 15 | `CPUShares` | true | false; `cpu.weight` is enforced (`verb2`) | accept the false |
| 16 | `PidsLimit` | true | true | nothing (`probe2`) |
| 17 | `DriverStatus` | XFS rows with `Supports d_type=true` | `Backing Filesystem=xfs`, `Supports d_type=true`, `Native Overlay Diff=false`, `Using metacopy=true`, `Supports shifting=true`, `Supports volatile=true` | the d_type evidence the overlay check reads is present (`probe2`) |
| 18 | `ServerVersion` | a Docker version, floor 25 | 6.2.1, the Podman version | local-v1's numeric floor would refuse it; podman-v1 checks Podman 5.0 or newer in the same shape (`probe2`) |
| 19 | `DefaultRuntime` | runc | crun | podman-v1 admits crun or runc; containers report `HostConfig.Runtime` as `oci` (`probe2`, `runtime`) |
| 20 | sentinel | SBARBASE-PREFLIGHT-V1 | SBARBASE-PREFLIGHT-V1, exactly 20 lines | the format probe is template-compatible through the real CLI (`probe2`) |

Other info reads of the inventory:

| Read | Podman measured | Consequence |
|---|---|---|
| `info --format '{{json .}}'` (about lab/docker_profile.py:232) | 59 top level keys through the CLI (`verb`); the raw GET /v1.42/info carries 65 keys and misses `CPUCfsPeriod` and `CPUCfsQuota` of the 19 fields the raw probe read (`probe2`) | json readers must not assume Docker's key set |
| `docker version` (unused by the code, inventory row 58) | client 29.8.2, server 6.2.1, api 1.44, min api 1.24, 4 components (`probe2`) | every version answer is the Podman version |
| `info --format '{{.IndexServerAddress}}'` | empty string (`probe2`) | registry metadata reads stay empty |
| the podman-docker shim on `info` | exits 125 with a Go template error on `.OSType`; `version --format {{.Server.Version}}` through the shim answers 6.2.1 (`probe`, `probe2`) | the preflight keeps the real CLI and already refuses the shim as `docker_cli_unsupported` (`preflight`) |
| the whole preflight, host mode | main's preflight refused as local-v1 (`docker_probe_unavailable`) and refused the podman-v1 name (`unknown_docker_profile`) (`probe3`); the admission change's preflight passes podman-v1 host mode exit 0, refuses local-v1 with `daemon_architecture_unvalidated`, refuses the shim, and refuses podman-v1 with the Docker defaults left in place (`configured_path_unavailable`) (`preflight`) | the podman-v1 admission rows live in the host contract, not here |
| preflight runtime mode, as the controller runs it | refused `controller_data_root_access_mismatch` outside a container, as expected (`preflight`) | the controller self admission beyond this point is unmeasured |

## 3. CLI verbs and flags, inventory rows 1 to 62

Verdicts: `same` is what the probes showed for the probed part of the row; `differs` is a measured answer the controller depends on; `refused` is the engine refusing the verb or flag; `not measured` is a row no output covers, naming in the consequence column the probe that should cover it. Anything a probed row did not exercise is said so in the answer cell.

### run and create (rows 1 to 15)

| Inv | What the controller asks | Podman measured | Verdict | Consequence | Phase |
|---|---|---|---|---|---|
| 1 (about lab/durable_runtime.py:961-974, lab/resource_policy.py:139-150,391-406) | `run -d --pull=never` with labels, network, stop-timeout, memory, cpu, pids, shares, blkio, device bps/iops, user, cap-drop, no-new-privileges, read-only, tmpfs, log-opt, env-file, volumes | accepted and started (`verb2` r1); every limit landed in the container cgroup (section 5) | same | the throttle device must be a real block device; `/dev/null` is refused (the first pass's probe bug, `verb`) | 3 |
| 2 (lab/studio.py:293-299,275-277) | `create --pull=never` with limits, log-opt and health flags, then connect, then start | create and start pass; `Healthcheck` recorded as `{"Test":["CMD-SHELL","true"],"Interval":30000000000,"Timeout":10000000000,"Retries":3}`, `StartedAt` the `0001-01-01` sentinel (`verb` r2) | same | the follow-up `network connect` is row 41 | 3 |
| 3 (lab/cluster_rebuild.py:360-364) | `run -d --pull never` (space form) with limits | started (`verb` r3) | same | both pull spellings work | 3 |
| 4 (lab/hba_migration.py:194-197) | `run --rm --pull never --network none --entrypoint sh` volume probe | ran and printed (`verb` r4) | same | none | |
| 5 (lab/import_project.py:93 and 3 more) | `run -d --pull=never` disposable fixtures | the shape ran on networks (`verb` r12a, r12b, r12c) and once without a network flag (`verb` r14) | same | none | |
| 6 (lab/target-hba-check.py:71) | `run -d --pull=never --restart=no --cidfile F` | cidfile written with the id (`verb` r6) | same | none | |
| 7 (lab/run.py:78-84) | component lab `run -d` without a pull flag, network sbarbase-lab, limits | the generic run shape ran (`verb` r6, r12a); a run with no pull flag was not its own measurement | same | default pull policy untested; pins make it moot | 4 |
| 8 (lab/backup.py:280-282) | `run --rm --pull=never -i --network none -v VOL:/data[:ro] --entrypoint sh` | ran as `run --rm --pull never --network none --entrypoint sh` (`verb` r4); `-i` and the `-v VOL:/data[:ro]` mounts were not probed (r9 mounts through `--mount type=volume`) | same | note the two unprobed parts | 4 |
| 9 (deploy/verify/native_defaults_inspect.py:334-350) | `run -d --mount type=volume` twice, cap-add CHOWN/SETUID/SETGID/DAC_OVERRIDE/FOWNER, cap-drop ALL, tmpfs | ran; `Mounts` carries `Source:/var/lib/containers/storage/volumes/sbr-probe-vol/_data`, `Driver:local`, `Propagation:rprivate` (`verb` r9) | same | `CapAdd` read back `[]`; see section 4 | 3 |
| 10 (deploy/verify/lifecycle_checks.py:108-122) | `create --init` with the socket bind `--mount` and `--user 0` | the create verb itself measured (`verb` r2); `--init`, the socket bind through create and `--user 0` were not probed | not measured | a create fixture on the verb probe should cover it | 1 |
| 11 (deploy/verify/native_config_metadata_inspect.py:159 and 3 more) | verify fixture `create --pull=never` with optional limits, `--read-only`, `--user 10001:10001`, `--no-healthcheck` | create with pull, network none, limits and labels measured (`verb` r2); `--read-only` measured on run (`verb2` r1); `--no-healthcheck` and the create-time `--user` unprobed | same | note the two unprobed flags | 4 |
| 12 (lab/distro-check.py:49,87) | `run -d --network NET` and `--network container:DB` | both ran; the container: form joined the first container's network namespace (r12a at 10.97.0.2, r12b at 10.97.0.3; the record shows no separate address for r12c) (`verb` r12a, r12b, r12c) | same | none | |
| 13 (lab/recovery-cleanup-check.py:26) | `run -d --pull=never` sleep fixture, network none, small limits | shape measured (`verb` r3) | same | none | |
| 14 (deploy/ci-docker.sh:82-85) | `create -p 127.0.0.1:9100:9000` offsite peers | `PortBindings` echo `{"9000/tcp":[{"HostIp":"127.0.0.1","HostPort":"19090"}]}` (`verb` r14); create itself `verb` r2 | same | none | |
| 15 (lab/disposable-storage-backup-drill.py:108) | `run -d --pull=never` storage drill | shape measured (`verb` r3, r12a) | same | none | |

### compose (rows 16 to 18)

| Inv | What the controller asks | Podman measured | Verdict | Consequence | Phase |
|---|---|---|---|---|---|
| 16 (deploy/compose.sh:76-102) | `compose --project-directory --project-name --env-file /dev/null -f compose.yaml {up --detach --build, build, pull, start, restart, ps, logs, down, exec}` | `compose config` rendered the file, exit 0: once through podman-compose 1.6.0, a rendering that shows `init`, `cgroup: host`, `network_mode: host`, `restart: unless-stopped`, `stop_grace_period: 3m` and the `create_host_path: false` binds (`probe3`), and once through the real plugin v5.8.1 against the socket (`preflight`) | not measured | `up`, `build`, `pull`, `down` and `exec` end to end were never run; the plan's compose build probe owns it | 1 |
| 17 (deploy/ci-docker.sh:20-31) | `compose ps, logs, exec` and `exec -T -e K=V` | nothing probed | not measured | the compose probe above | 1 |
| 18 (deploy/host-preflight.sh:224-226) | `compose version --short`, floor 2.20 | the admission preflight's compose query passed with plugin v5.8.1 (`preflight`); in the first pass, before that plugin was installed, the compose found on the host answered `unknown flag: --short` (`probe`) | same | client-side tooling fact, not an engine fact; pin the plugin prerequisite | 2 |

### exec (rows 19 to 27)

| Inv | What the controller asks | Podman measured | Verdict | Consequence | Phase |
|---|---|---|---|---|---|
| 19 (lab/durable_runtime.py:899, about 162 sites) | `exec [-i] DB psql -X -v ON_ERROR_STOP=1 ...` | plain exec and `exec -i` with stdin pass (`verb` r2) | same | none | |
| 20 (lab/durable_runtime.py:2111) | `exec DB pg_isready` | the exec verb measured; pg_isready itself not run | same | binary ships in the pinned images | |
| 21 (lab/run.py:292) | `exec DB sh -c '...'` with stdin data | `exec -i` with stdin measured (`verb` r2) | same | none | |
| 22 (lab/backup.py:453,529) | `exec pg_dump/pg_restore` | exec verb measured; pg_dump not run | same | none | |
| 23 (deploy/verify/native_bootstrap_inspect.py:89,189,234) | `exec --user 100:101` and `exec cid cat PATH` | `exec --user 100:101 id` printed 100 (`verb`, `verb2`); exec by name measured, exec by CID not probed | same | none | |
| 24 (deploy/verify/fenced_files_inspect.py:59,63) | `exec cid node -e CODE` | exec verb measured; the node form not run | same | none | |
| 25 (lab/data-api-check.ts:35) | `exec -i -e PGPASSWORD=PW name psql` | `-i` measured (`verb` r2); the `exec -e` flag was never probed | not measured | the verb probe should add `exec -e` | 1 |
| 26 (lab/durable_runtime.py:2242) | `exec` with a client timeout | exec measured; the timeout is client side | same | none | |
| 27 (lab/pressure_admission.py:94-96) | `exec CONTAINER cat /sys/fs/cgroup/{cpu,io,memory}.pressure` | pressure files read inside three containers (`verb` r2, `verb2` r1, `runtime`) | same | pressure admission reads work; needs `CgroupnsMode` private, which Podman reports by default (`probe3`) | 3 |

### inspect and object reads (rows 28 to 42)

| Inv | What the controller asks | Podman measured | Verdict | Consequence | Phase |
|---|---|---|---|---|---|
| 28 (lab/durable_runtime.py:676-691, 65+ sites) | `inspect NAME`, plain JSON array | formats and projection work (section 4); a missing object answers stdout `[]` and stderr `error: no such object: NAME` (`verb2`) | differs | absence text differs from Docker's `Error: No such object`; matchers must be widened | 3 |
| 29 (lab/run.py:42 and 12 more) | `inspect --format` label, State.Running, State.StartedAt, Networks IPAddress, json HostConfig | all pass (`verb` r2, r12) | same | none | |
| 30 (deploy/ci-docker.sh:59 and 6 more) | `container inspect --format '{{.Id}}\|{{.Name}}\|label\|{{.Image}}'` | `id\|/sbr-probe-r2\|<no value>\|sha256:fdaa...`; absent label renders `<no value>`, Name keeps the leading slash (`verb` r2) | same | none | |
| 31 (deploy/ci-docker.sh:51,68) | `container ls -aq --no-trunc --filter name=^/NAME$` and `--filter id=CID` | both pass with full ids (`verb` r2) | same | the leading-slash name convention holds | |
| 32 (lab/durable_runtime.py:904, 26+ sites) | `image inspect REFERENCE`, Id and RepoDigests | `Id=sha256:<64hex>`, `RepoDigests=[docker.io/library/docker@sha256:...]` carrying the pinned digest (`probe3`) | same | resolved_id admits; the missing-image text is row 55's cell and assumption (d) | 3 |
| 33 (lab/notification-check.py:138) | `image inspect --format '{{json .RepoDigests}}'` | pass (`verb`) | same | none | |
| 34 (lab/notification-check.py:132) | `images --format '{{.ID}}' REFERENCE` | answers the 12 character short id `fdaa3f3a154c`; Docker prints `sha256:` plus 64 hex (`verb`) | differs | fallback local id form differs; cosmetic for the one call site | 3 |
| 35 (lab/durable_runtime.py:373 and 4 more) | `network inspect` IPAM gateway and subnets | gateway 10.97.0.1, subnet 10.97.0.0/24, `IPAM.Driver=default` (`verb`) | same | none | |
| 36 (lab/durable_runtime.py:885) | `volume inspect VOLUME` | `{"io.sbarbase.owner":"probe"}` and driver local (`verb`) | same | labels persist | |
| 37 (lab/durable_runtime.py:681) | `volume ls --format '{{.Name}}'` | pass (`verb`) | same | none | |
| 38 (deploy/verify/lifecycle_checks.py:237) | `volume rm VOLUME` | pass (`verb`) | same | none | |
| 39 (lab/functions_egress.py:415 and 8 more) | `network ls` formats `-q`, `--quiet --no-trunc`, `--filter label=io.sbarbase.functions` (key only), `--filter name=^NAME$` | all pass (`verb`) | same | key-only label filters work | |
| 40 (lab/durable_runtime.py:614,1047,2194; lab/studio.py:247,258) | `network create --internal --label --opt com.docker.network.bridge.enable_icc=false --subnet --gateway` | create passes, `Internal`, labels, `IPAM.Driver=default` and subnet/gateway kept; `enable_icc=false` and `isolate=true` accepted then silently dropped, `Options` is `{}` (`verb`, `verb2`); `com.docker.network.bridge.name=` is honoured, default bridges are named `podman1`, `podman2`, `podman3` (`verb2`) | differs | the icc option is not delivered; `ensure_egress` (about lab/durable_runtime.py:609-619) would refuse its own network on every start; section 6 | 3 |
| 41 (lab/durable_runtime.py:640,671,2215; lab/rolling.py:527) | `network connect --alias NAME NET CONTAINER`, `network disconnect --force NET CONTAINER` | both refused in the targeted pass with `Error response from daemon: "" is not supported: invalid network mode` (`verb`); the retry without the alias on a running container answered `already connected` and `disconnect --force` passed there (`verb2`) | differs | the alias path is broken as measured; connect happens at create time or without the alias; `egress()` (about lab/durable_runtime.py:652-673) disconnects too | 3 |
| 42 (lab/durable_runtime.py:619 and 5 more) | `network rm NET` | every probe's cleanup removed its networks, leftover 0 (`verb`, `verb2`, `net`) | same | none | |

### lifecycle and daemon verbs (rows 43 to 62)

| Inv | What the controller asks | Podman measured | Verdict | Consequence | Phase |
|---|---|---|---|---|---|
| 43 (lab/durable_runtime.py:949 and 8 more) | `start CID`, `start --attach`, `start --attach --interactive` | `start` passes (`verb` r2); `--attach` and `--interactive` not probed | same | note the two unprobed flags | 4 |
| 44 (lab/durable_runtime.py:940,2710-2726) | `stop -t N`, `stop --time N`, `stop --timeout N`, `stop --time -1` | all four pass (`verb` r2); the `--time` deprecation warning comes from the pinned CLI, not the engine | same | none | |
| 45 (lab/durable_runtime.py:1861,2152) | `restart -t 10`, `restart --time 10` | both pass (`verb` r3) | same | none | |
| 46 (lab/durable_runtime.py:941 and 40+ sites) | `rm -f`, `rm CID`, `rm -fv` | `rm -f` and `rm -fv` pass (`verb`); plain `rm` of a running container refused with `cannot remove container ... as it is running - running or paused containers cannot be removed without force: container state improper` (`verb2`) | same | refused like Docker; the wording differs | 3 |
| 47 (lab/durable_runtime.py:1643,1716,1736) | `rename OLD NEW` | pass (`verb` r3) | same | none | |
| 48 (lab/durable_runtime.py:1366) | `kill -s SIGUSR1`, `kill --signal=KILL` | both pass (`verb` r3b) | same | none | |
| 49 (deploy/verify/native_factory_startup_inspect.py:461) | `wait CID` | pass, exit 137 surfaced (`verb` r3b) | same | none | |
| 50 (lab/mail-check.py:201; src/control/observe.ts:100) | `logs --tail 60`, `logs --timestamps --tail N` | both pass on a live container (`verb2` r1) | same | none | |
| 51 (inventory: not used anywhere) | `docker events` | no output covers it; the code never calls it (inventory row 51) | not measured | nothing to probe unless phase 3 adds a subscriber | |
| 52 (lab/durable_runtime.py:145; src/control/observe.ts:104) | `stats --no-stream` formats `{{.MemUsage}}`, `{{.Name}}\t{{.MemUsage}}`, `--no-trunc`, `{{json .}}` | `588KiB / 128MiB`, the tab form, `0.00%`, and json with exactly Docker's nine keys `BlockIO CPUPerc Container ID MemPerc MemUsage Name NetIO PIDs` (`verb2` r1) | same | formats identical; units and keys match | 3 |
| 53 (lab/durable_runtime.py:2131) | `update --pids-limit N DB` | pass; `pids.max` reads 64 after, `HostConfig.PidsLimit` echoes 64 (`verb2` r1) | same | the live idle-limit mechanism works | 3 |
| 54 (lab/hba_migration.py:415 and 5 more) | `cp CONTAINER:SRC DEST`, `cp SRC CONTAINER:DEST` | both directions pass; the copied file reads back (`verb2` r1); the `SRC/.` directory form not probed | same | note the directory form | 4 |
| 55 (lab/studio.py:214; lab/install_server.py:397) | `pull REFERENCE` when a pin is missing | the compat API pull was never probed; native `podman pull` of the same digest worked (`probe3`) | not measured | the verb probe should cover `docker pull` | 1 |
| 56 (deploy/verify/run.sh:31 and 3 more) | `build --iidfile --no-cache --file --build-arg --label --tag CONTEXT` | pass; Buildah ran the steps (`verb`); the iidfile itself is not in the record | same | section 7 for the Dockerfile forms | 3 |
| 57 (lab/docker_profile.py:232 and 10 more) | `info --format` variants including `{{.ID}}` | Name OSType `pc2 linux` and DockerRootDir pass (`verb`); `{{.ID}}` differs per call; `{{json .}}` carries 59 keys (`verb`, section 2) | differs | assumption (a) | 3 |
| 58 (inventory row 58: not used) | `docker version` (daemon) | unused by the controller; measured once as a probe fact, server 6.2.1 api 1.44 (`probe2`) | not measured | nothing to probe | |
| 59 (lab/build_cache.py:23-24; lab/soak.py:79) | `system df --format Type/Size/Reclaimable`, `system df -v --format '{{json .Volumes}}'` | four rows including `Build Cache 0B 0B`; the Volumes json carries Name, Scope, Size, Mountpoint (`verb`, `verb2`) | same | the Build Cache row exists, at 0 on a fresh engine | 3 |
| 60 (lab/build_cache.py:4,23) | `builder prune --force` | refused: after the CLI's legacy builder banner, `Error response from daemon: Not Found` (`verb`, `verb2`) | refused | the console's build cache clear breaks; route it to Buildah or drop it | 3 |
| 61 (lab/install_server.py:98-101) | `context inspect --format '{{(index .Endpoints "docker").Host}}'` | answered `unix:///run/podman/podman.sock` (`verb`); this reads the client's context store, not the engine | same | the installation must name the endpoint in the client config | 2 |
| 62 (lab/durable_runtime.py:136-139 and 20+ sites) | `ps` variants: `-q`/`-aq` with label, network and `name=^/NAME$` filters, `--all --no-trunc`, formats with `{{.ID}}`, `{{.Names}}`, `{{.State}}`, `{{.Status}}` | all pass, including `ps --all` and the anchored name filter (`verb`); the one template `{{.Names}} {{.Id}} {{.State}}` is refused: `can't evaluate field Id in type *formatter.ContainerContext` (`verb`) | differs | the `.Id` spelling must become `.ID`; the code site about lab/mail-check.py:214 uses it | 3 |

## 4. `docker inspect` fields

The fields of inventory section 2, with their measured Podman shape. Present-object reads unless said otherwise.

| Field | Where the controller reads it (approximate) | Podman measured |
|---|---|---|
| `Id` | about lab/durable_runtime.py:677 | the 64 hex id, no `sha256:` prefix; the cgroup scope embeds the same id as `/machine.slice/libpod-<Id>.scope/container` (`verb2`, `probe3`) |
| `Name` | about lab/kept_runtime.py:76 | `/sbr-probe-r2`, leading slash kept (`verb`) |
| `Image` | about lab/durable_runtime.py:924 | `sha256:<64hex>` of the image (`verb`) |
| `Config.Env` | about lab/durable_runtime.py:916 | the image env plus one injected `container=podman` entry (`verb2` r1) |
| `Config.Labels` | about lab/durable_runtime.py:688 | the map round-trips, `io.sbarbase.owner:probe` (`verb`, `probe3`); the compose project and service labels unmeasured (no compose up) |
| `Config.User`, `Entrypoint`, `Cmd`, `WorkingDir` | deploy/verify projections; about lab/docker_profile.py:146 | `User` echoes `100:101` (`verb2`); the rest unprobed in detail |
| `Config.Healthcheck` | about lab/lifecycle_resources.py:109 | `{"Test":["CMD-SHELL","true"],"Interval":30000000000,"Timeout":10000000000,"Retries":3}` (`verb` r2) |
| `State.Running`, `State.Status`, `State.ExitCode` | about lab/durable_runtime.py:939 | `true`, `running`, exit codes surfaced (`verb`) |
| `State.StartedAt` | about lab/install_server.py:298 | `0001-01-01T00:00:00Z` before the first start, real timestamps after (`verb` r2) |
| `HostConfig.Memory`, `MemorySwap`, `NanoCpus`, `CpuShares`, `BlkioWeight`, `PidsLimit` | about lab/combined_admission.py:60 | all echo the create flags: `Memory=536870912`, `MemorySwap=805306368`, `NanoCpus=1500000000`, `CpuShares=512`, `PidsLimit=100`, `BlkioWeight=250` (`probe3`) |
| `HostConfig.CgroupnsMode` | about lab/pressure_admission.py:88 | `private` by default and echoed (`probe3`); the `host` value of the controller's own spec unmeasured (the compose `cgroup: host` self admission never ran on Podman) |
| `HostConfig.Runtime` | about lab/docker_profile.py:134 | `oci` always, also after `--runtime crun` and `--runtime runc` (`runtime`) |
| `HostConfig.Privileged`, `SecurityOpt`, `NetworkMode`, `ReadonlyRootfs`, `RestartPolicy`, `PortBindings`, `Binds` | about lab/docker_profile.py:128-136 | `Privileged=false`, `SecurityOpt=[]` on a plain container, `NetworkMode`, `RestartPolicy {"Name":"no"}`, `PortBindings` echo (`probe3`, `verb`); `--read-only` was accepted on create (`verb2` r1) but `ReadonlyRootfs` was never read back |
| `HostConfig.CapAdd`, `CapDrop` | deploy/verify projections | `CapAdd` read `[]` on a container created with `--cap-add CHOWN --cap-add SETUID`; single measurement, re-check it (`verb` r9) |
| `HostConfig.LogConfig` | inventory section 2 | `Type: journald` on a fresh rootful engine; Docker's default there is json-file (`verb`) |
| `HostConfig.StopTimeout` | the r1 projection | absent: `map has no entry for key "StopTimeout"` although `--stop-timeout 30` was accepted on create (`verb2` r1) |
| `AppArmorProfile` | about lab/docker_profile.py:135 | empty (`verb2` r1) |
| `Mounts[]` | about lab/durable_runtime.py:944 | volume mounts carry `Type`, `Name`, `Source` under the graph root, `Destination`, `Driver: local`, `RW`, `Propagation: rprivate` (`verb` r9) |
| `NetworkSettings.Networks` | about lab/durable_runtime.py:947 | `{NET: {IPAddress}}`, iterated with the range template, ips 10.97.0.2 and 10.97.0.3 (`verb` r12) |
| image `Id`, `RepoDigests` | about lab/image_identity.py:70 | `sha256:<64hex>`; `RepoDigests` registry qualified, carrying the pinned `b1805116...` digest (`probe3`) |
| image `Config.Env` | about lab/durable_runtime.py:2278 | the full env list (`verb`) |
| network `Options` | about lab/durable_runtime.py:615 | `{}` empty: the Docker driver options are not stored (`verb`, `verb2`) |
| network `IPAM.Config[]`, `IPAM.Driver`, `Driver`, `Internal`, `Labels` | about lab/functions_egress.py:377 | gateway and subnet readable, `IPAM.Driver=default`, `Driver=bridge`, `Internal` echo, labels kept (`verb`) |
| volume `Labels` | about lab/run.py:274 | kept, json round-trip (`verb`) |

## 5. Runtime flags and limits

Measured on the full flag set container of `verb2` r1 and on `probe3`'s enforcement container, both read back from the container's host cgroup.

| Create flag | Container cgroup file, measured | Value |
|---|---|---|
| `--cpus 0.5` (r1) / `--cpus 1.5` (probe3) | `cpu.max` | `50000 100000` / `150000 100000` |
| `--cpu-shares 256` (r1) / `512` (probe3) | `cpu.weight` | `35` / `59` (Docker shares mapped to weights) |
| `--memory 128m` (r1) / `512m` (probe3) | `memory.max` | `134217728` / `536870912` |
| `--memory-swap 128m` (r1) / `768m` (probe3) | `memory.swap.max` | `0` (no swap beyond memory) / `268435456` (the difference) |
| `--pids-limit 32` (r1) / `100` (probe3) | `pids.max` | `32` / `100` |
| `--blkio-weight 300` (r1) / `250` (probe3) | `io.bfq.weight` | `default 300` / `default 250` |
| `--device-read-bps/--device-write-bps 1mb`, `--device-read-iops/--device-write-iops 10` on the real device (r1) | `io.max` | `252:0 rbps=1048576 wbps=1048576 riops=10 wiops=10` (252:0 is `/dev/dm-0`, the device behind the graph root) |
| no device flags (probe3) | `io.max` | empty; `io.weight` `default 100` in both containers |

The cgroup path is `/machine.slice/libpod-<64 hex>.scope/container`, read from the container's host pid (`probe3`, `verb2`).

Security shape, measured: `AppArmorProfile` empty (`verb2` r1); `--runtime runc` accepted on create and `HostConfig.Runtime` still reads `oci` (`runtime`); on the SELinux enforcing host a confined container reaches `/run/podman/podman.sock` only with `--security-opt label=disable`, while the plain, `:Z` and `ro,Z` socket mounts are all permission denied (`probe3`); the `:Z` attempt relabels the socket file itself to `container_file_t:s0:c898,c999`, a measured side effect (`probe3`); a checkout bind reads with `:Z` and reads read-only with `ro,Z` (`probe3`). `label=disable` is therefore what the controller's own container must run with, which the admission change encodes as `compose.podman.yaml`'s `security_opt` (`preflight`).

## 6. Networks and firewall

From `net` (two non-internal networks with explicit bridge names `sbrbrA` and `sbrbrB`) and `verb2`:

| Question | Measured answer |
|---|---|
| Are networks isolated from each other by default? | Yes: a1 on A reached a2 on A and the gateway, and pinged 1.1.1.1, but could not reach b1 on B (`net`) |
| Does a host nftables forward rule see routed container traffic? | Yes: a drop on `iifname "sbrbrA" ip daddr 1.1.1.1` stopped the container's ping and its nc to 1.1.1.1:80, counter `packets 1`; the unmatched 8.8.8.8 ping still passed (`net`) |
| Does the same rule see switched traffic inside one bridge? | Not by default: the `oifname "sbrbrA"` counter stayed 0 while a1 to a2 pinged fine (`net`) |
| Was br_netfilter loaded? | No: `/proc/sys/net/bridge/bridge-nf-call-iptables` did not exist and the probe measured `br_netfilter loaded: 0`; nft tables present were firewalld, cloudflare-warp and netavark (`net`) |
| What happens with br_netfilter on? | The probe enabled it (`bridge-nf-call-iptables=1`); the same-bridge ping then hit the drop rule (counter `packets 1`) and was isolated (`net`) |
| Does the named bridge exist in the host namespace? | Only once a container joins: before that the host had no such interfaces and zero netavark rules named them (`net`); afterwards the `iifname "sbrbrA"` counters count real packets (`net`) |
| What are the default bridge names? | `podman1`, `podman2`, `podman3` in creation order; `com.docker.network.bridge.name=` is honoured, the icc and isolate options are dropped (`verb2`) |

Consequence for `lab/functions_egress.py` and `enable_icc=false`: the egress rules the deploy script installs match bridges by `iifname` in the `inet sbarbase_functions` table (about lab/functions_egress.py:618+, names resolved at 377-399 with a `br-<id>` fallback). The measured answers say the routed half of that model holds on this engine without br_netfilter: host rules see tenant traffic leaving the bridge. Two things do not hold. First, container-to-container traffic inside one bridge is invisible to those rules unless br_netfilter is loaded, which becomes a podman-v1 host prerequisite if that path must be governed. Second, `enable_icc=false` is silently dropped (section 3 row 40), so the engine does not deliver the traffic-between-own-containers-off property that `ensure_egress` demands and checks by reading `Options` (about lab/durable_runtime.py:609-619); that reconciliation check would refuse the egress network on every start. Phase 3 owns the fix: stop asking Docker's option, keep the bridge name from the measured source, and state the br_netfilter prerequisite in phase 2's host contract.

## 7. Build

Buildah is the builder behind `docker build` through the socket (`verb`, STEP lines).

| Form | Measured | Verdict |
|---|---|---|
| the unchanged Dockerfile's `COPY --from=oven/bun:1.3.14@sha256:...` (short name plus digest) | failed, exit 125: `no stage or image found with that name`, while that image was absent from the local store (`build-names`); the same file built, exit 0 through nine steps, once the store held the pinned images (`build-warm`) | depends on the store |
| fully qualified `COPY --from=docker.io/oven/bun:1.3.14@sha256:...` and the digest-only form | both built, same image id (`build-forms` fq rows) | same |
| `COPY --from=<stage alias>` where the stage is `FROM <digest-only ref> AS bun` | failed, exit 125: `COPY --from=bun: no stage or image found with that name` (`build-forms` fq-named-stage) | refused |
| `COPY --from=docker.io/library/docker:29-cli@sha256:...` | built (`build-forms` fq-docker-cli) | same |
| `COPY --chmod=0755` | built (`build-forms` copy-chmod; `verb` STEP 2/3) | same |
| `ADD --checksum=sha256:... https://...` (about Dockerfile:13; Dockerfile:12 at main 1d42058 per the inventory) | not measured: no probe output contains an ADD line | not measured |

The cold refusal is one half of the measurement. The independent review of the build fix rebuilt the byte-exact main Dockerfile on the same machine after root's store held the pinned images, again without a TTY, and it exited 0 through all nine steps (`build-warm`, [the review's record](../evidence/podman-compatibility-2026-12-29/podman-build-warm-store-review.md)). So without a TTY Buildah fails a short name it cannot confirm, which is the case while the image is absent from the local store, and the fully qualified spelling depends on neither the local store nor a TTY. The pins are fully qualified since the control image fix (pull request 30). The `ADD --checksum` line is the compose build probe's business (plan phase 1) and stays open.

## 8. systemd units and sockets

Measured from `units` on pc2 (systemd 262), with the socket facts of `probe2`:

| Unit or path | Measured |
|---|---|
| `podman.socket` | enabled and active; `ListenStream=%t/podman/podman.sock`, `SocketMode=0660`, `DirectoryMode=0700` |
| `podman.service` | disabled, inactive; `Requires=podman.socket`, `ExecStart=/usr/bin/podman system service`; socket activated |
| `podman-restart.service` | disabled by default, inactive; oneshot, `RemainAfterExit`, `Wants=network-online.target`, `ExecStart=/usr/bin/podman start --all --filter should-start-on-boot=true` |
| `/run/podman` | `0700 root:root`; a non-root user cannot even stat the socket |
| the socket | `srw-rw----` root:root, `0660`; the `docker` group exists on pc2 (gid 986, the operator a member) |
| graph root | `/var/lib/containers` and `/var/lib/containers/storage` `0755 root:root` |
| drop-ins | `/etc/systemd/system/podman.socket.d` and `podman.service.d` do not exist; Fedora ships `TimeoutStopFailureMode=abort` through the service overrides |

What an installation must build in phase 2 (prerequisites, not an install guide): a drop-in for `podman.socket` carrying `DirectoryMode` (so `/run/podman` becomes reachable to a group) and `SocketGroup=` plus membership for the operator and the service account, because the shipped 0700/0660 root pair shuts everyone else out (measured); enabling `podman-restart.service`, since it is the thing that would apply `restart: unless-stopped` after a boot (measured disabled); and the project's service unit must require `podman.socket` and `network-online.target` instead of `docker.service`, which does not exist on this engine (deploy/sbarbase.service:4-5 requires it today). The reboot itself is phase 6 evidence.

## 9. Engine assumptions of the controller

The inventory's assumptions (a) to (h), each with its measured verdict. Phase 3 owns the fix unless the admission change already answered it.

| Assumption | Measured verdict | Owner |
|---|---|---|
| (a) the daemon `ID` is stable identity | Confirmed false: a different UUID on every call (`verb` two calls, `probe2`, raw API). The preflight's token check passes; the block device cache key (about lab/resource_policy.py:377-388) never hits; the "same daemon" digests (about lab/storage_native_authority.py:404-417) and the verify `--daemon-id` chain cannot bind identity | phase 3 first slice, engine-aware as source: `engine_identity` (lab/docker_profile.py) keys the block device cache, binds the storage material digest and feeds the verify `--daemon-id`, unit tested on measured-shaped info records; identity in receipts and evidence beyond these three users stays phase 3 |
| (b) the data root is `/var/lib/docker` and the driver allowlist | Measured: `DockerRootDir` is `/var/lib/containers/storage`, `Driver` is `overlay` (outside local-v1's list, admitted for podman-v1), `DriverStatus` carries the xfs `Supports d_type=true` rows the check reads; the device behind the root resolves (`/dev/mapper/fedora-root` to `/dev/dm-0`) and the io limits applied on `252:0` (`probe2`, `verb2`) | admission answered it; phase 3 first slice, engine-aware as source: `volume_root()` derives the volume root from the profile's data root; the second watched filesystem stays phase 3 |
| (c) cgroup paths and the controller regex | Measured: containers live at `/machine.slice/libpod-<id>.scope/container` (`probe3`, `verb2`); the docker-only regex (about lab/docker_profile.py:150-160) could not match it (`controller_identity_ambiguous` implied by the path, not run); kept_runtime's credit paths (about lab/kept_runtime.py:199-202) would credit 0, the strict side (implied). `CgroupnsMode` reads `private` by default and pressure files are readable via exec, so pressure admission works as written (`probe3`, `verb`) | the admission change validates the controller's own libpod scope under podman-v1; phase 3 first slice, engine-aware as source: kept_runtime's credit paths list the measured libpod scope beside the docker forms, so the credit follows the engine |
| (d) image identity and absence texts | Measured: `RepoDigests` carries the registry-qualified pinned digest, so `resolved_id` admits (`probe3`); absence says `no such image: <ref>: image not known` on `--pull=never` (`verb`) and `failed to find image <ref>: <ref>: No such image` on image inspect (`verb2`); neither matches `is_missing`'s exact Docker text (about lab/image_identity.py:82-91), so until widened every missing pin becomes `inspection_failure` instead of a pull | phase 3 first slice, engine-aware as source: `is_missing` anchors the three measured texts and still requires the diagnostic to name the requested reference, so a present but wrong image is never missing; the missing container text (`error: no such object`) was already matched at its one call site, lab/import_project.py |
| (e) labels and name conventions | Measured same: labels round-trip on containers, networks and volumes; key-only and value label filters, anchored `^/name$` filters all work (`verb`). The compose project and service labels are unmeasured (no compose up) | phase 4 triages the compose label check (about lab/docker_profile.py:110-112) |
| (f) restart after reboot | Measured: owned services are created without a restart flag by design; `podman-restart.service` exists, disabled by default, filtering `should-start-on-boot` (`units`); `restart: unless-stopped` renders through compose config (`probe3`, `preflight`); the reboot itself not measured | phase 2 enables the unit and rewrites the service dependency; phase 6 proves the reboot |
| (g) security expectations | Measured: `SecurityOptions` are `name=seccomp,profile=default` plus `name=selinux`, no cgroupns entry (`probe2`); `DefaultRuntime` crun with `HostConfig.Runtime` reading `oci` whatever started the container, also after explicit `--runtime runc` (`runtime`); `AppArmorProfile` empty (`verb2`); the hardening flags of the tenant tiers accepted (`verb2` r1); the confined controller needs `label=disable` (`probe3`) | the admission change rewrote the daemon checks and the controller self profile (`oci`, `label=disable`); phase 3 keeps the rest of the controller aligned with what the empty-server evidence shows |
| (h) daemon level behaviours | Measured: stats formats identical and `update --pids-limit` works (`verb2`); logs fine; `system df` has the Build Cache row (`verb`); `builder prune --force` answers Not Found (`verb2`); `events` unused (inventory); whole-daemon `network ls -q` enumeration works (`verb`); there is no daemon to restart, so live-restore assumptions are vacuous | phase 3 first slice, engine-aware as source for builder prune: under podman-v1 the console's clear reports not supported on this engine instead of failing, and it never falls back to a broader prune; the `.Id` ps template of row 62 is engine-aware as source too (`.ID`); the (a) bound evidence beyond the three routed users stays phase 3 |

## 10. Not measured and open questions

The inventory's open questions (section 6, 18 items), with where each stands after these probes:

| Inventory question | Where it stands |
|---|---|
| 1, the 20 field template on Podman | Answered, section 2: renders 20 lines; the booleans and names differ; the admission change decided the rows |
| 2, the per-call daemon `ID` | Measured differs; what replaces daemon identity in receipts is a phase 3 design question, still open |
| 3, the controller cgroup identity | Path measured; the regex fix is in the admission change; kept_runtime's credit paths stay phase 3 |
| 4, `enable_icc=false` and bridge names | Measured: option dropped, bridge name honoured, defaults `podman<N>`; the functions_egress fix is phase 3 |
| 5, `is_missing` texts | Measured; both Podman texts recorded, phase 3 widens |
| 6, the real CLI against the socket | Measured: the 20 line template passes through the real CLI; the shim cannot (section 2) |
| 7, compose on the socket | `config` measured twice; `up --detach --build` and the rest not measured, the one big phase 1 leftover |
| 8, CgroupnsMode private, pressure, live update | All three measured working (`probe3`, `verb`, `verb2`) |
| 9, SELinux on the host | Measured: `label=disable` required for the socket, `:Z` for checkout writes; the socket `:Z` relabel side effect is new; exact-mount admission under labels stays with phase 2's tests |
| 10, the block IO chain | Measured: the device behind the graph root resolves and `io.max` carries the four values on `252:0`; that the kernel enforces the rates (not just records them) is unmeasured |
| 11, `--pull=never` spellings | Both measured; the missing-image refusal is store shaped (section 3 rows 1 and 3) |
| 12, `update --pids-limit` | Measured works |
| 13, stats formats | Measured identical |
| 14, `ps --all` and name filters | Measured; the `.Id` template spelling is the one refusal |
| 15, `context inspect` | Measured answering the Podman socket from the client store; phase 2 must set it |
| 16, volume labels and `--driver local` | Measured kept; the Docker-to-Podman volume migration story stays the phase 6 runbook |
| 17, `stop --time -1` grace semantics | The flag passes; that Podman never escalates to SIGKILL before the grace ends was not timed; phase 4 or 6 gates it |
| 18, the reboot chain | Not measured; `podman-restart.service` measured disabled by default; phase 6 |

What the probes left open, beyond the inventory's list:

| Open item | Why it matters |
|---|---|
| `compose up --detach --build`, `pull`, `down`, `ps`, `logs`, `exec` on the Podman socket | rows 16 and 17; every later phase assumes the launcher verbs |
| whether the compose project and service labels land on the controller container | the controller self admission requires them (about lab/docker_profile.py:110-112) |
| `docker pull` through the compat API | the three install paths (row 55) |
| `exec -e VAR=VALUE` | the TypeScript checks pass env on exec (row 25) |
| `create --init` and the socket bind through create | the lifecycle verifier container (row 10) |
| `--network host` with `cgroupns host` for the controller itself | probe3's attempt used an invalid `--pull=none` and never reached the engine; the controller's `cgroup: host` spec is unmeasured end to end |
| `CapAdd` reading back `[]` | one measurement (`verb` r9); re-check before phase 3 relies on either reading |
| DNS resolution between containers | the probe's nslookup answered `write to '10.97.x.1': Message too large`, a probe artifact; alias and name resolution on Podman networks is unknown |
| `cp SRC/. CONTAINER:DEST` (directory contents form) | the storage tools use it (row 54) |
| `HostConfig.CgroupnsMode host` readback | the controller spec needs it; only the `private` default was read |
| the socket label after a `:Z` mount | the probe relabelled `/run/podman/podman.sock` to `container_file_t`; phase 2's socket stat checks must expect it |

## 11. Sources

All in [docs/evidence/podman-compatibility-2026-12-29](../evidence/podman-compatibility-2026-12-29/README.md), written 2026-12-29; the evidence names used above in bold:

- `probe`: `podman-probe.out`, the first pass; brought up `podman.socket`, measured the shim and the rootless facts; its engine answers are superseded by probe2 and its r1 never started.
- `probe2`: `podman-probe2.out`, the rootful socket, the raw API JSON, the 20 field format through the real CLI, the read only verbs, the shim, the rootless facts and the storage mount.
- `probe3`: `podman-probe3.out`, limits enforced in the container cgroup, image identity, the SELinux socket and checkout cases, main's preflight answer, podman-compose config.
- `verb`: `podman-verb-probe.out`, the targeted verb pass; r1 lost to the `/dev/null` probe bug; networks, volumes, exec, inspect formats, ps, lifecycle, info, system, build.
- `verb2`: `podman-verb-probe2.out`, the authoritative second pass: the full flag set on a real container, stats, update, cp, logs, the classified error texts, the four network option forms, connect and disconnect.
- `net`: `podman-net-probe.out`, cross-network isolation, host nftables visibility of routed traffic, br_netfilter absent then enabled, named bridges, the cleaned nft table.
- `runtime`: `podman-runtime-probe.out`, crun 1.31 package facts, `HostConfig.Runtime` reading `oci` under the default, `--runtime crun` and `--runtime runc`.
- `units`: `podman-units.out`, the three systemd units verbatim, the 0700 `/run/podman`, the 0660 socket, the absent drop-in directories.
- `preflight`: `podman-preflight-run.out`, the admission change's preflight and the Compose plugin v5.8.1 against the Podman socket.
- `build-names`: `podman-build-short-names.out`, the log tail of the first build attempt through the host's compose provider (`podman-build-start`), the unchanged Dockerfile failing under Buildah at a short-name `COPY --from` with the image absent from the store.
- `build-warm`: `podman-build-warm-store-review.md`, the same file building once the store held the images (a review observation, not a probe script).
- `build-forms`: `podman-build-forms.out`, the fully qualified, digest-only, stage alias and chmod build forms.
- Every output has its script in the same directory, showing the exact argv of the row: the probe files carry the output's name without extension, except that `podman-units.out` comes from `podman-units-probe` and `podman-build-short-names.out` from `podman-build-start`.
- `docker-inventory.md`: the source inventory, rows 1 to 62, fields, assumptions (a) to (h) and the open questions.
- The plan's phase 1: [the Podman engine plan](plans/2026-12-29-podman-engine-plan.md); the admission decision: [the host contract](HOST-PREFLIGHT.md).
