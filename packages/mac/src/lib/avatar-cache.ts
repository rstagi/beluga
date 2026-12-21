/**
 * Profile pictures' bytes by checksum, shared by every avatar in this window (BLG-1469). One
 * place holds each picture, and every view that shows it hears when it arrives: a chip drawn
 * before the picture came (the sidebar's You, the Usage pass) changes with the rest, at once.
 * A load that fails (the daemon was reconnecting, the bytes weren't there yet) is tried again
 * after a short wait, so one bad moment never leaves the letter up for good.
 */

/** Gets a picture's bytes: → { mime, b64 }, or undefined when it isn't there. */
export type FetchAvatar = (sha: string) => Promise<{ readonly mime: string; readonly b64: string } | undefined>;

export interface AvatarCache {
  /** The picture as a data URL, if it's here. */
  readonly get: (sha: string) => string | undefined;
  /** Start loading it (once at a time); → the data URL, or undefined while it can't come. */
  readonly load: (sha: string) => Promise<string | undefined>;
  /** Hear when any picture arrives. → stop hearing. */
  readonly subscribe: (listener: () => void) => () => void;
}

export interface AvatarCacheOptions {
  /** Waits before each retry of a failed load (the last one repeats). */
  readonly retryMs?: readonly number[];
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
}

const RETRY_MS = [1_000, 3_000, 10_000, 30_000];

export function createAvatarCache(fetch: FetchAvatar, opts: AvatarCacheOptions = {}): AvatarCache {
  const retryMs = opts.retryMs ?? RETRY_MS;
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const urls = new Map<string, string>();
  const loading = new Map<string, Promise<string | undefined>>();
  const failures = new Map<string, number>();
  const retrying = new Set<string>();
  const listeners = new Set<() => void>();

  const tell = (): void => {
    for (const l of [...listeners]) l();
  };

  const retryLater = (sha: string): void => {
    if (retrying.has(sha) || listeners.size === 0) return;
    const n = failures.get(sha) ?? 0;
    retrying.add(sha);
    setTimer(() => {
      retrying.delete(sha);
      // Only while someone still shows avatars: a closed window stops asking.
      if (!urls.has(sha) && listeners.size > 0) void load(sha);
    }, retryMs[Math.min(n - 1, retryMs.length - 1)] ?? 30_000);
  };

  const load = (sha: string): Promise<string | undefined> => {
    const have = urls.get(sha);
    if (have) return Promise.resolve(have);
    const going = loading.get(sha);
    if (going) return going;
    const next = fetch(sha)
      .then(
        (p) => (p ? `data:${p.mime};base64,${p.b64}` : undefined),
        () => undefined,
      )
      .then((data) => {
        loading.delete(sha);
        if (data) {
          urls.set(sha, data);
          failures.delete(sha);
          tell();
        } else {
          failures.set(sha, (failures.get(sha) ?? 0) + 1);
          retryLater(sha);
        }
        return data;
      });
    loading.set(sha, next);
    return next;
  };

  return {
    get: (sha) => urls.get(sha),
    load,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
