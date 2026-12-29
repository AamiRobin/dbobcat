import { describe, expect, it } from "bun:test";

import type { GrantScope } from "@/types/ipc";
import {
  buildCloneGrants,
  diffScope,
  isDirty,
  matrixSections,
  scopeServerState,
  userProblems,
} from "./user-privileges";

function scope(
  privilege: string,
  db: string | null,
  table: string | null = null,
  grantOption = false,
): GrantScope {
  return { privilege, db, table, grantOption };
}

describe("matrixSections", () => {
  it("groups the global scope into HeidiSQL's read/write/admin categories", () => {
    const sections = matrixSections("mysql", "global");
    expect(sections.map((s) => s.category)).toEqual(["read", "write", "admin"]);
    const read = sections[0].privileges;
    expect(read).toContain("SELECT");
    expect(read).toContain("SHOW DATABASES");
    const write = sections[1].privileges;
    expect(write).toContain("CREATE TEMPORARY TABLES");
    expect(write).toContain("CREATE TABLESPACE");
    const admin = sections[2].privileges;
    expect(admin).toContain("REPLICATION SLAVE");
    expect(admin).toContain("CREATE USER");
  });

  it("hides global-only privileges at database scope", () => {
    const names = (scope_: "global" | "db") =>
      matrixSections("mysql", scope_).flatMap((s) => s.privileges);
    const db = names("db");
    // Table-level privileges stay grantable on a database.
    expect(db).toContain("SELECT");
    expect(db).toContain("SHOW VIEW");
    expect(db).toContain("CREATE TEMPORARY TABLES");
    // Global-only drops out.
    for (const globalOnly of [
      "SHOW DATABASES",
      "PROCESS",
      "RELOAD",
      "SHUTDOWN",
      "FILE",
      "SUPER",
      "CREATE USER",
      "REPLICATION CLIENT",
      "CREATE TABLESPACE",
    ]) {
      expect(db).not.toContain(globalOnly);
    }
    expect(names("global")).toContain("SHOW DATABASES");
  });

  it("switches lists per dialect with no engine leakage", () => {
    const pg = matrixSections("postgres", "db").flatMap((s) => s.privileges);
    expect(pg).toContain("TRUNCATE");
    expect(pg).toContain("CONNECT");
    expect(pg).not.toContain("SHOW VIEW");
    expect(pg).not.toContain("RELOAD");
  });
});

describe("scopeServerState", () => {
  it("matches the global scope on db '*'", () => {
    const state = scopeServerState(
      [scope("SELECT", "*"), scope("INSERT", "shop"), scope("DELETE", "shop", "orders")],
      "mysql",
      null,
    );
    expect(state.granted.has("SELECT")).toBe(true);
    expect(state.granted.has("INSERT")).toBe(false); // other db
    expect(state.granted.has("DELETE")).toBe(false); // table scope
  });

  it("matches a database scope but not table-level rows", () => {
    const state = scopeServerState(
      [scope("SELECT", "shop"), scope("UPDATE", "shop", "orders")],
      "mysql",
      "shop",
    );
    expect(state.granted.has("SELECT")).toBe(true);
    expect(state.granted.has("UPDATE")).toBe(false);
  });

  it("expands ALL PRIVILEGES to the full matrix and picks up grant option", () => {
    const state = scopeServerState(
      [scope("ALL PRIVILEGES", "shop", null, true)],
      "mysql",
      "shop",
    );
    expect(state.granted.has("SELECT")).toBe(true);
    expect(state.granted.has("RELOAD")).toBe(false); // global-only not implied by db grant
    expect(state.granted.has("CREATE TEMPORARY TABLES")).toBe(true);
    expect(state.grantOption).toBe(true);
  });

  it("ignores USAGE", () => {
    const state = scopeServerState([scope("USAGE", "*")], "mysql", null);
    expect(state.granted.size).toBe(0);
  });
});

describe("diffScope", () => {
  const server = {
    granted: new Set(["SELECT", "UPDATE"]),
    grantOption: false,
  };

  it("returns no statements when nothing is staged", () => {
    expect(diffScope(server, undefined)).toEqual({
      revokeOptionFor: [],
      revoke: [],
      grant: [],
      grantWithOption: false,
    });
    expect(diffScope(server, { privs: {}, grantOption: null })).toEqual({
      revokeOptionFor: [],
      revoke: [],
      grant: [],
      grantWithOption: false,
    });
  });

  it("splits adds and removes", () => {
    const diff = diffScope(server, { privs: { SELECT: false, INSERT: true }, grantOption: null });
    expect(diff.revoke).toEqual(["SELECT"]);
    expect(diff.grant).toEqual(["INSERT"]);
  });

  it("strips a dropped grant option while keeping privileges", () => {
    const withOption = { granted: new Set(["SELECT"]), grantOption: true };
    const diff = diffScope(withOption, { privs: {}, grantOption: false });
    expect(diff.revokeOptionFor).toEqual(["SELECT"]);
    expect(diff.revoke).toEqual([]);
    expect(diff.grant).toEqual([]);
  });

  it("re-issues the grant to attach a newly checked option", () => {
    const diff = diffScope(server, { privs: {}, grantOption: true });
    expect(diff.grant).toEqual(["SELECT", "UPDATE"]);
    expect(diff.grantWithOption).toBe(true);
    expect(diff.revokeOptionFor).toEqual([]);
  });

  it("attaches the option to newly granted privileges only via the flag", () => {
    const diff = diffScope(server, { privs: { INSERT: true }, grantOption: true });
    expect(diff.grant).toEqual(["INSERT"]);
    expect(diff.grantWithOption).toBe(true);
  });

  it("is dirty only when edits touch something", () => {
    expect(isDirty(undefined)).toBe(false);
    expect(isDirty({ privs: {}, grantOption: null })).toBe(false);
    expect(isDirty({ privs: { SELECT: true }, grantOption: null })).toBe(true);
    expect(isDirty({ privs: {}, grantOption: false })).toBe(true);
  });
});

