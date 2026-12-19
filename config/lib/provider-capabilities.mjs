// Provider name alone establishes neither billing, authentication nor context size.
export function providerCapabilities(model) {
  const limit = model?.limit?.context;
  return {
    provider: model?.providerID ?? null,
    contextWindow: Number.isSafeInteger(limit) && limit > 0 ? limit : null,
    caching: typeof model?.capabilities?.promptCaching === "boolean" ? model.capabilities.promptCaching : null,
  };
}
