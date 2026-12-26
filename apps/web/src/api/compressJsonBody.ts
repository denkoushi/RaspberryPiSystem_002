const MIN_COMPRESS_CHARS = 4096;

export type CompressedJsonRequest<T> = { body: T | ArrayBuffer; headers?: Record<string, string> };

// Gzips large JSON request bodies for slow uplinks. Falls back to the plain body when it cannot.
export async function compressJsonBody<T>(value: T): Promise<CompressedJsonRequest<T>> {
  if (typeof CompressionStream === 'undefined') return { body: value };
  try {
    const json = JSON.stringify(value);
    if (json.length < MIN_COMPRESS_CHARS) return { body: value };
    const stream = new Response(json).body!.pipeThrough(new CompressionStream('gzip'));
    return {
      body: await new Response(stream).arrayBuffer(),
      headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' }
    };
  } catch {
    return { body: value };
  }
}
