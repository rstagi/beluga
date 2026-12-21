import { z } from 'zod';
import { AppUpdateReport } from '../machines/app-update.js';
import { MACHINE_ICONS } from '../shared/settings-schema.js';
import { PHONE_WAITS } from '../machines/outbox-words.js';
import { MAX_ENV_SEND_BYTES, MAX_ENV_SEND_FILES } from '../shared/env-send.js';
import { MAX_UPLOAD_BYTES, UPLOAD_PIECE } from '../shared/uploads.js';

/**
 * Your devices and computers in the API (BLG-774, src/machines): a computer opening a pairing for
 * your app (`beluga pair --computer`), the app joining one with its link or code after both show
 * the same four pictures, the computers it drives, your device set, and forgetting a device of
 * yours everywhere. Which a phone may call is in src/companion/coverage.ts. Browser-safe: zod only.
 */

const deviceId = z.string().regex(/^[0-9a-f]{16}$/);

export const MACHINE_API = {
  // On a computer: open a one-time pairing for your app (10 minutes, one app) → { link, code, expiresAt }.
  // nearby (the welcome's I Already Use Beluga, BLG-1398): also announce it on the local network, and join only after machines.pair.allow here.
  'machines.pair.start': { args: z.tuple([z.object({ nearby: z.boolean().optional() }).strict().optional()]) },
  // On the new device: Allow the device of yours that found it (BLG-1398) → the pairing now.
  'machines.pair.allow': { args: z.tuple([]) },
  // On the new device: Not Me (the device that found it hears no).
  'machines.pair.decline': { args: z.tuple([]) },
  // In the app: new devices on this network waiting to join your devices (BLG-1398) → [{ id, name, platform }].
  'machines.nearby.list': { args: z.tuple([]) },
  // In the app: add one of them → the offer, as machines.join.start, with `choices` (pick the pictures it shows), then machines.join.approve.
  'machines.nearby.add': { args: z.tuple([z.string().regex(/^[0-9a-f]{12}$/)]) },
  // The pairing now: open (with the app waiting and its four pictures), how the last one ended, and whose this computer is.
  'machines.pair.status': { args: z.tuple([]) },
  // Close the pairing (a waiting app hears no).
  'machines.pair.cancel': { args: z.tuple([]) },
  // In the app: show a code the new device types (BLG-1404) → { code, expiresAt, ready }.
  'machines.invite.start': { args: z.tuple([]) },
  // In the app: the code now, and the device that typed it (with its offer once it answers, as machines.join.start; then machines.join.approve).
  'machines.invite.status': { args: z.tuple([]) },
  // In the app: close the code.
  'machines.invite.cancel': { args: z.tuple([]) },
  // On the new device, with I Already Use Beluga open: type your app's code; this device's pairing goes to it.
  'machines.invite.use': { args: z.tuple([z.string().trim().min(12).max(40)]) },
  // In the app: dial a computer's pairing link or code → { name, platform, version, fingerprint } once it answers.
  'machines.join.start': { args: z.tuple([z.string().trim().min(12).max(400)]) },
  // The pictures match: sign the computer in with your identity → the computer.
  'machines.join.approve': { args: z.tuple([]) },
  // Don't add it (the computer hears no).
  'machines.join.cancel': { args: z.tuple([]) },
  // Add Over SSH (BLG-781): the hosts your ssh config names, to pick from.
  'machines.ssh.hosts': { args: z.tuple([]) },
  // Add Over SSH: install and start Beluga on user@host (or a Host) when needed, open a pairing there and dial it → the offer, as machines.join.start.
  'machines.ssh.pair': { args: z.tuple([z.string().trim().min(1).max(255).regex(/^[^\s-]\S*$/)]) },
  // Set Up a Factory over SSH (BLG-1566): install Beluga on user@host (or a Host) when needed and run `beluga factory setup` there → { factory, link, code, expires }, the admin's invite.
  'machines.ssh.factorySetup': { args: z.tuple([z.string().trim().min(1).max(255).regex(/^[^\s-]\S*$/), z.string().trim().max(80).optional()]) },
  // Update It on a computer (BLG-777): ask (says what runs there, updates only if nothing does), when-idle, or now → what it does.
  'machines.update': { args: z.tuple([deviceId, z.enum(['ask', 'when-idle', 'now'])]) },
  // On a device with the app (BLG-1433): its window says how the update your other device asked for goes (phase, download, error).
  'machines.appUpdate.report': { args: z.tuple([AppUpdateReport]) },
  // Before the app updates to app protocol `ipc`: the computers that update would leave unable to connect.
  'machines.leftBehind': { args: z.tuple([z.number().int().min(0).max(1000)]) },
  // Rename a computer or pick its icon: kept on the computer, so every device shows the same → the computer.
  // This computer → { platform, kind, distro? } (BLG-1441), with { id, name, icon? } for its own row in Your Computers (BLG-1442); renamed with machines.look('here' or its id).
  'machines.here': { args: z.tuple([]) },
  'machines.look': { args: z.tuple([z.union([deviceId, z.literal('here')]), z.object({ name: z.string().trim().min(1).max(64).optional(), icon: z.enum(MACHINE_ICONS).optional() }).strict()]) },
  // Where new work goes now, as Run New Work On says (here, a computer, or the least busy one) and why.
  'machines.placement': { args: z.tuple([]) },
  // The computers this app drives.
  'machines.list': { args: z.tuple([]) },
  // Try to reach a computer of yours now (BLG-1325: before work starts there, when it looked asleep or offline) → it as listed after, or null.
  'machines.reach': { args: z.tuple([deviceId]) },
  // Every device of your set this install knows: phones, apps and computers, with their roles.
  'machines.devices': { args: z.tuple([]) },
  // Forget a device of yours (by id): cut off here at once, and on every other device of yours as they hear.
  'machines.forget': { args: z.tuple([deviceId]) },
  // On a computer (BLG-787): get the project at this git origin ready here (folder, clone, the tools it needs, its setup) → the run to follow.
  // Arg 1: a git address, or a Plastic project's identity ("plastic:<rep>", spaces allowed: cm only, never a shell) with its branch in arg 3.
  'machines.ready.start': { args: z.tuple([z.string().trim().min(4).max(500).regex(/^(?:[^\s-]\S*|plastic:[\p{L}\p{N}_ .@/:+-]{1,300})$/u), z.string().trim().min(1).max(100).optional(), z.object({ branch: z.string().min(1).max(250), codeOnly: z.boolean().optional() }).optional()]) },
  // How a run is going: each step, and what's missing when it waits on you.
  'machines.ready.status': { args: z.tuple([z.string().uuid()]) },
  // You said yes: install what's missing there (a user-level way first), then go on.
  'machines.ready.install': { args: z.tuple([z.string().uuid()]) },
  // In the app or phone (BLG-1408): Set Up computer `id`: install what isn't there (gh, Claude Code; with { desktop }: only a desktop's packages, BLG-1534) and sign each in → the run, followed by the daemon.
  'machines.setup.start': { args: z.tuple([deviceId, z.object({ desktop: z.literal(true).optional() }).strict().optional()]) },
  // How Set Up on computer `id` is going: each step, and the link and code of a sign-in that waits on you (null: none).
  'machines.setup.status': { args: z.tuple([deviceId]) },
  // The code Claude's sign-in page showed you, for the sign-in waiting on computer `id`.
  'machines.setup.paste': { args: z.tuple([deviceId, z.string().trim().min(1).max(2000)]) },
  // Stop Set Up on computer `id`.
  'machines.setup.stop': { args: z.tuple([deviceId]) },
  // .env files for a worktree on a computer (BLG-800). On the computer, asked by your app over its link:
  // the worktree's project and the env files its folder has → { project: { name, remote? }, files } (names only).
  'machines.env.here': { args: z.tuple([z.string().min(1).max(200)]) },
  // On the computer: env files your app sent (base64), written 0600 into those worktrees' project folders and the worktrees, never over one there → { written }.
  'machines.env.receive': {
    args: z.tuple([
      z.array(z.string().min(1).max(200)).min(1).max(16),
      z.array(z.object({ path: z.string().min(1).max(400), data: z.string().max(Math.ceil((MAX_ENV_SEND_BYTES * 4) / 3) + 4) }).strict()).max(MAX_ENV_SEND_FILES),
    ]),
  },
  // Files you add to a chat on a computer (BLG-793). On the computer: one piece of a file your app sends → { received }, or for the last { path, name, size, image } (in ~/.beluga/uploads there).
  'machines.upload.put': {
    args: z.tuple([
      z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      z.object({ name: z.string().min(1).max(200), mime: z.string().max(100), size: z.number().int().min(0).max(MAX_UPLOAD_BYTES), off: z.number().int().min(0), b64: z.string().max(Math.ceil(UPLOAD_PIECE / 3) * 4 + 4), eof: z.boolean() }).strict(),
    ]),
  },
  // In the app: send the piece of a file on this Mac at `off` to computer `id`, upload `n` → { sent, total, name, path?, image? } (path: where it is there, once all of it is).
  // `env`: you said Send Once for this env file (BLG-854); a refused file never goes.
  'machines.upload.send': { args: z.tuple([deviceId, z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), z.string().min(1).max(4096), z.number().int().min(0), z.object({ env: z.boolean().optional() }).strict().optional()]) },
  // In the app: what becomes of files dropped on a chat on a computer → [{ path, name, verdict: send | ask | refuse, reason? }] (an env file asks first; keys and credential folders are refused).
  'machines.upload.check': { args: z.tuple([z.array(z.string().min(1).max(4096)).min(1).max(64)]) },
  // A folder dropped or pasted on a chat on a computer (BLG-1436). In the app: a folder on this Mac as the files that go
  // → { name, files: [{ path, rel, size }], left } (keys, env files, links, .git and node_modules stay; too big throws).
  'machines.upload.walk': { args: z.tuple([z.string().min(1).max(4096)]) },
  // In the app: the files of a folder, sent there one by one, put back together as the folder on computer `id` → { path } (there).
  'machines.upload.folder': { args: z.tuple([deviceId, z.string().min(1).max(200), z.array(z.object({ path: z.string().min(1).max(4096), rel: z.string().min(1).max(1024) }).strict()).min(1).max(500)]) },
  // On the computer: files your app sent (in its uploads) moved into one new folder there → { path }.
  'machines.upload.place': { args: z.tuple([z.string().min(1).max(200), z.array(z.object({ path: z.string().min(1).max(4096), rel: z.string().min(1).max(1024) }).strict()).min(1).max(500)]) },
  // Open in Finder and editors, for a computer (BLG-794). On the computer: the piece of a file (its whole path) at `off`, for your app to download → { b64, total, eof }; never a secret.
  'machines.download.piece': { args: z.tuple([z.string().min(1).max(4096), z.number().int().min(0)]) },
  // On a computer: a small preview of a picture there (its whole path), at most `px` on its longest side, for a chat on your app's screen (BLG-1424)
  // → { b64, mime, total, mtime }, or { same: true, total, mtime } when `have` is still its version (no bytes). Never a secret, only pictures.
  'machines.download.thumb': { args: z.tuple([z.string().min(1).max(4096), z.number().int().min(64).max(2048), z.object({ total: z.number().int().min(0), mtime: z.number().int().min(0) }).strict().optional()]) },
  // On a device of yours: one command your agent on another device of yours asked for (BLG-1414, its run_on), run as you → { ok, exitCode, output, truncated, timedOut, cwd, ms, error }; never one touching secrets.
  'machines.exec': { args: z.tuple([z.string().min(1).max(8000), z.object({ cwd: z.string().max(4096).optional(), timeoutSec: z.number().int().min(1).max(600).optional() }).strict().optional()]) },
  // On a device of yours: a job your agent on another device of yours hands to an agent here (BLG-1420, its ask_person): a chat of its own here takes it → { message, chat, title }.
  'machines.ask': { args: z.tuple([z.object({ id: z.string().min(1).max(64), ask: z.string().min(1).max(16_000), summary: z.string().max(140).optional(), project: z.string().min(1).max(80).optional(), from: z.object({ device: z.string().min(1).max(128), name: z.string().min(1).max(120), chat: z.string().min(1).max(400).optional(), title: z.string().max(200).optional(), agent: z.string().max(64).optional() }).strict() }).strict()]) },
  // On a device of yours: that job's chat, until its answer is in or `waitSec` pass → { state, answer }.
  'machines.ask.wait': { args: z.tuple([z.string().min(1).max(64), z.number().int().min(1).max(600)]) },
  // On a device of yours: that job's chat stops (its asker cancelled it).
  'machines.ask.stop': { args: z.tuple([z.string().min(1).max(64)]) },
  // In the app: download a file of computer `id` (its whole path there) into ~/Downloads/Beluga → where it's saved.
  'machines.download.fetch': { args: z.tuple([deviceId, z.string().min(1).max(4096)]) },
  // In the app: a local copy of a file of computer `id` (its whole path there), fetched when it's not kept or changed there (BLG-1417) → { path, offline? };
  // `maxBytes`: not fetched when bigger (a picture a chat posted comes on its own only when small). Offline with nothing kept: fails saying so. Never a secret.
  'machines.download.copy': { args: z.tuple([deviceId, z.string().min(1).max(4096), z.object({ maxBytes: z.number().int().min(1).optional() }).strict().optional()]) },
  // In the app: the kept preview of a picture of computer `id` (its whole path there), fetched small from there when it's not kept or changed (BLG-1424) → { path, offline? }.
  // The whole picture does not move for it (machines.download.copy does that, when it's opened). Offline with nothing kept: fails saying so. Never a secret.
  'machines.download.preview': { args: z.tuple([deviceId, z.string().min(1).max(4096)]) },
  // In the app: the editor that opens a computer's folders over Remote-SSH → 'vscode' or 'cursor'.
  'machines.editor': { args: z.tuple([]) },
  // On a computer: every worktree's listening ports (BLG-802), for your app to forward → [{ workspaceId, port, name }].
  'machines.ports': { args: z.tuple([]) },
  // In the app: what's forwarded from your computers now → [{ machineId, workspaceId, port, local, name }].
  'machines.forwards': { args: z.tuple([]) },
  // In the app: share this Mac's localhost:<port> with a worktree on one of your computers (BLG-804), reachable there at localhost:<port> → the shares.
  'machines.share': { args: z.tuple([z.string().min(1).max(200), z.number().int().min(1).max(65535)]) },
  // Stop sharing it with that worktree: closed there at once → the shares.
  'machines.unshare': { args: z.tuple([z.string().min(1).max(200), z.number().int().min(1).max(65535)]) },
  // In the app: answer an ask (Send Once, Always for This Project, Don't Send) → { sent } (file names).
  'machines.env.decide': { args: z.tuple([z.string().uuid(), z.enum(['once', 'always', 'never'])]) },
  // The projects whose env files go to your computers without asking (Settings › Your Computers).
  'machines.env.always': { args: z.tuple([]) },
  // Take Always back for a project (by its folder): asked again next time → the list now.
  'machines.env.forget': { args: z.tuple([z.string().min(1).max(4096)]) },
  // Keep My Secrets in Sync With a computer (BLG-805: your own variables follow, after this one ask per computer), or stop → the computer.
  'machines.secrets': { args: z.tuple([deviceId, z.boolean()]) },
  // How your settings sync across your devices: how many, and conflicts to say (the same setting changed on two while apart).
  'machines.settingsSync': { args: z.tuple([]) },
  // Clear the conflicts Settings says (Got It).
  'machines.settingsSync.clear': { args: z.tuple([]) },
  // Let a computer without the app on your friends network as one more of your computers (Be Me While My Devices Sleep, BLG-1440/1486), or no longer → that computer.
  'machines.standIn': { args: z.tuple([deviceId, z.boolean()]) },
  // Keep running when the app quits (BLG-1329): on for a computer of yours, off for your app Mac unless you say → on, why, your choice.
  'machines.keepRunning': { args: z.tuple([]) },
  // Settings › Your Computers › Keep Running When You Quit: on, off (stops fully when you quit), or as Beluga decides → the same.
  // A copied ~/.beluga (BLG-1328): whether this install is a copy held offline, and from where → { copied, since?, from? }.
  'machines.copy': { args: z.tuple([]) },
  // The copy is you (Move My Account Here, a new logic board): this hardware is written down and it goes online → the same.
  'machines.copy.keepHere': { args: z.tuple([]) },
  // Make It One of My Devices (BLG-1339): the copy signs itself in as a new device of yours, and goes online → { copied: false, device, network }.
  'machines.copy.makeMine': { args: z.tuple([]) },
  // Start Fresh (BLG-1339): the copied account kept aside in ~/.beluga, a new one here → { copied: false, keptIn }.
  'machines.copy.startFresh': { args: z.tuple([]) },
  // Messages waiting for a computer that's offline (BLG-1333), in a conversation there when given → [{ id, channel, text, at }], oldest first.
  'machines.outbox': { args: z.tuple([deviceId, z.string().min(1).max(300).optional()]) },
  // Your phone leaves an ask or a new worktree for a computer it can't reach (BLG-1432): it waits here and goes when the computer is back → { waiting }.
  'machines.outbox.add': { args: z.tuple([deviceId, z.object({ method: z.enum(PHONE_WAITS), args: z.array(z.unknown()).max(8) })]) },
  // Cancel a waiting message: it won't be sent → whether it was waiting.
  'machines.outbox.cancel': { args: z.tuple([z.string().uuid()]) },
  'machines.keepRunning.set': { args: z.tuple([z.enum(['on', 'off', 'default'])]) },
  // ---- a factory's computer (BLG-1521): its desktop, SSH, and local models. Not built yet: each answers that it isn't ready.
  // A computer's desktop on this screen: start, stop, how it is, and take or give back control.
  'machines.desktop.start': { args: z.tuple([deviceId]) },
  'machines.desktop.stop': { args: z.tuple([deviceId]) },
  'machines.desktop.status': { args: z.tuple([deviceId]) },
  'machines.desktop.control': { args: z.tuple([deviceId, z.boolean()]) },
  // Let an SSH public key into a computer (its ~/.ssh/authorized_keys), on that computer; from this Mac, it's asked there → whether it was added now.
  'machines.ssh.authorize': { args: z.tuple([deviceId, z.string().trim().min(16).max(16_000).regex(/^(ssh-|ecdsa-|sk-)\S+ \S+/)]) },
  // Real ssh through Beluga (BLG-1531). On the computer: who Beluga runs as, its host keys, whether sshd answers → SshHere.
  'machines.ssh.here': { args: z.tuple([]) },
  // On this Mac: Beluga's ssh hosts and whether ~/.ssh/config includes them → SshStatus.
  'machines.ssh.status': { args: z.tuple([]) },
  // Set Up SSH for a computer: its Host block, host keys, this Mac's key let in there; true: you said yes to the Include line → SshAccess.
  'machines.ssh.setUp': { args: z.tuple([deviceId, z.boolean().optional()]) },
  // For `beluga ssh-proxy`: a one-time local port that reaches the computer's port 22 → { port, token }.
  'machines.ssh.proxy': { args: z.tuple([z.string().trim().min(1).max(120)]) },
  // Use a computer's local model from here (a port forwarded to it), or stop.
  'machines.models.useHere': { args: z.tuple([deviceId, z.string().min(1).max(200)]) },
  'machines.models.stop': { args: z.tuple([deviceId, z.string().min(1).max(200).optional()]) },
  // The computers whose models are used here (BLG-1532): each one's endpoint and address, never its key → ModelsHereView[].
  'machines.models.list': { args: z.tuple([]) },
  // The key a computer's models port here asks for (Copy Key) → string.
  'machines.models.key': { args: z.tuple([deviceId]) },
} as const;
