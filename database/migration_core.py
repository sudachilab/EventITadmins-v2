import hashlib
import re
from dataclasses import dataclass, field
from pathlib import Path


MIGRATION_NAME_RE = re.compile(r"^([0-9]{3,})_[a-z0-9][a-z0-9_-]*\.sql$", re.I)
IDENTIFIER_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_$]*$")
CREATE_TABLE_RE = re.compile(
    r"^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?",
    re.I,
)
ALTER_TABLE_RE = re.compile(r"^\s*ALTER\s+TABLE\s+", re.I)
SUPPORTED_TYPES = {
    "BIGINT", "INT", "INTEGER", "SMALLINT", "MEDIUMINT", "TINYINT",
    "VARCHAR", "CHAR", "TEXT", "MEDIUMTEXT", "LONGTEXT", "TINYTEXT",
    "DATE", "DATETIME", "TIMESTAMP", "TIME", "YEAR", "JSON",
    "BINARY", "VARBINARY", "DECIMAL", "NUMERIC", "FLOAT", "DOUBLE",
    "BOOL", "BOOLEAN",
}
PROTECTED_TABLES = {"google_accounts", "schema_migrations", "schema_migration_steps"}


class MigrationError(Exception):
    pass


@dataclass(frozen=True)
class ColumnSpec:
    name: str
    column_type: str
    nullable: bool


@dataclass(frozen=True)
class ForeignKeySpec:
    table: str
    name: str
    columns: tuple
    referenced_table: str
    referenced_columns: tuple
    on_delete: str
    on_update: str


@dataclass(frozen=True)
class CheckSpec:
    table: str
    name: str
    expression: str


@dataclass(frozen=True)
class IndexSpec:
    table: str
    name: str
    columns: tuple
    unique: bool


@dataclass(frozen=True)
class MigrationStep:
    statement: str
    object_type: str
    table: str
    object_name: str


@dataclass
class SchemaContract:
    columns: dict = field(default_factory=dict)
    created_tables: set = field(default_factory=set)
    foreign_keys: dict = field(default_factory=dict)
    checks: dict = field(default_factory=dict)
    indexes: dict = field(default_factory=dict)


@dataclass(frozen=True)
class MigrationPlan:
    migration_id: str
    sequence: int
    path: Path
    checksum: bytes
    steps: tuple
    contract: SchemaContract


def _append_statement(statements, buffer):
    statement = "".join(buffer).strip()
    if statement:
        statements.append(statement)
    buffer.clear()


def split_sql_statements(source):
    statements = []
    buffer = []
    quote = None
    index = 0

    while index < len(source):
        char = source[index]
        next_char = source[index + 1] if index + 1 < len(source) else ""

        if quote:
            if char == "\\" and quote in ("'", '"'):
                raise MigrationError(
                    "Backslash escapes are unsupported; use doubled quotes."
                )
            buffer.append(char)
            if char == quote:
                if next_char == quote:
                    buffer.append(next_char)
                    index += 2
                    continue
                quote = None
            index += 1
            continue

        if char in ("'", '"', "`"):
            quote = char
            buffer.append(char)
            index += 1
            continue

        if source.startswith("/*", index):
            if source.startswith(("/*!", "/*+"), index):
                raise MigrationError(
                    "Executable and optimizer-hint comments are unsupported."
                )
            end = source.find("*/", index + 2)
            if end < 0:
                raise MigrationError("Unterminated block comment.")
            buffer.append(" ")
            index = end + 2
            continue

        if char == "#" or (
            source.startswith("--", index)
            and (
                index + 2 >= len(source)
                or source[index + 2].isspace()
            )
        ):
            end = source.find("\n", index)
            if end < 0:
                index = len(source)
            else:
                buffer.append("\n")
                index = end + 1
            continue

        if char == ";":
            _append_statement(statements, buffer)
            index += 1
            continue

        buffer.append(char)
        index += 1

    if quote:
        raise MigrationError("Unterminated quoted value or identifier.")
    _append_statement(statements, buffer)
    return statements


