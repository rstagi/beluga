import type { FactoryView } from '@beluga/shared/factory.js';
import type { ActionItem } from '../../components/SpecMenu.js';
import type { useFactoryCall } from './use-factory-call.js';

/**
 * Slack on a factory (BLG-1540), behind its page's •••: an admin connects the factory to the team's
 * Slack app (the one their own Beluga is connected to; the factory keeps it in its own slack.json).
 * Then the factory listens too, and runs members' mentions when they say so or their computers are off.
 */
export function slackMenuItem(factory: FactoryView, call: ReturnType<typeof useFactoryCall>): ActionItem {
  if (factory.slack.connected)
    return { label: `Disconnect Slack${factory.slack.team ? ` (${factory.slack.team})` : ''}`, icon: 'slack', onSelect: () => void call('factory.slack.disconnect', [factory.id], `${factory.name} no longer runs Slack mentions.`) };
  return { label: 'Connect Slack', icon: 'slack', onSelect: () => void call('factory.slack.connect', [factory.id], `${factory.name} now runs Slack mentions.`) };
}
