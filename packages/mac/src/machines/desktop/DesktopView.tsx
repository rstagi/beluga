import { useCallback, useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { DesktopStatus } from '@beluga/machines/desktop/model.js';
import { linkHealth } from '@beluga/machines/links.js';
import { ActionsDropdown } from '../../components/SpecMenu.js';
import { Button, Empty, IconButton, Segmented, cx } from '../../components/ui.js';
import { useBeluga, useMachine } from '../../lib/beluga.js';
import { everyWhileShown } from '../../lib/window-active.js';
import { useLinkSample } from '../use-link-sample.js';
import { useMachineView } from '../use-machines.js';
import { type DesktopLook, LOOKS, controlWords, offWords } from './desktop-model.js';
import d from './desktop.module.css';

/**
 * A computer's desktop in Beluga (BLG-1535): Start Desktop, then the picture fits the pane. View
 * Only or Control; who controls it now; clipboard both ways; Send Ctrl+Alt+Del and Full Screen
 * behind •••. The remote desktop resizes to the pane while you control it. The VNC stream comes
 * from this Mac's daemon (src/machines/desktop-bridge.ts), carried over Beluga's link.
 */

const POLL_MS = 3_000;
const RETRY_MS = 1_500;

export function DesktopPanel() {
  const machine = useMachine();
  const { home } = useBeluga();
  if (!machine) return <Empty icon="screenShare" title="No desktop here" detail="A desktop is on a Linux computer’s page." />;
  return <DesktopView key={machine} machine={machine} home={home} />;
}

type Mode = 'view' | 'control';

function DesktopView({ machine, home }: { machine: string; home: SocketClient }) {
  const name = useMachineView(home, machine)?.name ?? 'This computer';
  const sample = useLinkSample(machine);
  const health = sample ? linkHealth(sample, name).state : 'ok';
  const [status, setStatus] = useState<DesktopStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [look, setLook] = useState<DesktopLook>('sharp');
  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const screen = useRef<HTMLDivElement>(null);
  const rfb = useRef<RFB | undefined>(undefined);

  const ask = useCallback(
    (method: 'machines.desktop.status' | 'machines.desktop.start' | 'machines.desktop.stop') =>
      home.call(method, machine).then(
        (st) => {
          setStatus(st as DesktopStatus);
          setError(undefined);
          return st as DesktopStatus;
        },
        (err: unknown) => {
          setError(err instanceof Error ? err.message : String(err));
          return undefined;
        },
      ),
    [home, machine],
  );

  useEffect(() => {
    void ask('machines.desktop.status');
    return everyWhileShown(() => void ask('machines.desktop.status'), POLL_MS);
  }, [ask]);

  const on = status?.state === 'on';
  const password = on ? status.password : undefined;
  const control = Boolean(on && status.control);

  // One viewer per password: the full one while you control it, the view-only one otherwise. A new password connects again.
  useEffect(() => {
    const at = screen.current;
    const url = status?.url;
    if (!on || !at || !password || !url) return;
    let closed = false;
    const viewer = new RFB(at, url, { credentials: { password }, shared: true });
    rfb.current = viewer;
    viewer.scaleViewport = true;
    viewer.background = 'var(--surface-2)';
    viewer.addEventListener('connect', () => {
      setConnected(true);
      setReconnecting(false);
    });
    viewer.addEventListener('disconnect', (e) => {
      setConnected(false);
      if (closed) return;
      // The link dropped: a fresh URL from status, then again.
      setReconnecting(!(e as CustomEvent<{ clean: boolean }>).detail.clean);
      setTimeout(() => !closed && void ask('machines.desktop.status').then(() => !closed && setAttempt((a) => a + 1)), RETRY_MS);
    });
    viewer.addEventListener('clipboard', (e) => void navigator.clipboard?.writeText((e as CustomEvent<{ text: string }>).detail.text).catch(() => undefined));
    return () => {
      closed = true;
      rfb.current = undefined;
      viewer.disconnect();
    };
    // The URL changes at every status; only a new password (or the desktop starting again) needs a new viewer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, password, status?.since, attempt]);

  // View Only stays enforced by the computer (the view-only password); here it also stops sending input.
  useEffect(() => {
    const viewer = rfb.current;
    if (!viewer) return;
    viewer.viewOnly = !control;
    viewer.resizeSession = control;
    viewer.qualityLevel = LOOKS[look].quality;
    viewer.compressionLevel = LOOKS[look].compression;
  }, [control, look, connected]);

  const act = (p: Promise<unknown>): void => {
    setBusy(true);
    void p.finally(() => setBusy(false));
  };
  const start = (): void => act(ask('machines.desktop.start'));
  const setUp = (): void => act(home.call('machines.setup.start', machine, { desktop: true }).then(() => ask('machines.desktop.status')));
  const setMode = (m: Mode): void =>
    act(
      home.call('machines.desktop.control', machine, m === 'control').then(
        (st) => setStatus(st as DesktopStatus),
        (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
      ),
    );
  const pasteHere = (): void => {
    if (!control) return;
    void navigator.clipboard
      ?.readText()
      .then((text) => text && rfb.current?.clipboardPasteFrom(text))
      .catch(() => undefined);
  };

  if (!on) {
    const words = offWords(status, name);
    return (
      <div className={d.pane} data-desktop={machine} data-desktop-state={status?.state ?? 'asking'}>
        <Empty
          icon="screenShare"
          title={words.title}
          detail={error ?? words.detail}
          {...(status && status.state !== 'starting'
            ? {
                action: words.setUp ? (
                  <Button variant="primary" size="small" disabled={busy} onClick={setUp}>
                    Set Up Desktop
                  </Button>
                ) : (
                  <Button variant="primary" size="small" icon="play" disabled={busy} onClick={start} data-desktop-start>
                    {busy ? 'Starting…' : 'Start Desktop'}
                  </Button>
                ),
              }
            : {})}
        />
      </div>
    );
  }

  const linkWord = reconnecting || health === 'lost' ? 'Reconnecting' : health === 'slow' ? 'Slow' : undefined;
  return (
    <div className={d.pane} data-desktop={machine} data-desktop-state="on" data-desktop-mode={control ? 'control' : 'view'}>
      <div className={d.bar}>
        <Segmented<Mode>
          size="small"
          label="Desktop mode"
          value={control ? 'control' : 'view'}
          onChange={setMode}
          options={[
            { value: 'view', label: 'View Only', icon: 'eye' },
            { value: 'control', label: 'Control', icon: 'pointer' },
          ]}
        />
        <span className={d.who} data-desktop-who>
          {controlWords(status)}
        </span>
        {linkWord ? (
          <span className={cx(d.link, linkWord === 'Reconnecting' && d.linkLost)} role="status">
            {linkWord}
          </span>
        ) : null}
        <ActionsDropdown
          items={[
            { label: LOOKS.sharp.label, hint: LOOKS.sharp.hint, checked: look === 'sharp', onSelect: () => setLook('sharp') },
            { label: LOOKS.smooth.label, hint: LOOKS.smooth.hint, checked: look === 'smooth', onSelect: () => setLook('smooth') },
            { label: 'Send Ctrl+Alt+Del', icon: 'command', separate: true, disabled: !control, onSelect: () => rfb.current?.sendCtrlAltDel() },
            { label: 'Full Screen', icon: 'expand', onSelect: () => void screen.current?.requestFullscreen?.().catch(() => undefined) },
            { label: 'Stop Desktop', icon: 'stop', separate: true, onSelect: () => act(ask('machines.desktop.stop')) },
          ]}
        >
          <IconButton size="small" icon="more" label="Desktop Options" />
        </ActionsDropdown>
      </div>
      <div ref={screen} className={cx(d.screen, !connected && d.screenWaiting)} onFocus={pasteHere} data-desktop-screen data-desktop-connected={connected || undefined} />
    </div>
  );
}
