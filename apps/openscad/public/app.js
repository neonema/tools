const sourceInput = document.getElementById("source");
const fileInput = document.getElementById("scad-file");
const statusEl = document.getElementById("status");
const emptyEl = document.getElementById("viewport-empty");
const canvas = document.getElementById("view");
const renderBtn = document.getElementById("render-btn");
const cancelBtn = document.getElementById("cancel-btn");
const downloadBtn = document.getElementById("download-btn");
const fitBtn = document.getElementById("fit-btn");
const statsEl = document.getElementById("stats");
const statTriangles = document.getElementById("stat-triangles");
const statSize = document.getElementById("stat-size");

const MAX_SOURCE_CHARS = 1_000_000;
const RENDER_TIMEOUT_MS = 120_000;
const SAMPLE = `$fn = 64;
difference() {
  hull() {
    translate([-22, -14, 0]) cylinder(r = 6, h = 18);
    translate([22, -14, 0]) cylinder(r = 6, h = 18);
    translate([-22, 14, 0]) cylinder(r = 6, h = 18);
    translate([22, 14, 0]) cylinder(r = 6, h = 18);
  }
  translate([0, 0, 4]) cube([40, 24, 20], center = true);
}
`;

const preview = Preview.mount(canvas);
let worker = null;
let requestId = 0;
let busy = false;
let sawEngine = false;
let timer = 0;
let downloadName = "model.stl";
let lastStl = null;
let renderedSource = null;

sourceInput.value = SAMPLE;

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  if (isError) statusEl.dataset.state = "error";
  else delete statusEl.dataset.state;
}

function setBusy(next) {
  busy = next;
  renderBtn.disabled = next;
  renderBtn.textContent = next ? "Rendering…" : "Render";
  cancelBtn.hidden = !next;
  sourceInput.readOnly = false;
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

function stlName(filename) {
  const base = String(filename || "")
    .split(/[/\\]/)
    .pop()
    .replace(/\.scad$/i, "")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${base || "model"}.stl`;
}

function showEmpty() {
  preview.clear();
  canvas.hidden = true;
  emptyEl.hidden = false;
  statsEl.hidden = true;
  fitBtn.disabled = true;
}

function showMesh(mesh) {
  canvas.hidden = false;
  emptyEl.hidden = true;
  void canvas.offsetWidth;
  let drawn = false;
  try {
    drawn = preview.show(mesh);
  } catch {
    drawn = false;
  }
  if (!drawn) {
    canvas.hidden = true;
    emptyEl.hidden = false;
    emptyEl.textContent = "This browser can't draw the preview. You can still download the STL.";
    fitBtn.disabled = true;
    return;
  }
  statsEl.hidden = false;
  statTriangles.textContent = Mesh.formatTriangles(mesh.triangles);
  statSize.textContent = formatSize(mesh.bounds);
  fitBtn.disabled = false;
}

function ensureWorker() {
  if (worker) return worker;
  worker = new Worker("./worker.js", { type: "module" });
  worker.onmessage = onWorkerMessage;
  worker.onerror = () => {
    worker = null;
    finishFailure(requestId, "This model ran out of memory in the browser. Lower $fn or simplify the script and render again.");
  };
  return worker;
}

function finishFailure(id, message) {
  if (id !== requestId) return;
  window.clearTimeout(timer);
  setBusy(false);
  setStatus(message, true);
}

function onWorkerMessage(event) {
  const data = event.data || {};
  if (data.id !== requestId) return;
  if (data.type === "status") {
    sawEngine = true;
    setStatus(data.message || "Rendering…");
    return;
  }
  if (data.type !== "result") return;
  window.clearTimeout(timer);
  setBusy(false);
  if (!data.ok || !data.stl) {
    setStatus(data.message || "OpenSCAD could not build an STL from this script.", true);
    return;
  }
  lastStl = new Uint8Array(data.stl);
  renderedSource = sourceInput.value;
  downloadBtn.disabled = false;
  try {
    const mesh = Mesh.parse(data.stl);
    showMesh(mesh);
    setStatus(`Rendered ${Mesh.formatTriangles(mesh.triangles)} triangles.`);
  } catch (error) {
    if (error && error.name === "MeshError" && error.code === "limit") {
      canvas.hidden = true;
      emptyEl.hidden = false;
      emptyEl.textContent = "This model is too large to draw here. You can still download the STL.";
      statsEl.hidden = true;
      fitBtn.disabled = true;
      preview.clear();
      setStatus(error.message);
      return;
    }
    setStatus(error && error.message ? error.message : "The STL could not be previewed.", true);
  }
}

function render() {
  const source = sourceInput.value;
  if (!source.trim()) {
    setStatus("Write an OpenSCAD script first.", true);
    return;
  }
  if (source.length > MAX_SOURCE_CHARS) {
    setStatus("This script is over 1 MB. Shorten it and render again.", true);
    return;
  }
  const id = ++requestId;
  setBusy(true);
  setStatus(sawEngine ? "Rendering…" : "Loading OpenSCAD…");
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    if (id !== requestId) return;
    if (worker) {
      worker.terminate();
      worker = null;
    }
    finishFailure(id, "This render is taking too long. Lower $fn or simplify the script and try again.");
  }, RENDER_TIMEOUT_MS);
  ensureWorker().postMessage({ id, source });
}

function cancel() {
  requestId += 1;
  window.clearTimeout(timer);
  if (worker) {
    worker.terminate();
    worker = null;
  }
  setBusy(false);
  setStatus("Render cancelled.");
}

function download() {
  if (!lastStl) return;
  const url = URL.createObjectURL(new Blob([lastStl], { type: "model/stl" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = downloadName;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

renderBtn.addEventListener("click", render);
cancelBtn.addEventListener("click", cancel);
downloadBtn.addEventListener("click", download);
fitBtn.addEventListener("click", () => preview.fit());

sourceInput.addEventListener("input", () => {
  if (renderedSource !== null && sourceInput.value !== renderedSource && !busy) {
    setStatus("The script has changed. Render again to update the preview.");
  }
});

sourceInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    if (!busy) render();
  }
});

function openFile(file) {
  if (!file) return;
  if (file.size > MAX_SOURCE_CHARS) {
    setStatus("This file is over 1 MB. Open a smaller script.", true);
    return;
  }
  file.text().then(
    (text) => {
      sourceInput.value = text;
      downloadName = stlName(file.name);
      setStatus(`Opened ${file.name}. Render when you are ready.`);
    },
    () => setStatus("This file couldn't be read.", true),
  );
}

fileInput.addEventListener("change", () => {
  const file = fileInput.files && fileInput.files[0];
  openFile(file);
  fileInput.value = "";
});

window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", (event) => {
  event.preventDefault();
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  if (file) openFile(file);
});

render();
