import { Alert } from '../../components/Alert.js';
import { Button } from '../../components/ui.js';
import { useBeluga } from '../../lib/beluga.js';
import { copyText } from '../../lib/copy.js';
import { revealInFinder, runProgram } from '../../lib/files.js';
import { revealLabel } from '../../lib/os-words.js';

/** Surface check (lib/link-check.ts): a program clicked in the chat. Run it, show it in its folder, or copy its path. */
export function SurfaceCheckAlert({ path, close }: { path: string; close: () => void }) {
  const { client } = useBeluga();
  return (
    <Alert
      icon="external"
      tone="caution"
      title="Surface check"
      message={<code>{path}</code>}
      // Return shows it: running is always a deliberate click.
      confirm={{ label: revealLabel(), onClick: () => (close(), void revealInFinder(client, path)) }}
      alternative={{ label: 'Run', onClick: () => (close(), void runProgram(client, path)) }}
      onCancel={close}
    >
      <Button
        size="small"
        variant="quiet"
        icon="copy"
        onClick={() => {
          close();
          void copyText(path).then(() => client.store.dispatch({ type: 'toast', text: 'Copied the path', level: 'success' }));
        }}
      >
        Copy Path
      </Button>
    </Alert>
  );
}