def _split_top_level(source, separator=","):
    items = []
    buffer = []
    quote = None
    depth = 0
    index = 0

    while index < len(source):
        char = source[index]
        next_char = source[index + 1] if index + 1 < len(source) else ""
        if quote:
            buffer.append(char)
            if char == "\\" and quote in ("'", '"') and next_char:
                buffer.append(next_char)
                index += 2
                continue
            if char == quote:
                if next_char == quote:
                    buffer.append(next_char)
                    index += 2
                    continue
                quote = None
            index += 1
            continue

        if char in ("'", '"', "`"):
            quote = char
            buffer.append(char)
        elif char == "(":
            depth += 1
            buffer.append(char)
        elif char == ")":
            depth -= 1
            if depth < 0:
                raise MigrationError("Unbalanced parentheses in SQL statement.")
            buffer.append(char)
        elif char == separator and depth == 0:
            items.append("".join(buffer).strip())
            buffer.clear()
        else:
            buffer.append(char)
        index += 1

    if quote or depth != 0:
        raise MigrationError("Unterminated quote or parentheses in SQL statement.")
    items.append("".join(buffer).strip())
    return [item for item in items if item]


def _extract_parenthesized(source, opening_index):
    if opening_index >= len(source) or source[opening_index] != "(":
        raise MigrationError("Expected an opening parenthesis.")
    depth = 0
    quote = None
    index = opening_index

    while index < len(source):
        char = source[index]
        next_char = source[index + 1] if index + 1 < len(source) else ""
        if quote:
            if char == "\\" and quote in ("'", '"') and next_char:
                index += 2
                continue
            if char == quote:
                if next_char == quote:
                    index += 2
                    continue
                quote = None
            index += 1
            continue

        if char in ("'", '"', "`"):
            quote = char
        elif char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth == 0:
                return source[opening_index + 1:index], index + 1
        index += 1

    raise MigrationError("Unterminated parenthesized SQL expression.")


def _read_identifier(source):
    source = source.lstrip()
    if not source:
        raise MigrationError("Expected an SQL identifier.")
    if source[0] == "`":
        value = []
        index = 1
        while index < len(source):
            if source[index] == "`":
                if index + 1 < len(source) and source[index + 1] == "`":
                    value.append("`")
                    index += 2
                    continue
                identifier = "".join(value)
                return identifier, source[index + 1:].lstrip()
            value.append(source[index])
            index += 1
        raise MigrationError("Unterminated quoted SQL identifier.")

    match = re.match(r"[A-Za-z_][A-Za-z0-9_$]*", source)
    if not match:
        raise MigrationError("Unsupported SQL identifier.")
    return match.group(0), source[match.end():].lstrip()


def _parse_identifier_list(source):
    values = []
    for item in _split_top_level(source):
        name, remainder = _read_identifier(item)
        if remainder:
            raise MigrationError("Unsupported expression in identifier list.")
        values.append(name)
    if not values:
        raise MigrationError("SQL identifier list cannot be empty.")
    return tuple(values)


def _normalize_type(value):
    return re.sub(r"\s*([(),])\s*", r"\1", " ".join(value.lower().split()))


def _parse_column(source):
    name, remainder = _read_identifier(source)
    type_match = re.match(
        r"([A-Za-z]+(?:\s*\([^)]*\))?(?:\s+UNSIGNED)?(?:\s+ZEROFILL)?)(?=\s|$)(.*)$",
        remainder,
        re.I | re.S,
    )
    if not type_match:
        raise MigrationError(f"Unsupported column declaration for {name}.")

    column_type = _normalize_type(type_match.group(1))
    base_type_match = re.match(r"[a-z]+", column_type)
    if not base_type_match or base_type_match.group(0).upper() not in SUPPORTED_TYPES:
        raise MigrationError(f"Unsupported MySQL column type for {name}: {column_type}")

    nullability = re.search(r"\b(NOT\s+NULL|NULL)\b", type_match.group(2), re.I)
    if not nullability:
        raise MigrationError(
            f"Column {name} must explicitly declare NULL or NOT NULL."
        )
    nullable = nullability.group(1).upper() == "NULL"
    return ColumnSpec(name, column_type, nullable)


def _parse_actions(suffix):
    actions = {"DELETE": "RESTRICT", "UPDATE": "RESTRICT"}
    seen = set()
    spans = []
    action_re = re.compile(
        r"\bON\s+(DELETE|UPDATE)\s+"
        r"(SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION|CASCADE|RESTRICT)\b",
        re.I,
    )
    for match in action_re.finditer(suffix):
        key = match.group(1).upper()
        if key in seen:
            raise MigrationError(f"Duplicate ON {key} action.")
        seen.add(key)
        actions[key] = " ".join(match.group(2).upper().split())
        spans.append(match.span())

    remainder = suffix
    for start, end in reversed(spans):
        remainder = remainder[:start] + remainder[end:]
    if remainder.strip():
        raise MigrationError("Unsupported foreign-key clause.")
    return actions["DELETE"], actions["UPDATE"]


