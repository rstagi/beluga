import { type CSSProperties, type ComponentType, Fragment, type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AppState, View } from '@beluga/core/store.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { Icon } from '../../components/Icon.js';
import { ProjectIcon, hue as nameHue } from '../../components/ProjectIcon.js';
import { IconButton, cx } from '../../components/ui.js';
import { SplitPaneProvider, UiStore, useApp, useBeluga } from '../../lib/beluga.js';
import { computerWord } from '../../lib/os-words.js';
import { usePrefs } from '../../lib/prefs.js';
import { reducedMotion } from '../../lib/reduced-motion.js';
import { type RowColors, projectColor, tileHue, workspaceColor } from '../../lib/row-colors.js';
import { shortcutKeys } from '../../lib/shortcuts.js';
import { sameItems } from '../../lib/stable.js';
import { MenuSheet } from '../../dialogs/MenuSheet.js';
import { ResizeHandle } from '../panel/ResizeHandle.js';
import { SignalMark } from '../signal-marks.js';
import { workspaceSignal } from '../attention-model.js';
import { type Pane, distinctHues, moveDivider, normalSizes } from './split-model.js';
import { closePaneById, evenPanes, focusPane, toggleFull } from './split-actions.js';
import { doneEntering, getSplit, isEntering, isLeaving, setSplit, soloPaneId, useLeaving, useSplit, useSplitMoving } from './split-store.js';
import { type PaneClient, paneClient } from './pane-client.js';
import { PaneContext } from './pane-context.js';
import s from './split.module.css';

/** A divider moved by the keyboard: this much of the width a step. */
const KEY_STEP = 0.03;
/** How long a pane takes to grow in (split.module.css): its chat keeps its final width until then. */
const ENTER_MS = 620;

/**
 * Chats side by side (BLG-1498), in the center under the toolbar: each pane its chat, live, with
 * its own message box. The focused pane is the window's page (the toolbar, the panel and the
 * sidebar's highlight follow it); a click anywhere in another pane gives it the focus.
 * `body`: what a pane draws for its chat (the center's own route, seen through the pane).
 */
export function SplitView({ body, solo = false }: { body: ComponentType; solo?: boolean }) {
  const splitPanes = useSplit((st) => st.panes);
  const windowView = useApp((st) => st.view);
  const soloId = soloPaneId();
  // Alone, the chat on screen is one pane with no header (the window's own page): opening a chat
  // beside it keeps that pane (split-store.ts carrySolo), so it isn't drawn again from nothing.
  const soloPanes = useMemo(() => [{ id: soloId, view: windowView }], [soloId, windowView]);
  const panes = solo ? soloPanes : splitPanes;
  const splitFocus = useSplit((st) => st.focus);
  const focus = solo ? 0 : splitFocus;
  const sizes = useSplit((st) => st.sizes);
  const splitFull = useSplit((st) => st.full);
  const full = !solo && splitFull;
  const moving = useSplitMoving();
  const prefs = usePrefs();
  const row = useRef<HTMLDivElement>(null);
  const [rowWidth, setRowWidth] = useState(0);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const read = (): void => setRowWidth(el.clientWidth);
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const shares = solo ? [1] : normalSizes(sizes, panes.length);
  // Where each pane ends up once the one going away has gone (a pane coming in already has its share).
  const going = moving ? panes.map((p) => isLeaving(p.id)) : [];
  const staying = shares.reduce((sum, x, i) => (going[i] ? sum : sum + x), 0) || 1;
  const settled = shares.map((x, i) => (going[i] ? 0 : x / staying));
  // Each pane's faint tint: its project's colour, moved a little from a pane's of the same colour.
  const hues = useApp((st) => distinctHues(panes.map((p) => hueOf(st, prefs.rowColors, p.view))), sameItems);

  /** The divider right of pane `at` follows the pointer. */
  const drag = (at: number, x: number): void => {
    const box = row.current?.getBoundingClientRect();
    if (!box?.width) return;
    const before = shares.slice(0, at).reduce((a, b) => a + b, 0);
    setSplit(moveDivider(getSplit(), at, (x - box.left) / box.width - before));
  };

  return (
    <div
      ref={row}
      className={s.split}
      data-split={solo ? undefined : panes.length}
      data-solo={solo ? '' : undefined}
      data-split-full={full ? '' : undefined}
      data-tint={prefs.splitTint ? '' : undefined}
      data-dim={prefs.splitDim}
      data-head={prefs.splitHeader}
      role={solo ? undefined : 'group'}
      aria-label={solo ? undefined : 'Chats side by side'}
    >
      {panes.map((pane, i) => (
        <Fragment key={pane.id}>
          {i > 0 ? (
            <ResizeHandle
              axis="x"
              label="Resize the chats beside it"
              className={s.divider}
              onMove={(x) => drag(i - 1, x)}
              onReset={evenPanes}
              onStep={(dir) => {
                const now = getSplit();
                const sh = normalSizes(now.sizes, now.panes.length);
                // → widens the pane on the left.
                setSplit(moveDivider(now, i - 1, sh[i - 1]! - dir * KEY_STEP));
              }}
            />
          ) : null}
          <SplitPane pane={pane} solo={solo} moving={moving} focused={i === focus} share={shares[i] ?? 1 / panes.length} width={rowWidth * (settled[i] ?? 0)} hue={solo ? undefined : hues[i]} first={i === 0} last={i === panes.length - 1} full={full} body={body} />
        </Fragment>
      ))}
      {/* Under the toolbar, over the pane it's about: a line in that chat's colour, gliding as the focus moves. */}
      {full || solo ? null : <FocusRail shares={shares} focus={focus} width={rowWidth} hue={hues[focus]} />}
    </div>
  );
}

