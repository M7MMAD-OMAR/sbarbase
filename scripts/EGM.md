# Scripts

## Overview

`scripts/` holds four scripts. [scripts/telegram-test-json.sh](./telegram-test-json.sh) runs the tests that cover the Telegram sign-in: three Bun test files by default, plus six Python unittest modules in `lab/`. All runner output goes to stderr; the summary line goes to stdout. [scripts/release-check.sh](./release-check.sh) is the local release gate: one command that runs the source suites in order and stops at the first failing step. [scripts/install-git-hooks.sh](./install-git-hooks.sh) opts a checkout into the pre-push gate kept at `.githooks/pre-push`. [scripts/bump-version.py](./bump-version.py) sets the release version in the three files that carry it.

`TELEGRAM_FULL=1` widens the run to every Bun test and every lab Python test. The script's own header marks that run as heavy and names `pc2 run bash scripts/telegram-test-json.sh` as the way it is run on the owner's second machine; nothing else in the repository depends on that machine.

Run the gate as `sh scripts/release-check.sh`: full mode runs every Bun and Python suite, `--quick` keeps the fast Python suites and needs no Docker, `--list` prints the steps. It proves the unit level only; the live gate is `sh deploy/verify/run.sh` and the probes in lab/README.md. The pre-push hook runs the quick mode when a push moves main or a tag. `/usr/bin/python3 scripts/bump-version.py <version>` edits the version line only; a release also updates README.md, README.ar.md, the status pages and the changelogs by hand. The unit tests of both tools sit beside the other suites: lab/test_release_check.py stubs `bun` on a temporary PATH entry, so no real step runs, and lab/test_bump_version.py runs the tool on temporary copies of the three real files.

## Interface

- [scripts/telegram-test-json.sh:top level] Bash CLI that runs the Telegram sign-in tests and their suites; output contract is exactly one JSON line `{"total":N,"failed":N,"skipped":N}` as the last stdout line, everything else on stderr.
- [scripts/telegram-test-json.sh:top level] Exit status is nonzero when any test failed or no test ran; zero only when at least one test ran and none failed.
- [scripts/telegram-test-json.sh:TELEGRAM_FULL] Environment flag `TELEGRAM_FULL=1` runs every Bun test and every lab Python test instead of the named files.
- [scripts/telegram-test-json.sh:bun_files] Default Bun targets: `tests/sign-in.test.ts`, `tests/auth-config.test.ts`, `tests/settings-validation.test.ts`.
- [scripts/telegram-test-json.sh:py_modules] Default Python unittest modules run in `lab/`: `test_auth_settings`, `test_auth_config_registry`, `test_telegram_custom_provider`, `test_docs_bilingual`, `test_docs_links`, `test_doc_references`.
- [scripts/release-check.sh:run_step] Bash CLI under `set -euo pipefail`, run from the repository root; nine steps in order: root dependencies, website dependencies, typecheck:ui, typecheck:control, build:ui, bun tests, website build, website tests, python unit tests, each announced by `==> <step>` on stdout.
- [scripts/release-check.sh:--list] `--list` prints every step with the command that runs it alone and exits 0; `--quick` limits the Python step; any other flag prints `Refusing unknown flag: <flag>` and the usage to stderr and exits 2.
- [scripts/release-check.sh:python_tests] Full mode runs `/usr/bin/python3 -m unittest discover -s lab -p 'test_*.py'`; quick mode runs the patterns test_doc*.py, test_capability_registry.py, test_plan_acceptance.py and test_registry_bindings.py one after another.
- [scripts/release-check.sh:run_step] A failing step prints `Step failed: <step>` and `Run that step alone: <command>` to stderr and exits 1.
- [scripts/install-git-hooks.sh:top level] POSIX sh script: marks .githooks/pre-push executable, runs `git -C <checkout> config core.hooksPath .githooks`, then prints what was installed, the skip for one push (`SBARBASE_SKIP_HOOK=1 git push ...`) and the undo (`git config --unset core.hooksPath`).
- [scripts/bump-version.py:main] CLI: `scripts/bump-version.py <version>` sets the version; `--check` prints each file's version and exits 1 when they disagree; `--check` with a version, or no argument at all, is an argparse error.
- [scripts/bump-version.py:report] With `--check`, prints one `<file>: <version>` line per file, then `All three files carry <version>.` or the disagreement sentence; returns True only when all three agree.
- [scripts/bump-version.py:versions] versions(root) reads the version of package.json, release.json and deploy/capabilities/registry.json; an unreadable file or a missing version stops with `Cannot read the version of the three files`.