def _parse_foreign_key(table, name, source):
    match = re.match(
        r"^\s*FOREIGN\s+KEY\s*\((.*?)\)\s+REFERENCES\s+"
        r"(`[^`]+`|[A-Za-z_][A-Za-z0-9_$]*)\s*\((.*?)\)(.*)$",
        source,
        re.I | re.S,
    )
    if not match or not name:
        raise MigrationError("Foreign keys must use a supported, explicit name.")
    referenced_table, remainder = _read_identifier(match.group(2))
    if remainder:
        raise MigrationError("Schema-qualified foreign keys are unsupported.")
    on_delete, on_update = _parse_actions(match.group(4))
    columns = _parse_identifier_list(match.group(1))
    referenced_columns = _parse_identifier_list(match.group(3))
    if len(columns) != len(referenced_columns):
        raise MigrationError(f"Foreign key {name} has mismatched column counts.")
    return ForeignKeySpec(
        table,
        name,
        columns,
        referenced_table,
        referenced_columns,
        on_delete,
        on_update,
    )


def _parse_check(table, name, source):
    match = re.match(r"^\s*CHECK\s*\(", source, re.I)
    if not match or not name:
        raise MigrationError("CHECK constraints must use an explicit name.")
    opening = match.end() - 1
    expression, end = _extract_parenthesized(source, opening)
    if source[end:].strip():
        raise MigrationError(f"Unsupported CHECK clause for {name}.")
    return CheckSpec(table, name, expression.strip())


def _parse_constraint(table, source):
    match = re.match(
        r"^\s*CONSTRAINT\s+(`[^`]+`|[A-Za-z_][A-Za-z0-9_$]*)\s+(.*)$",
        source,
        re.I | re.S,
    )
    if not match:
        raise MigrationError("Unnamed or unsupported table constraint.")
    name, remainder = _read_identifier(match.group(1))
    if remainder:
        raise MigrationError("Malformed constraint name.")
    clause = match.group(2).strip()
    if re.match(r"^FOREIGN\s+KEY\b", clause, re.I):
        return "foreign_key", _parse_foreign_key(table, name, clause)
    if re.match(r"^CHECK\s*\(", clause, re.I):
        return "check", _parse_check(table, name, clause)
    raise MigrationError(f"Unsupported constraint type: {name}")


def _parse_table_element(table, source, contract):
    primary = re.match(r"^PRIMARY\s+KEY\s*\((.*)\)$", source, re.I | re.S)
    if primary:
        spec = IndexSpec(table, "PRIMARY", _parse_identifier_list(primary.group(1)), True)
        contract.indexes[(table, spec.name)] = spec
        return

    index = re.match(
        r"^(?:(UNIQUE)\s+)?(?:KEY|INDEX)\s+"
        r"(`[^`]+`|[A-Za-z_][A-Za-z0-9_$]*)\s*\((.*)\)$",
        source,
        re.I | re.S,
    )
    if index:
        name, remainder = _read_identifier(index.group(2))
        if remainder:
            raise MigrationError("Unsupported index definition.")
        spec = IndexSpec(
            table,
            name,
            _parse_identifier_list(index.group(3)),
            bool(index.group(1)),
        )
        key = (table, name)
        if key in contract.indexes:
            raise MigrationError(f"Duplicate index definition: {name}")
        contract.indexes[key] = spec
        return
    if re.match(r"^(PRIMARY\s+KEY|UNIQUE\b|KEY\b|INDEX\b)", source, re.I):
        raise MigrationError("Unsupported index definition.")
    if re.match(r"^CONSTRAINT\b", source, re.I):
        kind, spec = _parse_constraint(table, source)
        target = contract.foreign_keys if kind == "foreign_key" else contract.checks
        key = (table, spec.name)
        if key in target:
            raise MigrationError(f"Duplicate constraint definition: {spec.name}")
        target[key] = spec
        return

    column = _parse_column(source)
    table_columns = contract.columns.setdefault(table, {})
    if column.name in table_columns:
        raise MigrationError(f"Duplicate column definition: {table}.{column.name}")
    table_columns[column.name] = column


