import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePanelRef } from "react-resizable-panels";

import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { AboutDialog } from "@/components/layout/AboutDialog";
import { ShortcutsDialog } from "@/components/layout/ShortcutsDialog";
import { DbTree } from "@/components/db-tree/DbTree";
import { MessageLog } from "@/components/layout/MessageLog";
import { LOG_COLLAPSED_THRESHOLD_PX, LOG_HEADER_REM } from "@/components/layout/log-strip";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { StatusBar } from "@/components/layout/StatusBar";
import { TabContent, NoTabsPlaceholder } from "@/components/layout/TabContent";
import { TabsBar } from "@/components/layout/TabsBar";
import { Toolbar } from "@/components/layout/Toolbar";
import { onBackendEvent, ipc } from "@/lib/ipc";
import { consumeLaunchIntent } from "@/lib/launch";
import { readNumberPref, writePref } from "@/lib/ui-prefs";
import { dispatchAction, useShortcuts } from "@/lib/shortcuts";
import { installTabPersistence, restoreTabs } from "@/lib/tab-restore";
import {
  installConnStatusListener,
  installSessionDatabaseListener,
} from "@/stores/connection";
import { log } from "@/stores/log";
import { useUiStore } from "@/stores/ui";
import {
  installTxStatusListener,
  shouldAskOnQuit,
  useTransactionStore,
} from "@/stores/transaction";
import { useTabsStore } from "@/stores/tabs";
import { useStarPromptStore } from "@/stores/star-prompt";
import { StarPromptDialog } from "@/components/layout/StarPromptDialog";

// Heavy global dialogs load on demand (Phase 8 bundle hygiene); their open
// state lives in stores, so a not-yet-loaded dialog simply renders nothing.
import { lazy, Suspense } from "react";
const ExportDialog = lazy(() =>
  import("@/components/export/ExportDialog").then((m) => ({ default: m.ExportDialog })),
);
const ImportWizard = lazy(() =>
  import("@/components/import/ImportWizard").then((m) => ({ default: m.ImportWizard })),
);
const FindTextDialog = lazy(() =>
  import("@/components/server/FindTextDialog").then((m) => ({ default: m.FindTextDialog })),
);
const CommandPalette = lazy(() =>
  import("@/components/palette/CommandPalette").then((m) => ({ default: m.CommandPalette })),
);
const TxAskDialog = lazy(() =>
  import("@/components/common/TxAskDialog").then((m) => ({ default: m.TxAskDialog })),
);
const AiSettingsDialog = lazy(() =>
  import("@/components/ai/AiSettingsDialog").then((m) => ({ default: m.AiSettingsDialog })),
);

function EditorArea() {
  const tabs = useTabsStore((s) => s.tabs);
  const activeId = useTabsStore((s) => s.activeId);
  const active = tabs.find((t) => t.id === activeId) ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TabsBar />
      <div className="min-h-0 flex-1 overflow-hidden bg-background">
        {/* Tab bodies remount per switch (key); a short fade softens the swap. */}
        {active ? (
          <div key={active.id} className="h-full animate-in fade-in-0 duration-150">
            <TabContent tab={active} />
          </div>
        ) : (
          <NoTabsPlaceholder />
        )}
      </div>
    </div>
  );
}

/** Save a panel-size pref once the drag settles instead of per RO tick. */
function saveSizePrefDebounced(
  key: string,
  timer: { id?: ReturnType<typeof setTimeout> },
  value: number,
) {
  if (timer.id != null) clearTimeout(timer.id);
  timer.id = setTimeout(() => writePref(key, value), 400);
}

/** Percent `el` spans of its owning panel group along `axis`, for persisting
 * dragged sizes. The log strip lives in a vertical group (height-based), the
 * sidebar in a horizontal one (width-based). */
function sizePctOfGroup(el: HTMLElement, axis: "width" | "height"): number | null {
  const group = el.closest<HTMLElement>('[data-slot="resizable-panel-group"]');
  if (!group) return null;
  const groupSize = group.getBoundingClientRect()[axis];
  if (groupSize <= 0) return null;
  return (el.getBoundingClientRect()[axis] / groupSize) * 100;
}

