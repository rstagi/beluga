import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * `beluga factory drop <folder>` (BLG-1565): the drop's own process, started by the factory's
 * daemon (src/factory/drop/supervisor.ts), never by hand. It is given its folder and nothing else;
 * a test network's bootstrap may come in BELUGA_DROP_BOOTSTRAP (JSON).
 */
export async function factoryDrop(folder: string | undefined): Promise<void> {
  if (!folder) throw new Error('The drop needs its folder');
  const { runDrop } = await import('../factory/drop/main.js');
  const raw = process.env.BELUGA_DROP_BOOTSTRAP;
  const bootstrap = raw ? (JSON.parse(raw) as Array<{ host: string; port: number }>) : undefined;
  await runDrop(path.resolve(folder), { ...(bootstrap ? { bootstrap, host: '127.0.0.1' } : {}) });
}

// Run on its own (tests, and a supervisor without the CLI around it).
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  factoryDrop(process.argv[2]).catch((err: unknown) => {
    process.stderr.write(`drop: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
