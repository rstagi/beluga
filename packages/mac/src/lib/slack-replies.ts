import type { AppState } from '@beluga/core/store.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { ActionItem } from '../components/SpecMenu.js';
import { toast } from './beluga.js';

/**
 * A chat started from Slack (docs/slack.md): a switch for its replies to the thread. Its reactions
 * on the ask go on either way. Nothing for any other chat.
 */
export function slackRepliesItems(state: AppState, client: SocketClient, channel: string): ActionItem[] {
  const on = state.slack.chats?.[channel];
  if (on === undefined) return [];
  return [
    {
      label: 'Replies to Slack',
      icon: 'chat',
      toggle: true,
      checked: on,
      onSelect: () => void client.api.slack.setReplies(channel, !on).catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error')),
    },
  ];
}
