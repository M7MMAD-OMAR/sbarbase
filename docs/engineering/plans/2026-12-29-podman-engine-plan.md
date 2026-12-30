# Podman as a container engine, with Docker kept: the migration plan

Recorded 2026-12-29 on the owner's decision of that day: move Sbarbase from Docker to Podman completely, and offer both engines if that can be done without two code paths. This plan states what is true today, what Podman does and does not improve here, how both engines are offered, the phases with their evidence, the agent tracks that execute them and the skills each track uses. Status: since 2026-12-29 the control image builds on both builders (fully qualified image references), and the admission branch of phase 2 (preflight, `lab/docker_profile.py`, `deploy/compose.sh`, `compose.podman.yaml`) is built as source and passes its checks and reviews; the service unit and the installer detection of phase 2 are built as source and merged (the unit renders the podman-v1 engine lines, `supervise` checks the podman.socket handoff read-only, and `deploy/server-acceptance.sh` detects either engine); the first slice of phase 3, the controller's own engine assumptions, is engine-aware as source with its unit suites green on the second machine: one stable engine identity behind `engine_identity` for the block device cache key, the storage material digest and the verify `--daemon-id` (assumption (a)), the volume root derived from the profile's data root (assumption (b)), the libpod cgroup credit path (assumption (c)), the measured absence texts and the injected `container=podman` environment entry (assumption (d) and section 4 of the compatibility table), and the `.ID` ps template plus the builder prune clear reported unsupported under podman-v1 (rows 60 and 62); the networks, the second watched filesystem and the duplicated `def docker()` helpers of phase 3 are not built yet; nothing under `podman-v1` is proven yet.

## What is true today

- One engine contract. `local-v1` admits a rootful local Docker Engine through `/var/run/docker.sock` with `/var/lib/docker` as its data root, and refuses every other engine ([host admission contract](../HOST-PREFLIGHT.md)). `deploy/host-preflight.sh` implements it in shell and `lab/docker_profile.py` in the controller; both refuse an unknown profile.
- The controller speaks Docker. The image copies the `docker:29-cli` binary, `compose.yaml` binds the Docker socket into it, the supervisor starts the pinned Supabase services as sibling containers with the Docker CLI, and `deploy/compose.sh` runs `docker --host unix://$socket compose`. `deploy/sbarbase.service` requires `docker.service` and adds the `docker` group.
- The word is everywhere. About 5,650 mentions of `docker` in about 410 files: 278 under `lab/`, 49 under `deploy/`, 11 under `src/`, 7 under `tests/`, 5 under `ui/`, 3 under `website/src/` and 57 under `docs/guides`, `docs/reference` and `docs/explain`. The test suites gate on `shutil.which('docker')`. A `def docker()` helper is defined again in more than 30 lab files.
- The evidence base is Docker. The gauntlet ledger, `deploy/verify/run.sh`, the acceptance scripts and both VM rehearsals ([empty server](../../../lab/vm-rehearsal.sh), [Docker install](../../../lab/vm-docker-rehearsal.sh)) ran on Docker Engine only.
- October scoped Podman and stopped. [Part B of the container install plan](2026-10-17-container-install-and-site-docs.md) lists what a Podman profile must prove and names rootless Podman as a later scope. This plan executes that part.

## Is Podman better here

| Topic | Docker Engine | Podman | What it means for Sbarbase |
|---|---|---|---|
| Runtime speed | the host kernel | the same kernel | No gain to expect: both run the same pinned images under the same cgroups. Container start is slightly faster with Podman's default `crun`. |
| Daemon | one root daemon that is always running | none; a command starts and stops. `podman.socket` exists only for the API | One fewer always-running root process. The socket the controller binds stays root-equivalent in rootful Podman, so the High finding of the December audit moves only with rootless. |
| Rootless | possible, rarely used | the main design | The real security gain. Deferred here: phase 7. |
| SELinux | not the default | enforcing on Fedora and RHEL, with labels on bind mounts | Podman is the natural engine on Fedora-family hosts, once the labels are measured. |
| Compose | first class | `docker compose` against `podman.socket`, or `podman compose` | Every Compose feature used here is measured first: phase 1. |
| Restart after a reboot | the daemon applies the policy | `podman-restart.service` applies it | Needs its own evidence. |
| CLI and API | the standard | implements both | Why one code path can serve two engines. |

Verdict: Podman is not faster for this product, and it is not safer while it runs rootful. It is worth adopting because it removes the daemon, fits Fedora and RHEL hosts, opens the rootless path later, and it is the engine of the second machine the project tests on. Adopting it as a second profile costs an existing installation nothing.

## How both engines are offered

One code path, two named profiles. The controller keeps the Docker CLI and the Docker API because Podman implements both. The differences live in three places: admission, the facts a profile carries, and the documentation.

| | `local-v1` (existing) | `podman-v1` (new) |
|---|---|---|
| Engine | rootful Docker Engine | rootful Podman with `podman.socket` |
| Socket | `/var/run/docker.sock` | `/run/podman/podman.sock` |
| Data root | `/var/lib/docker` | the Podman graph root, `/var/lib/containers/storage` by default |
| Compose | `docker compose` | `docker compose` against the Podman socket, or `podman compose` |
| Reboot | restart policy applied by the daemon | `podman-restart.service` |
| SELinux | refused | measured in phase 1, then admitted or refused by what the rehearsal shows |
| Service unit | `deploy/sbarbase.service` | a drop-in or a variant that does not require `docker.service` |

The names `SBARBASE_DOCKER_PROFILE`, `SBARBASE_DOCKER_SOCKET` and `SBARBASE_DOCKER_DATA_ROOT` stay. They are the stable inputs of every installed server and of the baked validator, and they name the Docker API profile, which Podman also answers to. The engine is selected by the profile value. A rename would break the installed unit file and gain nothing.

