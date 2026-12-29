const sourceInput = document.getElementById("source-input");
const resultOutput = document.getElementById("result-output");
const fileInput = document.getElementById("file");
const convertBtn = document.getElementById("convert");
const copyBtn = document.getElementById("copy");
const downloadBtn = document.getElementById("download");
const status = document.getElementById("status");
const maxBytes = 5_000_000;
let revision = 0;
let csv = "";

function invalidate() {
  revision++;
  csv = "";
  resultOutput.value = "";
  fileInput.value = "";
  status.textContent = "";
  copyBtn.disabled = downloadBtn.disabled = true;
  convertBtn.disabled = false;
}

function convert() {
  invalidate();
  const input = sourceInput.value;
  if (!input.trim()) {
    status.textContent = "Paste JSON or open a file first.";
    return;
  }
  if (input.length > maxBytes || new Blob([input]).size > maxBytes) {
    status.textContent = "Use a smaller JSON sample (up to 5 MB).";
    return;
  }
  try {
    const value = JSON.parse(input);
    csv = jsonRowsToCsv(value);
    if (!csv) {
      status.textContent = "No columns found. Add an object with at least one key.";
      return;
    }
    resultOutput.value = csv;
    copyBtn.disabled = downloadBtn.disabled = false;
    const count = Array.isArray(value) ? value.length : 1;
    status.textContent = `${count} data row${count === 1 ? "" : "s"} · ${new Blob([csv]).size.toLocaleString()} bytes`;
  } catch (error) {
    status.textContent = error instanceof SyntaxError ? `Invalid JSON: ${error.message}` : error.message;
  }
}

async function openFile(file) {
  if (!file) return;
  invalidate();
  const request = revision;
  if (file.size > maxBytes || !/\.json$/i.test(file.name)) {
    status.textContent = "Choose a .json file up to 5 MB.";
    return;
  }
  convertBtn.disabled = true;
  status.textContent = "Reading JSON…";
  try {
    const text = await file.text();
    if (request !== revision) return;
    sourceInput.value = text;
    convert();
  } catch {
    if (request !== revision) return;
    convertBtn.disabled = false;
    status.textContent = "Could not read that file. Try pasting the JSON instead.";
  }
}

sourceInput.addEventListener("input", invalidate);
sourceInput.addEventListener("dragover", (event) => event.preventDefault());
sourceInput.addEventListener("drop", (event) => {
  if (!event.dataTransfer.files.length) return;
  event.preventDefault();
  openFile(event.dataTransfer.files[0]);
});
fileInput.addEventListener("change", () => openFile(fileInput.files[0]));
convertBtn.addEventListener("click", convert);
document.getElementById("example").addEventListener("click", () => {
  if (sourceInput.value && !window.confirm("Replace your JSON with the example?")) return;
  sourceInput.value = document.getElementById("sample").textContent;
  convert();
});
document.getElementById("clear").addEventListener("click", () => {
  invalidate();
  sourceInput.value = "";
  sourceInput.focus();
});

copyBtn.addEventListener("click", async () => {
  const request = revision;
  try {
    await navigator.clipboard.writeText(csv);
    if (request === revision) status.textContent = "CSV copied.";
  } catch {
    if (request !== revision) return;
    resultOutput.select();
    status.textContent = "CSV selected. Use your device’s Copy command.";
  }
});

downloadBtn.addEventListener("click", () => {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  link.download = "data.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});
