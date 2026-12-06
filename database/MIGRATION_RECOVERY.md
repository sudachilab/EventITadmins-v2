# MySQL migration recovery

The migration runner deliberately does not retry `running` or `failed`
migrations. MySQL DDL may commit independently, so a failed run can leave a
partially applied schema.

## Inspecting state

After obtaining approval to inspect the target database, run:

```text
python database/migrate.py status
```

The status output shows each migration and statement, its recorded state, and
whether the corresponding table, column, or constraint currently exists. It
also validates recorded schemas against their numbered SQL files.

## Recovery after a failure or interrupted process

1. Do not retry `apply`, edit an applied SQL file, or manually mark a migration
   as applied.
2. Stop writes to the affected management tables and take a protected backup
   of the current database, including the migration ledger.
3. Use `status` to identify the last completed step. Inspect the corresponding
   table, column, foreign key, or check constraint in `information_schema`.
   A step recorded as `running` may have completed its DDL before the process
   stopped; the object-presence and schema-validation output is authoritative
   for that distinction.
4. Preferred recovery is to restore the verified pre-migration backup to an
   isolated database, correct the migration in a new, reviewed change, and
   validate it there before separately approving any production recovery.
5. If restoring would lose data written after the backup, do not restore over
   the live database. Have a DBA prepare and review a forward-repair procedure
   that reconciles the actual schema and migration ledger. The runner has no
   automatic resume or ledger-repair mode.
6. Preserve both the pre-repair and post-failure backups and verify a restore
   before considering recovery complete.

The runner only accepts additive table creation, nullable columns without
defaults on existing tables, and named constraints. Destructive statements
and data-changing statements are rejected.
