const MAX_FILE_BYTES = 24 * 1024 * 1024;
const MAX_TRIANGLES = 300_000;
const NUMBER = "[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?";

class StlError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "StlError";
    this.code = code;
  }
}

function trimUnit(value) {
  const rounded = Math.round(value * 10) / 10;
  if (Math.abs(rounded - Math.round(rounded)) < 1e-9) return String(Math.round(rounded));
  return rounded.toFixed(1);
}

function formatBytes(bytes) {
  const size = Number(bytes);
  if (!Number.isFinite(size) || size < 0) return "0 B";
  if (size < 1024) return `${Math.round(size)} B`;
  if (size < 1024 * 1024) return `${trimUnit(size / 1024)} KB`;
  return `${trimUnit(size / (1024 * 1024))} MB`;
}

function formatTriangles(count) {
  return Math.round(count).toLocaleString("en-US");
}

function fileTooBigMessage(size, maxFileBytes = MAX_FILE_BYTES) {
  const cap = formatBytes(maxFileBytes);
  let shown = formatBytes(size);
  // A file one byte over a round cap (24 MB) must not be described as exactly that cap.
  if (shown === cap && Number(size) > maxFileBytes) {
    shown = `${(Number(size) / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `This file is ${shown}. The viewer opens files up to ${cap} so the tab stays responsive.`;
}

function tooManyTrianglesMessage(count, maxTriangles = MAX_TRIANGLES) {
  return `This model has ${formatTriangles(count)} triangles. The viewer stops at ${formatTriangles(maxTriangles)} so the tab stays responsive.`;
}

function assertFileSize(size, maxFileBytes = MAX_FILE_BYTES) {
  if (Number(size) > maxFileBytes) {
    throw new StlError(fileTooBigMessage(size, maxFileBytes), "limit");
  }
}

function sampleIsText(buffer, start, length) {
  if (start >= buffer.byteLength) return true;
  const end = Math.min(buffer.byteLength, start + length);
  const bytes = new Uint8Array(buffer, start, end - start);
  for (let i = 0; i < bytes.length; i += 1) {
    const c = bytes[i];
    if (c === 0 || c > 126 || c < 9 || (c > 13 && c < 32)) return false;
  }
  return true;
}

function looksLikeAscii(buffer) {
  let start = 0;
  const head = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 8));
  if (head.length >= 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) start = 3;
  if (!sampleIsText(buffer, start, 512)) return false;
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 80));
  let i = start;
  while (i < bytes.length && (bytes[i] === 32 || bytes[i] === 9 || bytes[i] === 10 || bytes[i] === 13)) {
    i += 1;
  }
  const solid = "solid";
  if (i + solid.length > bytes.length) return false;
  for (let j = 0; j < solid.length; j += 1) {
    let c = bytes[i + j];
    if (c >= 65 && c <= 90) c += 32;
    if (c !== solid.charCodeAt(j)) return false;
  }
  return true;
}

function isBinary(buffer) {
  if (buffer.byteLength < 84) return false;
  const faces = new DataView(buffer).getUint32(80, true);
  const expected = 84 + faces * 50;
  const sizeMatches = faces > 0 && expected === buffer.byteLength;
  const shortTail = faces > 0 && expected < buffer.byteLength && buffer.byteLength - expected <= 1024;
  const bodyIsText = sampleIsText(buffer, 84, 256);
  if ((sizeMatches || shortTail) && !bodyIsText) return true;
  return false;
}

function emptyBounds() {
  return {
    min: [Infinity, Infinity, Infinity],
    max: [-Infinity, -Infinity, -Infinity],
  };
}

function includePoint(bounds, x, y, z) {
  if (x < bounds.min[0]) bounds.min[0] = x;
  if (y < bounds.min[1]) bounds.min[1] = y;
  if (z < bounds.min[2]) bounds.min[2] = z;
  if (x > bounds.max[0]) bounds.max[0] = x;
  if (y > bounds.max[1]) bounds.max[1] = y;
  if (z > bounds.max[2]) bounds.max[2] = z;
}

function unitNormal(nx, ny, nz, x0, y0, z0, x1, y1, z1, x2, y2, z2) {
  const len = Math.hypot(nx, ny, nz);
  if (Number.isFinite(len) && len > 1e-8) return [nx / len, ny / len, nz / len];
  const ux = x1 - x0;
  const uy = y1 - y0;
  const uz = z1 - z0;
  const vx = x2 - x0;
  const vy = y2 - y0;
  const vz = z2 - z0;
  const cx = uy * vz - uz * vy;
  const cy = uz * vx - ux * vz;
  const cz = ux * vy - uy * vx;
  const computed = Math.hypot(cx, cy, cz);
  if (computed > 1e-12) return [cx / computed, cy / computed, cz / computed];
  return [0, 0, 1];
}

function packMesh(positions, normals, written, bounds) {
  const floats = written * 9;
  return {
    triangles: written,
    positions: positions.length === floats ? positions : positions.subarray(0, floats),
    normals: normals.length === floats ? normals : normals.subarray(0, floats),
    bounds,
  };
}

// The triangle count is checked before any vertex buffer is allocated.
// A corrupt header must not become a multi-gigabyte typed array.
function rejectBinaryCount(byteLength, declared, maxTriangles) {
  if (!Number.isInteger(declared) || declared < 1) return "invalid";
  const expected = 84 + declared * 50;
  if (expected > byteLength) return "invalid";
  if (declared > maxTriangles) return "limit";
  return null;
}

function parseBinary(buffer, maxTriangles) {
  const view = new DataView(buffer);
  const declared = view.getUint32(80, true);
  const rejection = rejectBinaryCount(buffer.byteLength, declared, maxTriangles);
  if (rejection === "limit") {
    throw new StlError(tooManyTrianglesMessage(declared, maxTriangles), "limit");
  }
  if (rejection === "invalid") {
    throw new StlError("This file is not a valid STL.", "invalid");
  }

  const positions = new Float32Array(declared * 9);
  const normals = new Float32Array(declared * 9);
  const bounds = emptyBounds();
  const scratch = new Float32Array(12);
  let written = 0;
  let offset = 84;

  for (let i = 0; i < declared; i += 1) {
    for (let v = 0; v < 12; v += 1) {
      scratch[v] = view.getFloat32(offset, true);
      offset += 4;
    }
    offset += 2;

    let finite = true;
    for (let v = 3; v < 12; v += 1) {
      if (!Number.isFinite(scratch[v])) finite = false;
    }
    if (!finite) continue;

    const normal = unitNormal(
      scratch[0],
      scratch[1],
      scratch[2],
      scratch[3],
      scratch[4],
      scratch[5],
      scratch[6],
      scratch[7],
      scratch[8],
      scratch[9],
      scratch[10],
      scratch[11],
    );
    const base = written * 9;
    for (let v = 0; v < 9; v += 1) {
      positions[base + v] = scratch[v + 3];
      normals[base + v] = normal[v % 3];
    }
    includePoint(bounds, scratch[3], scratch[4], scratch[5]);
    includePoint(bounds, scratch[6], scratch[7], scratch[8]);
    includePoint(bounds, scratch[9], scratch[10], scratch[11]);
    written += 1;
  }

  if (written === 0) throw new StlError("This STL has no triangles.", "invalid");
  return packMesh(positions, normals, written, bounds);
}

function countAsciiFacets(text) {
  const re = /end\s*facet/gi;
  let count = 0;
  while (re.exec(text) !== null) count += 1;
  return count;
}

function parseAscii(buffer, maxTriangles) {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  const count = countAsciiFacets(text);
  if (count < 1) throw new StlError("This STL has no triangles.", "invalid");
  if (count > maxTriangles) {
    throw new StlError(tooManyTrianglesMessage(count, maxTriangles), "limit");
  }

  const positions = new Float32Array(count * 9);
  const normals = new Float32Array(count * 9);
  const bounds = emptyBounds();
  const token = new RegExp(
    `facet\\s+normal\\s+(${NUMBER})\\s+(${NUMBER})\\s+(${NUMBER})|vertex\\s+(${NUMBER})\\s+(${NUMBER})\\s+(${NUMBER})|end\\s*facet`,
    "gi",
  );
  let stored = [0, 0, 0];
  let verts = [];
  let written = 0;

  function finishFacet() {
    if (verts.length < 9 || written >= count) {
      verts = [];
      return;
    }
    const coords = verts.slice(0, 9);
    if (!coords.every(Number.isFinite)) {
      verts = [];
      return;
    }
    const normal = unitNormal(
      stored[0],
      stored[1],
      stored[2],
      coords[0],
      coords[1],
      coords[2],
      coords[3],
      coords[4],
      coords[5],
      coords[6],
      coords[7],
      coords[8],
    );
    const base = written * 9;
    for (let v = 0; v < 9; v += 1) {
      positions[base + v] = coords[v];
      normals[base + v] = normal[v % 3];
    }
    includePoint(bounds, coords[0], coords[1], coords[2]);
    includePoint(bounds, coords[3], coords[4], coords[5]);
    includePoint(bounds, coords[6], coords[7], coords[8]);
    written += 1;
    verts = [];
  }

  let match = token.exec(text);
  while (match) {
    if (match[1] !== undefined) {
      stored = [Number(match[1]), Number(match[2]), Number(match[3])];
      verts = [];
    } else if (match[4] !== undefined) {
      verts.push(Number(match[4]), Number(match[5]), Number(match[6]));
    } else {
      finishFacet();
    }
    match = token.exec(text);
  }

  if (written === 0) throw new StlError("This STL has no triangles.", "invalid");
  return packMesh(positions, normals, written, bounds);
}

function parse(buffer, options) {
  const maxFileBytes = options && options.maxFileBytes ? options.maxFileBytes : MAX_FILE_BYTES;
  const maxTriangles = options && options.maxTriangles ? options.maxTriangles : MAX_TRIANGLES;
  if (!buffer || typeof buffer.byteLength !== "number") {
    throw new StlError("This file is not a valid STL.", "invalid");
  }
  assertFileSize(buffer.byteLength, maxFileBytes);
  if (isBinary(buffer)) return parseBinary(buffer, maxTriangles);
  if (!looksLikeAscii(buffer)) throw new StlError("This file is not a valid STL.", "invalid");
  return parseAscii(buffer, maxTriangles);
}

const Stl = {
  MAX_FILE_BYTES,
  MAX_TRIANGLES,
  StlError,
  formatBytes,
  formatTriangles,
  fileTooBigMessage,
  tooManyTrianglesMessage,
  assertFileSize,
  parse,
};

globalThis.Stl = Stl;
