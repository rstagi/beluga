import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasDevDrives } from '../src/shared/copy-choice.js';
import { type DevDriveFacts, type DevDrivePlan, type Volume, planDevDrive } from '../src/shared/dev-drive.js';
import { type Ps, makeDevDrive, makeScript, FolderInUse, moveOnto, movedAside, readVolumes, runningIn, usersOf } from '../src/workspaces/dev-drive.js';

/** Beluga makes a Dev Drive itself and moves a project onto it. No disk work here: PowerShell, the copy and the Recycle Bin are stood in for. */

const GB = 1024 ** 3;
const vol = (letter: string, fileSystem: string, freeGb: number, fixed = true): Volume => ({ letter, fileSystem, fixed, freeBytes: freeGb * GB });
const facts = (over: Partial<DevDriveFacts> = {}): DevDriveFacts => ({ platform: 'win32', release: '10.0.26100', volumes: [vol('C', 'NTFS', 13), vol('D', 'NTFS', 200)], letters: ['C', 'D'], projectBytes: 20 * GB, projectDrive: 'C', ...over });

describe('where a Dev Drive is offered', () => {
  it('only on Windows 11 22H2 and later', () => {
    expect(hasDevDrives('win32', '10.0.22621')).toBe(true);
    expect(hasDevDrives('win32', '10.0.19045')).toBe(false);
    expect(hasDevDrives('darwin', '25.6.0')).toBe(false);
    expect(hasDevDrives('linux', '6.8.0')).toBe(false);
    expect(planDevDrive(facts({ platform: 'darwin' })).kind).toBe('cant');
    expect(planDevDrive(facts({ release: '10.0.19045' })).kind).toBe('cant');
  });
});

