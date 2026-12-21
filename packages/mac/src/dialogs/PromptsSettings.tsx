import { EDITABLE_PROMPTS, type EditablePrompt, type PromptState } from '@beluga/shared/editable-prompts.js';
import { Button } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import { Group, Row } from './settings-controls.js';

/** What a prompt's row says under its name: when it is sent, and whether it is yours. */
function promptDetail(prompt: EditablePrompt, state: PromptState | undefined): string {
  if (!state?.custom) return prompt.detail;
  return state.stale ? `${prompt.detail} Yours, and the built-in text changed since: Edit… shows the new one beside yours.` : `${prompt.detail} Yours.`;
}

/** Settings › Agent › Prompts (BLG-1509): each prompt Beluga sends, editable, with Reset back to the built-in text. */
export function PromptsGroup() {
  const api = useApi();
  const prompts = useApp((st) => st.prompts);
  return (
    <Group title="Prompts">
      {EDITABLE_PROMPTS.map((prompt) => {
        const state = prompts.find((p) => p.id === prompt.id);
        return (
          <Row key={prompt.id} label={prompt.name} detail={promptDetail(prompt, state)}>
            <Button onClick={() => void api.workbench.editPrompt(prompt.id)}>Edit…</Button>
            {state?.custom ? (
              <Button variant="quiet" onClick={() => void api.workbench.resetPrompt(prompt.id)}>
                Reset
              </Button>
            ) : null}
          </Row>
        );
      })}
    </Group>
  );
}
