/**
 * Shared IPC payload types.
 *
 * These mirror the serde structs in `src-tauri/src/connections/mod.rs`,
 * `src-tauri/src/ssh.rs` and `src-tauri/src/commands/sessions.rs` exactly
 * (`rename_all = "camelCase"` on every Rust struct). Keep both sides in
 * sync until codegen is introduced.
 *
 * Errors cross IPC as plain strings (the Display of `AppError`); the
 * `ipc<T>()` wrapper turns them into `IpcError`.
 */

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

/** Supported engines for saved sessions. Grows with each new driver. */
export type DbType = "mysql" | "postgres" | "sqlite";

/** SQL family a connection speaks (mirrors `ServerInfo.dialect`). */
export type SqlDialect = "mysql" | "postgres" | "sqlite";

export type SslMode = "disabled" | "preferred" | "required";

/**
 * TLS identity/trust files for a session (HeidiSQL parity): PEM paths for a
 * client certificate + private key and/or a trusted CA certificate.
 */
export interface SslFiles {
  caPath?: string | null;
  certPath?: string | null;
  keyPath?: string | null;
}

/**
 * SSH authentication. Mirrors `SshAuth` (internally tagged via `method`).
 * Neither variant carries a stored secret in SavedSession JSON: the SSH login
 * password lives in the encrypted credential store under `<sessionId>#ssh`,
 * the key passphrase under `<sessionId>#key`. `password` is required because
 * the Rust side always sends it (empty string when nothing is stored).
 */
export type SshAuth =
  | { method: "password"; password: string }
  | { method: "key"; keyPath: string; passphrase?: string | null };

export interface SshConfig {
  host: string;
  port: number;
  user: string;
  auth: SshAuth;
}

/**
 * A saved connection profile. NEVER contains passwords — engine login
 * passwords are referenced by session id in the credential store.
 *
 * SQLite sessions store the database FILE path in `host` (port/user are
 * ignored); MySQL/PostgreSQL keep the usual server fields.
 */
export interface SavedSession {
  id: string;
  name: string;
  dbType: DbType;
  host: string;
  port: number;
  user: string;
  database?: string | null;
  sslMode: SslMode;
  useSsh: boolean;
  ssh?: SshConfig | null;
  /** TLS identity/trust files (server engines; passwords never included). */
  ssl?: SslFiles | null;
  // Phase 9-B organization + resilience metadata (all optional so older
  // settings.json payloads keep loading).
  /** Slash-separated folder path, e.g. "Work/Prod". */
  group?: string | null;
  /** One of SESSION_COLORS hex values; rendered as a dot accent. */
  color?: string | null;
  /** Free-form note shown under the session name in lists. */
  comment?: string | null;
  /** Keep-alive ping interval seconds; 0 = off, unset = 20 (server engines). */
  keepAliveSec?: number | null;
  // Transactions UI Phase 1: per-connection defaults (server engines only).
  /** Initial transaction mode; null = auto-commit. */
  txMode?: TxMode | null;
  /** Session isolation level applied at connect; null = server default. */
  isolation?: IsolationLevel | null;
}

/** Outcome of `session_test`; failures are reported inline. */
export interface TestResult {
  ok: boolean;
  serverVersion?: string | null;
  elapsedMs: number;
  error?: string | null;
}

// ---------------------------------------------------------------------------
// Connection / server
// ---------------------------------------------------------------------------

export interface ServerInfo {
  /** "MySQL", "MariaDB", "PostgreSQL", ... (heuristic from the version string). */
  product: string;
  /** Raw server version string, e.g. "8.0.36". */
  version: string;
  /** SQL family this connection speaks; drives per-dialect UI behaviour. */
  dialect: SqlDialect;
  /** RFC 3339 timestamp of when this connection was established. */
  connectedAt: string;
}

export interface ConnInfo {
  connId: number;
  serverInfo: ServerInfo;
  /** Session default database the connection opened with; null when none. */
  database: string | null;
}

/**
 * Payload of the `connection://status` backend event (Phase 9-B keep-alive /
 * silent reconnect). `status` is "reconnecting" | "reconnected" | "lost".
 */
