import "./prelude.js";
import OpenSCAD from "./vendor/openscad/openscad.js";
import { unzip } from "./unzip.js";

let libraryEntries = null;

function mkdirp(fs, dir) {
  const parts = dir.split("/").filter(Boolean);
  let current = "";
  for (const part of parts) {
    current += `/${part}`;
    try {
      fs.mkdir(current);
    } catch {
      // The directory already exists.
    }
  }
}

function needsLibraries(source) {
  return /(?:include|use)\s*<\s*(?:BOSL2|MCAD)\//.test(source);
}

async function loadLibraries() {
  if (!libraryEntries) {
    const response = await fetch(new URL("./vendor/libraries/libraries.zip", import.meta.url));
    if (!response.ok) throw new Error("libraries");
    libraryEntries = await unzip(await response.arrayBuffer());
  }
  return libraryEntries;
}

function mountLibraries(instance, entries) {
  const fs = instance.FS;
  for (const entry of entries) {
    const path = `/libraries/${entry.name.replace(/^\/+/, "")}`;
    const slash = path.lastIndexOf("/");
    if (slash > 0) mkdirp(fs, path.slice(0, slash));
    fs.writeFile(path, entry.data);
  }
}

function explain(log) {
  const text = log.replaceAll("/work/input.scad", "the script");
  if (/not a 3D object/i.test(text)) {
    return "This script did not produce a 3D solid, so there is no STL to preview.";
  }
  if (/top level object is empty/i.test(text)) {
    return "This script did not produce any geometry.";
  }
  const errors = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("ERROR:") || line.startsWith("WARNING:"));
  if (errors.length > 0) return errors.slice(0, 6).join("\n");
  return "OpenSCAD could not build an STL from this script.";
}

async function renderSource(source, onStatus) {
  const logs = [];
  if (needsLibraries(source)) {
    onStatus("Loading libraries…");
    await loadLibraries();
  }
  onStatus("Rendering…");
  const instance = await OpenSCAD({
    noInitialRun: true,
    noExitRuntime: true,
    print: (line) => logs.push(String(line)),
    printErr: (line) => logs.push(String(line)),
  });
  instance.ENV.OPENSCADPATH = "/libraries";
  mkdirp(instance.FS, "/work");
  mkdirp(instance.FS, "/libraries");
  mkdirp(instance.FS, "/home/web_user");
  if (needsLibraries(source)) mountLibraries(instance, libraryEntries);
  instance.FS.writeFile("/work/input.scad", source);
  const code = instance.callMain([
    "/work/input.scad",
    "-o",
    "/work/out.stl",
    "--backend=manifold",
    "--export-format=binstl",
  ]);
  let stl = null;
  try {
    const file = instance.FS.readFile("/work/out.stl");
    if (file && file.length > 84) stl = file.slice().buffer;
  } catch {
    stl = null;
  }
  return { code, stl, log: logs.join("\n") };
}

self.onmessage = async (event) => {
  const { id, source } = event.data || {};
  try {
    const result = await renderSource(source, (message) => {
      self.postMessage({ type: "status", id, message });
    });
    if (result.code === 0 && result.stl) {
      self.postMessage({ type: "result", id, ok: true, stl: result.stl, log: result.log }, [result.stl]);
      return;
    }
    self.postMessage({ type: "result", id, ok: false, message: explain(result.log) });
  } catch (error) {
    const detail = String(error && error.message ? error.message : error);
    const memory = /memory|out of bounds|allocation/i.test(detail);
    self.postMessage({
      type: "result",
      id,
      ok: false,
      message: memory
        ? "This model ran out of memory in the browser. Lower $fn or simplify the script and render again."
        : "OpenSCAD stopped while rendering. Simplify the script and render again.",
    });
  }
};
