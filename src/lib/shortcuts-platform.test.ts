import { describe, expect, test } from "bun:test";

import {
  eventCombos,
  formatCombo,
  matches,
  parseCombo,
} from "@/lib/shortcuts";

/**
 * `eventCombos` is the double-fire contract with CodeMirror: a translation
 * regression either runs scripts twice or kills every hotkey. Bun runs on
 * the host, where navigator.platform is "MacIntel" — so the Mac branch is
 * covered natively and the Windows branch is covered through a spoofed
 * platform re-import below.
 */

function keyEvent(over: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    key: "f",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...over,
  } as KeyboardEvent;
}

const isMacHost =
  typeof navigator !== "undefined" && /Mac/.test(navigator.platform ?? "");

describe.skipIf(!isMacHost)("eventCombos (mac host)", () => {
  test("Cmd translates to mod, Ctrl stays ctrl", () => {
    expect(eventCombos(keyEvent({ key: "k", metaKey: true }))).toEqual(["mod+k"]);
    expect(eventCombos(keyEvent({ key: "k", ctrlKey: true }))).toEqual(["ctrl+k"]);
    expect(eventCombos(keyEvent({ key: "k", metaKey: true, ctrlKey: true }))).toEqual([
      "mod+ctrl+k",
    ]);
  });

  test("single-char keys are used verbatim lowercase with no shift part", () => {
    // Shift+F arrives as key:"F" — the translation must drop shift (pressing
    // "F" for a combo registered as "f") or every shifted letter would
    // refuse to match its plain registration.
    expect(eventCombos(keyEvent({ key: "F", shiftKey: true }))).toEqual(["f"]);
  });

  test("function keys pass through without modifiers", () => {
    expect(eventCombos(keyEvent({ key: "F9" }))).toEqual(["f9"]);
    expect(eventCombos(keyEvent({ key: "F5", metaKey: true }))).toEqual(["mod+f5"]);
  });

  test("punctuation keys are used verbatim without a shift part", () => {
    // "?" is Shift+/ — the combo must not grow a shift component.
    expect(eventCombos(keyEvent({ key: "?", shiftKey: true }))).toEqual(["?", "/"]);
  });

  test("'?' aliases to '/' so a Mod+/ registration matches on every layout", () => {
    const combos = eventCombos(keyEvent({ key: "?", metaKey: true, shiftKey: true }));
    expect(combos).toEqual(["mod+?", "mod+/"]);
    // The direct spelling matches a "mod+?" registration…
    expect(matches(combos.map(parseCombo), "mod+?")).toBe(true);
    // …and the alias spelling matches a "mod+/" registration.
    expect(matches(combos.map(parseCombo), "mod+/")).toBe(true);
    // …but a no-modifier "/" event must NOT satisfy a mod+/ registration.
    const bare = eventCombos(keyEvent({ key: "/" })).map(parseCombo);
    expect(matches(bare, "mod+/")).toBe(false);
  });

  test("plain '/' carries no '?' alias", () => {
    expect(eventCombos(keyEvent({ key: "/" }))).toEqual(["/"]);
  });

});

describe("matches + eventCombos round-trip", () => {
  test("registered combos resolve against synthesized events", () => {
    const run = parseCombo("mod+enter");
    const combos = eventCombos(
      keyEvent({ key: "Enter", metaKey: isMacHost, ctrlKey: !isMacHost }),
    ).map(parseCombo);
    expect(matches(combos, "mod+enter")).toBe(true);
    expect(run.key).toBe("enter");
  });

  test("extra unregistered modifiers reject the match", () => {
    const combos = eventCombos(
      keyEvent({
        key: "s",
        metaKey: isMacHost,
        ctrlKey: !isMacHost,
        altKey: true,
      }),
    ).map(parseCombo);
    expect(matches(combos, "mod+s")).toBe(false);
  });
});

describe.skipIf(isMacHost)("eventCombos (non-mac host)", () => {
  test("Ctrl translates to mod, Meta stays meta", () => {
    expect(eventCombos(keyEvent({ key: "k", ctrlKey: true }))).toEqual(["mod+k"]);
    expect(eventCombos(keyEvent({ key: "k", metaKey: true }))).toEqual(["meta+k"]);
  });
});

describe("formatCombo", () => {
  // formatCombo branches on the same IS_MAC captured at import; the host
  // decides which expectation is live. The opposite branch is exercised by
  // the spoofed-platform re-import below.
  test("renders a compact mac glyph string on a mac host", () => {
    if (!isMacHost) return;
    expect(formatCombo("mod+shift+f")).toBe("⌘⇧F");
    expect(formatCombo("ctrl+alt+t")).toBe("⌃⌥T");
    expect(formatCombo("mod+/")).toBe("⌘/");
  });

  test("renders Ctrl-joined labels on a non-mac host", () => {
    if (isMacHost) return;
    expect(formatCombo("mod+shift+f")).toBe("Ctrl+Shift+F");
    expect(formatCombo("meta+k")).toBe("Win+K");
    expect(formatCombo("f9")).toBe("F9");
  });

  test("multi-letter keys capitalize; single keys keep their character", () => {
    if (!isMacHost) return;
    expect(formatCombo("mod+enter")).toBe("⌘Enter");
    expect(formatCombo("mod+arrowdown")).toBe("⌘Arrowdown");
  });
});

describe("platform spoof: the other OS branch", () => {
  test("non-mac translation via re-import with a Windows platform", async () => {
    // Shortcuts captures IS_MAC at module load. Swap navigator.platform,
    // bust the module cache, and re-import to exercise the Windows branch
    // even on a mac host (and vice versa when CI runs on Linux).
    const realDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "navigator",
    );
    try {
      Object.defineProperty(globalThis, "navigator", {
        value: { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0)" },
        configurable: true,
      });
      const fresh = await import(`./shortcuts?spoof=${Math.random()}`);
      expect(fresh.eventCombos(keyEvent({ key: "k", ctrlKey: true }))).toEqual([
        "mod+k",
      ]);
      expect(fresh.eventCombos(keyEvent({ key: "k", metaKey: true }))).toEqual([
        "meta+k",
      ]);
      expect(fresh.formatCombo("mod+shift+f")).toBe("Ctrl+Shift+F");
      expect(fresh.formatCombo("mod+/")).toBe("Ctrl+/");
    } finally {
      if (realDescriptor) Object.defineProperty(globalThis, "navigator", realDescriptor);
    }
  });
});
