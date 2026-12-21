import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { animate, useMotionValue } from 'motion/react';
import { resolveChat } from '@beluga/core/chat-links/resolve.js';
import { type ChatRef, chatChipOf, chatMention } from '@beluga/shared/chat-ref.js';
import { Icon } from '../components/Icon.js';
import { Lifted, useLean } from '../components/Lifted.js';
import { useBeluga } from '../lib/beluga.js';
import { useActions } from '../lib/actions.js';
import { reducedMotion } from '../lib/reduced-motion.js';
import { cx } from '../components/ui.js';
import type { View } from '@beluga/core/store.js';
import { openChatBeside, viewOfRow } from './split/split-actions.js';
import { besideOffered, paneKey } from './split/split-model.js';
import { putChips } from '../chat/draft-chips.js';
import c from '../chat/composer.module.css';
import { SLOP, edgeSpeed, scrollerOf } from './arrange-drag.js';
import s from './chat-drag.module.css';

/**
 * Dragging a chat's row onto a chat, to give it as context: a chip goes in the target's draft and
 * nothing is sent. Pointer events, as arrange-drag.ts: nothing native starts, so the window's file
 * drop never sees these drags. Same slop and Esc.
 *
 * The rows and boxes say what they are: `data-chat-row` on a chat's row (its channel), and
 * `data-chat-box` on a message box that takes chips (the key of its draft). A friend's or a
 * channel's row takes a drop without being one to pick up (`data-drop-row`, its conversation), and
 * its message box is a `data-chat-box` too: the chip goes to them as words, nothing is shared.
 * Anything without them (the room) refuses, and so does the chat you picked up.
 *
 * What's carried is the row itself, at its own width, lifted and swinging as a board's card does
 * (Lifted.tsx). Over a chat that takes it, the chat and its box light up as for files from Finder.
 */

/** What's picked up: a list, though one row gives one (several selected rows can give more). */
type Payload = readonly ChatRef[];

