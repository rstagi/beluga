import { useState } from 'react';
import { type FactoryView, type JoinRequest, type Member, lockLine, mayChangeRole } from '@beluga/shared/factory.js';
import { Alert } from '../../components/Alert.js';
import { Icon } from '../../components/Icon.js';
import { ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { Button, IconButton } from '../../components/ui.js';
import { Group, Row, Switch } from '../../dialogs/settings-controls.js';
import { useBeluga } from '../../lib/beluga.js';
import { useClock } from '../../lib/window-active.js';
import { PresenceDot } from '../../network/Avatars.js';
import { useFactories } from '../join/factories.js';
import { factoryLine, roleWord } from '../join/factory-words.js';
import { SignInRows } from '../join/JoinFactory.js';
import { FactorySheets, type FactorySheet } from '../page/FactorySheets.js';
import { InviteSheet } from '../page/InviteSheet.js';
import { OwnSignOut, runnerLine } from '../page/own-sign-out.js';
import { howLong } from '../page/page-model.js';
import { slackMenuItem } from '../page/slack.js';
import { useFactoryCall, useYouIn } from '../page/use-factory-call.js';
import { showFactoryWork } from '../sidebar/show-work.js';
import { setFactoryPane } from './open-settings.js';
import { runnerPorts } from '@beluga/shared/factory-models.js';
import { factoryModelsRow, useModelsHere } from '../../machines/models-here.js';
import s from '../../dialogs/settings.module.css';
import c from '../../machines/machines.module.css';

/**
 * Settings › Your Computers › a factory (BLG-1588): its own pane, built with Settings' rows and
 * groups. People (presence, role as a value, Invite People… the one main action, join requests,
 * Make Admin or Member and Remove… behind •••), My Sign-Ins There, and for admins its own sign-ins
 * and models, how much runs at once, Upkeep, Set Up, Slack, the mailbox and the lock's line.
 * The longer controls open the sheets they always had.
 */
export function FactorySettings({ id }: { readonly id: string }) {
  const factory = useFactories().find((f) => f.id === id);
  return (
    <>
      <div className={c.head}>
        <Button variant="quiet" icon="back" onClick={() => setFactoryPane(undefined)}>
          Your Computers
        </Button>
      </div>
      {factory ? <Pane factory={factory} /> : <div className={s.note}>You aren’t in this factory any more.</div>}
    </>
  );
}

const day = (ms: number): string => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

function Pane({ factory }: { readonly factory: FactoryView }) {
  const call = useFactoryCall();
  const { ui } = useBeluga();
  const you = useYouIn(factory);
  const admin = factory.you.role === 'admin';
  const [inviting, setInviting] = useState(false);
  const [sheet, setSheet] = useState<FactorySheet>();
  const [leaving, setLeaving] = useState(false);
  const lock = lockLine(factory.lock, day);
  const leave = (): void => {
    setLeaving(false);
    setFactoryPane(undefined);
    void call('factory.leave', [factory.id], `You left ${factory.name}.`);
  };
  const more: ActionItem[] = [
    { label: 'Show in Sidebar', icon: 'rows', onSelect: () => (setFactoryPane(undefined), showFactoryWork(ui, factory.id)) },
    ...(admin ? [{ label: 'Rename…', icon: 'pencil' as const, onSelect: () => setSheet('rename') }, { label: `Update Beluga on ${factory.name}`, icon: 'download' as const, onSelect: () => void call('factory.update', [factory.id], `${factory.name} is updating.`) }] : []),
    { label: `Leave ${factory.name}…`, icon: 'x', danger: true, separate: true, onSelect: () => setLeaving(true) },
  ];
  return (
    <div data-factory-settings={factory.id}>
      <Group>
        <div className={c.head}>
          <span className={c.mark}>
            <Icon name="factory" size={18} />
          </span>
          <div className={c.headText}>
            <div>
              <b>{factory.name}</b> · {roleWord(factory.you.role)}
            </div>
            <div>{factoryLine(factory)}</div>
          </div>
          <Button variant="primary" icon="plus" onClick={() => setInviting(true)} disabled={!admin} title={admin ? undefined : 'Admins invite people'}>
            Invite People…
          </Button>
          <ActionsDropdown items={more}>
            <IconButton icon="more" label={`More for ${factory.name}`} />
          </ActionsDropdown>
        </div>
        {lock ? <Row label="Device Lock" detail={factory.lock?.problem ? `${lock} ${factory.lock.problem}` : lock} /> : null}
      </Group>

      {admin && factory.requests.length ? (
        <Group title="Asking to Join">
          {factory.requests.map((r) => (
            <RequestRow key={r.peerId} factory={factory} request={r} />
          ))}
        </Group>
      ) : null}

      <Group title="People">
        {factory.members.map((m) => (
          <MemberRow key={m.peerId} factory={factory} member={m} you={you} />
        ))}
      </Group>

      <Group title="My Sign-Ins There">
        <div style={{ padding: '10px 14px' }}>
          <div className={s.rowDetail} style={{ marginBottom: 8 }}>
            Work you start there can run with your own sign-in.
          </div>
          <SignInRows factory={factory} />
        </div>
      </Group>

      {admin ? (
        <Group title={`${factory.name}’s Own Sign-Ins and Models`}>
          {factory.runners.length ? (
            factory.runners.map((r) => (
              <Row key={r.id} label={r.label} detail={runnerLine(r)}>
                <OwnSignOut factory={factory} runner={r} />
              </Row>
            ))
          ) : (
            <Row label="None Yet" detail="Work there runs with each person’s own sign-in." />
          )}
          <Row label="Add a Sign-In or a Local Model" detail="What anyone’s work there can run with, besides their own sign-in.">
            <Button onClick={() => setSheet('runners')}>Add…</Button>
          </Row>
        </Group>
      ) : null}

      {admin ? (
        <Group title="How It Runs">
          <Row label="How Much Runs at Once" detail={`${factory.limits.running} at once, ${factory.limits.perMember} for each person. More waits in the queue.`}>
            <Button onClick={() => setSheet('limits')}>Change…</Button>
          </Row>
          <Row label="Upkeep" detail={factory.health?.line ?? 'Cleaning up finished work, backups, free disk and updates.'}>
            <Button onClick={() => setSheet('upkeep')}>Change…</Button>
          </Row>
          <Row label="Set Up" detail="Projects, tools and what each project needs there.">
            <Button onClick={() => setSheet('setup')}>Set Up…</Button>
          </Row>
          <Row label="Slack" detail={factory.slack.connected ? `Runs members’ mentions${factory.slack.team ? ` in ${factory.slack.team}` : ''}.` : 'Run members’ Slack mentions there when they say so, or while their computers are off.'}>
            <Switch on={factory.slack.connected} label="Slack" onChange={() => slackMenuItem(factory, call).onSelect?.()} />
          </Row>
        </Group>
      ) : (
        <Group title="How It Runs">
          <Row label="Set Up" detail="Projects, tools and what each project needs there.">
            <Button onClick={() => setSheet('setup')}>Set Up…</Button>
          </Row>
        </Group>
      )}

      <ModelsHereGroup factory={factory} />

      <Group title="Mailbox">
        <Row label="Mailbox for Outside Friends" detail={factory.drop?.on ? (factory.drop.mine ? 'Your messages wait there while you’re offline.' : 'Off for you.') : `${factory.name}’s admins haven’t turned this on.`}>
          <Button onClick={() => setSheet('mailbox')}>Change…</Button>
        </Row>
      </Group>

      {inviting ? <InviteSheet factory={factory} close={() => setInviting(false)} /> : null}
      {sheet ? <FactorySheets factory={factory} sheet={sheet} close={() => setSheet(undefined)} /> : null}
      {leaving ? (
        <Alert
          title={`Leave ${factory.name}?`}
          message="You stop seeing its chats, plans and queue, and your work there stops. A teammate can invite you again."
          tone="danger"
          confirm={{ label: 'Leave', destructive: true, onClick: leave }}
          onCancel={() => setLeaving(false)}
        />
      ) : null}
    </div>
  );
}

/** Its own local models in this Mac's picker (BLG-1626), when it has one on its loopback. */
function ModelsHereGroup({ factory }: { readonly factory: FactoryView }) {
  const { client } = useBeluga();
  const [used, changed] = useModelsHere(client);
  const [said, setSaid] = useState<string>();
  const ports = runnerPorts(factory.runners);
  if (!ports.length) return null;
  const row = factoryModelsRow({ client, factory, used, say: setSaid, changed });
  const models = ports.flatMap((p) => p.models).join(', ');
  return (
    <Group title="Its Models on This Mac">
      <Row label="Use Its Models Here" detail={said ?? `${models}, in Local model as ${factory.name}’s models. Greyed while it’s offline.`}>
        <Switch on={row.on} label="Use Its Models Here" onChange={row.turn} />
      </Row>
    </Group>
  );
}

function RequestRow({ factory, request }: { readonly factory: FactoryView; readonly request: JoinRequest }) {
  const call = useFactoryCall();
  const now = useClock(true, 30_000);
  return (
    <div data-join-request={request.peerId}>
      <Row label={request.name} detail={`Asked ${howLong(request.at, now)} ago`} name>
        <Button size="small" onClick={() => void call('factory.requests.decline', [factory.id, request.peerId], `Declined ${request.name}.`)}>
          Decline
        </Button>
        <Button size="small" variant="primary" onClick={() => void call('factory.requests.approve', [factory.id, request.peerId], `${request.name} is in ${factory.name} now.`)}>
          Approve
        </Button>
      </Row>
    </div>
  );
}

const workLine = (m: Member): string => {
  const parts = [m.running ? `${m.running} running` : '', m.queued ? `${m.queued} waiting` : ''].filter(Boolean);
  return parts.length ? parts.join(', ') : 'Nothing running';
};

function MemberRow({ factory, member, you }: { readonly factory: FactoryView; readonly member: Member; readonly you: string | undefined }) {
  const call = useFactoryCall();
  const [removing, setRemoving] = useState(false);
  const isYou = member.peerId === you;
  const to = member.role === 'admin' ? 'member' : 'admin';
  const may = mayChangeRole(factory, member.peerId, to);
  const menu: ActionItem[] = [
    { label: to === 'admin' ? 'Make Admin' : 'Make Member', icon: 'person', disabled: !may, ...(may ? {} : { hint: 'A factory keeps at least one admin' }), onSelect: () => void call('factory.members.setRole', [factory.id, member.peerId, to], `${member.name} is ${to === 'admin' ? 'an admin' : 'a member'} now.`) },
    ...(isYou ? [] : [{ label: `Remove ${member.name}…`, icon: 'x' as const, danger: true, separate: true, onSelect: () => setRemoving(true) }]),
  ];
  return (
    <div data-member={member.peerId}>
      <Row
        label={isYou ? `${member.name} (you)` : member.name}
        name
        detail={
          <span>
            <PresenceDot state={member.online ? 'online' : 'offline'} size={7} /> {member.online ? 'Online' : 'Offline'} · {workLine(member)}
          </span>
        }
      >
        <span className={s.rowDetail} data-role={member.role}>
          {roleWord(member.role)}
        </span>
        {factory.you.role === 'admin' ? (
          <ActionsDropdown items={menu}>
            <IconButton icon="more" label={`More for ${member.name}`} />
          </ActionsDropdown>
        ) : null}
      </Row>
      {removing ? (
        <Alert
          title={`Remove ${member.name} from ${factory.name}?`}
          message="Their chats and work there stay; they no longer see the factory. An admin can invite them again."
          tone="danger"
          confirm={{ label: 'Remove', destructive: true, onClick: () => (setRemoving(false), void call('factory.members.remove', [factory.id, member.peerId], `${member.name} was removed.`)) }}
          onCancel={() => setRemoving(false)}
        />
      ) : null}
    </div>
  );
}
