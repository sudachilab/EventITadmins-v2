import argparse
import importlib
import sys
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from database.migration_core import (
    MigrationError,
    discover_migrations,
    merge_contracts,
    object_exists,
    validate_schema,
)

connect = importlib.import_module("api.database").connect

MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"
LOCK_NAME = "eventit_admins_schema_migrations"
LOCK_TIMEOUT_SECONDS = 30

MIGRATIONS_TABLE_SQL = """
CREATE TABLE IF NOT EXISTS schema_migrations (
    migration_id VARCHAR(128) NOT NULL,
    checksum BINARY(32) NOT NULL,
    status VARCHAR(16) NOT NULL,
    started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at DATETIME(6) NULL,
    error_message TEXT NULL,
    PRIMARY KEY (migration_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
"""

STEPS_TABLE_SQL = """
CREATE TABLE IF NOT EXISTS schema_migration_steps (
    migration_id VARCHAR(128) NOT NULL,
    step_number INT UNSIGNED NOT NULL,
    object_type VARCHAR(32) NOT NULL,
    object_name VARCHAR(128) NOT NULL,
    status VARCHAR(16) NOT NULL,
    started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at DATETIME(6) NULL,
    error_message TEXT NULL,
    PRIMARY KEY (migration_id, step_number),
    CONSTRAINT fk_schema_migration_steps_migration
        FOREIGN KEY (migration_id) REFERENCES schema_migrations (migration_id)
        ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
"""


class MigrationRunnerError(Exception):
    pass


def _column_type(value):
    from database.migration_core import _normalize_type

    return _normalize_type(value)


def _table_exists(connection, table_name):
    with connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT 1
            FROM information_schema.tables
            WHERE table_schema = DATABASE() AND table_name = %s
            """,
            (table_name,),
        )
        return cursor.fetchone() is not None


def _validate_tracking_table(connection, table_name, expected):
    with connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT column_name, column_type, is_nullable
            FROM information_schema.columns
            WHERE table_schema = DATABASE() AND table_name = %s
            """,
            (table_name,),
        )
        actual = {
            row["column_name"]: (
                _column_type(row["column_type"]),
                row["is_nullable"] == "YES",
            )
            for row in cursor.fetchall()
        }

    if set(actual) != set(expected):
        raise MigrationRunnerError(
            f"Tracking table {table_name} has an unexpected column set."
        )
    for column, specification in expected.items():
        if actual[column] != specification:
            raise MigrationRunnerError(
                f"Tracking table {table_name}.{column} has an unexpected "
                "type or NULL constraint."
            )


def ensure_tracking_tables(connection):
    with connection.cursor() as cursor:
        cursor.execute(MIGRATIONS_TABLE_SQL)
        cursor.execute(STEPS_TABLE_SQL)
    connection.commit()

    _validate_tracking_table(
        connection,
        "schema_migrations",
        {
            "migration_id": ("varchar(128)", False),
            "checksum": ("binary(32)", False),
            "status": ("varchar(16)", False),
            "started_at": ("timestamp", False),
            "finished_at": ("datetime(6)", True),
            "error_message": ("text", True),
        },
    )
    _validate_tracking_table(
        connection,
        "schema_migration_steps",
        {
            "migration_id": ("varchar(128)", False),
            "step_number": ("int unsigned", False),
            "object_type": ("varchar(32)", False),
            "object_name": ("varchar(128)", False),
            "status": ("varchar(16)", False),
            "started_at": ("timestamp", False),
            "finished_at": ("datetime(6)", True),
            "error_message": ("text", True),
        },
    )


def acquire_lock(connection):
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT GET_LOCK(%s, %s) AS lock_acquired",
            (LOCK_NAME, LOCK_TIMEOUT_SECONDS),
        )
        result = cursor.fetchone()
    if not result or result["lock_acquired"] != 1:
        raise MigrationRunnerError(
            f"Could not acquire the migration lock within "
            f"{LOCK_TIMEOUT_SECONDS} seconds."
        )