describe("buildCloneGrants", () => {
  it("merges scopes per object and maps global to null db", () => {
    const { grants, skipped } = buildCloneGrants([
      scope("SELECT", "*"),
      scope("INSERT", "*", null, true),
      scope("SELECT", "shop"),
      scope("UPDATE", "shop"),
      scope("SELECT", "shop", "orders", true),
      scope("SELECT", "shop", "orders", true), // duplicate folds in
    ]);
    expect(skipped).toEqual([]);
    expect(grants).toHaveLength(4);
    expect(grants).toContainEqual({ privileges: ["SELECT"], db: null, table: null, grantOption: false, columns: [], objectType: null });
    expect(grants).toContainEqual({ privileges: ["INSERT"], db: null, table: null, grantOption: true, columns: [], objectType: null });
    expect(grants).toContainEqual({ privileges: ["SELECT", "UPDATE"], db: "shop", table: null, grantOption: false, columns: [], objectType: null });
    expect(grants).toContainEqual({ privileges: ["SELECT"], db: "shop", table: "orders", grantOption: true, columns: [], objectType: null });
  });

  it("keeps column-level and routine grants distinct when replaying", () => {
    const { grants } = buildCloneGrants([
      { privilege: "SELECT", db: "shop", table: "users", grantOption: false, columns: ["id"] },
      { privilege: "SELECT", db: "shop", table: "users", grantOption: false }, // different grant
      { privilege: "EXECUTE", db: "shop", table: "fn_balance", grantOption: false, objectType: "FUNCTION" },
      { privilege: "ALTER ROUTINE", db: "shop", table: "fn_balance", grantOption: false, objectType: "FUNCTION" },
    ]);
    expect(grants).toHaveLength(3);
    expect(grants).toContainEqual({
      privileges: ["SELECT"], db: "shop", table: "users", grantOption: false,
      columns: ["id"], objectType: null,
    });
    expect(grants).toContainEqual({
      privileges: ["EXECUTE", "ALTER ROUTINE"], db: "shop", table: "fn_balance",
      grantOption: false, columns: [], objectType: "FUNCTION",
    });
  });

  it("keeps a comma-named column distinct from two columns", () => {
    const { grants } = buildCloneGrants([
      { privilege: "SELECT", db: "shop", table: "t", grantOption: false, columns: ["a", "b"] },
      { privilege: "SELECT", db: "shop", table: "t", grantOption: false, columns: ["a,b"] },
    ]);
    expect(grants).toHaveLength(2);
    expect(grants[0].columns).toEqual(["a", "b"]);
    expect(grants[1].columns).toEqual(["a,b"]);
  });

  it("reports USAGE and PROXY as skipped instead of replaying them", () => {
    const { grants, skipped } = buildCloneGrants([
      scope("USAGE", "*"),
      scope("PROXY", "'dba'@'%'"),
      scope("SELECT", "shop"),
    ]);
    expect(grants).toHaveLength(1);
    expect(skipped).toEqual(["USAGE", "PROXY"]);
  });
});

describe("userProblems (HeidiSQL account flags)", () => {
  it("flags empty hashes like Heidi's upEmptyPassword", () => {
    expect(
      userProblems({
        user: "u",
        host: "%",
        authPlugin: "mysql_native_password",
        passwordHashLen: 0,
      }),
    ).toEqual(["empty-password"]);
  });

  it("flags off-length native hashes like upInvalidPasswordLen", () => {
    expect(
      userProblems({
        user: "u",
        host: "%",
        authPlugin: "mysql_native_password",
        passwordHashLen: 20,
      }),
    ).toEqual(["odd-hash-length"]);
  });

  it("accepts the valid native hash lengths (16 old / 41 hex)", () => {
    for (const len of [16, 41]) {
      expect(
        userProblems({
          user: "u",
          host: "%",
          authPlugin: "mysql_native_password",
          passwordHashLen: len,
        }),
      ).toEqual([]);
    }
  });

  it("ignores hash length for plugins without a fixed scheme", () => {
    expect(
      userProblems({
        user: "u",
        host: "%",
        authPlugin: "caching_sha2_password",
        passwordHashLen: 90,
      }),
    ).toEqual([]);
  });

  it("treats a missing plugin column as length-checked (pre-5.7 servers)", () => {
    expect(
      userProblems({ user: "u", host: "%", passwordHashLen: 3 }),
    ).toEqual(["odd-hash-length"]);
  });

  it("never flags PostgreSQL roles or servers without a hash column", () => {
    expect(
      userProblems({ user: "u", host: null, passwordHashLen: 0 }),
    ).toEqual([]);
    expect(
      userProblems({ user: "u", host: "%", passwordHashLen: null }),
    ).toEqual([]);
  });
});
