import net from 'node:net';
import { callDaemon } from './daemon-call.js';
import { PROXY_FAIL, PROXY_OK } from '../machines/ssh-config.js';

/**
 * `beluga ssh-proxy <computer>` (BLG-1531): what ssh runs as its ProxyCommand for <name>.beluga
 * (~/.ssh/beluga/config). It asks this computer's daemon for a one-time port that reaches the
 * computer's 127.0.0.1:22 over Beluga's link, then pipes stdin and stdout through it. ssh owns
 * stdout: everything Beluga has to say goes to stderr.
 */

export interface ProxyIo {
  readonly stdin: NodeJS.ReadableStream;
  readonly stdout: NodeJS.WritableStream;
  readonly stderr: (line: string) => void;
}

const stdio = (): ProxyIo => ({ stdin: process.stdin, stdout: process.stdout, stderr: (line) => void process.stderr.write(`beluga: ${line}\n`) });

/** → the exit code. */
export async function sshProxy(target: string | undefined, io: ProxyIo = stdio(), ask = callDaemon): Promise<number> {
  if (!target) {
    io.stderr('Which computer? beluga ssh-proxy <name>.beluga');
    return 2;
  }
  let way: { port: number; token: string };
  try {
    way = (await ask('machines.ssh.proxy', target)) as { port: number; token: string };
  } catch (err) {
    io.stderr(`Can’t reach ${target}: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
  return new Promise<number>((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port: way.port });
    let head = '';
    let through = false;
    let bytes = 0;
    sock.once('connect', () => sock.write(`${way.token}\n`));
    const onHead = (chunk: Buffer): void => {
      head += chunk.toString('latin1');
      const nl = head.indexOf('\n');
      if (nl < 0 && head.length < 4096) return;
      sock.off('data', onHead);
      const line = head.slice(0, nl + 1);
      if (line !== PROXY_OK) {
        io.stderr(line.startsWith(PROXY_FAIL) ? line.slice(PROXY_FAIL.length).trim() : `Can’t reach ${target}`);
        sock.destroy();
        return resolve(1);
      }
      through = true;
      const rest = Buffer.from(head.slice(nl + 1), 'latin1');
      if (rest.length) {
        bytes += rest.length;
        io.stdout.write(rest);
      }
      sock.on('data', (b: Buffer) => (bytes += b.length));
      sock.pipe(io.stdout);
      io.stdin.pipe(sock);
    };
    sock.on('data', onHead);
    sock.once('error', (err) => {
      io.stderr(`Can’t reach ${target}: ${err.message}`);
      resolve(1);
    });
    sock.once('close', () => {
      // Closed before ssh heard anything: nothing answers on port 22 there.
      if (through && bytes === 0) io.stderr(`Nothing answered on ${target}’s port 22. Is its SSH server running? (sudo apt install openssh-server)`);
      resolve(through && bytes > 0 ? 0 : 1);
    });
  });
}
