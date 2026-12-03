import type { ProviderInstanceId, SwarmModelBucketEntry, SwarmModelTier } from "@t3tools/contracts";

export interface ProviderBucketHint {
  readonly configured: boolean;
  readonly entries: ReadonlyArray<SwarmModelBucketEntry>;
  readonly primary: ReadonlyArray<string>;
  readonly rare: ReadonlyArray<string>;
  readonly specialized: ReadonlyArray<string>;
  readonly summary: string | null;
}

const DEFAULT_TIER_LABELS: Record<SwarmModelTier, string> = {
  primary: "Primary",
  rare: "Rare",
  specialized: "Specialized",
};

export function summarizeProviderModelBuckets(
  buckets: ReadonlyArray<SwarmModelBucketEntry> | undefined,
  instanceId: ProviderInstanceId | string,
  tierLabels: Readonly<Record<SwarmModelTier, string>> = DEFAULT_TIER_LABELS,
): ProviderBucketHint {
  const entries = (buckets ?? []).filter((entry) => entry.instanceId === instanceId);
  if (entries.length === 0) {
    return {
      configured: false,
      entries: [],
      primary: [],
      rare: [],
      specialized: [],
      summary: null,
    };
  }

  const primary = entries.filter((e) => e.tier === "primary").map((e) => e.model);
  const rare = entries.filter((e) => e.tier === "rare").map((e) => e.model);
  const specialized = entries.filter((e) => e.tier === "specialized").map((e) => e.model);

  const parts: Array<string> = [];
  if (primary.length > 0) parts.push(`${tierLabels.primary}: ${primary.join(", ")}`);
  if (rare.length > 0) parts.push(`${tierLabels.rare}: ${rare.join(", ")}`);
  if (specialized.length > 0) parts.push(`${tierLabels.specialized}: ${specialized.join(", ")}`);

  return {
    configured: true,
    entries,
    primary,
    rare,
    specialized,
    summary: parts.length > 0 ? parts.join(" · ") : null,
  };
}
