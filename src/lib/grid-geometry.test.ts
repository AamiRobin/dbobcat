import { afterAll, beforeEach, describe, expect, test } from "bun:test";

// grid-columns reads localStorage at call time, and bun's test env has no
// DOM storage. ui.test.ts establishes this file-local pattern: stub the
// global first, then load the module under test AFTER the stub exists —
// a static import would hoist above the stub and see no storage at all.
// (ts-no-dynamic-import exception: loading order IS the tested behavior.)
const backing = new Map<string, string>();
const storage = {
  getItem: (k: string) => backing.get(k) ?? null,
  setItem: (k: string, v: string) => void backing.set(k, String(v)),
  removeItem: (k: string) => void backing.delete(k),
};
// `as` cast to the same shape ui.test.ts uses: globalThis is structurally
// typed here, and the stub is defined in this file — no external input.
(globalThis as { localStorage?: unknown }).localStorage = storage;

const {
  estimateColumnWidth,
  formatByteSize,
  cellDisplayText,
  cellRawText,
  parseCellValue,
  isBinaryType,
  isNumericType,
  isTemporalType,
  loadPersistedWidths,
  persistWidths,
  loadPersistedHidden,
  persistHidden,
  loadPersistedOrder,
  persistOrder,
  buildGridColumns,
} = await import("./grid-columns");

