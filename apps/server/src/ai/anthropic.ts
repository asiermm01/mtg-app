// Cliente mínimo de la API de mensajes de Claude con bucle de herramientas locales.
// Las herramientas se ejecutan en el servidor contra la base de datos; no hay herramientas web.

export interface ToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };

interface ApiResponse {
  content: Block[];
  stop_reason: string;
  usage: { input_tokens: number; output_tokens: number };
}

export interface ToolLoopResult {
  final: { name: string; input: Record<string, unknown> } | null;
  text: string;
  inputTokens: number;
  outputTokens: number;
  toolsUsed: string[];
}

export async function runToolLoop(opts: {
  apiKey: string;
  model: string;
  system: string;
  prompt: string;
  tools: ToolDef[];
  /** Herramienta con la que el modelo entrega la respuesta final. */
  finalTool: string;
  execute: (name: string, input: Record<string, unknown>) => unknown;
  maxRounds?: number;
  maxTokens?: number;
  fetchImpl?: typeof fetch;
}): Promise<ToolLoopResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  const messages: Array<{ role: 'user' | 'assistant'; content: unknown }> = [
    { role: 'user', content: opts.prompt },
  ];
  const result: ToolLoopResult = {
    final: null,
    text: '',
    inputTokens: 0,
    outputTokens: 0,
    toolsUsed: [],
  };
  const rounds = opts.maxRounds ?? 5;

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
        // En la última ronda se obliga a entregar la respuesta final.
        tool_choice: last ? { type: 'tool', name: opts.finalTool } : { type: 'auto' },
        messages,
      }),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`La API de Claude respondió ${res.status}: ${body.slice(0, 300)}`);
    }
    const data = (await res.json()) as ApiResponse;
    result.inputTokens += data.usage.input_tokens;
    result.outputTokens += data.usage.output_tokens;
    messages.push({ role: 'assistant', content: data.content });

    const uses = data.content.filter(
      (b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use',
    );
    result.text += data.content
      .filter((b): b is Extract<Block, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
    const finalUse = uses.find((u) => u.name === opts.finalTool);
    if (finalUse) {
      result.final = { name: finalUse.name, input: finalUse.input };
      return result;
    }
    if (uses.length === 0) return result;

    const toolResults = uses.map((u) => {
      result.toolsUsed.push(u.name);
      let content: string;
      try {
        content = JSON.stringify(opts.execute(u.name, u.input));
      } catch (err) {
        content = JSON.stringify({ error: (err as Error).message });
      }
      return { type: 'tool_result', tool_use_id: u.id, content };
    });
    messages.push({ role: 'user', content: toolResults });
  }
  return result;
}
