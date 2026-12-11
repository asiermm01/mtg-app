// Lectura de respuestas en streaming (Server-Sent Events) de una petición POST.

export async function postStream(
  url: string,
  body: unknown,
  on: {
    text?: (t: string) => void;
    tool?: (t: { name: string; input: Record<string, unknown> }) => void;
  },
): Promise<unknown> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `El servidor respondió ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: unknown = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sep = buffer.indexOf('\n\n');
    while (sep >= 0) {
      const raw = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      const event = raw.match(/^event: (.+)$/m)?.[1];
      const data = raw.match(/^data: (.+)$/m)?.[1];
      if (event && data) {
        const parsed = JSON.parse(data) as unknown;
        if (event === 'text') on.text?.(parsed as string);
        else if (event === 'tool')
          on.tool?.(parsed as { name: string; input: Record<string, unknown> });
        else if (event === 'done') result = parsed;
        else if (event === 'error') throw new Error((parsed as { error: string }).error);
      }
      sep = buffer.indexOf('\n\n');
    }
  }
  return result;
}
