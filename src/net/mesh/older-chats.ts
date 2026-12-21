import { readdirSync } from 'node:fs';
import path from 'node:path';

const PEER_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** Every peer id with a direct-message log kept in `dir` (~/.beluga/dms/<peer id>.jsonl). */
export function olderChatIds(dir: string): string[] {
  try {
    return readdirSync(path.join(dir, 'dms'))
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => f.slice(0, -'.jsonl'.length))
      .filter((id) => PEER_ID.test(id));
  } catch {
    return [];
  }
}
