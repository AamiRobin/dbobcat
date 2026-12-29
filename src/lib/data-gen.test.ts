import { describe, expect, it } from "bun:test";

import type { RowValue } from "@/types/ipc";

import { generateRow, seededRandom } from "./data-gen";

const rand = seededRandom(42);

/** Type guards for assertions — narrow instead of casting to a shape. */
function expectStr(value: RowValue | undefined): string {
  if (value && typeof value === "object" && value.t === "str") return value.v;
  throw new Error(`expected str, got ${JSON.stringify(value)}`);
}

function expectNumber(value: RowValue | undefined): number {
  if (
    value && typeof value === "object" &&
    (value.t === "int" || value.t === "uint" || value.t === "float")
  ) {
    return value.v;
  }
  throw new Error(`expected number, got ${JSON.stringify(value)}`);
}

describe("generateRow (HeidiSQL Generate-data parity)", () => {
  it("skips auto_increment columns entirely", () => {
    const row = generateRow(
      [
        { name: "id", dataType: "int", extra: "auto_increment" },
        { name: "n", dataType: "int" },
      ],
      rand,
    );
    expect(row.id).toBeUndefined();
    expect(row.n).toBeDefined();
  });

  it("produces ints, floats, bools and bytes by type family", () => {
    const row = generateRow(
      [
        { name: "count", dataType: "bigint" },
        { name: "price", dataType: "decimal(10,2)" },
        { name: "flag", dataType: "boolean" },
        { name: "payload", dataType: "varbinary(64)" },
      ],
      rand,
    );
    expect(row.count).toEqual({ t: "int", v: expect.any(Number) });
    expect(row.price).toEqual({ t: "float", v: expect.any(Number) });
    expect([0, 1]).toContain((row.flag as { t: "int"; v: number }).v);
    const bytes = (row.payload as { t: "bytes"; v: number[] }).v;
    expect(bytes.length).toBeGreaterThan(0);
    expect(bytes.every((b) => b >= 0 && b <= 255)).toBe(true);
  });

  it("respects varchar length caps and enum member lists", () => {
    const row = generateRow(
      [
        { name: "code", dataType: "varchar(5)" },
        { name: "state", dataType: "enum('open','closed')" },
      ],
      rand,
    );
    const code = (row.code as { t: "str"; v: string }).v;
    expect(code.length).toBeLessThanOrEqual(5);
    const state = (row.state as { t: "str"; v: string }).v;
    expect(["open", "closed"]).toContain(state);
  });

  it("renders temporal values in wire format", () => {
    const row = generateRow(
      [
        { name: "d", dataType: "date" },
        { name: "t", dataType: "time" },
        { name: "ts", dataType: "datetime" },
      ],
      rand,
    );
    expect((row.d as { v: string }).v).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((row.t as { v: string }).v).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    expect((row.ts as { v: string }).v).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  it("maps PostgreSQL families to valid values", () => {
    const row = generateRow(
      [
        { name: "dur", dataType: "interval" }, // starts with "int" — must NOT be an integer
        { name: "tags", dataType: "text[]" },
        { name: "ids", dataType: "integer[]" },
        { name: "net", dataType: "inet" },
        { name: "price", dataType: "money" },
        { name: "flags", dataType: "bit(4)" },
        { name: "yr", dataType: "year" },
        { name: "gen", dataType: "int", extra: "identity" },
      ],
      rand,
    );
    // interval starts with "int" — it must come back as a duration string.
    expect(expectStr(row.dur)).toMatch(/^\d+ days \d{2}:\d{2}:\d{2}$/);
    const tags = expectStr(row.tags);
    expect(tags.startsWith("{\"")).toBe(true);
    expect(tags.endsWith("\"}")).toBe(true);
    expect(expectStr(row.ids)).toMatch(/^\{\d+\}$/);
    expect(expectStr(row.net)).toMatch(/^10\.\d+\.\d+\.\d+$/);
    // money is a numeric family, not arbitrary text.
    expect(Number.isFinite(expectNumber(row.price))).toBe(true);
    expect(expectStr(row.flags)).toMatch(/^[01]{4}$/);
    const year = expectNumber(row.yr);
    expect(year).toBeGreaterThanOrEqual(1970);
    expect(year).toBeLessThanOrEqual(2050);
    // PG identity/generated columns are server-assigned too.
    expect(row.gen).toBeUndefined();
  });

  it("treats serial columns as integers and keeps enum member case", () => {
    const row = generateRow(
      [
        { name: "s", dataType: "serial" },
        { name: "state", dataType: "enum('Open','Closed')" },
        { name: "setv", dataType: "set('Red','Blue')" },
      ],
      rand,
    );
    expect(expectNumber(row.s)).toBeGreaterThanOrEqual(0);
    expect(["Open", "Closed"]).toContain(expectStr(row.state));
    expect(["Red", "Blue"]).toContain(expectStr(row.setv));
  });

  it("is reproducible under a seed and varies with different seeds", () => {
    const cols = [{ name: "v", dataType: "varchar(64)" }];
    const a = (generateRow(cols, seededRandom(7)).v as { v: string }).v;
    const b = (generateRow(cols, seededRandom(7)).v as { v: string }).v;
    const c = (generateRow(cols, seededRandom(8)).v as { v: string }).v;
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});
