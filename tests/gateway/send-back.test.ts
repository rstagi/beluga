import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { filesOutside, readResultFiles } from '../../src/core/gateway/result.js';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { type Node, node, task } from './helpers.js';

/**
 * A friend's agent sends files back with its answer (BLG-1225): it is told how, send_file is
 * stopped without asking the owner, and files outside the task's folder ask the owner once.
 */

const scratch = (name: string): string => mkdtempSync(path.join(os.tmpdir(), `send-back-${name}-`));
const resultBlock = (files: readonly string[]): string => ['Here are the reports.', '```beluga-result', JSON.stringify({ files }), '```'].join('\n');

describe('files outside the task folder', () => {
  it('are found (never secrets or missing files), and go once approved', async () => {
    const root = scratch('root');
    const home = scratch('home');
    writeFileSync(path.join(root, 'inside.md'), 'in');
    writeFileSync(path.join(home, 'report.md'), 'report');
    mkdirSync(path.join(home, '.ssh'));
    writeFileSync(path.join(home, '.ssh', 'id_rsa'), 'key');
    const wanted = [path.join(root, 'inside.md'), path.join(home, 'report.md'), path.join(home, '.ssh', 'id_rsa'), path.join(home, 'gone.md'), 'relative.md'];
    const outside = await filesOutside(wanted, { roots: [root], home });
    expect(outside.map((f) => path.basename(f))).toEqual(['report.md']);

    const before = await readResultFiles(wanted.slice(0, 2), { roots: [root], anywhere: false, home });
    expect(before.skipped).toEqual(['report.md (outside the folder the task ran in)']);
    const after = await readResultFiles(wanted.slice(0, 2), { roots: [root], approved: outside, anywhere: false, home });
    expect(after.skipped).toEqual([]);
    expect(after.files.map((f) => f.name)).toEqual(['inside.md', 'report.md']);
  });
});

describe('a friend asks for files', () => {
  let net: Crowd;
  beforeAll(async () => {
    net = await crowd();
  }, 30_000);
  afterAll(async () => {
    await net?.close();
  });

  async function pair(a: string, b: string): Promise<[Node, Node]> {
    const x = await node(net, a);
    const y = await node(net, b);
    await befriend(x.person, y.person);
    x.trust(y.id, 'trusted');
    return [x, y];
  }

  /** Bob's Claude tries send_file first (as safal's did), then answers with the files block. */
  function answersWith(bob: Node, file: string, vetoes: Array<string | undefined>): void {
    bob.claude.answer = (input) => {
      vetoes.push(input.vetTool?.('mcp__beluga__send_file', { peer: 'kay', path: file }));
      return resultBlock([file]);
    };
  }

  it('send_file is not vetoed; one yes sends the file outside the folder back', async () => {
    const [kay, bob] = await pair('sbA1', 'sbA2');
    const file = path.join(scratch('bob-home'), 'beluga-stall-report.md');
    writeFileSync(file, '# stall report');
    const vetoes: Array<string | undefined> = [];
    answersWith(bob, file, vetoes);
    const t = kay.gw.ask({ person: 'sbA2', ask: 'send me beluga-stall-report.md', needs: ['files'], by: 'agent' });
    await settle(() => bob.approvals.length === 1);
    bob.approvals[0]!.answer('yes');
    await settle(() => bob.approvals.some((p) => p.kind === 'tool'));
    const sendBack = bob.approvals.filter((p) => p.kind === 'tool');
    expect(sendBack).toHaveLength(1);
    expect(sendBack[0]!.once).toBe(true);
    sendBack[0]!.answer('yes');
    await settle(() => task(kay, t.id)?.state === 'done' && (task(kay, t.id)?.result?.files.length ?? 0) > 0);
    expect(vetoes).toEqual([undefined]);
    expect(task(kay, t.id)?.result?.files.map((f) => f.name)).toEqual(['beluga-stall-report.md']);
    expect(task(kay, t.id)?.result?.problems ?? []).toEqual([]);
  }, 60_000);

  it('a no leaves the file out', async () => {
    const [kay, bob] = await pair('sbB1', 'sbB2');
    const file = path.join(scratch('bob-home'), 'notes.md');
    writeFileSync(file, 'notes');
    answersWith(bob, file, []);
    const t = kay.gw.ask({ person: 'sbB2', ask: 'send me notes.md', needs: ['files'], by: 'agent' });
    await settle(() => bob.approvals.length === 1);
    bob.approvals[0]!.answer('yes');
    await settle(() => bob.approvals.some((p) => p.kind === 'tool'));
    bob.approvals.find((p) => p.kind === 'tool')!.answer('no');
    await settle(() => task(kay, t.id)?.state === 'done');
    expect(task(kay, t.id)?.result?.files).toEqual([]);
    // The requester hears it too (BLG-1228), and why: the owner said no, not "outside the folder".
    expect(task(bob, t.id)?.result?.problems).toHaveLength(1);
    expect(task(kay, t.id)?.result?.problems).toHaveLength(1);
  }, 60_000);
});

describe('a request nobody answers (BLG-1227)', () => {
  let net: Crowd;
  beforeAll(async () => {
    net = await crowd();
  }, 30_000);
  afterAll(async () => {
    await net?.close();
  });

  it('nobody answering fails it, and a real no is declined', async () => {
    const kay = await node(net, 'sbC1');
    const bob = await node(net, 'sbC2');
    await befriend(kay.person, bob.person);
    kay.trust(bob.id, 'trusted');
    const quiet = kay.gw.ask({ person: 'sbC2', ask: 'send me the report', by: 'agent' });
    await settle(() => bob.approvals.length === 1);
    bob.approvals[0]!.expire();
    await settle(() => task(kay, quiet.id)?.state === 'failed');

    const no = kay.gw.ask({ person: 'sbC2', ask: 'send me the other report', by: 'agent' });
    await settle(() => bob.approvals.length === 2);
    bob.approvals[1]!.answer('no');
    await settle(() => task(kay, no.id)?.state === 'declined');
  }, 60_000);
});

describe('finding a friend by name (BLG-1229)', () => {
  let net: Crowd;
  beforeAll(async () => {
    net = await crowd();
  }, 30_000);
  afterAll(async () => {
    await net?.close();
  });

  it('"safaleventd1" finds the friend who goes by "Safa Levent D1"', async () => {
    const kay = await node(net, 'sbD1');
    const safa = await node(net, 'Safa Levent D1');
    await befriend(kay.person, safa.person);
    kay.trust(safa.id, 'trusted');
    const t = kay.gw.ask({ person: 'safaleventd1', ask: 'send me the report', by: 'agent' });
    expect(t.peerName).toBe('Safa Levent D1');
    expect(() => kay.gw.ask({ person: 'nobodyd1', ask: 'hi', by: 'agent' })).toThrow();
  }, 60_000);
});
