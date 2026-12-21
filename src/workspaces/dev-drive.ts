import { execFile, spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statfsSync, symlinkSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DECLINED, DEV_DRIVE_MARGIN, type DevDriveMade, type DevDriveMoved, type DevDrivePlan, type DevDriveUser, type Volume } from '../shared/dev-drive.js';
import { formatBytes } from '../shared/format.js';
import { moveToTrash } from './trash.js';
import type { Project } from './types.js';

/**
 * Beluga makes a Dev Drive itself, as it was first done by hand: a growable virtual disk
 * (diskpart, so it works without Hyper-V), formatted as a ReFS Dev Drive, attached again at every
 * start by a scheduled task. One script, run as administrator: Windows asks for approval once. Then a project
 * moves onto it and keeps its old path (a junction there), so everything that knows it still finds
 * it: Beluga, its worktrees, the editor.
 */

/** Runs PowerShell (not elevated) and gives what it printed. Tests give their own: no disk work there. */
export type Ps = (script: string, timeoutMs?: number) => Promise<string>;

export const powershell: Ps = (script, timeoutMs = 30_000) =>
  new Promise((resolve, reject) =>
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, out, stderr) => (err ? reject(new Error(String(stderr).trim() || err.message)) : resolve(String(out)))),
  );

const quoted = (s: string): string => `'${s.replace(/'/g, "''")}'`;

/** The drives this computer has, and every letter in use. */
export async function readVolumes(ps: Ps = powershell): Promise<{ volumes: Volume[]; letters: string[] }> {
  const out = await ps("ConvertTo-Json -Compress @{ volumes = @(Get-Volume | Where-Object DriveLetter | ForEach-Object { @{ letter = [string]$_.DriveLetter; fileSystem = [string]$_.FileSystem; fixed = ([string]$_.DriveType -eq 'Fixed'); freeBytes = [double]$_.SizeRemaining } }); letters = @((Get-PSDrive -PSProvider FileSystem).Name) }");
  const read = JSON.parse(out) as { volumes?: Volume[]; letters?: string[] };
  return { volumes: read.volumes ?? [], letters: (read.letters ?? []).filter((l) => l.length === 1) };
}

/** The scheduled task that attaches the disk at every start (one per drive that holds one). */
const taskName = (host: string): string => `Beluga Dev Drive (${host[0]})`;

/**
 * The script Windows runs as administrator. It touches the new virtual disk only, never another
 * disk or volume. A failure takes back what it made (the task, the disk, its file) and says why in
 * `result`; a success writes OK there.
 */
export function makeScript(plan: Extract<DevDrivePlan, { kind: 'make' }>, result: string): string {
  const mb = Math.floor(plan.sizeBytes / 1024 ** 2);
  return [
    "$ErrorActionPreference = 'Stop'",
    `$vhd = ${quoted(plan.file)}`,
    `$letter = ${quoted(plan.letter)}`,
    `$result = ${quoted(result)}`,
    `$task = ${quoted(taskName(plan.host))}`,
    '$made = $false',
    'try {',
    '  if (Test-Path -LiteralPath $vhd) { throw "$vhd is already there" }',
    '  New-Item -ItemType Directory -Force -Path (Split-Path $vhd) | Out-Null',
    "  $dp = Join-Path $env:TEMP 'beluga-devdrive-make.txt'",
    `  "create vdisk file=\`"$vhd\`" maximum=${mb} type=expandable\`r\`nselect vdisk file=\`"$vhd\`"\`r\`nattach vdisk" | Set-Content -LiteralPath $dp -Encoding ascii`,
    '  $made = $true',
    '  diskpart /s $dp | Out-Null',
    '  if ($LASTEXITCODE -ne 0) { throw "diskpart failed ($LASTEXITCODE)" }',
    '  $disk = Get-DiskImage -ImagePath $vhd | Get-Disk',
    '  Initialize-Disk -Number $disk.Number -PartitionStyle GPT',
    // Formatted before it gets a letter: a raw partition with a letter makes Windows offer to format it, as NTFS.
    '  $part = New-Partition -DiskNumber $disk.Number -UseMaximumSize',
    "  $part | Format-Volume -DevDrive -FileSystem ReFS -NewFileSystemLabel 'Beluga Dev Drive' -Confirm:$false -Force | Out-Null",
    '  $part | Set-Partition -NewDriveLetter $letter',
    // An attached virtual disk isn't kept across restarts.
    '  $action = New-ScheduledTaskAction -Execute \'powershell.exe\' -Argument ("-NoProfile -WindowStyle Hidden -Command `"Mount-DiskImage -ImagePath \'{0}\'`"" -f $vhd)',
    "  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -RunLevel Highest",
    '  Register-ScheduledTask -TaskName $task -Action $action -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal $principal -Force | Out-Null',
    // Looked at again after a moment: it has to still be the Dev Drive it was made as.
    '  Start-Sleep -Seconds 3',
    '  if ([string](Get-Volume -DriveLetter $letter).FileSystem -ne \'ReFS\') { throw "Windows formatted ${letter}: as something else" }',
    '  fsutil devdrv query "${letter}:" | Out-Null',
    '  if ($LASTEXITCODE -ne 0) { throw "${letter}: is not a Dev Drive" }',
    "  'OK' | Set-Content -LiteralPath $result -Encoding utf8",
    '} catch {',
    '  $why = $_.Exception.Message',
    '  if ($made) {',
    '    Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue',
    '    Dismount-DiskImage -ImagePath $vhd -ErrorAction SilentlyContinue | Out-Null',
    '    Remove-Item -LiteralPath $vhd -Force -ErrorAction SilentlyContinue',
    '  }',
    '  "FAILED: $why" | Set-Content -LiteralPath $result -Encoding utf8',
    '} finally {',
    '  if ($dp) { Remove-Item -LiteralPath $dp -Force -ErrorAction SilentlyContinue }',
    '}',
    '',
  ].join('\r\n');
}

