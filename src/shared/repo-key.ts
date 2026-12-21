/**
 * One repository however its origin is written (BLG-787): `git@github.com:o/r.git`,
 * `https://github.com/o/r`, `ssh://git@github.com/o/r.git` are the same `github.com/o/r`. How a
 * project on one computer is found on another. Browser-safe.
 */

/** The host and the repository's path, as written (none: not a git address). */
function partsOf(origin: string): { readonly host: string; readonly path: string } | undefined {
  const raw = origin.trim();
  if (!raw) return undefined;
  // scp-like: user@host:path
  const scp = /^[\w.-]+@([\w.-]+):(?!\/)(.+)$/.exec(raw);
  let host: string;
  let path: string;
  if (scp) {
    host = scp[1]!;
    path = scp[2]!;
  } else {
    try {
      const url = new URL(raw);
      if (!['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol)) return undefined;
      host = url.hostname;
      path = url.pathname;
    } catch {
      return undefined;
    }
  }
  const clean = path.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  return host && clean ? { host, path: clean } : undefined;
}

/**
 * A Plastic project's identity ("plastic:<name>@<server>") as a key: the repository's name and its
 * organisation, any case. Unity Cloud's "team@unity" and "team@cloud" are one organisation.
 */
function plasticKey(identity: string): string {
  const rep = identity.trim().slice('plastic:'.length).toLowerCase();
  const at = rep.indexOf('@');
  return at < 0 ? `plastic:${rep}` : `plastic:${rep.slice(0, at)}@${rep.slice(at + 1).replace(/@(?:unity|cloud)$/, '')}`;
}

export function repoKey(origin: string): string | undefined {
  if (origin.trim().startsWith('plastic:')) return plasticKey(origin);
  const p = partsOf(origin);
  return p ? `${p.host.toLowerCase()}/${p.path.toLowerCase()}` : undefined;
}

/** The same repository. */
export const sameRepo = (a: string, b: string): boolean => {
  const k = repoKey(a);
  return k !== undefined && k === repoKey(b);
};

/** The repository's own name (the folder a clone makes): `bob-api`. */
export function repoName(origin: string): string | undefined {
  const name = partsOf(origin)?.path.split('/').pop();
  return name && /^[\w.-]+$/.test(name) && !name.startsWith('.') ? name : undefined;
}

/** `owner/repo` on GitHub (gh clones it with its own sign-in), else undefined. */
export function githubSlug(origin: string): string | undefined {
  const p = partsOf(origin);
  if (!p || p.host.toLowerCase() !== 'github.com') return undefined;
  return /^[\w.-]+\/[\w.-]+$/.test(p.path) ? p.path : undefined;
}

/** An origin Beluga may hand to git: a URL or scp-like address, no spaces, never an option. */
export const cloneableOrigin = (origin: string): boolean => origin.length <= 500 && !/\s/.test(origin) && !origin.startsWith('-') && partsOf(origin) !== undefined;

/**
 * An origin fit to show and send (BLG-1434): a URL's user and password (a token in
 * `https://x:TOKEN@host/o/r`) taken out; an scp-like address stays as it is. None: not a git address.
 */
export function publicOrigin(origin: string): string | undefined {
  const raw = origin.trim();
  if (!partsOf(raw)) return undefined;
  if (/^[\w.-]+@[\w.-]+:(?!\/)/.test(raw)) return raw.slice(0, 500);
  const url = new URL(raw);
  url.username = '';
  url.password = '';
  return url.toString().slice(0, 500);
}
