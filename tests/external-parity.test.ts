import { describe, expect, it } from 'vitest';
import { EXTERNAL_ACCESS, type ExternalAccess, REFUSAL_KIND } from '../src/external/coverage.js';
import { type Method, METHODS } from '../src/ipc/api.js';
import { ALL_METHOD_ROWS, rowsHere } from '../src/external/adapters/tools/method-rows.js';

const entries = Object.entries(EXTERNAL_ACCESS) as ReadonlyArray<readonly [Method, ExternalAccess]>;
const refusals = entries.flatMap(([m, a]) => (typeof a === 'object' ? [[m, a.refused] as const] : []));
const named = (access: ExternalAccess): Method[] => entries.filter(([, a]) => a === access).map(([m]) => m);

/** Methods that look like screen work but change what Beluga keeps, or read data. Kept short, by hand. */
const NEVER_UI_ONLY: readonly Method[] = ['session.clearChat', 'session.setPrefs', 'session.rename', 'workspaces.remove', 'workspaces.setGroup', 'workspaces.hideProject', 'workspaces.commit', 'files.save', 'files.read', 'diff.load', 'board.move', 'plans.approve', 'people.setTrust', 'network.messages.delete'];

/** What has no meaning without a window or the phone's screen (decision mcp-parity): judged by hand, one by one. */
const WINDOW_ONLY: readonly Method[] = [
  'session.copyInvite',
  'session.copyLastAnswer',
  'session.copyText',
  'session.zoom',
  'session.follow',
  'session.testNotification',
  'questions.pick',
  'invites.copyLink',
  'diff.select',
  'shell.openEntry',
  'files.browseTo',
  'files.enter',
  'files.up',
  'files.open',
  'files.openSpec',
  'files.closeViewer',
  'files.localImage',
  'files.readImage',
  'workspaces.open',
  'workspaces.openInFinder',
  'workspaces.showConversation',
  'workspaces.selectFile',
  'workbench.openPr',
  'workbench.openHit',
  'attachments.add',
  'attachments.addFile',
  'attachments.addText',
  'attachments.reattach',
  'attachments.expand',
  'attachments.open',
  'local.openFolder',
  'network.files.open',
  'network.files.reveal',
  'sentinel.documentOpen',
  'sentinel.storageOpen',
  'sentinel.runFileOpen',
  'sentinel.dataReveal',
  'plans.showConflict',
  'companion.openOnMac',
  'issues.openPull',
  'agentTerm.visual',
  'projects.openDevDrive',
  'workspaces.diffAhead',
  'workspaces.fixFailedStep',
  'session.dismissTaskRun',
  'machines.here',
];

/** Actions a tool should reach and does not yet: each waits on its proposed task. Nothing joins this list. */
const NOT_YET: readonly Method[] = [
  'machines.download.fetch',
  'machines.download.piece',
  'machines.outbox',
  'machines.outbox.cancel',
  'machines.reach',
  'machines.ready.start',
  'machines.ready.status',
  'machines.upload.check',
  'machines.upload.put',
  'machines.upload.send',
  'plans.moveCheck',
  'plans.moveChunk',
  'plans.moveDone',
  'plans.moveLand',
  'plans.movePack',
  'plans.moveReceive',
  'plans.moveUndo',
  'sentinel.moveCheck',
  'sentinel.moveChunk',
  'sentinel.moveDrop',
  'sentinel.moveLand',
  'sentinel.movePack',
  'sentinel.moveReceive',
  'workspaces.moveCheck',
  'workspaces.moveChunk',
  'workspaces.moveDone',
  'workspaces.moveLand',
  'workspaces.movePack',
  'workspaces.moveReceive',
  'workspaces.moveUndo',
];

describe('the external classification table', () => {
  it('refuses only for a kind decision mcp-parity allows, and keeps ui_only to what needs a window (B2-94)', () => {
    for (const [method, reason] of refusals) expect(REFUSAL_KIND.get(reason), `${method}: ${reason}`).toBeDefined();
    expect(refusals.filter(([, r]) => REFUSAL_KIND.get(r) === 'not_yet').map(([m]) => m).sort()).toEqual([...NOT_YET].sort());
    expect(named('ui_only').sort()).toEqual([...WINDOW_ONLY].sort());
  });

  it('gives Plastic and project set-up their tools (B2-94)', () => {
    for (const m of ['projects.plasticToAdd', 'projects.plasticBranches', 'projects.setTasksUse', 'projects.setWorkedOn', 'git.plasticReview', 'projects.devDrivePlan'] as const) expect(EXTERNAL_ACCESS[m], m).toBe('covered');
    for (const m of ['projects.setPendingChanges', 'projects.devDriveChat'] as const) expect(EXTERNAL_ACCESS[m], m).toBe('gated');
  });

  it('lists the Dev Drive tools only on Windows', () => {
    const names = (platform: NodeJS.Platform) => rowsHere(ALL_METHOD_ROWS, platform).map((r) => r.name).filter((n) => n.includes('dev_drive'));
    expect(names('win32')).toHaveLength(4);
    expect(names('darwin')).toEqual([]);
    expect(names('linux')).toEqual([]);
  });

  it('decides each API method, and nothing else', () => {
    expect([...METHODS].sort()).toEqual(entries.map(([m]) => m).sort());
  });

  it('keeps a method that changes state or reads data out of ui_only', () => {
    const uiOnly = named('ui_only');
    expect(uiOnly.length).toBeGreaterThan(0);
    expect(NEVER_UI_ONLY.filter((m) => uiOnly.includes(m))).toEqual([]);
  });

  it('refuses what no answer opens: approvals, grants, secret values, a browser session', () => {
    for (const m of METHODS.filter((x) => x.startsWith('external.'))) expect(EXTERNAL_ACCESS[m], m).toHaveProperty('refused');
    for (const m of ['host.answerApproval', 'gateway.confirm', 'gateway.decide', 'env.get', 'env.claudeDotenv', 'stripe.connect', 'sentinel.rotateSecret', 'web.link', 'web.public', 'web.tailscale'] as const) expect(EXTERNAL_ACCESS[m], m).toHaveProperty('refused');
  });

  it('an agent acts on the phone with a tool, and sets it up after one card', () => {
    for (const m of ['act', 'setUpLink', 'macros', 'macroRun', 'macroDelete'] as const) expect(EXTERNAL_ACCESS[`companion.phone.${m}`], m).toBe('covered');
    for (const m of ['use', 'pairAdb', 'wifi', 'pairCable', 'settings'] as const) expect(EXTERNAL_ACCESS[`companion.phone.${m}`], m).toBe('gated');
  });

  it('the former human-only operations ask one time', () => {
    for (const m of ['people.setTrust', 'session.setAccess', 'plans.approve', 'invites.create', 'session.setPrefs'] as const) expect(EXTERNAL_ACCESS[m], m).toBe('gated');
  });
});