/** How long the administrator prompt and the format may take before Beluga stops waiting (the script itself goes on). */
export const MAKE_WAIT_MS = 15 * 60_000;

/**
 * Make the Dev Drive: Windows asks for an administrator's approval once. Declined (Windows never
 * started the script): nothing was changed, and that is said. Not done in time: it may still be
 * working, so it's never called a decline, and its folder stays for the result it still writes.
 */
export async function makeDevDrive(plan: Extract<DevDrivePlan, { kind: 'make' }>, ps: Ps = powershell): Promise<DevDriveMade> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-devdrive-'));
  const script = path.join(dir, 'make.ps1');
  const result = path.join(dir, 'result.txt');
  let done = false;
  try {
    // With a byte order mark: Windows PowerShell reads a script without one in the system's code page.
    writeFileSync(script, `\ufeff${makeScript(plan, result)}`, 'utf8');
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `"${script}"`].map(quoted).join(', ');
    // Start-Process throws only when the script never started (the prompt declined); -Wait lasts while the prompt is open, then the format.
    const ended = (await ps(`try { Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList ${args}; 'ENDED' } catch { 'DECLINED' }`, MAKE_WAIT_MS).catch(() => '')).trim();
    const said = existsSync(result) ? readFileSync(result, 'utf8').replace(/^\ufeff/, '').trim() : undefined;
    done = ended !== '' || said !== undefined;
    if (said === 'OK') return { ok: true, drive: `${plan.letter}:\\` };
    if (said) return { ok: false, why: `The Dev Drive wasn’t made, and what was started was taken back: ${said.replace(/^FAILED:\s*/, '') || 'Windows didn’t say why'}` };
    if (ended === 'DECLINED') return { ok: false, declined: true, why: DECLINED };
    if (ended === 'ENDED') return { ok: false, why: `Windows stopped before the Dev Drive was ready. Look for drive ${plan.letter}: in Disk Management before you try again.` };
    return { ok: false, why: `Windows may still be making the Dev Drive. Wait a few minutes, then look for drive ${plan.letter}: in Disk Management before you try again.` };
  } finally {
    // Only once the script is known to be done: until then it may still write its result here.
    if (done) rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- moving a project onto it

/** Every file under `dir` with its size, by its path from there. Folders that are links (junctions) are left out, as the copy leaves them. */
async function filesOf(dir: string, rel = '', into = new Map<string, number>()): Promise<Map<string, number>> {
  for (const e of await readdir(path.join(dir, rel), { withFileTypes: true })) {
    const at = path.join(rel, e.name);
    if (e.isDirectory()) await filesOf(dir, at, into);
    else if (!e.isSymbolicLink() || (await stat(path.join(dir, at)).then((s) => s.isFile(), () => false))) into.set(at, (await stat(path.join(dir, at))).size);
  }
  return into;
}

/** Windows' own copy, which keeps each file's times (exit codes below 8: it worked). Run again, it takes only what changed and drops what's gone (the copy is Beluga's own, just made). */
const robocopy = (from: string, to: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn('robocopy', [from, to, '/E', '/COPY:DAT', '/DCOPY:DAT', '/R:1', '/W:1', '/XJ', '/PURGE', '/MT:16', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], { stdio: 'ignore', windowsHide: true });
    child.on('error', reject);
    child.on('exit', (code) => (code !== null && code < 8 ? resolve() : reject(new Error(`Windows couldn’t copy every file (robocopy ${code})`))));
  });