interface DropTarget {
  /** The draft that gets the chip. */
  readonly key: string;
  readonly el: HTMLElement;
  /** A row: going there is a click on it. */
  readonly row: boolean;
  /** The center's edge: the chat opens beside the one on screen there, not as words (BLG-1498). */
  readonly beside?: { readonly view: View; readonly side: 'left' | 'right'; readonly zone: Box };
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** The row being carried: a copy of it, at its width. */
interface Carried {
  readonly face: HTMLElement;
  readonly width: number;
}

/** A chat that a drop would go in: the conversation, and its message box. */
interface Lit {
  readonly pane: Box;
  readonly box: Box;
}

/** Sidebar rows can be picked up. Mounted once, with the sidebar; draws what's carried. */
export function useChatDrag(): ReactNode {
  const { client } = useBeluga();
  const actions = useActions();
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const lean = useLean(x);
  const [carried, setCarried] = useState<Carried>();
  const [lit, setLit] = useState<Lit>();
  const [beside, setBeside] = useState<{ readonly zone: Box; readonly side: 'left' | 'right' }>();
  /** Dropped to open beside: the row flies to the new pane's head and fades as the pane grows in. */
  const [flying, setFlying] = useState(false);
  useEffect(() => {
    let stop: (() => void) | undefined;
    const press = (e: PointerEvent): void => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || stop || !(e.target instanceof Element)) return;
      const state = client.store.getState();
      const row = e.target.closest<HTMLElement>('[data-chat-row]');
      if (!row || e.target.closest('button, input, a, [data-no-drag]')) return;
      const from = row.dataset.chatRow!;
      const refs: Payload = [{ owner: state.selfId, channel: from }];
      const words = refs.flatMap((r) => chatMention(titleOf(state, r), r) ?? []).join(' ');
      if (!words) return;
      const start = { x: e.clientX, y: e.clientY };
      let point = start;
      let started = false;
      let grab = { x: 0, y: 0 };
      let target: DropTarget | undefined;
      let frame = 0;
      const scroller = scrollerOf(row);

      const update = (): void => {
        const next = besideAt(client.store.getState().view, point.x, point.y, from) ?? targetAt(point.x, point.y, from);
        if (next?.el === target?.el && next?.beside?.side === target?.beside?.side) return;
        target?.el.classList.remove(s.over!);
        if (next?.row) next.el.classList.add(s.over!);
        target = next;
        setLit(next && !next.row && !next.beside ? litOf(next.el) : undefined);
        setBeside(next?.beside ? { zone: next.beside.zone, side: next.beside.side } : undefined);
      };
      /** Only over the list: a drop near the window's bottom edge doesn't scroll the sidebar. */
      const speed = (): number => {
        if (!scroller) return 0;
        const r = scroller.getBoundingClientRect();
        return point.x >= r.left && point.x <= r.right ? edgeSpeed(r, point.y) : 0;
      };
      const tick = (): void => {
        frame = 0;
        const v = speed();
        if (!v || !scroller) return;
        const before = scroller.scrollTop;
        scroller.scrollTop += v;
        if (scroller.scrollTop !== before) update();
        frame = requestAnimationFrame(tick);
      };
      const begin = (): void => {
        started = true;
        const r = row.getBoundingClientRect();
        // Its nesting is the sidebar's, not the row's: the copy starts at its icon.
        const trim = Math.max(0, parseFloat(getComputedStyle(row).paddingLeft) - FACE_PADDING);
        const width = r.width - trim;
        grab = { x: Math.min(Math.max(start.x - r.left - trim, 0), width), y: start.y - r.top };
        x.set(point.x - grab.x);
        y.set(point.y - grab.y);
        lean.jump(0);
        setCarried({ face: faceOf(row), width });
        document.documentElement.dataset.arranging = '';
        window.getSelection()?.removeAllRanges();
      };
      const move = (ev: PointerEvent): void => {
        point = { x: ev.clientX, y: ev.clientY };
        if (!started) {
          if (Math.hypot(point.x - start.x, point.y - start.y) < SLOP) return;
          begin();
        }
        ev.preventDefault();
        window.getSelection()?.removeAllRanges();
        x.set(point.x - grab.x);
        y.set(point.y - grab.y);
        update();
        if (!frame && speed()) frame = requestAnimationFrame(tick);
      };
      const end = (drop: boolean): void => {
        const dropped = drop ? target : undefined;
        const fly = Boolean(dropped?.beside && started && !reducedMotion());
        cleanup(fly);
        if (!started) return;
        // The click that ends a drag isn't a click on the row.
        const swallow = (ev: MouseEvent): void => (ev.stopPropagation(), ev.preventDefault());
        window.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
        if (!dropped) return;
        if (dropped.beside) {
          if (fly) {
            // To where the new pane's name will be, settling as it lands; gone once the pane has grown in.
            const { zone } = dropped.beside;
            setFlying(true);
            void animate(x, zone.left + 10, FLY_SPRING);
            void animate(y, zone.top + 2, FLY_SPRING);
            setTimeout(() => {
              setCarried(undefined);
              setBeside(undefined);
              setFlying(false);
            }, FLY_MS);
          }
          return openChatBeside(client, actions, dropped.beside.view, dropped.beside.side);
        }
        putChips(dropped.key, words);
        // After the timer above: this click is the row's own, and opens its chat as any click does.
        if (dropped.row) setTimeout(() => dropped.el.click(), 0);
      };
      const up = (): void => end(true);
      const cancel = (): void => end(false);
      const key = (ev: KeyboardEvent): void => {
        if (ev.key !== 'Escape' || !started) return;
        ev.preventDefault();
        ev.stopPropagation();
        end(false);
      };
      // Pressing a row and moving selects nothing: not the row's words, nor a chat's, a terminal's or a file's on the way.
      const noSelect = (ev: Event): void => ev.preventDefault();
      // WebKit's own autoscroll: pressed in the sidebar's list and moved below its bottom edge, it scrolls
      // the list wherever the pointer is, even over a chat on the way to its box. A press it never handles
      // starts none, so only speed() above scrolls the list, with the pointer over it. The row still takes
      // focus, as a press gives it (its keys: ← and → fold its sub-agents).
      const noAutoscroll = (ev: MouseEvent): void => {
        ev.preventDefault();
        row.focus({ preventScroll: true });
      };
      /** `keep`: the carried row and the zone stay a moment longer (they fly into the new pane). */
      const cleanup = (keep = false): void => {
        document.removeEventListener('selectstart', noSelect, { capture: true });
        window.removeEventListener('mousedown', noAutoscroll, { capture: true });
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', cancel);
        window.removeEventListener('blur', cancel);
        window.removeEventListener('keydown', key, { capture: true });
        if (frame) cancelAnimationFrame(frame);
        if (!keep) {
          setCarried(undefined);
          setBeside(undefined);
        }
        setLit(undefined);
        target?.el.classList.remove(s.over!);
        delete document.documentElement.dataset.arranging;
        stop = undefined;
      };
      document.addEventListener('selectstart', noSelect, { capture: true });
      window.addEventListener('mousedown', noAutoscroll, { capture: true, once: true });
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', cancel);
      window.addEventListener('blur', cancel);
      window.addEventListener('keydown', key, { capture: true });
      stop = cleanup;
    };
    window.addEventListener('pointerdown', press);
    return () => {
      window.removeEventListener('pointerdown', press);
      stop?.();
    };
  }, [client, x, y, lean, actions]);
  return (
    <>
      {lit ? <DropGlow lit={lit} /> : null}
      {beside ? <BesideZone zone={beside.zone} side={beside.side} leaving={flying} /> : null}
      {carried ? (
        <Lifted className={cx(s.ghost, flying && s.flying)} x={x} y={y} lean={lean} width={carried.width} down={flying} data-chat-ghost="">
          <Face face={carried.face} />
        </Lifted>
      ) : null}
    </>
  );
}

/** A row dropped to open beside flies into the new pane's head this way, and is gone after this long. */
const FLY_SPRING = { type: 'spring', stiffness: 420, damping: 36, mass: 0.8 } as const;
const FLY_MS = 460;

