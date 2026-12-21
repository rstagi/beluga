import { describe, expect, it } from 'vitest';
import { setupNeeds } from '../src/companion/setup-needs.js';
import { type Live, SettingUp, type SetupDeps } from '../src/machines/setup.js';
import { claudeSignInLink, ghDeviceCode, installWay, notReadyOf, setupLine, setupSteps, type SetupRun } from '../src/machines/setup-model.js';
import { SetupWatch } from '../src/machines/setup-watch.js';

// What the tools print with no terminal (seen on a real run: .beluga/scratch/claude-login/).
const GH_OUT = '! First copy your one-time code: 8FF6-8DD1\nOpen this URL to continue in your web browser: https://github.com/login/device\n';
const CLAUDE_URL = 'https://claude.com/cai/oauth/authorize?code=true&client_id=x&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=s';
const CLAUDE_OUT = `Opening browser to sign in…\nIf the browser didn't open, visit: ${CLAUDE_URL}\nPaste code here if prompted > `;

describe('Set Up, as data', () => {
  it('reads gh’s code and Claude’s link off what they print', () => {
    expect(ghDeviceCode('! First copy your one-')).toBeUndefined();
    expect(ghDeviceCode(GH_OUT)).toEqual({ url: 'https://github.com/login/device', code: '8FF6-8DD1' });
    // gh 2.108 (seen on Windows) says it another way.
    const newer = '\n! One-time code (0507-DDCD) copied to clipboard\nOpen this URL to continue in your web browser: https://github.com/login/device\n';
    expect(ghDeviceCode(newer)).toEqual({ url: 'https://github.com/login/device', code: '0507-DDCD' });
    expect(ghDeviceCode('! One-time code (0507-DD')).toBeUndefined();
    // A wording gh hasn't used yet, once it has printed the device link.
    expect(ghDeviceCode('Your code is ABCD-1234\nGo to https://github.com/login/device\n')?.code).toBe('ABCD-1234');
    expect(ghDeviceCode('Your code is ABCD-1234\n')).toBeUndefined();
    expect(claudeSignInLink(CLAUDE_OUT)).toEqual({ url: CLAUDE_URL, paste: true });
  });

  it('installs the system’s own way: winget, brew, else for you only', () => {
    const win = { platform: 'windows' as const, brew: false, winget: true };
    expect(installWay('gh', win, 'pc')).toMatchObject({ command: { file: 'winget', args: expect.arrayContaining(['GitHub.cli']) } });
    expect(installWay('claude', win, 'pc')).toMatchObject({ command: { file: 'winget', args: expect.arrayContaining(['Anthropic.ClaudeCode']) } });
    expect(installWay('gh', { ...win, winget: false }, 'pc')).toMatchObject({ why: expect.stringContaining('App Installer') });
    expect(installWay('gh', { platform: 'macos', brew: true, winget: false }, 'mac')).toMatchObject({ command: { file: 'brew', args: ['install', 'gh'] } });
    const linux = installWay('gh', { platform: 'linux', brew: false, winget: false }, 'box');
    expect('command' in linux && 'sh' in linux.command && linux.command.sh).toContain('linux_$a.tar.gz');
    expect(installWay('claude', { platform: 'linux', brew: false, winget: false }, 'box')).toMatchObject({ command: { sh: expect.stringContaining('claude.ai/install.sh') } });
  });

  it('installs first, then signs each in; only what isn’t ready', () => {
    expect(setupSteps({ gh: 'missing', claude: 'signed_out' }).map((s) => s.id)).toEqual(['gh.install', 'gh.signIn', 'claude.signIn']);
    expect(setupSteps({ gh: 'ready', claude: 'ready' })).toEqual([]);
    expect(notReadyOf({ gh: 'missing', runtimes: [{ id: 'claude', state: 'ready' }] })).toEqual([{ item: 'gh', state: 'missing' }]);
    expect(notReadyOf({ gh: 'signed_in', runtimes: [] })).toEqual([{ item: 'claude', state: 'missing' }]);
  });
});