## Invariants

- [scripts/telegram-test-json.sh:set -u] The script runs under `set -u`; an unset variable reference aborts it.
- [scripts/telegram-test-json.sh:top level] All test runner output is redirected to stderr; stdout carries only the final summary line.
- [scripts/telegram-test-json.sh:total] JUnit counting walks leaf `testcase` elements only, so nested suites are not counted twice; a Bun case is failed on a `failure` or `error` child and skipped on a `skipped` child.
- [scripts/telegram-test-json.sh:bad] A Python case counts as failed when it fails, errors or is an unexpected success.
- [scripts/telegram-test-json.sh:bun_status] A runner that exits nonzero without a failing case still fails the run: `failed` is forced to 1 when `bun_status` or `py_status` is nonzero and no case failed.
- [scripts/telegram-test-json.sh:top level] A failed `bun install` is ignored (`|| true`) and does not fail the run.
- [scripts/release-check.sh:run_step] Stops at the first failing step; no later step runs.
- [scripts/release-check.sh:--quick] Quick mode changes the Python step only; the eight install, typecheck, build and Bun steps run the same way in both modes.
- [scripts/release-check.sh:python_tests] In quick mode a pattern with no file on the branch is skipped with a notice, not a failure; one failing pattern fails the step even when a later pattern passes.
- [scripts/install-git-hooks.sh:top level] The hook never runs until a checkout opts in; the opt-in changes one file mode and one git configuration entry, and no remote.
- [scripts/bump-version.py:bump] Refuses a version that is not three numbers, one not newer than the carried version (compared as three numbers), and any bump while the three files disagree; these refusals write nothing.
- [scripts/bump-version.py:bump] Each file must hold exactly one `"version": "<carried>"` line; every file is checked before the first one is written, so a file failing it stops the bump with nothing written.

## Side Effects

- [scripts/telegram-test-json.sh:work] Creates a temporary directory with `mktemp` and removes it on exit via an EXIT trap; `bun.xml` and `py.json` are written inside it.
- [scripts/telegram-test-json.sh:top level] Changes the shell working directory to the repository root, `cd "$(dirname "$0")/.."`.
- [scripts/telegram-test-json.sh:top level] Reads the environment variable `TELEGRAM_FULL`.
- [scripts/telegram-test-json.sh:top level] When `node_modules` is missing, runs `bun install --frozen-lockfile` at the repository root and `bun install --cwd website --frozen-lockfile`, output to stderr.
- [scripts/telegram-test-json.sh:bun_files] Spawns `bun test` with `--reporter=junit --reporter-outfile=$work/bun.xml`.
- [scripts/telegram-test-json.sh:py_modules] Spawns `/usr/bin/python3` inside `lab/` to run the unittest modules, or `unittest discover` with pattern `test_*.py`, writing results to `$work/py.json`.
- [scripts/telegram-test-json.sh:top level] Spawns a final `/usr/bin/python3` merge step that reads `bun.xml` and `py.json` and prints the JSON summary to stdout.
- [scripts/release-check.sh:top level] Changes the shell working directory to the repository root, `cd "$(dirname "$0")/.."`.
- [scripts/release-check.sh:root_dependencies] Runs `bun install --frozen-lockfile` at the root and `bun install --cwd website --frozen-lockfile`, then the package scripts typecheck:ui, typecheck:control and build:ui, `bun test`, and in website/ `bun run build` and `bun test`.
- [scripts/release-check.sh:python_tests] Spawns `/usr/bin/python3 -m unittest discover` in lab/ once in full mode and once per pattern in quick mode.
- [scripts/release-check.sh:run_step] Step announcements, the mode line and the closing `Proved:` statement go to stdout; a failed step's two lines go to stderr.
- [scripts/install-git-hooks.sh:top level] Sets the executable bit on the checkout's .githooks/pre-push, then runs `git -C <checkout> config core.hooksPath .githooks` on the checkout the script lives in, whichever directory it is run from.
- [scripts/bump-version.py:versions] Reads package.json, release.json and deploy/capabilities/registry.json under the script's own repository root, which the `root` argument of the tests overrides.
- [scripts/bump-version.py:write] Each file is replaced in one step: the new text goes to a `.staging` sibling that then replaces the file; on any error the staging file is removed.
- [scripts/bump-version.py:bump] Prints `<file>: <old> -> <new>` per file, then names the six pages a release also updates by hand: README.md, README.ar.md, docs/reference/status.md, docs/reference/status.ar.md, CHANGELOG.md, CHANGELOG.ar.md.

## Verification

- Run: `bun test`
