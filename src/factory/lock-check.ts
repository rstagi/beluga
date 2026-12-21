import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';

/**
 * The whole device, not only Beluga (BLG-1583): what still listens beyond the tailnet, each with the
 * one line that closes it. Beluga's door is one way into the computer; its ssh server and its model
 * server are others. `beluga factory lock check` lists them and changes nothing; `harden` applies
 * the firewall part (ufw on Linux), at the console with administrator rights, after asking.
 *
 * The rules are pure (checkDevice, on fixed readings); reading the device goes through small parsers
 * of `ss`, `lsof`, `netstat`, `tailscale status --json` and `ufw status verbose`.
 */

export interface Listener {
  readonly address: string;
  readonly port: number;
  readonly process?: string;
}

export interface TailscaleReading {
  readonly ips: readonly string[];
  readonly tagged: boolean;
  /** When this machine's key expires (ms); undefined: expiry is off. */
  readonly keyExpiry?: number;
}

export type FirewallReading =
  | { readonly tool: 'ufw'; readonly active: boolean; readonly incoming?: 'deny' | 'reject' | 'allow'; readonly tailscaleIn: boolean; /** Rules that let traffic in from anywhere, not only on tailscale0 ("22/tcp"). */ readonly anywhere: readonly string[] }
  | { readonly tool: 'none' }
  | { readonly tool: 'unknown'; readonly why: string };

export interface DeviceReading {
  readonly platform: NodeJS.Platform;
  readonly listeners: readonly Listener[];
  /** Undefined: Tailscale isn't running here. */
  readonly tailscale?: TailscaleReading;
  readonly firewall: FirewallReading;
  readonly now: number;
}

export interface Finding {
  readonly id: string;
  readonly level: 'warn' | 'bad';
  readonly what: string;
  /** The one line that closes it. */
  readonly line: string;
}

const LOOPBACK = (a: string): boolean => /^127\./.test(a) || a === '::1' || a === 'localhost';
const HARDEN = 'sudo beluga factory lock harden';
/** Ports of the usual local model servers (llama.cpp, the team's box, Ollama, vLLM, LM Studio). */
const MODEL_PORTS = new Set([8080, 11434, 8000, 1234]);
const MODEL_PROCS = /llama|ollama|vllm|lmstudio|lm-studio|lucebox|text-generation/i;
const DAY = 86_400_000;

/** Whether the firewall turns away what comes from outside the tailnet (except the rules open to anywhere). */
function firewallCloses(f: FirewallReading): boolean {
  return f.tool === 'ufw' && f.active && (f.incoming === 'deny' || f.incoming === 'reject');
}

