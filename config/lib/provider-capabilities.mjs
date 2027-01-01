// Provider capabilities: resolves context window, prefix caching, reasoning support,
// adaptive stall timeouts, and self-learned unsupported parameters (mtime-cached).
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

export const PAID_OR_PLAN_PROVIDERS = new Set([
  "google-ai-plan",
  "google",
  "anthropic",
  "claude-agent",
  "openai",
  "opencode-go",
  "github-copilot",
  "vertex",
  "google-vertex",
  "bedrock",
  "amazon-bedrock",
  "azure",
  "xai",
]);

export const PAID_PROVIDER_SUFFIX_RE = /-(?:plan|pro|sub|subscription|copilot|enterprise)$/i;

// Multi-model gateway providers: never record or apply learned unsupported params under
// the bare gateway provider key, or one model's restriction pollutes every unrelated model.
export const GATEWAY_PROVIDERS = new Set(["omniroute", "openrouter", "litellm", "vercel"]);

const KNOWN_1M_ID = /(?:^|\/)(?:omni-(?!image\b)[\w.-]+|gemini-[\w.-]+|nemotron-3\.5-(?!lightning\b)[\w.-]+)/i;
const KNOWN_262K_ID = /(?:^|\/)nemotron-3\.5-lightning[\w.-]*/i;

const KNOWN_TEXT_ONLY_ID = /(?:^|\/)(?:nemotron-3\.5-lightning[\w.-]*|flint(?:-[\w.-]+)?|deepseek-v4[\w.-]*|minimax-m3[\w.-]*|omni-image\b)/i;
const KNOWN_VISION_ID = /(?:-vl\b|vision|gemini-[234]|claude-(?:3|4|sonnet|opus|haiku|fable)|gpt-[456]|(?:^|[/\-_])o[134](?:$|[-._]))/i;

const KNOWN_NON_REASONING_ID = /(?:^|\/)(?:omni-image|gpt-4o(?:-mini)?|gpt-4-turbo|gpt-3\.5|llama-3(?:\.\d+)?-\d+b-instruct|qwen2\.5-coder|lfm-\d)/i;
const KNOWN_REASONING_ID = /(?:^|\/)(?:claude-(?:opus|sonnet|fable|haiku-[4-9][\w.-]*)|.*thinking.*|gpt-[5-9][\w.-]*|o[134](?:-[\w.-]+)?|gemini-(?:2\.5|[3-9])[\w.-]*|deepseek-(?:r\d|v[3-9])[\w.-]*|nemotron-3[\w.-]*|kimi-k\d[\w.-]*|qwen[3-9][\w.-]*|glm-(?:4\.7|[5-9])[\w.-]*|grok-[3-9][\w.-]*|minimax-m[3-9][\w.-]*|subq-savant[\w.-]*|mimo-v2[\w.-]*|muse-ember[\w.-]*|flint[\w.-]*|step-5[\w.-]*|omni-(?:code|review|explore|quick)|auto\/best-(?:reasoning|coding))/i;
const FRONTIER_REASONING_ID = /(?:^|\/)(?:claude-(?:opus|sonnet|fable)|gpt-[5-9](?:\.\d+)?(?:-(?:astra|sol|terra|codex|pro|luna))?|o[134](?:-pro)?$|gemini-[3-9](?:\.\d+)?-(?:pro|carbon|neon|helium|hydrogen|argon|ultra)|omni-(?:code|review)|antigravity\/claude-|agy\/claude-)/i;
const FREE_SUFFIX_ID = /(?:-free|:free)$/i;

export const PROTECTED_WIRE_PARAMS = new Set([
  "model",
  "messages",
  "contents",
  "system",
  "systeminstruction",
  "system_instruction",
  "instructions",
  "prompt",
  "input",
  "tools",
  "stream",
]);

export function isProtectedWireParam(name) {
  return typeof name === "string" && PROTECTED_WIRE_PARAMS.has(name.trim().toLowerCase());
}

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
    fileCache.delete(filePath);
    return null;
  }
}

function readOpencodeConfig(dir) {
  const primary = path.join(dir, "opencode.json");
  const data = readJsonCached(primary);
  if (data) return data;
  return readJsonCached(path.join(dir, "opencode.json.template"));
}

