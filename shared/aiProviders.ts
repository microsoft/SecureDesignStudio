export const AI_PROVIDER_IDS = ["azure", "claude", "codex", "openai-compatible", "githubcopilot"] as const;
export type AiProviderId = typeof AI_PROVIDER_IDS[number];

// Shown when a GitHub Copilot model cannot return a response schema. The browser
// matches it to offer a one-click retry with a model verified to build designs.
export const COPILOT_STRUCTURED_OUTPUT_HINT = "The model route could not return the required structured output. Choose a different GitHub Copilot model from Model above the AI Assistant tabs, then retry.";
// Copilot models verified to complete the design build, in order of preference.
export const COPILOT_DESIGN_MODEL_IDS = ["gpt-6.2-sol", "gpt-6.2-astra"] as const;

// The local bridge's limit for one request, including readiness checks. Keep in
// sync with REQUEST_TIMEOUT_MS in api/design-assistant/localProviders.ts.
export const LOCAL_AI_REQUEST_TIMEOUT_MS = 240_000;

// Local providers get enough browser time for the bridge to report its own
// timeout. A design may need two sequential requests: planning, then design.
export function aiRequestTimeout(provider: AiProviderId | null | undefined, hostedMs: number, requests = 1): number {
  return provider && provider !== "azure" ? requests * (LOCAL_AI_REQUEST_TIMEOUT_MS + 10_000) : hostedMs;
}

export interface AiAnalysisModel {
  id: string;
  name: string;
}

export interface AiProviderStatus {
  id: AiProviderId;
  label: string;
  available: boolean;
  message: string;
  models?: AiAnalysisModel[];
}

export interface AiProviderCapabilities {
  defaultProvider: AiProviderId;
  providers: AiProviderStatus[];
}

export function isAiProviderId(value: unknown): value is AiProviderId {
  return typeof value === "string" && AI_PROVIDER_IDS.some(id => id === value);
}

export function parseAiProviderCapabilities(value: unknown): AiProviderCapabilities {
  const record = (input: unknown, keys: string[], optional: string[] = []): Record<string, unknown> => {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).some(key => !keys.includes(key) && !optional.includes(key)) ||
        keys.some(key => !Object.prototype.hasOwnProperty.call(input, key))) {
      throw new Error("Invalid AI provider capabilities.");
    }
    return input as Record<string, unknown>;
  };
  const candidate = record(value, ["defaultProvider", "providers"]);
  if (!isAiProviderId(candidate.defaultProvider) || !Array.isArray(candidate.providers) ||
      candidate.providers.length !== AI_PROVIDER_IDS.length) {
    throw new Error("Invalid AI provider capabilities.");
  }
  const seen = new Set<AiProviderId>();
  const providers = candidate.providers.map(value => {
    const provider = record(value, ["id", "label", "available", "message"], ["models"]);
    if (!isAiProviderId(provider.id) || seen.has(provider.id) ||
        typeof provider.available !== "boolean" ||
        typeof provider.label !== "string" || !provider.label.trim() || provider.label.length > 120 ||
        typeof provider.message !== "string" || !provider.message.trim() || provider.message.length > 1000) {
      throw new Error("Invalid AI provider capabilities.");
    }
    seen.add(provider.id);
    const status: AiProviderStatus = { id: provider.id, label: provider.label, available: provider.available, message: provider.message };
    if ("models" in provider) {
      if (provider.id !== "githubcopilot" || !provider.available || !Array.isArray(provider.models)) {
        throw new Error("Invalid AI provider models.");
      }
      const ids = new Set<string>();
      status.models = provider.models.map(value => {
        const model = record(value, ["id", "name"]);
        if (typeof model.id !== "string" || !model.id.trim() || model.id.length > 128 || ids.has(model.id) ||
            typeof model.name !== "string" || !model.name.trim() || model.name.length > 160) {
          throw new Error("Invalid AI provider model.");
        }
        ids.add(model.id);
        return { id: model.id, name: model.name };
      });
    }
    return status;
  });
  return { defaultProvider: candidate.defaultProvider, providers };
}