/** What still listens beyond the tailnet, and the rest of the device's part of the lock. Empty: nothing to do. */
export function checkDevice(r: DeviceReading): Finding[] {
  const out: Finding[] = [];
  const ts = r.tailscale;
  if (!ts) out.push({ id: 'tailscale', level: 'bad', what: 'Tailscale isn’t running here: while the factory is locked, nobody gets in.', line: r.platform === 'linux' ? 'sudo tailscale up' : 'Start Tailscale and log in.' });
  const tsIps = new Set(ts?.ips ?? []);
  const ufwOn = firewallCloses(r.firewall);
  const anywhere = new Set(r.firewall.tool === 'ufw' ? r.firewall.anywhere : []);
  const ip4 = ts?.ips.find((ip) => /^100\./.test(ip)) ?? '<this machine’s Tailscale address>';
  const seen = new Set<number>();
  for (const l of [...r.listeners].sort((a, b) => a.port - b.port)) {
    const addr = l.address.replace(/%.*$/, '').replace(/^\[|\]$/g, '');
    if (LOOPBACK(addr) || tsIps.has(addr) || seen.has(l.port)) continue;
    // Behind a firewall that turns away everything outside the tailnet, unless a rule opens this port to anywhere.
    const opened = [...anywhere].some((rule) => rule.split('/')[0] === String(l.port));
    if (ufwOn && !opened) continue;
    seen.add(l.port);
    const where = `${addr === '0.0.0.0' || addr === '::' || addr === '*' ? 'every network' : addr}`;
    const proc = l.process ? `${l.process} ` : '';
    if (l.port === 22 || /sshd/.test(l.process ?? '')) {
      out.push({ id: `port:${l.port}`, level: 'bad', what: `The ssh server ${proc ? `(${l.process}) ` : ''}listens on port ${l.port} on ${where}, beyond the tailnet.`, line: opened ? `sudo ufw delete allow ${l.port}/tcp` : `Add “ListenAddress ${ip4}” to /etc/ssh/sshd_config and restart ssh, or run: ${HARDEN}` });
    } else if (MODEL_PORTS.has(l.port) || MODEL_PROCS.test(l.process ?? '')) {
      out.push({ id: `port:${l.port}`, level: 'bad', what: `A model server ${proc ? `(${l.process}) ` : ''}listens on port ${l.port} on ${where}, beyond the tailnet.`, line: opened ? `sudo ufw delete allow ${l.port}/tcp` : `Start it on ${ip4} (or 127.0.0.1) instead of 0.0.0.0, or run: ${HARDEN}` });
    } else {
      out.push({ id: `port:${l.port}`, level: 'warn', what: `${proc || 'Something '}listens on port ${l.port} on ${where}, beyond the tailnet.`, line: opened ? `sudo ufw delete allow ${l.port}/tcp` : r.platform === 'linux' ? `Bind it to ${ip4} or 127.0.0.1, or run: ${HARDEN}` : `Bind it to ${ip4} or 127.0.0.1, or block port ${l.port} in the firewall.` });
    }
  }
  if (ts && ts.keyExpiry !== undefined) {
    const days = Math.max(0, Math.floor((ts.keyExpiry - r.now) / DAY));
    out.push({ id: 'key-expiry', level: days < 14 ? 'bad' : 'warn', what: `This machine’s Tailscale key expires in ${days} day${days === 1 ? '' : 's'}: then it drops off the tailnet and nobody gets in.`, line: 'In the Tailscale admin console: Machines › this machine › Disable key expiry.' });
  }
  if (ts && !ts.tagged) out.push({ id: 'tagged', level: 'warn', what: 'This machine is on the tailnet as a person’s login: when that person leaves, it leaves with them.', line: 'In the Tailscale admin console: Machines › this machine › Edit ACL tags (for example tag:factory).' });
  const f = r.firewall;
  if (f.tool === 'unknown') out.push({ id: 'firewall', level: 'warn', what: `The firewall couldn’t be read (${f.why}).`, line: 'sudo beluga factory lock check' });
  else if (f.tool === 'none') out.push({ id: 'firewall', level: 'warn', what: 'No firewall Beluga knows is set up here.', line: r.platform === 'linux' ? `sudo apt install ufw, then: ${HARDEN}` : r.platform === 'darwin' ? 'System Settings › Network › Firewall: turn it on and block incoming connections.' : 'Windows Defender Firewall: block inbound connections on every profile except the Tailscale adapter.' });
  else if (!ufwOn) out.push({ id: 'firewall', level: 'bad', what: f.active ? 'The firewall lets in what isn’t allowed by a rule.' : 'The firewall is off.', line: HARDEN });
  else if (!f.tailscaleIn) out.push({ id: 'firewall-tailnet', level: 'warn', what: 'The firewall has no rule for the tailnet: members may be turned away too.', line: 'sudo ufw allow in on tailscale0' });
  // Tailscale's own UDP port is opened by harden on purpose (direct links between devices).
  for (const rule of anywhere) if (rule !== '41641/udp' && !seen.has(Number(rule.split('/')[0]))) out.push({ id: `rule:${rule}`, level: 'warn', what: `A firewall rule lets ${rule} in from anywhere.`, line: `sudo ufw delete allow ${rule}` });
  return out;
}

// ---------------------------------------------------------------- reading the device

/** `ss -Hltnp`: State Recv-Q Send-Q Local:Port Peer:Port [users:(("name",…))]. */
export function readSs(text: string): Listener[] {
  return text.split('\n').flatMap((line) => {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4 || cols[0] !== 'LISTEN') return [];
    const local = cols[3]!;
    const at = local.lastIndexOf(':');
    const port = Number(local.slice(at + 1));
    if (!Number.isInteger(port)) return [];
    const proc = /users:\(\("([^"]+)"/.exec(line)?.[1];
    return [{ address: local.slice(0, at).replace(/^\[|\]$/g, ''), port, ...(proc ? { process: proc } : {}) }];
  });
}

/** `lsof -nP -iTCP -sTCP:LISTEN` (macOS): COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME (LISTEN). */
export function readLsof(text: string): Listener[] {
  return text.split('\n').flatMap((line) => {
    const m = /^(\S+)\s.*\sTCP\s+(\S+):(\d+)\s+\(LISTEN\)/.exec(line);
    return m ? [{ address: m[2]!.replace(/^\[|\]$/g, ''), port: Number(m[3]), process: m[1]! }] : [];
  });
}

/** `netstat -ano -p tcp` (Windows): Proto Local Foreign State PID. */
export function readNetstat(text: string): Listener[] {
  return text.split('\n').flatMap((line) => {
    const cols = line.trim().split(/\s+/);
    if (cols[0] !== 'TCP' || cols[3] !== 'LISTENING') return [];
    const local = cols[1]!;
    const at = local.lastIndexOf(':');
    return [{ address: local.slice(0, at).replace(/^\[|\]$/g, ''), port: Number(local.slice(at + 1)) }];
  });
}

/** `tailscale status --json`: this machine's addresses, tags and key expiry. */
export function readTailscaleSelf(json: string): TailscaleReading | undefined {
  const s = JSON.parse(json) as { BackendState?: string; Self?: { TailscaleIPs?: string[]; Tags?: string[]; KeyExpiry?: string } };
  if (s.BackendState !== 'Running') return undefined;
  const expiry = s.Self?.KeyExpiry ? Date.parse(s.Self.KeyExpiry) : NaN;
  return { ips: s.Self?.TailscaleIPs ?? [], tagged: (s.Self?.Tags ?? []).length > 0, ...(Number.isFinite(expiry) && expiry > 0 ? { keyExpiry: expiry } : {}) };
}