export function parseModelRef(model) {
  if (!model) return { provider: null, id: null, obj: null };
  if (typeof model === "string") {
    const clean = model.split("#")[0].trim();
    const slash = clean.indexOf("/");
    if (slash < 0) return { provider: null, id: clean || null, obj: null };
    return { provider: clean.slice(0, slash) || null, id: clean.slice(slash + 1) || null, obj: null };
  }
  if (typeof model === "object") {
    const provider = typeof model.providerID === "string" && model.providerID
      ? model.providerID
      : (typeof model.provider === "string" && model.provider ? model.provider : null);
    const rawId = model.id ?? model.modelID ?? model.model ?? null;
    const id = typeof rawId === "string" ? rawId.split("#")[0].trim() || null : null;
    return { provider, id, obj: model };
  }
  return { provider: null, id: null, obj: null };
}

const validLimit = (n) => Number.isSafeInteger(n) && n > 0 ? n : null;

function normalizeBaseModelId(ref) {
  if (!ref || typeof ref !== "string") return "";
  const clean = ref.split("#")[0].trim().toLowerCase();
  if (!clean) return "";
  const leaf = clean.includes("/") ? clean.slice(clean.lastIndexOf("/") + 1) : clean;
  return leaf.replace(/(?::free|-free)$/i, "");
}

function explicitVisionFlag(entry) {
  if (!entry || typeof entry !== "object") return null;
  if (entry.type === "image") return false;
  if (typeof entry.capabilities?.vision === "boolean") return entry.capabilities.vision;
  if (Array.isArray(entry.modalities?.input)) {
    return entry.modalities.input.some((m) => String(m).toLowerCase() === "image");
  }
  if (typeof entry.attachment === "boolean") return entry.attachment;
  return null;
}

const ladderMetaIndexCache = new WeakMap();

function getLadderMetaIndex(ladders) {
  const meta = ladders?.meta;
  if (!meta || typeof meta !== "object") return null;
  let idx = ladderMetaIndexCache.get(meta);
  if (idx) return idx;
  const byBase = new Map();
  for (const [k, v] of Object.entries(meta)) {
    if (!v || typeof v !== "object") continue;
    const base = normalizeBaseModelId(k);
    if (!base) continue;
    const prev = byBase.get(base);
    if (!prev) {
      byBase.set(base, v);
    } else if (explicitVisionFlag(prev) !== true && explicitVisionFlag(v) === true) {
      byBase.set(base, { ...prev, ...v });
    }
  }
  idx = { meta, byBase };
  ladderMetaIndexCache.set(meta, idx);
  return idx;
}

function findLadderMeta(ladders, fullKey, id) {
  const idx = getLadderMetaIndex(ladders);
  if (!idx) return null;
  const { meta, byBase } = idx;
  if (fullKey && meta[fullKey]) return meta[fullKey];
  if (id && meta[id]) return meta[id];
  const stripped = fullKey && fullKey.startsWith("omniroute/") ? fullKey.slice("omniroute/".length) : null;
  if (stripped && meta[stripped]) return meta[stripped];
  const base = normalizeBaseModelId(fullKey || id);
  if (base && byBase.has(base)) return byBase.get(base);
  return null;
}

function rankedVisionMatch(dir, fullKey, id) {
  const vf = readJsonCached(path.join(dir, "state", "vision-models.json"));
  if (!vf || typeof vf !== "object") return null;

  const targetKeys = new Set();
  const addTarget = (s) => {
    if (!s || typeof s !== "string") return;
    const clean = s.split("#")[0].trim().toLowerCase();
    if (clean) targetKeys.add(clean);
  };
  addTarget(fullKey);
  addTarget(id);
  if (fullKey && fullKey.startsWith("omniroute/")) addTarget(fullKey.slice("omniroute/".length));
  const targetBase = normalizeBaseModelId(fullKey || id);

  const keyMatches = (rawKey) => {
    if (!rawKey || typeof rawKey !== "string") return false;
    const k = rawKey.split("#")[0].trim().toLowerCase();
    if (!k) return false;
    if (targetKeys.has(k) || targetKeys.has(`omniroute/${k}`)) return true;
    if (k === "auto" || k === "auto/vision" || k === "auto/best-vision") return false;
    const kb = normalizeBaseModelId(k);
    return Boolean(targetBase && kb && kb === targetBase);
  };

  if (Array.isArray(vf)) {
    return vf.some((item) => keyMatches(typeof item === "string" ? item : item?.model || item?.id)) ? true : null;
  }
  if (Array.isArray(vf.ranked)) {
    if (vf.ranked.some((item) => keyMatches(typeof item === "string" ? item : item?.model || item?.id))) return true;
  }
  if (Array.isArray(vf.models)) {
    if (vf.models.some((item) => keyMatches(typeof item === "string" ? item : item?.model || item?.id))) return true;
  } else if (vf.models && typeof vf.models === "object") {
    for (const [k, entry] of Object.entries(vf.models)) {
      if (!keyMatches(k)) continue;
      if (entry === true) return true;
      if (entry && typeof entry === "object") {
        if (Array.isArray(entry.runs)) {
          const bestScore = entry.runs.reduce((mx, r) => Math.max(mx, Number(r?.score) || 0), 0);
          if (bestScore > 0) return true;
          continue;
        }
        if (typeof entry.score === "number") {
          if (entry.score > 0) return true;
          continue;
        }
        if (entry.kind === "vision") return true;
      }
    }
  }
  return null;
}

