import type { ProviderAdapterV2TurnInput } from "@t3tools/provider-core/server/ProviderAdapter";

// These fields travel with the in-memory turn, including native retries, never the saved selection.
export interface ServerTurnInput extends ProviderAdapterV2TurnInput {
  readonly requestModel?: string;
  readonly swarmQuotaSummary?: string;
}

export function reportedModel(input: ServerTurnInput, model: string): string {
  const route = input.requestModel;
  if (!route) return model;
  if (model === route) return input.modelSelection.model;
  const prefix = route.slice(0, route.indexOf("/") + 1);
  return model.startsWith(prefix) ? model.slice(prefix.length) : model;
}
