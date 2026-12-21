import { describe, expect, it } from 'vitest';
import { attachFactoryExtension, attachFactoryHost, factoriesOf } from '../src/factory/host.js';
import { factorySlack, slackOnFactory } from '../src/core/slack/launch.js';
import { demoFactory } from '../src/machines/demo.js';

type Session = Parameters<typeof factorySlack>[0];
type Turns = Parameters<typeof factorySlack>[1];
type Service = Parameters<typeof slackOnFactory>[0];

describe('factoriesOf with the Slack extension on a factory (BLG-1621)', () => {
  it('returns without recursing and with the Slack view added', () => {
    const session = {} as Session;
    const factory = demoFactory(0);
    attachFactoryHost(session, { list: () => [factory], call: () => undefined });
    const service = { factorySlackView: () => ({ connected: true, team: 'Acme' }) } as unknown as Service;
    attachFactoryExtension(session, slackOnFactory(service, factorySlack(session, {} as Turns)), 'slack');

    const [own] = factoriesOf(session);
    expect(own?.id).toBe(factory.id);
    expect(own?.slack).toEqual({ connected: true, team: 'Acme' });
  });
});
