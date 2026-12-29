import { beforeEach, describe, expect, test } from "bun:test";

import {
  buildPostPlan,
  getChangeset,
  pruneSucceeded,
  useChangesetStore,
  type GridChangeset,
} from "@/stores/changesets";
import type { ColumnMeta, RowValue } from "@/types/ipc";

const T = "tab1";

beforeEach(() => {
  useChangesetStore.setState({ byTab: {}, history: {}, insertSeq: 0 });
});

/** ColumnMeta stub — buildPostPlan only reads `name`. */
function cols(...names: string[]): ColumnMeta[] {
  return names.map((name) => ({ name, dataType: "int", nullable: true }));
}

/** Two loaded rows: pk(id)=1 for row 0, pk(id)=2 for row 1. */
const ROWS: RowValue[][] = [
  [{ t: "uint", v: 1 }, { t: "str", v: "a" }],
  [{ t: "uint", v: 2 }, { t: "str", v: "b" }],
];

const NUM = (v: number): RowValue => ({ t: "uint", v });
const STR = (v: string): RowValue => ({ t: "str", v });

describe("getChangeset", () => {
  test("returns a fresh changeset for an unknown tab whose mutation cannot leak", () => {
    const first = getChangeset("nope");
    first.deletes.add(7); // mutate the "empty" changeset
    first.updates["0:0"] = NUM(1);
    first.inserts.push({ id: "n1", values: {} });

    const second = getChangeset("nope");
    expect(second.deletes.size).toBe(0);
    expect(second.updates).toEqual({});
    expect(second.inserts).toEqual([]);
    // A real tab is unaffected too.
    useChangesetStore.getState().setUpdate(T, 0, 0, NUM(9));
    expect(getChangeset("nope").updates).toEqual({});
  });

  test("returns the live changeset for a known tab", () => {
    useChangesetStore.getState().setUpdate(T, 1, 1, STR("x"));
    expect(getChangeset(T).updates["1:1"]).toEqual(STR("x"));
  });
});

describe("buildPostPlan", () => {
  test("orders deletions descending, then updates, then inserts", () => {
    const cs: GridChangeset = {
      updates: { "0:1": STR("edited") },
      inserts: [{ id: "n0", values: { name: STR("new") } }],
      deletes: new Set([1, 0]),
    };
    const plan = buildPostPlan(cs, { columns: cols("id", "name"), rows: ROWS, pkColumns: ["id"] });
    expect(plan.changes.map((c) => c.kind)).toEqual([
      "delete", // descending: row 1 first
      "delete",
      "update",
      "insert",
    ]);
    expect(plan.origins).toEqual([
      { type: "delete", rowIndex: 1 },
      { type: "delete", rowIndex: 0 },
      { type: "update", rowIndex: 0, columns: ["name"] },
      { type: "insert", rowId: "n0" },
    ]);
  });

  test("keyPredicate uses original loaded row values, keeping PK 0 and empty strings", () => {
    const rows: RowValue[][] = [
      [NUM(0), STR("")], // legitimate falsy PK values must survive
    ];
    const cs: GridChangeset = {
      updates: { "0:0": NUM(5) },
      inserts: [],
      deletes: new Set(),
    };
    const plan = buildPostPlan(cs, {
      columns: cols("id", "name"),
      rows,
      pkColumns: ["id"],
    });
    expect(plan.changes[0].kind).toBe("update");
    const change = plan.changes[0];
    // PK comes from the ORIGINAL row (0), not the edited value (5).
    if (change.kind === "update") {
      expect(change.pk).toEqual([{ column: "id", value: NUM(0) }]);
      expect(change.set).toEqual([{ column: "id", value: NUM(5) }]);
    }
  });

  test("falls back to every column as the key when pkColumns is null or empty", () => {
    const cs: GridChangeset = {
      updates: {},
      inserts: [],
      deletes: new Set([0]),
    };
    for (const pk of [null, [] as string[]] as const) {
      const plan = buildPostPlan(cs, { columns: cols("id", "name"), rows: ROWS, pkColumns: pk });
      const change = plan.changes[0];
      expect(change.kind).toBe("delete");
      if (change.kind === "delete") {
        expect(change.pk).toEqual([
          { column: "id", value: NUM(1) },
          { column: "name", value: STR("a") },
        ]);
      }
    }
  });

  test("groups multiple cell edits of one row into a single update", () => {
    const cs: GridChangeset = {
      updates: { "0:0": NUM(10), "0:1": STR("z") },
      inserts: [],
      deletes: new Set(),
    };
    const plan = buildPostPlan(cs, { columns: cols("id", "name"), rows: ROWS, pkColumns: ["id"] });
    expect(plan.changes).toEqual([
      {
        kind: "update",
        pk: [{ column: "id", value: NUM(1) }],
        set: [
          { column: "id", value: NUM(10) },
          { column: "name", value: STR("z") },
        ],
      },
    ]);
  });

  test("skips updates whose row is no longer loaded", () => {
    const cs: GridChangeset = {
      updates: { "9:0": NUM(1) }, // row index 9 does not exist
      inserts: [],
      deletes: new Set(),
    };
    const plan = buildPostPlan(cs, { columns: cols("id", "name"), rows: ROWS, pkColumns: ["id"] });
    expect(plan.changes).toEqual([]);
    expect(plan.origins).toEqual([]);
  });

  test("skips deletes whose row is no longer loaded", () => {
    const cs: GridChangeset = { updates: {}, inserts: [], deletes: new Set([42]) };
    const plan = buildPostPlan(cs, { columns: cols("id", "name"), rows: ROWS, pkColumns: ["id"] });
    expect(plan.changes).toEqual([]);
  });

  test("carries columnNames by grid index for origin mapping", () => {
    const cs: GridChangeset = {
      updates: {},
      inserts: [],
      deletes: new Set(),
    };
    const plan = buildPostPlan(cs, { columns: cols("id", "name"), rows: ROWS, pkColumns: ["id"] });
    expect(plan.columnNames).toEqual(["id", "name"]);
  });
});

