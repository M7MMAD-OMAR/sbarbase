# Upstream update: auth public.ecr.aws/supabase/gotrue:v2.200.0

- Date: 2026-12-28
- Component: auth (lab/images.lock.json)
- Previous pin (rollback): `public.ecr.aws/supabase/gotrue:v2.197.0` at `sha256:1736a63078f5922b198c4cbe50f80ab9a2d3b54fe8b7b6cfb2e9dc5dbbc12c6b`
- New pin: `public.ecr.aws/supabase/gotrue:v2.200.0` at `sha256:d802683e59043f37d2e08be01cdbdc496f0003d971b0baff6963060180cc601e`

## What changed

Staged on 2026-12-28, from v2.197.0 to v2.200.0, the version upstream ships in its docker compose on master that day (verified first-hand from `docker/docker-compose.yml` on 2026-12-28). The motivation is security: the coordination security brief of 2026-12-28 reports v2.197.0 inside two published advisory ranges.

- GHSA-3vm6-7667-4q5h, high: OAuth 2.1 access token validation flaw; vulnerable below v2.200.0.
- GHSA-r7g6-jjgr-mh3q, high: account takeover of partially confirmed accounts; vulnerable ranges up to v2.198.0.

Honest limits. The global GitHub advisories endpoint returned not found for these ids on 2026-12-28, because they are repository advisories. On 2026-12-29 both were read first-hand from the upstream repository's published advisories (`repos/supabase/gotrue/security-advisories` through the GitHub API): GHSA-3vm6-7667-4q5h is high with the range `< 2.200.0`, GHSA-r7g6-jjgr-mh3q is high with the range `<= v2.198.0`, and the four older advisories of that repository stop below v2.197.0. The digest proof is first-hand: both tags were resolved against public.ecr.aws with the same request `lab/upstream_watch.py` makes, and the previous digest reproduces the lock exactly. The release-by-release changelog review of v2.198.0 to v2.200.0 stays part of the adoption review. The OAuth 2.1 validation advisory also matters beyond the fix itself: the planned F2 feature (an optional OAuth 2.1 server per environment) depends on this line being correct.

## Affected surfaces

Auth surfaces from `lab/images.lock.json`, component `auth`: every environment's Auth and the management realm share this one image, so both restart with the move, and the management login path (`lab/live-management-auth.ts`, MFA challenge and verify) runs against it too. GoTrue signs environment JWTs that REST, Storage, Realtime, the Functions main service and the gateway verify, so a token-validation change is visible to every service. Sign-in providers, SMTP configuration and the SDK revocation retry belong to the live gate, as step A4 of the [currency plan](../engineering/plans/2026-10-14-upstream-currency.md) lists them. SQL bootstrap and HBA authority do not change.

## Breaking changes and migrations

GoTrue runs schema migrations at startup in every environment database and in the management realm's Auth database, so an image rollback alone is not a way back. The brief names no declared breaking change for v2.198.0 to v2.200.0; the per-release list is completed in the adoption review.

## Rollback

Revert the adoption change, or put this exact previous pin back in lab/images.lock.json and
run `/usr/bin/python3 lab/pin_update.py verify`. Do not restage it: `stage`
refuses a version that already has a review entry.

```json
{
  "tag": "public.ecr.aws/supabase/gotrue:v2.197.0",
  "id": "sha256:1736a63078f5922b198c4cbe50f80ab9a2d3b54fe8b7b6cfb2e9dc5dbbc12c6b",
  "digests": [
    "public.ecr.aws/supabase/gotrue@sha256:1736a63078f5922b198c4cbe50f80ab9a2d3b54fe8b7b6cfb2e9dc5dbbc12c6b"
  ]
}
```

The way back is the backup restore, because the migrations touched every environment database and the management realm's Auth database: `lab/upgrade.py` takes those backups before the move, and the management database backup (P2) must exist before any Auth adoption runs. Restores return each database to the moment of the backup and discard writes made after it, so a maintenance window with writes paused applies, as the [currency plan](../engineering/plans/2026-10-14-upstream-currency.md) requires.

## Decision

Staged, not adopted. The live gate has NOT run: no Docker Engine host was available. The owner's workstation must stay unloaded, and pc2 provides podman behind a Docker-compatible CLI that other work shares, so no live qualification of this image happened anywhere. This change must not be released before the live gate runs. The gate, per the policy and the A4 step: the full Python and Bun suites, the management MFA fixture, sign-in providers, SMTP, the SDK revocation retry, the fresh worker and known-refusal checks against the new pin, and an adversarial review of the affected scope. The two advisory ids and their ranges were read first-hand from the upstream repository's published advisories on 2026-12-29 (see Honest limits); no id in this entry rests on the brief alone.
