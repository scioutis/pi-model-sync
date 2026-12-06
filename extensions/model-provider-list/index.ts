/**
 * model-provider-list — pi provider extension.
 *
 * Registers each endpoint in providers.json as an OpenAI-compatible provider.
 * Model lists are cached on disk (models-cache.json) and only refreshed when
 * the user runs /model-sync, so startup stays network-free. The built-in
 * /model picker (and pi --list-models) then exposes the cached catalog.
 *
 * Config: ~/.pi/agent/providers.json (override with $OPENAI_MODELS_CONFIG).
 * Cache:  ~/.pi/agent/models-cache.json (override with $OPENAI_MODELS_CACHE).
 * Docs:   README.md in this directory.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  fetchModels,
  loadProviders,
  loadCache,
  saveCache,
  type ProviderConfig,
  type MappedModel,
} from "./lib.ts";

export default async function (pi: ExtensionAPI) {
  const providers = loadProviders();
  if (providers.length === 0) return;

  const cache = loadCache();

  // Build a full provider registration. Re-registering a provider after the
  // initial load takes effect immediately (no /reload), so /model-sync can
  // swap in a freshly-fetched catalog live.
  const register = (cfg: ProviderConfig, models: MappedModel[]) =>
    pi.registerProvider(cfg.name, {
      name: cfg.name,
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      api: cfg.api ?? "openai-completions",
      headers: cfg.headers,
      compat: cfg.compat,
      // Pi drops provider-level compat for extension-registered providers and
      // rebuilds each model from its definition, so stamp compat per model too.
      models: cfg.compat ? models.map((m) => ({ ...m, compat: cfg.compat })) : models,
    });

  // Startup: serve the cached catalog (no network). Empty until the first
  // /model-sync has populated it.
  for (const cfg of providers) register(cfg, cache[cfg.name] ?? []);

  pi.registerCommand("model-sync", {
    description: "Fetch live models from every registered provider and update the cache",
    handler: async (_args, ctx: ExtensionContext) => {
      const report: string[] = [];
      // Per-provider isolation: one dead gateway must not block the rest.
      const settled = await Promise.allSettled(providers.map((p) => fetchModels(p, ctx.signal)));
      providers.forEach((cfg, i) => {
        const r = settled[i];
        if (r.status === "fulfilled") {
          cache[cfg.name] = r.value;
          register(cfg, r.value);
          report.push(`${cfg.name}:${r.value.length}`);
        } else {
          const err = r.reason instanceof Error ? r.reason.message : String(r.reason);
          report.push(`${cfg.name} FAILED ${err} (kept ${(cache[cfg.name] ?? []).length} cached)`);
        }
      });
      // Prune entries for providers no longer configured so the cache can't rot.
      const configured = new Set(providers.map((p) => p.name));
      for (const name of Object.keys(cache)) if (!configured.has(name)) delete cache[name];
      saveCache(cache);
      ctx.ui.notify(`model-sync — ${report.join(", ")}`, "info");
    },
  });
}
