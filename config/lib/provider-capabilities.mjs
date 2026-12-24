// Provider capabilities: resolves context window, prefix caching, and reasoning support
// from explicit model metadata, opencode.json, ladders.json (mtime-cached), and known 1M families.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_CONFIG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const PREFIX_CACHE_PROVIDERS = new Set([
  "omniroute",
  "openai",
  "opencode",
  "opencode-go",
  "openrouter",
  "anthropic",
  "google",
  "google-ai-plan",
]);

const KNOWN_1M_ID = /(?:^|\/)(?:omni-(?!image\b)[\w.-]+|gemini-[\w.-]+|nemotron-3\.5-[\w.-]+)/i;

const KNOWN_NON_REASONING_ID = /(?:^|\/)(?:omni-image|gpt-4o(?:-mini)?|gpt-4-turbo|gpt-3\.5|llama-3(?:\.\d+)?-\d+b-instruct|qwen2\.5-coder|lfm-\d)/i;
const KNOWN_REASONING_ID = /(?:^|\/)(?:claude-(?:opus|sonnet|fable)|.*thinking.*|gpt-[56][\w.-]*|o[134](?:-[\w.-]+)?|gemini-(?:2\.5|[34])[\w.-]*|deepseek-(?:r\d|v[34])[\w.-]*|nemotron-3[\w.-]*|kimi-k\d[\w.-]*|qwen3[\w.-]*|glm-(?:4\.7|5)[\w.-]*|mimo-v2[\w.-]*|muse-ember[\w.-]*|flint[\w.-]*|step-5[\w.-]*|omni-(?:code|review|explore|quick)|auto\/best-(?:reasoning|coding))/i;

const fileCache = new Map();

function readJsonCached(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const hit = fileCache.get(filePath);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.data;
    const data = JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
    if (fileCache.size > 64) fileCache.delete(fileCache.keys().next().value);
    fileCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, data });
    return data;
  } catch {
    return null;
  }
}

function readOpencodeConfig(dir) {
  const primary = path.join(dir, "opencode.json");
  const data = readJsonCached(primary);
  if (data) return data;
  return readJsonCached(path.join(dir, "opencode.json.template"));
}

function parseModelRef(model) {
  if (!model) return { provider: null, id: null, obj: null };
  if (typeof model === "string") {
    const clean = model.split("#")[0].trim();
    const slash = clean.indexOf("/");
    if (slash < 0) return { provider: null, id: clean || null, obj: null };
    return { provider: clean.slice(0, slash) || null, id: clean.slice(slash + 1) || null, obj: null };
  }
  if (typeof model === "object") {
    const provider = typeof model.providerID === "string" && model.providerID ? model.providerID : null;
    const rawId = model.id ?? model.modelID ?? model.model ?? null;
    const id = typeof rawId === "string" ? rawId.split("#")[0].trim() || null : null;
    return { provider, id, obj: model };
  }
  return { provider: null, id: null, obj: null };
}

const validLimit = (n) => Number.isSafeInteger(n) && n > 0 ? n : null;

export function providerCapabilities(model, configDir) {
  const dir = configDir || process.env.OPENCODE_CONFIG_DIR || DEFAULT_CONFIG_DIR;
  const { provider, id, obj } = parseModelRef(model);

  const opencodeCfg = id ? readOpencodeConfig(dir) : null;
  const declaredModel = provider && id ? opencodeCfg?.providers?.[provider]?.models?.[id] : null;
  const ladders = id ? readJsonCached(path.join(dir, "ladders.json")) : null;
  const fullKey = provider && id ? `${provider}/${id}` : id;
  const ladderMeta = fullKey ? (ladders?.meta?.[fullKey] ?? (id ? ladders?.meta?.[id] : null)) : null;

  let contextWindow = validLimit(obj?.limit?.context);
  if (!contextWindow && id) {
    contextWindow =
      validLimit(declaredModel?.limit?.context) ??
      validLimit(ladderMeta?.context) ??
      (KNOWN_1M_ID.test(id) ? 1_000_000 : null);
  }

  let caching = null;
  if (typeof obj?.capabilities?.promptCaching === "boolean") {
    caching = obj.capabilities.promptCaching;
  } else if (typeof declaredModel?.capabilities?.promptCaching === "boolean") {
    caching = declaredModel.capabilities.promptCaching;
  } else if (provider && PREFIX_CACHE_PROVIDERS.has(provider)) {
    caching = true;
  }

  let supportsReasoning = false;
  if (typeof obj?.capabilities?.reasoning === "boolean") {
    supportsReasoning = obj.capabilities.reasoning;
  } else if (typeof declaredModel?.capabilities?.reasoning === "boolean") {
    supportsReasoning = declaredModel.capabilities.reasoning;
  } else if (typeof declaredModel?.reasoning === "boolean") {
    supportsReasoning = declaredModel.reasoning;
  } else if (typeof ladderMeta?.reasoning === "boolean") {
    supportsReasoning = ladderMeta.reasoning;
  } else if (id && !KNOWN_NON_REASONING_ID.test(id) && KNOWN_REASONING_ID.test(fullKey || id)) {
    supportsReasoning = true;
  }

  return {
    provider,
    contextWindow,
    caching,
    supportsReasoning,
  };
}

export function _clearCapabilitiesCache() {
  fileCache.clear();
}
