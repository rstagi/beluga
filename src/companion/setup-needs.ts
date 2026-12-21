import { type SetupRun, hostOf, setupLine, waitingStep } from '../machines/setup-model.js';
import type { NeedsYou } from './protocol.js';

/**
 * Set Up on your computers in the phone's Needs You (BLG-1408): a sign-in that waits on you, with
 * the page to open on the phone and gh's code (or a box for the code Claude's page shows), and Stop;
 * and a Set Up that stopped on a problem, with Try Again. One that's going without you, or done,
 * isn't here: the computer's own line says it.
 */
export function setupNeeds(runs: ReadonlyArray<{ readonly id: string; readonly run: SetupRun }> | undefined): NeedsYou[] {
  return (runs ?? []).flatMap(({ id, run }): NeedsYou[] => {
    const stop = { label: 'Stop', tone: 'danger' as const, method: 'machines.setup.stop', args: [id] };
    const step = waitingStep(run);
    if (run.state === 'waiting' && step?.signIn) {
      const { url, code, paste } = step.signIn;
      const where = hostOf(url);
      return [
        {
          id: `setup:${id}:${step.id}`,
          kind: 'setup',
          title: `${step.label} on ${run.computer}`.slice(0, 500),
          detail: code ? `Open ${where} and enter ${code}. ${run.computer} finishes by itself.` : `Open the link, sign in, and send the code Claude shows. ${run.computer} finishes by itself.\n${url}`,
          from: run.computer.slice(0, 100),
          askedAt: run.at,
          link: { url, label: code ? 'Open GitHub' : 'Open Claude', ...(code ? { code } : {}) },
          actions: [stop],
          ...(paste ? { answer: { method: 'machines.setup.paste', args: [id, ''], slot: [1], text: true, picks: false, label: 'Send Code' } } : {}),
        },
      ];
    }
    const failed = run.steps.find((s) => s.state === 'failed' && s.error);
    if (run.state === 'failed' && failed) {
      return [
        {
          id: `setup:${id}:failed:${run.id}`,
          kind: 'setup',
          title: `Set Up stopped on ${run.computer}`.slice(0, 500),
          detail: setupLine(run).slice(0, 2000),
          from: run.computer.slice(0, 100),
          askedAt: run.at,
          actions: [{ label: 'Try Again', tone: 'main', method: 'machines.setup.start', args: [id] }],
        },
      ];
    }
    return [];
  });
}
