/**
 * Session default database ("USE") transitions. The object-tree highlight
 * and the query tab's database picker both render from `currentDb`, so a
 * wrong transition here means queries run against a database the UI does
 * not admit to — the exact "no database selected" bug class.
 *
 * Only leaf modules are mocked (`@tauri-apps/api/core`'s invoke, toast and
 * log sinks): bun's `mock.module` is process-global, so mocking mid-graph
 * stores (tabs, db-queries) would leak fake exports into later test files.
 * The invoke mock must register before the store's static imports evaluate,
 * hence the dynamic import.
 */
import * as core from "@tauri-apps/api/core";
import { describe, expect, mock, test } from "bun:test";

import type { ServerInfo } from "@/types/ipc";

const invokeMock = mock((_cmd: string, _args?: unknown) => Promise.resolve(undefined));
const notifyMock = {
  info: mock((_text: string) => {}),
  success: mock((_text: string) => {}),
  error: mock((_text: string) => {}),
  warning: mock((_text: string) => {}),
};
const logMock = mock((_level: string, _message: string, _detail?: string) => {});

// Keep the module's other exports (transformCallback, …) — consumers of
// @tauri-apps/api import them, and a partial mock would break their loads.
mock.module("@tauri-apps/api/core", () => ({ ...core, invoke: invokeMock }));
mock.module("@/lib/toast", () => ({ notify: notifyMock }));
mock.module("@/stores/log", () => ({ log: logMock }));

const { applyCurrentDbEvent, useConnectionStore } = await import(
  "@/stores/connection"
);

const serverInfo = (dialect: ServerInfo["dialect"]): ServerInfo => ({
  product: "Test",
  version: "1.0",
  dialect,
  connectedAt: new Date().toISOString(),
});

/** Connected state with no default database yet; clears call history. */
function connected(dialect: ServerInfo["dialect"] = "mysql") {
  useConnectionStore.setState({
    status: "connected",
    link: "ok",
    connId: 7,
    serverInfo: serverInfo(dialect),
    currentDb: null,
  });
  invokeMock.mockClear();
  notifyMock.error.mockClear();
  notifyMock.warning.mockClear();
  logMock.mockClear();
}

describe("connection store · reconnect database fallback", () => {
  test("a failed USE re-apply adopts the saved default and warns", () => {
    connected();
    useConnectionStore.setState({ currentDb: "shop" });

    applyCurrentDbEvent({ connId: 7, database: "analytics" });

    expect(useConnectionStore.getState().currentDb).toBe("analytics");
    expect(notifyMock.warning.mock.calls[0]?.[0]).toContain("shop");
    expect(notifyMock.warning.mock.calls[0]?.[0]).toContain("analytics");
  });

  test("a fallback with no saved default clears the picker", () => {
    connected();
    useConnectionStore.setState({ currentDb: "shop" });

    applyCurrentDbEvent({ connId: 7, database: null });

    expect(useConnectionStore.getState().currentDb).toBe(null);
    expect(notifyMock.warning.mock.calls[0]?.[0]).toContain("no database");
  });

  test("events for other connections are ignored", () => {
    connected(); // connId 7
    useConnectionStore.setState({ currentDb: "shop" });

    applyCurrentDbEvent({ connId: 8, database: "other" });

    expect(useConnectionStore.getState().currentDb).toBe("shop");
    expect(notifyMock.warning.mock.calls.length).toBe(0);
  });

  test("an event matching the current database is a no-op", () => {
    connected();
    useConnectionStore.setState({ currentDb: "shop" });

    applyCurrentDbEvent({ connId: 7, database: "shop" });

    expect(notifyMock.warning.mock.calls.length).toBe(0);
    expect(logMock.mock.calls.length).toBe(0);
  });
});

describe("connection store · selectDatabase", () => {
  test("a confirmed switch becomes the session's default database", async () => {
    connected();
    await useConnectionStore.getState().selectDatabase("shop");

    expect(invokeMock).toHaveBeenCalledWith("db_use_database", { connId: 7, db: "shop" });
    expect(useConnectionStore.getState().currentDb).toBe("shop");
  });

  test("a rejected switch keeps the previous target and reports the error", async () => {
    connected();
    useConnectionStore.setState({ currentDb: "analytics" });
    invokeMock.mockImplementation(() => Promise.reject("Unknown database 'ghost'"));

    await useConnectionStore.getState().selectDatabase("ghost");

    // The session still runs against `analytics`; the UI must say so.
    expect(useConnectionStore.getState().currentDb).toBe("analytics");
    expect(notifyMock.error.mock.calls[0]?.[0]).toContain("ghost");
  });

  test("SQLite's single file is adopted without a round trip", async () => {
    connected("sqlite");

    await useConnectionStore.getState().selectDatabase("data.sqlite");

    expect(invokeMock).not.toHaveBeenCalled();
    expect(useConnectionStore.getState().currentDb).toBe("data.sqlite");
  });
});
