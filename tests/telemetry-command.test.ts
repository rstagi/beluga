import { describe, expect, it } from 'vitest';
import { commandFacts } from '../src/telemetry/command.js';

/** The command-family rule (AOBS-4): which command a shell line is about, worked out on this computer. */
describe('the command a shell line is about', () => {
  const primary = (line: string): string | undefined => {
    const f = commandFacts(line);
    return f ? [f.command, f.subcommand].filter(Boolean).join(' ') : undefined;
  };

  it('a plain command is itself, with its subcommand where the tool has them', () => {
    expect(primary('ls -la')).toBe('ls');
    expect(primary('git status --short')).toBe('git status');
    expect(primary('git -C /repo -c core.pager=cat log --oneline')).toBe('git log');
    expect(primary('gh pr create --draft --title "x"')).toBe('gh pr create');
    expect(primary('npm run typecheck')).toBe('npm run typecheck');
    expect(primary('docker compose up -d')).toBe('docker compose up');
    expect(primary('kubectl get pods -n prod')).toBe('kubectl get');
    expect(primary('npx vitest run tests/a.test.ts')).toBe('vitest');
  });

  it('a path to a program is the program', () => {
    expect(primary('./node_modules/.bin/tsc --noEmit')).toBe('tsc');
    expect(primary('/usr/bin/env node script.js')).toBe('node');
  });

  it('setup segments are dropped: cd, export, source, and VAR= prefixes', () => {
    expect(primary('cd /repo && git commit -m "fix"')).toBe('git commit');
    expect(primary('export FOO=1; source .venv/bin/activate; pytest -q')).toBe('pytest');
    expect(primary('FOO=1 BAR="two words" node build.js')).toBe('node');
    expect(primary('CI=1')).toBeUndefined();
  });

  it('a pipeline is its first command; what follows a pipe is a filter', () => {
    expect(primary('git log --oneline | head -5')).toBe('git log');
    expect(primary('cat a.json | jq .name | wc -l')).toBe('cat');
    expect(commandFacts('git log | grep fix | wc -l')?.commands).toEqual(['git', 'grep', 'wc']);
  });

  it('wrappers are unwrapped: timeout, env, xargs, npx, bunx, uv run, sudo', () => {
    expect(primary('timeout 30 npm test')).toBe('npm test');
    expect(primary('timeout -s KILL 5m curl https://example.com')).toBe('curl');
    expect(primary('env NODE_ENV=test node x.js')).toBe('node');
    expect(primary('find . -name "*.ts" | xargs -n 10 grep TODO')).toBe('find');
    expect(primary('xargs -I {} rm {}')).toBe('rm');
    expect(primary('npx --yes prettier --check .')).toBe('prettier');
    expect(primary('bunx tsc')).toBe('tsc');
    expect(primary('uv run --with rich pytest')).toBe('pytest');
    expect(primary('sudo -n systemctl restart x')).toBe('systemctl');
  });

  it('a Plastic check-in counts as a commit and a code review as a pull request opened; a status counts nothing', () => {
    expect(commandFacts('cm checkin -c=x')?.effects).toEqual(['commit']);
    expect(commandFacts('cm ci')?.effects).toEqual(['commit']);
    expect(commandFacts('cm codereview br:/main/x t')?.effects).toEqual(['pr_open']);
    expect(commandFacts('cm status')?.effects).toBeUndefined();
  });

  it('a compound command is named by its last meaningful segment, with every command and the segment count kept', () => {
    const f = commandFacts('cd /repo && git add -A && git commit -m "a; b && c" || echo failed');
    expect(f).toEqual({ command: 'git', subcommand: 'commit', commands: ['cd', 'git', 'git', 'echo'], segments: 4, effects: ['commit'] });
    expect(primary('npm run build && echo done')).toBe('npm run build');
    expect(primary('sleep 2; echo hi')).toBe('echo');
    expect(commandFacts('a; b\nc')?.segments).toBe(3);
  });

  it('quotes, substitutions and here-documents are not split', () => {
    expect(primary('echo "a && rm -rf /" ')).toBe('echo');
    expect(primary("git commit -m 'one; two | three'")).toBe('git commit');
    expect(primary('git commit -m "$(cat <<\'EOF\'\nfirst line; second && third\nrm -rf x\nEOF\n)"')).toBe('git commit');
    expect(commandFacts('cat > f.txt <<EOF\nrm -rf /\nEOF\nls')?.commands).toEqual(['cat', 'ls']);
    expect(primary('echo $(git rev-parse HEAD | cut -c1-7)')).toBe('echo');
  });

  it('never gives a name that is not a plain program name (a variable, a masked value, a secret)', () => {
    expect(primary('$CMD --flag')).toBe('other');
    expect(primary('[redacted] --flag')).toBe('other');
    expect(primary('git sk-ant-abcdefghijklmnopqrstuvwxyz0123456789')).toBe('git');
    expect(primary('')).toBeUndefined();
    expect(primary('   \n ')).toBeUndefined();
  });

  it('a line continued with a backslash is one line, and a comment is not a command', () => {
    expect(primary('gh pr create --draft \\\n  --title "x" \\\n  --body "y"')).toBe('gh pr create');
    expect(primary('git \\\n  commit -m "x"')).toBe('git commit');
    expect(commandFacts('# build first && rm -rf /\nnpm run build # then; echo done')).toEqual({ command: 'npm', subcommand: 'run build', commands: ['npm'], segments: 1 });
    expect(primary('echo a#b')).toBe('echo');
  });

  it('a subshell or a group is what is in it', () => {
    expect(primary('(cd pkg && npm ci)')).toBe('npm ci');
    expect(primary('{ make build; }')).toBe('make build');
  });

  // Ratel B4: "Bash:done" named 1,660 calls.
  it('shell keywords are never the command: a loop, an if, a case is what runs in it', () => {
    expect(commandFacts('for f in a b; do wc -l $f; done')).toEqual({ command: 'wc', commands: ['wc'], segments: 1 });
    expect(primary('for f in *.ts; do\n  npx tsc $f\ndone')).toBe('tsc');
    expect(primary('if [ -f x ]; then npm test; else echo none; fi')).toBe('npm test');
    expect(primary('if grep -q x f; then\n  git push\nelif true; then :; fi')).toBe('git push');
    expect(primary('case $x in\n  a) make build;;\n  *) echo other;;\nesac')).toBe('make build');
    expect(primary('{ npm test; } 2>&1 | tail')).toBe('npm test');
    expect(primary('until curl -s localhost:3000; do :; done')).toBe('curl');
  });

  // Ratel B4: "Bash:ls" from the lines of a here-document.
  it('a here-document body is never read as commands, however it is opened', () => {
    expect(commandFacts('cat <<\\EOF > x\nls -la\nEOF')?.commands).toEqual(['cat']);
    expect(commandFacts('cat <<-"END" >> notes.md\n\tls the files; done\n\tEND\ngit add notes.md')?.commands).toEqual(['cat', 'git']);
    expect(commandFacts('msg=$(cat <<EOF\nls (it\'s here)\nEOF\n)\ngit commit -m "$msg"')?.commands).toEqual(['git']);
  });

  // Ratel B4: `sleep N; uptime` polls looked like a hung uptime (105 calls over 146 s).
  it('a line that waits on purpose is named sleep, unless it also tests, commits or opens a PR', () => {
    expect(commandFacts('sleep 30; uptime')).toEqual({ command: 'sleep', commands: ['sleep', 'uptime'], segments: 2 });
    expect(primary('while true; do uptime; sleep 5; done')).toBe('sleep');
    expect(primary('sleep 60 && gh run view 123')).toBe('sleep');
    expect(primary('sleep 1m; tail -5 log.txt')).toBe('sleep');
    expect(primary('sleep 1 && curl -s localhost:3000')).toBe('curl');
    expect(primary('sleep 30 && npm test')).toBe('npm test');
  });

  it('is bounded: a very long line still answers, and lists at most 20 commands', () => {
    const f = commandFacts(Array.from({ length: 200 }, (_, i) => `cmd${i} arg`).join(' && '));
    expect(f?.commands.length).toBe(20);
    expect(f?.segments).toBe(200);
    expect(f?.command).toBe('cmd199');
  });
});
