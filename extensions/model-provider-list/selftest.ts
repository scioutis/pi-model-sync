/**
 * model-provider-list self-check. Runs the pure mapping/parsing/fetch logic against
 * mocks — no live gateway needed.
 *
 *   node --experimental-strip-types selftest.ts
 * (or: npx tsx selftest.ts)
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fetchModels,
  loadProviders,
  loadCache,
  mapModel,
  parseModelsBody,
  resolveKey,
  saveCache,
  type ProviderConfig,
} from "./lib.ts";

// --- resolveKey: pi models.json key syntax -----------------------------
process.env.OPENAI_MODELS_TEST_KEY = "sekrit";
assert.equal(resolveKey("$OPENAI_MODELS_TEST_KEY"), "sekrit");
assert.equal(resolveKey("${OPENAI_MODELS_TEST_KEY}"), "sekrit");
assert.equal(resolveKey("literal-key"), "literal-key");
assert.equal(resolveKey("a$$b"), "a$b");
assert.equal(resolveKey("$!bang"), "!bang");
assert.equal(resolveKey(undefined), undefined);
// --- resolveKey: !command branch --------------------------------------
assert.equal(resolveKey("!echo hello"), "hello"); // command stdout becomes the key
let cmdThrew = false;
try { resolveKey("!exit 3"); } catch { cmdThrew = true; }
assert.ok(cmdThrew, "! command with a non-zero exit should reject");

// --- mapModel: precedence server > override > provider default > constant --
const cfg: ProviderConfig = {
  name: "gw",
  baseUrl: "http://x/v1",
  defaults: { contextWindow: 1000, maxTokens: 100 },
  models: {
    vision: { input: ["text", "image"] },
    big: { contextWindow: 9999 },
  },
};
const plain = mapModel(cfg, { id: "a" });
assert.equal(plain.contextWindow, 1000); // provider default
assert.equal(plain.maxTokens, 100);
assert.equal(plain.reasoning, false);
assert.deepEqual(plain.input, ["text"]);
assert.deepEqual(plain.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
assert.equal(plain.name, "a");
assert.equal(mapModel(cfg, { id: "a", name: "Nice" }).name, "Nice"); // server name wins
assert.equal(mapModel(cfg, { id: "a", context_window: 4242 }).contextWindow, 4242); // server wins over default
assert.deepEqual(mapModel(cfg, { id: "vision" }).input, ["text", "image"]); // override
assert.equal(mapModel(cfg, { id: "big" }).contextWindow, 9999); // override
assert.equal(
  mapModel(cfg, { id: "a", context_length: 11, max_context_length: 22, max_tokens: 5 }).contextWindow,
  11,
); // context_length honored
assert.equal(mapModel(cfg, { id: "a", max_tokens: 777 }).maxTokens, 777); // server max_tokens
// OpenAI-style limit fields (mammouth serves max_input_tokens/max_output_tokens)
const oaLimits = mapModel(cfg, { id: "a", max_input_tokens: 555000, max_output_tokens: 66000 });
assert.equal(oaLimits.contextWindow, 555000);
assert.equal(oaLimits.maxTokens, 66000);
// an override still beats the server's max_input_tokens
assert.equal(
  mapModel({ ...cfg, models: { a: { contextWindow: 1 } } }, { id: "a", max_input_tokens: 999 }).contextWindow,
  1,
);
// thinkingLevelMap passthrough (ds4)
const tlm = { off: null, low: "low" };
assert.deepEqual(
  mapModel({ ...cfg, models: { a: { thinkingLevelMap: tlm } } }, { id: "a" }).thinkingLevelMap,
  tlm,
);
assert.equal(mapModel(cfg, { id: "a" }).thinkingLevelMap, undefined); // absent by default

// --- parseModelsBody: OpenAI list shape + filtering -------------------
const body = {
  object: "list",
  data: [
    { id: "m1", name: "M1", context_window: 8192 },
    { id: "m2", max_context_length: 4096, max_tokens: 512 },
    { bad: true },
    null,
  ],
};
const parsed = parseModelsBody(body, cfg);
assert.equal(parsed.length, 2); // bad + null dropped
assert.equal(parsed[0].name, "M1");
assert.equal(parsed[0].contextWindow, 8192);
assert.equal(parsed[1].contextWindow, 4096);
assert.equal(parsed[1].maxTokens, 512);
assert.deepEqual(parseModelsBody({ no: "data" }, cfg), []);
assert.deepEqual(parseModelsBody(null, cfg), []);
// excludeModes drops matching /v1/models modes, keeps the rest
const modeBody = {
  data: [
    { id: "chat", mode: "chat", max_input_tokens: 1000 },
    { id: "img", mode: "image_generation" },
    { id: "emb", mode: "embedding" },
    { id: "nomode" },
  ],
};
assert.deepEqual(
  parseModelsBody(modeBody, { ...cfg, excludeModes: ["image_generation", "embedding"] }).map((m) => m.id),
  ["chat", "nomode"],
);
assert.equal(parseModelsBody(modeBody, cfg).length, 4); // no filter -> all

// --- loadProviders: bare array / {providers:[]} / bad entries ---------
const tmp = join(tmpdir(), `openai-models-selftest-${process.pid}.json`);
process.env.OPENAI_MODELS_CONFIG = tmp;
writeFileSync(
  tmp,
  JSON.stringify([
    { name: "ok", baseUrl: "http://a/v1" },
    { name: "no-url" },
    { baseUrl: "http://b/v1" },
  ]),
);
assert.equal(loadProviders().length, 1);
assert.equal(loadProviders()[0].name, "ok");
writeFileSync(tmp, JSON.stringify({ providers: [{ name: "p", baseUrl: "http://c/v1" }] }));
assert.equal(loadProviders()[0].name, "p");
writeFileSync(tmp, JSON.stringify("not json"));
assert.deepEqual(loadProviders(), []);
// compat passthrough is preserved through the loader
writeFileSync(tmp, JSON.stringify([{ name: "c", baseUrl: "http://x", compat: { thinkingFormat: "deepseek" } }]));
assert.deepEqual(loadProviders()[0].compat, { thinkingFormat: "deepseek" });
delete process.env.OPENAI_MODELS_CONFIG;

// --- cache: save/load round-trip, missing/corrupt -> {} ---------------
const cacheTmp = join(tmpdir(), `openai-models-cache-selftest-${process.pid}.json`);
process.env.OPENAI_MODELS_CACHE = cacheTmp;
saveCache({
  gw: [
    { id: "a", name: "A", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100, maxTokens: 10 },
  ],
});
const cached = loadCache();
assert.equal(cached.gw.length, 1);
assert.equal(cached.gw[0].id, "a");
assert.equal(cached.gw[0].contextWindow, 100);
assert.deepEqual(cached.gw[0].cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
// missing cache file -> {}
process.env.OPENAI_MODELS_CACHE = join(tmpdir(), `openai-models-cache-missing-${process.pid}.json`);
assert.deepEqual(loadCache(), {});
// corrupt cache file -> {}
writeFileSync(process.env.OPENAI_MODELS_CACHE as string, "not json");
assert.deepEqual(loadCache(), {});
delete process.env.OPENAI_MODELS_CACHE;

// --- fetchModels: success, non-2xx, and caller-cancel -----------------
(async () => {
  // success + URL building + trailing-slash normalization
  const live = await fetchModels(
    { name: "gw", baseUrl: "http://x/v1/" },
    undefined,
    (async (url: string) => {
      assert.ok(String(url).endsWith("/v1/models"), `unexpected url: ${url}`);
      return new Response(
        JSON.stringify({ data: [{ id: "live", context_window: 2048 }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch,
  );
  assert.equal(live.length, 1);
  assert.equal(live[0].id, "live");
  assert.equal(live[0].contextWindow, 2048);

  // non-2xx rejects with an HTTP error (not a timeout/abort)
  let rejected = false;
  try {
    await fetchModels(
      { name: "gw", baseUrl: "http://x/v1" },
      undefined,
      (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch,
    );
  } catch (e) {
    rejected = true;
    assert.match(String(e.message), /HTTP 500/);
  }
  assert.ok(rejected, "expected non-2xx to reject");

  // caller-cancel: a pre-aborted signal rejects as an abort, not a timeout
  const ac = new AbortController();
  ac.abort();
  let cancelled = false;
  try {
    await fetchModels(
      { name: "gw", baseUrl: "http://x/v1" },
      ac.signal,
      (async (_url: string, init?: { signal?: AbortSignal }) => {
        if (init?.signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch,
    );
  } catch (e) {
    cancelled = true;
    const m = String(e.message);
    assert.match(m, /abort/i);
    assert.ok(!/timed out/i.test(m), "cancel should not report as a timeout");
  }
  assert.ok(cancelled, "expected pre-aborted signal to reject");

  // timeout: a fetch that hangs -> the deadline fires and reports a timeout
  let hitTimeout = false;
  try {
    await fetchModels(
      { name: "gw", baseUrl: "http://x/v1" },
      undefined,
      (async (_url: string, init?: { signal?: AbortSignal }) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("The operation was aborted.", "AbortError")));
        });
      }) as unknown as typeof fetch,
      20, // short timeout so the test stays fast
    );
  } catch (e) {
    hitTimeout = /timed out after 20ms/.test(String(e.message));
  }
  assert.ok(hitTimeout, "a hanging fetch must time out");

  console.log("model-provider-list selftest: all assertions passed");
})().catch((e) => {
  console.error("SELFTEST FAILED:", e);
  process.exit(1);
});
