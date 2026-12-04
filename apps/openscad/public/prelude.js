if (typeof globalThis.importScripts !== "function") {
  globalThis.importScripts = function importScripts() {
    throw new Error("importScripts is unavailable");
  };
}
