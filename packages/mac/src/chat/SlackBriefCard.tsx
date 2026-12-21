import { useMemo, useState } from 'react';
import { parseAttachmentHref } from '@beluga/shared/attachment-links.js';
import type { SlackBriefFile, SlackBriefLine, SlackBriefView } from '@beluga/shared/slack-brief.js';
import { Icon } from '../components/Icon.js';
import { Avatar, cx } from '../components/ui.js';
import { openExternal } from '../lib/system.js';
import { ImageGrid } from './ChatImages.js';
import type { ChatImage } from './images.js';
import { Markdown } from './Markdown.js';
import s from './slack-brief.module.css';

/** Posts shown at the end of a long thread, after its first one, before "Show N more". */
const TAIL = 3;

/** A post's saved photos, as the chat's own images (thumbnails that open in the lightbox). */
function imagesOf(files: readonly SlackBriefFile[]): ChatImage[] {
  return files.flatMap((f) => {
    const target = f.kind === 'image' && f.href ? parseAttachmentHref(f.href) : undefined;
    return target && f.href ? [{ href: f.href, ...target, label: f.name }] : [];
  });
}

function FileChips({ files }: { files: readonly SlackBriefFile[] }) {
  const rest = files.filter((f) => !(f.kind === 'image' && f.href));
  if (!rest.length) return null;
  return (
    <div className={s.files}>
      {rest.map((f, i) => (
        <span key={i} className={s.file} title={f.kind === 'image' ? 'An image Beluga could not read' : `${f.who}'s file`}>
          <Icon name={f.kind === 'image' ? 'image' : f.kind === 'text' ? 'fileText' : 'file'} size={11} />
          {f.name}
        </span>
      ))}
    </div>
  );
}

function Post({ line }: { line: SlackBriefLine }) {
  const images = useMemo(() => imagesOf(line.files), [line.files]);
  if (!line.who) return <div className={s.gap}>{line.text}</div>;
  return (
    <div className={cx(s.post, line.asked && s.asked)} data-slack-post={line.asked ? 'asked' : ''}>
      <Avatar name={line.who} id={`slack:${line.who}`} size={22} />
      <div className={s.postBody}>
        <div className={s.postHead}>
          <span className={s.who}>{line.who}</span>
          {line.asked ? <span className={s.askedTag}>asked Beluga</span> : null}
        </div>
        {line.text ? (
          <div className={s.text}>
            <Markdown text={line.text} typed />
          </div>
        ) : null}
        {line.shared.map((t, i) => (
          <div key={i} className={s.shared}>
            <Markdown text={t} typed />
          </div>
        ))}
        {images.length ? <ImageGrid images={images} /> : null}
        <FileChips files={line.files} />
      </div>
    </div>
  );
}

/**
 * A chat's first message when a Slack mention started it (src/core/slack/brief.ts): who asked
 * where, and the thread post by post, with the post that asked marked. The agent's note and tags
 * stay out of sight.
 */
export function SlackBriefCard({ brief }: { brief: SlackBriefView }) {
  const [open, setOpen] = useState(false);
  const posts = brief.thread;
  // A long thread: its first post (what it's about), then the newest ones.
  const hidden = open || posts.length <= TAIL + 2 ? 0 : posts.length - TAIL - 1;
  const shown = hidden ? [posts[0]!, ...posts.slice(-TAIL)] : posts;
  const inThread = posts.some((l) => l.asked);
  return (
    <div className={s.card} data-slack-brief="">
      <div className={s.head}>
        <Icon name="chat" size={12} />
        <span>
          {brief.followUp ? `${brief.asker} in Slack` : `${brief.asker} asked in Slack`}
          {brief.where ? <span> · {brief.where}</span> : null}
        </span>
      </div>
      {inThread ? null : brief.ask ? <div className={s.ask}>{brief.ask}</div> : <div className={s.noWords}>No words: the thread says what to do.</div>}
      {shown.length ? (
        <div className={s.thread} aria-label="Slack thread">
          {shown.map((line, i) => (
            <div key={i} className={s.slot}>
              <Post line={line} />
              {hidden && i === 0 ? (
                <button type="button" className={s.more} onClick={() => setOpen(true)}>
                  Show {hidden} more {hidden === 1 ? 'message' : 'messages'}
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {brief.files.length ? (
        <>
          {imagesOf(brief.files).length ? <ImageGrid images={imagesOf(brief.files)} /> : null}
          <FileChips files={brief.files} />
        </>
      ) : null}
      {brief.link ? (
        <button type="button" className={s.link} onClick={() => void openExternal(brief.link!)}>
          Open in Slack <Icon name="external" size={11} />
        </button>
      ) : null}
    </div>
  );
}
