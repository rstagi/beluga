import { z } from 'zod';

/**
 * The Files page (BLG-1313): this Mac's own files (places, any folder, the everyday changes) and
 * synced folders (linking a friend's folder to one here, adding to and removing from theirs).
 * Browser-safe: zod only.
 */

const id = z.string().min(1).max(200);
const share = z.string().min(1).max(200);
const abs = z.string().min(1).max(4096);
const rel = z.string().max(4096);
const name = z.string().min(1).max(255);

export const SYNC_API = {
  // Desktop, Documents, Downloads, iCloud Drive, home…, and where Files opens → Places { home, start, places }.
  'files.places': { args: z.tuple([]) },
  // A folder of this Mac → LocalListing { path, parent?, entries, truncated? }. `hidden`: dot files too.
  'files.listLocal': { args: z.tuple([abs, z.object({ hidden: z.boolean().optional() }).strict().optional()]) },
  // Files opens here from now on.
  'files.setStartFolder': { args: z.tuple([abs]) },
  // A new folder in this one (a taken name gets a number) → its path.
  'files.newFolder': { args: z.tuple([abs, name.optional()]) },
  // Another name for a file or folder, in the same folder → its new path.
  'files.renameLocal': { args: z.tuple([abs, name]) },
  // A file or folder to the Trash → where it went.
  'files.trashLocal': { args: z.tuple([abs]) },
  // Copies of files or folders put in a folder of this Mac → the new paths.
  'files.copyInto': { args: z.tuple([z.array(abs).min(1).max(500), abs]) },
  // Copies of files or folders of this Mac put into a friend's synced folder, under `dir` → how many files went.
  'files.putInto': { args: z.tuple([id, share, rel, z.array(abs).min(1).max(500)]) },
  // A new folder in a friend's synced folder (its path there).
  'files.newRemoteFolder': { args: z.tuple([id, share, rel]) },
  // A file or folder of a friend's synced folder to their Trash.
  'files.removeRemote': { args: z.tuple([id, share, rel]) },
  // Keep a friend's synced folder in step with a folder of this Mac (owner, share, folder).
  'sync.link': { args: z.tuple([id, share, abs]) },
  // Stop keeping it in step (the files here stay).
  'sync.unlink': { args: z.tuple([id, share]) },
  'sync.pause': { args: z.tuple([id, share, z.boolean()]) },
  // Look for changes on both sides now.
  'sync.now': { args: z.tuple([id, share]) },
  // Your account's shares (BLG-1485) → AccountShare[] { id, label, sync, writable, private, here?, on }: which of your computers keep each.
  'sync.shares': { args: z.tuple([]) },
  // Keep one of your synced shares on this computer too, in a folder here (made if it isn't there).
  'sync.keepHere': { args: z.tuple([share, abs]) },
  // Stop keeping it on this computer (the files here stay; your other computers keep it) → whether it was kept here.
  'sync.leaveHere': { args: z.tuple([share]) },
} as const;
