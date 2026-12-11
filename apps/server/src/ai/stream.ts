import type { ToolDef } from './anthropic.js';

// Bucle de herramientas con respuesta en streaming (APP-17). Lee los eventos SSE de la API de mensajes
// de Claude: el texto se emite según llega y las herramientas se ejecutan en el servidor.

type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };

export interface StreamEvents {
  onText?: (chunk: string) => void;
  onTool?: (name: string, input: Record<string, unknown>) => void;
}

export interface StreamResult {
  text: string;
  final: { name: string; input: Record<string, unknown> } | null;
  inputTokens: number;
  outputTokens: number;
  toolsUsed: Array<{ name: string; input: Record<string, unknown> }>;
}

/** Interpreta un flujo SSE de la API y reconstruye los bloques del mensaje. */
export async function readMessageStream(
  body: ReadableStream<Uint8Array>,
  events: StreamEvents,
): Promise<{
  blocks: Block[];
  stopReason: string | null;
  inputTokens: number;
  outputTokens: number;
}> {
  const blocks: Block[] = [];
  const partialJson = new Map<number, string>();
  let stopReason: string | null = null;
  let inputTokens = 0;
  let outputTokens = 0;
  const decoder = new TextDecoder();
  let buffer = '';
  const handle = (data: string) => {
    const e = JSON.parse(data) as Record<string, unknown> & { type: string };
    if (e.type === 'message_start') {
      const usage = (e.message as { usage?: { input_tokens?: number; output_tokens?: number } })
        .usage;
      inputTokens += usage?.input_tokens ?? 0;
      outputTokens += usage?.output_tokens ?? 0;
    } else if (e.type === 'content_block_start') {
      const b = e.content_block as Block;
      blocks[e.index as number] =
        b.type === 'text' ? { type: 'text', text: '' } : { ...b, input: {} };
    } else if (e.type === 'content_block_delta') {
      const i = e.index as number;
      const d = e.delta as { type: string; text?: string; partial_json?: string };
      const b = blocks[i];
      if (d.type === 'text_delta' && b?.type === 'text') {
        b.text += d.text ?? '';
        events.onText?.(d.text ?? '');
      } else if (d.type === 'input_json_delta') {
        partialJson.set(i, (partialJson.get(i) ?? '') + (d.partial_json ?? ''));
      }
    } else if (e.type === 'content_block_stop') {
      const i = e.index as number;
      const b = blocks[i];
      if (b?.type === 'tool_use')
        b.input = JSON.parse(partialJson.get(i) || '{}') as Record<string, unknown>;
    } else if (e.type === 'message_delta') {
      stopReason = (e.delta as { stop_reason?: string }).stop_reason ?? stopReason;
      outputTokens += (e.usage as { output_tokens?: number } | undefined)?.output_tokens ?? 0;
    } else if (e.type === 'error') {
      throw new Error(`Error de la API de Claude: ${JSON.stringify(e.error)}`);
    }
  };
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sep = buffer.indexOf('\n\n');
    while (sep >= 0) {
      const raw = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      const data = raw
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('');
      if (data) handle(data);
      sep = buffer.indexOf('\n\n');
    }
  }
  return { blocks: blocks.filter(Boolean), stopReason, inputTokens, outputTokens };
}

export async function runStreamingToolLoop(opts: {
  apiKey: string;
  model: string;
  system: string;
  messages: Array<{ role: 'user' | 'assistant'; content: unknown }>;
  tools: ToolDef[];
  /** Herramienta para entregar una respuesta estructurada (escenarios); en el chat no hay. */
  finalTool?: string;
  execute: (name: string, input: Record<string, unknown>) => Promise<unknown> | unknown;
  events?: StreamEvents;
  maxRounds?: number;
  maxTokens?: number;
  fetchImpl?: typeof fetch;
}): Promise<StreamResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  const messages = [...opts.messages];
  const result: StreamResult = {
    text: '',
    final: null,
    inputTokens: 0,
    outputTokens: 0,
    toolsUsed: [],
  };
  const rounds = opts.maxRounds ?? 6;
  for (let round = 0; round < rounds; round++) {
    const last = round === rounds - 1;
    const res = await doFetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': opts.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: opts.model,
        max_tokens: opts.maxTokens ?? 1500,
        system: opts.system,
        tools: opts.tools,
        tool_choice:
          last && opts.finalTool
            ? { type: 'tool', name: opts.finalTool }
            : last
              ? { type: 'none' }
              : { type: 'auto' },
        stream: true,
        messages,
      }),
    });
    if (!res.ok || !res.body)
      throw new Error(
        `La API de Claude respondió ${res.status}: ${(await res.text()).slice(0, 300)}`,
      );
    const msg = await readMessageStream(res.body, opts.events ?? {});
    result.inputTokens += msg.inputTokens;
    result.outputTokens += msg.outputTokens;
    messages.push({ role: 'assistant', content: msg.blocks });
    result.text += msg.blocks
      .filter((b): b is Extract<Block, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('');
    const uses = msg.blocks.filter(
      (b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use',
    );
    const finalUse = opts.finalTool ? uses.find((u) => u.name === opts.finalTool) : undefined;
    if (finalUse) {
      result.final = { name: finalUse.name, input: finalUse.input };
      return result;
    }
    if (uses.length === 0) return result;
    const toolResults = [];
    for (const u of uses) {
      result.toolsUsed.push({ name: u.name, input: u.input });
      opts.events?.onTool?.(u.name, u.input);
      let content: string;
      try {
        content = JSON.stringify(await opts.execute(u.name, u.input));
      } catch (err) {
        content = JSON.stringify({ error: (err as Error).message });
      }
      toolResults.push({ type: 'tool_result', tool_use_id: u.id, content });
    }
    messages.push({ role: 'user', content: toolResults });
  }
  return result;
}
