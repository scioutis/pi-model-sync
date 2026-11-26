# pi-model-sync (pi extension)

Registers the OpenAI-compatible endpoints in `providers.json` as pi providers
with **cached model discovery**: run **`/model-sync`** to fetch each gateway's
live model list and cache it on disk; pi then serves that cache — so you pick
from whatever models each gateway actually serves, via the built-in **`/model`**
picker, **`Ctrl+P`** cycling, and **`pi --list-models`**.

Works with any OpenAI-compatible endpoint — any gateway URL, local or remote.
No custom UI, no dependencies, and **no network on startup**.

## Install

Install it as a pi package from git or a local path:

```
pi install git:github.com/scioutis/pi-model-sync
pi install ./pi-model-sync
```

Pi loads the extension on startup automatically.

## Configure

Create `~/.pi/agent/providers.json` (one entry per endpoint) — start from
`providers.example.json` in this repo. Override the config location with
`$OPENAI_MODELS_CONFIG` and the cache location with `$OPENAI_MODELS_CACHE`
(both default to the pi agent dir, `$PI_CODING_AGENT_DIR`, default
`~/.pi/agent`).

```jsonc
[
  {
    "name": "my-gateway",                 // shown in /model
    "baseUrl": "https://your-gateway.example.com/v1", // OpenAI root: serves /models + /chat/completions. Any gateway URL — local or remote.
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

- **name** — per-model override → server `name`/`display_name` → model `id`.
- **contextWindow** — per-model override → server `max_input_tokens`/`context_window`/`context_length`/`max_context_length` → `defaults.contextWindow` → `32768`.
- **maxTokens** — per-model override → server `max_output_tokens`/`max_tokens` → `defaults.maxTokens` → `8192`.
- **input** — per-model override → `["text"]`.
- **reasoning** — per-model override → `false`.
- **cost** — per-model override → all zeros.

## Use

1. Point `providers.json` at your gateway(s) and make the API key resolvable
   (env var, literal, or command).
2. Start pi — it reads the on-disk cache, never the network.
3. Run **`/model-sync`** to fetch each gateway's live model list and write it
   to `models-cache.json`. This is the only step that talks to the network.
   Re-running it re-fetches and re-registers live (no `/reload` needed).

### Cache

- File: `models-cache.json` in the pi agent dir. Maps provider name → discovered models.
- An empty/absent cache means a provider shows no models until the first `/model-sync`.
- Per-provider isolation: during `/model-sync` a dead gateway is reported in the
  notification and keeps its last cached list, without blocking the others
  (4s cap each); a provider that was never synced shows none.

## Test the logic (no gateway needed)

```
npm test   # or: node --experimental-strip-types extensions/model-provider-list/selftest.ts
```
