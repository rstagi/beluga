import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import zlib from 'node:zlib';
import { RolloutReader, codexConversationsUnder, codexRolloutOf, readCodexConversation } from '../src/agent/imports/codex.js';
import { chatgptConversations, claudeConversations, conversationsIn, geminiConversations, htmlText, pickExportEntries } from '../src/agent/imports/exports.js';
import { geminiConversationsUnder, geminiMessages, parseGeminiChat } from '../src/agent/imports/gemini-cli.js';
import { importedTurns } from '../src/agent/imports/messages.js';

/** Reading other AI apps' conversations into Beluga's (BLG-1597). */

const line = (type: string, payload: Record<string, unknown>, at = '2026-11-01T10:00:00Z'): string => JSON.stringify({ timestamp: at, type, payload });

describe('Codex rollouts', () => {
  it('reads the CLI’s events, leaving out what Codex sends ahead of what you typed', () => {
    const r = new RolloutReader();
    for (const l of [
      line('session_meta', { id: 't1', cwd: '/code/app' }),
      line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>cwd</environment_context>' }] }),
      line('event_msg', { type: 'user_message', message: 'Fix the login' }),
      line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix the login' }] }),
      line('response_item', { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['npm', 'test'] }) }),
      line('event_msg', { type: 'agent_message', message: 'Fixed it.' }),
      line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Fixed it.' }] }),
    ])
      r.line(l);
    expect(r.messages()).toEqual([
      { role: 'user', text: 'Fix the login', ts: Date.parse('2026-11-01T10:00:00Z') },
      { role: 'assistant', text: 'Fixed it.', ts: Date.parse('2026-11-01T10:00:00Z'), steps: ['Ran npm test'] },
    ]);
  });

  it('reads the app’s messages when it wrote no events', () => {
    const r = new RolloutReader();
    r.line(line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello' }] }));
    r.line(line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hi' }] }));
    expect(r.messages().map((m) => [m.role, m.text])).toEqual([
      ['user', 'Hello'],
      ['assistant', 'Hi'],
    ]);
  });

  it('reads a rollout Codex compressed (.jsonl.zst)', async () => {
    const zstd = (zlib as { zstdCompressSync?: (b: Buffer) => Buffer }).zstdCompressSync;
    if (!zstd) return; // Node before 22.15 has no zstd: those rollouts are left out.
    const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'codex-zst-')));
    const day = path.join(home, 'sessions', '2026', '11', '02');
    mkdirSync(day, { recursive: true });
    const file = path.join(day, 'rollout-2026-11-02T10-00-00-z9.jsonl.zst');
    writeFileSync(file, zstd(Buffer.from([line('session_meta', { id: 'z9', cwd: '/code/app' }), line('event_msg', { type: 'user_message', message: 'Squeezed' }), line('event_msg', { type: 'agent_message', message: 'Still readable.' })].join('\n') + '\n')));
    const [found] = await codexConversationsUnder('/code/app', home);
    expect(found).toMatchObject({ sessionId: 'z9', title: 'Squeezed' });
    expect((await readCodexConversation(file)).messages.map((m) => m.text)).toEqual(['Squeezed', 'Still readable.']);
    expect(await codexRolloutOf('z9', home)).toBe(file);
  });

  it('lists those under a folder, not Beluga’s own or a look-alike sibling', async () => {
    const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'codex-home-')));
    const day = path.join(home, 'sessions', '2026', '11', '01');
    mkdirSync(day, { recursive: true });
    const write = (id: string, cwd: string, originator = 'codex_cli_rs'): void =>
      writeFileSync(path.join(day, `rollout-2026-11-01T10-00-00-${id}.jsonl`), [line('session_meta', { id, cwd, originator }), line('event_msg', { type: 'user_message', message: `Hello from ${id}` })].join('\n') + '\n');
    write('a1', '/code/app/web');
    write('b2', '/code/app-old');
    write('c3', '/code/app', 'beluga');
    const found = await codexConversationsUnder('/code/app', home);
    expect(found.map((c) => [c.sessionId, c.title, c.cwd])).toEqual([['a1', 'Hello from a1', '/code/app/web']]);
  });
});