afterAll(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

beforeEach(() => {
  backing.clear();
});

const meta = (dataType: string, name = "c") =>
  ({ name, dataType, nullable: true }) as const;

describe("estimateColumnWidth", () => {
  test("integer family gets the compact width", () => {
    for (const t of ["tinyint", "smallint", "mediumint", "bigint", "int", "integer", "year", "bit"]) {
      expect(estimateColumnWidth(meta(t))).toBe(90);
    }
  });

  test("decimal family gets the wider numeric width", () => {
    for (const t of ["decimal(10,2)", "numeric", "double", "float", "real"]) {
      expect(estimateColumnWidth(meta(t))).toBe(120);
    }
  });

  test("datetime and timestamp are wider than plain dates and times", () => {
    expect(estimateColumnWidth(meta("datetime"))).toBe(170);
    expect(estimateColumnWidth(meta("timestamp"))).toBe(170);
    expect(estimateColumnWidth(meta("date"))).toBe(110);
    expect(estimateColumnWidth(meta("time"))).toBe(110);
  });

  test("char width scales with the declared length but is capped", () => {
    expect(estimateColumnWidth(meta("varchar(10)"))).toBe(Math.round(10 * 7.2 + 44));
    // 200 chars would be 1484px+ — must clamp to 40 chars' estimate.
    expect(estimateColumnWidth(meta("varchar(200)"))).toBe(Math.round(40 * 7.2 + 44));
    expect(estimateColumnWidth(meta("varbinary(16)"))).toBe(Math.round(16 * 7.2 + 44));
  });

  test("enum/set and untyped text/blob families fall back to fixed widths", () => {
    expect(estimateColumnWidth(meta("enum('a','b')"))).toBe(140);
    expect(estimateColumnWidth(meta("set('x','y')"))).toBe(140);
    expect(estimateColumnWidth(meta("text"))).toBe(240);
    expect(estimateColumnWidth(meta("mediumblob"))).toBe(240);
    expect(estimateColumnWidth(meta("json"))).toBe(240);
  });

  test("every estimate respects the global min/max bounds", () => {
    for (const t of ["tinyint", "varchar(1)", "varchar(400)"]) {
      const w = estimateColumnWidth(meta(t));
      expect(w).toBeGreaterThanOrEqual(60);
      expect(w).toBeLessThanOrEqual(900);
    }
  });
});

describe("formatByteSize", () => {
  test("bytes stay literal", () => {
    expect(formatByteSize(0)).toBe("0 B");
    expect(formatByteSize(12)).toBe("12 B");
    expect(formatByteSize(1023)).toBe("1023 B");
  });

  test("units escalate with one decimal", () => {
    expect(formatByteSize(1024)).toBe("1.0 KB");
    expect(formatByteSize(1536)).toBe("1.5 KB");
    expect(formatByteSize(1024 * 1024 * 3.4)).toBe("3.4 MB");
    expect(formatByteSize(1024 ** 4)).toBe("1.0 TB");
  });

  test("caps at TB for enormous sizes", () => {
    // 1024^6 bytes: unit escalation stops at TB, magnitude stays honest.
    expect(formatByteSize(1024 ** 6)).toBe(`${(1024 ** 2).toFixed(1)} TB`);
  });
});

describe("cellDisplayText / cellRawText", () => {
  test("null renders as NULL but edits as empty text", () => {
    expect(cellDisplayText(undefined)).toBe("NULL");
    expect(cellDisplayText({ t: "null" })).toBe("NULL");
    expect(cellRawText(undefined)).toBe("");
  });

  test("temporal T separator becomes a space for display only", () => {
    const dt = { t: "datetime" as const, v: "2026-10-14T09:30:00" };
    expect(cellDisplayText(dt)).toBe("2026-10-14 09:30:00");
    expect(cellRawText(dt)).toBe("2026-10-14T09:30:00");
  });

  test("numbers and strings pass through", () => {
    expect(cellDisplayText({ t: "int", v: -5 })).toBe("-5");
    expect(cellDisplayText({ t: "uint", v: 42 })).toBe("42");
    expect(cellDisplayText({ t: "float", v: 1.25 })).toBe("1.25");
    expect(cellDisplayText({ t: "str", v: "héllo" })).toBe("héllo");
    expect(cellDisplayText({ t: "date", v: "2026-10-14" })).toBe("2026-10-14");
  });

  test("binary renders as its size badge text and is not inline-editable", () => {
    expect(cellDisplayText({ t: "bytes", v: new Array(2048).fill(0) })).toBe("2.0 KB");
    expect(cellRawText({ t: "bytes", v: [0, 0, 0, 0] })).toBe("");
  });
});

describe("parseCellValue", () => {
  test("non-numeric columns keep text verbatim", () => {
    expect(parseCellValue("007", false)).toEqual({ t: "str", v: "007" });
    expect(parseCellValue("", false)).toEqual({ t: "str", v: "" });
  });

  test("numeric columns coerce integers by sign and decimals to floats", () => {
    expect(parseCellValue("42", true)).toEqual({ t: "uint", v: 42 });
    expect(parseCellValue("-7", true)).toEqual({ t: "int", v: -7 });
    expect(parseCellValue("3.5", true)).toEqual({ t: "float", v: 3.5 });
  });

  test("numeric garbage falls back to the raw string", () => {
    expect(parseCellValue("1e999x", true)).toEqual({ t: "str", v: "1e999x" });
  });
});

describe("type families", () => {
  test("numeric detection covers the SQL numeric vocabulary", () => {
    expect(isNumericType("BIGINT UNSIGNED")).toBe(true);
    expect(isNumericType("decimal(10,2)")).toBe(true);
    expect(isNumericType("varchar(50)")).toBe(false);
  });

  test("temporal detection anchors at the start of the type", () => {
    expect(isTemporalType("datetime")).toBe(true);
    expect(isTemporalType(" TIMESTAMP")).toBe(true);
    expect(isTemporalType("time")).toBe(true);
    // "runtime_text" starts with "time" only after trim? No: anchor ^.
    expect(isTemporalType("runtime_text")).toBe(false);
  });

  test("binary detection includes the blob family and json", () => {
    expect(isBinaryType("mediumblob")).toBe(true);
    expect(isBinaryType("varbinary(16)")).toBe(true);
    expect(isBinaryType("JSON")).toBe(true);
    expect(isBinaryType("varchar(10)")).toBe(false);
  });
});

describe("localStorage persistence guards", () => {
  const DB = "shop";
  const TABLE = "users";

  test("widths round-trip and out-of-range entries are dropped on load", () => {
    persistWidths(DB, TABLE, { id: 120, name: 300 });
    expect(loadPersistedWidths(DB, TABLE)).toEqual({ id: 120, name: 300 });

    backing.set(
      "hc.grid.widths.shop.users",
      JSON.stringify({ ok: 200, tooSmall: 10, tooBig: 5000, wrongType: "x" }),
    );
    expect(loadPersistedWidths(DB, TABLE)).toEqual({ ok: 200 });
  });

  test("corrupt width JSON falls back to empty", () => {
    backing.set("hc.grid.widths.shop.users", "{not json");
    expect(loadPersistedWidths(DB, TABLE)).toEqual({});
  });

  test("non-object width payloads are ignored", () => {
    backing.set("hc.grid.widths.shop.users", JSON.stringify([100, 200]));
    expect(loadPersistedWidths(DB, TABLE)).toEqual({});
    backing.set("hc.grid.widths.shop.users", JSON.stringify("junk"));
    expect(loadPersistedWidths(DB, TABLE)).toEqual({});
  });

  test("hidden and order round-trip and drop non-string junk", () => {
    persistHidden(DB, TABLE, ["secret_col"]);
    expect(loadPersistedHidden(DB, TABLE)).toEqual(["secret_col"]);
    backing.set(
      "hc.grid.hidden.shop.users",
      JSON.stringify(["ok", 42, null, "also-ok"]),
    );
    expect(loadPersistedHidden(DB, TABLE)).toEqual(["ok", "also-ok"]);

    persistOrder(DB, TABLE, ["b", "a"]);
    expect(loadPersistedOrder(DB, TABLE)).toEqual(["b", "a"]);
    backing.set("hc.grid.order.shop.users", "[[bad");
    expect(loadPersistedOrder(DB, TABLE)).toEqual([]);
  });

  test("buildGridColumns merges persisted widths onto fresh estimates", () => {
    persistWidths(DB, TABLE, { id: 200 });
    const columns = buildGridColumns(
      [meta("int", "id"), meta("varchar(80)", "name")],
      DB,
      TABLE,
    );
    // buildGridColumns returns { meta, width } — read names via meta.
    const id = columns.find((c) => c.meta.name === "id")!;
    const name = columns.find((c) => c.meta.name === "name")!;
    expect(id.width).toBe(200); // persisted override
    expect(name.width).toBe(estimateColumnWidth(meta("varchar(80)", "name"))); // estimate
  });
});
