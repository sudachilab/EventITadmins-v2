import tempfile
import unittest
from pathlib import Path

from database.migration_core import (
    MigrationError,
    discover_migrations,
    parse_migration,
    split_sql_statements,
    validate_schema,
)


PROJECT_ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS_DIR = PROJECT_ROOT / "database" / "migrations"


class SqlSplittingTests(unittest.TestCase):
    def test_semicolons_and_comment_markers_inside_literals_are_preserved(self):
        source = """
        -- comment with ; and 'quotes'
        CREATE TABLE sample (
            id INT NOT NULL,
            note VARCHAR(40) NULL DEFAULT 'a;b -- not a comment',
            other VARCHAR(40) NULL DEFAULT 'it''s /* text */'
        ); # trailing ; comment
        /* block ; comment */ ALTER TABLE sample
            ADD COLUMN extra VARCHAR(10) NULL;
        """

        statements = split_sql_statements(source)

        self.assertEqual(len(statements), 2)
        self.assertIn("'a;b -- not a comment'", statements[0])
        self.assertIn("'it''s /* text */'", statements[0])
        self.assertIn("ADD COLUMN extra", statements[1])

    def test_unterminated_quotes_and_executable_comments_are_rejected(self):
        with self.assertRaises(MigrationError):
            split_sql_statements("SELECT 'unfinished")
        with self.assertRaises(MigrationError):
            split_sql_statements("/*!80000 SET sql_mode = '' */")
        with self.assertRaises(MigrationError):
            split_sql_statements("SELECT 'backslash\\'escape'")

    def test_stored_program_directives_and_data_changes_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "001_unsafe.sql"
            for sql in (
                "DELIMITER //",
                "CREATE PROCEDURE p() BEGIN SELECT 1; END",
                "DELETE FROM participants",
                "UPDATE participants SET name = 'x'",
            ):
                path.write_text(sql, encoding="utf-8")
                with self.subTest(sql=sql):
                    with self.assertRaises(MigrationError):
                        parse_migration(path)