def release_lock(connection):
    with connection.cursor() as cursor:
        cursor.execute("SELECT RELEASE_LOCK(%s)", (LOCK_NAME,))
    connection.commit()


def _ledger_exists(connection):
    return _table_exists(connection, "schema_migrations")


def _load_ledger(connection, require_steps=False):
    if not _ledger_exists(connection):
        return {}
    steps_exist = _table_exists(connection, "schema_migration_steps")
    if require_steps and not steps_exist:
        raise MigrationRunnerError(
            "schema_migrations exists but schema_migration_steps is missing."
        )
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT migration_id, checksum, status FROM schema_migrations"
        )
        return {row["migration_id"]: row for row in cursor.fetchall()}


def _load_steps(connection):
    if not _ledger_exists(connection) or not _table_exists(
        connection, "schema_migration_steps"
    ):
        return {}
    with connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT migration_id, step_number, object_type, object_name,
                   status, error_message
            FROM schema_migration_steps
            ORDER BY migration_id, step_number
            """
        )
        rows = cursor.fetchall()
    steps = {}
    for row in rows:
        steps.setdefault(row["migration_id"], []).append(row)
    return steps


def _check_ledger_history(plans, ledger):
    plan_ids = {plan.migration_id for plan in plans}
    unknown_ids = sorted(set(ledger) - plan_ids)
    if unknown_ids:
        raise MigrationRunnerError(
            f"Ledger entries have no matching migration files: {unknown_ids}"
        )

    applied_plans = []
    pending_seen = False
    for plan in plans:
        record = ledger.get(plan.migration_id)
        if record is None:
            pending_seen = True
            continue
        if record["status"] in ("running", "failed"):
            raise MigrationRunnerError(
                f"{plan.migration_id} is {record['status']}; automatic retry is "
                "blocked. Inspect status and follow database/MIGRATION_RECOVERY.md."
            )
        if record["status"] != "applied":
            raise MigrationRunnerError(
                f"{plan.migration_id} has unknown status {record['status']!r}."
            )
        if pending_seen:
            raise MigrationRunnerError(
                f"{plan.migration_id} is applied after an earlier migration "
                "that is not recorded as applied."
            )
        if bytes(record["checksum"]) != plan.checksum:
            raise MigrationRunnerError(
                f"{plan.migration_id} checksum differs from the applied file. "
                "Do not edit applied migrations; create a new numbered file."
            )
        applied_plans.append(plan)
    return applied_plans


def _constraint_exists(connection, table, name):
    with connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT 1
            FROM information_schema.table_constraints
            WHERE constraint_schema = DATABASE()
              AND table_name = %s AND constraint_name = %s
              AND constraint_type IN ('FOREIGN KEY', 'CHECK')
            """,
            (table, name),
        )
        return cursor.fetchone() is not None


def _constraint_name_exists(connection, name):
    with connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT 1
            FROM information_schema.table_constraints
            WHERE constraint_schema = DATABASE()
              AND constraint_name = %s
              AND constraint_type IN ('FOREIGN KEY', 'CHECK')
            LIMIT 1
            """,
            (name,),
        )
        return cursor.fetchone() is not None


def _column_exists(connection, table, name):
    with connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT 1
            FROM information_schema.columns
            WHERE table_schema = DATABASE()
              AND table_name = %s AND column_name = %s
            """,
            (table, name),
        )
        return cursor.fetchone() is not None


