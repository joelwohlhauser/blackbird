import {
  DEFAULT_SWARM_BURN_STOP_PERCENT,
  type ModelSelection,
  type SwarmId,
  SwarmRequestError,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsageLimitSources from "../usage/UsageLimitSources.ts";
import { BoardStore } from "./BoardStore.ts";
import { evaluateQuotas, quotaSummary, routedModel } from "./swarmQuotas.ts";

export class SwarmTurnQuota extends Context.Service<
  SwarmTurnQuota,
  {
    readonly resolve: (
      swarmId: SwarmId,
      selection: ModelSelection,
      isRoot: boolean,
    ) => Effect.Effect<{ readonly model: string; readonly summary: string }, SwarmRequestError>;
  }
>()("t3/swarm/SwarmTurnQuota") {}

const make = Effect.gen(function* () {
  const board = yield* BoardStore;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const sources = yield* UsageLimitSources.UsageLimitSources;
  const settings = yield* ServerSettings.ServerSettingsService;

  return SwarmTurnQuota.of({
    resolve: Effect.fn("SwarmTurnQuota.resolve")(function* (swarmId, selection, isRoot) {
      const [swarm, providers, readings, defaults, now] = yield* Effect.all([
        board.requireSwarm(swarmId),
        registry.getProviders,
        sources.current,
        settings.getSettings.pipe(Effect.orElseSucceed(() => null)),
        Clock.currentTimeMillis,
      ]);
      const { quotas, routes } = evaluateQuotas(
        swarm,
        providers,
        readings,
        defaults?.swarmDefaults?.burnStopPercent ?? DEFAULT_SWARM_BURN_STOP_PERCENT,
        now,
      );
      const id = selection.instanceId;
      const quota = quotas.find((q) => q.providerInstanceId === id);
      const policy = swarm.limits.providerQuotas[id];
      const pause = swarm.pausedProviders[id];
      if (!isRoot && pause?.affectedTaskKeys) {
        return yield* new SwarmRequestError({
          code: "budget_exceeded",
          message: `This subscription is exhausted until ${pause.resetsAt}.`,
        });
      }
      let model = selection.model;
      if (policy?.enabled && policy.burnTarget) {
        if (!quota?.burnActive || quota.state !== "ok") {
          return yield* new SwarmRequestError({
            code: "budget_exceeded",
            message: "Burn is paused or ended. Wait for the next quota update.",
          });
        }
        if (policy.burnTarget.accountKey !== null) {
          const route = routes.get(id);
          const routed = route && routedModel(route, quota.driver, selection);
          if (!routed)
            return yield* new SwarmRequestError({
              code: "provider_blocked",
              message:
                "The burn target cannot serve this model. No other subscription will be used.",
            });
          model = routed;
        }
      } else if (policy?.enabled === false || (!isRoot && !policy)) {
        return yield* new SwarmRequestError({
          code: "provider_blocked",
          message: "This provider is disabled for the swarm.",
        });
      }
      return {
        model,
        summary: `Swarm quotas: ${quotaSummary(quotas, swarm.pausedProviders, now) || "none enabled"}`,
      };
    }),
  });
});

export const layer = Layer.effect(SwarmTurnQuota, make);
