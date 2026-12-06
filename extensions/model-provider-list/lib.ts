/**
 * model-provider-list — pi provider extension (pure logic, no pi imports).
 *
 * Reads a config of OpenAI-compatible endpoints, fetches each one's live
 * /v1/models list, and maps it into pi model definitions. Kept free of any
 * pi imports so selftest.ts can exercise it with plain node.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { join } from "node:path";
import { homedir } from "node:os";

export type ModelInput = "text" | "image";

export interface ModelCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ModelOverride {
  name?: string;
  reasoning?: boolean;
  input?: ModelInput[];
  contextWindow?: number;
  maxTokens?: number;
  cost?: ModelCost;
  /** Passthrough for pi's per-model thinking-level mapping. */
  thinkingLevelMap?: Record<string, unknown>;
}

export interface ProviderDefaults {
  contextWindow?: number;
  maxTokens?: number;
}

export interface ProviderConfig {
  name: string;
  baseUrl: string;
  apiKey?: string;
  api?: string;
  headers?: Record<string, string>;
  /** Passthrough for pi's OpenAI-compat flags (e.g. thinkingFormat). */
  compat?: Record<string, unknown>;
  /** Drop discovered models whose /v1/models `mode` is in this list. */
  excludeModes?: string[];
  defaults?: ProviderDefaults;
  models?: Record<string, ModelOverride>;
}

/** A pi chat model definition (the shape pi.registerProvider expects). */
export interface MappedModel {
  id: string;
  name: string;
  reasoning: boolean;
  input: ModelInput[];
  cost: ModelCost;
  contextWindow: number;
  maxTokens: number;
  thinkingLevelMap?: Record<string, unknown>;
  /** Pi compat flags. Pi ignores provider-level compat from extensions and
   *  rebuilds models from definitions, so compat must ride on each model. */
  compat?: Record<string, unknown>;
}

/** What an OpenAI-compatible /v1/models entry may carry. */
interface RawModel {
  id: string;
  name?: string;
  display_name?: string;
  mode?: string;
  // OpenAI-style limits
  max_input_tokens?: number;
  max_output_tokens?: number;
  // Ollama/other styles
  context_window?: number;
  context_length?: number;
  max_context_length?: number;
  max_tokens?: number;
}

export const DEFAULT_CONTEXT_WINDOW = 32768;
export const DEFAULT_MAX_TOKENS = 8192;
export const REFRESH_TIMEOUT_MS = 4000;

/** The pi agent directory ($PI_CODING_AGENT_DIR, else ~/.pi/agent). */
export function agentDir(): string {
  return process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

/** Location of providers.json: $OPENAI_MODELS_CONFIG, else the pi agent dir. */
export function configPath(): string {
  return process.env.OPENAI_MODELS_CONFIG || join(agentDir(), "providers.json");
}

/** Location of the model cache: $OPENAI_MODELS_CACHE, else the pi agent dir. */
export function cachePath(): string {
  return process.env.OPENAI_MODELS_CACHE || join(agentDir(), "models-cache.json");
}

/**
 * Resolve a key using pi's models.json syntax: literal, `$ENV`/`${ENV}`,
 * `!command` (trimmed stdout), with `$$` -> `$` and `$!` -> `!`.
 */
export function resolveKey(value: string | undefined): string | undefined {
  if (value == null) return value;
  if (value.startsWith("!")) {
    // timeout: a !command that hangs would otherwise freeze the whole pi process
    const out = execSync(value.slice(1), { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: REFRESH_TIMEOUT_MS });
    return out.trim();
  }
  return value
    .replace(/\$\$/g, "\u0000")
    .replace(/\$!/g, "\u0001")
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, n: string) => process.env[n] ?? "")
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_m, n: string) => process.env[n] ?? "")
    .replace(/\u0000/g, "$")
    .replace(/\u0001/g, "!");
}

/** Map one raw /v1/models entry to a pi model definition, applying overrides. */
export function mapModel(cfg: ProviderConfig, raw: RawModel): MappedModel {
  const ov = cfg.models?.[raw.id] ?? {};
  const contextWindow =
    ov.contextWindow ??
    raw.max_input_tokens ??
    raw.context_window ??
    raw.context_length ??
    raw.max_context_length ??
    cfg.defaults?.contextWindow ??
    DEFAULT_CONTEXT_WINDOW;
  const maxTokens =
    ov.maxTokens ??
    raw.max_output_tokens ??
    raw.max_tokens ??
    cfg.defaults?.maxTokens ??
    DEFAULT_MAX_TOKENS;
  const model: MappedModel = {
    id: raw.id,
    name: ov.name ?? raw.name ?? raw.display_name ?? raw.id,
    reasoning: ov.reasoning ?? false,
    input: ov.input ?? ["text"],
    cost: ov.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
    maxTokens,
  };
  if (ov.thinkingLevelMap) model.thinkingLevelMap = ov.thinkingLevelMap;
  return model;
}

/** Parse an OpenAI /v1/models response body into pi model definitions. */
export function parseModelsBody(body: unknown, cfg: ProviderConfig): MappedModel[] {
  const data = (body as { data?: unknown })?.data;
  if (!Array.isArray(data)) return [];
  const excluded = cfg.excludeModes;
  return data
    .filter((m): m is RawModel => !!m && typeof (m as RawModel).id === "string")
    .filter((m) => !excluded || !excluded.includes(m.mode ?? ""))
    .map((m) => mapModel(cfg, m));
}

/**
 * Fetch a provider's live model list. `fetchImpl` is injectable for tests;
 * the default is the global fetch. Aborts on `signal` or a 4s deadline.
 */
export async function fetchModels(
  cfg: ProviderConfig,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = REFRESH_TIMEOUT_MS,
): Promise<MappedModel[]> {
  const url = cfg.baseUrl.replace(/\/+$/, "") + "/models";
  const headers: Record<string, string> = { ...(cfg.headers ?? {}) };
  const key = resolveKey(cfg.apiKey);
  if (key) headers["Authorization"] = `Bearer ${key}`;

  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);
  const onAbort = () => ctrl.abort();
  if (signal?.aborted) ctrl.abort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetchImpl(url, { headers, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
    return parseModelsBody(await res.json(), cfg);
  } catch (e) {
    // Distinguish a real deadline from a caller-initiated cancellation (benign).
    if (timedOut) throw new Error(`timed out after ${timeoutMs}ms`);
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Load and validate providers from the config file. */
export function loadProviders(): ProviderConfig[] {
  const path = configPath();
  if (!existsSync(path)) {
    console.error(`[model-provider-list] config not found: ${path}`);
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    console.error(`[model-provider-list] failed to parse ${path}: ${(e as Error).message}`);
    return [];
  }
  const arr: unknown[] = Array.isArray(parsed)
    ? parsed
    : ((parsed as { providers?: unknown[] })?.providers ?? []);
  return (arr as ProviderConfig[]).filter(
    (p) => p && typeof p.name === "string" && typeof p.baseUrl === "string",
  );
}

/**
 * Load the on-disk model cache ({ [providerName]: MappedModel[] }). Returns
 * {} when the cache is absent or corrupt so a bad file never blocks startup.
 */
export function loadCache(): Record<string, MappedModel[]> {
  const path = cachePath();
  if (!existsSync(path)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, MappedModel[]>)
      : {};
  } catch {
    return {};
  }
}

/** Persist the model cache to disk (pretty-printed). */
export function saveCache(map: Record<string, MappedModel[]>): void {
  writeFileSync(cachePath(), JSON.stringify(map, null, 2) + "\n");
}
