import type { RowValue } from "@/types/ipc";

/**
 * Type-aware fake-data generation for staged rows — DBobcat's take on
 * HeidiSQL's "Generate data" table tool (tabletools.pas tmGenerateData).
 * Heidi fills selected cells from the column type; here one call produces
 * the values for one staged insert row. Pure logic: every caller passes its
 * own `rand`, so tests pin behavior with a seeded generator.
 */

export interface GenColumn {
  name: string;
  /** Driver-native type name, e.g. `varchar(64)`, `enum('a','b')`. */
  dataType: string;
  /** Extra modifiers, e.g. `auto_increment` — those columns are skipped. */
  extra?: string | null;
}

const WORDS = [
  "aurora", "bramble", "cascade", "dusk", "ember", "fjord", "grove", "harbor",
  "isle", "juniper", "kestrel", "lumen", "mesa", "nimbus", "opal", "prairie",
  "quartz", "ridge", "summit", "tundra", "vale", "willow", "zephyr", "basalt",
];

const MAX_TEXT = 64;

function pick<T>(items: readonly T[], rand: () => number): T {
  return items[Math.floor(rand() * items.length) % items.length];
}

function randInt(rand: () => number, min: number, max: number): number {
  return min + Math.floor(rand() * (max - min + 1));
}

function randDate(rand: () => number): string {
  // Sometime in the last ~3 years.
  const ms = Date.now() - randInt(rand, 0, 3 * 365 * 24 * 3600 * 1000);
  return new Date(ms).toISOString().slice(0, 10);
}

function randDateTime(rand: () => number): string {
  const ms = Date.now() - randInt(rand, 0, 3 * 365 * 24 * 3600 * 1000);
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

/** `varchar(40)` → 40; bare `varchar` → 255. */
function lengthHint(dataType: string): number | null {
  const m = /\((\d+)\)/.exec(dataType);
  if (m) return Math.min(Number(m[1]), 1000);
  return null;
}

/** `enum('a','b')` / `set('a','b')` → ["a","b"]; null when not enum/set. */
function enumMembers(dataType: string): string[] | null {
  const m = /^(enum|set)\s*\((.*)\)$/i.exec(dataType.trim());
  if (!m) return null;
  const inner = m[2];
  const out: string[] = [];
  let current = "";
  let inQuote = false;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (inQuote) {
      if (c === "'" && inner[i + 1] === "'") {
        current += "'";
        i++;
      } else if (c === "'") {
        inQuote = false;
      } else {
        current += c;
      }
    } else if (c === "'") {
      inQuote = true;
    } else if (c === ",") {
      out.push(current);
      current = "";
    }
  }
  if (inQuote || current) out.push(current);
  return out;
}

function randText(rand: () => number, cap: number | null): string {
  const words = randInt(rand, 1, 3);
  const parts = Array.from({ length: words }, () => pick(WORDS, rand));
  const text = parts.join(" ");
  const limit = cap ?? MAX_TEXT;
  return text.length > limit ? text.slice(0, Math.max(1, limit)) : text;
}

/**
 * Integer family: `int(11)`, `int unsigned`, `integer`, `bigint`, `int2/4/8`,
 * `tinyint` … and the serial aliases. `interval` must NOT match (it starts
 * with "int" but is a duration), hence the word boundaries.
 */
function isIntegerFamily(t: string): boolean {
  return (
    /^(tiny|small|medium|big)?int(eger)?\b/.test(t) ||
    /^int[248]\b/.test(t) ||
    /^bigserial|^smallserial|^serial\b/.test(t)
  );
}

/** One valid element literal for a `elem[]` array (text protocol input). */
function arrayElementLiteral(elemType: string, rand: () => number): string {
  const e = elemType.toLowerCase();
  if (isIntegerFamily(e)) return String(randInt(rand, 0, 100));
  if (/^bool/.test(e)) return rand() < 0.5 ? "t" : "f";
  if (/^(timestamp|date|time)/.test(e)) return `"${randDate(rand)}"`;
  if (/^(decimal|numeric|float|double|real|money)/.test(e)) {
    return String(Math.round(rand() * 10000) / 100);
  }
  return `"${pick(WORDS, rand)}"`;
}

