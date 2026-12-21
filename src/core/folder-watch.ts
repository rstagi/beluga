import { watch } from 'node:fs';

/** Beluga's and the version control's own folders: they change as a status is read, so a change there is never the user's edit. */
const OWN = /^(\.plastic|\.beluga|\.git)([\\/]|$)/;

/**
 * Tell when files under `dir` change (a hand edit in a task's folder), once per burst: `onChange`
 * runs `quietMs` after the last change. Nothing runs while nothing changes. → stop watching.
 * A folder that can't be watched (gone, or a disk that has no change events) is left alone.
 */
export function watchFolder(dir: string, onChange: () => void, quietMs = 1000): () => void {
  let timer: NodeJS.Timeout | undefined;
  try {
    const watcher = watch(dir, { recursive: true, persistent: false }, (_event, file) => {
      if (file && OWN.test(String(file))) return;
      clearTimeout(timer);
      timer = setTimeout(onChange, quietMs);
      timer.unref();
    });
    watcher.on('error', () => undefined);
    return () => {
      clearTimeout(timer);
      watcher.close();
    };
  } catch {
    return () => undefined;
  }
}