def _parse_create_table(statement, contract):
    match = CREATE_TABLE_RE.match(statement)
    if not match:
        return None
    table, remainder = _read_identifier(statement[match.end():])
    if table.lower() in PROTECTED_TABLES:
        raise MigrationError(f"Migration may not alter protected table {table}.")
    if not remainder.startswith("("):
        raise MigrationError("CREATE TABLE must include an explicit column list.")
    opening = statement.index("(", match.end())
    body, end = _extract_parenthesized(statement, opening)
    options = statement[end:].strip()
    if options and not re.fullmatch(
        r"(?:ENGINE\s*=\s*[A-Za-z0-9_]+)?"
        r"(?:\s+DEFAULT\s+CHARSET\s*=\s*[A-Za-z0-9_]+)?"
        r"(?:\s+COLLATE\s*=\s*[A-Za-z0-9_]+)?",
        options,
        re.I,
    ):
        raise MigrationError(f"Unsupported CREATE TABLE options for {table}.")
    if table in contract.created_tables:
        raise MigrationError(f"Duplicate CREATE TABLE for {table}.")
    contract.created_tables.add(table)
    for element in _split_top_level(body):
        _parse_table_element(table, element, contract)
    if not contract.columns.get(table):
        raise MigrationError(f"CREATE TABLE {table} has no supported columns.")
    return MigrationStep(statement, "table", table, table)


def _parse_alter_table(statement, contract):
    match = ALTER_TABLE_RE.match(statement)
    if not match:
        return None
    table, remainder = _read_identifier(statement[match.end():])
    if table.lower() in PROTECTED_TABLES:
        raise MigrationError(f"Migration may not alter protected table {table}.")

    constraint_match = re.match(
        r"^ADD\s+CONSTRAINT\s+(`[^`]+`|[A-Za-z_][A-Za-z0-9_$]*)\s+(.*)$",
        remainder,
        re.I | re.S,
    )
    if constraint_match:
        name, tail = _read_identifier(constraint_match.group(1))
        if tail:
            raise MigrationError("Malformed ALTER TABLE constraint name.")
        clause = constraint_match.group(2).strip()
        kind, spec = _parse_constraint(table, f"CONSTRAINT {name} {clause}")
        target = contract.foreign_keys if kind == "foreign_key" else contract.checks
        key = (table, spec.name)
        if key in target:
            raise MigrationError(f"Duplicate constraint definition: {spec.name}")
        target[key] = spec
        return MigrationStep(statement, kind, table, spec.name)

    column_match = re.match(r"^ADD\s+COLUMN\s+(.*)$", remainder, re.I | re.S)
    if column_match:
        declaration = column_match.group(1)
        column = _parse_column(declaration)
        if table not in contract.created_tables and (
            not column.nullable or re.search(r"\bDEFAULT\b", declaration, re.I)
        ):
            raise MigrationError(
                "Columns added to existing tables must be nullable and have no "
                "default, to avoid changing existing row values."
            )
        table_columns = contract.columns.setdefault(table, {})
        if column.name in table_columns:
            raise MigrationError(f"Duplicate column definition: {table}.{column.name}")
        table_columns[column.name] = column
        return MigrationStep(statement, "column", table, column.name)

    raise MigrationError("Only ADD COLUMN and named ADD CONSTRAINT are supported.")


def parse_migration(path):
    name_match = MIGRATION_NAME_RE.fullmatch(path.name)
    if not name_match:
        raise MigrationError(
            f"Migration filename must use a numeric prefix and name: {path.name}"
        )
    raw = path.read_bytes()
    try:
        source = raw.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        raise MigrationError(f"Migration is not UTF-8: {path.name}") from error

    statements = split_sql_statements(source)
    if not statements:
        raise MigrationError(f"Migration is empty: {path.name}")

    contract = SchemaContract()
    steps = []
    for statement in statements:
        if re.match(r"^(DELIMITER\b|CREATE\s+(PROCEDURE|FUNCTION|TRIGGER|EVENT)\b)", statement, re.I):
            raise MigrationError("Client directives and stored programs are unsupported.")
        step = _parse_create_table(statement, contract)
        if step is None:
            step = _parse_alter_table(statement, contract)
        if step is None:
            raise MigrationError(
                f"Unsupported SQL statement in {path.name}; refusing execution."
            )
        steps.append(step)

    return MigrationPlan(
        path.stem,
        int(name_match.group(1)),
        path,
        hashlib.sha256(raw).digest(),
        tuple(steps),
        contract,
    )


