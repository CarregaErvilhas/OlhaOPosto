// Small Fetch/Request helpers shared by the Worker and the MCP handler.
// No Workers-only imports here, so Node tests can load it.

export async function readCappedText(request: Request, max: number): Promise<string | null> {
  const len = Number(request.headers.get('content-length') ?? 0);
  if (!Number.isFinite(len) || len < 0 || len > max) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(out);
}