/** A program that prints and exits when told. */
function fakeLive(): Live & { said(text: string): void; exit(code: number): void; written: string[] } {
  const outs: Array<(t: string) => void> = [];
  const exits: Array<(c: number | null) => void> = [];
  const written: string[] = [];
  return {
    written,
    onOut: (l) => void outs.push(l),
    onExit: (l) => void exits.push(l),
    write: (t) => void written.push(t),
    kill: () => exits.forEach((l) => l(null)),
    said: (t) => outs.forEach((l) => l(t)),
    exit: (c) => exits.forEach((l) => l(c)),
  };
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function deps(over: Partial<SetupDeps> = {}) {
  const installed = new Set<string>(['winget', 'claude']);
  const ran: string[] = [];
  const lives: Array<ReturnType<typeof fakeLive> & { args: readonly string[] }> = [];
  const d: SetupDeps = {
    name: () => 'DESKTOP-JJENJP1',
    platform: 'windows',
    find: (p) => (installed.has(p) ? `C:\\bin\\${p}.exe` : undefined),
    ghState: async () => (installed.has('gh') ? 'signed_out' : 'missing'),
    claudeState: async () => 'signed_out',
    run: async (cmd) => {
      ran.push('sh' in cmd ? cmd.sh : [cmd.file, ...cmd.args].join(' '));
      if ('file' in cmd && cmd.args.includes('GitHub.cli')) installed.add('gh');
      return { code: 0, out: '' };
    },
    spawn: (_file, args) => {
      const l = Object.assign(fakeLive(), { args });
      lives.push(l);
      return l;
    },
    changed: () => undefined,
    ...over,
  };
  return { d, ran, lives };
}

describe('Set Up on the computer', () => {
  it('installs gh with winget, then gh and Claude sign in from the other device', async () => {
    const { d, ran, lives } = deps();
    const s = new SettingUp(d);
    const run = await s.start();
    expect(run.steps.map((x) => x.id)).toEqual(['gh.install', 'gh.signIn', 'claude.signIn']);
    await tick();
    expect(ran[0]).toContain('winget install --id GitHub.cli');
    // gh says its code: the run waits on you, with the link and the code.
    lives[0]!.said(GH_OUT);
    expect(s.status(run.id)).toMatchObject({ state: 'waiting' });
    expect(s.status(run.id)!.steps[1]!.signIn).toEqual({ url: 'https://github.com/login/device', code: '8FF6-8DD1' });
    expect(setupLine(s.status(run.id)!)).toBe('Sign gh in on DESKTOP-JJENJP1: enter 8FF6-8DD1 at github.com/login/device');
    lives[0]!.exit(0);
    await tick();
    expect(ran).toContain('C:\\bin\\gh.exe auth setup-git');
    // Claude's link; the code you paste goes into its sign-in.
    lives[1]!.said(CLAUDE_OUT);
    expect(s.status(run.id)!.steps[2]).toMatchObject({ state: 'waiting', signIn: { paste: true } });
    await s.ask({ id: run.id, paste: ' abc#def \n' });
    expect(lives[1]!.written).toEqual(['abc#def\n']);
    expect(s.status(run.id)!.steps[2]).toMatchObject({ state: 'active', detail: 'Checking the code…' });
    lives[1]!.exit(0);
    await tick();
    expect(s.status(run.id)).toMatchObject({ state: 'done' });
    expect(await s.start()).not.toMatchObject({ id: run.id });
  });

  it('says why in words when an install or a sign-in fails', async () => {
    const { d, lives } = deps({ run: async () => ({ code: 1, out: 'Installer failed with exit code: 0x80070005 : Access is denied.' }) });
    const s = new SettingUp(d);
    const run = await s.start();
    await tick();
    expect(s.status(run.id)).toMatchObject({ state: 'failed' });
    expect(s.status(run.id)!.steps[0]!.error).toBe('gh with winget needs an administrator on DESKTOP-JJENJP1: approve it there, then Set Up again');
    expect(lives).toHaveLength(0);

    const two = deps({ ghState: async () => 'ready' });
    const s2 = new SettingUp(two.d);
    const r2 = await s2.start();
    await tick();
    two.lives[0]!.said(CLAUDE_OUT);
    two.lives[0]!.said("Login failed: That code wasn't accepted.\n");
    two.lives[0]!.exit(1);
    await tick();
    expect(s2.status(r2.id)!.steps[0]!.error).toBe("Claude didn’t sign in on DESKTOP-JJENJP1: Login failed: That code wasn't accepted.");
  });
});

describe('Set Up as the app follows it', () => {
  it('asks until it ends, and pastes into the run going', async () => {
    const base: SetupRun = { id: '00000000-0000-4000-8000-000000000001', computer: 'pc', state: 'running', at: 1, steps: setupSteps({ gh: 'ready', claude: 'signed_out' }) };
    const asked: unknown[] = [];
    const answers: SetupRun[] = [
      { ...base, state: 'waiting', steps: [{ ...base.steps[0]!, state: 'waiting', signIn: { url: CLAUDE_URL, paste: true } }] },
      { ...base, state: 'done', steps: [{ ...base.steps[0]!, state: 'done' }] },
    ];
    let polls = 0;
    const w = new SetupWatch({
      ask: async (_id, a) => {
        asked.push(a);
        if (a.start) return base;
        if (a.paste) return answers[0]!;
        return answers[Math.min(polls++, 1)]!;
      },
      sleep: async () => undefined,
    });
    await w.start('abcdef0123456789');
    await tick();
    await tick();
    expect(w.status('abcdef0123456789')).toMatchObject({ state: 'done' });
    expect(asked).toContainEqual({ id: base.id });
    await expect(w.paste('abcdef0123456789', 'x')).rejects.toThrow('Nothing is waiting');
  });

  it('puts a waiting sign-in in the phone’s Needs You, with its link, code or a box for the code', () => {
    const ghRun: SetupRun = { id: '00000000-0000-4000-8000-000000000002', computer: 'pc', state: 'waiting', at: 5, steps: [{ id: 'gh.signIn', item: 'gh', kind: 'signIn', label: 'Sign gh in', state: 'waiting', signIn: { url: 'https://github.com/login/device', code: '8FF6-8DD1' } }] };
    const [gh] = setupNeeds([{ id: 'abcdef0123456789', run: ghRun }]);
    expect(gh).toMatchObject({ kind: 'setup', title: 'Sign gh in on pc', link: { url: 'https://github.com/login/device', code: '8FF6-8DD1' }, actions: [{ label: 'Stop', method: 'machines.setup.stop', args: ['abcdef0123456789'] }] });
    expect(gh!.answer).toBeUndefined();
    const claudeRun: SetupRun = { ...ghRun, steps: [{ id: 'claude.signIn', item: 'claude', kind: 'signIn', label: 'Sign Claude in', state: 'waiting', signIn: { url: CLAUDE_URL, paste: true } }] };
    expect(setupNeeds([{ id: 'abcdef0123456789', run: claudeRun }])[0]!.answer).toMatchObject({ method: 'machines.setup.paste', args: ['abcdef0123456789', ''], slot: [1], text: true });
    expect(setupNeeds([{ id: 'abcdef0123456789', run: { ...ghRun, state: 'running', steps: [{ ...ghRun.steps[0]!, state: 'active', signIn: undefined }] } }])).toEqual([]);
  });
});