def discover_migrations(directory):
    paths = sorted(directory.glob("*.sql"), key=lambda path: path.name.lower())
    plans = [parse_migration(path) for path in paths]
    plans.sort(key=lambda plan: (plan.sequence, plan.path.name.lower()))

    seen_sequences = {}
    seen_ids = set()
    for plan in plans:
        if plan.sequence in seen_sequences:
            raise MigrationError(
                f"Duplicate migration number {plan.sequence}: "
                f"{seen_sequences[plan.sequence]} and {plan.path.name}"
            )
        if plan.migration_id in seen_ids:
            raise MigrationError(f"Duplicate migration ID: {plan.migration_id}")
        seen_sequences[plan.sequence] = plan.path.name
        seen_ids.add(plan.migration_id)
    return plans


def merge_contracts(plans):
    merged = SchemaContract()
    for plan in plans:
        for table in plan.contract.created_tables:
            if table in merged.created_tables:
                raise MigrationError(
                    f"Table {table} is created by more than one migration."
                )
            merged.created_tables.add(table)
        for table, columns in plan.contract.columns.items():
            target = merged.columns.setdefault(table, {})
            for name, spec in columns.items():
                if name in target:
                    raise MigrationError(
                        f"Column {table}.{name} is defined in multiple migrations."
                    )
                target[name] = spec
        for key, spec in plan.contract.foreign_keys.items():
            if key in merged.foreign_keys:
                raise MigrationError(f"Foreign key {key[1]} is defined more than once.")
            merged.foreign_keys[key] = spec
        for key, spec in plan.contract.checks.items():
            if key in merged.checks:
                raise MigrationError(f"CHECK constraint {key[1]} is defined more than once.")
            merged.checks[key] = spec
        for key, spec in plan.contract.indexes.items():
            if key in merged.indexes:
                raise MigrationError(f"Index {key[1]} is defined more than once.")
            merged.indexes[key] = spec
    return merged


def _normalize_check(expression):
    normalized = expression.strip()
    while normalized.startswith("(") and normalized.endswith(")"):
        try:
            inner, end = _extract_parenthesized(normalized, 0)
        except MigrationError:
            break
        if end != len(normalized):
            break
        normalized = inner.strip()
    return re.sub(r"\s+", "", normalized.replace("`", "").lower())


def object_exists(connection, step):
    with connection.cursor() as cursor:
        if step.object_type == "table":
            cursor.execute(
                """
                SELECT 1
                FROM information_schema.tables
                WHERE table_schema = DATABASE() AND table_name = %s
                """,
                (step.table,),
            )
        elif step.object_type == "column":
            cursor.execute(
                """
                SELECT 1
                FROM information_schema.columns
                WHERE table_schema = DATABASE()
                  AND table_name = %s AND column_name = %s
                """,
                (step.table, step.object_name),
            )
        else:
            cursor.execute(
                """
                SELECT 1
                FROM information_schema.table_constraints
                WHERE constraint_schema = DATABASE()
                  AND table_name = %s AND constraint_name = %s
                  AND constraint_type IN ('FOREIGN KEY', 'CHECK')
                """,
                (step.table, step.object_name),
            )
        return cursor.fetchone() is not None


