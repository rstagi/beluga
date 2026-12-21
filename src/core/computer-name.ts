import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { upFirst, YOUR_COMPUTER } from '../shared/assistant.js';
import { loadSettings } from './settings.js';

/** This computer's name as people know it ("Kayra’s MacBook Pro"): the one set in `beluga setup`, its Sharing name, else its host name. */
let named: string | undefined;
export function computerName(): string {
  if (named) return named;
  named = loadSettings().computerName;
  if (named) return named;
  try {
    if (process.platform === 'darwin') named = execFileSync('scutil', ['--get', 'ComputerName'], { windowsHide: true, encoding: 'utf8', timeout: 2_000 }).trim() || undefined;
  } catch {
    // no scutil: the host name will do
  }
  named ??= os.hostname().replace(/\.local$/, '').replace(/-/g, ' ') || upFirst(YOUR_COMPUTER);
  return named;
}

/** Renamed (from your app, or Settings): read again next time. */
export function forgetComputerName(): void {
  named = undefined;
}
