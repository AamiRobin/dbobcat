import type { GrantScope } from "@/types/ipc";

/**
 * HeidiSQL-style user-manager privilege model. Category membership mirrors
 * HeidiSQL's user manager (source/usermanager.pas, FormCreate): read
 * privileges render green, write maroon, admin navy. Scope membership follows
 * HeidiSQL's layering — table-level privileges are also grantable on a
 * database and globally; database-level ones only on a database or globally;
 * the rest are global-only.
 */

export type PrivilegeCategory = "read" | "write" | "admin";

/** Scopes the privilege matrix edits. `db` = database-level grant. */
export type MatrixScope = "global" | "db";

interface PrivilegeMeta {
  name: string;
  category: PrivilegeCategory;
  /** Lowest scope the privilege is grantable at; "table" implies db+global. */
  level: "global" | "db" | "table";
}

const MYSQL_PRIVILEGES: PrivilegeMeta[] = [
  // Read (HeidiSQL renders green).
  { name: "SELECT", category: "read", level: "table" },
  { name: "SHOW VIEW", category: "read", level: "table" },
  { name: "SHOW DATABASES", category: "read", level: "global" },
  { name: "PROCESS", category: "read", level: "global" },
  { name: "EXECUTE", category: "read", level: "global" },
  // Write (maroon).
  { name: "CREATE", category: "write", level: "table" },
  { name: "INSERT", category: "write", level: "table" },
  { name: "UPDATE", category: "write", level: "table" },
  { name: "DELETE", category: "write", level: "table" },
  { name: "ALTER", category: "write", level: "table" },
  { name: "DROP", category: "write", level: "table" },
  { name: "INDEX", category: "write", level: "table" },
  { name: "REFERENCES", category: "write", level: "table" },
  { name: "CREATE VIEW", category: "write", level: "table" },
  { name: "TRIGGER", category: "write", level: "table" },
  { name: "EVENT", category: "write", level: "table" },
  { name: "CREATE TEMPORARY TABLES", category: "write", level: "db" },
  { name: "CREATE ROUTINE", category: "write", level: "db" },
  { name: "ALTER ROUTINE", category: "write", level: "global" },
  { name: "CREATE TABLESPACE", category: "write", level: "global" },
  // Admin (navy).
  { name: "RELOAD", category: "admin", level: "global" },
  { name: "SHUTDOWN", category: "admin", level: "global" },
  { name: "LOCK TABLES", category: "admin", level: "db" },
  { name: "FILE", category: "admin", level: "global" },
  { name: "REPLICATION CLIENT", category: "admin", level: "global" },
  { name: "REPLICATION SLAVE", category: "admin", level: "global" },
  { name: "SUPER", category: "admin", level: "global" },
  { name: "CREATE USER", category: "admin", level: "global" },
];

const POSTGRES_PRIVILEGES: PrivilegeMeta[] = [
  { name: "SELECT", category: "read", level: "table" },
  { name: "EXECUTE", category: "read", level: "table" },
  { name: "USAGE", category: "read", level: "table" },
  { name: "INSERT", category: "write", level: "table" },
  { name: "UPDATE", category: "write", level: "table" },
  { name: "DELETE", category: "write", level: "table" },
  { name: "TRUNCATE", category: "write", level: "table" },
  { name: "REFERENCES", category: "write", level: "table" },
  { name: "TRIGGER", category: "write", level: "table" },
  { name: "CREATE", category: "admin", level: "table" },
  { name: "CONNECT", category: "admin", level: "table" },
  { name: "TEMPORARY", category: "admin", level: "table" },
  { name: "SET", category: "admin", level: "table" },
  { name: "ALTER SYSTEM", category: "admin", level: "table" },
];

/** Row order: read, write, admin; alphabetical within a category. */
export interface MatrixSection {
  category: PrivilegeCategory;
  privileges: string[];
}

export function matrixSections(
  dialect: "mysql" | "postgres",
  scope: MatrixScope,
): MatrixSection[] {
  // Global scope accepts everything; database scope excludes global-only
  // privileges (HeidiSQL's FPrivsDb ⊂ FPrivsGlobal layering).
  const picked = (dialect === "postgres" ? POSTGRES_PRIVILEGES : MYSQL_PRIVILEGES)
    .filter((p) => scope === "global" || p.level !== "global");
  const categories: PrivilegeCategory[] = ["read", "write", "admin"];
  return categories.map((category) => ({
    category,
    privileges: picked
      .filter((p) => p.category === category)
      .map((p) => p.name)
      .sort((a, b) => a.localeCompare(b)),
  }));
}

