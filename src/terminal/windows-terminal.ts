import { readFileSync } from 'node:fs';

/**
 * The shell Windows Terminal opens by default (BLG-1443): a Windows PC's own terminal is that one,
 * so Beluga's terminal there opens the same program. Read from Windows Terminal's settings.json
 * (the Store build, its Preview, or an unpackaged one): its defaultProfile, and that profile's
 * commandline, else its source (PowerShell 7 is a dynamic profile with no commandline). A profile
 * that isn't a program on this PC (WSL, Azure Cloud Shell, one with arguments it would need) gives
 * nothing, and the usual PowerShell order picks instead.
 */

/** Windows Terminal's own profiles, by guid: they carry no commandline in a fresh settings.json. */
const BUILT_IN: Readonly<Record<string, 'powershell' | 'cmd'>> = {
  '{61c54bbd-c2c6-5271-96e7-009a87ff44bf}': 'powershell',
  '{0caa0dad-35be-5f56-a8ff-afceeeaa6101}': 'cmd',
};

interface Profile {
  readonly guid?: unknown;
  readonly name?: unknown;
  readonly commandline?: unknown;
  readonly source?: unknown;
  readonly hidden?: unknown;
}

/** Where Windows Terminal keeps settings.json, most used first. */
export function windowsTerminalSettings(env: NodeJS.ProcessEnv): string[] {
  const local = env.LOCALAPPDATA;
  if (!local) return [];
  return [
    `${local}\\Packages\\Microsoft.WindowsTerminal_8wekyb3d8bbwe\\LocalState\\settings.json`,
    `${local}\\Packages\\Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe\\LocalState\\settings.json`,
    `${local}\\Microsoft\\Windows Terminal\\settings.json`,
  ];
}

/** settings.json is JSON with comments and trailing commas: both go, strings kept as they are. */
export function parseJsonc(text: string): unknown {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
      out += text.slice(start, i + 1);
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i < 0) break;
      i++;
    } else out += ch;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** `%SystemRoot%\…` with this PC's variables (names are any case on Windows). */
function expand(text: string, env: NodeJS.ProcessEnv): string {
  const lower = Object.fromEntries(Object.entries(env).map(([k, v]) => [k.toLowerCase(), v]));
  return text.replace(/%([^%]+)%/g, (all, name: string) => lower[name.toLowerCase()] ?? all);
}

/** The program a commandline starts, when it starts it with no arguments (else its arguments would be lost). */
function programOf(commandline: string, env: NodeJS.ProcessEnv): string | undefined {
  const line = expand(commandline.trim(), env);
  const quoted = /^"([^"]+)"\s*$/.exec(line);
  if (quoted) return quoted[1];
  if (line.startsWith('"')) return undefined;
  return /\s/.test(line) && !/\.exe$/i.test(line) ? undefined : line;
}

/** The program for a profile, or nothing when it isn't one Beluga can start as it is. */
function profileProgram(p: Profile, env: NodeJS.ProcessEnv, exists: (file: string) => boolean, onPath: (name: string) => string | undefined): string | undefined {
  const system = env.SystemRoot ?? 'C:\\Windows';
  const programs = env.ProgramFiles ?? 'C:\\Program Files';
  const commandline = typeof p.commandline === 'string' ? p.commandline : undefined;
  if (commandline) {
    const file = programOf(commandline, env);
    if (!file) return undefined;
    // "pwsh.exe", "powershell.exe", "cmd.exe": found on PATH, as Windows Terminal finds them.
    if (!/[\\/]/.test(file)) return onPath(file);
    return exists(file) ? file : undefined;
  }
  if (p.source === 'Windows.Terminal.PowershellCore') {
    const pwsh = `${programs}\\PowerShell\\7\\pwsh.exe`;
    return exists(pwsh) ? pwsh : onPath('pwsh.exe');
  }
  const builtIn = typeof p.guid === 'string' ? BUILT_IN[p.guid.toLowerCase()] : undefined;
  if (builtIn === 'powershell') return `${system}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
  if (builtIn === 'cmd') return env.ComSpec ?? env.COMSPEC ?? `${system}\\System32\\cmd.exe`;
  return undefined;
}

/** The program of Windows Terminal's default profile in one settings.json text, or nothing. */
export function defaultProfileProgram(text: string, env: NodeJS.ProcessEnv, exists: (file: string) => boolean, onPath: (name: string) => string | undefined = () => undefined): string | undefined {
  let settings: { defaultProfile?: unknown; profiles?: unknown };
  try {
    settings = parseJsonc(text) as typeof settings;
  } catch {
    return undefined;
  }
  if (!settings || typeof settings !== 'object') return undefined;
  const raw = settings.profiles;
  const list = (Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as { list?: unknown }).list) ? (raw as { list: unknown[] }).list : []) as Profile[];
  const wanted = typeof settings.defaultProfile === 'string' ? settings.defaultProfile.toLowerCase() : undefined;
  if (!wanted) return undefined;
  // defaultProfile is a guid, or (in older files) a profile's name.
  const profile = list.find((p) => p && typeof p === 'object' && ((typeof p.guid === 'string' && p.guid.toLowerCase() === wanted) || (typeof p.name === 'string' && p.name.toLowerCase() === wanted)));
  return profileProgram(profile ?? { guid: wanted }, env, exists, onPath);
}

/** `name` in a folder of PATH, as Windows finds a program. */
export function onWindowsPath(env: NodeJS.ProcessEnv, exists: (file: string) => boolean): (name: string) => string | undefined {
  const folders = (env.Path ?? env.PATH ?? '').split(';').filter(Boolean);
  return (name) => folders.map((f) => `${f.replace(/\\$/, '')}\\${name}`).find(exists);
}

/** Windows Terminal's default shell on this PC, or nothing (not installed, never set, not a program). */
export function windowsTerminalShell(env: NodeJS.ProcessEnv, exists: (file: string) => boolean, read: (file: string) => string = (f) => readFileSync(f, 'utf8')): string | undefined {
  for (const file of windowsTerminalSettings(env)) {
    let text: string;
    try {
      text = read(file);
    } catch {
      continue;
    }
    return defaultProfileProgram(text, env, exists, onWindowsPath(env, exists));
  }
  return undefined;
}
