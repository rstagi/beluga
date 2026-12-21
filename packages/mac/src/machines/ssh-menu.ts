import { useEffect, useState } from 'react';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { SshAccess, SshStatus } from '@beluga/machines/ssh-access.js';
import type { ActionItem } from '../components/SpecMenu.js';

/**
 * A computer's ••• rows for real ssh (BLG-1531): Open SSH in Terminal and Copy SSH Command. The
 * first time, ssh doesn't know Beluga's hosts yet: Let ssh Use Beluga's Hosts adds the one Include
 * line to ~/.ssh/config (your yes), and Copy SSH Command copies a command that works without it.
 */

export interface SshMenuDeps {
  readonly client: SocketClient;
  readonly machine: { readonly id: string; readonly name: string };
  readonly status: SshStatus | undefined;
  /** A line under the computer's row. */
  readonly say: (text: string) => void;
  /** Its status changed (Include added). */
  readonly changed: () => void;
}

/** Beluga's ssh hosts and the Include line, read when the settings open. */
export function useSshStatus(client: SocketClient): [SshStatus | undefined, () => void] {
  const [status, setStatus] = useState<SshStatus>();
  const [n, setN] = useState(0);
  useEffect(() => void client.call('machines.ssh.status').then((s) => setStatus(s as SshStatus), () => setStatus(undefined)), [client, n]);
  return [status, () => setN((x) => x + 1)];
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function setUp(d: SshMenuDeps, include: boolean): Promise<SshAccess | undefined> {
  try {
    const access = (await d.client.call('machines.ssh.setUp', d.machine.id, include)) as SshAccess;
    if (access.problem) d.say(access.problem);
    return access;
  } catch (err) {
    d.say(`Couldn’t set up SSH for ${d.machine.name}: ${errorText(err)}`);
    return undefined;
  }
}

async function openTerminal(d: SshMenuDeps, include: boolean): Promise<void> {
  const access = await setUp(d, include);
  if (!access) return;
  if (include) d.changed();
  if (access.problem && !access.sshd) return;
  const { inApp } = await import('../lib/boot.js');
  // Terminal opens ssh:// links with ssh, which reads ~/.ssh/config and so Beluga's hosts.
  if (inApp()) {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(`ssh://${encodeURIComponent(access.user)}@${access.host}`).catch((err: unknown) => d.say(`Couldn’t open Terminal: ${errorText(err)}. Type ${access.command} instead.`));
  }
  if (!access.problem) d.say(`ssh ${access.host} works in any terminal now.`);
}

async function copyCommand(d: SshMenuDeps): Promise<void> {
  const access = await setUp(d, false);
  if (!access) return;
  const { copyText } = await import('../lib/copy.js');
  await copyText(access.command);
  if (!access.problem) d.say(`Copied: ${access.command}`);
}

/** The rows, for a computer's ••• menu. */
export function sshRows(d: SshMenuDeps): ActionItem[] {
  const included = d.status?.included === true;
  return [
    included
      ? { label: 'Open SSH in Terminal', icon: 'terminal', separate: true, onSelect: () => void openTerminal(d, false) }
      : { label: 'Let ssh Use Beluga’s Hosts', hint: 'Adds one Include line to ~/.ssh/config', icon: 'terminal', separate: true, onSelect: () => void openTerminal(d, true) },
    { label: 'Copy SSH Command', icon: 'copy', onSelect: () => void copyCommand(d) },
  ];
}
