import type { Session } from '../core/session.js';
import { factoriesOf, factoryCall, type FactoryMethod } from '../factory/host.js';
import type { Args } from './api.js';

/** What each `factory.*` method does (see factory-api.ts): the host's answer, or that factories aren't ready yet. */

type FactoryHandlers = { readonly [M in FactoryMethod]: (s: Session, ...args: Args<M>) => unknown };

const via =
  <M extends Exclude<FactoryMethod, 'factory.list'>>(method: M) =>
  (s: Session, ...args: Args<M>): unknown =>
    factoryCall(s, method, args);

export const FACTORY_HANDLERS = {
  'factory.list': (s) => factoriesOf(s),
  'factory.join': via('factory.join'),
  'factory.leave': via('factory.leave'),
  'factory.invite': via('factory.invite'),
  'factory.requests.approve': via('factory.requests.approve'),
  'factory.requests.decline': via('factory.requests.decline'),
  'factory.members.setRole': via('factory.members.setRole'),
  'factory.members.remove': via('factory.members.remove'),
  'factory.rename': via('factory.rename'),
  'factory.setIcon': via('factory.setIcon'),
  'factory.update': via('factory.update'),
  'factory.access.set': via('factory.access.set'),
  'factory.knock': via('factory.knock'),
  'factory.knock.answer': via('factory.knock.answer'),
  'factory.claim': via('factory.claim'),
  'factory.release': via('factory.release'),
  'factory.signIn.start': via('factory.signIn.start'),
  'factory.signIn.paste': via('factory.signIn.paste'),
  'factory.signIn.remove': via('factory.signIn.remove'),
  'factory.github.signIn': via('factory.github.signIn'),
  'factory.github.signOut': via('factory.github.signOut'),
  'factory.git.identity': via('factory.git.identity'),
  'factory.runners.add': via('factory.runners.add'),
  'factory.runners.remove': via('factory.runners.remove'),
  'factory.queue.list': via('factory.queue.list'),
  'factory.queue.move': via('factory.queue.move'),
  'factory.queue.cancel': via('factory.queue.cancel'),
  'factory.queue.limits': via('factory.queue.limits'),
  'factory.unattended.set': via('factory.unattended.set'),
  'factory.takeOver': via('factory.takeOver'),
  'factory.item.ending': via('factory.item.ending'),
  'factory.pickUp': via('factory.pickUp'),
  'factory.upkeep.set': via('factory.upkeep.set'),
  'factory.setup.status': via('factory.setup.status'),
  'factory.setup.install': via('factory.setup.install'),
  'factory.setup.addProject': via('factory.setup.addProject'),
  'factory.setup.setVariable': via('factory.setup.setVariable'),
  'factory.setup.importEnv': via('factory.setup.importEnv'),
  'factory.drop.set': via('factory.drop.set'),
  'factory.drop.mine': via('factory.drop.mine'),
  'factory.drop.newAddress': via('factory.drop.newAddress'),
  'factory.runThere': via('factory.runThere'),
  'factory.task.doHere': via('factory.task.doHere'),
  'factory.follow': via('factory.follow'),
  'factory.unfollow': via('factory.unfollow'),
  'factory.slack.connect': via('factory.slack.connect'),
  'factory.slack.disconnect': via('factory.slack.disconnect'),
  'factory.slack.take': via('factory.slack.take'),
} satisfies FactoryHandlers;
