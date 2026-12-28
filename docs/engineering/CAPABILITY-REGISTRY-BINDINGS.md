# Capability registry bindings

Recorded 2026-12-28, after the catalog drift below. `deploy/capabilities/registry.json`
pins 15 files by SHA-256 in its `bindings` array: the pinned upstream source
record and bundle, the image locks, `compose.yaml`, the host profile, the
catalog and placement control sources, the native cron fixture and the
registry and evidence schemas. `checked_bindings` in
`deploy/verify/capability_registry.py` refuses every registry load and every
proof while any recorded digest differs from the file, so one stale binding
breaks `lab/test_capability_registry.py`, `lab/test_plan_acceptance.py` and
every acceptance command at once. The contract itself is defined in
[the capability contract README](../../deploy/capabilities/README.md).

## Refresh procedure

1. Hash the changed file: `sha256sum <bound path>`.
2. Record that digest on the matching binding in
   `deploy/capabilities/registry.json`, in the same commit as the file change
   when the change is deliberate (commit `5c6f84e` did this for
   `catalog-schema`).
3. Treat the registry edit as an intentional contract change: changing a
   binding requires registry review and fresh evidence, per
   [the capability contract README](../../deploy/capabilities/README.md).

A proof binds `bindings_sha256`, the digest of the canonical bindings array,
so every proof stops verifying after a refresh and must be produced again
against the new bindings. All acceptance and production rows are unproven
today, so a refresh currently invalidates no recorded evidence. The catalog
changes shipped in 0.13.0 and 0.13.10 (commits `297a638`, `230693f`,
`1601b8f`) drifted without a refresh: every release tag from v0.13.0 to
v0.13.11 still records the stale `catalog-schema` digest, so
`checked_bindings` blocked every proof. The binding was refreshed after
0.13.11; that refresh is unreleased source, and no release tag contains it.

## Guard

`python3 -m unittest lab.test_registry_bindings` loads the registry, hashes
every bound file and fails with one message naming each stale binding id,
its path, the recorded and actual SHA-256 and the refresh command. It reads
files only: no Docker, network or test execution. Run it after changing any
bound file, and before a release, with the focused verifier regressions
listed in the capability contract README.
