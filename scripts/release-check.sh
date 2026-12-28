#!/usr/bin/env bash
# The local release gate: one command that runs the source suites in order, on a
# development machine or a second machine, and stops at the first failing step.
#   sh scripts/release-check.sh          full: every Bun and Python suite
#   sh scripts/release-check.sh --quick  the fast suites, no Docker, no git metadata
#   sh scripts/release-check.sh --list   print the steps and exit
# It proves the unit level only. The live gate, sh deploy/verify/run.sh and the
# probes in lab/README.md, is separate.
set -euo pipefail
cd "$(dirname "$0")/.."

list=false
quick=false
for flag in "$@"; do
    case $flag in
        --list) list=true ;;
        --quick) quick=true ;;
        *) printf 'Refusing unknown flag: %s\nusage: sh scripts/release-check.sh [--quick] [--list]\n' "$flag" >&2
           exit 2 ;;
    esac
done

root_dependencies()    { bun install --frozen-lockfile; }
website_dependencies() { bun install --cwd website --frozen-lockfile; }
typecheck_ui()         { bun run typecheck:ui; }
typecheck_control()    { bun run typecheck:control; }
build_ui()             { bun run build:ui; }
bun_tests()            { bun test; }
website_build()        { (cd website && bun run build); }
website_tests()        { (cd website && bun test); }
python_tests() {
    if [ "$quick" = true ]; then
        status=0
        # Fast suites only: no Docker and no git metadata. A pattern with no file on
        # this branch, test_registry_bindings.py today, is skipped, not a failure.
        for pattern in 'test_doc*.py' 'test_capability_registry.py' 'test_plan_acceptance.py' 'test_registry_bindings.py'; do
            found=''
            for file in lab/$pattern; do
                if [ -f "$file" ]; then found=1; fi
            done
            if [ -z "$found" ]; then
                printf 'No file matches %s on this branch; skipping it.\n' "$pattern"
                continue
            fi
            /usr/bin/python3 -m unittest discover -s lab -p "$pattern" || status=1
        done
        return "$status"
    fi
    /usr/bin/python3 -m unittest discover -s lab -p 'test_*.py'
}

run_step() {  # name, the command that runs this step alone, the function that runs it
    if [ "$list" = true ]; then
        printf '%s: %s\n' "$1" "$2"
        return
    fi
    printf '\n==> %s\n' "$1"
    if ! "$3"; then
        printf 'Step failed: %s\nRun that step alone: %s\n' "$1" "$2" >&2
        exit 1
    fi
}

python_hint="/usr/bin/python3 -m unittest discover -s lab -p 'test_*.py'"
if [ "$quick" = true ]; then
    python_hint="/usr/bin/python3 -m unittest discover -s lab -p 'test_doc*.py' && /usr/bin/python3 -m unittest discover -s lab -p 'test_capability_registry.py' && /usr/bin/python3 -m unittest discover -s lab -p 'test_plan_acceptance.py' && /usr/bin/python3 -m unittest discover -s lab -p 'test_registry_bindings.py'"
fi

if [ "$list" = true ]; then
    printf 'The steps of sh scripts/release-check.sh, in order:\n'
else
    if [ "$quick" = true ]; then printf 'Release check, quick mode.\n'; else printf 'Release check, full mode.\n'; fi
fi

run_step 'root dependencies'    'bun install --frozen-lockfile'                root_dependencies
run_step 'website dependencies' 'bun install --cwd website --frozen-lockfile'  website_dependencies
run_step 'typecheck:ui'         'bun run typecheck:ui'                         typecheck_ui
run_step 'typecheck:control'    'bun run typecheck:control'                    typecheck_control
run_step 'build:ui'             'bun run build:ui'                             build_ui
run_step 'bun tests'            'bun test'                                     bun_tests
run_step 'website build'        '(cd website && bun run build)'                website_build
run_step 'website tests'        '(cd website && bun test)'                     website_tests
run_step 'python unit tests'    "$python_hint"                                 python_tests

if [ "$list" = true ]; then
    exit 0
fi
printf '\nProved: the source suites above, unit level only. Not proved: a running server; the live gate is sh deploy/verify/run.sh and the probes in lab/README.md.\n'