describe('Gemini CLI chats', () => {
  it('follows a JSONL file’s rewinds, patches and resets', () => {
    const text = [
      JSON.stringify({ sessionId: 's1', startTime: '2026-11-01T10:00:00Z', lastUpdated: '2026-11-01T10:05:00Z' }),
      JSON.stringify({ id: 'm0', type: 'user', content: '<session_context>\nThis is the Gemini CLI.\n</session_context>' }),
      JSON.stringify({ id: 'm1', type: 'user', content: [{ text: 'First try' }] }),
      JSON.stringify({ id: 'm2', type: 'gemini', content: 'Old answer' }),
      JSON.stringify({ $rewindTo: 'm1' }),
      JSON.stringify({ id: 'm3', type: 'user', content: 'Second try' }),
      JSON.stringify({ id: 'm4', type: 'gemini', content: 'Draft', toolCalls: [{ id: 'c1', name: 'read_file', displayName: 'ReadFile' }] }),
      JSON.stringify({ $patch: { id: 'm4', content: 'Final answer' } }),
      JSON.stringify({ id: 'm5', type: 'info', content: 'Model switched' }),
    ].join('\n');
    const rec = parseGeminiChat(text, true)!;
    expect(rec.sessionId).toBe('s1');
    expect(geminiMessages(rec).map((m) => [m.role, m.text, m.steps])).toEqual([
      ['user', 'Second try', undefined],
      ['assistant', 'Final answer', ['Used ReadFile']],
    ]);
  });

  it('lists the chats of a project inside the folder, by its .project_root', async () => {
    const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gemini-home-')));
    const chats = path.join(home, 'tmp', 'app', 'chats');
    mkdirSync(chats, { recursive: true });
    writeFileSync(path.join(home, 'tmp', 'app', '.project_root'), '/code/app/api');
    writeFileSync(path.join(chats, 'session-2026-11-01T10-00-abcd1234.json'), JSON.stringify({ sessionId: 'abcd1234-x', lastUpdated: '2026-11-01T10:00:00Z', messages: [{ id: '1', type: 'user', content: 'Add a cache' }, { id: '2', type: 'gemini', content: 'Done.' }] }));
    const found = await geminiConversationsUnder('/code/app', home);
    expect(found.map((c) => [c.sessionId, c.title, c.cwd])).toEqual([['abcd1234-x', 'Add a cache', '/code/app/api']]);
    expect(await geminiConversationsUnder('/code/other', home)).toEqual([]);
  });
});

