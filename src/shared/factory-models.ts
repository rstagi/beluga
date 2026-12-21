import type { Runner } from './factory.js';

/**
 * A factory's local models on a member's Mac (BLG-1626): the factory's own local runners that serve
 * on its loopback, one per port. The factory opens a member's stream only to these ports, and the
 * member's Mac adds one endpoint for each (browser-safe: the Settings pane reads it too).
 */
export interface RunnerPort {
  /** The port on the factory's loopback. */
  readonly port: number;
  /** The path the runner's endpoint has ('/v1', or '' for none), kept on the endpoint here. */
  readonly prefix: string;
  /** The runners' models on that port. */
  readonly models: readonly string[];
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** The loopback port and path of a local runner's endpoint (http only), or undefined. */
export function loopbackOf(endpoint: string): { readonly port: number; readonly prefix: string } | undefined {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname) || url.username || url.password) return undefined;
  const port = url.port ? Number(url.port) : 80;
  if (!Number.isInteger(port) || port <= 0 || port >= 65536) return undefined;
  return { port, prefix: url.pathname.replace(/\/+$/, '') };
}

/** The factory's local runners on its loopback, one per port (the first runner's path wins), in port order. */
export function runnerPorts(runners: readonly Runner[]): RunnerPort[] {
  const byPort = new Map<number, { prefix: string; models: string[] }>();
  for (const r of runners) {
    if (r.kind !== 'local') continue;
    const at = loopbackOf(r.endpoint);
    if (!at) continue;
    const had = byPort.get(at.port);
    if (had) {
      if (!had.models.includes(r.model)) had.models.push(r.model);
    } else byPort.set(at.port, { prefix: at.prefix, models: [r.model] });
  }
  return [...byPort].sort(([a], [b]) => a - b).map(([port, v]) => ({ port, prefix: v.prefix, models: v.models }));
}
