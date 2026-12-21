import { useMemo, useState } from 'react';
import { Icon } from '../../components/Icon.js';
import { ActionsContext, ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { IconButton, cx } from '../../components/ui.js';
import { Row, Section } from '../../layout/sidebar-parts.js';
import side from '../../layout/Sidebar.module.css';
import pg from '../../layout/project-groups.module.css';
import { useApp, useBeluga } from '../../lib/beluga.js';
import { setPrefs, usePrefs } from '../../lib/prefs.js';
import { factoryMachineId } from '../../machines/runs-on-model.js';
import { RemoteWorkRow } from '../../machines/RemoteRows.js';
import { PresenceDot } from '../../network/Avatars.js';
import { factoryLine, roleWord } from '../join/factory-words.js';
import { InviteSheet } from '../page/InviteSheet.js';
import { youIn } from '../page/page-model.js';
import { openFactorySettings } from '../settings/open-settings.js';
import { FACTORIES_SECTION, type FactoryGroup, type FactoryRow, factoryFoldKey, factoryGroupsOf, othersOpen, othersOpenKey, presenceLine, toggled } from './factory-groups.js';
import { useSidebarWork } from './use-sidebar-work.js';

/**
 * The sidebar's Factories section (BLG-1629): one group per factory you're in, between Projects and
 * your friends. A group is the factory's work: yours (Mine), then other members' (Others', folded
 * until you open it). Invite and Settings are behind its •••. Nothing while you're in no factory.
 */
export function FactoriesSection() {
  const { factories, factorySources, marks } = useSidebarWork();
  const groups = useMemo(() => factoryGroupsOf(factories, factorySources, marks, factoryMachineId), [factories, factorySources, marks]);
  if (!groups.length) return null;
  return (
    <Section id={FACTORIES_SECTION} title="Factories">
      <div role="group" aria-label="Factories">
        {groups.map((g) => (
          <FactoryGroupView key={g.factory.id} group={g} />
        ))}
      </div>
    </Section>
  );
}

function FactoryGroupView({ group }: { readonly group: FactoryGroup }) {
  const { factory, mine, others } = group;
  const { ui } = useBeluga();
  const { folded } = usePrefs();
  const self = useApp((st) => st.network.self?.peerId);
  const [inviting, setInviting] = useState(false);
  const shut = folded.includes(factoryFoldKey(factory.id));
  const othersShown = othersOpen(folded, factory.id);
  const presence = presenceLine(factory, youIn(factory, self));
  const toggle = (key: string): void => setPrefs({ folded: toggled(folded, key) });
  const menu: ActionItem[] = [
    ...(factory.you.role === 'admin' ? [{ label: 'Invite People…', icon: 'plus' as const, onSelect: () => setInviting(true) }] : []),
    { label: `${factory.name} Settings…`, icon: 'gear', onSelect: () => openFactorySettings(ui, factory.id) },
  ];
  return (
    <div data-factory-group={factory.id}>
      <ActionsContext items={() => menu}>
        <Row
          className={side.projectRow}
          aria-expanded={!shut}
          aria-label={`${factory.name}, ${presence}`}
          data-factory-head={factory.id}
          icon={
            <span className={pg.projectIcon}>
              <span className={pg.foldButton} aria-hidden="true">
                <Icon name="chevronRight" size={9} className={cx(pg.disclosure, !shut && pg.disclosureOpen)} />
              </span>
              <Icon name="factory" size={14} />
            </span>
          }
          label={factory.name}
          detail={`${factory.name} · ${roleWord(factory.you.role)} · ${presence}\n${factoryLine(factory)}`}
          onClick={() => toggle(factoryFoldKey(factory.id))}
          trailing={
            <>
              <span className={side.hoverTools}>
                <ActionsDropdown items={menu}>
                  <IconButton size="small" icon="more" label={`More for ${factory.name}`} onClick={(e) => e.stopPropagation()} />
                </ActionsDropdown>
              </span>
              <span data-factory-presence title={presence}>
                <PresenceDot state={factory.online ? 'online' : 'offline'} size={7} label={presence} />
              </span>
            </>
          }
        />
      </ActionsContext>
      {shut ? null : (
        <>
          {mine.map((r) => (
            <Line key={r.item.id} row={r} indent={1} />
          ))}
          {mine.length ? null : <Row className={side.hintRow} indent={1} icon={<Icon name="chat" size={13} />} label="Nothing of yours here yet" detail={`Pick ${factory.name} under Runs on to start work there.`} data-factory-mine-empty />}
          {others.length ? (
            <Row
              indent={1}
              aria-expanded={othersShown}
              data-factory-others={factory.id}
              icon={<Icon name={othersShown ? 'chevronDown' : 'chevronRight'} size={10} />}
              label="Others’"
              detail={`What other members of ${factory.name} work on, Open or Claimed`}
              trailing={<span className={side.sectionCount}>{others.length}</span>}
              onClick={() => toggle(othersOpenKey(factory.id))}
            />
          ) : null}
          {others.length && othersShown ? others.map((r) => <Line key={r.item.id} row={r} indent={2} />) : null}
        </>
      )}
      {inviting ? <InviteSheet factory={factory} close={() => setInviting(false)} /> : null}
    </div>
  );
}

function Line({ row, indent }: { readonly row: FactoryRow; readonly indent: number }) {
  const { mark, ...t } = row;
  return <RemoteWorkRow t={t} indent={indent} mark={mark} />;
}
