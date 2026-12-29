# HeidiSQL → DBobcat behavior parity

A behavior sweep of [HeidiSQL](https://www.heidisql.com/) (re-verified against
a fresh clone of its git repo, HEAD `4c196b9` 2026-10) against DBobcat,
mirroring the earlier t8y2/dbx sweep. Two purposes: record what already
behaves like HeidiSQL, and rank what is still worth copying. HeidiSQL is
GPL — behavior is copied, code is not.

## Parity — already behaves like HeidiSQL

- **Connections**: multiple saved sessions with groups/folders, colors,
  comments, SSH tunneling, SSL modes, keep-alive + silent reconnect,
  single-instance CLI handoff (`--connect`, `--new-query`).
- **Object tree**: refresh, favorites, drag-to-rename across databases,
  copy table (data/indexes/FKs), duplicate, truncate, maintenance submenu
  (Analyze/Optimize/Repair/Check/Flush/Checksum), bulk table editor
  (move db / engine / charset), create database with charset/collation.
- **Data grid**: virtualized, inline editing (enum/set/temporal/FK pickers),
  copy & paste rows, copy-as INSERT/REPLACE/UPDATE, quick filters,
  per-column filters + sort, find & replace, BLOB viewer, FK jump
  (forward + reverse), duplicate row, staged changes with undo.
- **Query tab**: F5/F9 run all, Ctrl+Enter run selection, per-statement
  results, EXPLAIN / EXPLAIN ANALYZE, SQL formatter, autocomplete,
  snippets, query history, stop-on-error switch, DDL-in-transaction guard.
- **Export/import**: SQL dump with Heidi's option set (structure/data modes,
  DROP IF EXISTS, extended inserts, REPLACE / DELETE+INSERT, transactions,
  blobs as hex, routines/triggers/events), CSV/TSV/JSON/XML/HTML/MD/LaTeX/
  PHP/XLSX, gzip, clipboard/server destinations; CSV import wizard with
  mapping + upsert modes; SQL file import.
- **Server tools**: process list + kill (query-only or full), variables
  (SET GLOBAL on MySQL), status counters, find text on server (Heidi's
  "Search in databases", incl. regex on MySQL), transactions UI with
  manual commit + isolation levels.
- **ER diagram**: React Flow rebuild of Heidi's graph tab (routing, export,
  copy SQL).

## Copied 2026-10-21 — active database (this change)

HeidiSQL's tree selection and its query-window database combo both drive the
session's current database; DBobcat's tree click only expanded the node and
the query tab's database picker was autocomplete-only, so unqualified
statements in a new query tab failed with MySQL's `No database selected`.

- **Tree selection switches the session database**: clicking a database in
  the object tree issues `USE <db>` on the connection (MySQL/MariaDB) and
  the row is highlighted as the active database; the chevron alone
  expands/collapses, mirroring the table rows.
- **Query-tab picker = the session database**: the toolbar database combo
  and the columns helper's database select switch the same session
  database, so the completion context can never disagree with the
  execution target. PostgreSQL sessions are bound to one database (only
  the connected name is accepted) and SQLite is file-per-session (no
  round trip).
- **Survives silent reconnects**: the connection actor re-applies the
  selected database after a redial instead of dropping back to the saved
  session default.

## Copied 2026-10-05 — user manager (this change)

Verified against HeidiSQL `source/usermanager.pas` (`FormCreate`,
`btnSaveClick`, `btnCloneUser`):

- **Privilege matrix**: privileges grouped into HeidiSQL's Read (green) /
  Write (maroon) / Administration (navy) categories with its exact
  membership, layered per scope — global ⊇ database, with global-only
  privileges hidden at database scope.
- **Staged edits + Save**: checkbox changes accumulate per object
  (global + each database) and Save diffs them into `REVOKE GRANT OPTION
  FOR…` / `REVOKE …` / `GRANT … [WITH GRANT OPTION]` — HeidiSQL's
  `btnSaveClick` behavior — instead of immediate per-click apply.
