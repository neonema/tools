const MAX_TRIANGLES = 300_000;
const NUMBER = "[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?";

class MeshError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "MeshError";
    this.code = code;
  }
}

function formatTriangles(count) {
  return Math.round(count).toLocaleString("en-US");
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

function isBinary(buffer) {
  if (buffer.byteLength < 84) return false;
  const declared = new DataView(buffer).getUint32(80, true);
  const expected = 84 + declared * 50;
  return declared > 0 && expected <= buffer.byteLength && expected + 1024 >= buffer.byteLength;
}

function parseBinary(buffer, maxTriangles) {
  const view = new DataView(buffer);
  const declared = view.getUint32(80, true);
  const expected = 84 + declared * 50;
  if (!Number.isInteger(declared) || declared < 1 || expected > buffer.byteLength) {
    throw new MeshError("OpenSCAD did not return a valid STL.", "invalid");
  }
  if (declared > maxTriangles) {
    throw new MeshError(
      `This model has ${formatTriangles(declared)} triangles. The preview stops at ${formatTriangles(maxTriangles)}. You can still download the STL.`,
      "limit",
    );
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
      scratch[0], scratch[1], scratch[2],
      scratch[3], scratch[4], scratch[5],
      scratch[6], scratch[7], scratch[8],
      scratch[9], scratch[10], scratch[11],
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

  if (written === 0) throw new MeshError("OpenSCAD returned an STL with no triangles.", "invalid");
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
  if (count < 1) throw new MeshError("OpenSCAD did not return a valid STL.", "invalid");
  if (count > maxTriangles) {
    throw new MeshError(
      `This model has ${formatTriangles(count)} triangles. The preview stops at ${formatTriangles(maxTriangles)}. You can still download the STL.`,
      "limit",
    );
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
      stored[0], stored[1], stored[2],
      coords[0], coords[1], coords[2],
      coords[3], coords[4], coords[5],
      coords[6], coords[7], coords[8],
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

  if (written === 0) throw new MeshError("OpenSCAD returned an STL with no triangles.", "invalid");
  return packMesh(positions, normals, written, bounds);
}

function parse(buffer, options) {
  const maxTriangles = options && options.maxTriangles ? options.maxTriangles : MAX_TRIANGLES;
  if (!buffer || typeof buffer.byteLength !== "number" || buffer.byteLength < 84) {
    throw new MeshError("OpenSCAD did not return a valid STL.", "invalid");
  }
  if (isBinary(buffer)) return parseBinary(buffer, maxTriangles);
  return parseAscii(buffer, maxTriangles);
}

const Mesh = {
  MAX_TRIANGLES,
  MeshError,
  formatTriangles,
  parse,
};

globalThis.Mesh = Mesh;