/**
 * What tells the toolbar's pane: a line along the top of the focused pane, just under the toolbar,
 * in its project's colour (the window's blue without one). It glides to another pane as the focus
 * moves, as the panes' widths change.
 */
function FocusRail({ shares, focus, width, hue }: { shares: readonly number[]; focus: number; width: number; hue: number | undefined }) {
  if (!width || focus >= shares.length) return null;
  // The panes' own widths, less the dividers between them (1 px each).
  const room = width - (shares.length - 1);
  const left = shares.slice(0, focus).reduce((a, b) => a + b, 0) * room + focus;
  const style = { left, width: (shares[focus] ?? 0) * room, ...(hue !== undefined ? { '--rail-h': String(hue) } : {}) } as CSSProperties;
  return <div className={cx(s.rail, hue !== undefined && s.railTinted)} style={style} aria-hidden data-focus-rail={focus} />;
}

/** A pane's tint: its chat's own colour or its project's (the row colours you picked), else its project tile's. */
function hueOf(st: AppState, colors: RowColors, view: View): number | undefined {
  const projectId = view.kind === 'workspace' ? st.projects.find((p) => p.workspaces.some((w) => w.id === view.id))?.id : view.kind === 'draft' || view.kind === 'draft_worktree' ? view.projectId : undefined;
  const project = projectId ? st.projects.find((p) => p.id === projectId) : undefined;
  if (!project?.root) return undefined;
  const color = view.kind === 'workspace' ? workspaceColor(colors, view.id, projectId) : undefined;
  return color ? tileHue(color) : nameHue(project.name);
}

interface PaneProps {
  readonly pane: Pane;
  /** The chat alone on screen: no header, the window's own state; the same pane once one opens beside it. */
  readonly solo: boolean;
  /** Another pane is growing in or shrinking away: this one holds its chat at its settled width meanwhile. */
  readonly moving: boolean;
  readonly focused: boolean;
  readonly share: number;
  /** Its width when settled, in pixels (a pane growing in keeps its chat this wide meanwhile). */
  readonly width: number;
  readonly hue: number | undefined;
  readonly first: boolean;
  readonly last: boolean;
  readonly full: boolean;
  readonly body: ComponentType;
}

/** Where a pane is in coming in: from nothing, growing, settled. */
type Arrival = 'start' | 'grow' | 'done';