describe('what Beluga would do', () => {
  it('makes one on the drive with the most room, at the first free letter, leaving that drive 10 GB', () => {
    expect(planDevDrive(facts())).toEqual({ kind: 'make', host: 'D:\\', file: 'D:\\Beluga\\DevDrive.vhdx', letter: 'E', sizeBytes: 100 * GB });
    // A letter a network drive has is taken too; a big project gets three times its size, but never the host's last 10 GB.
    const big = planDevDrive(facts({ letters: ['C', 'D', 'E', 'F'], projectBytes: 80 * GB })) as Extract<DevDrivePlan, { kind: 'make' }>;
    expect(big.letter).toBe('G');
    expect(big.sizeBytes).toBe(190 * GB);
  });

  it('uses the Dev Drive there is, when the project fits on it', () => {
    expect(planDevDrive(facts({ volumes: [vol('C', 'NTFS', 13), vol('D', 'NTFS', 200), vol('E', 'ReFS', 118)] }))).toEqual({ kind: 'use', drive: 'E:\\', freeBytes: 118 * GB });
    const full = planDevDrive(facts({ volumes: [vol('D', 'NTFS', 200), vol('E', 'ReFS', 12)] }));
    expect(full.kind).toBe('cant');
  });

  it('says a project on a ReFS drive is on a Dev Drive already, without asking fsutil (B2-124)', async () => {
    // `fsutil devdrv query` answers "Access is denied" without an administrator: the plan must not need it.
    const ps: Ps = async (script) => {
      if (/fsutil/i.test(script)) throw new Error('Error:  Access is denied.');
      return '{"volumes":[{"letter":"D","fileSystem":"NTFS","fixed":true,"freeBytes":214748364800},{"letter":"E","fileSystem":"ReFS","fixed":true,"freeBytes":126701535232}],"letters":["C","D","E"]}';
    };
    expect(planDevDrive(facts({ projectDrive: 'e', ...(await readVolumes(ps)) }))).toEqual({ kind: 'on', drive: 'E:\\' });
  });

  it('says why it can’t: no drive with room, a removable drive only, no letter left', () => {
    expect(planDevDrive(facts({ volumes: [vol('C', 'NTFS', 59)] })).kind).toBe('cant');
    expect(planDevDrive(facts({ volumes: [vol('C', 'NTFS', 13), vol('F', 'NTFS', 500, false)] })).kind).toBe('cant');
    expect(planDevDrive(facts({ projectBytes: 195 * GB })).kind).toBe('cant');
    expect(planDevDrive(facts({ letters: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'] }))).toEqual({ kind: 'cant', why: 'Every drive letter is in use.' });
  });

  it('reads this computer’s drives from one PowerShell answer', async () => {
    const ps: Ps = async () => '{"volumes":[{"letter":"C","fileSystem":"NTFS","fixed":true,"freeBytes":5}],"letters":["C","Z","Temp"]}';
    expect(await readVolumes(ps)).toEqual({ volumes: [{ letter: 'C', fileSystem: 'NTFS', fixed: true, freeBytes: 5 }], letters: ['C', 'Z'] });
  });
});

const PLAN: Extract<DevDrivePlan, { kind: 'make' }> = { kind: 'make', host: 'D:\\', file: 'D:\\Beluga\\DevDrive.vhdx', letter: 'E', sizeBytes: 100 * GB };

describe('the script Windows runs as administrator', () => {
  const script = makeScript(PLAN, 'C:\\t\\result.txt');
  const at = (text: string): number => {
    expect(script).toContain(text);
    return script.indexOf(text);
  };

  it('formats the partition as a Dev Drive before it gets its letter, and looks again afterwards', () => {
    expect(at('Format-Volume -DevDrive -FileSystem ReFS')).toBeLessThan(at('Set-Partition -NewDriveLetter'));
    expect(script).not.toMatch(/assign letter/i);
    expect(at('Set-Partition -NewDriveLetter')).toBeLessThan(at('fsutil devdrv query'));
  });

  it('touches the new virtual disk only, and attaches it again at every start', () => {
    expect(script).toContain('maximum=102400 type=expandable');
    expect(script).not.toMatch(/\bclean\b|select disk|Clear-Disk|Remove-Partition/i);
    expect(script).toContain('New-ScheduledTaskTrigger -AtStartup');
    expect(script).toContain('Mount-DiskImage');
  });

  it('refuses a file that is already there before making anything, and takes back what it made when a step fails', () => {
    expect(at('Test-Path -LiteralPath $vhd')).toBeLessThan(at('$made = $true'));
    const undo = script.slice(at('} catch {'));
    for (const step of ['Unregister-ScheduledTask', 'Dismount-DiskImage', 'Remove-Item -LiteralPath $vhd']) expect(undo).toContain(step);
  });
});

describe('making the Dev Drive', () => {
  /** The elevated script's result file, from the launcher Beluga runs. */
  const resultOf = (launcher: string): string => /\$result = '([^']+)'/.exec(readFileSync(/"([^"]+make\.ps1)"/.exec(launcher)![1]!, 'utf8'))![1]!;
  /** PowerShell stood in for: what the elevated script would leave in its result file (nothing: the prompt was declined). */
  const answering = (result?: string): { ps: Ps; asked: string[] } => {
    const asked: string[] = [];
    return {
      asked,
      ps: async (launcher) => {
        asked.push(launcher);
        if (result !== undefined) writeFileSync(resultOf(launcher), result);
        return result === undefined ? 'DECLINED\r\n' : 'ENDED\r\n';
      },
    };
  };

  it('asks Windows for an administrator once', async () => {
    const { ps, asked } = answering('OK\r\n');
    expect(await makeDevDrive(PLAN, ps)).toEqual({ ok: true, drive: 'E:\\' });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('-Verb RunAs');
  });

  it('a declined prompt changes nothing and says so', async () => {
    const made = await makeDevDrive(PLAN, answering().ps);
    expect(made).toMatchObject({ ok: false, declined: true });
    expect(made.ok ? '' : made.why).toMatch(/nothing was changed/);
  });

  it('a step that fails says why, and isn’t taken for a decline', async () => {
    const made = await makeDevDrive(PLAN, answering('\ufeffFAILED: diskpart failed (5)\r\n').ps);
    expect(made.ok).toBe(false);
    expect(made.ok ? '' : made.declined).toBeUndefined();
    expect(made.ok ? '' : made.why).toContain('diskpart failed (5)');
  });

  it('a script still running when Beluga stops waiting isn’t a decline, and its folder stays for its result', async () => {
    let result = '';
    const made = await makeDevDrive(PLAN, async (launcher) => {
      result = resultOf(launcher);
      throw new Error('timed out');
    });
    expect(made).toMatchObject({ ok: false });
    expect(made.ok ? '' : made.declined).toBeUndefined();
    expect(made.ok ? '' : made.why).toMatch(/Disk Management/);
    expect(existsSync(path.dirname(result))).toBe(true);
    rmSync(path.dirname(result), { recursive: true, force: true });
  });

  it('a script that finished just as Beluga stopped waiting still counts', async () => {
    const made = await makeDevDrive(PLAN, async (launcher) => {
      writeFileSync(resultOf(launcher), 'OK\r\n');
      throw new Error('timed out');
    });
    expect(made).toEqual({ ok: true, drive: 'E:\\' });
  });

  it('a script that ended without a result isn’t a decline', async () => {
    const made = await makeDevDrive(PLAN, async () => 'ENDED\r\n');
    expect(made.ok ? '' : made.declined).toBeUndefined();
    expect(made.ok ? '' : made.why).toMatch(/Disk Management/);
  });
});

describe('moving a project onto the Dev Drive', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const setup = (): { root: string; drive: string; to: string } => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-devdrive-test-')));
    dirs.push(base);
    const root = path.join(base, 'code', 'game');
    const drive = path.join(base, 'drive');
    mkdirSync(path.join(root, '.config'), { recursive: true });
    mkdirSync(path.join(root, 'Assets', 'Art'), { recursive: true });
    mkdirSync(drive);
    writeFileSync(path.join(root, '.config', 'project.json'), 'game\nguid\n');
    writeFileSync(path.join(root, 'Assets', 'Art', 'hero.png'), 'pixels');
    writeFileSync(path.join(root, 'README.md'), 'hello');
    return { root, drive, to: path.join(drive, 'Projects', 'game') };
  };
  const copy = async (from: string, to: string): Promise<void> => cpSync(from, to, { recursive: true });
  const deps = { copy, trash: async (dir: string) => rmSync(dir, { recursive: true }), free: () => 500 * GB, binTakes: () => true };
  /** The project as it was: a real folder with its files, no copy and nothing put aside. */
  const untouched = (s: { root: string; to: string }): void => {
    expect(lstatSync(s.root).isSymbolicLink()).toBe(false);
    expect(readFileSync(path.join(s.root, 'Assets', 'Art', 'hero.png'), 'utf8')).toBe('pixels');
    expect(existsSync(s.to)).toBe(false);
    expect(existsSync(movedAside(s.root))).toBe(false);
  };

  it('keeps its path: the old place opens the files on the drive, its hidden folders with them, and the old copy is gone', async () => {
    const s = setup();
    expect(await moveOnto(s.root, s.drive, deps)).toEqual({ to: s.to });
    expect(lstatSync(s.root).isSymbolicLink()).toBe(true);
    expect(realpathSync(s.root)).toBe(s.to);
    expect(readFileSync(path.join(s.root, '.config', 'project.json'), 'utf8')).toBe('game\nguid\n');
    // Written through the old path, it lands on the drive.
    writeFileSync(path.join(s.root, 'new.txt'), 'x');
    expect(readdirSync(s.to).sort()).toEqual(['.config', 'Assets', 'README.md', 'new.txt']);
    expect(existsSync(movedAside(s.root))).toBe(false);
  });

  it('a copy that misses a file, or has one cut short, changes nothing', async () => {
    const s = setup();
    const lossy = async (from: string, to: string): Promise<void> => {
      await copy(from, to);
      rmSync(path.join(to, 'README.md'));
    };
    await expect(moveOnto(s.root, s.drive, { ...deps, copy: lossy })).rejects.toThrow(/Nothing was changed/);
    untouched(s);
    const short = async (from: string, to: string): Promise<void> => {
      await copy(from, to);
      writeFileSync(path.join(to, 'Assets', 'Art', 'hero.png'), 'pix');
    };
    await expect(moveOnto(s.root, s.drive, { ...deps, copy: short })).rejects.toThrow(/Nothing was changed/);
    untouched(s);
  });

  it('a copy that fails, or a drive without room, changes nothing', async () => {
    const s = setup();
    const broken = async (from: string, to: string): Promise<void> => {
      await copy(from, to);
      throw new Error('Windows couldn’t copy every file (robocopy 8)');
    };
    await expect(moveOnto(s.root, s.drive, { ...deps, copy: broken })).rejects.toThrow(/robocopy 8.*Nothing was changed/);
    untouched(s);
    let copied = false;
    await expect(moveOnto(s.root, s.drive, { ...deps, free: () => GB, copy: async () => void (copied = true) })).rejects.toThrow(/Nothing was changed/);
    expect(copied).toBe(false);
    untouched(s);
  });

  it('never writes over a folder that is already there, and never moves a project twice', async () => {
    const s = setup();
    mkdirSync(s.to, { recursive: true });
    writeFileSync(path.join(s.to, 'theirs.txt'), 'keep');
    await expect(moveOnto(s.root, s.drive, deps)).rejects.toThrow(/already there/);
    expect(readFileSync(path.join(s.to, 'theirs.txt'), 'utf8')).toBe('keep');
    rmSync(s.to, { recursive: true });
    await moveOnto(s.root, s.drive, deps);
    await expect(moveOnto(s.root, s.drive, deps)).rejects.toThrow(/a link to another folder already/);
  });

  it('an old copy the Recycle Bin won’t take stays where it is, and is named', async () => {
    const s = setup();
    const moved = await moveOnto(s.root, s.drive, { ...deps, trash: async () => Promise.reject(new Error('no')) });
    expect(moved).toEqual({ to: s.to, leftover: movedAside(s.root) });
    expect(readFileSync(path.join(movedAside(s.root), 'README.md'), 'utf8')).toBe('hello');
  });

  it('an old copy too big for the Recycle Bin is kept, never sent there', async () => {
    const s = setup();
    let trashed = false;
    const moved = await moveOnto(s.root, s.drive, { ...deps, binTakes: () => false, trash: async () => void (trashed = true) });
    expect(moved).toEqual({ to: s.to, leftover: movedAside(s.root) });
    expect(trashed).toBe(false);
  });

  it('a project written to while it copies (a worktree’s commit) is brought up to date, and moves', async () => {
    const s = setup();
    let passes = 0;
    const churn = async (from: string, to: string): Promise<void> => {
      await copy(from, to);
      if (++passes === 1) writeFileSync(path.join(from, 'committed-meanwhile.txt'), 'object');
    };
    expect(await moveOnto(s.root, s.drive, { ...deps, copy: churn })).toEqual({ to: s.to });
    expect(readFileSync(path.join(s.to, 'committed-meanwhile.txt'), 'utf8')).toBe('object');
  });

  it('a folder something has open is found before anything is copied, and nothing is changed', async () => {
    const s = setup();
    let copied = false;
    const held = async (): Promise<void> => Promise.reject(new Error('EBUSY'));
    await expect(moveOnto(s.root, s.drive, { ...deps, rename: held, copy: async () => void (copied = true) })).rejects.toBeInstanceOf(FolderInUse);
    // With no program to name, the refusal names the folder and where to look for the program (B2-107).
    await expect(moveOnto(s.root, s.drive, { ...deps, rename: held })).rejects.toThrow(new RegExp(`${path.basename(s.root)}[\\s\\S]*Resource Monitor[\\s\\S]*Nothing was changed`));
    expect(copied).toBe(false);
    untouched(s);
  });

  it('a file written to the project after the copy keeps the old copy', async () => {
    const s = setup();
    let trashed = false;
    // Saved between the check and the swap: the copy is there already.
    const late = async (from: string, to: string): Promise<void> => {
      if (existsSync(s.to)) writeFileSync(path.join(from, 'saved-late.txt'), 'mine');
      renameSync(from, to);
    };
    const moved = await moveOnto(s.root, s.drive, { ...deps, rename: late, trash: async () => void (trashed = true) });
    expect(moved).toEqual({ to: s.to, leftover: movedAside(s.root) });
    expect(trashed).toBe(false);
    expect(readFileSync(path.join(movedAside(s.root), 'saved-late.txt'), 'utf8')).toBe('mine');
  });
});