function MainSplit() {
  const logCollapsed = useUiStore((s) => s.logCollapsed);
  const logPanelRef = usePanelRef();
  const logSlotRef = useRef<HTMLDivElement>(null);
  const sidebarSlotRef = useRef<HTMLDivElement>(null);
  // Dragged panel sizes persist across restarts; defaults match the markup
  // that shipped before persistence existed.
  const [initialSidebarPct] = useState(() => readNumberPref("sidebarSizePct", 10, 60) ?? 22);
  const [initialLogPct] = useState(() => readNumberPref("logSizePct", 7, 90) ?? 26);

  // Store flag → panel: collapse shrinks the panel to the MessageLog header
  // height, docking the strip flush at the window bottom while the editor
  // reclaims the space. expand() restores the previous height. Layout effect
  // so a restored collapsed strip never paints expanded for a frame.
  useLayoutEffect(() => {
    if (logCollapsed) logPanelRef.current?.collapse();
    else logPanelRef.current?.expand();
  }, [logCollapsed, logPanelRef]);

  // Panel → store: drags can also collapse the panel (separator dragged past
  // minSize) or pull a collapsed one back open, so watch the slot's height
  // and keep the flag (chevron icon, hidden body) in sync. v4's own onResize
  // proved unreliable here; a plain ResizeObserver is deterministic. The
  // observed expanded height also feeds the persisted log-size pref.
  useEffect(() => {
    const el = logSlotRef.current;
    if (!el) return;
    const saveTimer: { id?: ReturnType<typeof setTimeout> } = {};
    const ro = new ResizeObserver(() => {
      // Collapsed = the header-height strip; expanded min (7%) sits above it.
      const height = el.getBoundingClientRect().height;
      const collapsed = height <= LOG_COLLAPSED_THRESHOLD_PX;
      if (useUiStore.getState().logCollapsed !== collapsed) {
        useUiStore.getState().setLogCollapsed(collapsed);
      }
      if (!collapsed) {
        const pct = sizePctOfGroup(el, "height");
        if (pct != null) saveSizePrefDebounced("logSizePct", saveTimer, pct);
      }
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (saveTimer.id != null) clearTimeout(saveTimer.id);
    };
  }, []);

  // Persist the dragged sidebar width the same way.
  useEffect(() => {
    const el = sidebarSlotRef.current;
    if (!el) return;
    const saveTimer: { id?: ReturnType<typeof setTimeout> } = {};
    const ro = new ResizeObserver(() => {
      const pct = sizePctOfGroup(el, "width");
      if (pct != null) saveSizePrefDebounced("sidebarSizePct", saveTimer, pct);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (saveTimer.id != null) clearTimeout(saveTimer.id);
    };
  }, []);

  return (
    <ResizablePanelGroup orientation="horizontal" className="min-h-0">
      {/* Sidebar tokens (not plain background) so the tree panel reads as a
          distinct layer over the editor/log area, VS Code-style. */}
      <ResizablePanel
        defaultSize={String(initialSidebarPct)}
        minSize="10"
        className="border-r border-sidebar-border bg-sidebar"
      >
        <div ref={sidebarSlotRef} className="h-full">
          <DbTree />
        </div>
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel minSize="30">
        <ResizablePanelGroup orientation="vertical" className="min-h-0">
          <ResizablePanel minSize="20">
            <EditorArea />
          </ResizablePanel>
          <ResizableHandle />
          <ResizablePanel
            id="message-log"
            panelRef={logPanelRef}
            defaultSize={String(initialLogPct)}
            minSize="7"
            collapsible
            collapsedSize={LOG_HEADER_REM}
          >
            <div ref={logSlotRef} className="h-full">
              <MessageLog />
            </div>
          </ResizablePanel>
        </ResizablePanelGroup>
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

/** Prove the IPC round-trip works and surface it in the message log. */
async function checkBackend() {
  try {
    const reply = await ipc<string>("ping");
    log("success", `Backend ready — ${reply}`);
  } catch (err) {
    log("error", `Backend health check failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// Guards against React StrictMode double-invoking the mount effect in dev.
let bootstrapped = false;

export default function App() {
  // One capture-phase listener owns every keyboard shortcut (F9 outside the
  // editor, Ctrl+T/W/R/Q/O/Tab, find-text, …).
  useShortcuts();

  useEffect(() => {
    // One-time bootstrap (guarded against StrictMode double-mount).
    if (!bootstrapped) {
      bootstrapped = true;
      log("info", `DBobcat v${__APP_VERSION__} started.`);
      void checkBackend();
      restoreTabs();
      useStarPromptStore.getState().recordLaunch();
    }
    // Listeners/subscriptions are per-effect-cycle so StrictMode's
    // unmount→remount pair always leaves exactly one of each installed.
    const uninstallPersist = installTabPersistence();
    const stopLaunchIntents = consumeLaunchIntent();
    const stopConnStatus = installConnStatusListener();
    const stopTxStatus = installTxStatusListener();
    const stopDbFallback = installSessionDatabaseListener();
    // Window-close gate (Transactions Phase 1): an open transaction must be
    // resolved before the webview goes away. `onCloseRequested` listens via
    // core:event, covered by the `core:default` capability. Errors are
    // swallowed like every other listener (e.g. running outside Tauri).
    let unlistenClose: (() => void) | null = null;
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) =>
        getCurrentWindow().onCloseRequested((event) => {
          if (shouldAskOnQuit(useTransactionStore.getState().tx)) {
            event.preventDefault();
            useTransactionStore.getState().requestAsk("window-close");
          }
        }),
      )
      .then((fn) => {
        unlistenClose = fn;
      })
      .catch(() => {});
    // Native menu clicks share the shortcut action map.
    const unlistenMenu = onBackendEvent<string>("menu://click", (id) => {
      const action = MENU_ACTIONS[id];
      if (action) void dispatchAction(action);
    });
    // Update check shortly after launch (silent: only speaks up when an
    // update exists, surfacing the install button in the status bar).
    const updateCheckTimer = setTimeout(() => {
      void import("@/stores/updater").then((m) =>
        m.useUpdaterStore.getState().check({ silent: true }),
      );
    }, 5000);
    return () => {
      uninstallPersist();
      stopLaunchIntents();
      clearTimeout(updateCheckTimer);
      void stopConnStatus.then((fn) => fn());
      void stopTxStatus.then((fn) => fn());
      void stopDbFallback.then((fn) => fn());
      unlistenClose?.();
      void unlistenMenu.then((fn) => fn());
    };
  }, []);

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-full w-full flex-col overflow-hidden">
        <Toolbar />
        <main className="min-h-0 flex-1">
          <MainSplit />
        </main>
        <StatusBar />
        {/* Global dialogs, driven by their stores; bodies load on demand */}
        <Suspense fallback={null}>
          <ExportDialog />
          <ImportWizard />
          <FindTextDialog />
          <CommandPalette />
          <TxAskDialog />
        </Suspense>
        <ShortcutsDialog />
        <AboutDialog />
        <StarPromptDialog />
        <Suspense fallback={null}>
          <AiSettingsDialog />
        </Suspense>
        {/* Action-feedback toasts (theme synced via the ui store) */}
        <Toaster position="bottom-right" />
      </div>
    </TooltipProvider>
  );
}

/** Native-menu item id → shared action id (see src-tauri lib.rs menu). */
const MENU_ACTIONS: Record<string, string> = {
  "menu-session-manager": "session-manager.open",
  "menu-new-query": "tab.new-query",
  "menu-quit": "app.quit",
  "menu-toggle-theme": "view.toggle-theme",
  "menu-toggle-log": "view.toggle-log",
  "menu-refresh-tree": "tree.refresh",
  "menu-shortcuts": "help.shortcuts",
  "menu-check-updates": "help.check-updates",
  "menu-about": "help.about",
};