describe('export files', () => {
  it('reads claude.ai’s conversations', () => {
    const [c] = claudeConversations([
      {
        uuid: 'u1',
        name: 'Trip plan',
        updated_at: '2026-10-02T10:00:00Z',
        chat_messages: [
          { sender: 'human', text: 'Plan a trip', content: [{ type: 'text', text: 'Plan a trip' }], created_at: '2026-10-01T10:00:00Z' },
          { sender: 'assistant', content: [{ type: 'tool_use', name: 'web_search' }, { type: 'text', text: 'Here is a plan.' }], created_at: '2026-10-01T10:01:00Z' },
        ],
      },
    ]);
    expect(c).toMatchObject({ id: 'u1', title: 'Trip plan', lastModified: Date.parse('2026-10-02T10:00:00Z') });
    expect(c!.messages.map((m) => [m.role, m.text, m.steps])).toEqual([
      ['user', 'Plan a trip', undefined],
      ['assistant', 'Here is a plan.', ['Used web_search']],
    ]);
  });

  it('reads ChatGPT’s conversation along its current branch, without hidden or tool-call messages', () => {
    const msg = (role: string, parts: string[], extra: Record<string, unknown> = {}) => ({ author: { role }, content: { content_type: 'text', parts }, create_time: 1_790_000_000, ...extra });
    const [c] = chatgptConversations([
      {
        conversation_id: 'g1',
        title: 'Regex help',
        update_time: 1_790_000_100,
        current_node: 'd',
        mapping: {
          root: { parent: null, message: msg('system', [''], { metadata: { is_visually_hidden_from_conversation: true } }) },
          a: { parent: 'root', message: msg('user', ['Match emails']) },
          old: { parent: 'a', message: msg('assistant', ['An answer you edited away']) },
          b: { parent: 'a', message: msg('assistant', ['search("email regex")'], { recipient: 'web' }) },
          c: { parent: 'b', message: { author: { role: 'tool', name: 'web' }, content: { content_type: 'text', parts: ['results'] } } },
          d: { parent: 'c', message: msg('assistant', ['Use this pattern.']) },
        },
      },
    ]);
    expect(c).toMatchObject({ id: 'g1', title: 'Regex help', lastModified: 1_790_000_100_000 });
    expect(c!.messages.map((m) => [m.role, m.text, m.steps])).toEqual([
      ['user', 'Match emails', undefined],
      ['assistant', 'Use this pattern.', ['Used web']],
    ]);
  });

  it('groups Gemini’s Takeout activity into conversations by the time between prompts', () => {
    const at = (min: number) => new Date(Date.parse('2026-10-01T10:00:00Z') + min * 60_000).toISOString();
    const convos = geminiConversations([
      { header: 'Gemini Apps', title: 'Prompted What is a monad?', time: at(0), safeHtmlItem: [{ html: '<p>A monad is&nbsp;a <b>pattern</b>.</p><ul><li>bind</li></ul>' }] },
      { header: 'Gemini Apps', title: 'Prompted Show an example', time: at(5), safeHtmlItem: [{ html: '<p>Here.</p>' }] },
      { header: 'Gemini Apps', title: 'Prompted Plan dinner', time: at(120) },
      { header: 'Gemini Apps', title: 'Used Gemini Apps', time: at(121) },
    ]);
    expect(convos.map((c) => [c.title, c.messages.length])).toEqual([
      ['What is a monad?', 4],
      ['Plan dinner', 1],
    ]);
    expect(convos[0]!.messages[1]!.text).toBe('A monad is a pattern.\n\n- bind');
    expect(htmlText('a &amp; b &#39;c&#39; &#x41;')).toBe("a & b 'c' A");
  });

  it('tells the apps apart and picks the files that hold the conversations', () => {
    expect(conversationsIn([{ uuid: 'x', chat_messages: [] }]).app).toBe('claude');
    expect(conversationsIn([{ mapping: {} }]).app).toBe('chatgpt');
    expect(conversationsIn([{ header: 'Gemini Apps', title: 'Prompted hi', time: '2026-10-01T10:00:00Z' }]).app).toBe('gemini');
    expect(() => conversationsIn([{ something: 1 }])).toThrow(/isn’t an export/);
    expect(pickExportEntries(['user.json', 'conversations-001.json', 'conversations-000.json', 'chat.html'])).toEqual(['conversations-000.json', 'conversations-001.json']);
    expect(pickExportEntries(['Takeout/My Activity/Gemini Apps/MyActivity.json'])).toEqual(['Takeout/My Activity/Gemini Apps/MyActivity.json']);
    expect(() => pickExportEntries(['Takeout/My Activity/Gemini Apps/MyActivity.html'])).toThrow(/JSON/);
  });
});

describe('imported turns', () => {
  it('makes your messages and one card per run of answers (its last), with imported ids', () => {
    const items = importedTurns(
      [
        { role: 'user', text: 'Hi' },
        { role: 'assistant', text: 'One', steps: ['Ran ls'] },
        { role: 'assistant', text: 'Two' },
      ],
      { selfId: 'me', selfName: 'Kay', agent: { runtime: 'codex', label: 'ChatGPT' }, lastModified: Date.parse('2026-10-01T10:00:00Z') },
    );
    expect(items.map((i) => [i.id, i.type, 'text' in i ? i.text : ''])).toEqual([
      ['t-0', 'chat', 'Hi'],
      ['t-1', 'agent', 'Two'],
    ]);
    expect(items[1]).toMatchObject({ status: 'done', steps: ['Ran ls'], agent: { label: 'ChatGPT' } });
  });
});
