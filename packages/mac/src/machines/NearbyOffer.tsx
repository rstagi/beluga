import { useEffect, useRef, useState } from 'react';
import type { ComputerOffer } from '@beluga/machines/enroll.js';
import type { MachineView } from '@beluga/machines/machines.js';
import type { NearbyView } from '@beluga/machines/nearby.js';
import { FormSheet } from '../components/FormSheet.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { everyWhileShown } from '../lib/window-active.js';
import { addingHere } from './adding-here.js';
import { refreshMachines } from './use-machines.js';
import c from './machines.module.css';

/**
 * A new device of yours on this network (BLG-1398): one that opened I Already Use Beluga. This app
 * offers to add it, unasked. You pick the four pictures it shows out of three sets (so a device you
 * can't see can't be added by a blind click), then it joins once Allow is pressed on it too.
 */

const POLL_MS = 4_000;
/** Not Now keeps a device's offer away this long; any offer, a little while (so one network can't keep asking). */
const SNOOZE_MS = 10 * 60_000;
const QUIET_MS = 60_000;

type Stage = { readonly at: 'ask' } | { readonly at: 'pick'; readonly offer: ComputerOffer } | { readonly at: 'adding'; readonly offer: ComputerOffer };

const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/^Error:\s*/, '');
/** Who it is, kept across its pairings: each new one (every 10 minutes) gets a new id, so Not Now goes by this. */
const deviceKey = (n: NearbyView): string => `${n.platform}:${n.name}`;
const kindWord = (p: NearbyView['platform']): string => (p === 'macos' ? 'Mac' : p === 'windows' ? 'PC' : 'Linux computer');

export function NearbyOffer() {
  const { client } = useBeluga();
  const [found, setFound] = useState<NearbyView>();
  const [stage, setStage] = useState<Stage>({ at: 'ask' });
  const snoozed = useRef(new Map<string, number>());
  const quietUntil = useRef(0);
  const busy = useRef(false);

  useEffect(
    () =>
      everyWhileShown(() => {
        if (busy.current) return;
        // Add a Computer lists them itself while it's open (BLG-1404).
        if (addingHere.active()) return setFound(undefined);
        void client.call('machines.nearby.list').then((list) => {
          if (busy.current || addingHere.active()) return;
          const now = Date.now();
          const next = now < quietUntil.current ? undefined : (list as NearbyView[]).find((n) => (snoozed.current.get(deviceKey(n)) ?? 0) < now);
          setFound((was) => (was?.id === next?.id ? was : next));
        }, () => undefined);
      }, POLL_MS),
    [client],
  );

  if (!found) return null;
  const close = (snooze: boolean): void => {
    if (snooze) {
      snoozed.current.set(deviceKey(found), Date.now() + SNOOZE_MS);
      quietUntil.current = Date.now() + QUIET_MS;
    }
    if (stage.at !== 'ask') void client.call('machines.join.cancel').catch(() => undefined);
    busy.current = false;
    setStage({ at: 'ask' });
    setFound(undefined);
  };

  if (stage.at === 'ask') {
    return (
      <FormSheet
        title={`Add “${found.name}”?`}
        icon="link"
        intro={`A ${kindWord(found.platform)} on this network wants to join your devices. Add it only if you are setting it up now.`}
        submitLabel="Add…"
        cancelLabel="Not Now"
        onSubmit={async () => {
          busy.current = true;
          try {
            const offer = (await client.call('machines.nearby.add', found.id)) as ComputerOffer;
            setStage({ at: 'pick', offer });
          } catch (err) {
            busy.current = false;
            return words(err);
          }
        }}
        onCancel={() => close(true)}
      />
    );
  }

  const { offer } = stage;
  if (stage.at === 'adding') {
    return <FormSheet title={`Adding “${offer.name}”`} icon="link" intro={`Press Allow on ${offer.name} to finish.`} submitLabel="Join" hideSubmit cancelLabel="Cancel" onSubmit={() => undefined} onCancel={() => close(false)} />;
  }
  const choose = (pictures: string): void => {
    if (pictures !== offer.fingerprint) {
      toast(client, `Those aren’t the pictures ${offer.name} shows, so it wasn’t added.`, 'warn');
      close(true);
      return;
    }
    setStage({ at: 'adding', offer });
    void client.call('machines.join.approve').then(
      (added) => {
        toast(client, `Added ${(added as MachineView).name ?? offer.name} to your devices.`, 'success');
        refreshMachines(client);
        busy.current = false;
        setStage({ at: 'ask' });
        setFound(undefined);
      },
      (err: unknown) => {
        toast(client, words(err), 'error');
        busy.current = false;
        setStage({ at: 'ask' });
        setFound(undefined);
      },
    );
  };
  return (
    <FormSheet title="Which Pictures Does It Show?" icon="link" intro={`Look at ${offer.name}’s screen, and pick the four pictures it shows.`} submitLabel="Join" hideSubmit cancelLabel="Cancel" onSubmit={() => undefined} onCancel={() => close(false)}>
      <div className={c.choices}>
        {(offer.choices ?? [offer.fingerprint]).map((pictures) => (
          <button key={pictures} type="button" className={c.choice} aria-label={`Fingerprint ${pictures}`} onClick={() => choose(pictures)}>
            {pictures}
          </button>
        ))}
      </div>
    </FormSheet>
  );
}