def check_first_run_is_clean(connection, plan):
    created_tables = plan.contract.created_tables
    for step in plan.steps:
        if step.object_type == "table":
            if _table_exists(connection, step.table):
                raise MigrationRunnerError(
                    f"Table {step.table} exists without a migration record."
                )
        elif step.object_type == "column":
            if step.table not in created_tables and not _table_exists(
                connection, step.table
            ):
                raise MigrationRunnerError(
                    f"ALTER TABLE target {step.table} does not exist."
                )
            if _column_exists(connection, step.table, step.object_name):
                raise MigrationRunnerError(
                    f"Column {step.table}.{step.object_name} exists without a "
                    "migration record."
                )

    for table, name in (
        set(plan.contract.foreign_keys) | set(plan.contract.checks)
    ):
        if _constraint_name_exists(connection, name):
            raise MigrationRunnerError(
                f"Constraint name {name} already exists without a migration record."
            )


def _record_migration_started(connection, migration_id, checksum):
    with connection.cursor() as cursor:
        cursor.execute(
            """
            INSERT INTO schema_migrations (migration_id, checksum, status)
            VALUES (%s, %s, 'running')
            """,
            (migration_id, checksum),
        )
    connection.commit()


def _record_migration_status(connection, migration_id, status, error=None):
    with connection.cursor() as cursor:
        cursor.execute(
            """
            UPDATE schema_migrations
            SET status = %s, finished_at = CURRENT_TIMESTAMP(6),
                error_message = %s
            WHERE migration_id = %s
            """,
            (status, error, migration_id),
        )
        if cursor.rowcount != 1:
            raise MigrationRunnerError(
                f"Migration record missing for {migration_id}."
            )
    connection.commit()


def _record_step_start(connection, migration_id, number, step):
    with connection.cursor() as cursor:
        cursor.execute(
            """
            INSERT INTO schema_migration_steps
                (migration_id, step_number, object_type, object_name, status)
            VALUES (%s, %s, %s, %s, 'running')
            """,
            (migration_id, number, step.object_type, step.object_name),
        )
    connection.commit()


def _record_step_status(connection, migration_id, number, status, error=None):
    with connection.cursor() as cursor:
        cursor.execute(
            """
            UPDATE schema_migration_steps
            SET status = %s, finished_at = CURRENT_TIMESTAMP(6),
                error_message = %s
            WHERE migration_id = %s AND step_number = %s
            """,
            (status, error, migration_id, number),
        )
        if cursor.rowcount != 1:
            raise MigrationRunnerError(
                f"Step record missing for {migration_id} step {number}."
            )
    connection.commit()


def _mark_step_failure(connection, migration_id, number, step, error):
    message = str(error)[:2000]
    try:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT 1 FROM schema_migration_steps
                WHERE migration_id = %s AND step_number = %s
                """,
                (migration_id, number),
            )
            step_exists = cursor.fetchone() is not None
        if step_exists:
            _record_step_status(
                connection, migration_id, number, "failed", message
            )
        else:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT INTO schema_migration_steps
                        (migration_id, step_number, object_type, object_name,
                         status, finished_at, error_message)
                    VALUES (%s, %s, %s, %s, 'failed',
                            CURRENT_TIMESTAMP(6), %s)
                    """,
                    (
                        migration_id,
                        number,
                        step.object_type,
                        step.object_name,
                        message,
                    ),
                )
            connection.commit()
    except Exception as tracking_error:
        connection.rollback()
        print(
            "Could not record the failed step. Inspect the migration ledger and "
            f"information_schema: {tracking_error}",
            file=sys.stderr,
        )

    try:
        _record_migration_status(connection, migration_id, "failed", message)
    except Exception as tracking_error:
        connection.rollback()
        print(
            "Could not record migration failure; the ledger may remain running. "
            f"Inspect the database before any retry: {tracking_error}",
            file=sys.stderr,
        )


def _execute_plan(connection, plan):
    check_first_run_is_clean(connection, plan)
    _record_migration_started(connection, plan.migration_id, plan.checksum)

    for number, step in enumerate(plan.steps, start=1):
        try:
            _record_step_start(connection, plan.migration_id, number, step)
            with connection.cursor() as cursor:
                cursor.execute(step.statement)
            connection.commit()
            _record_step_status(connection, plan.migration_id, number, "applied")
        except Exception as error:
            connection.rollback()
            _mark_step_failure(
                connection, plan.migration_id, number, step, error
            )
            raise


