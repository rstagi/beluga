import { useCallback, useEffect, useState } from 'react';
import { Alert } from '../../components/Alert.js';
import { ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { Button, Dot, IconButton } from '../../components/ui.js';
import { Group, Row } from '../../dialogs/settings-controls.js';
import s from '../../dialogs/settings.module.css';
import { endpoint, inApp, webServed } from '../../lib/boot.js';
import { useBeluga } from '../../lib/beluga.js';
import { type DeviceLockAction, type DeviceLockStatus, NOT_AT_DEVICE, actionsFor, deviceLockOffered, lockSentences, parseStatus, suggestedDomain, whatChanges } from './device-lock-model.js';

/**
 * Settings › Factory › Device Lock (BLG-1585), only in the app on the factory's own computer. It
 * runs `beluga factory lock` through the app's native shell (src-tauri/src/factory_lock.rs): reads
 * as this user, changes under the system's own administrator prompt. Beluga never sees the
 * password, the daemon gets no method, and the command itself refuses a session that isn't at the
 * device (ssh, the remote Desktop), so this page can't weaken it.
 */

interface LockRun {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

async function run(action: DeviceLockAction | 'status', domain?: string): Promise<LockRun> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<LockRun>('factory_lock', { action, ...(domain ? { domain } : {}) });
}

const day = (ms: number): string => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** Whether this window may show the page at all: the app, on its own daemon over 127.0.0.1. */
export function useDeviceLockOffered(): boolean {
  const { machine } = useBeluga();
  const [offered, setOffered] = useState(false);
  useEffect(() => {
    if (!inApp() || webServed() || machine) return setOffered(false);
    let live = true;
    void endpoint()
      .then((e) => (deviceLockOffered({ inApp: inApp(), webServed: webServed(), ...(machine ? { machine } : {}), endpointUrl: e.url }) ? run('status') : undefined))
      .then((r) => live && setOffered(Boolean(r && parseStatus(r.out)?.factory)))
      .catch(() => live && setOffered(false));
    return () => {
      live = false;
    };
  }, [machine]);
  return offered;
}

export function DeviceLockSettings() {
  const offered = useDeviceLockOffered();
  const [status, setStatus] = useState<DeviceLockStatus>();
  const [domain, setDomain] = useState('');
  const [asking, setAsking] = useState<DeviceLockAction>();
  const [said, setSaid] = useState<string>();
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const st = parseStatus((await run('status')).out);
    setStatus(st);
    if (st) setDomain((d) => d || suggestedDomain(st.tailscale.login));
  }, []);
  useEffect(() => {
    if (offered) void refresh().catch((err: unknown) => setSaid(String(err)));
  }, [offered, refresh]);

  if (!offered) return <Group title="Device Lock">{<Row label="Device Lock" detail="To change it, use Beluga on the device itself." />}</Group>;
  if (!status) return <Group title="Device Lock">{<Row label="Device Lock" detail="Reading the lock…" />}</Group>;

  const actions = actionsFor(status, offered);
  const go = async (action: DeviceLockAction): Promise<void> => {
    setAsking(undefined);
    setBusy(true);
    setSaid(undefined);
    try {
      const r = await run(action, action === 'lock' ? domain : undefined);
      if (action === 'check') {
        const findings = (JSON.parse(r.out.trim() || '{}') as { findings?: Array<{ what: string; line: string }> }).findings ?? [];
        setSaid(findings.length ? findings.map((f) => `${f.what}\n${f.line}`).join('\n\n') : 'Nothing listens beyond the tailnet.');
      } else setSaid((r.code === 0 ? r.out : r.err || r.out).trim() || (r.code === 0 ? 'Done.' : 'It didn’t work.'));
      await refresh();
    } catch (err) {
      setSaid(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const locked = status.lock.state !== 'none';
  const more: ActionItem[] = [
    ...(actions.includes('harden') ? [{ label: 'Harden…', icon: 'lock' as const, onSelect: () => setAsking('harden') }] : []),
    ...(actions.includes('unlock') ? [{ label: 'Remove the Lock…', icon: 'x' as const, danger: true, separate: true, onSelect: () => setAsking('unlock') }] : []),
  ];
  const ts = status.tailscale;
  return (
    <>
      <Group title="Device Lock">
        <Row label={locked ? 'Locked' : 'Not locked'} detail={lockSentences(status, day)} />
        <Row label="Tailscale here" detail={ts.connected ? `Connected${ts.tailnet ? ` to ${ts.tailnet}` : ''}${ts.login ? ` as ${ts.login}` : ''}.` : `Not connected. ${ts.why ?? ''}`.trim()}>
          <Dot tone={ts.connected ? 'ok' : 'warn'} />
        </Row>
        {status.lock.problem ? <Row label="Problem" detail={status.lock.problem} /> : null}
        {!status.here.atDevice ? <Row label="Not this screen" detail={`${NOT_AT_DEVICE} This is ${status.here.why}.`} /> : null}
        {!locked && actions.includes('lock') ? (
          <Row label="Company domain" detail="Members whose Tailscale login is at this domain get in. Separate more than one with commas.">
            <input className={s.text} aria-label="Company domain" value={domain} placeholder="company.com" onChange={(e) => setDomain(e.target.value)} disabled={busy} />
          </Row>
        ) : null}
        {status.platform !== 'linux' && status.here.atDevice ? <Row label="On this system" detail="Open a terminal here with administrator rights and run: sudo beluga factory lock --tailscale --domain company.com" /> : null}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '8px 0' }}>
          {more.length ? (
            <ActionsDropdown items={more}>
              <IconButton icon="more" label="More for the device lock" />
            </ActionsDropdown>
          ) : null}
          {actions.includes('check') ? (
            <Button variant={locked ? 'primary' : 'plain'} disabled={busy} onClick={() => void go('check')}>
              Check the Device
            </Button>
          ) : null}
          {!locked && actions.includes('lock') ? (
            <Button variant="primary" disabled={busy || !domain.trim()} onClick={() => setAsking('lock')}>
              Lock This Factory…
            </Button>
          ) : null}
        </div>
        {said ? (
          <div className={s.note} style={{ whiteSpace: 'pre-wrap' }} role="status">
            {said}
          </div>
        ) : null}
      </Group>
      {asking ? (
        <Alert
          title={asking === 'lock' ? 'Lock this factory?' : asking === 'harden' ? 'Harden this device?' : 'Remove the lock?'}
          message={whatChanges(asking, domain.trim())}
          tone={asking === 'unlock' ? 'danger' : 'caution'}
          confirm={{ label: asking === 'lock' ? 'Lock' : asking === 'harden' ? 'Harden' : 'Remove the Lock', destructive: asking === 'unlock', onClick: () => void go(asking) }}
          onCancel={() => setAsking(undefined)}
        />
      ) : null}
    </>
  );
}
