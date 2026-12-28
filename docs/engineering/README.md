# Engineering notebook

Detailed notes written while each mechanism was built and tested. They are dated, precise and sometimes superseded by a later note; the header of each note says when it was recorded. Read the matching [explain page](../README.md#explain-why-it-works-this-way) first for the plain version, and [status](../reference/status.md) for what holds today. Terms are defined in the [glossary](../reference/glossary.md).

Continuity notes for coding agents are in [handoff](handoff/README.md). The chronological project log is [checkpoints](checkpoints.md).

## Current development contract

Start with the [project goal](../../PROJECT_GOAL.md), [product and portability plan](plans/2026-10-03-product-and-portability-plan.md), [execution method](plans/2026-10-03-gauntlet-execution-method.md), [native placement identity](plans/2026-10-03-native-placement-identity.md) and [scoped evidence ledger](gauntlet-ledger.json). The ledger includes immutable local packet references; those raw packets are not distributed as public evidence. Accepted fragments do not establish complete native placement or production readiness. [Project layout](../reference/project-layout.md) explains the source and documentation structure.

- [Capability registry bindings](CAPABILITY-REGISTRY-BINDINGS.md): what the registry pins by SHA-256, the refresh procedure for a changed bound file and the guard test that fails while a binding is stale.

- [Original configured Cron and HTTP effects](reviews/2026-10-04-native-cron-effects.md): accepted bounded effects, source identity, preservation and cleanup; broader native/recovery/security gates remain open.

- [Streaming backup transport](reviews/2026-10-04-streaming-backup-transport.md): accepted offline transport regressions and atomic-publication limits; historical patched-candidate refusals remain recorded.

- [Patched PostgreSQL observations](reviews/2026-10-04-patched-postgres-observations.md): accepted finite image/configuration/public-script observations and native direct configuration-volume preservation; no server, key-provider or recovery acceptance.

- [Factory data, whole configuration and root key source](reviews/2026-10-04-native-root-key-source.md): accepted fixed public inventories, whole-root prepared baseline handoff and 28 root-key source tests; source-only scope, with later native filesystem evidence recorded separately; provider/startup and recovery remain unaccepted.

- [Native root key filesystem](reviews/2026-10-04-native-root-key-filesystem.md): accepted private publication, two fresh read-only guards and positive retained key-volume handoff; provider/server/Vault/recovery remain unaccepted.

- [Private diagnostic FIFO mechanics](reviews/2026-10-04-private-diagnostics-fifo.md): accepted 32 synthetic outcomes and 436 independent checks in one detached helper; the later bridge is recorded separately, with vendor grammar, candidate startup and recovery still unaccepted.

- [Synthetic diagnostics across containers](reviews/2026-10-04-private-diagnostics-bridge.md): accepted three native writer/receiver cases and 2671 saved-public bindings, with exact seven-helper/two-volume cleanup; vendor startup and recovery remain unaccepted; later live-prefix evidence is assessed separately.

- [Live checkpoints and isolated credentials](reviews/2026-10-04-live-diagnostics-and-credentials.md): accepted finite three-case live-prefix proof and a separate native password filesystem handoff; actual vendor startup, authentication and complete recovery remain unaccepted.

## Architecture and control plane

- [ARCHITECTURE-REVIEW](ARCHITECTURE-REVIEW.md): the original foundation review, options and acceptance gates.
- [CONTROL-PLANE](CONTROL-PLANE.md): catalog roles, management HTTP, management Auth and key issuance.
- [PERSISTENT-ROUTING](PERSISTENT-ROUTING.md): routing records, maintenance flag, revisions and placement.
- [EDGE-FUNCTIONS](EDGE-FUNCTIONS.md): one edge-runtime per environment, its mounts and networks, deploy versions and the gateway path.
- [FUNCTIONS-NETWORK-ISOLATION](FUNCTIONS-NETWORK-ISOLATION.md): why Functions left the shared runtime network, the environment and outbound networks, how Functions reach the shared Storage through a host listener that sets the tenant, and the planned live check.
- [REALTIME](REALTIME.md): one Realtime per environment, its login and its superuser window, and the socket path through the gateway.
- [OPTIONAL-SERVICES](OPTIONAL-SERVICES.md): the Services page of an environment, how memory and last use are measured, hints for unused services and the On demand mode.
- [SIGNING-ROTATION](SIGNING-ROTATION.md): the session revocation of a signing key rotation, why it runs as the Auth login and not the superuser, and its bounds under the operation lock.
- [DATABASE-ACCESS](DATABASE-ACCESS.md): turning direct database access on with its grants outside the operation lock, opening the developer login without a tenant holding it up, and one supervisor child per environment for every console change.
- [EXTERNAL-DATABASE](EXTERNAL-DATABASE.md): the TLS database listener a Cloudflare Hyperdrive or other external service reaches through a tunnel, its per-environment opt-in, guard and private certificate authority.
- [SCHEDULED-JOBS](SCHEDULED-JOBS.md): `cron` and `net` compatibility schemas per environment, the scheduler login that runs jobs as the developer, the scheduler process, the outgoing request policy, and what stays different from pg_cron and pg_net.
- [DATA-API-SCHEMAS](DATA-API-SCHEMAS.md): exposed schemas per environment, kept in the environment's own database and applied by a PostgREST pre-config function, the guard against a missing schema taking the API down, and what was measured.
- [STUDIO-INTEGRATION](STUDIO-INTEGRATION.md): specification for one upstream Studio per environment (on-demand path implemented; see the update at its top).
- [DESIGN-REFERENCE-SUPABASE](DESIGN-REFERENCE-SUPABASE.md): Supabase dashboard screenshots used as a visual reference.

## Provisioning and crash safety

- [PROVISIONING](PROVISIONING.md): durable local provisioning jobs and the worker.
- [PROVISIONING-RECEIPTS](PROVISIONING-RECEIPTS.md): effect receipts and why unknown outcomes block replay.
- [WORKER-EFFECT-OWNERSHIP](WORKER-EFFECT-OWNERSHIP.md): the worker lock surviving into the provisioning process.
- [EFFECT-GUARDIAN](EFFECT-GUARDIAN.md): parent-bound guardian with a deadline and group cleanup.
- [NATIVE-OUTCOME-RECOVERY](NATIVE-OUTCOME-RECOVERY.md): completion witness that recovers a lost acknowledgment.
- [PREFLIGHT-RECOVERY](PREFLIGHT-RECOVERY.md): bounded requeue of interruptions proven to be before any mutation.
- [ACTIVE-PREFLIGHT-CRASH](ACTIVE-PREFLIGHT-CRASH.md): a real supervisor SIGKILL during preflight.
- [PROVISIONING-INSPECTION](PROVISIONING-INSPECTION.md): the read-only inspector for unresolved effects.
- [PROVISIONING-MUTATION-MAP](PROVISIONING-MUTATION-MAP.md): every mutation boundary and the SQL integration gate.
- [PARTIAL-DATABASE-CRASH](PARTIAL-DATABASE-CRASH.md): state left by interruption between SQL phases.
- [FRESH-WORKER-LIFECYCLE](FRESH-WORKER-LIFECYCLE.md): the full worker, SQL, Auth, REST and Storage lifecycle test.
- [PUBLISHED-ENVIRONMENT-RESUME](PUBLISHED-ENVIRONMENT-RESUME.md): restarting published environments without reprovisioning.

## SQL fencing

- [DATABASE-OPERATION-FENCING-DESIGN](DATABASE-OPERATION-FENCING-DESIGN.md): design constraints for fencing across databases.
- [SQL-OPERATION-FENCE](SQL-OPERATION-FENCE.md): database-local operation tokens and tombstones.
- [SQL-PAIR-REVOCATION](SQL-PAIR-REVOCATION.md): sequential two-database revocation prototype.
- [GUARDED-PROVISIONING-SQL](GUARDED-PROVISIONING-SQL.md): the guarded adapter around the provisioning SQL path.
- [RECEIPT-BOUND-SQL](RECEIPT-BOUND-SQL.md): SQL authority bound to the exact worker receipt.
- [SQL-DEADLINES](SQL-DEADLINES.md): REST statement and transaction deadlines per environment.

## Connection rules (HBA) and container generations

- [HBA-OPERATION-AUTHORITY-DESIGN](HBA-OPERATION-AUTHORITY-DESIGN.md): the authority protocol for writing connection rules.
- [ATOMIC-HBA-REPLACEMENT](ATOMIC-HBA-REPLACEMENT.md): complete-file replacement and stale request rejection.
- [SOURCE-HBA-INTEGRATION](SOURCE-HBA-INTEGRATION.md): the authority protocol wired into startup and the worker.
- [WORKER-HBA-CRASH](WORKER-HBA-CRASH.md): two native worker interruption cases.
- [HBA-LEGACY-ADOPTION-DESIGN](HBA-LEGACY-ADOPTION-DESIGN.md) and [HBA-LEGACY-ADOPTION](HBA-LEGACY-ADOPTION.md): adopting a retained database into the protocol.
- [TARGET-HBA-WRITERS](TARGET-HBA-WRITERS.md): inventory of every writer of `pg_hba.conf`.
- [CONTAINER-GENERATION-MIGRATION](CONTAINER-GENERATION-MIGRATION.md): replacing a database container under a journal, crash-tested.

## Gateway and load

- [GATEWAY-OVERLOAD](GATEWAY-OVERLOAD.md): per-environment and total admission, streaming.
- [FAIR-SHARE-ADMISSION](FAIR-SHARE-ADMISSION.md): a guaranteed share plus borrowed room, and the saturation notice.
- [INVITATIONS](INVITATIONS.md): inviting people into an organization, and the only path that creates a management account.
- [GATEWAY-DRAIN](GATEWAY-DRAIN.md): in-process pause lease and drain.
- [REST-CANCELLATION](REST-CANCELLATION.md): REST cancellation and retained admission.
- [SUSTAINED-OVERLOAD](SUSTAINED-OVERLOAD.md): sustained arrival probe and service admission.
- [SDK-LOAD](SDK-LOAD.md): managed-gateway SDK workload checkpoints.

## Resources and admission

- [RESOURCE-POLICY](RESOURCE-POLICY.md): tiers, CPU and IO limits and placement accounting (design record; implemented in 0.1.0, see the changelog).
- [RESOURCE-ADMISSION](RESOURCE-ADMISSION.md): memory and disk checks before allocation.
- [PRESSURE-ADMISSION](PRESSURE-ADMISSION.md): cgroup pressure thresholds.
- [CONNECTION-BUDGET](CONNECTION-BUDGET.md): per-login connection limits.
- [NOISY-NEIGHBOR](NOISY-NEIGHBOR.md): one bounded neighbouring-environment SQL probe.
- [COMBINED-RUNTIME](COMBINED-RUNTIME.md): starting source and target placements together.

## Recovery and placement

- [RECOVERY-EXPORT](RECOVERY-EXPORT.md): the encrypted per-environment export.
- [SOURCE-FENCING](SOURCE-FENCING.md): closing a source database and its service logins.
- [INDEPENDENT-RESTORE](INDEPENDENT-RESTORE.md): restore to a separate engine, verification and cutover rehearsal.
- [WHOLE-CLUSTER-RESTORE](WHOLE-CLUSTER-RESTORE.md): design for rebuilding the database cluster from a backup run onto a chosen image (upstream currency P3), not built yet.
- [TARGET-LIFECYCLE](TARGET-LIFECYCLE.md): starting and stopping the retained moved target.

## Mail, notifications and operations

- [ENVIRONMENT-EMAIL](ENVIRONMENT-EMAIL.md): per-environment Auth mail through an operator SMTP relay (design record; implemented in 0.1.0).
- [OPERATOR-NOTIFICATIONS](OPERATOR-NOTIFICATIONS.md): operator events by email or signed webhook (design record; implemented in 0.1.0).
- [UPSTREAM-UPDATE-POLICY](UPSTREAM-UPDATE-POLICY.md): the binding rules for changing a pinned upstream image.
- [UPDATE-CHANNEL](UPDATE-CHANNEL.md): signed releases, classification from the diff, console requests, the health-gated confirmation and hold, snapshots and the way back (unit tests and the CI cases on a clean machine; bounded VM rehearsal recorded on 2026-09-26; independent public-server acceptance open).
- [LOCAL-RELEASE-CHECK](LOCAL-RELEASE-CHECK.md): the one-command source gate for a development machine or a second machine, its opt-in pre-push hook and the single-step version bump, and what a passing run does not prove.
- [Upgrades without an outage: study](plans/2026-10-23-upgrades-without-outage.md): why every release stops every tenant today, what others do, and the five phases proposed; numbers in it are targets.
- [HANDOVER](HANDOVER.md): the in-place handover of the console process on by default from 0.8.0 (`SBARBASE_HANDOVER=0` turns it off); unit and two-process tests only.
- [upgrades-known-limits](upgrades-known-limits.md): every accepted limit of the upgrade work (kept containers, proxy retry, graceful stop, handover, rolling replacement, database window), its consequence and what would close it.

## Reviews

- [alternatives-product](reviews/alternatives-product.md): existing multi-project Supabase projects and licenses.
- [supabase-feasibility](reviews/supabase-feasibility.md): component feasibility and pinned Auth scan.
- [security-operations](reviews/security-operations.md): adversarial security and operations review.
- [capacity-method](reviews/capacity-method.md): how capacity would be measured.
- [distribution-bootstrap](reviews/distribution-bootstrap.md): the Supabase PostgreSQL distribution probe.
- [durable-runtime](reviews/durable-runtime.md): the durable upstream runtime experiment.
- [shared-storage](reviews/shared-storage.md): one Storage process for several tenants.
- [storage-recovery](reviews/storage-recovery.md): database and object recovery rehearsal.
- [independent-restore](reviews/independent-restore.md): separate-cluster restore gate.
- [upstream-management](reviews/upstream-management.md): dedicated management Auth and the composed API.
- [legacy-adoption-review](reviews/legacy-adoption-review.md): adversarial review of legacy HBA adoption.
- [target-and-deployment-review](reviews/target-and-deployment-review.md): recovery target, adoption, restore and deployment.
- [deployment-tooling-review-2](reviews/deployment-tooling-review-2.md): TLS termination, unit install and server acceptance.
- [three-topics-redteam](reviews/three-topics-redteam.md): acceptance criteria for resources, mail and notifications.

## Plans

- [plans](plans/README.md): current October contracts and dated historical plans. September milestone ordering is retained as history; current priorities are defined above.
