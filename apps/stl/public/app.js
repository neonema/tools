const fileInput = document.getElementById("stl-file");
const fileDrop = document.getElementById("file-drop");
const fileLabel = document.getElementById("file-label");
const statusEl = document.getElementById("status");
const emptyEl = document.getElementById("viewport-empty");
const canvas = document.getElementById("view");
const statsEl = document.getElementById("stats");
const statTriangles = document.getElementById("stat-triangles");
const statSize = document.getElementById("stat-size");
const statFile = document.getElementById("stat-file");
const fitBtn = document.getElementById("fit-btn");
const wireBtn = document.getElementById("wire-btn");
const clearBtn = document.getElementById("clear-btn");

const HOME_YAW = 0.7;
const HOME_PITCH = 0.55;
const FOV = (40 * Math.PI) / 180;

const VERT = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
uniform mat4 uMvp;
uniform mat4 uView;
out vec3 vNormal;
out vec3 vBary;
void main() {
  int corner = gl_VertexID % 3;
  vBary = corner == 0 ? vec3(1.0, 0.0, 0.0) : corner == 1 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0);
  vNormal = mat3(uView) * aNormal;
  gl_Position = uMvp * vec4(aPosition, 1.0);
}
`;

const FRAG = `#version 300 es
precision mediump float;
in vec3 vNormal;
in vec3 vBary;
uniform vec3 uColor;
uniform float uWire;
out vec4 fragColor;
void main() {
  vec3 n = normalize(vNormal);
  vec3 light = normalize(vec3(0.35, 0.8, 0.45));
  float shade = 0.3 + 0.7 * abs(dot(n, light));
  vec3 color = uColor * shade;
  if (uWire > 0.5) {
    float edge = min(vBary.x, min(vBary.y, vBary.z));
    float width = fwidth(edge);
    float line = 1.0 - smoothstep(width, width * 2.2, edge);
    color = mix(color * 0.4, vec3(0.93, 0.97, 0.95), line);
  }
  fragColor = vec4(color, 1.0);
}
`;

let requestId = 0;
let gl = null;
let program = null;
let positionBuffer = null;
let normalBuffer = null;
let triangleCount = 0;
let radius = 1;
let yaw = HOME_YAW;
let pitch = HOME_PITCH;
let distance = 4;
let wireframe = false;
let frame = 0;
let ready = false;

const mvp = new Float32Array(16);
const view = new Float32Array(16);
const projection = new Float32Array(16);

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  if (isError) statusEl.dataset.state = "error";
  else delete statusEl.dataset.state;
}

function formatLength(value, digits) {
  return value.toFixed(digits);
}

function formatSize(bounds) {
  const dx = bounds.max[0] - bounds.min[0];
  const dy = bounds.max[1] - bounds.min[1];
  const dz = bounds.max[2] - bounds.min[2];
  const largest = Math.max(dx, dy, dz);
  const digits = largest >= 100 ? 1 : largest >= 1 ? 2 : 3;
  return `${formatLength(dx, digits)} × ${formatLength(dy, digits)} × ${formatLength(dz, digits)}`;
}

function showEmpty() {
  ready = false;
  triangleCount = 0;
  canvas.hidden = true;
  emptyEl.hidden = false;
  statsEl.hidden = true;
  fitBtn.disabled = true;
  wireBtn.disabled = true;
  wireframe = false;
  wireBtn.setAttribute("aria-pressed", "false");
  if (gl && positionBuffer) {
    gl.deleteBuffer(positionBuffer);
    gl.deleteBuffer(normalBuffer);
    positionBuffer = null;
    normalBuffer = null;
  }
}

function resetFile() {
  requestId += 1;
  fileInput.value = "";
  fileLabel.textContent = "Choose an STL file";
  clearBtn.disabled = true;
  showEmpty();
  setStatus("");
}

function clampPitch(value) {
  return Math.min(1.2, Math.max(-1.2, value));
}

function clampDistance(value) {
  return Math.min(radius * 40, Math.max(radius * 0.35, value));
}

function fitDistance(nextRadius, aspect) {
  const safeAspect = aspect > 0 ? aspect : 1;
  const fovX = 2 * Math.atan(Math.tan(FOV / 2) * safeAspect);
  const distY = nextRadius / Math.tan(FOV / 2);
  const distX = nextRadius / Math.tan(fovX / 2);
  return Math.max(distY, distX) * 1.35;
}

function multiply(out, a, b) {
  const a00 = a[0];
  const a01 = a[1];
  const a02 = a[2];
  const a03 = a[3];
  const a10 = a[4];
  const a11 = a[5];
  const a12 = a[6];
  const a13 = a[7];
  const a20 = a[8];
  const a21 = a[9];
  const a22 = a[10];
  const a23 = a[11];
  const a30 = a[12];
  const a31 = a[13];
  const a32 = a[14];
  const a33 = a[15];
  for (let col = 0; col < 4; col += 1) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    out[col * 4 + 1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    out[col * 4 + 2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    out[col * 4 + 3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
  }
  return out;
}

function perspective(out, fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2);
  out[0] = f / aspect;
  out[1] = 0;
  out[2] = 0;
  out[3] = 0;
  out[4] = 0;
  out[5] = f;
  out[6] = 0;
  out[7] = 0;
  out[8] = 0;
  out[9] = 0;
  out[10] = (far + near) / (near - far);
  out[11] = -1;
  out[12] = 0;
  out[13] = 0;
  out[14] = (2 * far * near) / (near - far);
  out[15] = 0;
  return out;
}

function lookAt(out, eye) {
  let z0 = eye[0];
  let z1 = eye[1];
  let z2 = eye[2];
  let len = Math.hypot(z0, z1, z2) || 1;
  z0 /= len;
  z1 /= len;
  z2 /= len;
  const up = [0, 0, 1];
  let x0 = up[1] * z2 - up[2] * z1;
  let x1 = up[2] * z0 - up[0] * z2;
  let x2 = up[0] * z1 - up[1] * z0;
  len = Math.hypot(x0, x1, x2) || 1;
  x0 /= len;
  x1 /= len;
  x2 /= len;
  const y0 = z1 * x2 - z2 * x1;
  const y1 = z2 * x0 - z0 * x2;
  const y2 = z0 * x1 - z1 * x0;
  out[0] = x0;
  out[1] = y0;
  out[2] = z0;
  out[3] = 0;
  out[4] = x1;
  out[5] = y1;
  out[6] = z1;
  out[7] = 0;
  out[8] = x2;
  out[9] = y2;
  out[10] = z2;
  out[11] = 0;
  out[12] = -(x0 * eye[0] + x1 * eye[1] + x2 * eye[2]);
  out[13] = -(y0 * eye[0] + y1 * eye[1] + y2 * eye[2]);
  out[14] = -(z0 * eye[0] + z1 * eye[1] + z2 * eye[2]);
  out[15] = 1;
  return out;
}

function orbitEye() {
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  return [distance * cp * Math.cos(yaw), distance * cp * Math.sin(yaw), distance * sp];
}

function compile(type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(log || "shader");
  }
  return shader;
}

function ensureContext() {
  if (gl) return true;
  gl = canvas.getContext("webgl2", { antialias: true, alpha: false });
  if (!gl) return false;
  const vs = compile(gl.VERTEX_SHADER, VERT);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG);
  program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.bindAttribLocation(program, 0, "aPosition");
  gl.bindAttribLocation(program, 1, "aNormal");
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || "link");
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  gl.enable(gl.DEPTH_TEST);
  gl.clearColor(11 / 255, 15 / 255, 13 / 255, 1);
  return true;
}

function centerPositions(positions, bounds) {
  const cx = (bounds.min[0] + bounds.max[0]) / 2;
  const cy = (bounds.min[1] + bounds.max[1]) / 2;
  const cz = (bounds.min[2] + bounds.max[2]) / 2;
  const copy = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    copy[i] = positions[i] - cx;
    copy[i + 1] = positions[i + 1] - cy;
    copy[i + 2] = positions[i + 2] - cz;
  }
  return copy;
}

function uploadMesh(mesh) {
  if (positionBuffer) gl.deleteBuffer(positionBuffer);
  if (normalBuffer) gl.deleteBuffer(normalBuffer);
  positionBuffer = gl.createBuffer();
  normalBuffer = gl.createBuffer();
  const centered = centerPositions(mesh.positions, mesh.bounds);
  gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, centered, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, normalBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, mesh.normals, gl.STATIC_DRAW);
  if (gl.isContextLost()) {
    throw new Stl.StlError("This model is too large to draw in this browser.", "limit");
  }
  triangleCount = mesh.triangles;
  const dx = mesh.bounds.max[0] - mesh.bounds.min[0];
  const dy = mesh.bounds.max[1] - mesh.bounds.min[1];
  const dz = mesh.bounds.max[2] - mesh.bounds.min[2];
  radius = Math.max(0.5 * Math.hypot(dx, dy, dz), 1e-4);
}

function resize() {
  const cssWidth = canvas.clientWidth || canvas.parentElement.clientWidth || 320;
  const cssHeight = canvas.clientHeight || 420;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.round(cssWidth * dpr));
  const height = Math.max(1, Math.round(cssHeight * dpr));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return { width, height, aspect: width / height };
}

function draw() {
  if (!gl || !ready || triangleCount < 1) return;
  const { width, height, aspect } = resize();
  const near = Math.max(distance * 0.01, 1e-4);
  const far = distance + radius * 20;
  perspective(projection, FOV, aspect, near, far);
  lookAt(view, orbitEye());
  multiply(mvp, projection, view);
  gl.viewport(0, 0, width, height);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.useProgram(program);
  gl.uniformMatrix4fv(gl.getUniformLocation(program, "uMvp"), false, mvp);
  gl.uniformMatrix4fv(gl.getUniformLocation(program, "uView"), false, view);
  gl.uniform3f(gl.getUniformLocation(program, "uColor"), 57 / 255, 217 / 255, 138 / 255);
  gl.uniform1f(gl.getUniformLocation(program, "uWire"), wireframe ? 1 : 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, normalBuffer);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.TRIANGLES, 0, triangleCount * 3);
}

function requestRender() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    draw();
  });
}

function fitView() {
  if (!ready) return;
  yaw = HOME_YAW;
  pitch = HOME_PITCH;
  const { aspect } = resize();
  distance = fitDistance(radius, aspect);
  requestRender();
}

function showMesh(mesh, file) {
  canvas.hidden = false;
  emptyEl.hidden = true;
  void canvas.offsetWidth;
  try {
    if (!ensureContext()) {
      showEmpty();
      setStatus("This browser can't draw 3D models.", true);
      return;
    }
    uploadMesh(mesh);
  } catch (error) {
    showEmpty();
    const message = error && error.name === "StlError" ? error.message : "This browser can't draw 3D models.";
    setStatus(message, true);
    return;
  }
  ready = true;
  fitBtn.disabled = false;
  wireBtn.disabled = false;
  clearBtn.disabled = false;
  statsEl.hidden = false;
  statTriangles.textContent = Stl.formatTriangles(mesh.triangles);
  statSize.textContent = formatSize(mesh.bounds);
  statFile.textContent = Stl.formatBytes(file.size);
  setStatus(`Showing ${file.name}`);
  fitView();
}

function openFile(file) {
  const id = ++requestId;
  fileLabel.textContent = file.name;
  clearBtn.disabled = false;
  showEmpty();
  try {
    Stl.assertFileSize(file.size);
  } catch (error) {
    setStatus(error && error.name === "StlError" ? error.message : "This file can't be opened.", true);
    return;
  }
  setStatus("Reading…");
  file.arrayBuffer().then(
    (buffer) => {
      if (id !== requestId) return;
      let mesh;
      try {
        mesh = Stl.parse(buffer);
      } catch (error) {
        const message = error && error.name === "StlError" ? error.message : "This file is not a valid STL.";
        setStatus(message, true);
        return;
      }
      if (id !== requestId) return;
      showMesh(mesh, file);
    },
    () => {
      if (id !== requestId) return;
      setStatus("This file couldn't be read.", true);
    },
  );
}

fileInput.addEventListener("change", () => {
  const file = fileInput.files && fileInput.files[0];
  if (file) openFile(file);
});

fileDrop.addEventListener("dragover", (event) => {
  event.preventDefault();
  fileDrop.classList.add("is-dragover");
});

fileDrop.addEventListener("dragleave", () => {
  fileDrop.classList.remove("is-dragover");
});

fileDrop.addEventListener("drop", (event) => {
  event.preventDefault();
  event.stopPropagation();
  fileDrop.classList.remove("is-dragover");
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  if (file) openFile(file);
});

window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", (event) => {
  event.preventDefault();
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  if (file) openFile(file);
});

fitBtn.addEventListener("click", fitView);
wireBtn.addEventListener("click", () => {
  if (!ready) return;
  wireframe = !wireframe;
  wireBtn.setAttribute("aria-pressed", wireframe ? "true" : "false");
  requestRender();
});
clearBtn.addEventListener("click", resetFile);

const pointers = new Map();

canvas.addEventListener("pointerdown", (event) => {
  if (!ready) return;
  canvas.setPointerCapture(event.pointerId);
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  canvas.classList.add("is-dragging");
});

canvas.addEventListener("pointermove", (event) => {
  const prev = pointers.get(event.pointerId);
  if (!prev) return;
  const next = { x: event.clientX, y: event.clientY };
  if (pointers.size >= 2) {
    const before = [];
    pointers.forEach((point) => before.push(point));
    pointers.set(event.pointerId, next);
    const after = [];
    pointers.forEach((point) => after.push(point));
    const start = Math.hypot(before[0].x - before[1].x, before[0].y - before[1].y);
    const end = Math.hypot(after[0].x - after[1].x, after[0].y - after[1].y);
    if (start > 0 && end > 0) {
      distance = clampDistance(distance * (start / end));
      requestRender();
    }
    return;
  }
  yaw -= (next.x - prev.x) * 0.008;
  pitch = clampPitch(pitch + (next.y - prev.y) * 0.008);
  pointers.set(event.pointerId, next);
  requestRender();
});

function endPointer(event) {
  pointers.delete(event.pointerId);
  if (pointers.size === 0) canvas.classList.remove("is-dragging");
}

canvas.addEventListener("pointerup", endPointer);
canvas.addEventListener("pointercancel", endPointer);

canvas.addEventListener(
  "wheel",
  (event) => {
    if (!ready) return;
    event.preventDefault();
    distance = clampDistance(distance * Math.exp(event.deltaY * 0.0012));
    requestRender();
  },
  { passive: false },
);

canvas.addEventListener("dblclick", fitView);

canvas.addEventListener("keydown", (event) => {
  if (!ready) return;
  let handled = true;
  if (event.key === "ArrowLeft") yaw -= 0.08;
  else if (event.key === "ArrowRight") yaw += 0.08;
  else if (event.key === "ArrowUp") pitch = clampPitch(pitch + 0.08);
  else if (event.key === "ArrowDown") pitch = clampPitch(pitch - 0.08);
  else if (event.key === "+" || event.key === "=") distance = clampDistance(distance / 1.1);
  else if (event.key === "-" || event.key === "_") distance = clampDistance(distance * 1.1);
  else handled = false;
  if (!handled) return;
  event.preventDefault();
  requestRender();
});

canvas.addEventListener("webglcontextlost", (event) => {
  event.preventDefault();
  ready = false;
  setStatus("The 3D view was reset by the browser. Open the file again.", true);
});

new ResizeObserver(() => {
  if (ready) requestRender();
}).observe(canvas);

showEmpty();
clearBtn.disabled = true;