function SplitPane({ pane, solo, moving, focused, share, width, hue, first, last, full, body: Body }: PaneProps) {
  const { client: home, ui: windowUi } = useBeluga();
  const lens = useRef<PaneClient | undefined>(undefined);
  // Going somewhere from inside the pane (a link, a chat sent from a new one) is the window's, from this pane.
  lens.current ??= paneClient(home, pane.view, (view) => goFrom(home, pane.id, view));
  // The pane's own box, menus and the like; the palette, Settings and the bell stay the window's.
  const ui = useMemo(() => new UiStore(windowUi), [windowUi]);
  useLayoutEffect(() => lens.current!.setView(pane.view), [pane.view]);
  useEffect(() => {
    const it = lens.current!;
    it.revive();
    return () => it.dispose();
  }, []);
  // Its whole conversation, as opening it does (a pane kept from last time was never opened).
  const wsId = !solo && pane.view.kind === 'workspace' ? pane.view.id : undefined;
  useEffect(() => {
    if (wsId) void home.api.workspaces.load(wsId).catch(() => undefined);
  }, [home, wsId]);
  const arrival = useArrival(pane.id);
  const leaving = useLeaving(pane.id);
  // Leaving, it shrinks from the width it has, its chat held at that width.
  const el = useRef<HTMLElement>(null);
  const [heldWidth, setHeldWidth] = useState<number>();
  useLayoutEffect(() => setHeldWidth(leaving ? el.current?.getBoundingClientRect().width : undefined), [leaving]);
  const context = useMemo(() => ({ id: pane.id, focused }), [pane.id, focused]);
  const take = (): void => {
    if (!focused && !leaving) focusPane(home, pane.id);
  };
  // Its chat is laid out once at its new width, not again every frame the panes move (a long chat's
  // lines wrapping anew each frame is what made opening and closing stutter).
  const held = arrival !== 'done' ? width : (heldWidth ?? (moving && !solo && width > 0 ? width : undefined));
  const style = {
    flexGrow: arrival === 'start' || leaving ? 0.0001 : share,
    ...(hue !== undefined ? { '--pane-h': String(hue) } : {}),
    ...(held ? { '--pane-held': `${Math.round(held)}px` } : {}),
  } as CSSProperties;
  return (
    <section
      ref={el}
      className={cx(s.pane, focused && s.focused, arrival === 'start' && s.entering, held !== undefined && s.held, leaving && s.leaving)}
      style={style}
      data-chat-pane={solo ? undefined : pane.id}
      data-pane-focus={solo ? undefined : focused ? 'true' : 'false'}
      data-tinted={hue !== undefined ? '' : undefined}
      aria-label={solo ? undefined : focused ? 'Focused chat' : 'Chat'}
      onPointerDownCapture={solo ? undefined : take}
      // Typing in it, or tabbing into it, takes it too.
      onKeyDownCapture={solo ? undefined : take}
      onKeyUpCapture={solo ? undefined : (e) => (e.key === 'Tab' ? take() : undefined)}
    >
      <div className={s.inner}>
        {solo ? null : <PaneHeader pane={pane} focused={focused} first={first} last={last} full={full} />}
        <PaneContext.Provider value={solo ? undefined : context}>
          <SplitPaneProvider client={lens.current.client} ui={ui} through={solo}>
            <div className={s.body}>
              <Body />
            </div>
            {/* Its menus act on its chat: drawn here, with its state (the window's sheets stay the window's). */}
            {solo ? null : <MenuSheet />}
          </SplitPaneProvider>
        </PaneContext.Provider>
      </div>
    </section>
  );
}

/**
 * A pane opened just now comes in: drawn from nothing first, then growing to its width (its chat
 * already at that width, revealed rather than squeezed), then settled. Others are settled at once.
 */
function useArrival(id: string): Arrival {
  const [arrival, setArrival] = useState<Arrival>(() => (isEntering(id) && !reducedMotion() ? 'start' : 'done'));
  useLayoutEffect(() => {
    if (arrival !== 'start') return;
    // Two frames: the start is drawn before it grows, so the growing is seen.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setArrival('grow'));
    });
    return () => cancelAnimationFrame(frame);
  }, [arrival]);
  // Never growing in (Reduce Motion): it isn't coming in at all; gone before it settled: neither.
  useEffect(() => {
    if (arrival === 'done') doneEntering(id);
  }, [arrival, id]);
  useEffect(() => () => doneEntering(id), [id]);
  useEffect(() => {
    if (arrival !== 'grow') return;
    const t = setTimeout(() => {
      doneEntering(id);
      setArrival('done');
    }, ENTER_MS);
    return () => clearTimeout(t);
  }, [arrival, id]);
  return arrival;
}

