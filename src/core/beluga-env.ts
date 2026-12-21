/**
 * Beluga's environment variables: BELUGA_<name>, else the KLAUD_<name> it had before the rename
 * (scripts, tests and shell profiles that still set the old name keep working).
 */
export const belugaEnv = (name: string, env: NodeJS.ProcessEnv = process.env): string | undefined => env[`BELUGA_${name}`] ?? env[`KLAUD_${name}`];

/** A variable Beluga sets for a program it starts, under both names, so older readers see it too. */
export const belugaEnvBoth = (name: string, value: string): Record<string, string> => ({ [`BELUGA_${name}`]: value, [`KLAUD_${name}`]: value });

/** A program and its arguments for execFile: a stand-in written in JavaScript (the e2e tests' BELUGA_GH) runs through node, as Windows starts no script by its #! line. */
export const runnable = (cmd: string, args: readonly string[]): [string, string[]] => (/\.m?js$/i.test(cmd) ? [process.execPath, [cmd, ...args]] : [cmd, [...args]]);
