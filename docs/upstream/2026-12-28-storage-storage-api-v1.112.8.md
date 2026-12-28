# Upstream update: storage public.ecr.aws/supabase/storage-api:v1.112.8

- Date: 2026-12-28
- Component: storage (lab/storage-image.lock.json)
- Previous pin (rollback): `public.ecr.aws/supabase/storage-api:v1.83.3` at `sha256:2cea04f1ec8f174521f79382334ea3a97959b1a6770be30c6d6bc4a9e2779428`
- New pin: `public.ecr.aws/supabase/storage-api:v1.112.8` at `sha256:7f7f2b14b0e47b30fecc79fc46603f56d411c930a474109429c68b7da5ed4ba4`

## What changed

Staged on 2026-12-28, from v1.83.3 to v1.112.8, the version upstream ships in its own docker compose on master that day (verified first-hand from `docker/docker-compose.yml` on 2026-12-28: storage-api v1.112.8, gotrue v2.200.0, realtime v2.190.20, postgrest v14.18; our REST pin already equals v14.18, so REST stays). The motivation is security: the coordination security brief of 2026-12-28 reports v1.83.3 inside four published advisory ranges.

- GHSA-fgvp-cqg6-q8h2, critical: RLS bypass through the reserved JWT role `none`; vulnerable ranges up to v1.89.8.
- GHSA-3m3f-pjv4-x2fp, high: an upload URL can read any bucket; vulnerable ranges up to v1.89.9.
- GHSA-96wh-5j83-x95c, high: signed URLs forged with unrelated trusted keys; vulnerable below v1.105.0.
- GHSA-2p28-q2vx-mw6w, medium: S3 signature replay; vulnerable ranges up to v1.84.13.

Honest limits. The global GitHub advisories endpoint returned not found for these ids on 2026-12-28, because they are repository advisories. On 2026-12-29 all four were read first-hand from the upstream repository's published advisories (`repos/supabase/storage/security-advisories` through the GitHub API) with the ranges above: critical `<= 1.89.8`, high `<= 1.89.9`, high `< v1.105.0`, medium `<= 1.84.13`. The two other advisories of that repository (both critical) stop at 1.80.1 and do not reach v1.83.3. The digest proof is first-hand: both the previous tag and the new tag were resolved against public.ecr.aws with the same request `lab/upstream_watch.py` makes, and the previous digest reproduces the lock exactly. The release-by-release changelog review of the whole range v1.84.0 to v1.112.8 stays part of the adoption review; this entry records why the pin moves. As the policy states, existing evidence cannot be transferred to a changed image, so the proofs recorded for v1.83.3 do not carry to this pin.

## Affected surfaces

The one shared, tenant-aware Storage process from `lab/storage-image.lock.json`, the widest blast radius of any service: every environment's Storage pauses while it restarts. Tenant migrations run at startup in every environment database (the `storage` schema) and multitenant migrations in `storage_metadata`; which migrations the range after 0074 adds is completed in the adoption review. The restore barrier (`lab/restore_barrier.py`) admits a Storage container by its object writer settings; whether v1.112.8 keeps them is part of the live gate. SQL bootstrap, HBA authority, Auth and REST surfaces do not change: the image is Storage only.

## Breaking changes and migrations

The image migrates schemas at startup, in `storage_metadata` and in every environment database, so the move is one-way: since the ahead-migration guard (v1.80.0) an older process refuses a tenant that a newer one migrated, and an image rollback alone is not a way back. The brief names no declared breaking change for the range; the per-release list is completed in the adoption review.

## Rollback

Revert the adoption change, or put this exact previous pin back in lab/storage-image.lock.json and
run `/usr/bin/python3 lab/pin_update.py verify`. Do not restage it: `stage`
refuses a version that already has a review entry.

```json
{
  "tag": "public.ecr.aws/supabase/storage-api:v1.83.3",
  "id": "sha256:2cea04f1ec8f174521f79382334ea3a97959b1a6770be30c6d6bc4a9e2779428",
  "digests": [
    "public.ecr.aws/supabase/storage-api@sha256:2cea04f1ec8f174521f79382334ea3a97959b1a6770be30c6d6bc4a9e2779428"
  ]
}
```

The policy's pin table records Storage as one-way: the way back is a restore, not an image swap. A backup and restore drill comes first, before the change is installed anywhere: take and verify a backup of `storage_metadata`, every environment database and the objects, and drill the restore. The restore runs with Storage stopped and the database alone (the P4 procedure); it returns each database to the moment of the backup and discards writes made after it, so a maintenance window with writes paused applies, as the [currency plan](../engineering/plans/2026-10-14-upstream-currency.md) requires.

## Decision

Staged, not adopted. The live gate has NOT run: no Docker Engine host was available. The owner's workstation must stay unloaded, and pc2 provides podman behind a Docker-compatible CLI that other work shares, so no live qualification of this image happened anywhere. This change must not be released before the live gate runs. The gate, per the policy and the plan: the full Python and Bun suites, the live checks against the new pin (tenant migrations on every environment, uploads, signed URLs, the restore barrier's admission of the new container, the P4 drill that migrates forward, fails back and restores), and an adversarial review of the affected scope. The four advisory ids and their ranges were read first-hand from the upstream repository's published advisories on 2026-12-29 (see Honest limits).