function matchesEntry(fullKey, rawRef, list) {
  if (!Array.isArray(list)) return false;
  for (const item of list) {
    if (typeof item !== "string" || !item) continue;
    if (item === fullKey || (rawRef && item === rawRef)) return true;
    if (item.endsWith("/*")) {
      const prefix = item.slice(0, -1);
      if (prefix.length > 1 && fullKey.startsWith(prefix)) return true;
    }
  }
  return false;
}

function isListedPaid(fullKey, rawRef, dir, ladders) {
  if (!fullKey) return false;
  const zcfg = readJsonCached(path.join(dir, "zenith-config.json"));
  if (matchesEntry(fullKey, rawRef, zcfg?.excludedModels)) return false;
  if (matchesEntry(fullKey, rawRef, zcfg?.paidModels)) return true;
  if (matchesEntry(fullKey, rawRef, zcfg?.goModels)) return true;
  if (matchesEntry(fullKey, rawRef, zcfg?.nonFreeModels)) return true;
  const paidCats = ladders?.paid?.categories;
  if (paidCats && typeof paidCats === "object") {
    for (const arr of Object.values(paidCats)) {
      if (Array.isArray(arr) && arr.some((item) => typeof item === "string" && item.split("#")[0] === fullKey)) {
        return true;
      }
    }
  }
  return false;
}