export interface ConnStatusEvent {
  connId: number;
  status: "reconnecting" | "reconnected" | "lost";
  message?: string | null;
}

// ---------------------------------------------------------------------------
// Transaction ledger (Transactions UI Phase 1)
// ---------------------------------------------------------------------------

/** How the connection treats statements. */
export type TxMode = "auto" | "manual";

/**
 * Ledger phase. `aborted` models PostgreSQL's 25P02 state — every further
 * statement fails until ROLLBACK.
 */
export type TxPhase = "idle" | "open" | "aborted";

/** Session transaction isolation level (mirrors `IsolationLevel`). */
export type IsolationLevel =
  | "read_uncommitted"
  | "read_committed"
  | "repeatable_read"
  | "serializable";

/** One statement tracked inside the open transaction. */
export interface TxEntry {
  /** Source SQL, truncated to ~500 chars for display. */
  sql: string;
  rowsAffected: number;
  /** Wall-clock ms since epoch; rendered as relative time. */
  startedMs: number;
  kind: "select" | "dml" | "ddl" | "other";
}

/** Serializable snapshot of one connection's transaction ledger. */
export interface TxState {
  mode: TxMode;
  phase: TxPhase;
  isolation?: IsolationLevel | null;
  /** Uncommitted DML statements currently tracked. */
  dmlCount: number;
  entries: TxEntry[];
}

/** Payload of the `connection://tx` backend event. */
export interface TxStateEvent {
  connId: number;
  state: TxState;
  /** Optional note, e.g. "open transaction was rolled back by disconnect". */
  message?: string | null;
}

// ---------------------------------------------------------------------------
// Schema metadata
// ---------------------------------------------------------------------------

export interface DatabaseInfo {
  name: string;
  charset?: string | null;
  collation?: string | null;
}

export type TableKind = "table" | "view" | "materialized_view" | "sequence" | "system_table";

export interface TableMeta {
  name: string;
  kind: TableKind;
  /** Estimated row count from engine statistics (null for views). */
  rows?: number | null;
  sizeBytes?: number | null;
  comment?: string | null;
  engine?: string | null;
}

export interface ColumnMeta {
  name: string;
  /** Driver-native type name, e.g. `int unsigned`, `varchar(255)`. */
  dataType: string;
  nullable: boolean;
  /** Driver-native key flag: MySQL reports `PRI` / `UNI` / `MUL`. */
  key?: string | null;
  defaultValue?: string | null;
  /** Extra modifiers, e.g. `auto_increment`. */
  extra?: string | null;
  comment?: string | null;
}

/** One table's full column list from the ER diagram batch loader. */
export interface TableSchemaData {
  table: string;
  columns: ColumnMeta[];
}

// ---------------------------------------------------------------------------
// Data grid (Phase 2)
// ---------------------------------------------------------------------------

/**
 * A single cell value crossing IPC as an adjacently tagged union:
 * `{ t: "str", v: "hi" }`, `{ t: "null" }`, ...
 *
 * `uint` values above 2^53 - 1 lose precision in JS (accepted for P2).
 */
export type RowValue =
  | { t: "null"; v?: never }
  | { t: "int"; v: number }
  | { t: "uint"; v: number }
  | { t: "float"; v: number }
  | { t: "str"; v: string }
  | { t: "bytes"; v: number[] }
  | { t: "date"; v: string }
  | { t: "time"; v: string }
  | { t: "datetime"; v: string };

export type SortDirection = "asc" | "desc";

export interface SortSpec {
  column: string;
  direction: SortDirection;
}

/** Server-validated filter operators. */
export type FilterOp =
  | "eq"
  | "not_eq"
  | "lt"
  | "lt_e"
  | "gt"
  | "gt_e"
  | "like"
  | "not_like"
  | "is_null"
  | "is_not_null"
  | "in";

/**
 * One WHERE term; `value` is always bound server-side, never interpolated.
 * The `in` operator ignores `value` and binds every item of `values`.
 */
export interface FilterSpec {
  column: string;
  op: FilterOp;
  value?: string | null;
  /** Typed items for the `in` operator (quick-filter "More values…"). */
  values?: RowValue[];
}

