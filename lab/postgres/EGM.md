# Lab Postgres

## Overview

This directory holds one SQL script, [pgmq-after-create.sql](./pgmq-after-create.sql), adapted from the pinned Supabase Postgres 17.6.1.166 image. It runs as the after-create hook of the `pgmq` extension and scopes extension ownership to the current database instead of one upstream project role.

The script replaces `pgmq.drop_queue` with a patched version that detaches queue relations from the extension before dropping them, and replaces `pgmq.create` so new ordinary queues are detached as well. This keeps user queues in nightly logical backups as independent objects. It then transfers ownership of every pgmq object to the database's derived owner role and registers `pgmq.meta` as extension configuration data, so queue discovery metadata survives native logical dumps.

The upstream `drop_queue` patch is backwards compatible with pgmq 1.4.4 and should be removed once physical backups are used everywhere.

## Interface

- [lab/postgres/pgmq-after-create.sql:pgmq.drop_queue] Replacement plpgsql function `pgmq.drop_queue(queue_name TEXT) RETURNS BOOLEAN`: checks extension membership in the catalogs, detaches owned queue relations, drops the queue and archive tables, deletes the `pgmq.meta` row and, for partitioned queues, the partman `part_config` rows, and returns TRUE.
- [lab/postgres/pgmq-after-create.sql:pgmq.create] Replacement of `pgmq.create(queue_name TEXT) RETURNS VOID`: calls `pgmq.create_non_partitioned`, then detaches the queue's q table, a table and msg_id_seq sequence from the pgmq extension.
- [lab/postgres/pgmq-after-create.sql:do] Anonymous `do` block, the script's entry point: version branched for pgmq 1.4.4 versus 1.5.1 and later, transfers pgmq object ownership, and registers `pgmq.meta` in the extension's dump configuration.

## Invariants

- [lab/postgres/pgmq-after-create.sql:pgmq.drop_queue] `ALTER EXTENSION pgmq DROP TABLE` or `DROP SEQUENCE` runs only when `pg_class`, `pg_depend` and `pg_extension` show the relation still belongs to pgmq; checked separately for the q table, its msg_id_seq sequence and the a table.
- [lab/postgres/pgmq-after-create.sql:do] The owner role is derived from the database name: databases matching `e_` plus 24 hex characters get the database name plus `_developer`, all others get `postgres`.
- [lab/postgres/pgmq-after-create.sql:do] Detach and reattach of `drop_queue` is version branched: pgmq 1.4.4 uses the no-argument signature, 1.5.1 and later use `pgmq.drop_queue(TEXT)`.
- [lab/postgres/pgmq-after-create.sql:do] The `pg_depend` ownership loop raises an exception naming the object class when pgmq owns an object outside `pg_type`, `pg_proc` and `pg_class`.
- [lab/postgres/pgmq-after-create.sql:do] The `extconfig` append runs only when the `pgmq.meta` oid is not already listed, keeping the hook idempotent.
- [lab/postgres/pgmq-after-create.sql:do] The existing-queue detach loop inspects only catalogs, never tenant-replaceable helper functions.
- [lab/postgres/pgmq-after-create.sql:pgmq.drop_queue] Code after the membership checks must stay identical to upstream (comment: NO CHANGES PAST THIS POINT).
- [lab/postgres/pgmq-after-create.sql:pgmq.drop_queue] The patch exists because nightly logical backups detach user queues from pgmq; it is backwards compatible with 1.4.4 and should be removed once physical backups are used everywhere.

## Side Effects

- [lab/postgres/pgmq-after-create.sql:do] Sets `search_path` to the empty string with `set_config` at the start and restores the original `search_path` at the end.
- [lab/postgres/pgmq-after-create.sql:do] Runs `ALTER EXTENSION pgmq DROP FUNCTION` and `DROP FUNCTION` on `pgmq.drop_queue`, then adds the patched function back to the extension.
- [lab/postgres/pgmq-after-create.sql:do] Sets `pg_extension.extowner` to the derived owner role, then alters the owner of every owned pgmq type, function and relation via a `pg_depend` loop.
- [lab/postgres/pgmq-after-create.sql:do] Appends `pgmq.meta` to `pg_extension.extconfig` and an empty condition to `extcondition`, so queue discovery metadata is preserved in native logical dumps.
- [lab/postgres/pgmq-after-create.sql:do] Detaches every existing pgmq-owned queue relation (relkind r, p or S with name prefixed `q_` or `a_`) so existing ordinary queues become independent dump objects.
- [lab/postgres/pgmq-after-create.sql:pgmq.drop_queue] Drops the queue and archive tables, deletes the queue row from `pgmq.meta` when that table exists, and for partitioned queues deletes partman `part_config` rows for both tables.
- [lab/postgres/pgmq-after-create.sql:pgmq.create] Executes `pgmq.create_non_partitioned(queue_name)`, creating the queue's relations, then detaches them from the extension.

## Verification

- Run: `bun test`