def _show_status(connection, plans, ledger):
    steps = _load_steps(connection)
    applied_plans = []
    for plan in plans:
        record = ledger.get(plan.migration_id)
        if record is None:
            status = "not recorded"
        else:
            status = record["status"]
            if bytes(record["checksum"]) != plan.checksum:
                status += " (CHECKSUM MISMATCH)"
            elif record["status"] == "applied":
                applied_plans.append(plan)
        print(f"{plan.migration_id}: {status}")

        recorded_steps = {
            row["step_number"]: row
            for row in steps.get(plan.migration_id, [])
        }
        for number, step in enumerate(plan.steps, start=1):
            row = recorded_steps.get(number)
            step_status = row["status"] if row else "not started"
            present = object_exists(connection, step)
            print(
                f"  step {number} {step.object_type} {step.table}.{step.object_name}: "
                f"{step_status}; object={'present' if present else 'absent'}"
            )
            if row and row["error_message"]:
                print(f"    error: {row['error_message']}")

    unknown_ids = sorted(set(ledger) - {plan.migration_id for plan in plans})
    for migration_id in unknown_ids:
        print(f"{migration_id}: ledger entry has no local SQL file")

    if applied_plans:
        try:
            validate_schema(connection, merge_contracts(applied_plans))
            print("Applied migration schema validation: passed")
        except MigrationError as error:
            print(f"Applied migration schema validation: FAILED: {error}")
    else:
        print("No recorded migrations to validate.")


def _apply_all(connection, plans):
    ledger = _load_ledger(connection, require_steps=True)
    applied_plans = _check_ledger_history(plans, ledger)
    if applied_plans:
        validate_schema(connection, merge_contracts(applied_plans))

    for plan in plans[len(applied_plans):]:
        _execute_plan(connection, plan)
        candidate_plans = applied_plans + [plan]
        try:
            validate_schema(connection, merge_contracts(candidate_plans))
        except Exception as error:
            try:
                _record_migration_status(
                    connection,
                    plan.migration_id,
                    "failed",
                    str(error)[:2000],
                )
            except Exception as tracking_error:
                connection.rollback()
                print(
                    "Could not record schema-validation failure; inspect the "
                    f"ledger and schema: {tracking_error}",
                    file=sys.stderr,
                )
            raise

        _record_migration_status(
            connection, plan.migration_id, "applied"
        )
        applied_plans.append(plan)
        print(f"{plan.migration_id}: applied and schema-validated.")


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Inspect or apply numbered EventITadmins migrations."
    )
    parser.add_argument(
        "action",
        nargs="?",
        choices=("status", "apply"),
        default="status",
        help="status inspects metadata; apply explicitly runs DDL",
    )
    args = parser.parse_args(argv)
    plans = discover_migrations(MIGRATIONS_DIR)
    connection = None
    lock_acquired = False
    try:
        connection = connect()
        if args.action == "status":
            if not _ledger_exists(connection):
                print("No migration ledger exists in the selected database.")
                for plan in plans:
                    print(f"{plan.migration_id}: not recorded")
                return 0
            ledger = _load_ledger(connection)
            _show_status(connection, plans, ledger)
            return 0

        acquire_lock(connection)
        lock_acquired = True
        ensure_tracking_tables(connection)
        _apply_all(connection, plans)
        return 0
    except Exception as error:
        print(f"Migration {args.action} failed: {error}", file=sys.stderr)
        return 1
    finally:
        if connection is not None:
            if lock_acquired:
                try:
                    release_lock(connection)
                except Exception as error:
                    print(
                        f"Could not release migration lock: {error}",
                        file=sys.stderr,
                    )
            connection.close()


if __name__ == "__main__":
    raise SystemExit(main())
