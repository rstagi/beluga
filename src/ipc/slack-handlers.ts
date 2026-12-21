import type { Session } from '../core/session.js';
import { needSlack } from '../core/slack/launch.js';
import { createAppUrl, slackManifest } from '../core/slack/manifest.js';
import type { Args, Method } from './api.js';

/** What each `slack.*` method does (see slack-api.ts). Results never carry a token. */

type SlackMethod = Extract<Method, `slack.${string}`>;
type SlackHandlers = { readonly [M in SlackMethod]: (s: Session, ...args: Args<M>) => unknown };

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

/** A failure is an answer the page shows next to the field, not a failed call. */
async function answer<T extends object>(run: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, ...(await run()) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export const SLACK_HANDLERS = {
  'slack.manifest': () => {
    const manifest = slackManifest();
    return { manifest: JSON.stringify(manifest, null, 2), url: createAppUrl(manifest) };
  },
  'slack.setup': (s, bot, app) => answer(() => needSlack(s).setup(bot, app)),
  'slack.connectLink': (s, url) => answer(() => needSlack(s).connectLink(url)),
  'slack.answerLink': (s, yes) => answer(async () => (await needSlack(s).answerLink(yes), {})),
  'slack.disconnect': (s) => needSlack(s).disconnect(),
  'slack.setProjects': (s, channels, defaultProject) => needSlack(s).setProjects(channels, defaultProject ?? null),
  'slack.pause': (s, until) => needSlack(s).pause(until ?? null),
  'slack.setReplies': (s, chat, on) => needSlack(s).setReplies(chat, on),
  'slack.channels': (s) => needSlack(s).channels(),
  // Where mentions run (BLG-1540): your computers, a factory you're in, or ask each time.
  'slack.setRunMentionsOn': (s, runOn) => needSlack(s).setRunOn(runOn),
} satisfies SlackHandlers;
