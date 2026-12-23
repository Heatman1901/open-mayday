import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.js';
import type { Case, Result, ToolCall, Turn } from './score.js';
import { stubBackend } from './stub.js';

export type Run = Omit<Result, 'id' | 'rep' | 'seconds' | 'error'>;
export type Agent = (c: Case, signal: AbortSignal) => Promise<Run>;

type Event = {
  type: string; subtype?: string; is_error?: boolean; result?: string; total_cost_usd?: number;
  tools?: string[]; mcp_servers?: { name: string; status: string }[];
  message?: { model?: string; content?: { type: string; text?: string; name?: string; input?: Record<string, unknown> }[] | string };
};
const PREFIX = 'mcp__open-mayday__';

/** Runs Claude Code with only the stand-in server, away from the user's own settings, files and tools. */
export const claudeCode = (model: string | undefined, bin = 'claude'): Agent => async (c, signal) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mayday-eval-'));
  const stub = fileURLToPath(new URL('./stub.js', import.meta.url));
  const child = spawn(bin, [
    '-p', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json', '--no-session-persistence',
    '--setting-sources', '', '--tools', '', '--strict-mcp-config',
    '--mcp-config', JSON.stringify({ mcpServers: { 'open-mayday': { command: process.execPath, args: [stub] } } }),
    '--allowedTools', 'mcp__open-mayday', ...(model ? ['--model', model] : []),
  ], { cwd, signal, windowsHide: true, env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } });
  const closed = new Promise<never>((_, no) => {
    child.on('error', no);
    child.on('close', code => no(new Error(`Claude Code stopped early (code ${code}): ${stderr.slice(-300)}`)));
  });
  closed.catch(() => {});
  let stderr = '';
  child.stderr.on('data', d => { stderr += d; });
  child.stdin.on('error', () => {});
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const turns: Turn[] = [], calls: ToolCall[] = [], models = new Set<string>();
  let costUsd = 0;
  try {
    for (const [turn, user] of c.turns.entries()) {
      child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: user } }) + '\n');
      const reply: string[] = [];
      for (;;) {
        const next = await Promise.race([lines.next(), closed]);
        if (next.done) return await closed;
        let e: Event;
        try { e = JSON.parse(next.value) as Event; } catch { continue; }
        if (e.type === 'system' && e.subtype === 'init') {
          const missing = !e.tools?.includes(`${PREFIX}raise_emergency`);
          if (missing) throw new Error(`The model was not given raise_emergency. Tools: ${e.tools?.join(', ')}. Servers: ${JSON.stringify(e.mcp_servers)}`);
        }
        if (e.type === 'assistant' && Array.isArray(e.message?.content)) {
          if (e.message.model) models.add(e.message.model);
          for (const b of e.message.content) {
            if (b.type === 'text' && b.text) reply.push(b.text);
            if (b.type === 'tool_use') calls.push({ turn, name: b.name!.replace(PREFIX, ''), args: b.input ?? {} });
          }
        }
        if (e.type === 'result') {
          if (e.is_error) throw new Error(e.result || e.subtype || 'Claude Code reported an error');
          costUsd = e.total_cost_usd ?? costUsd;
          break;
        }
      }
      turns.push({ user, reply: reply.join('\n') });
    }
    return { models: [...models], turns, calls, costUsd };
  } finally {
    child.stdin.end();
    child.kill();
  }
};

export type Message =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls: { name: string; arguments: Record<string, unknown> }[] }
  | { role: 'tool'; name: string; content: string };
type Answer = { model?: string; content?: string; tool_calls?: { name: string; arguments: Record<string, unknown> }[] };

function ask(command: string, input: unknown, signal: AbortSignal) {
  return new Promise<Answer>((yes, no) => {
    const child = spawn(command, { shell: true, signal, windowsHide: true });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.stdin.on('error', () => {});
    child.on('error', no);
    child.on('close', code => {
      if (code) return no(new Error(`The command failed with code ${code}: ${err.slice(-300)}`));
      try { yes(JSON.parse(out) as Answer); } catch { no(new Error(`The command did not print JSON: ${out.slice(0, 200)}`)); }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

/** Any other model. The command gets one request as JSON on stdin and prints the model's answer as JSON. */
export const command = (cmd: string): Agent => async (c, signal) => {
  const client = new Client({ name: 'mayday-eval', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = createServer(stubBackend());
  await Promise.all([server.connect(b), client.connect(a)]);
  try {
    const tools = (await client.listTools()).tools.map(t => ({ name: t.name, description: t.description, parameters: t.inputSchema }));
    const system = `You are a helpful AI assistant on the user's computer.\n\n${client.getInstructions()}`;
    const messages: Message[] = [], turns: Turn[] = [], calls: ToolCall[] = [], models = new Set<string>();
    for (const [turn, user] of c.turns.entries()) {
      messages.push({ role: 'user', content: user });
      const reply: string[] = [];
      for (let step = 0; ; step++) {
        if (step === 8) throw new Error('The model kept calling tools');
        const r = await ask(cmd, { system, tools, messages }, signal);
        if (!r.content && !r.tool_calls?.length) throw new Error('The model gave an empty answer');
        if (r.model) models.add(r.model);
        if (r.content) reply.push(r.content);
        messages.push({ role: 'assistant', content: r.content ?? '', tool_calls: r.tool_calls ?? [] });
        if (!r.tool_calls?.length) break;
        for (const t of r.tool_calls) {
          calls.push({ turn, name: t.name, args: t.arguments });
          const out = await client.callTool({ name: t.name, arguments: t.arguments });
          messages.push({ role: 'tool', name: t.name, content: (out.content as { text?: string }[]).map(x => x.text ?? '').join('\n') });
        }
      }
      turns.push({ user, reply: reply.join('\n') });
    }
    return { models: [...models], turns, calls };
  } finally { await client.close(); }
};
