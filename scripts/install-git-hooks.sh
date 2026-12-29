#!/bin/sh
# Opt this checkout into the pre-push gate: git then runs .githooks/pre-push
# before every push made from this checkout. Nothing outside the checkout and
# no remote is touched; the hook never runs until a checkout opts in.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
chmod +x "$root/.githooks/pre-push"
git -C "$root" config core.hooksPath .githooks
printf 'Installed: git runs .githooks/pre-push before every push from this checkout.\n'
printf 'It runs the quick release check when main or a tag is pushed.\n'
printf 'Skip one push with: SBARBASE_SKIP_HOOK=1 git push ...\n'
printf 'Undo the opt-in with: git config --unset core.hooksPath\n'