const freeOn = (drive: string): number => {
  const st = statfsSync(drive);
  return st.bavail * st.bsize;
};

export interface MoveDeps {
  readonly copy?: (from: string, to: string) => Promise<void>;
  readonly trash?: (dir: string) => Promise<void>;
  /** Free space on the drive (tests give their own). */
  readonly free?: (drive: string) => number;
  /** Whether the Recycle Bin on `dir`'s drive takes `bytes` (Windows deletes a bigger folder for good). */
  readonly binTakes?: (dir: string, bytes: number) => boolean;
  /** Rename a folder (tests give their own: one that is held). */
  readonly rename?: (from: string, to: string) => Promise<void>;
}

/** The folder couldn't be renamed: something has it open. Nothing was changed. */
export class FolderInUse extends Error {}

/** A rename tried again for a few seconds: a git command passing through holds the folder for an instant only. */
async function renameHeld(from: string, to: string): Promise<void> {
  for (let tries = 6; ; tries--) {
    try {
      return renameSync(from, to);
    } catch (err) {
      if (tries <= 1) throw err;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

/** How many times the copy is brought up to date before the move gives up: the project's worktrees write to it while it copies. */
const COPY_PASSES = 3;

// shortcut: Windows' default Recycle Bin size (5% of the drive) is assumed; a bin set bigger by hand isn't read, so a big old copy is kept rather than deleted.
const binTakes = (dir: string, bytes: number): boolean => {
  const st = statfsSync(path.parse(dir).root);
  return bytes <= st.blocks * st.bsize * 0.05;
};

/** The same files, each the same size. */
const same = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean => a.size === b.size && [...a].every(([rel, size]) => b.get(rel) === size);

/**
 * The workspaces with a run going (by its channel, "ws:<id>") that writes in the project's folder:
 * its main folder, and a git project's worktrees too (their commits land in its .git). A move waits for them, or stops them.
 */
export const runningIn = (project: Pick<Project, 'root' | 'workspaces' | 'plastic'>, busy: ReadonlySet<string>): Project['workspaces'] =>
  project.workspaces.filter((w) => busy.has(`ws:${w.id}`) && (w.path === project.root || !project.plastic?.native));

/** A running program, as Windows lists it. */
export interface Proc {
  readonly pid: number;
  readonly parent: number;
  readonly name: string;
  /** Its program's path and its command line. */
  readonly text: string;
}

/**
 * The programs that name the folder (in their own path or their command line): an editor or an engine
 * opened on it, a dev server started in it. Never Beluga itself or what started it.
 */
// shortcut: a program that only stands in the folder (a shell after `cd`) isn't found: Windows doesn't list where a program stands. The move still says the folder is open; read each program's current folder if that comes up.
export function usersOf(root: string, procs: readonly Proc[], self: number): DevDriveUser[] {
  const own = new Set<number>();
  for (let pid: number | undefined = self; pid !== undefined && !own.has(pid); pid = procs.find((p) => p.pid === pid)?.parent) own.add(pid);
  const flat = (s: string): string => s.replace(/\//g, '\\').toLowerCase();
  const folder = flat(root).replace(/\\+$/, '');
  // The folder itself, not one whose name only starts the same ("game" and "game-2").
  const named = (text: string): boolean => {
    const t = flat(text);
    for (let at = t.indexOf(folder); at >= 0; at = t.indexOf(folder, at + 1)) if (/^(?:[\\"'\s,;]|$)/.test(t.slice(at + folder.length, at + folder.length + 1))) return true;
    return false;
  };
  return procs.filter((p) => !own.has(p.pid) && named(p.text)).map((p) => ({ kind: 'program' as const, name: p.name, pid: p.pid }));
}

/** The programs that have the project's folder in use (Windows only). */
export async function usingFolder(root: string, ps: Ps = powershell): Promise<DevDriveUser[]> {
  if (process.platform !== 'win32') return [];
  const out = await ps("ConvertTo-Json -Compress @{ procs = @(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID } | ForEach-Object { @{ pid = [int]$_.ProcessId; parent = [int]$_.ParentProcessId; name = [string]$_.Name; text = ([string]$_.ExecutablePath + ' ' + [string]$_.CommandLine) } }) }");
  return usersOf(root, (JSON.parse(out) as { procs?: Proc[] }).procs ?? [], process.pid);
}

/** Close programs: one with a window is asked to close (it can still ask to save), one without is ended. */
export async function endPrograms(pids: readonly number[], ps: Ps = powershell): Promise<void> {
  if (!pids.length) return;
  await ps(`foreach ($id in @(${pids.map((n) => Math.trunc(n)).join(', ')})) { $p = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($p) { if ($p.MainWindowHandle -ne 0) { [void]$p.CloseMainWindow() } else { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } } }; Start-Sleep -Seconds 2`);
}

/**
 * The refusal when a program holds the folder and Windows names none (usingFolder finds those that
 * name the folder on their command line; a terminal or an editor that only stands in it is not
 * listed anywhere a quick call can read). It says where the user can look (B2-107).
 */
export const inUseWords = (name: string): string =>
  `A program has ${name} open: often its editor, the game engine, or a terminal standing in the folder. To see which one, open Resource Monitor (Start, type resmon), go to CPU, and type ${name} in Associated Handles. Close that program and try again. Nothing was changed.`;

/** Where a project's old folder waits until the move has worked. */
export const movedAside = (root: string): string => `${root}.beluga-moved`;

/**
 * Move a project's folder onto `drive` ("E:\\"), keeping its path: copied, checked file by file,
 * then swapped for a junction to the copy. A folder something has open is found before the long copy
 * (FolderInUse). Nothing in the project is touched before the copy is
 * checked, and the original is only renamed, then sent to the Recycle Bin. It stays, named as
 * `leftover`, when the bin can't take it or it changed after the copy. Any failure puts it back as
 * it was and removes the copy.
 */
export async function moveOnto(root: string, drive: string, deps: MoveDeps = {}): Promise<DevDriveMoved> {
  const to = path.join(drive, 'Projects', path.basename(root));
  const aside = movedAside(root);
  if (lstatSync(root).isSymbolicLink()) throw new Error(`${root} is a link to another folder already.`);
  if (existsSync(to)) throw new Error(`${to} is already there. Move or rename it, then try again.`);
  if (existsSync(aside)) throw new Error(`${aside} is left from an earlier move. Delete it, then try again.`);
  const undoCopy = (): void => rmSync(to, { recursive: true, force: true });
  const rename = deps.rename ?? renameHeld;
  const inUse = (): FolderInUse => new FolderInUse(inUseWords(path.basename(root)));
  // Asked first, before minutes of copying: a folder that can be renamed (and is, straight back) has nothing open in it.
  await rename(root, aside).catch(() => Promise.reject(inUse()));
  await rename(aside, root).catch(() => Promise.reject(new Error(`${path.basename(root)} couldn’t be put back at its place. It is at ${aside}: close what has it open, then rename it back.`)));
  let files = await filesOf(root);
  const bytes = [...files.values()].reduce((n, size) => n + size, 0);
  const free = (deps.free ?? freeOn)(drive);
  if (bytes + DEV_DRIVE_MARGIN > free) throw new Error(`${drive} has ${formatBytes(free)} free. ${path.basename(root)} needs ${formatBytes(bytes + DEV_DRIVE_MARGIN)}. Nothing was changed.`);
  try {
    // Every file, each the same size. Brought up to date when the project changed while it copied (its worktrees' agents commit into it).
    for (let pass = 1; ; pass++) {
      await (deps.copy ?? robocopy)(root, to);
      files = await filesOf(root);
      if (same(files, await filesOf(to))) break;
      if (pass === COPY_PASSES) throw new Error('The copy isn’t the same as the project');
    }
  } catch (err) {
    undoCopy();
    throw new Error(`${err instanceof Error ? err.message : String(err)}. Nothing was changed.`);
  }
  try {
    await rename(root, aside);
  } catch {
    undoCopy();
    throw inUse();
  }
  try {
    // A junction: no administrator needed, and everything that knows the old path still finds the project.
    symlinkSync(to, root, 'junction');
    if (readdirSync(root).length !== readdirSync(to).length) throw new Error('the link doesn’t open the project');
  } catch (err) {
    rmSync(root, { force: true });
    renameSync(aside, root);
    undoCopy();
    throw new Error(`The project couldn’t be linked from its old place (${err instanceof Error ? err.message : String(err)}). Nothing was changed.`);
  }
  // Too big for the bin, or written to after the copy (an editor saving): kept, so nothing is lost.
  const kept = { to, leftover: aside };
  if (!(deps.binTakes ?? binTakes)(aside, bytes) || !same(files, await filesOf(aside).catch(() => new Map<string, number>()))) return kept;
  return (deps.trash ?? moveToTrash)(aside).then(() => ({ to }), () => kept);
}
