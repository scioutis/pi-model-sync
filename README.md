# pi-model-provider-list (pi extension)

Registers the OpenAI-compatible endpoints in `providers.json` as pi providers
with **cached model discovery**: run **`/model-sync`** to fetch each gateway's
live model list and cache it on disk; pi then serves that cache — so you pick
from whatever models each gateway actually serves, via the built-in **`/model`**
picker, **`Ctrl+P`** cycling, and **`pi --list-models`**.

No custom UI, no dependencies, and **no network on startup**. Two code files:
`index.ts` (pi glue) + `lib.ts` (pure logic).

## Configure

Edit `~/.pi/agent/providers.json` (one entry per endpoint). Override the
location with `$OPENAI_MODELS_CONFIG`.

The file lives in the pi agent dir (`$PI_CODING_AGENT_DIR`, default
`~/.pi/agent`), not in this repo — copy `providers.example.json` from here to
`~/.pi/agent/providers.json` to get started. The `models-cache.json` runtime
cache is written to the agent dir too.

```jsonc
[
  {
    "name": "my-gateway",                 // shown in /model
    "baseUrl": "http://localhost:4000/v1", // OpenAI root: serves /models + /chat/completions
    "apiKey": "$MY_GATEWAY_KEY",          // literal, $ENV/${ENV}, or !command. Dummy (e.g. "ollama") for no-auth servers.
    "api": "openai-completions",          // optional. default "openai-completions"; use "openai-responses" for a Responses API
    "headers": { "X-Extra": "..." },       // optional extra request headers
    "defaults": { "contextWindow": 32768, "maxTokens": 8192 }, // optional, per-provider fallbacks
    "models": {                            // optional per-model overrides, keyed by model id
      "a-vision-model": { "input": ["text", "image"] },
      "a-big-model":    { "contextWindow": 131072, "maxTokens": 16384, "reasoning": true }
    }
  }
]
```

### Per-model values, in priority order

- **name** — server `name` → override → model `id`.
- **contextWindow** — per-model override → server `context_window`/`context_length`/`max_context_length` → `defaults.contextWindow` → `32768`.
- **maxTokens** — per-model override → server `max_tokens` → `defaults.maxTokens` → `8192`.
- **input** — per-model override → `["text"]`.
- **reasoning** — per-model override → `false`.
- **cost** — per-model override → all zeros.

## Use

1. Point `providers.json` at your gateway(s) and make the API key resolvable
   (env var, literal, or command).
2. Start pi (auto-discovers the extension).
3. Run **`/model-sync`** to fetch each gateway's live model list and write it
   to `models-cache.json`. This is the only step that talks to the network.
4. `/model` → pick a model. `Ctrl+S` saves it as your default; `Ctrl+P` cycles.
   The list is the cached snapshot — re-run `/model-sync` after a gateway gains
   or loses models.

### Cache

- File: `models-cache.json` in the pi agent dir (override with
  `$OPENAI_MODELS_CACHE`). Maps provider name → discovered models.
- Startup reads the cache (no network). An empty/absent cache means a provider
  shows no models until the first `/model-sync`.
- A provider whose fetch fails during `/model-sync` keeps its last cached list;
  a provider that was never synced shows none.

## Test the logic (no gateway needed)

```
node --experimental-strip-types selftest.ts
```

## Notes

- **`/model-sync`** is the only network step; startup and the `/model` picker
  read the on-disk cache. Re-running `/model-sync` re-fetches and re-registers
  live (no `/reload` needed).
- Per-provider isolation: during `/model-sync` a dead gateway is reported in the
  notification and keeps its last cache, without blocking the others (4s cap each).
- Vision / reasoning are not auto-detected from model ids — add a `models`
  override for those (see config above).
