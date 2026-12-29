import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, Plus, RefreshCw, Search, ShieldOff } from "lucide-react";

import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyPlaceholder } from "@/components/layout/EmptyPlaceholder";
import { Badge } from "@/components/ui/badge";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  dbKeys,
  fetchColumns,
  fetchDatabases,
  fetchTables,
  TREE_STALE_TIME,
} from "@/lib/db-queries";
import { fetchRoutines, objKeys } from "@/lib/object-queries";
import {
  alterUser,
  commonPrivileges,
  createUser,
  dropUser,
  fetchUserGrants,
  fetchUsers,
  grantRevoke,
  grantRole,
  serverKeys,
  setDefaultRole,
  userLabel,
} from "@/lib/server-queries";
import {
  buildCloneGrants,
  CATEGORY_CLASS,
  diffScope,
  isDirty,
  matrixSections,
  scopeServerState,
  userProblems,
  type ScopeEdits,
} from "@/lib/user-privileges";
import { cn } from "@/lib/utils";
import { log } from "@/stores/log";
import { notify } from "@/lib/toast";
import type { Tab } from "@/stores/tabs";
import type { GrantScope, RoleGrant, UserMeta } from "@/types/ipc";
import { useConnectionStore } from "@/stores/connection";

/**
 * User manager (Phase 7; HeidiSQL-style behaviors since the parity sweep —
 * docs/heidisql-parity.md). Left: account list with duplicate; right:
 * privilege matrix with staged edits + save, settings, danger zone.
 * Server tools are gated to MySQL/PostgreSQL — the toolbar never opens this
 * tab on SQLite.
 */
export function UserManagerView({ tab }: { tab: Tab }) {
  const connId = tab.meta.connId;
  if (typeof connId !== "number") {
    return (
      <EmptyPlaceholder icon={KeyRound} title="No connection" hint="Connect to a server first." />
    );
  }
  return <UserManagerInner key={tab.id} connId={connId} />;
}

/** Tooltip for red-flagged accounts (HeidiSQL's problem badges, as text). */
function problemHint(problems: ReturnType<typeof userProblems>): string | undefined {
  const parts: string[] = [];
  if (problems.includes("empty-password")) parts.push("no password set");
  if (problems.includes("odd-hash-length")) parts.push("malformed password hash");
  return parts.length > 0 ? parts.join("; ") : undefined;
}