/** `ufw status verbose`. */
export function readUfw(text: string): FirewallReading {
  if (!/Status:/.test(text)) return { tool: 'unknown', why: text.trim().split('\n')[0] || 'no answer' };
  const active = /Status:\s*active/.test(text);
  const incoming = /Default:\s*(deny|reject|allow) \(incoming\)/.exec(text)?.[1] as 'deny' | 'reject' | 'allow' | undefined;
  const rules = text.split('\n').filter((l) => /\bALLOW IN\b/.test(l));
  const tailscaleIn = rules.some((l) => /\bon tailscale0\b/.test(l.split(/\s{2,}/)[0] ?? '') || /^Anywhere on tailscale0/.test(l.trim()));
  const anywhere = [...new Set(rules.filter((l) => !/\bon tailscale0\b/.test(l)).map((l) => l.trim().split(/\s{2,}/)[0]!.replace(/\s*\(v6\)$/, '')))].filter((r) => /^\d/.test(r));
  return { tool: 'ufw', active, ...(incoming ? { incoming } : {}), tailscaleIn, anywhere };
}

const readText = (file: string): string | undefined => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};

/**
 * Without administrator rights (the daemon): ufw's own settings, which anyone may read. Whether it
 * is on and what it does with what comes in; its rules can't be read, so none are assumed open.
 */
export function readUfwConf(conf: string | undefined, defaults: string | undefined): FirewallReading | undefined {
  if (conf === undefined || defaults === undefined) return undefined;
  const active = /^\s*ENABLED\s*=\s*yes\b/m.test(conf);
  const input = /^\s*DEFAULT_INPUT_POLICY\s*=\s*"?(DROP|REJECT|ACCEPT)"?/m.exec(defaults)?.[1];
  const incoming = input === 'DROP' ? 'deny' : input === 'REJECT' ? 'reject' : input === 'ACCEPT' ? 'allow' : undefined;
  return { tool: 'ufw', active, ...(incoming ? { incoming } : {}), tailscaleIn: true, anywhere: [] };
}

type Run = (bin: string, args: readonly string[]) => Promise<{ readonly code: number; readonly out: string; readonly err: string }>;

const run: Run = (bin, args) =>
  new Promise((resolve) => {
    execFile(bin, [...args], { windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }, (err, out, errOut) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 127) : 0;
      resolve({ code, out: String(out ?? ''), err: String(errOut ?? (err instanceof Error ? err.message : '')) });
    });
  });

/** Read this device (read-only). `tailscale`: the program (the existing runner's choice, BELUGA_TAILSCALE). */
export async function readDevice(platform: NodeJS.Platform = process.platform, exec: Run = run, tailscaleBin = process.env.BELUGA_TAILSCALE ?? 'tailscale'): Promise<DeviceReading> {
  const listeners =
    platform === 'linux'
      ? readSs((await exec('ss', ['-Hltnp'])).out)
      : platform === 'darwin'
        ? readLsof((await exec('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'])).out)
        : platform === 'win32'
          ? readNetstat((await exec('netstat', ['-ano', '-p', 'tcp'])).out)
          : [];
  const st = await exec(tailscaleBin, ['status', '--json']);
  let tailscale: TailscaleReading | undefined;
  try {
    tailscale = st.out.trim() ? readTailscaleSelf(st.out) : undefined;
  } catch {
    tailscale = undefined;
  }
  let firewall: FirewallReading = { tool: 'none' };
  if (platform === 'linux') {
    const ufw = await exec('ufw', ['status', 'verbose']);
    if (ufw.code === 127 || /not found|ENOENT/i.test(ufw.err)) firewall = { tool: 'none' };
    else if (ufw.code === 0) firewall = readUfw(ufw.out);
    else firewall = readUfwConf(readText('/etc/ufw/ufw.conf'), readText('/etc/default/ufw')) ?? { tool: 'unknown', why: /root|permission/i.test(ufw.err + ufw.out) ? 'it needs administrator rights' : (ufw.err || ufw.out).trim().split('\n')[0] || 'no answer' };
  }
  return { platform, listeners, ...(tailscale ? { tailscale } : {}), firewall, now: Date.now() };
}

/** What harden runs (ufw, as Tailscale's own guide for Ubuntu says): only the tailnet comes in. */
export const HARDEN_STEPS: ReadonlyArray<readonly string[]> = [
  ['ufw', 'allow', 'in', 'on', 'tailscale0'],
  ['ufw', 'allow', '41641/udp'],
  ['ufw', 'default', 'deny', 'incoming'],
  ['ufw', 'default', 'allow', 'outgoing'],
  ['ufw', '--force', 'enable'],
];

/** The lock's part of the health line (BLG-1583): ports still open beyond the tailnet, and Tailscale down. */
export function lockHealth(findings: readonly Finding[]): { readonly open: number; readonly down: boolean } {
  return { open: findings.filter((f) => f.id.startsWith('port:') || f.id.startsWith('rule:')).length, down: findings.some((f) => f.id === 'tailscale') };
}