/** The share of the center's width, at each edge, where a row dropped opens its chat beside (within these bounds). */
const EDGE_SHARE = 0.2;
const EDGE_MIN = 64;
const EDGE_MAX = 160;

/**
 * A drop at (x, y) near the center's left or right edge, with a chat on screen: the carried chat
 * opens beside it, on that side (BLG-1498). Elsewhere over a chat, it's words in its box, as ever.
 */
function besideAt(windowView: View, x: number, y: number, from: string): DropTarget | undefined {
  // Over a message box, a chat is words in it (a mention), wherever the box is.
  if (document.elementFromPoint(x, y)?.closest('[data-chat-box]')) return undefined;
  const view = viewOfRow(from);
  const center = document.querySelector<HTMLElement>('[data-region="center"]');
  if (!view || !center || !besideOffered(windowView, view.kind === 'workspace' ? view.id : '') || paneKey(windowView) === paneKey(view)) return undefined;
  const r = center.getBoundingClientRect();
  if (y < r.top || y > r.bottom || x < r.left || x > r.right) return undefined;
  const edge = Math.min(EDGE_MAX, Math.max(EDGE_MIN, r.width * EDGE_SHARE));
  const side = x > r.right - edge ? 'right' : x < r.left + edge ? 'left' : undefined;
  if (!side) return undefined;
  // What lights up: the half the new pane will take (under the toolbar).
  const top = center.querySelector('main > header')?.getBoundingClientRect().bottom ?? r.top;
  const zone = { left: side === 'right' ? r.left + r.width / 2 : r.left, top, width: r.width / 2, height: r.bottom - top };
  return { key: `beside:${side}`, el: center, row: false, beside: { view, side, zone } };
}

/** Where a drop at (x, y) goes: another chat's row (or a friend's, a channel's), or the message box of the chat under the pointer. */
function targetAt(x: number, y: number, from: string): DropTarget | undefined {
  const under = document.elementFromPoint(x, y);
  const row = under?.closest<HTMLElement>('[data-chat-row], [data-drop-row]');
  const key = row?.dataset.chatRow ?? row?.dataset.dropRow;
  if (row && key) return key === from ? undefined : { key, el: row, row: true };
  // With chats side by side, the one under the pointer (not the first in the center).
  const box = under?.closest('[data-chat-pane], main, [role="complementary"]')?.querySelector<HTMLElement>('[data-chat-box]');
  return box && box.dataset.chatBox !== from ? { key: box.dataset.chatBox!, el: box, row: false } : undefined;
}

const titleOf = (state: Parameters<typeof resolveChat>[0], ref: ChatRef): string => chatChipOf(resolveChat(state, ref)).label;

const boxOf = (el: Element): Box => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};

/** The conversation a message box is in, and the box. */
const litOf = (box: HTMLElement): Lit => ({ pane: boxOf(box.closest('[data-chat-pane], main, [role="complementary"]') ?? box), box: boxOf(box) });

/** The carried copy's own left padding (a top-level row's, Row in sidebar-parts.tsx), whatever the row's nesting. */
const FACE_PADDING = 8;

/** A copy of the row to carry: it looks the same, without its nesting, and is nothing anyone can find or press. */
function faceOf(row: HTMLElement): HTMLElement {
  const face = row.cloneNode(true) as HTMLElement;
  for (const el of [face, ...face.querySelectorAll<HTMLElement>('*')]) {
    for (const name of ['id', 'role', 'tabindex', 'title', 'aria-label', 'aria-expanded', 'aria-current', 'data-chat-row', 'data-drag']) el.removeAttribute(name);
  }
  face.style.paddingLeft = `${FACE_PADDING}px`;
  face.inert = true;
  return face;
}

/** The row's copy, put in its holder as it is. */
function Face({ face }: { face: HTMLElement }) {
  const holder = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    holder.current?.replaceChildren(face);
  }, [face]);
  return <div ref={holder} />;
}

/** The chat that would take a drop: the conversation veiled as for files from Finder, its box glowing. */
function DropGlow({ lit }: { lit: Lit }) {
  return createPortal(
    <>
      <div className={c.dropTarget} style={lit.pane} data-chat-drop="pane" aria-hidden>
        <div className={c.dropTargetLabel}>
          <Icon name="chat" size={16} />
          Drop to add it to your message
        </div>
      </div>
      <div className={s.boxGlow} style={lit.box} data-chat-drop="box" aria-hidden />
    </>,
    document.body,
  );
}

/** Where the carried chat would open beside the one on screen: that half veiled, as a drop on a chat is. */
function BesideZone({ zone, side, leaving }: { zone: Box; side: 'left' | 'right'; leaving: boolean }) {
  return createPortal(
    <div className={cx(c.dropTarget, s.besideZone, leaving && s.besideGone)} style={zone} data-chat-drop="beside" data-side={side} aria-hidden>
      <div className={c.dropTargetLabel}>
        <Icon name="splitView" size={16} />
        Drop to open it beside
      </div>
    </div>,
    document.body,
  );
}
