import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * A project's variables on the factory (BLG-1574), set once by an admin so members' work doesn't each
 * send its own: one variable at a time, or a whole .env pasted. Kept 0600 in the factory's folder
 * (project-env/<project>.env), given to every run of that project as its environment. Only names
 * leave this file: never a value in an answer, a log, a state snapshot or the phone. Everyone whose
 * work runs on the factory can read them (the page says so).
 */

const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_VARS = 500;

/** A .env's lines as variables (comments, blanks and `export ` left out; quotes taken off). */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, '');
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!KEY.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

const quote = (v: string): string => (/^[A-Za-z0-9_./:@-]*$/.test(v) ? v : `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`);
const unquoteNewlines = (vars: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, v.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\')]));

export class ProjectEnv {
  constructor(private readonly dir: string) {}

  private file(projectId: string): string {
    return path.join(this.dir, 'project-env', `${projectId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120)}.env`);
  }

  private read(projectId: string): Record<string, string> {
    try {
      return unquoteNewlines(parseDotenv(readFileSync(this.file(projectId), 'utf8')));
    } catch {
      return {};
    }
  }

  private write(projectId: string, vars: Record<string, string>): void {
    const file = this.file(projectId);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const body = Object.entries(vars)
      .slice(0, MAX_VARS)
      .map(([k, v]) => `${k}=${quote(v)}`)
      .join('\n');
    writeFileSync(`${file}.tmp`, `${body}\n`, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  /** The names set for a project, never their values. */
  names(projectId: string): string[] {
    return Object.keys(this.read(projectId));
  }

  /** Set one ('' or undefined removes it). */
  set(projectId: string, name: string, value: string | undefined): void {
    if (!KEY.test(name)) throw new Error(`${name.slice(0, 60)} isn’t a variable name.`);
    const { [name]: _had, ...rest } = this.read(projectId);
    this.write(projectId, value ? { ...rest, [name]: value } : rest);
  }

  /** A whole .env pasted: its variables added (a name already there is replaced). Answers the names. */
  importText(projectId: string, text: string): string[] {
    const vars = parseDotenv(text);
    this.write(projectId, { ...this.read(projectId), ...vars });
    return Object.keys(vars);
  }

  /** What a run of this project gets in its environment. */
  envFor(projectId: string): Record<string, string> {
    return this.read(projectId);
  }
}