/** From inside pane `id`: that pane takes the focus, and the window goes to `view` (it shows there). */
function goFrom(home: ReturnType<typeof useBeluga>['client'], id: string, view: View): void {
  const split = getSplit();
  const at = split.panes.findIndex((p) => p.id === id);
  if (at >= 0 && at !== split.focus) setSplit({ ...split, focus: at });
  home.store.dispatch({ type: 'view', view });
}

/** A pane's project and name, and how its chat is doing: the window's state (the pane's own is the same, but for its page). */
function PaneHeader({ pane, focused, first, last, full }: { pane: Pane; focused: boolean; first: boolean; last: boolean; full: boolean }) {
  const { client: home } = useBeluga();
  const title = usePaneTitle(pane.view);
  const close = (e: MouseEvent): void => {
    e.stopPropagation();
    closePaneById(home, pane.id);
  };
  return (
    <header
      className={cx(s.head, first && s.headFirst)}
      // A middle click closes it, as a browser's tab.
      onAuxClick={(e) => (e.button === 1 ? close(e) : undefined)}
      title={title.where ? `${title.where} › ${title.name}` : title.name}
      data-tauri-drag-region
    >
      <span className={s.mark} aria-hidden>
        {title.mark}
      </span>
      <span className={s.name} data-tauri-drag-region>
        {title.name}
      </span>
      {title.signal ? (
        <span className={s.signal} aria-hidden>
          {title.signal}
        </span>
      ) : null}
      <span className={cx(s.tools, (full && last) || focused ? s.toolsShown : undefined)}>
        {full && last ? <IconButton icon="collapse" label="Exit Full Screen" keys={shortcutKeys('split-full')} onClick={() => toggleFull(home)} /> : null}
        <IconButton icon="x" label={`Close ${title.name} here`} keys={focused ? shortcutKeys('split-close') : undefined} onClick={close} className={s.close} />
      </span>
    </header>
  );
}

interface PaneTitle {
  readonly name: string;
  /** Its project's name (the header's tooltip). */
  readonly where?: string;
  /** Its project's icon, or what it is. */
  readonly mark: ReactNode;
  /** Working, unread or waiting on you; nothing when it's quiet. */
  readonly signal?: ReactNode;
}

function usePaneTitle(view: View): PaneTitle {
  const ws = useApp((st) => (view.kind === 'workspace' ? findWorkspace(st.projects, view.id) : undefined));
  const project = useApp((st) => {
    const p = ws ? st.projects.find((x) => x.root && x.workspaces.some((w) => w.id === ws.id)) : view.kind === 'draft' || view.kind === 'draft_worktree' ? st.projects.find((x) => x.id === view.projectId && x.root) : undefined;
    return p ? { id: p.id, name: p.name } : undefined;
  }, (a, b) => a?.id === b?.id && a?.name === b?.name);
  const colors = usePrefs().rowColors;
  const signal = useApp((st) => (ws ? workspaceSignal(st, ws) : undefined), (a, b) => a?.level === b?.level && a?.unread === b?.unread && a?.working === b?.working);
  // The project's badge, as the toolbar shows it for the focused one (a chat's own colour tints its header).
  const color = project ? projectColor(colors, project.id) : undefined;
  const icon = ws?.kind === 'worktree' || view.kind === 'draft_worktree' ? 'branch' : view.kind === 'assistant' ? 'laptop' : 'chat';
  const mark = project ? <ProjectIcon id={project.id} name={project.name} size={14} color={color} /> : <Icon name={icon} size={13} />;
  const live = signal && (signal.working || signal.level !== 'idle') ? <SignalMark signal={signal} working={ws?.kind === 'worktree' ? 'worktree' : 'claude'} /> : undefined;
  const where = project ? { where: project.name } : {};
  if (view.kind === 'assistant') return { name: `Your ${computerWord()}`, mark };
  if (view.kind === 'draft') return { name: 'New Chat', ...where, mark };
  if (view.kind === 'draft_worktree') return { name: 'New Worktree', ...where, mark };
  return { name: ws?.name ?? 'Chat', ...where, mark, ...(live ? { signal: live } : {}) };
}
