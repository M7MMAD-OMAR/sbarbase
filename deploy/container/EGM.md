# Control-Plane Container Entrypoint

## Overview

`deploy/container` holds the container entrypoint [start.sh](./start.sh), a POSIX
sh script that runs inside the control-plane container with the repository
checkout mounted at the same path as on the host. It runs the upgrade guard,
installs dependencies and pinned images, then hands over to the foreground
supervisor, which the container restart policy keeps alive.

## Interface

- [deploy/container/start.sh:start.sh] Entrypoint script: validates `SBARBASE_ROOT`, refuses a mismatched environment, runs the upgrade guard, then `exec`s `lab/dev.py` with the caller's arguments (`"$@"`) as the foreground supervisor.

## Invariants

- [deploy/container/start.sh:set -eu] `set -eu`: the script aborts on any unset variable or non-zero command exit.
- [deploy/container/start.sh:SBARBASE_ROOT] `SBARBASE_ROOT` must name the checkout; the script changes into it or exits before any other step.
- [deploy/container/start.sh:check] A mismatched endpoint, root or mount is refused before any upgrade or provisioning action (`docker_profile.py check`).
- [deploy/container/start.sh:guard.py] The upgrade guard runs first, before any code of the version the checkout holds; the upgrade's own copy `.lab/upgrades/guard.py` is used when present, else `lab/upgrade_guard.py`.
- [deploy/container/start.sh:guard.py] A guard refusal exits the script and the container restart policy tries again; while an upgrade waits for its health checks it may move the checkout back, so the steps below run the previous version.
- [deploy/container/start.sh:check] The profile check and runtime selection run again after the guard, because recovery may have selected an older runtime with different profile capabilities.
- [deploy/container/start.sh:SBARBASE_GUARDED] `SBARBASE_GUARDED` is exported as `1` before dependency installation and the supervisor handover.

## Side Effects

- [deploy/container/start.sh:SBARBASE_ROOT] Reads `SBARBASE_ROOT` from the environment and exports `SBARBASE_GUARDED=1`.
- [deploy/container/start.sh:docker_profile.py] Spawns `/usr/bin/python3 /usr/local/lib/sbarbase/docker_profile.py check` and `runtime "$PWD"` twice, before and after the upgrade guard.
- [deploy/container/start.sh:guard.py] Spawns `/usr/bin/python3` on `.lab/upgrades/guard.py` when present, else `lab/upgrade_guard.py`.
- [deploy/container/start.sh:bun install] Runs `bun install --frozen-lockfile`, installing dependencies from the lockfile.
- [deploy/container/start.sh:install_server.py] Runs `lab/install_server.py images` to install pinned images.
- [deploy/container/start.sh:dev.py] Replaces itself via `exec` with `/usr/bin/python3 lab/dev.py "$@"` as the foreground supervisor, kept alive by the container restart policy.

## Verification

- Run: `bun test`