export function providerCapabilities(model, configDir) {
  const dir = configDir || process.env.OPENCODE_CONFIG_DIR || DEFAULT_CONFIG_DIR;
  const { provider, id, obj } = parseModelRef(model);
  const rawRef = typeof model === "string" ? model.trim() : null;

  const opencodeCfg = id ? readOpencodeConfig(dir) : null;
  const declaredModel = provider && id ? opencodeCfg?.providers?.[provider]?.models?.[id] : null;
  const ladders = id ? readJsonCached(path.join(dir, "ladders.json")) : null;
  const fullKey = provider && id ? `${provider}/${id}` : id;
  const ladderMeta = fullKey ? findLadderMeta(ladders, fullKey, id) : null;

  let contextWindow = validLimit(obj?.limit?.context);
  if (!contextWindow && id) {
    contextWindow =
      validLimit(declaredModel?.limit?.context) ??
      validLimit(ladderMeta?.context) ??
      (KNOWN_262K_ID.test(fullKey || id) ? 262_144 : null) ??
      (KNOWN_1M_ID.test(id) ? 1_000_000 : null);
  }

  // Vision support resolution priority:
  // (1) Inline model object / opencode.json declared model (attachment, capabilities.vision, modalities.input)
  // (2) ladders.json meta (exact ID or normalized base ID)
  // (3) state/vision-models.json ranked vision models
  // (4) clean regex fallback (excluding known text-only models)
  const objVision = explicitVisionFlag(obj);
  const declaredVision = explicitVisionFlag(declaredModel);
  const ladderVision = explicitVisionFlag(ladderMeta);
  let supportsVision = false;
  if (objVision !== null) {
    supportsVision = objVision;
  } else if (declaredVision !== null) {
    supportsVision = declaredVision;
  } else if (ladderVision !== null) {
    // Guard against stale attachment:false in ladders.json for explicit -vl models when another
    // route or regex clearly identifies them as vision-capable only if not an exact negative override
    // on non-VL models; exact ladderMeta wins otherwise.
    const isExactLadderEntry = Boolean(
      (fullKey && ladders?.meta?.[fullKey]) ||
      (id && ladders?.meta?.[id])
    );
    if (ladderVision === false && !isExactLadderEntry && fullKey && /(?:-vl\b)/i.test(fullKey)) {
      supportsVision = true;
    } else {
      supportsVision = ladderVision;
    }
  } else {
    const rankedVis = fullKey ? rankedVisionMatch(dir, fullKey, id) : null;
    if (rankedVis !== null) {
      supportsVision = rankedVis;
    } else if (fullKey || id) {
      const target = fullKey || id;
      supportsVision = !KNOWN_TEXT_ONLY_ID.test(target) && KNOWN_VISION_ID.test(target);
    }
  }

  let caching = null;
  if (typeof obj?.capabilities?.promptCaching === "boolean") {
    caching = obj.capabilities.promptCaching;
  } else if (typeof declaredModel?.capabilities?.promptCaching === "boolean") {
    caching = declaredModel.capabilities.promptCaching;
  } else if (provider && PREFIX_CACHE_PROVIDERS.has(provider)) {
    caching = true;
  }

  const explicitReasoning =
    typeof obj?.capabilities?.reasoning === "boolean" ? obj.capabilities.reasoning
      : typeof declaredModel?.capabilities?.reasoning === "boolean" ? declaredModel.capabilities.reasoning
      : typeof declaredModel?.reasoning === "boolean" ? declaredModel.reasoning
      : typeof ladderMeta?.reasoning === "boolean" ? ladderMeta.reasoning
      : null;

  const knownNonReasoning = Boolean(id && KNOWN_NON_REASONING_ID.test(id));
  let supportsReasoning = false;
  if (explicitReasoning !== null) {
    supportsReasoning = explicitReasoning;
  } else if (!knownNonReasoning && id) {
    if (KNOWN_REASONING_ID.test(fullKey || id) || provider === "google-ai-plan") {
      supportsReasoning = true;
    }
  }

  const unsupportedFile = readJsonCached(path.join(dir, "state", "unsupported-params.json"));
  const unsupportedSet = new Set();
  const addList = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (typeof item === "string" && item.trim() && !isProtectedWireParam(item)) {
        unsupportedSet.add(item.trim());
      }
    }
  };
  if (unsupportedFile && typeof unsupportedFile === "object") {
    const isGw = Boolean(provider && GATEWAY_PROVIDERS.has(provider.toLowerCase()));
    if (provider && !isGw) addList(unsupportedFile[provider]);
    if (fullKey) addList(unsupportedFile[fullKey]);
    if (id && id !== fullKey) addList(unsupportedFile[id]);
  }
  addList(declaredModel?.unsupportedParams);
  addList(obj?.unsupportedParams);

  const isPaidOrPlan = Boolean(
    (provider && (PAID_OR_PLAN_PROVIDERS.has(provider) || PAID_PROVIDER_SUFFIX_RE.test(provider))) ||
    (provider === "openrouter" && fullKey && !FREE_SUFFIX_ID.test(fullKey)) ||
    isListedPaid(fullKey, rawRef, dir, ladders)
  );
  const isFrontier = Boolean(
    fullKey && !FREE_SUFFIX_ID.test(fullKey) && FRONTIER_REASONING_ID.test(fullKey)
  );

  return {
    provider,
    contextWindow,
    caching,
    supportsVision,
    supportsReasoning,
    explicitlyNonReasoning: explicitReasoning === false || (explicitReasoning === null && knownNonReasoning),
    isPaidOrPlan,
    isFrontier,
    unsupportedParams: [...unsupportedSet],
  };
}

/** Convenience helper: returns true when `model` supports image/vision input. */
export function isVisionModel(model, configDir) {
  if (!model) return false;
  return Boolean(providerCapabilities(model, configDir).supportsVision);
}

/** Adaptive SSE idle-stall budget per model:
 *  - Paid / OAuth-plan / Frontier reasoning models: 360_000 ms (360s)
 *  - Other reasoning models (`supportsReasoning`):  240_000 ms (240s)
 *  - Fast non-reasoning models:                     120_000 ms (120s)
 *  Honors explicit `process.env.OPENCODE_STALL_MS` override when set. */
export function stallMsForModel(model, configDir) {
  const envMs = Number(process.env.OPENCODE_STALL_MS);
  if (Number.isFinite(envMs) && envMs > 0) return envMs;
  if (!model) return 120_000;
  const caps = providerCapabilities(model, configDir);
  if ((caps.isPaidOrPlan && !caps.explicitlyNonReasoning) || (caps.isFrontier && caps.supportsReasoning)) {
    return 360_000;
  }
  if (caps.supportsReasoning) {
    return 240_000;
  }
  return 120_000;
}