/** Build one row of generated values keyed by column name. */
export function generateRow(
  columns: GenColumn[],
  rand: () => number = Math.random,
): Record<string, RowValue> {
  const values: Record<string, RowValue> = {};
  for (const col of columns) {
    // Server-assigned columns stay out of the staged values (MySQL
    // auto_increment, PG identity/generated, "sequence default" serials).
    if (/auto_increment|identity|generated|sequence default/.test(col.extra?.toLowerCase() ?? "")) {
      continue;
    }
    const t = col.dataType.toLowerCase().trim();
    // Members keep their original case: enum('Open','Closed') values are
    // case-sensitive data, not type keywords.
    const members = enumMembers(col.dataType);
    if (members && members.length > 0) {
      values[col.name] = { t: "str", v: pick(members, rand) };
    } else if (t.endsWith("[]")) {
      // PG arrays take a text-literal form; a scalar or random word never is
      // a valid array input.
      const elem = t.slice(0, -2).trim();
      values[col.name] = {
        t: "str",
        v: `{${arrayElementLiteral(elem, rand)}}`,
      };
    } else if (/^interval\b/.test(t)) {
      const h = String(randInt(rand, 0, 23)).padStart(2, "0");
      const m = String(randInt(rand, 0, 59)).padStart(2, "0");
      const s = String(randInt(rand, 0, 59)).padStart(2, "0");
      values[col.name] = { t: "str", v: `${randInt(rand, 0, 900)} days ${h}:${m}:${s}` };
    } else if (/^inet\b|^cidr\b/.test(t)) {
      const ip = `10.${randInt(rand, 0, 255)}.${randInt(rand, 0, 255)}.${randInt(rand, 1, 254)}`;
      values[col.name] = { t: "str", v: ip };
    } else if (/^macaddr\b|^macaddr8\b/.test(t)) {
      const mac = Array.from({ length: 6 }, () =>
        randInt(rand, 0, 255).toString(16).padStart(2, "0"),
      ).join(":");
      values[col.name] = { t: "str", v: mac };
    } else if (isIntegerFamily(t)) {
      if (/tinyint\(1\)/.test(t)) values[col.name] = { t: "int", v: rand() < 0.5 ? 0 : 1 };
      else values[col.name] = { t: "int", v: randInt(rand, 0, 100000) };
    } else if (/^year\b/.test(t)) {
      values[col.name] = { t: "int", v: randInt(rand, 1970, 2050) };
    } else if (/^money\b/.test(t)) {
      values[col.name] = { t: "float", v: Math.round(rand() * 1000000) / 100 };
    } else if (/^bit\b|^varbit\b/.test(t)) {
      const bits = Array.from(
        { length: Math.max(1, lengthHint(t) ?? 1) },
        () => (rand() < 0.5 ? "0" : "1"),
      ).join("");
      values[col.name] = { t: "str", v: bits };
    } else if (/^decimal|^numeric|^float|^double|^real/.test(t)) {
      values[col.name] = { t: "float", v: Math.round(rand() * 1000000) / 100 };
    } else if (/^bool/.test(t)) {
      values[col.name] = { t: "int", v: rand() < 0.5 ? 0 : 1 };
    } else if (/^uuid/.test(t)) {
      const hex = () => Math.floor(rand() * 16).toString(16);
      values[col.name] = {
        t: "str",
        v: Array.from({ length: 36 }, (_, i) =>
          i === 8 || i === 13 || i === 18 || i === 23 ? "-" : hex()).join(""),
      };
    } else if (/blob|binary|bytea/.test(t)) {
      const n = randInt(rand, 4, 16);
      values[col.name] = {
        t: "bytes",
        v: Array.from({ length: n }, () => randInt(rand, 0, 255)),
      };
    } else if (/^datetime|^timestamp/.test(t)) {
      values[col.name] = { t: "datetime", v: randDateTime(rand) };
    } else if (/^date/.test(t)) {
      values[col.name] = { t: "date", v: randDate(rand) };
    } else if (/^time\b|^time$/.test(t)) {
      values[col.name] = {
        t: "time",
        v: `${String(randInt(rand, 0, 23)).padStart(2, "0")}:${String(randInt(rand, 0, 59)).padStart(2, "0")}:${String(randInt(rand, 0, 59)).padStart(2, "0")}`,
      };
    } else if (/^json/.test(t)) {
      values[col.name] = { t: "str", v: '{"generated": true}' };
    } else if (/char|text|string/.test(t)) {
      values[col.name] = { t: "str", v: randText(rand, lengthHint(t)) };
    } else {
      // Unknown family: short neutral text, usually accepted anywhere.
      values[col.name] = { t: "str", v: randText(rand, MAX_TEXT) };
    }
  }
  return values;
}

/** Deterministic PRNG (mulberry32) for tests and reproducible fills. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
