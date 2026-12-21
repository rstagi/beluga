import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * The tar to run. On Windows, the tar.exe Windows ships (bsdtar, in System32 since Windows 10) by its
 * full path: Git for Windows puts GNU tar first on PATH in Git Bash, the shell agents use, and GNU tar
 * reads `C:\…` as host `C` and path `\…` ("Cannot connect to C: resolve failed").
 * shortcut: without System32\tar.exe (never on a supported Windows) it falls back to the PATH tar, which may be GNU's.
 */
export function tarCommand(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, exists: (file: string) => boolean = existsSync): string {
  if (platform !== 'win32') return 'tar';
  const own = path.win32.join(env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'tar.exe');
  return exists(own) ? own : 'tar';
}
