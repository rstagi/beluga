import { Image } from 'expo-image';
import { router } from 'expo-router';
import { FileJson, Files, FileText, FileType, Film, ImageIcon, Play, ScrollText } from 'lucide-react-native';
import { createContext, useContext, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';
import { useFile } from '../lib/hooks';
import type { OutputView } from '../lib/link/protocol';
import { store } from '../lib/store';
import { color, elevation, radius } from '../lib/theme';
import { turnFiles } from '../lib/turn-files';
import { Sheet } from './Sheet';
import { IconBadge, Press, T } from './ui';

/**
 * Outputs: pictures as thumbnails (fetched by ref, thumb first; the full image only when opened),
 * videos as their first frame with a play mark (streamed only when played, in the viewer), and
 * text files as tiles that open in the reader. Never source code: the Mac only hands out what
 * `isArtifact` calls an output.
 */

export type Origin = { x: number; y: number; w: number; h: number };

/** The conversation the outputs on screen are from: what's saved from them goes with it (BLG-124). */
export const OutputsTopic = createContext<string | undefined>(undefined);

export const isText = (o: OutputView): boolean => o.kind === 'text' || o.kind === 'json' || o.kind === 'markdown';

/**
 * Open an output from where it is, in the viewer: one page per output of the list it was tapped
 * in (pictures, and text files as previews with Open), starting at it and growing from its place.
 * A text file on its own goes straight to the reader.
 */
export function openOutput(o: OutputView, group: readonly OutputView[], origin?: Origin, topic?: string): void {
  const items = group.some((g) => g.ref === o.ref) ? [...group] : [o];
  if (o.kind === 'image' || o.kind === 'video' || items.length > 1) {
    store.gallery = { items, index: Math.max(0, items.findIndex((g) => g.ref === o.ref)), origin, ...(topic ? { topic: topic as never } : {}) };
    router.push('/viewer');
    return;
  }
  if (isText(o)) {
    router.push({ pathname: '/reader', params: { ref: o.ref, name: o.name } });
    return;
  }
  store.toast({ text: `${o.name}: open it on ${store.words().your}.`, tone: 'info' });
}

const iconOf = (o: OutputView) => (o.kind === 'json' ? FileJson : o.kind === 'markdown' ? FileType : o.kind === 'video' ? Film : o.name.endsWith('.log') ? ScrollText : FileText);
export const sizeOf = (n?: number): string => (n === undefined ? '' : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

export function Thumb({ o, group, w, h, style }: { readonly o: OutputView; readonly group: readonly OutputView[]; readonly w: number; readonly h: number; readonly style?: ViewStyle }) {
  const ref = useRef<React.ComponentRef<typeof View>>(null);
  const image = o.kind === 'image';
  const video = o.kind === 'video';
  // A video's thumbnail is its first frame (a Mac that can't make one says so: then it's a tile).
  const file = useFile(image || video ? o.ref : undefined, 'thumb');
  const Icon = iconOf(o);
  const topic = useContext(OutputsTopic);
  const open = () => {
    if (!ref.current) return openOutput(o, group, undefined, topic);
    ref.current.measureInWindow((x: number, y: number, mw: number, mh: number) => openOutput(o, group, { x, y, w: mw, h: mh }, topic));
  };
  return (
    <Press onPress={open} accessibilityLabel={o.name} style={[{ width: w, height: h, borderRadius: radius.m, overflow: 'hidden', backgroundColor: elevation.raised.surface, borderWidth: 1, borderColor: elevation.raised.border }, style]}>
      <View ref={ref} collapsable={false} style={{ flex: 1 }}>
        {image ? (
          file?.uri ? (
            <Image source={{ uri: file.uri }} style={{ flex: 1 }} contentFit="cover" transition={260} />
          ) : (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>{file?.status === 'error' ? <ImageIcon color={color.text3} size={22} /> : <ActivityIndicator color={color.text3} />}</View>
          )
        ) : video && file?.uri ? (
          <View style={{ flex: 1 }}>
            <Image source={{ uri: file.uri }} style={{ flex: 1 }} contentFit="cover" transition={260} />
            <PlayMark size={Math.min(40, Math.round(Math.min(w, h) * 0.34))} />
          </View>
        ) : (
          <View style={{ flex: 1, padding: 12, justifyContent: 'space-between' }}>
            <IconBadge Icon={Icon} tone={o.kind === 'json' ? 'butter' : o.kind === 'markdown' ? 'lavender' : 'sky'} size={34} square />
            <View>
              <T v="callout" c={color.text} numberOfLines={1} ellipsizeMode="middle" style={{ fontWeight: '600', fontSize: 13.5 }}>
                {o.name}
              </T>
              <T v="caption" style={{ marginTop: 2 }}>
                {sizeOf(o.size)}
              </T>
            </View>
          </View>
        )}
      </View>
    </Press>
  );
}

/** A video's mark over its first frame: a quiet round chip, no glow. */
export function PlayMark({ size = 40 }: { readonly size?: number }) {
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
      <View style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: color.onStageChip }}>
        <Play color={color.onStage} fill={color.onStage} size={Math.round(size * 0.42)} style={{ marginLeft: size * 0.06 }} />
      </View>
    </View>
  );
}

/** A strip you swipe: the newest outputs. */
export function OutputStrip({ items, h = 132 }: { readonly items: readonly OutputView[]; readonly h?: number }) {
  return (
    <FlatList
      horizontal
      data={items as OutputView[]}
      keyExtractor={(o) => o.ref}
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ paddingHorizontal: 16, gap: 10 }}
      decelerationRate="fast"
      snapToInterval={h * 0.78 + 10}
      renderItem={({ item }) => <Thumb o={item} group={items} w={item.kind === 'image' ? h * 0.78 : h * 0.78} h={h} />}
    />
  );
}