/** A `column = value` pair for inserts, update sets and PK predicates. */
export interface CellAssign {
  column: string;
  value: RowValue;
}

/** One grid change posted to the backend. */
export type RowChange =
  | { kind: "insert"; values: CellAssign[] }
  | { kind: "update"; pk: CellAssign[]; set: CellAssign[] }
  | { kind: "delete"; pk: CellAssign[] };

/** Request shape of `data_query_page` (informational mirror). */
export interface QueryPageRequest {
  db: string;
  table: string;
  pageSize?: number;
  offset?: number;
  orderBy?: SortSpec[];
  /** AND-combined WHERE terms; an empty list reads the table unfiltered. */
  filters: FilterSpec[];
  /** Global "search all columns" term; null/blank reads unsearched. */
  search?: string | null;
}

export interface QueryPageResult {
  columns: ColumnMeta[];
  rows: RowValue[][];
  /** Engine estimate (information_schema.TABLE_ROWS), not exact. */
  totalRowsEstimate?: number | null;
  elapsedMs: number;
  hasMore: boolean;
}

export interface ApplyChangesRequest {
  db: string;
  table: string;
  changes: RowChange[];
}

/** Per-row failure inside an ApplyChangesResult; other rows still apply. */
export interface RowError {
  index: number;
  message: string;
}

export interface ApplyChangesResult {
  applied: number;
  failed: number;
  errors: RowError[];
  elapsedMs: number;
}

// ---------------------------------------------------------------------------
// Grid power features (Phase 9-A)
// ---------------------------------------------------------------------------

/** One row of the quick-filter "More values…" dialog. */
export interface DistinctValue {
  value: RowValue;
  count: number;
}

/**
 * Top-N rows of a foreign key's referenced table (grid editor dropdown).
 * Column order mirrors the FK's `refColumns` with an optional trailing
 * display column.
 */
export interface FkRefValues {
  columns: string[];
  rows: RowValue[][];
}

// ---------------------------------------------------------------------------
// Query editor (Phase 3)
// ---------------------------------------------------------------------------

/**
 * One column of a query result set. Slimmer than `ColumnMeta`: result
 * columns are anonymous expressions, not table columns.
 */
export interface ResultColumnMeta {
  name: string;
  /** Driver-native-ish type name, e.g. `bigint unsigned`, `varchar(64)`. */
  dataType: string;
}

/**
 * Per-statement outcome of `query_run_script`. One statement may yield
 * several outcomes (e.g. a procedure call returning multiple result sets).
 * Mirrors the internally-tagged `QueryOutcome` Rust enum (`kind`).
 */
export type QueryOutcome =
  | {
      kind: "result_set";
      columns: ResultColumnMeta[];
      rows: RowValue[][];
      elapsedMs: number;
      /** True when fetching stopped early because of the backend row cap. */
      truncated: boolean;
      /**
       * Full source statement text — lets updatable result grids detect the
       * backing table (Phase 9-A). Absent on older payloads.
       */
      sql?: string;
    }
  | {
      kind: "exec";
      affected: number;
      lastInsertId?: number | null;
      /** Server info string ("Rows matched: ...") when present. */
      info?: string | null;
      elapsedMs: number;
      /** Full source statement text (tx ledger bookkeeping). */
      sql?: string;
    }
  | {
      kind: "error";
      message: string;
      sqlSnippet: string;
      /** Full source statement text (full SQL logging). */
      sql?: string;
      /** PG 25P02: the failure poisoned an open transaction. */
      abortedTx?: boolean;
    };

/** One executed script in the persisted query history (most-recent-first). */
export interface HistoryEntry {
  id: string;
  sql: string;
  connName: string;
  executedAt: string;
}

/** Summary of a settings.json export (HeidiSQL "settings file" parity). */
export interface SettingsExportSummary {
  keys: number;
  sessions: number;
  path: string;
}

/** Summary of a settings.json import (sessions merge by id). */
export interface SettingsImportSummary {
  keysImported: number;
  sessionsAdded: number;
  sessionsUpdated: number;
}

