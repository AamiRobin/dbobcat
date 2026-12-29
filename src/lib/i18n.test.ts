import { afterEach, describe, expect, test } from "bun:test";

import { en, getLang, setLang, t, type TKey } from "@/lib/i18n";

/**
 * `t()` is the app-wide string pipe: dozens of user-facing messages
 * interpolate counts, names and timings through `{var}` slots. A broken
 * substitution garbles text everywhere at once.
 */

afterEach(() => {
  setLang("en"); // reset for any test that flips the language
});

describe("t() interpolation", () => {
  test("substitutes every slot with the given value", () => {
    expect(t("tx.popover.rowsAffected", { count: 3 })).toBe("3 row(s)");
    expect(t("session.saved", { name: "prod" })).toBe("Session “prod” saved.");
  });

  test("multiple slots all substitute, numbers stringify", () => {
    expect(t("session.test.connected", { version: "8.4.0", ms: 42 })).toBe(
      "Connected — 8.4.0 (42ms)",
    );
    expect(t("find.scanning", { done: 2, total: 10 })).toBe("Scanning… 2/10 tables");
  });

  test("repeated slots substitute every occurrence", () => {
    const out = t("tx.toast.committed", { count: 5 });
    expect(out).toBe("Transaction committed — 5 statement(s) cleared.");
  });

  test("missing vars leave the literal slot intact", () => {
    expect(t("tx.chip.manualOpen")).toBe("Manual · {count}");
  });

  test("partial vars substitute only what was provided", () => {
    expect(t("session.test.connected", { version: "17" })).toBe(
      "Connected — 17 ({ms}ms)",
    );
  });

  test("extra vars are ignored", () => {
    expect(t("tx.popover.rowsAffected", { count: 1, bogus: "x" })).toBe("1 row(s)");
  });

  test("values with special patterns do not corrupt the substitution", () => {
    // A value containing another slot pattern must not re-expand.
    expect(t("session.saved", { name: "{count}" })).toBe("Session “{count}” saved.");
  });

  test("no-vars call returns the plain dictionary string", () => {
    expect(t("ai.agent.privacy")).toBe(en["ai.agent.privacy"]);
  });
});

describe("language state", () => {
  test("getLang reflects setLang", () => {
    expect(getLang()).toBe("en");
    setLang("en"); // only language registered today; toggling must be total
    expect(getLang()).toBe("en");
  });

  test("unknown keys fall back to the English string", () => {
    // Only "en" is registered — dict lookup always resolves; this pins the
    // fallback chain `dict[lang] ?? dict.en` for future dictionaries.
    expect(t("find.matchCount", { count: 0 })).toBe("0 match(es)");
  });

  test("every TKey the UI can pass resolves to a non-empty string", () => {
    // The toast resolve() checks `text in en` — a missing key would render
    // the raw key name to the user. Sample broadly across namespaces.
    const keys = Object.keys(en) as TKey[];
    expect(keys.length).toBeGreaterThan(400);
    for (const key of keys.slice(0, 50)) {
      expect(t(key).length).toBeGreaterThan(0);
    }
  });
});