describe('before a project moves', () => {
  const names = (ws: ReadonlyArray<{ name: string }>): string[] => ws.map((w) => w.name);
  const workspaces = [{ id: 'm', name: 'game', path: 'C:\\code\\game' }, { id: 'w', name: 'fix-ui', path: 'C:\\code\\.beluga\\fix-ui' }];

  it('a run in its main folder or in a git worktree of it holds the move (its commits land in the project); an idle one doesn’t', () => {
    const project = { root: 'C:\\code\\game', workspaces } as never;
    expect(names(runningIn(project, new Set(['ws:other'])))).toEqual([]);
    expect(names(runningIn(project, new Set(['ws:w'])))).toEqual(['fix-ui']);
    expect(names(runningIn(project, new Set(['ws:w', 'ws:m'])))).toEqual(['game', 'fix-ui']);
  });

  it('a Plastic project’s worktrees are workspaces of their own: only a run in the main folder holds the move', () => {
    const project = { root: 'C:\\code\\game', plastic: { native: true }, workspaces } as never;
    expect(names(runningIn(project, new Set(['ws:w', 'ws:m'])))).toEqual(['game']);
  });

  it('the programs that name the folder are found; never Beluga, what started it, or a folder whose name only starts the same', () => {
    const procs = [
      { pid: 1, parent: 0, name: 'explorer.exe', text: 'C:\\Windows\\explorer.exe' },
      { pid: 2, parent: 1, name: 'npm.exe', text: 'npm run dev --prefix C:\\code\\game' },
      { pid: 3, parent: 2, name: 'beluga.exe', text: 'node C:\\code\\game\\dist\\cli.js' },
      { pid: 4, parent: 1, name: 'Code.exe', text: 'Code.exe "c:/code/GAME"' },
      { pid: 5, parent: 1, name: 'node.exe', text: 'node C:\\code\\game\\node_modules\\vite\\bin\\vite.js' },
      { pid: 6, parent: 1, name: 'Unity.exe', text: 'Unity.exe -projectPath C:\\code\\game-2' },
    ];
    expect(usersOf('C:\\code\\game', procs, 3)).toEqual([{ kind: 'program', name: 'Code.exe', pid: 4 }, { kind: 'program', name: 'node.exe', pid: 5 }]);
  });
});

