import { describe, expect, it } from 'vitest';
import { FactorySetupRefused, factoryNameArg, setUpFactoryOverSsh } from '../src/machines/ssh-factory.js';
import { INSTALL_LINE, type Ran } from '../src/machines/ssh-pair.js';

/** An ssh that answers each command as the host would; what ran is kept, in order. */
function host(answers: (command: string) => Ran) {
  const ran: string[] = [];
  const steps: string[] = [];
  return {
    ran,
    steps,
    deps: {
      ssh: 'ssh',
      step: (t: string) => void steps.push(t),
      run: async (args: readonly string[]) => {
        expect(args).toContain('BatchMode=yes');
        const command = args.at(-1)!;
        ran.push(command);
        return answers(command);
      },
    },
  };
}
const ok = (out = ''): Ran => ({ code: 0, out, err: '' });
const INVITE = { factory: 'build-box', link: 'beluga://factory#abc', code: 'BUILDBOX2468', expires: 1_900_000_000_000 };

describe('Set Up a Factory over SSH', () => {
  it('installs Beluga when it is missing, runs factory setup there with the name, and answers the admin’s invite', async () => {
    let installed = false;
    const h = host((c) => {
      if (c === 'uname -s') return ok('Linux\n');
      if (c.includes('beluga version')) return installed ? ok('1.2.3') : { code: 127, out: '', err: 'sh: beluga: not found' };
      if (c === INSTALL_LINE) return (installed = true), ok();
      if (c.includes('factory setup --json')) return ok(`This computer is the factory build-box now\n${JSON.stringify(INVITE)}\n`);
      return { code: 1, out: '', err: 'unexpected' };
    });
    const made = await setUpFactoryOverSsh('kayra@build-box', 'build-box; rm -rf ~', h.deps);
    expect(made).toEqual(INVITE);
    expect(h.ran[0]).toBe('uname -s');
    expect(h.ran).toContain(INSTALL_LINE);
    // The name goes over ssh with nothing the shell reads.
    expect(h.ran.at(-1)).toContain('factory setup --json --name "build-box rm -rf"');
    expect(h.steps).toEqual(['Reaching kayra@build-box…', 'Installing Beluga on kayra@build-box…', 'Making kayra@build-box a factory…']);
  });

  it('refuses before changing anything: a host ssh can’t reach, a system it can’t run on', async () => {
    const unreachable = host(() => ({ code: 255, out: '', err: 'Permission denied (publickey).' }));
    await expect(setUpFactoryOverSsh('box', undefined, unreachable.deps)).rejects.toMatchObject({ kind: 'unreachable', message: expect.stringMatching(/Check that `ssh box` works without a password/) });
    expect(unreachable.ran).toEqual(['uname -s']);
    const windows = host((c) => (c === 'uname -s' ? ok('MINGW64_NT-10.0\n') : ok()));
    await expect(setUpFactoryOverSsh('pc', undefined, windows.deps)).rejects.toBeInstanceOf(FactorySetupRefused);
    expect(windows.ran).toEqual(['uname -s']);
  });

  it('refuses a host that already is a factory or someone’s computer, saying which', async () => {
    const answering = (said: unknown) => host((c) => (c === 'uname -s' ? ok('Darwin') : c.includes('version') ? ok('1.2.3') : { code: 1, out: `${JSON.stringify(said)}\n`, err: '' }));
    await expect(setUpFactoryOverSsh('mini', undefined, answering({ refused: 'factory', name: 'old-box', why: 'x' }).deps)).rejects.toMatchObject({ kind: 'factory', message: 'mini is already the factory old-box: join it with an invite from one of its admins.' });
    await expect(setUpFactoryOverSsh('mini', undefined, answering({ refused: 'computer', why: 'x' }).deps)).rejects.toMatchObject({ kind: 'computer' });
  });

  it('keeps a factory’s name to what the shell can’t read', () => {
    expect(factoryNameArg('Build Box 2')).toBe('"Build Box 2"');
    expect(factoryNameArg('$(reboot)`x`')).toBe('"rebootx"');
    expect(factoryNameArg('  ')).toBeUndefined();
  });
});