describe("pruneSucceeded", () => {
  function seedMixed(): ReturnType<typeof buildPostPlan> {
    const s = useChangesetStore.getState();
    s.setUpdate(T, 0, 0, NUM(10)); // update id
    s.setUpdate(T, 0, 1, STR("x")); // update name (same row)
    s.setUpdate(T, 1, 1, STR("y")); // update on row 1
    s.toggleDeleteRow(T, 0); // mark row 0 deleted
    s.addInsertRow(T, { name: STR("fresh") }); // insert
    return buildPostPlan(getChangeset(T), {
      columns: cols("id", "name"),
      rows: ROWS,
      pkColumns: ["id"],
    });
  }

  test("removes exactly the succeeded entries, keeps failed ones editable", () => {
    const plan = seedMixed();
    expect(plan.changes.map((c) => c.kind)).toEqual(["delete", "update", "update", "insert"]);

    // The update on row 1 (index 2) failed: byRow iterates in insertion
    // order, so the plan is delete(row0), update(row0:id+name), update(row1:name), insert.
    pruneSucceeded(T, plan, new Set([2]));

    const cs = getChangeset(T);
    expect(cs.deletes.size).toBe(0); // delete succeeded → unmarked
    expect(cs.inserts).toEqual([]); // insert succeeded → removed
    expect(cs.updates["0:0"]).toBeUndefined(); // row 0 cells succeeded → removed
    expect(cs.updates["0:1"]).toBeUndefined();
    expect(cs.updates["1:1"]).toEqual(STR("y")); // failed edit kept
  });

  test("keeps everything when every change failed", () => {
    const plan = seedMixed();
    pruneSucceeded(T, plan, new Set([0, 1, 2, 3]));
    const cs = getChangeset(T);
    expect(cs.deletes.size).toBe(1);
    expect(cs.inserts.length).toBe(1);
    expect(Object.keys(cs.updates).length).toBe(3);
  });

  test("prunes nothing when the failure set is empty", () => {
    const plan = seedMixed();
    pruneSucceeded(T, plan, new Set());
    const cs = getChangeset(T);
    expect(cs.deletes.size).toBe(0);
    expect(cs.inserts).toEqual([]);
    expect(cs.updates).toEqual({});
  });

  test("a delete unmarked while the post ran stays unmarked (no re-mark)", () => {
    const s = useChangesetStore.getState();
    s.toggleDeleteRow(T, 0);
    const plan = buildPostPlan(getChangeset(T), {
      columns: cols("id", "name"),
      rows: ROWS,
      pkColumns: ["id"],
    });
    // The user unmarks the row between plan creation and the response.
    s.toggleDeleteRow(T, 0);
    expect(getChangeset(T).deletes.size).toBe(0);

    pruneSucceeded(T, plan, new Set());

    expect(getChangeset(T).deletes.size).toBe(0); // toggle would have re-marked it
  });

  test("pruning never touches the undo history", () => {
    const s = useChangesetStore.getState();
    s.setUpdate(T, 0, 0, NUM(10));
    s.addInsertRow(T, { name: STR("fresh") });
    s.toggleDeleteRow(T, 1);
    const plan = buildPostPlan(getChangeset(T), {
      columns: cols("id", "name"),
      rows: ROWS,
      pkColumns: ["id"],
    });
    const historyLen = useChangesetStore.getState().history[T]?.length ?? 0;
    expect(historyLen).toBeGreaterThan(0);

    pruneSucceeded(T, plan, new Set());

    expect(useChangesetStore.getState().history[T]?.length ?? 0).toBe(historyLen);
  });

  test("clear without undo recording adds no undo entry", () => {
    const s = useChangesetStore.getState();
    s.setUpdate(T, 0, 0, NUM(10));
    const historyLen = useChangesetStore.getState().history[T]?.length ?? 0;
    expect(historyLen).toBeGreaterThan(0);

    useChangesetStore.getState().clear(T, false);

    expect(getChangeset(T).updates).toEqual({});
    // No NEW entry: the default would push a `clear` op on top.
    expect(useChangesetStore.getState().history[T]?.length ?? 0).toBe(historyLen);
  });

  test("clear with undo recording still pushes its op (discard stays undoable)", () => {
    const s = useChangesetStore.getState();
    s.setUpdate(T, 0, 0, NUM(10));
    const historyLen = useChangesetStore.getState().history[T]?.length ?? 0;

    useChangesetStore.getState().clear(T);

    expect(useChangesetStore.getState().history[T]?.length ?? 0).toBe(historyLen + 1);
  });

  test("partial row prune: a failed cell keeps its sibling in the changeset", () => {
    const s = useChangesetStore.getState();
    s.setUpdate(T, 0, 0, NUM(10));
    s.setUpdate(T, 0, 1, STR("x"));
    const plan = buildPostPlan(getChangeset(T), {
      columns: cols("id", "name"),
      rows: ROWS,
      pkColumns: ["id"],
    });
    // Single grouped update; mark the whole row as failed → both cells stay.
    pruneSucceeded(T, plan, new Set([0]));
    const cs = getChangeset(T);
    expect(cs.updates["0:0"]).toEqual(NUM(10));
    expect(cs.updates["0:1"]).toEqual(STR("x"));
  });
});