- **Duplicate user** (HeidiSQL's Clone button): creates the account, then
  replays the source account's parsed grant scopes onto it; USAGE/PROXY
  scopes are skipped and reported.
- **PostgreSQL guard**: the matrix hides the global scope (PG has no
  db-less grants) and lands on the first database.

## Copied 2026-10-06 — gap sweep from the fresh clone (this change)

Verified against the live git repo (`source/usermanager.pas`, `tabletools.pas`,
`editvar.pas`, `main.pas`):

- **REQUIRE SSL / X509 account clause** (gap #1): `RequireSsl` posture
  (NONE / SSL / X509 / Specified cipher+issuer+subject) on
  `user_alter` + a Settings combo mirroring Heidi's `comboSSL` labels;
  Specified-with-no-attributes degrades to SSL rather than matching empty
  patterns. Current posture is read back from `mysql.user.ssl_type` via a
  Heidi-style `SHOW COLUMNS` column peek.
- **Account problem flags** (gap #7): accounts with an empty password hash or
  an off-length native hash (≠ 16/41; Heidi's `upEmptyPassword` /
  `upInvalidPasswordLen`) render red in the account list with a tooltip.
- **Host-pattern suggestions** (gap #9): the create-user host field offers
  hosts already present on the server (Heidi's host combo).
- **One file per object in SQL dumps** (gap #6): Heidi's "Directory" output
  mode — a `pick_folder` destination writing `<dir>/<db>/<object>.sql`, each
  file carrying the dump preamble so it imports standalone; routines/
  triggers/events are kind-prefixed to avoid same-namespace collisions.
- **Session color on the tab bar** (gap #5): the connected session's color
  shows as a chip on the tab strip and tints the active tab icon (Heidi
  paints tabset/gutter; status bar already showed the dot).
- **Variable edit scope** (gap #8, corrected): Heidi's variable editor
  (`editvar.pas`) offers a SESSION/GLOBAL radio emitting `SET @@…` — not
  user `@variables`, which cannot be listed server-side. Our variables tab
  now has the same scope choice (session affects only this app's
  connection); the doc previously mis-stated this as a user-variable editor.
- **Per-session database filter** (gap #4): dropped — the fresh clone has no
  per-session filter setting; Heidi's "Databases filter" is the main-window
  tree filter box, which DBobcat already has (with regex support).

## Copied 2026-10-06 (loop 2) — parity loop until no gaps remain

Second pass of the loop, same fresh clone:

- **Routine & column-level privilege objects** (former gap #1): the
  add-privilege dialog now offers object kinds — table/view, procedure,
  function — plus a column picker. Routines grant EXECUTE/ALTER ROUTINE as
  `ON FUNCTION|PROCEDURE `db`.`name```; columns grant
  `SELECT (`id`, `name`)` with Heidi's FPrivsColumn vocabulary
  (SELECT/INSERT/UPDATE/REFERENCES). `parse_grant_statements` keeps column
  lists and object types on `GrantScope`, so duplicate-user replay replays
  them verbatim.
- **Roles** (former gap #2): a Roles tab per account — Heidi's roles editor
  (No / Assigned / With admin option) with staged changes + Save, reading
  `GRANT <role> TO <account>` lines from SHOW GRANTS exactly like
  `usermanager.pas`. Default role from `mysql.default_roles` (MariaDB `SET
  DEFAULT ROLE … FOR`, MySQL 8 `… TO`); PG memberships from pg_auth_members.
  MariaDB role candidates come from `is_role` (now on `UserMeta`); on MySQL 8
  every account doubles as a role candidate.
- **Generate data** (former gap #4): `lib/data-gen.ts` — type-aware fake
  values (int/decimal/varchar with length cap/enum/set/date/time/datetime/
  uuid/json/bytes, skipping auto_increment) staged into insert rows from the
  grid context menu; Heidi's tmGenerateData analog.
- **Verified already at parity** in this pass: insert-file→BLOB cell
  (BlobViewerDialog "Load from file…"), column show/hide with persistence
  (`grid-columns.ts`), multi-column sorting (`SortSpec[]`), AI SQL
  generation (our assistant vs Heidi's Sequal.Suggest). Heidi's
  `change_password.pas` form is unreferenced dead code in its own source —
  the user manager's password field covers the behavior.

## Copied 2026-11-05 — HeidiSQL 12.21 index sizes (this change)

A fresh sweep of the 12.21/12.22 release notes (the previous sweeps targeted
the master branch) against DBobcat:

- **Per-index sizes** (12.21 "table editor shows size of indexes",
  "display size of each index and paint a color bar behind it"): the
  designer's index cards now show the on-disk size with Heidi's
  proportional bar behind the number, scaled to the table's largest index.
  Heidi's own source — MySQL/MariaDB sizes from `mysql.innodb_index_stats`
  (`stat_value * @@innodb_page_size`, one query, errors ignored for
  restricted accounts); PostgreSQL via `pg_relation_size` over `pg_index`
  (Heidi's 12.22 refinement); SQLite reports none. Sizes are display-only
  and never sent back in ALTER payloads.
- **Verified already at parity** from the same release: columns as
  children of tables in the tree (opt-in, lazily loaded — DbTree has had
  this from the start), PostgreSQL user manager (12.21 experimental,
  ours shipped earlier), roles in the user manager (12.17), ENUM columns
  on PostgreSQL (12.17), completion-proposal ranking/wrap-around
  (CodeMirror native).

Researched, not copied this pass (queued):

- **SQL help browser** (older Heidi feature, `HELP 'topic'` windows) —
  small; needs a server-side help query + topic list panel.
- **Large-file execution without full loading** — Heidi streams huge SQL
  scripts statement-by-statement; our SQL file import reads the whole file
  into memory first.
- **MSSQL / Interbase / Firebird connection types** — driver-scale work,
  a scope decision rather than a port.

## Deferred (no faithful port without major work)

1. **Printing** — Heidi's `printlist.pas` prints grids/diagrams with
   print-preview. Webview printing is unreliable and DBobcat's surfaces all
   export (CSV/XLSX/HTML, SVG/PNG for diagrams) — deferred until there is
   real demand for a print stylesheet path.
2. **Structure sync across connections** — Heidi's `syncdb.pas` copies and
   syncs table structures between two servers. A faithful port needs
   cross-server schema diffing + ALTER synthesis (a project of its own);
   DBobcat's designer covers single-table diffing today.
3. **MySQL 8 partial revokes** — Heidi also leaves these unparseable in its
   privilege tree; both tools show the raw statement.

## Rejected scope

- MDI/one-window-per-connection (HeidiSQL's whole window model) — DBobcat is
  a single window by design.
- External `plink.exe` SSH fallback — we ship russh with TOFU host keys.
- Portable/INI settings — Tauri app conventions.
- Plugin architecture, IPv6 session "network type" plumbing, Steam-distro
  quirks.

## Notes

- The matrix privilege lists intentionally omit MariaDB 10.5+ granular
  privileges (BINLOG ADMIN, SET USER, …) and DELETE HISTORY; the backend
  allowlist (`server_admin.rs::MYSQL_PRIVILEGES`) is the gate — extend both
  together when adding them.
- PG grants parse from `information_schema.role_table_grants`, so schema-
  level grants show as `SCHEMA <name>` rows in raw statements and do not
  participate in the matrix.
