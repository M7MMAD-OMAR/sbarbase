# The local release check

Recorded 2026-12-28, after the audit that found a stale capability binding in every release from v0.13.0 to v0.13.11. The test workflows had left GitHub Actions in October 2026, by decision, and since then the Bun suite ran only at release time and the Python suite ran almost nowhere between releases. This gate moves that first line of defense onto the machine that has the checkout. Nothing runs on a third-party service; GitHub Actions stays out.

## What it runs

`sh scripts/release-check.sh` is one command from the repository root. It runs each step in order and prints its name before it starts: frozen `bun install` at the root and in `website/`, `bun run typecheck:ui`, `bun run typecheck:control`, `bun run build:ui`, `bun test`, the website build and tests, and the Python unit tests (`/usr/bin/python3 -m unittest discover -s lab`). It stops at the first failing step, says which step failed and how to run that step alone. `--quick` limits the Python part to the suites that need no Docker and no git metadata; `--list` prints the steps and exits.

Two companions keep a release honest. The pre-push hook is opt-in: `sh scripts/install-git-hooks.sh` points this checkout's `core.hooksPath` at `.githooks`, so pushes of `main` or a tag run the quick check first, and `SBARBASE_SKIP_HOOK=1` skips it for one push, loudly. `/usr/bin/python3 scripts/bump-version.py 0.13.12` sets the version in `package.json`, `release.json` and `deploy/capabilities/registry.json` together with a text edit of the version line only; `--check` reports a disagreement. The unit tests beside the other suites cover both tools: `lab/test_release_check.py` and `lab/test_bump_version.py`.

## Where it runs

A development machine, or a second machine with a checkout, Bun and `/usr/bin/python3`: the frozen installs are the only network use, and the quick mode needs no Docker. A push of `main` or a tag from an opted-in checkout carries the same gate.

## What it does not prove

Unit level only. A passing run says the source suites pass on one machine; it does not prove live behavior, install paths or release acceptance. The live gate stays `sh deploy/verify/run.sh`, the bounded Docker verifier, and the probes in [lab/README.md](../../lab/README.md); the workflow in [CONTRIBUTING.md](../../CONTRIBUTING.md) still requires live evidence when a change touches the runtime.
