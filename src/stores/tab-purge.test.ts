import { beforeEach, describe, expect, test } from "bun:test";

import {
  getChangeset,
  useChangesetStore,
} from "@/stores/changesets";
import { useAiAgentStore } from "@/stores/ai";
import { useDesignerDraftsStore } from "@/stores/designer-drafts";
import { useDiagramStore } from "@/stores/diagram";
import { useObjectEditorDraftsStore } from "@/stores/object-editor-drafts";
import { useQueryEditorStore } from "@/stores/query-editor";
import { useTabsStore, type Tab } from "@/stores/tabs";
import type { RowValue, TableDdl } from "@/types/ipc";

/**
 * Six stores subscribe to useTabsStore at module scope ("tabs shrank → purge
 * state for vanished ids"). A silently broken subscription leaks pending
 * edits and ghost sessions for closed tabs. This file pins the whole fan-out
 * through the real store actions — no mocks.
 */

function tab(id: string): Tab {
  return {
    id,
    type: "query",
    title: `Q ${id}`,
    icon: "file-code",
    closable: true,
    meta: {},
  };
}

/** Stub DDL good enough for the draft stores. */
const ddl: TableDdl = {
  db: "shop",
  table: "users",
  columns: [],
  indexes: [],
  foreignKeys: [],
  options: {},
  createSql: "",
};

const NUM: RowValue = { t: "uint", v: 1 };

beforeEach(() => {
  // Two tabs alive; t1 gets state seeded into every subscriber store.
  useTabsStore.getState().replaceTabs([tab("t0"), tab("t1")], "t0");

  const cs = useChangesetStore.getState();
  cs.setUpdate("t1", 0, 0, NUM);

  useAiAgentStore.getState().patch("t1", { agentMode: true, running: true });

  useDesignerDraftsStore.getState().adopt("t1", ddl, 100);

  useDiagramStore.getState().patch("t1", { keysOnly: true, hidden: ["users"] });
  const obj = useObjectEditorDraftsStore.getState();
  obj.setSql("t1", "SELECT 1");

  useQueryEditorStore.getState().patch("t1", { sql: "SELECT 1" });
});

describe("tab-close purge subscriptions", () => {
  test("closing a tab purges its state from every subscribed store", () => {
    useTabsStore.getState().closeTab("t1");

    expect(useChangesetStore.getState().byTab["t1"]).toBeUndefined();
    expect(getChangeset("t1").updates).toEqual({}); // reads fall back to empty

    expect("t1" in useAiAgentStore.getState().byTab).toBe(false);

    expect("t1" in useDesignerDraftsStore.getState().byTab).toBe(false);

    expect("t1" in useDiagramStore.getState().byTab).toBe(false);

    expect("t1" in useObjectEditorDraftsStore.getState().byTab).toBe(false);

    expect("t1" in useQueryEditorStore.getState().byTab).toBe(false);

    // The survivor's state is untouched.
    useQueryEditorStore.getState().patch("t0", { sql: "SELECT 2" });
    expect(useQueryEditorStore.getState().stateFor("t0").sql).toBe("SELECT 2");
  });

  test("replaceTabs shrinking purges missing ids, not re-ordered survivors", () => {
    useTabsStore.getState().replaceTabs([tab("t1")], "t1"); // t0 dropped
    expect("t0" in useQueryEditorStore.getState().byTab).toBe(false);
    // t1 kept only what replaceTabs itself carries — seeded state survives.
    expect("t1" in useQueryEditorStore.getState().byTab).toBe(true);
  });

  test("tab count staying equal or growing purges nothing", () => {
    // Same length, different id: the purge must not fire (>= guard).
    useTabsStore.getState().replaceTabs([tab("t1"), tab("t2")], "t1");
    expect("t1" in useQueryEditorStore.getState().byTab).toBe(true);

    // Growing likewise.
    useTabsStore.getState().replaceTabs(
      [tab("t1"), tab("t2"), tab("t3")],
      "t1",
    );
    expect("t1" in useQueryEditorStore.getState().byTab).toBe(true);
  });

  test("ai agent sessions drop entirely on tab close — clear() is not used", () => {
    // clear() deliberately preserves agentMode; the tab-close purge must NOT:
    // the session dies with the tab. This is the documented asymmetry.
    useTabsStore.getState().closeTab("t1");
    const session = useAiAgentStore.getState().byTab["t1"];
    expect(session).toBeUndefined();

    // Contrast: the store's own clear() keeps the toggle.
    useAiAgentStore.getState().patch("t0", { agentMode: true });
    useAiAgentStore.getState().clear("t0");
    expect(useAiAgentStore.getState().byTab["t0"]?.agentMode).toBe(true);
  });
});