/** HeidiSQL's per-category text colors (green / maroon / navy). */
export const CATEGORY_CLASS: Record<PrivilegeCategory, string> = {
  read: "text-green-600 dark:text-green-400",
  write: "text-red-700 dark:text-red-400",
  admin: "text-blue-700 dark:text-blue-400",
};

// ---------------------------------------------------------------------------
// Server state per scope
// ---------------------------------------------------------------------------

export interface ScopeServerState {
  granted: Set<string>;
  grantOption: boolean;
}

/**
 * Checked state of the matrix for one scope, derived from parsed SHOW GRANTS
 * scopes. `ALL PRIVILEGES`/`ALL` expands to every matrix privilege; USAGE and
 * unparseable scopes are ignored.
 */
export function scopeServerState(
  scopes: GrantScope[],
  dialect: "mysql" | "postgres",
  db: string | null,
): ScopeServerState {
  const wanted = scopes.filter((s) => {
    if (s.table) return false; // table-level scopes live in the add-privilege dialog
    if (db === null) return s.db === "*";
    return s.db === db;
  });
  const grantOption = wanted.some((s) => s.grantOption);
  const hasAll = wanted.some(
    (s) => s.privilege === "ALL PRIVILEGES" || s.privilege === "ALL",
  );
  const granted = new Set<string>();
  if (hasAll) {
    // ALL PRIVILEGES implies every privilege grantable at this scope — the
    // global-only set never comes along on a database-level grant.
    const scopeKind: MatrixScope = db === null ? "global" : "db";
    for (const name of matrixSections(dialect, scopeKind).flatMap((sec) => sec.privileges)) {
      granted.add(name);
    }
  } else {
    for (const s of wanted) {
      // MySQL privilege names are case-insensitive; SHOW GRANTS uses uppercase.
      const upper = s.privilege.toUpperCase();
      if (upper !== "USAGE") granted.add(upper);
    }
  }
  return { granted, grantOption };
}

// ---------------------------------------------------------------------------
// Staged diff (HeidiSQL's Save behavior)
// ---------------------------------------------------------------------------

/** One scope's pending checkbox edits, overlaying the server state. */
export interface ScopeEdits {
  /** Privilege → desired checked state; only touched privileges appear. */
  privs: Record<string, boolean>;
  /** Desired grant-option state; null = unchanged. */
  grantOption: boolean | null;
}

export function isDirty(edits: ScopeEdits | undefined): boolean {
  if (!edits) return false;
  return Object.keys(edits.privs).length > 0 || edits.grantOption !== null;
}

/** Statements the Save button must run for one scope, in execution order. */
export interface ScopeDiff {
  /** REVOKE GRANT OPTION FOR … (strip option while keeping privileges). */
  revokeOptionFor: string[];
  /** REVOKE priv, priv … */
  revoke: string[];
  /** GRANT priv, priv … (empty = no grant statement). */
  grant: string[];
  /** WITH GRANT OPTION on the GRANT statement. */
  grantWithOption: boolean;
}

const EDIT_ONLY = new Set(["USAGE", "PROXY"]);

/**
 * Diff server state against staged edits for one scope. Mirrors HeidiSQL's
 * btnSave: revokes first, then grants; a dropped grant option is stripped
 * with `REVOKE GRANT OPTION FOR`; a newly checked option re-issues the GRANT
 * with `WITH GRANT OPTION` even when no privilege is newly added.
 */
export function diffScope(
  server: ScopeServerState,
  edits: ScopeEdits | undefined,
): ScopeDiff {
  if (!edits) return { revokeOptionFor: [], revoke: [], grant: [], grantWithOption: server.grantOption };

  const desired = new Set(server.granted);
  for (const [priv, on] of Object.entries(edits.privs)) {
    if (EDIT_ONLY.has(priv.toUpperCase())) continue;
    if (on) desired.add(priv.toUpperCase());
    else desired.delete(priv.toUpperCase());
  }
  const desiredOption = edits.grantOption ?? server.grantOption;

  const revoke: string[] = [...server.granted].filter((p) => !desired.has(p));
  const grant: string[] = [...desired].filter((p) => !server.granted.has(p));

  // Re-grant existing privileges so the WITH GRANT OPTION clause attaches.
  if (desiredOption && desired.size > 0 && grant.length === 0) {
    grant.push(...desired);
  }

  const revokeOptionFor =
    server.grantOption && !desiredOption
      ? desired.size > 0
        ? [...desired]
        : [...server.granted]
      : [];

  return { revokeOptionFor, revoke, grant, grantWithOption: desiredOption };
}

