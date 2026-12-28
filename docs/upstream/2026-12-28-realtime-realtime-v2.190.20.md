# Upstream update: realtime public.ecr.aws/supabase/realtime:v2.190.20

- Date: 2026-12-28
- Component: realtime (lab/realtime-image.lock.json)
- Previous pin (rollback): `public.ecr.aws/supabase/realtime:v2.144.0` at `sha256:d97bf891884ef035a5068f01e2ea1ce0e9649c21c19ab14a91d70fcfea3b03d4`
- New pin: `public.ecr.aws/supabase/realtime:v2.190.20` at `sha256:c03efad6d4911c7e55aeeb295528371a627a3ae6be88a19144f3ed243650c6bc`

## What changed

Staged on 2026-12-28, from v2.144.0 to v2.190.20, the version upstream ships in its docker compose on master that day (verified first-hand from `docker/docker-compose.yml` on 2026-12-28). The motivation is security: the coordination security brief of 2026-12-28 reports the pinned v2.144.0 inside a published advisory range.

- GHSA-2rcv-vpjw-5g6c, high: cross-tenant access to private channels; vulnerable from v2.29.7 up to v2.146.0, so both the staged v2.144.0 and the previously deferred v2.145.3 are inside it, and v2.190.20 is past it.

This entry supersedes the [2026-10-19 deferral of v2.145.3](2026-10-19-realtime-realtime-v2.145.3.md), which waited on the same live gate; `stage` names this release separately, so the deferral entry stays as history.

Honest limits. The global GitHub advisories endpoint returned not found for this id on 2026-12-28, because it is a repository advisory. On 2026-12-29 it was read first-hand from the upstream repository's published advisories (`repos/supabase/realtime/security-advisories` through the GitHub API): GHSA-2rcv-vpjw-5g6c is high with the range `>= 2.29.7 and < 2.146.0`, and the four older advisories of that repository stop at 2.137.14 or below, so none reaches v2.144.0. The digest proof is first-hand: both tags were resolved against public.ecr.aws with the same request `lab/upstream_watch.py` makes, and the previous digest reproduces the lock exactly. The release-by-release changelog review of the range v2.144.1 to v2.190.20 stays part of the adoption review.

## Affected surfaces

Realtime only, in each environment that turns it on (`lab/realtime-image.lock.json`, a flat lock). Realtime creates a replication slot per environment, migrates the `realtime` schema at start, and serves Postgres Changes and Broadcast through the gateway, where the cross-tenant advisory lands. The partition-management concern the deferral entry recorded still applies across the wider range: the migrating start runs with a superuser login (`realtime_start` in `lab/durable_runtime.py`) and later `realtime.messages` partitions are created as the ordinary `<e>_realtime` login, so what the new image attempts on existing and new partitions belongs in the live gate. SQL bootstrap, HBA authority, Auth, REST and Storage surfaces do not change.

## Breaking changes and migrations

Realtime runs schema migrations at startup in every environment database that runs it, so an image rollback alone is not a way back for those environments. The brief names no declared breaking change for the range; the per-release list is completed in the adoption review.

## Rollback

Revert the adoption change, or put this exact previous pin back in lab/realtime-image.lock.json and
run `/usr/bin/python3 lab/pin_update.py verify`. Do not restage it: `stage`
refuses a version that already has a review entry.

```json
{
  "tag": "public.ecr.aws/supabase/realtime:v2.144.0",
  "id": "sha256:d97bf891884ef035a5068f01e2ea1ce0e9649c21c19ab14a91d70fcfea3b03d4",
  "digests": [
    "public.ecr.aws/supabase/realtime@sha256:d97bf891884ef035a5068f01e2ea1ce0e9649c21c19ab14a91d70fcfea3b03d4"
  ]
}
```

The way back for an environment that runs Realtime is the restore of that environment's database from the backup taken before the change, because the migrated `realtime` schema is what an older image may refuse. Restores discard writes made after the backup, so a maintenance window with writes paused applies, as the [currency plan](../engineering/plans/2026-10-14-upstream-currency.md) requires; if the previous image does not start on the migrated schema, the step is blocked until an equivalent way back exists, as the plan states for A3.

## Decision

Staged, not adopted. The live gate has NOT run: no Docker Engine host was available. The owner's workstation must stay unloaded, and pc2 provides podman behind a Docker-compatible CLI that other work shares, so no live qualification of this image happened anywhere. This change must not be released before the live gate runs. The gate, per the policy and the A3 step: the full Python and Bun suites, the live checks against the new pin (schema migrations, a replication slot per environment, Postgres Changes and Broadcast through the gateway, partition creation by the non-superuser login, and the image rollback on a migrated schema), and an adversarial review of the affected scope. The advisory id and its range were read first-hand from the upstream repository's published advisories on 2026-12-29 (see Honest limits).