const PARAM_STOPWORDS = new Set([
  "model", "messages", "contents", "system", "instructions", "prompt", "tools", "stream",
  "value", "values", "type", "types", "format", "range", "in", "for", "on", "at", "to", "of", "by",
  "is", "are", "was", "were", "be", "not", "the", "a", "an", "and", "or", "with", "from",
  "supplied", "provided", "received", "permitted", "allowed", "supported", "recognized",
  "error", "errors", "message", "detail", "details", "body", "request", "payload", "input", "inputs",
  "field", "fields", "parameter", "parameters", "argument", "arguments", "option", "options", "property",
  "invalid_request_error", "extra_forbidden", "null", "true", "false",
]);

const UNSUPPORTED_PARAM_PATTERNS = [
  /Unknown (?:request )?(?:parameter|field|argument|option|property|name)\s*:?\s*['"`]([\w.-]+)['"`]/gi,
  /Unknown (?:request )?(?:parameter|field|argument|option|property|name)\s*:?\s*([A-Za-z_][\w.-]*)/gi,
  /Unrecognized request argument(?:\s+supplied)?\s*:?\s*['"`]?([A-Za-z_][\w.-]*)['"`]?/gi,
  /"loc"\s*:\s*\[\s*"(?:body|query|request)"\s*,\s*"([A-Za-z_][\w.-]*)"\s*\][\s\S]{0,160}?(?:Extra (?:inputs|fields) (?:are )?not permitted|extra_forbidden)/gi,
  /(?:Extra (?:inputs|fields) (?:are )?not permitted|extra_forbidden)[\s\S]{0,160}?"loc"\s*:\s*\[\s*"(?:body|query|request)"\s*,\s*"([A-Za-z_][\w.-]*)"\s*\]/gi,
  /loc=\(\s*['"](?:body|query|request)['"]\s*,\s*['"]([A-Za-z_][\w.-]*)['"]\s*\)/gi,
  /(?:^|["'\n\r{:\s])([A-Za-z_][\w.-]*)\s*:\s*Extra (?:inputs|fields) (?:are )?not permitted/gi,
  /Extra (?:inputs|fields) (?:are )?not permitted(?:\s*(?::|for|in|\(|\[)\s*|\s+)['"`]?([A-Za-z_][\w.-]*)['"`]?/gi,
  /Additional properties are not allowed\s*\(\s*['"`]([A-Za-z_][\w.-]*)['"`]\s+was unexpected\s*\)/gi,
  /(?:Unsupported|Unexpected|Disallowed|Forbidden|Unrecognized) (?:request )?(?:parameter|field|argument|option|property)\s*:?\s*['"`]?([A-Za-z_][\w.-]*)['"`]?/gi,
  /Invalid (?:request )?(?:parameter|field|argument|option|property)\s*:?\s*['"`]([A-Za-z_][\w.-]*)['"`](?!\s*(?:value|must be|should be|expected))/gi,
  /Invalid (?:request )?(?:parameter|field|argument|option|property)\s*:?\s*([A-Za-z_][\w.-]*)(?!\s*(?:value|for\b|must be|should be|expected))/gi,
  /(?:parameter|field|argument|option|property)\s+['"`]?([A-Za-z_][\w.-]*)['"`]?\s+is (?:not supported|unsupported|invalid|unrecognized|not allowed|unknown)/gi,
  /['"`]?([A-Za-z_][\w.-]*)['"`]?\s+is not (?:a )?(?:supported|valid|recognized|allowed)(?:\s+(?:parameter|field|argument|option|property|for this model))/gi,
  /['"`]([A-Za-z_][\w.-]*)['"`]\s+is not (?:a )?(?:supported|valid|recognized|allowed)/gi,
];

const VALUE_RANGE_ERROR_RE = /\b(?:must be (?:between|greater|less|one of)|out of range)\b/i;

export function extractUnsupportedParams(errText) {
  const text = String(errText || "");
  if (!text) return [];
  const hasExplicitUnknown = /unknown (?:parameter|field|argument|option|property|name)|unrecognized request argument|extra (?:inputs|fields) (?:are )?not permitted|extra_forbidden|additional properties are not allowed|unsupported (?:request )?(?:parameter|field|argument|option|property)|is not (?:a )?(?:supported|recognized|allowed)/i.test(text);
  if (!hasExplicitUnknown && VALUE_RANGE_ERROR_RE.test(text)) return [];

  const found = [];
  const seen = new Set();
  for (const re of UNSUPPORTED_PARAM_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const candidate = String(m[1] || "").replace(/^[.'"`]+|[.'"`]+$/g, "");
      if (!candidate || !/^[A-Za-z_][\w.-]{0,63}$/.test(candidate)) continue;
      if (PARAM_STOPWORDS.has(candidate.toLowerCase()) || isProtectedWireParam(candidate)) continue;
      if (!seen.has(candidate)) {
        seen.add(candidate);
        found.push(candidate);
      }
    }
  }
  return found;
}

export function extractUnsupportedParam(errText) {
  return extractUnsupportedParams(errText)[0] || null;
}

/** Atomically records an unsupported request parameter under both `<providerID>` and
 *  `<providerID>/<modelID>` in `<configDir>/state/unsupported-params.json`. */
export function recordUnsupportedParam(model, param, configDir) {
  const dir = configDir || process.env.OPENCODE_CONFIG_DIR || DEFAULT_CONFIG_DIR;
  const cleanParam = typeof param === "string" ? param.trim() : "";
  const { provider, id } = parseModelRef(model);
  const fullKey = provider && id ? `${provider}/${id}` : (id || provider);
  if (!cleanParam || !/^[A-Za-z_][\w.-]{0,63}$/.test(cleanParam) || isProtectedWireParam(cleanParam) || !fullKey) {
    return { param: null, newlyLearned: false, path: null };
  }

  const statePath = path.join(dir, "state", "unsupported-params.json");
  let data = {};
  try {
    if (fs.existsSync(statePath)) {
      const parsed = JSON.parse(fs.readFileSync(statePath, "utf8").replace(/^\uFEFF/, ""));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, arr] of Object.entries(parsed)) {
          if (!Array.isArray(arr)) continue;
          const cleaned = [];
          for (const item of arr) {
            if (typeof item === "string") {
              const t = item.trim();
              if (t && /^[A-Za-z_][\w.-]{0,63}$/.test(t) && !isProtectedWireParam(t) && !cleaned.includes(t)) {
                cleaned.push(t);
              }
            }
          }
          data[k] = cleaned;
        }
      }
    }
  } catch {
    data = {};
  }

  const isGatewayProvider = Boolean(provider && GATEWAY_PROVIDERS.has(provider.toLowerCase()));
  const prevProviderList = !isGatewayProvider && provider && Array.isArray(data[provider]) ? data[provider] : [];
  const prevModelList = fullKey && Array.isArray(data[fullKey]) ? data[fullKey] : [];
  const alreadyKnownForModel = prevProviderList.includes(cleanParam) || prevModelList.includes(cleanParam);

  const keysToRecord = isGatewayProvider && fullKey && fullKey !== provider
    ? [fullKey]
    : [provider, fullKey];

  let changed = false;
  for (const key of keysToRecord) {
    if (!key) continue;
    const list = Array.isArray(data[key]) ? [...data[key]] : [];
    if (!list.includes(cleanParam)) {
      list.push(cleanParam);
      data[key] = list;
      changed = true;
    }
  }

  if (changed) {
    let tmpPath = "";
    try {
      fs.mkdirSync(path.dirname(statePath), { recursive: true });
      tmpPath = `${statePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const serialized = JSON.stringify(data, null, 2) + "\n";
      fs.writeFileSync(tmpPath, serialized, "utf8");
      fs.renameSync(tmpPath, statePath);
      const stat = fs.statSync(statePath);
      fileCache.set(statePath, { mtimeMs: stat.mtimeMs, size: stat.size, data });
    } catch {
      if (tmpPath) {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
      }
      fileCache.set(statePath, { mtimeMs: -1, size: -1, data });
    }
  } else {
    fileCache.delete(statePath);
  }

  return { param: cleanParam, newlyLearned: !alreadyKnownForModel, path: statePath };
}

export function expandParamAliases(params) {
  const out = new Set();
  if (!Array.isArray(params)) return out;
  for (const raw of params) {
    if (typeof raw !== "string" || !raw) continue;
    out.add(raw);
    const camel = raw.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    const snake = raw.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    out.add(camel);
    out.add(snake);
  }
  return out;
}

export function _clearCapabilitiesCache() {
  fileCache.clear();
}
