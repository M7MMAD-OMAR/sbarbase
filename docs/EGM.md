# Documentation

## Overview

This directory holds the sbarbase documentation, split by what the reader needs: explain pages for why the system works this way, guides for how to do something, reference pages for facts to look up, a decision register, and the engineering notebook of dated designs, crash tests, reviews, plans and checkpoints. Also kept here are the generated diagrams, the console design record and the assets of the documentation site.

The documentation covers one system: sbarbase runs operations for many Supabase projects on one server, including tested backup, restore and upgrade workflows. A client (called an organization in the code) owns projects, each project has environments such as production and staging, and the environment is the unit of isolation, move and restore.

Caveat carried from the README: reader guides describe current workflows, while the engineering notebook and checkpoint records are dated history; older release descriptions are not current operating instructions.

Two records of 2026-12-28 state the procedures behind the release tooling: [CAPABILITY-REGISTRY-BINDINGS.md](./engineering/CAPABILITY-REGISTRY-BINDINGS.md), what deploy/capabilities/registry.json pins by SHA-256, how a changed bound file is refreshed and the guard test that fails while a binding is stale, and [LOCAL-RELEASE-CHECK.md](./engineering/LOCAL-RELEASE-CHECK.md), the one-command source gate in scripts/release-check.sh, its opt-in pre-push hook and the single-step version bump. The plans index starts with the [Podman engine plan](./engineering/plans/2026-12-29-podman-engine-plan.md) of 2026-12-29, status planned: Podman as a second named engine beside Docker through one code path, with nothing under it built. That plan's phase 1 output is [PODMAN-COMPATIBILITY.md](./engineering/PODMAN-COMPATIBILITY.md), the measured Docker-versus-Podman answer of every CLI verb, flag and engine field the controller uses, one row each, read by every later phase of the migration; it records measurements, not support. The README, the status page and the changelog header, in English and Arabic, name 0.13.12 as the released version, and lab/test_doc_versions.py fails when any of them names another release than package.json declares.

docs/evidence/ holds JSON written by live probes and cited by the status page, and is not indexed.

Human-readable introduction: [README.md](./README.md).

## Subdirectories & Boundaries

- [diagrams](./diagrams/EGM.md): The 13 explanatory diagrams of the sbarbase docs, each generated twice by build.py as an English SVG and a mirrored Arabic SVG; edit the script, never the SVGs.
