export type TextSource = string | Uint8Array | AsyncIterable<string | Uint8Array>;

export async function readText(source: TextSource): Promise<string> {
  if (typeof source === "string") {
    return source;
  }
  const decoder = new TextDecoder();
  if (source instanceof Uint8Array) {
    return decoder.decode(source);
  }
  let text = "";
  for await (const chunk of source) {
    text += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}
