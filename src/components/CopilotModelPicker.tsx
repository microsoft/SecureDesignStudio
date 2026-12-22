import { useAiProvider } from "../aiProvider";

// Resolves the GitHub Copilot model choice shared by the AI Assistant tabs.
export function useCopilotModel(choice: string) {
  const aiProvider = useAiProvider();
  const active = __PS_LOCAL_AI__ && aiProvider.provider === "githubcopilot";
  const models = aiProvider.capabilities?.providers.find(item => item.id === "githubcopilot")?.models;
  const unavailable = active && choice !== "" && !models?.some(model => model.id === choice);
  return { active, models, unavailable, modelId: active && choice && !unavailable ? choice : undefined };
}

export function CopilotModelPicker({ id, label, value, onChange, disabled = false }: {
  id: string; label: string; value: string; onChange: (value: string) => void; disabled?: boolean;
}) {
  const aiProvider = useAiProvider();
  const { active, models, unavailable } = useCopilotModel(value);
  if (!active) return null;
  return <div className="ps-assistant-model">
    <label htmlFor={id}>{label}</label>
    <select id={id} value={value} aria-describedby={`${id}-notice`}
      disabled={disabled || !aiProvider.ready || aiProvider.pending > 0}
      onChange={event => onChange(event.target.value)}>
      <option value="">GitHub Copilot default</option>
      {unavailable && <option value={value} disabled>Selected model unavailable</option>}
      {models?.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
    </select>
    <small id={`${id}-notice`} role="status">
      {unavailable ? "Refresh providers or choose another model to continue."
        : !models?.length ? "No specific models available. Use Refresh providers to retry."
        : "Uses your GitHub Copilot allowance. Usage varies by model."}
    </small>
  </div>;
}