## Phases, each with its evidence

1. **Measure, change nothing.** On the second development machine (Podman 6.2): what `docker info` answers to the preflight's 20-field format through `podman.socket`, with the real `docker:29-cli` binary and with the `podman-docker` shim; which Docker CLI verbs, flags and `docker inspect` fields the controller uses, from an inventory of the source, each tried against Podman; `docker compose config` and a build of `compose.yaml` (the `ADD --checksum` line, `cgroup: host`, `network_mode: host`, `init`, `stop_grace_period`, bind mounts with `create_host_path: false`); a restart after `podman-restart.service` boots; the SELinux labels on the socket and checkout bind mounts. Output: [the compatibility table](../PODMAN-COMPATIBILITY.md), one row per verb, flag and field and the measured answer. Every later phase reads this table.
2. **Admission.** A `podman-v1` branch in `deploy/host-preflight.sh` and in `lab/docker_profile.py`, carrying its socket, data root and engine facts; `deploy/compose.sh` selects the Compose invocation from the profile; the service unit no longer requires `docker.service` under Podman; the installer detects either engine and names the missing one. Gate: the source-only checks of the host contract (`test_host*.py`, `lab/host_caller_checks.py`, `sh -n`), new negative and positive cases for the new profile, and the same journey against the fake executables.
3. **Controller compatibility.** Every place that assumes the daemon: the storage root behind the data-root mount and the block IO device lookup (`lab/resource_policy.py`), image identity and `--pull=never`, the project and service labels inspected before recovery, the security profile fields of `docker info`, leftover runtime cleanup, the AppArmor and seccomp expectations. Each becomes engine-aware behind the profile, or phase 1 shows it already compatible. In the same pass the duplicated `def docker()` helpers collapse into one shared lab module, which is where the engine switch lives. Gate: the existing suites plus one test per changed assumption.
4. **Tests on a Podman host.** The gates change from "is `docker` on PATH" to "is an admitted engine available". The 25 Python tests that fail on the second machine today are triaged one by one: a defect of this migration, a defect of the test, or environment (no systemd unit, no git metadata). Gate: the triage table, then the suites' result on the Podman host with every former environment failure either passing or named.
5. **Documentation and website.** An install guide for Podman in English and Arabic beside [the Docker guide](../../guides/docker.md), the host admission contract extended with the `podman-v1` rows, the status and readiness pages, the website install page and the agent skill text. The rule from October stays until phase 7 is proven: the site never suggests rootless Podman.
6. **Empty-server evidence.** Both VM rehearsals on the second machine: Podman on a Fedora Cloud image and Docker on Ubuntu 26.04. Each runs install from a bare image, `check`, `up`, `bootstrap`, a first project, a reboot that brings the service back and the smoke check. The Docker run is also the second-machine rehearsal the three staged service pins wait for ([pull request #24](https://github.com/M7MMAD-OMAR/sbarbase/pull/24)): Storage first, and only after a backup and restore drill. Then the migration of an existing server: a rehearsed runbook (backup, install Podman, restore, admit), because Docker volumes do not become Podman volumes by themselves.
7. **Rootless Podman, gated on measurement.** The control plane needs the cgroup v2 controllers for its IO limits, the host network, the storage disk and its ports. Rootless changes each one: delegated controllers under the user slice, ports above the unprivileged start, storage under the home directory, a socket per user. A third profile, `podman-rootless-v1`, is designed only after these facts are measured. This is where the root-equivalent socket finding actually closes.

Not in this plan: the owner's real server. It moves to Podman only by the phase 6 runbook, after that runbook's rehearsal, and on the owner's word.

## Agent tracks

At most three agents alive at a time on the workstation. Every command that executes project code runs on the second machine. Each track works in its own worktree and branch, keeps its run outside the source, and ends with an independent review from a fresh context before it merges.

| Track | Phase | Scope | Engine mode | Skills |
|---|---|---|---|---|
| T1 Measure | 1 | read-only probes on the second machine; the compatibility table | `audit` | sbar-pc2, graft |
| T2 Admission | 2 | `deploy/host-preflight.sh`, `deploy/compose.sh`, `lab/docker_profile.py`, `deploy/sbarbase.service`, `lab/install_server.py`, `test_host*.py` | checkpoint | sbar-checkpoint, verification-before-completion |
| T3 Controller | 3 | the lab runtime modules that call the engine, the shared engine module, `src/` where it names the daemon | checkpoint | sbar-checkpoint, graft |
| T4 Tests | 4 | the test gates, the triage table, the fixtures | checkpoint | sbar-checkpoint, systematic-debugging |
| T5 Docs | 5 | guides, explain, reference, the website, the skill text, both languages | checkpoint | sbar-arabic-content |
| T6 Evidence | 6 | the VM rehearsals, the migration runbook, the staged pins' live gate | checkpoint | sbar-pc2 |

Order: T1 alone first, because every later track reads its table. Then T2, T3 and T4 in parallel on disjoint paths. T5 once T2 and T3 have named their inputs. T6 when the second machine has the memory for a virtual machine.

## Releases

- v0.13.12 (2026-12-29): the December audit delivery, before this plan.
- After phases 2 to 5 pass: Podman admitted for new installations, Docker unchanged. A minor version, because it adds an engine.
- After phase 6: the staged service pins and the migration runbook, each in its own release.

## Gates that stay

Honest claims only. A profile that passes its source checks is admitted source, not a supported installation; "supported" is said only after phase 6 for that engine. Nothing here weakens a refusal: the `local-v1` refusals keep their reasons, and `podman-v1` refuses with its own.
