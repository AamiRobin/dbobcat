import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";

import { dataKeys, primaryKeyColumns, type DataPageParams } from "@/lib/db-queries";
import { diaKeys } from "@/lib/diagram-queries";
import { objKeys } from "@/lib/object-queries";
import { invalidateTableArtifacts } from "@/lib/table-invalidate";
import type { ColumnMeta } from "@/types/ipc";

/**
 * Query keys are the cache's identity. If a key drops a parameter (filter,
 * sort, search, page size) the wrong cached page is served after the user
 * changes that parameter — silent wrong data. These tests pin the exact
 * composition of every key family the data grid and object cache use.
 */

describe("dataKeys", () => {
  const params = (over: Partial<DataPageParams>): DataPageParams => ({
    connId: 5,
    db: "shop",
    table: "users",
    pageSize: 500,
    offset: 0,
    orderBy: [],
    filters: [],
    search: "",
    ...over,
  });

  test("all and table nest under the connection prefix", () => {
    expect(dataKeys.all(5)).toEqual(["data", 5]);
    expect(dataKeys.table(5, "shop", "users")).toEqual(["data", 5, "shop", "users"]);
  });

  test("page key embeds every pagination parameter", () => {
    const key = dataKeys.page(params({}));
    expect(key).toEqual([
      "data",
      5,
      "shop",
      "users",
      "page",
      { pageSize: 500, offset: 0, orderBy: [], filters: [], search: "" },
    ]);
  });

  test("page key differs when any parameter differs — no collisions", () => {
    const base = JSON.stringify(dataKeys.page(params({})));
    const variants: DataPageParams[] = [
      params({ pageSize: 1000 }),
      params({ offset: 500 }),
      params({ orderBy: [{ column: "id", direction: "asc" }] }),
      params({
        filters: [{ column: "id", op: "eq", value: "1" }],
      }),
      params({ search: "bob" }),
      params({ connId: 6 }),
      params({ db: "other" }),
      params({ table: "orders" }),
    ];
    // Every variant must produce a distinct key…
    const keys = new Set(variants.map((v) => JSON.stringify(dataKeys.page(v))));
    expect(keys.size).toBe(variants.length);
    // …and none may equal the base key.
    for (const v of variants) {
      expect(JSON.stringify(dataKeys.page(v))).not.toBe(base);
    }
  });

  test("undefined search normalizes to the empty-string page key", () => {
    // The fetcher passes `params.search || null` over IPC, but the key must
    // treat undefined and "" identically or unsearched pages never hit.
    const withUndefined = dataKeys.page(params({ search: undefined }));
    const withEmpty = dataKeys.page(params({ search: "" }));
    expect(JSON.stringify(withUndefined)).toBe(JSON.stringify(withEmpty));
  });
});

describe("primaryKeyColumns", () => {
  const cols = (keys: string[]): ColumnMeta[] =>
    keys.map((key, i) => ({ name: `c${i}`, dataType: "int", nullable: true, key }));

  test("keeps only PRI columns in ordinal order", () => {
    const metas = cols(["", "PRI", "", "PRI"]);
    const pks = primaryKeyColumns(metas);
    expect(pks.map((c) => c.name)).toEqual(["c1", "c3"]);
  });

  test("table without a PK yields an empty list", () => {
    expect(primaryKeyColumns(cols(["", "", ""]))).toEqual([]);
  });
});

describe("invalidateTableArtifacts", () => {
  function instrumentedClient() {
    const client = new QueryClient();
    const invalidated: unknown[] = [];
    const original = client.invalidateQueries.bind(client);
    // Spy wrapper matching the library's optional-filters signature.
    client.invalidateQueries = (filters?: { queryKey?: unknown }) => {
      invalidated.push(filters?.queryKey);
      return original(filters as never);
    };
    return { client, invalidated };
  }

  test("invalidates every key family that can hold a stale view of the table", () => {
    const { client, invalidated } = instrumentedClient();

    invalidateTableArtifacts(client, 5, "shop", "users");

    // data grids (pages), designer DDL, FK lists, reverse-FK lists, diagrams.
    expect(invalidated).toEqual([
      dataKeys.table(5, "shop", "users"),
      objKeys.ddl(5, "shop", "users"),
      objKeys.foreignKeys(5, "shop", "users"),
      objKeys.referencingFks(5, "shop", "users"),
      diaKeys.all(5),
    ]);
  });

  test("invalidations are prefix-wide — a cached page under the table key is dropped", async () => {
    // Real QueryClient: seed a cached page, invalidate, then read stale.
    const client = new QueryClient();
    const pageKey = dataKeys.page({
      connId: 5,
      db: "shop",
      table: "users",
      pageSize: 500,
      offset: 0,
      orderBy: [],
      filters: [],
      search: "",
    });
    await client.prefetchQuery({
      queryKey: pageKey,
      queryFn: (): Promise<{ id: number }[]> => Promise.resolve([{ id: 1 }]),
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: Number.POSITIVE_INFINITY,
    });
    expect(client.getQueryData<{ id: number }[]>(pageKey)).toEqual([{ id: 1 }]);

    invalidateTableArtifacts(client, 5, "shop", "users");
    await client.invalidateQueries({ queryKey: pageKey }); // flush cycle

    // Stale query data survives invalidation until refetch — the contract is
    // staleTime=0 (active observers refetch, inactive refetch on next use).
    const state = client.getQueryState(pageKey);
    expect(state?.isInvalidated).toBe(true);
  });

  test("other connections' data is untouched", async () => {
    const client = new QueryClient();
    const otherKey = dataKeys.table(6, "shop", "users");
    await client.prefetchQuery({
      queryKey: otherKey,
      queryFn: (): Promise<string[]> => Promise.resolve(["kept"]),
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: Number.POSITIVE_INFINITY,
    });

    const before = client.getQueryState(otherKey)?.dataUpdatedAt;
    invalidateTableArtifacts(client, 5, "shop", "users");

    // Same cached data, never refetched, not marked stale.
    const state = client.getQueryState(otherKey);
    expect(client.getQueryData<string[]>(otherKey)).toEqual(["kept"]);
    expect(state?.dataUpdatedAt).toBe(before);
    expect(state?.isInvalidated).toBe(false);
  });
});