/** A grid (a sub-agent's outputs): fills the width it's given. */
export function OutputGrid({ items, cols = 3, gap = 8 }: { readonly items: readonly OutputView[]; readonly cols?: number; readonly gap?: number; readonly width?: number }) {
  const [width, setWidth] = useState(0);
  const w = Math.floor((width - gap * (cols - 1)) / cols);
  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={{ flexDirection: 'row', flexWrap: 'wrap', gap }}>
      {width ? items.map((o) => <Thumb key={o.ref} o={o} group={items} w={w} h={Math.round(w * (o.kind === 'image' ? 1.3 : 0.8))} />) : null}
    </View>
  );
}

/** A turn's outputs, compact (BLG-71): a few pictures, and the rest behind one chip (BLG-1446). */
const TURN_H = 84;

/**
 * What one answer made: only the pictures it talks about (else its newest), at most three, and one
 * "N files" chip for everything else, which opens them in a sheet. A busy answer that wrote a whole
 * folder of screenshots and notes stays one short row (lib/turn-files.ts picks).
 */
export function TurnOutputs({ items, words = '' }: { readonly items: readonly OutputView[]; readonly words?: string }) {
  const [open, setOpen] = useState(false);
  const { pics, named, hidden } = turnFiles(items, words);
  const one = pics.length === 1;
  return (
    <View style={{ gap: 8 }}>
      {pics.length ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {pics.map((o) => (
            <Thumb key={o.ref} o={o} group={pics} w={one ? 150 : 96} h={one ? 110 : TURN_H} />
          ))}
        </View>
      ) : null}
      {named.length || hidden ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {named.map((o) => (
            <FileChip key={o.ref} o={o} group={named} />
          ))}
          {hidden ? (
            <Press onPress={() => setOpen(true)} accessibilityLabel={`All ${items.length} files from this answer`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, paddingHorizontal: 12, borderRadius: 16, backgroundColor: color.sunken }}>
              <Files color={color.text2} size={14} />
              <T v="caption" c={color.text} style={{ fontWeight: '600' }}>
                {pics.length || named.length ? `+${hidden} more` : `${hidden} ${hidden === 1 ? 'file' : 'files'}`}
              </T>
            </Press>
          ) : null}
        </View>
      ) : null}
      <FilesSheet items={items} visible={open} onClose={() => setOpen(false)} title="Files from this answer" />
    </View>
  );
}

/** A text output: its icon and name on one small chip; a tap opens it. */
function FileChip({ o, group }: { readonly o: OutputView; readonly group: readonly OutputView[] }) {
  const Icon = iconOf(o);
  const topic = useContext(OutputsTopic);
  return (
    <Press onPress={() => openOutput(o, group, undefined, topic)} accessibilityLabel={`${o.name}${o.size !== undefined ? `, ${sizeOf(o.size)}` : ''}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, maxWidth: 230, paddingHorizontal: 10, borderRadius: 16, backgroundColor: elevation.raised.surface, borderWidth: 1, borderColor: elevation.raised.border }}>
      <Icon color={color.text2} size={14} />
      <T v="caption" c={color.text} numberOfLines={1} ellipsizeMode="middle" style={{ fontWeight: '600', flexShrink: 1 }}>
        {o.name}
      </T>
    </Press>
  );
}

/** Files in a sheet: pictures as a grid on top, every other file as a row (icon, name, size) under them. */
export function FilesSheet({ items, visible, onClose, title, sub }: { readonly items: readonly OutputView[]; readonly visible: boolean; readonly onClose: () => void; readonly title: string; readonly sub?: string }) {
  const topic = useContext(OutputsTopic);
  const pictures = items.filter((o) => o.kind === 'image' || o.kind === 'video');
  const files = items.filter((o) => o.kind !== 'image' && o.kind !== 'video');
  return (
    <Sheet
      window
      visible={visible}
      onDismiss={onClose}
      header={
        <View style={{ paddingHorizontal: 20, paddingBottom: 12 }}>
          <T v="title" style={{ fontSize: 20 }}>
            {title}
          </T>
          <T v="caption">{sub ?? [pictures.length ? `${pictures.length} ${pictures.length === 1 ? 'picture' : 'pictures'}` : '', files.length ? `${files.length} ${files.length === 1 ? 'file' : 'files'}` : ''].filter(Boolean).join(' · ')}</T>
        </View>
      }
    >
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 20, gap: 16 }}>
        {pictures.length ? <OutputGrid items={pictures} cols={3} /> : null}
        {files.length ? (
          <View style={{ borderRadius: radius.l, backgroundColor: elevation.raised.surface, borderWidth: 1, borderColor: elevation.raised.border }}>
            {files.map((o, i) => {
              const Icon = iconOf(o);
              return (
                <Press key={o.ref} onPress={() => openOutput(o, files, undefined, topic)} accessibilityLabel={o.name} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderTopWidth: i ? StyleSheet.hairlineWidth : 0, borderTopColor: color.hairline }}>
                  <Icon color={color.text2} size={18} />
                  <T v="callout" c={color.text} numberOfLines={1} ellipsizeMode="middle" style={{ flex: 1 }}>
                    {o.name}
                  </T>
                  <T v="caption">{sizeOf(o.size)}</T>
                </Press>
              );
            })}
          </View>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}