def validate_schema(connection, contract):
    errors = []
    contract_tables = set(contract.columns)

    for table in sorted(contract_tables):
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT column_name, column_type, is_nullable
                FROM information_schema.columns
                WHERE table_schema = DATABASE() AND table_name = %s
                """,
                (table,),
            )
            rows = cursor.fetchall()
        actual = {
            row["column_name"]: (
                _normalize_type(row["column_type"]),
                row["is_nullable"] == "YES",
            )
            for row in rows
        }
        expected = contract.columns[table]

        if not rows:
            errors.append(f"table {table} is missing")
            continue

        for name, spec in expected.items():
            observed = actual.get(name)
            if observed is None:
                errors.append(f"column {table}.{name} is missing")
                continue
            expected_column = (_normalize_type(spec.column_type), spec.nullable)
            if observed != expected_column:
                errors.append(
                    f"column {table}.{name} expected type/nullability "
                    f"{expected_column}, found {observed}"
                )

        if table in contract.created_tables:
            unexpected = sorted(set(actual) - set(expected))
            if unexpected:
                errors.append(
                    f"table {table} has unexpected columns: {unexpected}"
                )

    expected_foreign_keys = contract.foreign_keys
    expected_checks = contract.checks
    exact_tables = contract.created_tables

    for table in sorted(contract_tables):
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT k.constraint_name, k.column_name,
                       k.referenced_table_name, k.referenced_column_name,
                       k.ordinal_position, r.delete_rule, r.update_rule
                FROM information_schema.key_column_usage AS k
                JOIN information_schema.referential_constraints AS r
                  ON r.constraint_schema = k.constraint_schema
                 AND r.constraint_name = k.constraint_name
                 AND r.table_name = k.table_name
                WHERE k.constraint_schema = DATABASE()
                  AND k.table_name = %s
                  AND k.referenced_table_name IS NOT NULL
                ORDER BY k.constraint_name, k.ordinal_position
                """,
                (table,),
            )
            fk_rows = cursor.fetchall()
            cursor.execute(
                """
                SELECT tc.constraint_name, cc.check_clause
                FROM information_schema.table_constraints AS tc
                JOIN information_schema.check_constraints AS cc
                  ON cc.constraint_schema = tc.constraint_schema
                 AND cc.constraint_name = tc.constraint_name
                WHERE tc.constraint_schema = DATABASE()
                  AND tc.table_name = %s
                  AND tc.constraint_type = 'CHECK'
                """,
                (table,),
            )
            check_rows = cursor.fetchall()

        actual_fks = {}
        for row in fk_rows:
            key = (table, row["constraint_name"])
            item = actual_fks.setdefault(key, {
                "columns": [],
                "referenced_table": row["referenced_table_name"],
                "referenced_columns": [],
                "on_delete": row["delete_rule"].upper(),
                "on_update": row["update_rule"].upper(),
            })
            item["columns"].append(row["column_name"])
            item["referenced_columns"].append(row["referenced_column_name"])

        expected_table_fks = {
            key: spec for key, spec in expected_foreign_keys.items()
            if key[0] == table
        }
        actual_table_fks = {
            key: value for key, value in actual_fks.items()
        }
        for key, spec in expected_table_fks.items():
            observed = actual_table_fks.get(key)
            expected = {
                "columns": list(spec.columns),
                "referenced_table": spec.referenced_table,
                "referenced_columns": list(spec.referenced_columns),
                "on_delete": spec.on_delete,
                "on_update": spec.on_update,
            }
            if observed != expected:
                errors.append(
                    f"foreign key {spec.table}.{spec.name} expected "
                    f"{expected}, found {observed}"
                )
        if table in exact_tables:
            unexpected = sorted(set(actual_table_fks) - set(expected_table_fks))
            if unexpected:
                errors.append(
                    f"table {table} has unexpected foreign keys: {unexpected}"
                )

        actual_checks = {
            (table, row["constraint_name"]): _normalize_check(row["check_clause"])
            for row in check_rows
        }
        expected_table_checks = {
            key: spec for key, spec in expected_checks.items()
            if key[0] == table
        }
        for key, spec in expected_table_checks.items():
            observed = actual_checks.get(key)
            expected = _normalize_check(spec.expression)
            if observed != expected:
                errors.append(
                    f"CHECK constraint {spec.table}.{spec.name} expected "
                    f"{expected}, found {observed}"
                )
        if table in exact_tables:
            unexpected = sorted(set(actual_checks) - set(expected_table_checks))
            if unexpected:
                errors.append(
                    f"table {table} has unexpected CHECK constraints: {unexpected}"
                )

    for (table, name), spec in contract.indexes.items():
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT column_name, seq_in_index, non_unique
                FROM information_schema.statistics
                WHERE table_schema = DATABASE()
                  AND table_name = %s AND index_name = %s
                ORDER BY seq_in_index
                """,
                (table, name),
            )
            rows = cursor.fetchall()
        observed_columns = tuple(row["column_name"] for row in rows)
        observed_unique = bool(rows) and rows[0]["non_unique"] == 0
        if observed_columns != spec.columns or observed_unique != spec.unique:
            errors.append(
                f"index {table}.{name} expected columns/unique "
                f"{spec.columns}/{spec.unique}, found "
                f"{observed_columns}/{observed_unique}"
            )

    if errors:
        raise MigrationError("Schema validation failed: " + "; ".join(errors))
