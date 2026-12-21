import net from 'node:net';
import { DesktopBridge } from '../desktop-bridge.js';
import { Desktop, type Running } from './desktop.js';
import type { DesktopPerson, DesktopStatus } from './model.js';

/**
 * The demo's build-box desktop (BLG-1535). With BELUGA_DEMO_VNC="<port>:<full password>:<view-only
 * password>" it shows a real VNC server on this computer's 127.0.0.1:<port> (an ssh tunnel to a
 * Linux box, for checking the whole path); without it, the build-box needs Set Up first.
 */

interface DemoVnc {
  readonly port: number;
  readonly full: string;
  readonly viewOnly: string;
}

export function demoVnc(env: NodeJS.ProcessEnv = process.env): DemoVnc | undefined {
  const m = /^(\d{2,5}):([^:]{1,8}):([^:]{1,8})$/.exec(env.BELUGA_DEMO_VNC ?? '');
  return m ? { port: Number(m[1]), full: m[2]!, viewOnly: m[3]! } : undefined;
}

const idle = (display: string): Running => ({ display: Promise.resolve(display), onExit: () => undefined, kill: () => undefined });

export class DemoDesktops {
  private readonly desktops = new Map<string, Desktop>();
  readonly bridge = new DesktopBridge({ open: async (_id, port) => net.connect(port, '127.0.0.1') });

  constructor(private readonly vnc: DemoVnc | undefined = demoVnc()) {}

  of(id: string): Desktop {
    let d = this.desktops.get(id);
    if (!d) {
      const vnc = this.vnc;
      d = new Desktop({
        has: () => Boolean(vnc),
        freePort: async () => vnc?.port ?? 0,
        writePasswords: async () => '/demo/passwd',
        startXvnc: () => idle(':1'),
        startSession: () => idle(':1'),
        waitForPort: async () => undefined,
        onDisplay: () => undefined,
      });
      this.desktops.set(id, d);
    }
    return d;
  }

  /** A status with the real server's passwords (the demo's Desktop made its own) and a viewer URL. */
  async viewed(id: string, st: DesktopStatus): Promise<DesktopStatus> {
    const vnc = this.vnc;
    if (st.state !== 'on' || !vnc || !st.port) return st.state === 'off' && !vnc ? { ...st, missing: ['Xvnc', 'vncpasswd'] } : st;
    return { ...st, password: st.control ? vnc.full : vnc.viewOnly, url: await this.bridge.url(id, st.port) };
  }

  static readonly you: DesktopPerson = { kind: 'device', id: 'demo-you', name: 'You' };
}
