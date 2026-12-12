export async function readJson(body, maxBytes) {
  if (!body?.getReader) throw new Error('BODY_MISSING');
  const reader = body.getReader();
  const bytes = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('BODY_TOO_LARGE');
      bytes.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(bytes, size)));
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}
