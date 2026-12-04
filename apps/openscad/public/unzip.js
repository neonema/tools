async function inflate(compressed) {
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function unzip(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = [];
  let offset = 0;

  while (offset + 30 <= bytes.length) {
    if (view.getUint32(offset, true) !== 0x04034b50) break;
    const flags = view.getUint16(offset + 6, true);
    const method = view.getUint16(offset + 8, true);
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const name = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLen));
    const dataStart = nameStart + nameLen + extraLen;
    if (flags & 0x08 && compSize === 0) {
      throw new Error("This zip stores sizes after the file data.");
    }
    if (dataStart + compSize > bytes.length) {
      throw new Error("This zip is incomplete.");
    }
    const compressed = bytes.subarray(dataStart, dataStart + compSize);
    let data;
    if (name.endsWith("/")) {
      data = new Uint8Array();
    } else if (method === 0) {
      data = compressed.slice();
    } else if (method === 8) {
      data = await inflate(compressed);
    } else {
      throw new Error("This zip uses a compression method this page cannot read.");
    }
    if (!name.endsWith("/")) entries.push({ name, data });
    offset = dataStart + compSize;
  }

  if (entries.length === 0) throw new Error("This zip has no files.");
  return entries;
}