describe('a moved Plastic project', () => {
  it('still knows its files: cm names them where they really are, Beluga by the old path', async () => {
    const { within } = await import('../src/workspaces/plastic.js');
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-devdrive-test-')));
    try {
      const root = path.join(base, 'code', 'game');
      const drive = path.join(base, 'drive');
      mkdirSync(path.join(root, 'Assets'), { recursive: true });
      mkdirSync(drive);
      writeFileSync(path.join(root, 'Assets', 'hero.png'), 'pixels');
      const { to } = await moveOnto(root, drive, { copy: async (a, b) => cpSync(a, b, { recursive: true }), trash: async (d) => rmSync(d, { recursive: true }), free: () => 500 * GB, binTakes: () => true });
      const inside = within(root);
      expect(inside(path.join(to, 'Assets', 'hero.png'))).toBe(path.join('Assets', 'hero.png'));
      expect(inside(path.join(root, 'Assets', 'hero.png'))).toBe(path.join('Assets', 'hero.png'));
      expect(inside(path.join(base, 'elsewhere', 'x.png'))).toBeUndefined();
      expect(inside(to)).toBeUndefined();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('is the same project after the move: its id, its open task and its own settings (B2-81)', async () => {
    const { WorkspaceManager } = await import('../src/workspaces/manager.js');
    const { WorkspaceStore } = await import('../src/workspaces/store.js');
    const { fakeCm } = await import('./fake-cm.js');
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-devdrive-same-')));
    const release = vi.spyOn(os, 'release').mockReturnValue('10.0.26100');
    try {
      const root = path.join(base, 'code', 'game');
      mkdirSync(path.join(root, '.plastic'), { recursive: true });
      writeFileSync(path.join(root, 'Main.cs'), 'class Main {}\n');
      const { cm } = fakeCm((args) => {
        if (args[0] === 'status' && args[1] === '--header') return '/main@game@example.com (cs:7 - head)\n';
        if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
        return '';
      });
      const store = new WorkspaceStore(path.join(base, 'home'));
      store.saveConfig({ roots: [], projects: [], hidden: [] });
      const open = async () => {
        const mgr = new WorkspaceManager(store, 'win32');
        mgr.cm = cm;
        mgr.plasticIgnore = path.join(base, 'ignore.conf');
        mgr.plasticClone = { ...mgr.plasticClone, can: async () => ({ ok: false }) };
        await mgr.refresh();
        return mgr;
      };
      let mgr = await open();
      mgr.addProject(root);
      await mgr.refresh();
      const id = mgr.list.find((p) => p.root === root)!.id;
      const task = await mgr.createWorktree(id, 'before the move');
      mgr.setCopy(id, 'full');
      // The move as dev-drive.ts does it: the files on the drive, a link at the old place.
      const to = path.join(base, 'drive', 'Projects', 'game');
      mgr.devDrive = {
        ...mgr.devDrive,
        volumes: async () => ({ volumes: [vol('C', 'NTFS', 13), vol('E', 'ReFS', 118)], letters: ['C', 'E'] }),
        move: async (from) => {
          cpSync(from, to, { recursive: true });
          rmSync(from, { recursive: true });
          symlinkSync(to, from, 'junction');
          return { to };
        },
      };
      expect(await mgr.moveToDevDrive(id)).toEqual({ to });
      // Now, and after Beluga starts again: one project, at the path it keeps.
      for (const again of [false, true]) {
        if (again) mgr = await open();
        else await mgr.refresh();
        const projects = mgr.list.filter((p) => p.root);
        expect(projects.map((p) => [p.id, p.root])).toEqual([[id, root]]);
        expect(projects[0]!.workspaces.filter((w) => w.kind === 'worktree').map((w) => w.id)).toEqual([task.id]);
        expect((await mgr.copyChoice(id)).mode).toBe('full');
      }
    } finally {
      release.mockRestore();
      rmSync(base, { recursive: true, force: true });
    }
  });
});