/**
 * Per-statement EXPLAIN output (`query_explain`). Mirrors the Rust
 * `ExplainStatement`. Plan cells stay tagged [`RowValue`]s so the frontend
 * formats them with the same renderer as every other grid.
 */
export interface ExplainStatement {
  /** The EXPLAIN-wrapped statement actually sent (verbatim when skipped). */
  sql: string;
  /** The original statement text. */
  sourceSql: string;
  /** True for statement types that have no plan (SET/USE/DDL…). */
  skipped: boolean;
  /** Why the statement was skipped (only when skipped). */
  note?: string | null;
  /** Per-statement failure (driver error or "no plan rows"). */
  error?: string | null;
  /** Plan column names (engine-specific), present on successful plans. */
  columns?: string[] | null;
  rows: RowValue[][];
  elapsedMs: number;
}

/**
 * One saved SQL fragment (Phase 9-B helpers panel). Persisted in the
 * settings store; names are unique — re-saving a name replaces the entry.
 */
export interface Snippet {
  id: string;
  name: string;
  sql: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Table designer / object management (Phase 4)
// ---------------------------------------------------------------------------

export type IndexKind = "primary" | "unique" | "index" | "fulltext" | "spatial";

/** One table index (the primary key is an index named `PRIMARY`). */
export interface IndexMeta {
  name: string;
  kind: IndexKind;
  /** Indexed columns in order (prefix lengths are not modelled). */
  columns: string[];
  comment?: string | null;
  /**
   * On-disk size when the server reports it (HeidiSQL 12.21 parity):
   * MySQL/MariaDB via `mysql.innodb_index_stats`, PostgreSQL via
   * `pg_relation_size`; null on SQLite, non-InnoDB tables and restricted
   * accounts. Display-only — never sent back in ALTER payloads.
   */
  sizeBytes?: number | null;
}

/** One FOREIGN KEY constraint; `refDb` null means "same database". */
export interface ForeignKeyMeta {
  name: string;
  columns: string[];
  refDb?: string | null;
  refTable: string;
  refColumns: string[];
  /** Raw action text: CASCADE, SET NULL, RESTRICT, NO ACTION, SET DEFAULT. */
  onUpdate?: string | null;
  onDelete?: string | null;
  /**
   * Table this constraint lives on. Only set by the REVERSE lookup
   * (`obj_list_referencing_foreign_keys`), where the entry describes a child
   * table's constraint; forward listings omit it.
   */
  table?: string | null;
}

/** A table option round-tripped verbatim (AVG_ROW_LENGTH, PAGE_CHECKSUM...). */
export interface ExtraTableOption {
  key: string;
  value: string;
}

export interface TableOptions {
  engine?: string | null;
  charset?: string | null;
  collation?: string | null;
  comment?: string | null;
  autoIncrement?: number | null;
  rowFormat?: string | null;
  extra?: ExtraTableOption[];
  /** Raw partitioning clause, preserved verbatim. */
  partition?: string | null;
}

/** How `defaultValue` renders into DDL. */
export type DefaultKind = "none" | "null" | "value" | "expression";

/** One column of a table in designer form. */
export interface ColumnDef {
  name: string;
  /** Name when loaded from the server; drives CHANGE vs MODIFY. */
  previousName?: string | null;
  /** Full type text, e.g. `varchar(40)`, `int unsigned`, `enum('a','b')`. */
  dataType: string;
  nullable: boolean;
  defaultKind: DefaultKind;
  defaultValue?: string | null;
  autoIncrement: boolean;
  /** Raw `ON UPDATE <expr>` expression. */
  onUpdate?: string | null;
  /** Raw generated-column clause (`GENERATED ALWAYS AS (...) STORED`). */
  generated?: string | null;
  comment?: string | null;
  /** Attributes preserved verbatim on rebuilt definitions (SRID, ...). */
  preservedAttrs?: string[];
}

/** Full editable structure of one table (designer state). */
export interface TableDdl {
  db: string;
  table: string;
  columns: ColumnDef[];
  indexes: IndexMeta[];
  foreignKeys: ForeignKeyMeta[];
  options: TableOptions;
  checks?: string[];
  createSql: string;
}

/** Request shape of `obj_create_table`. */
export interface CreateTableRequest {
  name: string;
  columns: ColumnDef[];
  indexes?: IndexMeta[];
  foreignKeys?: ForeignKeyMeta[];
  options?: TableOptions;
}

/** Result of `obj_alter_table` (preview or partial apply). */
export interface AlterResult {
  statements: string[];
  warnings: string[];
  executed?: string[];
  error?: string | null;
}

/** `SHOW CREATE <object>` payload for views/routines/triggers/events. */
export interface ShowCreateResult {
  db: string;
  object: string;
  kind: "view" | "procedure" | "function" | "trigger" | "event";
  createSql: string;
}

export type RoutineKind = "procedure" | "function";

/** One stored procedure/function; the body is pulled lazily via DDL. */
export interface RoutineMeta {
  name: string;
  kind: RoutineKind;
  params?: string | null;
  returns?: string | null;
  comment?: string | null;
  definer?: string | null;
  created?: string | null;
}

export interface TriggerMeta {
  name: string;
  /** BEFORE / AFTER. */
  timing: string;
  /** INSERT / UPDATE / DELETE. */
  event: string;
  table: string;
  definer?: string | null;
  created?: string | null;
}

export interface EventMeta {
  name: string;
  status: string;
  eventType?: string | null;
  interval?: string | null;
  executeAt?: string | null;
  ends?: string | null;
  definer?: string | null;
  comment?: string | null;
}

/** Object kind for drops and code-editor tabs. */
export type ObjectKind = "table" | "view" | "routine" | "trigger" | "event";

export interface DropObjectRequest {
  db: string;
  kind: ObjectKind;
  name: string;
}

/** Per-object result of bulk operations. */
export interface ObjectOpResult {
  name: string;
  ok: boolean;
  error?: string | null;
}

/**
 * One table's bulk table editor request (MySQL/MariaDB parity): move to
 * another database and/or change engine/charset/collation. `null` = keep.
 */
export interface BulkAlterRequest {
  table: string;
  newDb?: string | null;
  engine?: string | null;
  charset?: string | null;
  collation?: string | null;
}

export type MaintenanceOp =
  | "analyze"
  | "optimize"
  | "repair"
  | "check"
  | "flush"
  | "checksum";

export interface MaintenanceResult {
  table: string;
  resultText: string;
}

// ---------------------------------------------------------------------------
// Export / import (Phase 5)
// ---------------------------------------------------------------------------

/** Output syntax of a grid/query export (mirrors `ExportFormat`). */
export type ExportFormat =
  | "csv"
  | "tsv"
  | "json"
  | "xml"
  | "html"
  | "markdown"
  | "latex"
  | "php"
  | "textile"
  /** Native Excel workbook (streaming OOXML writer; file output only). */
  | "xlsx"
  | "sql_inserts"
  /** Copy-as variant of sql_inserts (`REPLACE INTO`). */
  | "sql_replaces"
  /** Copy-as UPDATE statements (requires PK columns in the selection). */
  | "sql_updates";

/**
 * Where generated output lands. Internally tagged via `kind`
 * (`rename_all_fields = "camelCase"` on the Rust side).
 */
export type ExportDestination =
  | { kind: "file"; path: string; gzip: boolean }
  | { kind: "clipboard" }
  | { kind: "server"; connId: number; db: string };

/** Summary returned after a finished (or cancelled) export run. */
export interface ExportResult {
  bytesWritten: number;
  rows: number;
  elapsedMs: number;
  path?: string | null;
  cancelled: boolean;
}

/** Payload of the `export://progress` event. */
export interface ExportProgress {
  id: number;
  /** "structure" | "data" | "objects" | "done" | "cancelled". */
  phase: string;
  table?: string | null;
  rowsDone: number;
  totalTables: number;
  bytes: number;
}

/** Knobs for grid exports coming from the dialog. */
export interface GridExportOptions {
  delimiter?: string | null;
  quote?: string | null;
  nullText?: string | null;
  /** Primary-key column names for the `sql_updates` copy-as format. */
  pkColumns?: string[] | null;
}

/** Full option set of the "Export database as SQL" tool. */
export interface SqlDumpOptions {
  dbs: string[];
  /** Restrict tables per db; null dumps every base table. */
  tables?: string[] | null;
  what: DumpWhat;
  dropAdd: boolean;
  /** Emit DROP DATABASE IF EXISTS before the CREATE DATABASE header (MySQL). */
  dropDatabase: boolean;
  addLocks: boolean;
  completeInserts: boolean;
  extendedInserts: boolean;
  /** Rows per extended INSERT statement. */
  batchRows: number;
  /** Soft KB cap per extended INSERT (stay under max_allowed_packet). */
  maxInsertSizeKb: number;
  /** Milliseconds to sleep between emitted INSERT statements. */
  delayMs: number;
  useTransactions: boolean;
  createDbHeader: boolean;
  definerStrip: boolean;
  /** Strip AUTO_INCREMENT=N from CREATE TABLE. */
  stripAutoIncrement: boolean;
  includeViews: boolean;
  includeRoutines: boolean;
  includeTriggers: boolean;
  includeEvents: boolean;
  /** How duplicate rows are handled on import. */
  dataStatement: DataStatement;
  /** Empty the table before re-inserting its rows. */
  truncateBefore: boolean;
  hexBlobs: boolean;
  /** One file per object under `<dir>/<db>/` (HeidiSQL "Directory" mode). */
  perTableFiles: boolean;
}

export type DumpWhat = "structure_and_data" | "structure" | "data";

/** Heidi-style "Data" statement flavour for dumps. */
export type DataStatement =
  | "insert"
  | "insert_ignore"
  | "replace"
  | "delete_insert";

/** Per-object request for DDL export (designer parity). */
export interface DdlObjectRequest {
  db: string;
  kind: ObjectKind;
  name: string;
  /** Required when `kind` is routine. */
  routineKind?: RoutineKind | null;
}

/** Native-dialog file filter (`extensions` without dots). */
export interface FileDialogFilter {
  name: string;
  extensions: string[];
}

/** CSV dialect knobs (UTF-8 only in Phase 5). */
export interface CsvParseOptions {
  delimiter: string;
  quote: string;
  hasHeader: boolean;
  skipRows: number;
  emptyIsNull: boolean;
}

/** First-N preview of a CSV source. */
export interface CsvPreview {
  columns: string[];
  rows: (string | null)[][];
  /** Approximate record count (embedded newlines make it an estimate). */
  totalLinesEst: number;
}

/** One CSV column ↔ table column assignment. */
export interface MapSpec {
  csvColIdx: number;
  targetCol: string;
}

/** Column definition for create-new import targets (guessed TEXT/INT/…). */
export interface ImportColumnSpec {
  name: string;
  dataType: string;
}

export interface NewTableSpec {
  name: string;
  columns: ImportColumnSpec[];
}

export type ImportMode = "append" | "replace" | "insert_ignore" | "upsert";

export type ImportErrorMode = "abort" | "skip" | "through";

export interface ImportErrorItem {
  /** 1-based CSV record number (estimate). */
  line: number;
  message: string;
}

export interface ImportResult {
  inserted: number;
  skipped: number;
  errors: ImportErrorItem[];
  elapsedMs: number;
}

export interface SqlImportResult {
  statements: number;
  errors: string[];
  elapsedMs: number;
}

/** Payload of the `import://progress` event. */
export interface ImportProgress {
  phase: "import" | "sql" | "done";
  imported: number;
  skipped: number;
  totalEstimate?: number | null;
}

// ---------------------------------------------------------------------------
// Server tools (Phase 7)
// ---------------------------------------------------------------------------

/** One account (`mysql.user`) / role (`pg_roles`). */
export interface UserMeta {
  user: string;
  /** MySQL host part; absent on PostgreSQL roles. */
  host?: string | null;
  authPlugin?: string | null;
  passwordLastChanged?: string | null;
  /** MySQL ACCOUNT LOCK; PG maps non-login roles here. */
  locked: boolean;
  maxConnections?: number | null;
  /** MySQL ssl_type: "ANY" | "X509" | "SPECIFIED". */
  sslType?: string | null;
  sslCipher?: string | null;
  x509Issuer?: string | null;
  x509Subject?: string | null;
  /** Length of the stored password hash (feeds account-problem flags). */
  passwordHashLen?: number | null;
  /** MariaDB is_role — the account is a role, not a login account. */
  isRole?: boolean | null;
}

/** One parsed privilege scope of a GRANT. */
export interface GrantScope {
  /** e.g. "SELECT", "ALL PRIVILEGES". */
  privilege: string;
  /** "*" = global. */
  db?: string | null;
  table?: string | null;
  grantOption: boolean;
  /** Column-level targets when the privilege carried `(col, …)`. */
  columns?: string[];
  /** Routine grants: "FUNCTION" | "PROCEDURE" (name in `table`). */
  objectType?: string | null;
}

/** Raw SHOW GRANTS statements plus their parsed scopes. */
export interface GrantDetail {
  rawStatements: string[];
  scopes: GrantScope[];
  /** `GRANT <role> TO <account>` lines + default-role flags (when present). */
  roleGrants?: RoleGrant[];
}

/** One role assignment of an account (HeidiSQL's roles editor row). */
export interface RoleGrant {
  role: string;
  adminOption: boolean;
  /** Set on MySQL/MariaDB; the role is this account's default role. */
  defaultRole?: boolean | null;
}

/** Backend event: the session's effective default database changed. */
export interface CurrentDbEvent {
  connId: number;
  /** Database unqualified statements now resolve against; null = none. */
  database: string | null;
}

export interface RoleGrantRequest {
  role: string;
  /** Host part of the granted ROLE (MySQL roles are accounts too). */
  roleHost?: string | null;
  user: string;
  host?: string | null;
  adminOption: boolean;
  revoke: boolean;
}

/** One row of the process list. */
export interface ProcessInfo {
  id: number;
  user: string;
  host?: string | null;
  db?: string | null;
  command?: string | null;
  state?: string | null;
  info?: string | null;
  timeSeconds: number;
  waitEventType?: string | null;
  waitEvent?: string | null;
  /** True when this row is our own session. */
  isOwn: boolean;
}

export interface ServerVariable {
  name: string;
  value: string;
}

export interface StatusVariable {
  name: string;
  value: string;
}

/** Search mode of the find-text tool (regex is MySQL-only in v1). */
export type FindMode = "contains" | "prefix" | "whole" | "regex";

export interface FindTextRequest {
  dbs: string[];
  /** Restrict tables per db; null scans every base table. */
  tables?: string[] | null;
  search: string;
  mode: FindMode;
  caseSensitive: boolean;
  maxMatchesPerTable: number;
}

/** One hit of the find-text-on-server scan. */
export interface FindTextMatch {
  db: string;
  table: string;
  /** Column whose content matched (drives the preview). */
  column: string;
  /** First PK column; enables jump-to-row together with `rowPk`. */
  pkColumn?: string | null;
  /** Rendered PK values ("a|b" across PK columns, ctid when no PK). */
  rowPk: string;
  /** Matched cell rendered, truncated (~200 chars). */
  preview: string;
}

/** Payload of the `find://progress` event. */
export interface FindTextProgress {
  id: number;
  /** "scanning" | "table_done" | "done" | "cancelled". */
  phase: string;
  db?: string | null;
  table?: string | null;
  tablesDone: number;
  totalTables: number;
  matches: number;
}

/** Final outcome of `server_find_text_start`. */
export interface FindTextResult {
  id: number;
  matches: FindTextMatch[];
  cancelled: boolean;
  tablesScanned: number;
  elapsedMs: number;
}

export interface ResourceLimits {
  maxConnections?: number | null;
  maxUserConnections?: number | null;
  maxQueriesPerHour?: number | null;
  maxUpdatesPerHour?: number | null;
}

/** MySQL `ALTER USER … REQUIRE` posture (HeidiSQL's SSL combo). */
export type RequireSsl =
  | "none"
  | "ssl"
  | "x509"
  | {
      specified: {
        cipher?: string | null;
        issuer?: string | null;
        subject?: string | null;
      };
    };

export interface CreateUserRequest {
  user: string;
  /** MySQL only ('%' default); ignored on PostgreSQL. */
  host?: string | null;
  password?: string | null;
  authPlugin?: string | null;
}

export interface AlterUserRequest {
  newPassword?: string | null;
  newName?: string | null;
  authPlugin?: string | null;
  requireSsl?: RequireSsl | null;
  lock?: boolean | null;
  limits?: ResourceLimits;
}

export interface GrantRequest {
  user: string;
  host?: string | null;
  privileges: string[];
  /** null → global (*.*); table scope requires a database. */
  db?: string | null;
  table?: string | null;
  /** Column-level grant (`SELECT (col)`); needs db + table. MySQL only. */
  columns?: string[];
  /** Routine grants: "FUNCTION" | "PROCEDURE" (name rides in `table`). */
  objectType?: string | null;
  grantOption: boolean;
  revoke: boolean;
}

// ---------------------------------------------------------------------------
// AI assistant (Phase 12)
// ---------------------------------------------------------------------------

/** What the assistant is asked to do (mirrors `ai::AiMode`). */
export type AiMode = "generate" | "fix" | "explain" | "test";

/**
 * Endpoint + model configured in AI settings. The base URL includes the
 * version segment (OpenAI-compatible chat-completions schema).
 *
 * Non-secret on purpose: this crosses IPC as plain arguments. The API key
 * lives only in the encrypted credential store, read backend-side at
 * request time — it never enters webview state.
 */
export interface AiProviderConfig {
  baseUrl: string;
  model: string;
}

/** One assistant job (mirrors `ai::AiJob`); modes document what they read. */
export interface AiJob {
  mode: AiMode;
  /** SQL family of the connection: "mysql" | "postgresql" | "sqlite". */
  dialect: string;
  database?: string | null;
  /** Serialized schema text (metadata only — never row data). */
  schema?: string | null;
  prompt?: string | null;
  sql?: string | null;
  error?: string | null;
}

/** Incremental text delta streamed while a job runs. */
export interface AiStreamEvent {
  delta: string;
}

export interface AiRunResult {
  text: string;
  model: string;
}

/** Whether an API key is stored, plus a masked hint for the settings UI. */
export interface AiKeyStatus {
  hasKey: boolean;
  hint?: string | null;
}

// ---------------------------------------------------------------------------
// AI agent mode (Phase 13)
// ---------------------------------------------------------------------------

/**
 * One tool call on the OpenAI wire format. Field names mirror the Rust
 * serde output exactly (snake_case) because the frontend echoes these
 * payloads back verbatim.
 */
export interface AgentWireToolCall {
  /** "function" when produced by the backend. */
  type?: "function" | string;
  id: string;
  function: { name: string; arguments: string };
}

/**
 * One chat message: roles carry `content`, assistant tool-use turns carry
 * `tool_calls`, tool results carry `tool_call_id`.
 */
export interface AgentWireMessage {
  role: "system" | "user" | "assistant" | "tool" | string;
  content?: string | null;
  tool_calls?: AgentWireToolCall[];
  tool_call_id?: string;
}

/** Streaming events while an agent run executes. */
export type AgentEvent =
  | { kind: "text_delta"; delta: string }
  | { kind: "tool_start"; name: string }
  | { kind: "tool_end"; name: string; ok: boolean; summary: string }
  | { kind: "notice"; message: string };

/** A write paused for the user's decision. */
export interface AgentPendingWrite {
  call: AgentWireToolCall;
  sql: string;
  /** "write" | "ddl" | "unknown". */
  risk: string;
  /** Target snapshot from pause time — build grants from these. */
  connId: number;
  db: string;
}

/** A user-approved write, bound to connection + database + exact SQL. */
export interface AgentWriteGrant {
  sql: string;
  connId: number;
  db: string;
}

export interface AgentResume {
  approved: boolean;
  call: AgentWireToolCall;
  grant?: AgentWriteGrant | null;
}

export interface AgentRunRequest {
  messages: AgentWireMessage[];
  resume?: AgentResume | null;
}

export interface AgentRunResult {
  status: "done" | "awaiting_confirmation" | "cancelled";
  text: string;
  messages: AgentWireMessage[];
  pending?: AgentPendingWrite | null;
  turnsUsed: number;
}
