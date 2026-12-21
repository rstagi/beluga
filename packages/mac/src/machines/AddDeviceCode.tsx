import { useEffect, useRef, useState } from 'react';
import type { ComputerOffer } from '@beluga/machines/enroll.js';
import type { InviteInfo } from '@beluga/machines/invite.js';
import type { MachinePlatform } from '@beluga/machines/machines.js';
import { Button } from '../components/ui.js';
import { useBeluga } from '../lib/beluga.js';
import c from './machines.module.css';

/**
 * Add a Computer › Show a Code Here Instead (BLG-1404): this app shows a code, typed on the new device
 * in I Already Use Beluga. Once typed there, this app dials the new device's pairing and its four
 * pictures come here to check, as with any other way.
 */

interface InviteStatus {
  readonly open?: InviteInfo;
  readonly arrived?: { readonly name: string; readonly platform: MachinePlatform; readonly offer?: ComputerOffer; readonly problem?: string };
}

const POLL_MS = 1_000;
const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/^Error:\s*/, '');

export function ShowCode({ onOffer, onBack }: { readonly onOffer: (offer: ComputerOffer) => void; readonly onBack: () => void }) {
  const { client } = useBeluga();
  const [status, setStatus] = useState<InviteStatus>({});
  const [problem, setProblem] = useState<string>();
  const [starting, setStarting] = useState(true);
  const handed = useRef(false);
  // The poll runs in the first render's closure: it reads whether a code is still opening from here.
  const opening = useRef(true);

  const open = (): void => {
    setProblem(undefined);
    setStarting(true);
    opening.current = true;
    const opened = (): void => {
      opening.current = false;
      setStarting(false);
    };
    void client.call('machines.invite.start').then(
      (info) => (setStatus({ open: info as InviteInfo }), opened()),
      (err: unknown) => (setProblem(words(err)), opened()),
    );
  };

  useEffect(() => {
    open();
    const timer = setInterval(() => {
      void client.call('machines.invite.status').then((st) => {
        if (handed.current || opening.current) return;
        const next = st as InviteStatus;
        if (next.arrived?.offer) {
          handed.current = true;
          onOffer(next.arrived.offer);
          return;
        }
        setStatus(next);
      }, () => undefined);
    }, POLL_MS);
    return () => {
      clearInterval(timer);
      if (!handed.current) void client.call('machines.invite.cancel').catch(() => undefined);
    };
    // Opens once, for as long as this shows.
  }, [client]);

  const { open: code, arrived } = status;
  const line = problem ?? arrived?.problem;
  return (
    <div className={c.add}>
      <div className={c.addTitle}>Type this code on your other device</div>
      {arrived && !arrived.problem ? (
        <div className={c.joinHint}>{arrived.name} typed the code. Getting its pictures…</div>
      ) : code ? (
        <>
          <div className={c.joinCode} aria-label="Code to type on your other device">
            {code.code}
          </div>
          <ol className={c.howTo}>
            <li>
              On your other Mac or PC, open Beluga and click <b>I Already Use Beluga</b> (already signed in there? Sign out in its Settings › Account first).
            </li>
            <li>
              Click <b>Type a Code</b>, and type this code.
            </li>
          </ol>
          <div className={c.kind}>{code.ready ? 'It works once, for 10 minutes.' : 'Getting the code ready…'}</div>
        </>
      ) : line ? null : (
        <div className={c.joinHint}>{starting ? 'Getting a code…' : 'The code has closed.'}</div>
      )}
      {line ? (
        <div className={c.joinHint} role="alert">
          {line}
        </div>
      ) : null}
      <div className={c.addRow}>
        {!code && !starting && (!arrived || arrived.problem) ? (
          <Button variant="quiet" onClick={open}>
            New Code
          </Button>
        ) : null}
        <span className={c.grow} />
        <Button variant="quiet" onClick={onBack}>
          Back
        </Button>
      </div>
    </div>
  );
}