// ---------------------------------------------------------------------------
// Clone user (HeidiSQL's Clone button)
// ---------------------------------------------------------------------------

export interface ReplayGrant {
  privileges: string[];
  db: string | null;
  table: string | null;
  grantOption: boolean;
  /** Column-level targets replayed verbatim (empty = object-level). */
  columns?: string[];
  /** Routine grants: "FUNCTION" | "PROCEDURE". */
  objectType?: string | null;
}

/**
 * Turn an account's parsed scopes into GRANT statements replayable onto a
 * new account: scopes merge per (db, table, grant option, columns, object
 * type); global scopes (db "*") become backend-global (db null). USAGE
 * carries no rights and PROXY needs a different syntax — both are reported
 * as skipped instead.
 */
export function buildCloneGrants(
  scopes: GrantScope[],
): { grants: ReplayGrant[]; skipped: string[] } {
  const groups = new Map<string, ReplayGrant>();
  const skipped = new Set<string>();
  for (const s of scopes) {
    const upper = s.privilege.toUpperCase();
    if (upper === "USAGE" || upper === "PROXY") {
      skipped.add(upper);
      continue;
    }
    const db = s.db === "*" ? null : (s.db ?? null);
    const objectType = s.objectType ?? null;
    // Column lists participate in the key: SELECT(id) and SELECT(name) are
    // distinct grants, and a column grant must never merge with its
    // table-level sibling.
    const columns = [...(s.columns ?? [])].sort();
    // JSON (not join): a column literally named "a,b" must not merge with
    // the distinct grant on columns ["a", "b"].
    const key = `${db ?? "*"}\u0000${s.table ?? ""}\u0000${s.grantOption ? 1 : 0}\u0000${objectType ?? ""}\u0000${JSON.stringify(columns)}`;
    const existing = groups.get(key);
    if (existing) {
      if (!existing.privileges.includes(upper)) existing.privileges.push(upper);
    } else {
      groups.set(key, {
        privileges: [upper],
        db,
        table: s.table ?? null,
        grantOption: s.grantOption,
        columns,
        objectType,
      });
    }
  }
  return { grants: [...groups.values()], skipped: [...skipped] };
}

// ---------------------------------------------------------------------------
// Account problem flags (HeidiSQL usermanager.pas TUserProblem)
// ---------------------------------------------------------------------------

export type UserProblem = "empty-password" | "odd-hash-length";

export interface UserProblemMeta {
  user: string;
  host?: string | null;
  authPlugin?: string | null;
  /** Length of the stored hash; null/undefined = server had no column. */
  passwordHashLen?: number | null;
}

/**
 * HeidiSQL's account-list warnings (FormCreate): an empty hash renders the
 * row red; a hash whose length does not match the plugin's scheme does too.
 * Only native-style plugins carry fixed hash lengths (16 old / 41 hex), so
 * the length check applies to `mysql_native_password`/`mysql_old_password`
 * accounts — and to rows from servers without a plugin column at all
 * (`authPlugin` undefined is indistinguishable from an empty plugin here;
 * those accounts cannot log in anyway). PostgreSQL roles are never flagged.
 */
export function userProblems(u: UserProblemMeta): UserProblem[] {
  if (u.host === null || u.host === undefined) return [];
  const len = u.passwordHashLen;
  if (len === null || len === undefined) return [];
  if (len === 0) return ["empty-password"];

  const plugin = u.authPlugin ?? "";
  const lengthMatters =
    u.authPlugin === undefined ||
    plugin === "" ||
    /^(mysql_native_password|mysql_old_password)$/.test(plugin);
  const lengthValid = len === 16 || len === 41;
  if (lengthMatters && !lengthValid) return ["odd-hash-length"];
  return [];
}
