import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { BoardTaskStatus, ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

export type SwarmRailSection =
  | { readonly kind: "brief" }
  | { readonly kind: "context" }
  | { readonly kind: "tasks" }
  | { readonly kind: "chats" }
  | { readonly kind: "advisor" }
  | { readonly kind: "quota" }
  | { readonly kind: "compute" }
  | { readonly kind: "channel"; readonly channelId: string };

export type SwarmAgentStatusFilter =
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "idle"
  | "all";

export type SwarmChartRangePreset = "1h" | "6h" | "24h" | "7d" | "all" | "custom";

export interface SwarmChartTimeRange {
  readonly preset: SwarmChartRangePreset;
  readonly customFrom?: string | undefined;
  readonly customTo?: string | undefined;
}

export type SwarmBurnBucket = "15m" | "1h" | "6h" | "1d";

export type SwarmBurnChartKind = "bars" | "area";

export interface SwarmTabUiState {
  readonly section: SwarmRailSection;
  readonly taskFilter: BoardTaskStatus | "all";
  readonly selectedTaskId: string | null;
  readonly openThreadMessageId: string | null;
  readonly agentFilter: SwarmAgentStatusFilter;
  readonly chartRange: SwarmChartTimeRange;
  readonly burnBucket: SwarmBurnBucket;
  readonly burnChartKind: SwarmBurnChartKind;
  readonly hiddenBurnProviders: ReadonlyArray<string>;
  readonly hiddenQuotaProviders: ReadonlyArray<string>;
  readonly sidebarCollapsed: boolean | null;
}

const DEFAULT_SWARM_TAB_UI_STATE: SwarmTabUiState = {
  section: { kind: "brief" },
  taskFilter: "in_progress",
  selectedTaskId: null,
  openThreadMessageId: null,
  agentFilter: "running",
  chartRange: { preset: "24h" },
  burnBucket: "1h",
  burnChartKind: "bars",
  hiddenBurnProviders: [],
  hiddenQuotaProviders: [],
  sidebarCollapsed: null,
};

function restoreSection(section: SwarmRailSection | { kind: "dashboard" } | undefined) {
  return !section || section.kind === "dashboard" ? DEFAULT_SWARM_TAB_UI_STATE.section : section;
}

const MAX_PERSISTED_SWARMS = 64;

interface SwarmTabStoreState {
  readonly byKey: Readonly<Record<string, SwarmTabUiState>>;
  readonly order: ReadonlyArray<string>;
  readonly patchSwarmUiState: (key: string, patch: Partial<SwarmTabUiState>) => void;
  readonly removeThread: (ref: ScopedThreadRef) => void;
  readonly resetSwarmTabStore: () => void;
}

export function selectSwarmTabUiState(
  byKey: Readonly<Record<string, SwarmTabUiState>>,
  key: string,
): SwarmTabUiState {
  return byKey[key] ?? DEFAULT_SWARM_TAB_UI_STATE;
}

export const useSwarmTabStore = create<SwarmTabStoreState>()(
  persist(
    (set) => ({
      byKey: {},
      order: [],
      patchSwarmUiState: (key, patch) =>
        set((state) => {
          const prev = state.byKey[key] ?? DEFAULT_SWARM_TAB_UI_STATE;
          const nextEntry: SwarmTabUiState = { ...prev, ...patch };
          const nextOrder = [key, ...state.order.filter((id) => id !== key)];
          const prunedOrder = nextOrder.slice(0, MAX_PERSISTED_SWARMS);
          const nextMap: Record<string, SwarmTabUiState> = {};
          for (const id of prunedOrder) {
            nextMap[id] = id === key ? nextEntry : state.byKey[id]!;
          }
          return { byKey: nextMap, order: prunedOrder };
        }),
      removeThread: (ref) =>
        set((state) => {
          const key = scopedThreadKey(ref);
          if (!(key in state.byKey)) return state;
          const nextMap = { ...state.byKey };
          delete nextMap[key];
          return {
            byKey: nextMap,
            order: state.order.filter((id) => id !== key),
          };
        }),
      resetSwarmTabStore: () => set({ byKey: {}, order: [] }),
    }),
    {
      name: "blackbird:swarm-tab-state:v1",
      storage: createJSONStorage(() => resolveStorage(globalThis.localStorage)),
      partialize: (state) => ({
        byKey: state.byKey,
        order: state.order,
      }),
      merge: (persisted, current) => {
        const stored = persisted as
          | Partial<Pick<SwarmTabStoreState, "byKey" | "order">>
          | undefined;
        return {
          ...current,
          order: stored?.order ?? current.order,
          byKey: Object.fromEntries(
            Object.entries(stored?.byKey ?? {}).map(([key, entry]) => [
              key,
              { ...DEFAULT_SWARM_TAB_UI_STATE, ...entry, section: restoreSection(entry.section) },
            ]),
          ),
        };
      },
    },
  ),
);