class MigrationDiscoveryTests(unittest.TestCase):
    def test_migrations_are_sorted_numerically_and_hashed_individually(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in ("010_tenth.sql", "002_second.sql", "001_first.sql"):
                (root / name).write_text(
                    "CREATE TABLE IF NOT EXISTS sample_"
                    + name[:3]
                    + " (id INT NOT NULL);",
                    encoding="utf-8",
                )

            plans = discover_migrations(root)

            self.assertEqual(
                [plan.migration_id for plan in plans],
                ["001_first", "002_second", "010_tenth"],
            )
            self.assertEqual(len({plan.checksum for plan in plans}), 3)

    def test_duplicate_numbers_and_unrecognized_sql_stop_discovery(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sql = "CREATE TABLE IF NOT EXISTS sample (id INT NOT NULL);"
            (root / "001_first.sql").write_text(sql, encoding="utf-8")
            (root / "001_second.sql").write_text(sql, encoding="utf-8")
            with self.assertRaises(MigrationError):
                discover_migrations(root)

            (root / "001_second.sql").unlink()
            (root / "002_unsupported.sql").write_text(
                "DROP TABLE sample;", encoding="utf-8"
            )
            with self.assertRaises(MigrationError):
                discover_migrations(root)

    def test_current_migration_contract_preserves_foreign_key_actions(self):
        plan = discover_migrations(MIGRATIONS_DIR)[0]

        self.assertEqual(plan.migration_id, "001_management_tables")
        self.assertEqual(len(plan.contract.created_tables), 8)
        self.assertEqual(
            plan.contract.foreign_keys[("cards", "fk_cards_active_session")].on_delete,
            "SET NULL",
        )
        self.assertEqual(
            plan.contract.foreign_keys[("sessions", "fk_sessions_card")].on_delete,
            "CASCADE",
        )
        self.assertIn("source_payload", plan.contract.columns["participants"])
        self.assertIn(("sessions", "chk_sessions_time_order"), plan.contract.checks)


class SchemaValidationTests(unittest.TestCase):
    class FakeCursor:
        def __init__(self, connection):
            self.connection = connection
            self.rows = []

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def execute(self, query, parameters):
            table = parameters[0]
            if "information_schema.columns" in query:
                self.rows = self.connection.columns.get(table, [])
            elif "information_schema.key_column_usage" in query:
                self.rows = self.connection.foreign_keys.get(table, [])
            elif "information_schema.check_constraints" in query:
                self.rows = self.connection.checks.get(table, [])
            elif "information_schema.statistics" in query:
                index_name = parameters[1]
                self.rows = self.connection.indexes.get((table, index_name), [])
            else:
                raise AssertionError(f"Unexpected schema query: {query}")

        def fetchall(self):
            return list(self.rows)

    class FakeConnection:
        def __init__(self, contract):
            self.columns = {
                table: [
                    {
                        "column_name": spec.name,
                        "column_type": spec.column_type,
                        "is_nullable": "YES" if spec.nullable else "NO",
                    }
                    for spec in columns.values()
                ]
                for table, columns in contract.columns.items()
            }
            self.foreign_keys = {table: [] for table in contract.columns}
            for spec in contract.foreign_keys.values():
                self.foreign_keys[spec.table].extend(
                    {
                        "constraint_name": spec.name,
                        "column_name": column,
                        "referenced_table_name": spec.referenced_table,
                        "referenced_column_name": referenced_column,
                        "ordinal_position": position,
                        "delete_rule": spec.on_delete,
                        "update_rule": spec.on_update,
                    }
                    for position, (column, referenced_column) in enumerate(
                        zip(spec.columns, spec.referenced_columns), start=1
                    )
                )
            self.checks = {
                table: [
                    {
                        "constraint_name": spec.name,
                        "check_clause": spec.expression,
                    }
                    for (constraint_table, _name), spec in contract.checks.items()
                    if constraint_table == table
                ]
                for table in contract.columns
            }
            self.indexes = {}
            for spec in contract.indexes.values():
                self.indexes[(spec.table, spec.name)] = [
                    {
                        "column_name": column,
                        "seq_in_index": position,
                        "non_unique": 0 if spec.unique else 1,
                    }
                    for position, column in enumerate(spec.columns, start=1)
                ]

        def cursor(self):
            return SchemaValidationTests.FakeCursor(self)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "001_schema.sql"
        self.path.write_text(
            """
            CREATE TABLE parent (
                id BIGINT UNSIGNED NOT NULL,
                PRIMARY KEY (id)
            );
            CREATE TABLE child (
                id BIGINT UNSIGNED NOT NULL,
                parent_id BIGINT UNSIGNED NOT NULL,
                PRIMARY KEY (id),
                CONSTRAINT fk_child_parent FOREIGN KEY (parent_id)
                    REFERENCES parent (id)
                    ON DELETE CASCADE ON UPDATE RESTRICT
            );
            """,
            encoding="utf-8",
        )
        self.plan = parse_migration(self.path)

    def tearDown(self):
        self.temp.cleanup()

    def test_column_index_and_foreign_key_contracts_validate(self):
        connection = self.FakeConnection(self.plan.contract)

        validate_schema(connection, self.plan.contract)

    def test_column_nullability_and_foreign_key_action_mismatches_fail(self):
        connection = self.FakeConnection(self.plan.contract)
        connection.columns["child"][1]["is_nullable"] = "YES"
        with self.assertRaises(MigrationError):
            validate_schema(connection, self.plan.contract)

        connection = self.FakeConnection(self.plan.contract)
        connection.foreign_keys["child"][0]["delete_rule"] = "RESTRICT"
        with self.assertRaises(MigrationError):
            validate_schema(connection, self.plan.contract)


if __name__ == "__main__":
    unittest.main()