function UserManagerInner({ connId }: { connId: number }) {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<UserMeta | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [duplicateSource, setDuplicateSource] = useState<UserMeta | null>(null);

  const users = useQuery({
    queryKey: serverKeys.users(connId),
    queryFn: () => fetchUsers(connId),
    refetchOnWindowFocus: false,
  });

  const visible = useMemo(() => {
    const all = users.data ?? [];
    const f = filter.trim().toLowerCase();
    if (!f) return all;
    return all.filter((u) => userLabel(u).toLowerCase().includes(f));
  }, [users.data, filter]);

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: serverKeys.users(connId) });
    if (selected) {
      void queryClient.invalidateQueries({
        queryKey: serverKeys.grants(connId, selected.user, selected.host ?? null),
      });
    }
  }

  // HeidiSQL's Clone button: create the account, then replay the source
  // account's grants onto it. USAGE/PROXY scopes are skipped (no rights /
  // different syntax) and reported.
  const clone = useMutation({
    mutationFn: async ({ source, created }: { source: UserMeta; created: UserMeta }) => {
      const detail = await fetchUserGrants(connId, source.user, source.host ?? null);
      const { grants, skipped } = buildCloneGrants(detail.scopes);
      for (const g of grants) {
        await grantRevoke(connId, {
          user: created.user,
          host: created.host ?? null,
          privileges: g.privileges,
          db: g.db,
          table: g.table,
          // Column lists and routine kinds must ride along: dropping them
          // would replay SELECT (id) as whole-table SELECT and fail routine
          // grants outright.
          columns: g.columns ?? [],
          objectType: g.objectType ?? null,
          grantOption: g.grantOption,
          revoke: false,
        });
      }
      return { applied: grants.length, skipped };
    },
    onSuccess: ({ applied, skipped }, { created }) => {
      notify.success(
        `Duplicated ${applied} grant${applied === 1 ? "" : "s"} onto ${userLabel(created)}.`,
      );
      if (skipped.length > 0) {
        notify.warning(`Skipped (not replayable): ${skipped.join(", ")}.`);
      }
      refresh();
      setSelected(created);
    },
    onError: (err) => notify.error(`Privilege copy failed: ${err.message}`),
  });

  return (
    <div className="flex h-full min-h-0">
      {/* ---- left: account list ---- */}
      <div className="flex w-64 shrink-0 flex-col border-r">
        <div className="flex items-center gap-1.5 p-2">
          <div className="relative flex-1">
            <Search className="absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter users…"
              className="h-7 pl-7 text-xs"
            />
          </div>
          <Button variant="outline" size="icon-xs" aria-label="Refresh users" onClick={refresh}>
            {users.isFetching ? <Spinner /> : <RefreshCw />}
          </Button>
        </div>
        <div className="flex gap-1.5 px-2 pb-1.5">
          <Button
            variant="outline"
            size="xs"
            className="flex-1"
            onClick={() => {
              setDuplicateSource(null);
              setCreateOpen(true);
            }}
          >
            <Plus data-icon="inline-start" />
            Add user
          </Button>
          <Button
            variant="outline"
            size="icon-xs"
            aria-label="Duplicate selected user"
            title="Duplicate selected user (copies its privileges)"
            disabled={!selected || clone.isPending}
            onClick={() => {
              if (selected) setDuplicateSource(selected);
              setCreateOpen(true);
            }}
          >
            {clone.isPending ? <Spinner /> : <Copy />}
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-1">
          {visible.map((u) => {
            const problems = userProblems(u);
            return (
              <button
                key={userLabel(u)}
                type="button"
                onClick={() => setSelected(u)}
                className={cn(
                  "flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs",
                  selected && userLabel(selected) === userLabel(u)
                    ? "bg-accent text-accent-foreground"
                    : "hover:bg-accent",
                )}
              >
                <span
                  className={cn(
                    "truncate font-mono",
                    // HeidiSQL paints problem accounts red (TUserProblem).
                    problems.length > 0 && "text-destructive",
                  )}
                  title={problemHint(problems)}
                >
                  {userLabel(u)}
                </span>
                {u.locked && (
                  <Badge variant="secondary" className="ml-1 shrink-0 gap-0.5 px-1 py-0">
                    <ShieldOff className="size-2.5" />
                    locked
                  </Badge>
                )}
              </button>
            );
          })}
          {!users.isLoading && visible.length === 0 && (
            <p className="p-3 text-xs text-muted-foreground">No accounts match.</p>
          )}
          {users.isError && (
            <p className="p-3 text-xs text-destructive">{(users.error as Error).message}</p>
          )}
        </div>
      </div>

      {/* ---- right: detail ---- */}
      {selected ? (
        // Keyed per account: staged (unsaved) privilege edits must never
        // leak from one account into another.
        <UserDetail key={userLabel(selected)} connId={connId} user={selected} onChanged={refresh} />
      ) : (
        <div className="flex flex-1 items-center justify-center">
          <p className="text-xs text-muted-foreground">Select an account to manage it.</p>
        </div>
      )}

      <CreateUserDialog
        connId={connId}
        source={duplicateSource}
        // HeidiSQL's create dialog offers hosts already present in mysql.user.
        knownHosts={[
          ...new Set(
            (users.data ?? [])
              .map((u) => u.host)
              .filter((h): h is string => Boolean(h)),
          ),
        ].sort()}
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) setDuplicateSource(null);
        }}
        onCreated={(u) => {
          refresh();
          if (duplicateSource) {
            clone.mutate({ source: duplicateSource, created: u });
          } else {
            setSelected(u);
          }
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Detail panel
// ---------------------------------------------------------------------------

function UserDetail({
  connId,
  user,
  onChanged,
}: {
  connId: number;
  user: UserMeta;
  onChanged: () => void;
}) {
  const grants = useQuery({
    queryKey: serverKeys.grants(connId, user.user, user.host ?? null),
    queryFn: () => fetchUserGrants(connId, user.user, user.host ?? null),
    staleTime: TREE_STALE_TIME,
  });

  return (
    <Tabs defaultValue="privileges" className="flex min-w-0 flex-1 flex-col">
      <div className="flex items-center justify-between border-b px-3 pt-1.5">
        <span className="font-mono text-xs font-semibold">{userLabel(user)}</span>
        <TabsList className="h-7">
          <TabsTrigger value="privileges" className="text-xs">
            Privileges
          </TabsTrigger>
          <TabsTrigger value="roles" className="text-xs">
            Roles
          </TabsTrigger>
          <TabsTrigger value="settings" className="text-xs">
            Settings
          </TabsTrigger>
          <TabsTrigger value="danger" className="text-xs">
            Danger zone
          </TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value="privileges" className="min-h-0 flex-1 overflow-auto">
        <PrivilegesTab
          connId={connId}
          user={user}
          scopes={grants.data?.scopes ?? []}
          rawStatements={grants.data?.rawStatements ?? []}
          isLoading={grants.isLoading}
          onChanged={onChanged}
        />
      </TabsContent>
      <TabsContent value="roles" className="min-h-0 flex-1 overflow-auto">
        <RolesTab
          connId={connId}
          user={user}
          roleGrants={grants.data?.roleGrants ?? []}
          isLoading={grants.isLoading}
          onChanged={onChanged}
        />
      </TabsContent>
      <TabsContent value="settings" className="min-h-0 flex-1 overflow-auto">
        <SettingsTab connId={connId} user={user} onChanged={onChanged} />
      </TabsContent>
      <TabsContent value="danger" className="min-h-0 flex-1 overflow-auto">
        <DangerTab connId={connId} user={user} onChanged={onChanged} />
      </TabsContent>
    </Tabs>
  );
}

// ---------------------------------------------------------------------------
// Privileges tab — HeidiSQL-style matrix: pick an object (global/database),
// stage checkbox edits per category, then Save diffs them into
// GRANT/REVOKE statements. Table-level scopes stay in the add-object dialog.
// ---------------------------------------------------------------------------

const CATEGORY_LABELS: Record<string, string> = {
  read: "Read",
  write: "Write",
  admin: "Administration",
};

function scopeSql(db: string | null): string {
  return db === null ? "*.*" : `${db}.*`;
}

function PrivilegesTab({
  connId,
  user,
  scopes,
  rawStatements,
  isLoading,
  onChanged,
}: {
  connId: number;
  user: UserMeta;
  scopes: GrantScope[];
  rawStatements: string[];
  isLoading: boolean;
  onChanged: () => void;
}) {
  const queryClient = useQueryClient();
  // The account's host part separates MySQL accounts from PG roles — same
  // signal the create dialog uses (PG roles never carry a host).
  const dialect: "mysql" | "postgres" = user.host ? "mysql" : "postgres";
  const [dialogOpen, setDialogOpen] = useState(false);
  // null = global scope (MySQL only); string = database name.
  const [scopeDb, setScopeDb] = useState<string | null>(null);
  // Staged checkbox edits per scope key ("*" = global); applied on Save.
  const [edits, setEdits] = useState<Record<string, ScopeEdits>>({});

  const databases = useQuery({
    queryKey: dbKeys.databases(connId),
    queryFn: () => fetchDatabases(connId),
    staleTime: TREE_STALE_TIME,
  });

  // PostgreSQL has no global privileges (the backend rejects db-less
  // grants), so land on the first database instead.
  useEffect(() => {
    if (
      dialect === "postgres" &&
      scopeDb === null &&
      (databases.data?.length ?? 0) > 0
    ) {
      setScopeDb(databases.data![0].name);
    }
  }, [dialect, scopeDb, databases.data]);

  const stateKey = scopeDb ?? "*";
  const serverState = useMemo(
    () =>
      dialect === "mysql" || scopeDb !== null
        ? scopeServerState(scopes, dialect, scopeDb)
        : null,
    [scopes, dialect, scopeDb],
  );
  const scopeEdits = edits[stateKey];
  const sections = matrixSections(dialect, scopeDb === null ? "global" : "db");

  const dirtyCount = Object.values(edits).reduce(
    (n, e) => n + Object.keys(e.privs).length + (e.grantOption !== null ? 1 : 0),
    0,
  );

  /** Stage one checkbox change, dropping entries that return to server state. */
  function stage(mutate: (edits: ScopeEdits) => void) {
    setEdits((prev) => {
      const cur: ScopeEdits = prev[stateKey]
        ? { ...prev[stateKey], privs: { ...prev[stateKey].privs } }
        : { privs: {}, grantOption: null };
      mutate(cur);
      const out = { ...prev };
      if (isDirty(cur)) out[stateKey] = cur;
      else delete out[stateKey];
      return out;
    });
  }

  function togglePriv(priv: string) {
    if (!serverState) return;
    const currently = scopeEdits?.privs[priv] ?? serverState.granted.has(priv);
    stage((e) => {
      const privs = { ...e.privs };
      if (!currently === serverState.granted.has(priv)) delete privs[priv];
      else privs[priv] = !currently;
      e.privs = privs;
    });
  }

  function toggleGrantOption() {
    if (!serverState) return;
    const currently = scopeEdits?.grantOption ?? serverState.grantOption;
    stage((e) => {
      e.grantOption = !currently === serverState.grantOption ? null : !currently;
    });
  }

  const save = useMutation({
    mutationFn: async () => {
      let applied = 0;
      for (const key of Object.keys(edits)) {
        const scopeEdits = edits[key];
        if (!isDirty(scopeEdits)) continue;
        const db = key === "*" ? null : key;
        const server = scopeServerState(scopes, dialect, db);
        const diff = diffScope(server, scopeEdits);
        const base = { user: user.user, host: user.host ?? null, db, table: null };
        if (diff.revokeOptionFor.length > 0) {
          await grantRevoke(connId, {
            ...base,
            privileges: diff.revokeOptionFor,
            grantOption: true,
            revoke: true,
          });
          applied += 1;
          log(
            "warn",
            `REVOKE GRANT OPTION FOR ${diff.revokeOptionFor.join(", ")} ON ${scopeSql(db)} FROM ${userLabel(user)}`,
          );
        }
        if (diff.revoke.length > 0) {
          await grantRevoke(connId, {
            ...base,
            privileges: diff.revoke,
            grantOption: false,
            revoke: true,
          });
          applied += 1;
          log(
            "warn",
            `REVOKE ${diff.revoke.join(", ")} ON ${scopeSql(db)} FROM ${userLabel(user)}`,
          );
        }
        if (diff.grant.length > 0) {
          await grantRevoke(connId, {
            ...base,
            privileges: diff.grant,
            grantOption: diff.grantWithOption,
            revoke: false,
          });
          applied += 1;
          log(
            "success",
            `GRANT ${diff.grant.join(", ")} ON ${scopeSql(db)} TO ${userLabel(user)}${diff.grantWithOption ? " WITH GRANT OPTION" : ""}`,
          );
        }
      }
      return applied;
    },
    onSuccess: (applied) => {
      notify.success(
        `Applied ${applied} privilege change${applied === 1 ? "" : "s"} to ${userLabel(user)}.`,
      );
      setEdits({});
      void queryClient.invalidateQueries({
        queryKey: serverKeys.grants(connId, user.user, user.host ?? null),
      });
      onChanged();
    },
    onError: (err) => notify.error(`Saving privileges failed: ${err.message}`),
  });

  return (
    <div className="grid h-full grid-cols-[1fr_320px] divide-x">
      <div className="flex min-h-0 flex-col p-3">
        <div className="mb-3 flex items-center gap-2">
          <Select
            value={scopeDb === null ? "__global__" : scopeDb}
            onValueChange={(v) => setScopeDb(v === "__global__" ? null : v)}
          >
            <SelectTrigger size="sm" className="h-7 max-w-56 text-xs">
              <SelectValue placeholder={databases.isLoading ? "Loading…" : "Pick an object"} />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {dialect === "mysql" && (
                  <SelectItem value="__global__">Global privileges (*.* )</SelectItem>
                )}
                {(databases.data ?? []).map((d) => (
                  <SelectItem key={d.name} value={d.name}>
                    {d.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {dirtyCount > 0 && (
            <span className="text-xs text-muted-foreground">
              {dirtyCount} pending change{dirtyCount === 1 ? "" : "s"}
            </span>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            <Button variant="outline" size="xs" onClick={() => setDialogOpen(true)}>
              Add object…
            </Button>
            {dirtyCount > 0 && (
              <>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={save.isPending}
                  onClick={() => setEdits({})}
                >
                  Discard
                </Button>
                <Button size="xs" disabled={save.isPending} onClick={() => save.mutate()}>
                  {save.isPending && <Spinner data-icon="inline-start" />}
                  Save
                </Button>
              </>
            )}
          </div>
        </div>

        {!serverState ? (
          <p className="text-xs text-muted-foreground">
            Select a database to edit its privileges.
          </p>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            {sections.map((section) => (
              <section key={section.category} className="mb-4">
                <h4
                  className={cn(
                    "mb-1.5 text-[11px] font-semibold uppercase tracking-wide",
                    CATEGORY_CLASS[section.category],
                  )}
                >
                  {CATEGORY_LABELS[section.category]}
                </h4>
                <div className="grid grid-cols-2 gap-x-6 gap-y-1">
                  {section.privileges.map((priv) => {
                    const checked = scopeEdits?.privs[priv] ?? serverState.granted.has(priv);
                    return (
                      <label key={priv} className="flex cursor-pointer items-center gap-2 text-xs">
                        <Checkbox
                          checked={checked}
                          onCheckedChange={() => togglePriv(priv)}
                          disabled={isLoading || save.isPending}
                          aria-label={priv}
                        />
                        <span className={cn("font-mono", CATEGORY_CLASS[section.category])}>
                          {priv}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </section>
            ))}
            {/* HeidiSQL's GRANT privilege sits in the admin group; here it is
                one option for the whole scope statement. */}
            <label className="flex cursor-pointer items-center gap-2 text-xs">
              <Checkbox
                checked={scopeEdits?.grantOption ?? serverState.grantOption}
                onCheckedChange={toggleGrantOption}
                disabled={isLoading || save.isPending}
                aria-label="WITH GRANT OPTION"
              />
              <span className={cn("font-mono font-semibold", CATEGORY_CLASS.admin)}>
                WITH GRANT OPTION
              </span>
            </label>
          </div>
        )}
      </div>

      <div className="min-h-0 overflow-auto bg-muted/30 p-3">
        <h4 className="mb-2 text-xs font-semibold">Raw statements</h4>
        {isLoading ? (
          <Spinner className="size-4 text-muted-foreground" />
        ) : (
          <ul className="flex flex-col gap-1.5 ">
            {rawStatements.map((stmt, i) => (
              <li
                key={i}
                className="rounded-md border bg-background p-1.5 font-mono text-xs leading-snug break-all whitespace-pre-wrap"
              >
                {stmt}
              </li>
            ))}
            {rawStatements.length === 0 && (
              <li className="text-muted-foreground">None reported.</li>
            )}
          </ul>
        )}
      </div>

      <AddPrivilegeDialog
        connId={connId}
        user={user}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onDone={onChanged}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Roles tab — HeidiSQL's roles editor: per-role assignment (No / Yes /
// Admin), staged like the privilege matrix, plus the default-role pick.
// ---------------------------------------------------------------------------

type RoleAssignment = "no" | "yes" | "admin";

function RolesTab({
  connId,
  user,
  roleGrants,
  isLoading,
  onChanged,
}: {
  connId: number;
  user: UserMeta;
  roleGrants: RoleGrant[];
  isLoading: boolean;
  onChanged: () => void;
}) {
  const queryClient = useQueryClient();
  const product = useConnectionStore((s) => s.serverInfo?.product ?? "");
  const isMysql = Boolean(user.host);
  const [edits, setEdits] = useState<Record<string, RoleAssignment>>({});
  const [defaultEdit, setDefaultEdit] = useState<string | null | undefined>(undefined);

  const users = useQuery({
    queryKey: serverKeys.users(connId),
    queryFn: () => fetchUsers(connId),
    refetchOnWindowFocus: false,
  });

  // Role candidates: MariaDB marks roles via is_role; MySQL 8 accounts all
  // double as roles; PG offers every role except the target itself.
  const candidates = useMemo(() => {
    const all = users.data ?? [];
    const pool =
      isMysql && product === "MariaDB"
        ? all.filter((u) => u.isRole)
        : all;
    const selfLabel = userLabel(user);
    return pool.filter((u) => userLabel(u) !== selfLabel);
  }, [users.data, isMysql, product, user]);

  const serverState = useMemo(() => {
    const map = new Map<string, RoleAssignment>();
    for (const rg of roleGrants) map.set(rg.role, rg.adminOption ? "admin" : "yes");
    return map;
  }, [roleGrants]);
  const serverDefault = useMemo(
    () => roleGrants.find((rg) => rg.defaultRole)?.role ?? null,
    [roleGrants],
  );

  const assigned = useMemo(() => {
    const set = new Set<string>();
    for (const c of candidates) {
      const state = edits[c.user] ?? serverState.get(c.user) ?? "no";
      if (state !== "no") set.add(c.user);
    }
    return set;
  }, [candidates, edits, serverState]);

  const dirtyCount =
    candidates.reduce((n, c) => {
      const server = serverState.get(c.user) ?? "no";
      const current = edits[c.user] ?? server;
      return n + (current !== server ? 1 : 0);
    }, 0) + (defaultEdit !== undefined ? 1 : 0);

  const save = useMutation({
    mutationFn: async () => {
      let applied = 0;
      for (const candidate of candidates) {
        const server = serverState.get(candidate.user) ?? "no";
        const target = edits[candidate.user] ?? server;
        if (target === server) continue;
        if (target === "no") {
          await grantRole(connId, {
            role: candidate.user,
            roleHost: candidate.host ?? null,
            user: user.user,
            host: user.host ?? null,
            adminOption: false,
            revoke: true,
          });
          applied += 1;
        } else {
          // Admin↔yes transitions re-grant; MySQL accepts the re-grant as
          // an upgrade, matching Heidi's save path.
          if (server !== "no") {
            await grantRole(connId, {
              role: candidate.user,
              roleHost: candidate.host ?? null,
              user: user.user,
              host: user.host ?? null,
              adminOption: false,
              revoke: true,
            });
          }
          await grantRole(connId, {
            role: candidate.user,
            roleHost: candidate.host ?? null,
            user: user.user,
            host: user.host ?? null,
            adminOption: target === "admin",
            revoke: false,
          });
          applied += 1;
        }
      }
      if (defaultEdit !== undefined) {
        await setDefaultRole(connId, user.user, user.host ?? null, defaultEdit);
        applied += 1;
      }
      return applied;
    },
    onSuccess: (applied) => {
      notify.success(
        `Applied ${applied} role change${applied === 1 ? "" : "s"} to ${userLabel(user)}.`,
      );
      setEdits({});
      setDefaultEdit(undefined);
      void queryClient.invalidateQueries({
        queryKey: serverKeys.grants(connId, user.user, user.host ?? null),
      });
      onChanged();
    },
    onError: (err) => notify.error(`Saving roles failed: ${err.message}`),
  });

  function stage(role: string, value: RoleAssignment) {
    setEdits((prev) => {
      const server = serverState.get(role) ?? "no";
      const out = { ...prev };
      if (value === server) delete out[role];
      else out[role] = value;
      return out;
    });
    // A role losing its assignment cannot stay the default role.
    if (value === "no") {
      setDefaultEdit((cur) => (cur === role ? null : cur));
    }
  }

  return (
    <div className="mx-auto flex max-w-xl flex-col gap-4 p-4">
      {isMysql && (
        <section className="flex flex-col gap-1.5">
          <h4 className="text-xs font-semibold">Default role</h4>
          <Select
            value={defaultEdit === undefined ? "__unchanged__" : (defaultEdit ?? "__none__")}
            onValueChange={(v) =>
              setDefaultEdit(v === "__unchanged__" ? undefined : v === "__none__" ? null : v)
            }
          >
            <SelectTrigger size="sm" className="h-7 max-w-64 text-xs">
              <SelectValue placeholder="Unchanged" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="__unchanged__">Unchanged</SelectItem>
                <SelectItem value="__none__">NONE</SelectItem>
                {[...assigned].map((role) => (
                  <SelectItem key={role} value={role}>
                    {role}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <p className="text-[10px] text-muted-foreground">
            {serverDefault
              ? `Current default: ${serverDefault}.`
              : "No default role set."}{" "}
            Applied on Save; the list follows the assignments below.
          </p>
        </section>
      )}

      <section className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold">Role assignments</h4>
          {dirtyCount > 0 && (
            <span className="text-xs text-muted-foreground">
              {dirtyCount} pending change{dirtyCount === 1 ? "" : "s"}
            </span>
          )}
        </div>
        {isLoading ? (
          <Spinner className="size-4 text-muted-foreground" />
        ) : candidates.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No roles found on this server.
          </p>
        ) : (
          <div className="flex flex-col divide-y rounded-md border">
            {candidates.map((c) => {
              const server = serverState.get(c.user) ?? "no";
              const current = edits[c.user] ?? server;
              return (
                <div
                  key={c.user}
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5"
                >
                  <span className="truncate font-mono text-xs">{c.user}</span>
                  <Select
                    value={current}
                    onValueChange={(v) => stage(c.user, v as RoleAssignment)}
                  >
                    <SelectTrigger size="sm" className="h-6 w-32 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="no">Not assigned</SelectItem>
                        <SelectItem value="yes">Assigned</SelectItem>
                        <SelectItem value="admin">With admin option</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {(dirtyCount > 0 || save.isPending) && (
        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="xs"
            disabled={save.isPending}
            onClick={() => {
              setEdits({});
              setDefaultEdit(undefined);
            }}
          >
            Discard
          </Button>
          <Button size="xs" disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Spinner data-icon="inline-start" />}
            Save
          </Button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Add-privilege dialog (Grant / Revoke) — object kinds mirror HeidiSQL's
// Add-object: tables/views, routines (EXECUTE, ALTER ROUTINE) and columns
// (SELECT/INSERT/UPDATE/REFERENCES on a column list).
// ---------------------------------------------------------------------------

const COLUMN_PRIVILEGES = ["SELECT", "INSERT", "UPDATE", "REFERENCES"] as const;
const ROUTINE_PRIVILEGES = ["EXECUTE", "ALTER ROUTINE"] as const;

type GrantObjectKind = "table" | "procedure" | "function";

function AddPrivilegeDialog({
  connId,
  user,
  open,
  onOpenChange,
  onDone,
}: {
  connId: number;
  user: UserMeta;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onDone: () => void;
}) {
  const dialect = user.host ? "mysql" : "postgres";
  const [kind, setKind] = useState<GrantObjectKind>("table");
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [db, setDb] = useState<string>("__global__");
  const [table, setTable] = useState<string>("__none__");
  const [columns, setColumns] = useState<Set<string>>(new Set());
  const [grantOption, setGrantOption] = useState(false);

  const isMysql = dialect === "mysql";
  const scoped = db !== "__global__";
  const objectScoped = scoped && table !== "__none__";

  // Fresh dialog every open (HeidiSQL's Add-object starts blank too).
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      setKind("table");
      setChosen(new Set());
      setColumns(new Set());
      setDb("__global__");
      setTable("__none__");
      wasOpen.current = true;
    } else if (!open) {
      wasOpen.current = false;
    }
  }, [open]);

  // The grantable vocabulary depends on the target kind (Heidi's
  // FPrivsTable / FPrivsRoutine / FPrivsColumn sets).
  const allowed: readonly string[] =
    kind !== "table"
      ? ROUTINE_PRIVILEGES
      : columns.size > 0
        ? COLUMN_PRIVILEGES
        : commonPrivileges(dialect);

  const databases = useQuery({
    queryKey: dbKeys.databases(connId),
    queryFn: () => fetchDatabases(connId),
    enabled: open,
    staleTime: TREE_STALE_TIME,
  });
  const tables = useQuery({
    queryKey: dbKeys.tables(connId, db),
    queryFn: () => fetchTables(connId, db),
    enabled: open && scoped && kind === "table",
    staleTime: TREE_STALE_TIME,
  });
  const routines = useQuery({
    queryKey: objKeys.routines(connId, db),
    queryFn: () => fetchRoutines(connId, db),
    enabled: open && scoped && kind !== "table",
    staleTime: TREE_STALE_TIME,
  });
  const tableColumns = useQuery({
    queryKey: dbKeys.columns(connId, db, table),
    queryFn: () => fetchColumns(connId, db, table),
    enabled: open && objectScoped && kind === "table",
    staleTime: TREE_STALE_TIME,
  });

  function switchKind(next: GrantObjectKind) {
    setKind(next);
    setChosen(new Set());
    setColumns(new Set());
    setTable("__none__");
  }

  const toggleColumn = (col: string) =>
    setColumns((prev) => {
      const next = new Set(prev);
      if (next.has(col)) next.delete(col);
      else next.add(col);
      return next;
    });

  // Crossing the whole-table ↔ column-list boundary changes the grantable
  // vocabulary; drop stale privilege selections when it happens.
  const hadColumnsRef = useRef(false);
  useEffect(() => {
    const now = columns.size > 0;
    if (now !== hadColumnsRef.current) {
      hadColumnsRef.current = now;
      setChosen(new Set());
    }
  }, [columns]);


  const run = useMutation({
    mutationFn: (revoke: boolean) =>
      grantRevoke(connId, {
        user: user.user,
        host: user.host ?? null,
        privileges: [...chosen].filter((p) => allowed.includes(p)),
        db: db === "__global__" ? null : db,
        table: table === "__none__" ? null : table,
        columns: kind === "table" ? [...columns] : undefined,
        objectType: kind === "table" ? null : kind.toUpperCase(),
        grantOption,
        revoke,
      }),
    onSuccess: (_d, revoke) => {
      log(
        revoke ? "warn" : "success",
        `${revoke ? "Revoked" : "Granted"} ${[...chosen].join(", ")} ${revoke ? "from" : "to"} ${userLabel(user)}.`,
      );
      setChosen(new Set());
      onOpenChange(false);
      onDone();
    },
    onError: (err) => notify.error(err.message),
  });

  const toggle = (priv: string) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(priv)) next.delete(priv);
      else next.add(priv);
      return next;
    });

  const canRun = chosen.size > 0 && !run.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Privileges for {userLabel(user)}</DialogTitle>
          <DialogDescription>
            Pick privileges and a scope, then Grant or Revoke.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3 ">
          <fieldset className="flex flex-col gap-1.5 max-h-44 overflow-y-auto rounded-md border p-2">
            <legend className="px-1 text-xs text-muted-foreground">Privileges</legend>
            {allowed.map((priv) => (
              <label key={priv} className="flex items-center gap-2 text-xs">
                <Checkbox
                  checked={chosen.has(priv)}
                  onCheckedChange={() => toggle(priv)}
                  aria-label={priv}
                />
                <span className="font-mono">{priv}</span>
              </label>
            ))}
          </fieldset>

          <div className="grid grid-cols-2 gap-2">
            <Field className="gap-1">
              <FieldLabel className="text-xs">Database scope</FieldLabel>
              <Select
                value={db}
                onValueChange={(v) => {
                  setDb(v);
                  setTable("__none__");
                  setColumns(new Set());
                  setChosen(new Set());
                }}
              >
                <SelectTrigger size="sm" className="text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="__global__">
                      {dialect === "mysql" ? "Global (*.* )" : "No database"}
                    </SelectItem>
                    {(databases.data ?? []).map((d) => (
                      <SelectItem key={d.name} value={d.name}>
                        {d.name}
                      </SelectItem>
                    ))}

                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            {isMysql && (
              <Field className="gap-1">
                <FieldLabel className="text-xs">Object type</FieldLabel>
                <Select value={kind} onValueChange={(v) => switchKind(v as GrantObjectKind)}>
                  <SelectTrigger size="sm" className="text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="table">Table or view</SelectItem>
                      <SelectItem value="procedure">Procedure</SelectItem>
                      <SelectItem value="function">Function</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            )}
            {kind === "table" ? (
              <Field className="gap-1">
                <FieldLabel className="text-xs">Table (optional)</FieldLabel>
                <Select
                  value={table}
                  onValueChange={(v) => {
                    setTable(v);
                    setColumns(new Set());
                  }}
                >
                  <SelectTrigger size="sm" className="text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="__none__">Whole database</SelectItem>
                      {(tables.data ?? [])
                        .filter((t) => t.kind === "table" || t.kind === "view")
                        .map((t) => (
                          <SelectItem key={t.name} value={t.name}>
                            {t.name}
                          </SelectItem>
                        ))}

                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            ) : (
              <Field className="gap-1">
                <FieldLabel className="text-xs">{kind === "procedure" ? "Procedure" : "Function"}</FieldLabel>
                <Select value={table} onValueChange={setTable}>
                  <SelectTrigger size="sm" className="text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {(routines.data ?? [])
                        .filter((r) => r.kind === kind)
                        .map((r) => (
                          <SelectItem key={r.name} value={r.name}>
                            {r.name}
                          </SelectItem>
                        ))}

                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            )}
          </div>

          {isMysql && kind === "table" && objectScoped && (tableColumns.data?.length ?? 0) > 0 && (
            <fieldset className="flex flex-col gap-1 max-h-32 overflow-y-auto rounded-md border p-2">
              <legend className="px-1 text-xs text-muted-foreground">
                Columns (empty = whole table)
              </legend>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1">
                {tableColumns.data!.map((c) => (
                  <label key={c.name} className="flex items-center gap-2 text-xs">
                    <Checkbox
                      checked={columns.has(c.name)}
                      onCheckedChange={() => toggleColumn(c.name)}
                      aria-label={c.name}
                    />
                    <span className="font-mono truncate">{c.name}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <div className="flex items-center justify-between">
            <Label htmlFor="grant-option" className="text-xs">
              WITH GRANT OPTION
            </Label>
            <Switch id="grant-option" checked={grantOption} onCheckedChange={setGrantOption} />
          </div>
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <Button
            variant="destructive"
            size="sm"
            disabled={!canRun}
            onClick={() => run.mutate(true)}
          >
            Revoke
          </Button>
          <Button size="sm" disabled={!canRun} onClick={() => run.mutate(false)}>
            Grant
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Settings tab
// ---------------------------------------------------------------------------

const AUTH_PLUGINS_MYSQL = [
  "caching_sha2_password",
  "mysql_native_password",
  "sha256_password",
] as const;

/** HeidiSQL's SSL combo (usermanager.pas comboSSL): NONE / SSL / X509 / custom. */
const TLS_POSTURES = [
  { value: "none", label: "No SSL or X509 requirements" },
  { value: "ssl", label: "Only permit SSL-encrypted connections" },
  { value: "x509", label: "X509 (certificate, issuer and subject do not matter)" },
  { value: "specified", label: "Specify requirements…" },
] as const;

type TlsPosture = (typeof TLS_POSTURES)[number]["value"];

function tlsPostureOf(user: UserMeta): TlsPosture {
  switch (user.sslType) {
    case "ANY":
      return "ssl";
    case "X509":
      return "x509";
    case "SPECIFIED":
      return "specified";
    default:
      return "none";
  }
}

function SettingsTab({
  connId,
  user,
  onChanged,
}: {
  connId: number;
  user: UserMeta;
  onChanged: () => void;
}) {
  const isMysql = Boolean(user.host);
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [newName, setNewName] = useState("");
  const [plugin, setPlugin] = useState<string>(user.authPlugin ?? "caching_sha2_password");
  const [lock, setLock] = useState(user.locked);
  // The SSL read rides on the same rich user query; without it (minimal
  // fallback) the current posture is unknown and must not be rewritten.
  const sslKnown = isMysql && user.sslType !== undefined && user.sslType !== null;
  const [tls, setTls] = useState<TlsPosture>(tlsPostureOf(user));
  const [tlsAttrs, setTlsAttrs] = useState({
    cipher: user.sslCipher ?? "",
    issuer: user.x509Issuer ?? "",
    subject: user.x509Subject ?? "",
  });
  const [limits, setLimits] = useState({
    maxConnections: "",
    maxUserConnections: "",
    maxQueriesPerHour: "",
    maxUpdatesPerHour: "",
  });

  const save = useMutation({
    mutationFn: () =>
      alterUser(connId, user.user, user.host ?? null, {
        newPassword: password === "" ? null : password,
        newName: newName.trim() === "" ? null : newName.trim(),
        authPlugin:
          isMysql && plugin !== "" && plugin !== user.authPlugin ? plugin : null,
        requireSsl: !sslKnown
          ? null
          : tls === "none"
            ? "none"
            : tls === "ssl"
              ? "ssl"
              : tls === "x509"
                ? "x509"
                : {
                    specified: {
                      cipher: tlsAttrs.cipher.trim() || null,
                      issuer: tlsAttrs.issuer.trim() || null,
                      subject: tlsAttrs.subject.trim() || null,
                    },
                  },
        lock,
        limits: {
          maxConnections: numOrNull(limits.maxConnections),
          maxUserConnections: numOrNull(limits.maxUserConnections),
          maxQueriesPerHour: numOrNull(limits.maxQueriesPerHour),
          maxUpdatesPerHour: numOrNull(limits.maxUpdatesPerHour),
        },
      }),
    onSuccess: () => {
      notify.success(`Account ${userLabel(user)} updated.`);
      setPassword("");
      setPassword2("");
      setNewName("");
      onChanged();
    },
    onError: (err) => notify.error(`Alter failed: ${err.message}`),
  });

  const mismatch = password !== "" && password !== password2;

  return (
    <div className="flex flex-col gap-5 mx-auto max-w-md p-4">
      {/* password */}
      <section className="flex flex-col gap-2 ">
        <h4 className="text-xs font-semibold">Password</h4>
        <Input
          type="password"
          placeholder="New password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
        />
        <Input
          type="password"
          placeholder="Repeat password"
          value={password2}
          onChange={(e) => setPassword2(e.target.value)}
          className={cn(mismatch && "border-destructive")}
          autoComplete="new-password"
        />
        {mismatch && <p className="text-xs text-destructive">Passwords do not match.</p>}
      </section>

      {isMysql && (
        <>
          <section className="flex flex-col gap-2 ">
            <h4 className="text-xs font-semibold">Authentication plugin</h4>
            <Select value={plugin} onValueChange={setPlugin}>
              <SelectTrigger size="sm" className="text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {AUTH_PLUGINS_MYSQL.map((p) => (
                    <SelectItem key={p} value={p}>
                      {p}
                    </SelectItem>
                  ))}
                  {user.authPlugin &&
                    !(AUTH_PLUGINS_MYSQL as readonly string[]).includes(user.authPlugin) && (
                      <SelectItem value={user.authPlugin}>{user.authPlugin}</SelectItem>
                    )}

                </SelectGroup>
              </SelectContent>
            </Select>
          </section>

          <section className="flex flex-col gap-2 ">
            <h4 className="text-xs font-semibold">Rename</h4>
            <Input
              placeholder="Leave empty to keep name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
          </section>

          {sslKnown ? (
            <section className="flex flex-col gap-2 ">
              <h4 className="text-xs font-semibold">Require SSL / X509</h4>
              <Select value={tls} onValueChange={(v) => setTls(v as TlsPosture)}>
                <SelectTrigger size="sm" className="text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {TLS_POSTURES.map((p) => (
                      <SelectItem key={p.value} value={p.value}>
                        {p.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              {tls === "specified" && (
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ["cipher", "CIPHER"],
                      ["issuer", "X509 ISSUER"],
                      ["subject", "X509 SUBJECT"],
                    ] as const
                  ).map(([key, label]) => (
                    <Field key={key} className="gap-1">
                      <FieldLabel className="font-mono text-[10px] text-muted-foreground">
                        {label}
                      </FieldLabel>
                      <Input
                        className="h-7 text-xs"
                        value={tlsAttrs[key]}
                        onChange={(e) =>
                          setTlsAttrs((a) => ({ ...a, [key]: e.target.value }))
                        }
                      />
                    </Field>
                  ))}
                </div>
              )}
            </section>
          ) : null}
        </>
      )}

      <section className="flex flex-col gap-2 ">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold">Account</h4>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {lock ? "Locked" : "Unlocked"}
            </span>
            <Switch checked={lock} onCheckedChange={setLock} aria-label="Lock account" />
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-2 ">
        <h4 className="text-xs font-semibold">
          Resource limits{!isMysql && " (connection limit only)"}
        </h4>
        <div className="grid grid-cols-2 gap-2">
          {(isMysql
            ? ([
                ["maxConnections", "MAX_CONNECTIONS"],
                ["maxUserConnections", "MAX_USER_CONNECTIONS"],
                ["maxQueriesPerHour", "MAX_QUERIES_PER_HOUR"],
                ["maxUpdatesPerHour", "MAX_UPDATES_PER_HOUR"],
              ] as const)
            : ([["maxConnections", "CONNECTION LIMIT (-1 unlimited)"]] as const)
          ).map(([key, label]) => (
            <Field key={key} className="gap-1">
              <FieldLabel className="font-mono text-[10px] text-muted-foreground">{label}</FieldLabel>
              <Input
                inputMode="numeric"
                className="h-7 text-xs"
                value={limits[key]}
                onChange={(e) => setLimits((l) => ({ ...l, [key]: e.target.value }))}
                placeholder="—"
              />
            </Field>
          ))}
        </div>
      </section>

      <Button
        size="sm"
        disabled={!canSave(mismatch)}
        onClick={() => save.mutate()}
      >
        {save.isPending && <Spinner data-icon="inline-start" />}
        Save changes
      </Button>
    </div>
  );
}

function numOrNull(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

/** Save stays enabled unless the password fields conflict. */
function canSave(mismatch: boolean): boolean {
  return !mismatch;
}

// ---------------------------------------------------------------------------
// Danger zone
// ---------------------------------------------------------------------------

function DangerTab({
  connId,
  user,
  onChanged,
}: {
  connId: number;
  user: UserMeta;
  onChanged: () => void;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const drop = useMutation({
    mutationFn: () => dropUser(connId, user.user, user.host ?? null),
    onSuccess: () => {
      notify.warning(`Dropped account ${userLabel(user)}.`);
      setConfirmOpen(false);
      onChanged();
    },
    onError: (err) => notify.error(`Drop failed: ${err.message}`),
  });

  return (
    <div className="flex flex-col gap-3 mx-auto max-w-md p-4">
      <Alert variant="destructive" className="border-destructive/50">
        <ShieldOff />
        <AlertTitle className="text-xs">Drop account</AlertTitle>
        <AlertDescription className="text-xs">
          Permanently removes <span className="font-mono">{userLabel(user)}</span> and its
          privileges. This cannot be undone.
        </AlertDescription>
        <Button
          variant="destructive"
          size="sm"
          className="col-start-2 mt-2 w-fit"
          onClick={() => setConfirmOpen(true)}
        >
          Drop user…
        </Button>
      </Alert>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`Drop ${userLabel(user)}?`}
        description={
          <>
            The account and its privileges will be removed from the server.
          </>
        }
        confirmLabel="Drop user"
        destructive
        busy={drop.isPending}
        onConfirm={() => drop.mutate()}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Create-user dialog
// ---------------------------------------------------------------------------

function CreateUserDialog({
  connId,
  source,
  knownHosts,
  open,
  onOpenChange,
  onCreated,
}: {
  connId: number;
  /** When set, the dialog duplicates this account (privileges replayed by the caller). */
  source: UserMeta | null;
  /** Hosts already present on the server — offered like HeidiSQL's host combo. */
  knownHosts: string[];
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onCreated: (user: UserMeta) => void;
}) {
  const [name, setName] = useState("");
  const [host, setHost] = useState("%");
  const [password, setPassword] = useState("");
  const [plugin, setPlugin] = useState<string>("caching_sha2_password");
  // PG roles have neither a host part nor auth plugins — the backend rejects
  // both fields, so they must never leave the frontend for that dialect.
  const isMysql =
    useConnectionStore((s) => s.serverInfo?.dialect ?? "mysql") === "mysql";

  // Prefill per open: duplicates inherit the source's host/plugin; fresh
  // creates start from defaults.
  useEffect(() => {
    if (open) {
      setName("");
      setPassword("");
      setHost(source?.host ?? "%");
      setPlugin(source?.authPlugin ?? "caching_sha2_password");
    }
  }, [open, source]);

  const create = useMutation({
    mutationFn: () =>
      createUser(connId, {
        user: name.trim(),
        host: isMysql ? (host.trim() === "" ? "%" : host.trim()) : null,
        password: password === "" ? null : password,
        authPlugin: isMysql ? plugin : null,
      }),
    onSuccess: () => {
      const created: UserMeta = {
        user: name.trim(),
        host: isMysql ? host.trim() || "%" : null,
        locked: false,
        authPlugin: isMysql ? plugin : null,
      };
      if (source) {
        notify.success(
          `Created ${userLabel(created)} — copying privileges from ${userLabel(source)}…`,
        );
      } else {
        notify.success(`Created user ${userLabel(created)}.`);
      }
      onOpenChange(false);
      onCreated(created);
    },
    onError: (err) => notify.error(`Create user failed: ${err.message}`),
  });

  // Host field only matters for MySQL; the dialog learns that lazily via the
  // first user row — keep it simple and always show it (PG ignores it).
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{source ? `Duplicate ${userLabel(source)}` : "Create user"}</DialogTitle>
          <DialogDescription>
            {source
              ? "Creates the account, then replays the source account's privileges onto it."
              : "PostgreSQL roles ignore the host field."}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3 ">
          <div className="grid grid-cols-[1fr_120px] gap-2">
            <Field className="gap-1">
              <FieldLabel htmlFor="newuser-name" className="text-xs">
                {source ? "New user name" : "User name"}
              </FieldLabel>
              <Input id="newuser-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            </Field>
            <Field className="gap-1">
              <FieldLabel htmlFor="newuser-host" className="text-xs">Host (MySQL)</FieldLabel>
              <Input
                id="newuser-host"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="%"
                list="user-host-patterns"
              />
              <datalist id="user-host-patterns">
                {knownHosts.map((h) => (
                  <option key={h} value={h} />
                ))}
              </datalist>
            </Field>
          </div>
          <Field className="gap-1">
            <FieldLabel htmlFor="newuser-password" className="text-xs">Password</FieldLabel>
            <Input
              id="newuser-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
            />
          </Field>
          <Field className="gap-1">
            <FieldLabel className="text-xs">Auth plugin (MySQL)</FieldLabel>
            <Select value={plugin} onValueChange={setPlugin}>
              <SelectTrigger size="sm" className="w-full text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {AUTH_PLUGINS_MYSQL.map((p) => (
                    <SelectItem key={p} value={p}>
                      {p}
                    </SelectItem>
                  ))}

                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
        </div>

        <DialogFooter>
          <Button
            size="sm"
            disabled={name.trim() === "" || create.isPending}
            onClick={() => create.mutate()}
          >
            {create.isPending && <Spinner data-icon="inline-start" />}
            {source ? "Duplicate" : "Create"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
