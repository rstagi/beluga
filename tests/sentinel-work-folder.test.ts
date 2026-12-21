import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BELUGA_FOLDER_REASON, BELUGA_FOLDER_WRITE_REASON, DENY_REASON, decideTool, denyReason } from '../src/agent/policy.js';
import { belugaHome } from '../src/core/home.js';
import { isNeverSent, isSecretPath } from '../src/core/shares.js';

/**
 * The Sentinel chat's agent works in ~/.beluga/sentinel/chat/work (core/sentinel/chat.ts): its
 * scratch drafts there are no credential, and the sentinel's own files beside it stay private.
 */
describe('the Sentinel chat’s work folder', () => {
  const work = (): string => path.join(belugaHome(), 'sentinel', 'chat', 'work');
  const draft = (): string => path.join(work(), '.beluga', 'scratch', 'slack-items', '1797327834.168019.md');

  it('is no secret, and may be sent', () => {
    expect(isSecretPath(draft())).toBe(false);
    expect(isNeverSent(draft())).toBe(false);
    expect(isSecretPath(path.join(work(), 'report.md'))).toBe(false);
  });

  it('keeps credentials in it secret', () => {
    expect(isSecretPath(path.join(work(), '.env'))).toBe(true);
    expect(isSecretPath(path.join(work(), 'id_rsa'))).toBe(true);
  });

  it('leaves the sentinel’s own files beside it private', () => {
    for (const rest of [['sentinel.json'], ['sentinel', 'runs', 'r1', 'run.json'], ['sentinel', 'chat', 'chats', 'c1', 'history.json'], ['sentinel', 'chat', 'chats.json'], ['sentinel', 'metrics', 'm.json'], ['sentinel', 'chat', 'workbench', 'x.md']]) {
      const p = path.join(belugaHome(), ...rest);
      expect(isSecretPath(p), p).toBe(true);
      expect(isNeverSent(p), p).toBe(true);
    }
  });

  it('lets the owner’s own run write its drafts there', () => {
    const ctx = { cwd: work(), roots: [work()], autoEdit: true, scope: 'full' as const, yourRun: true, dotenv: true };
    expect(decideTool('Write', { file_path: draft(), content: '# draft' }, ctx)).toBe('allow');
    expect(decideTool('Read', { file_path: draft() }, ctx)).toBe('allow');
  });
});

/** A write refused only for being in Beluga's own folder says where it is, not "credential file". */
describe('why a write to Beluga’s own folder is refused', () => {
  const ctx = { cwd: '/work/chat', roots: ['/work/chat'], autoEdit: true, scope: 'full' as const, yourRun: true };

  it("says Beluga's own folder for a plain file there", () => {
    const input = { file_path: path.join(belugaHome(), 'proof', 'i_x', 'notes.md'), content: 'x' };
    expect(decideTool('Write', input, ctx)).toBe('deny');
    expect(denyReason('Write', input, ctx)).toBe(BELUGA_FOLDER_WRITE_REASON);
    expect(BELUGA_FOLDER_WRITE_REASON).not.toContain('credential');
    expect(BELUGA_FOLDER_WRITE_REASON).not.toBe(BELUGA_FOLDER_REASON);
  });

  it('still says credential file for a key there, and for Beluga’s identity', () => {
    expect(denyReason('Write', { file_path: path.join(belugaHome(), 'tasks', 'files', 'id_rsa'), content: 'x' }, ctx)).toBe(DENY_REASON);
    expect(denyReason('Write', { file_path: path.join(belugaHome(), 'proof', '.env'), content: 'x' }, ctx)).toBe(DENY_REASON);
  });
});
