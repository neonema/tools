(function () {
  const Kit = globalThis.ImageKit;
  const Compress = globalThis.ImageCompress;
  const $ = (id) => document.getElementById(id);

  const ui = {
    tool: $("tool"),
    drop: $("file-drop"),
    file: $("image-file"),
    limit: $("limit-note"),
    exampleRow: $("example-row"),
    example: $("example-btn"),
    source: $("source"),
    sourcePreview: $("source-preview"),
    sourceName: $("source-name"),
    sourceFormat: $("source-format"),
    sourceDimensions: $("source-dimensions"),
    sourceSize: $("source-size"),
    change: $("change-btn"),
    presets: Array.from($("presets").querySelectorAll(".preset")),
    value: $("target-value"),
    unit: $("target-unit"),
    advanced: $("advanced"),
    summary: $("summary-state"),
    format: $("output-format"),
    formatHelp: $("format-help"),
    resize: $("allow-resize"),
    alpha: $("alpha-warning"),
    compress: $("compress-btn"),
    cancel: $("cancel-btn"),
    reset: $("reset-btn"),
    status: $("status"),
    progress: $("progress"),
    recovery: $("recovery"),
    resizeRetry: $("resize-retry-btn"),
    result: $("result"),
    resultTitle: $("result-title"),
    verdict: $("verdict"),
    beforePreview: $("before-preview"),
    afterPreview: $("after-preview"),
    beforeSize: $("before-size"),
    beforeDimensions: $("before-dimensions"),
    afterLabel: $("after-label"),
    afterSize: $("after-size"),
    afterDimensions: $("after-dimensions"),
    savings: $("savings"),
    downloadName: $("download-name"),
    download: $("download-btn"),
    again: $("again-btn"),
    encodeAnyway: $("encode-anyway-btn"),
  };

  const limits = Kit.pickLimits(window);
  let current = null; // { file, image }
  let output = null; // { blob, url, name }
  let job = null;
  let loadId = 0;
  let loading = false;
  let supported = [];
  let formatChosen = false;

  const encodersReady = Promise.all(Compress.OUTPUT_TYPES.map((type) => Kit.supportsEncoding(type))).then((flags) => {
    supported = Compress.OUTPUT_TYPES.filter((_, index) => flags[index]);
    for (const option of Array.from(ui.format.options)) {
      option.disabled = !supported.includes(option.value);
    }
    if (!supported.includes("image/webp")) {
      ui.formatHelp.textContent = "This browser cannot save WebP images, so only JPEG output is available.";
    }
    if (!supported.length) {
      ui.formatHelp.textContent = "This browser cannot save compressed images. Try a current version of Chrome, Firefox, Edge or Safari.";
      setStatus(ui.formatHelp.textContent, true);
    }
    syncFormat();
    updateControls();
  });

  function setStatus(message, isError = false) {
    ui.status.textContent = message;
    if (isError) ui.status.dataset.state = "error";
    else delete ui.status.dataset.state;
  }

  const sizeText = (bytes) => `${Kit.formatBytes(bytes)} (${Kit.exactBytes(bytes)})`;
  const dimensionText = (width, height) => `${width} × ${height} px`;
  const readTarget = () => Compress.parseTarget(ui.value.value, ui.unit.value);

  function syncFormat() {
    if (!supported.length) return;
    if (formatChosen && supported.includes(ui.format.value)) return;
    ui.format.value = current ? Compress.defaultOutput(current.image, supported) : supported[0];
  }

  function updateControls() {
    const target = readTarget();
    for (const button of ui.presets) {
      button.setAttribute("aria-pressed", String(target.ok && Number(button.dataset.target) === target.bytes));
    }
    ui.value.setAttribute("aria-invalid", String(!target.ok));
    const type = ui.format.value;
    const label = Kit.FORMATS[type] ? Kit.FORMATS[type].label : "";
    ui.summary.textContent = `${label} · ${ui.resize.checked ? "resizing allowed" : "original dimensions"}`;
    ui.alpha.hidden = !(current && current.image.transparent && type === "image/jpeg");
    ui.compress.disabled = !current || loading || Boolean(job) || !supported.includes(type);
    ui.compress.textContent = output ? "Compress Again" : "Compress Image";
    ui.compress.classList.remove(output ? "primary-btn" : "ghost-btn");
    ui.compress.classList.add(output ? "ghost-btn" : "primary-btn");
    ui.cancel.hidden = !job;
  }

  function clearOutput() {
    if (output) URL.revokeObjectURL(output.url);
    output = null;
    ui.afterPreview.removeAttribute("src");
    Kit.releaseCanvas(ui.beforePreview);
    ui.result.hidden = true;
    ui.recovery.hidden = true;
    ui.downloadName.textContent = "";
  }

  function stopJob() {
    if (job) job.abort();
    job = null;
    ui.progress.textContent = "";
  }

  function invalidate(message) {
    const hadWork = Boolean(job || output);
    stopJob();
    clearOutput();
    if (hadWork && message) setStatus(message);
    updateControls();
  }

  function clearSource() {
    loadId += 1;
    loading = false;
    stopJob();
    clearOutput();
    if (current) current.image.close();
    current = null;
    Kit.releaseCanvas(ui.sourcePreview);
    ui.source.hidden = true;
    ui.sourceName.textContent = "";
    ui.drop.hidden = false;
    ui.exampleRow.hidden = false;
    ui.file.value = "";
    updateControls();
  }

  function paintPreview(canvas, image, maxSide = 640) {
    const size = Kit.scaledSize(image.width, image.height, maxSide / Math.max(image.width, image.height));
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (context) Kit.drawUpright(context, image, size.width, size.height);
  }

  async function openFile(file) {
    clearSource();
    const id = loadId;
    loading = true;
    updateControls();
    setStatus("Opening image…");
    let image;
    try {
      image = await Kit.loadImage(file, limits);
    } catch (error) {
      if (id !== loadId) return;
      loading = false;
      updateControls();
      setStatus(error && error.name === "ImageError" ? error.message : "This image could not be opened. Try another file.", true);
      return;
    }
    await encodersReady;
    if (id !== loadId) {
      image.close();
      return;
    }
    loading = false;
    current = { file, image };
    paintPreview(ui.sourcePreview, image);
    ui.sourceName.textContent = file.name || "Pasted image";
    ui.sourceFormat.textContent = image.transparent ? `${image.label} (transparent)` : image.label;
    ui.sourceDimensions.textContent = dimensionText(image.width, image.height);
    ui.sourceSize.textContent = sizeText(image.bytes);
    ui.drop.hidden = true;
    ui.exampleRow.hidden = true;
    ui.source.hidden = false;
    syncFormat();
    updateControls();
    if (supported.length) setStatus("Image ready. Choose a maximum size and select Compress Image.");
  }

  function openFiles(files) {
    const list = Array.from(files || []);
    if (!list.length) return;
    if (list.length > 1) {
      clearSource();
      setStatus("Choose one image at a time.", true);
      return;
    }
    openFile(list[0]);
  }

  function showOutput(blob, details) {
    const { image } = current;
    const url = URL.createObjectURL(blob);
    output = { blob, url, name: details.name };
    paintPreview(ui.beforePreview, image);
    ui.afterPreview.src = url;
    ui.afterPreview.alt = details.original ? "Original image, unchanged" : "After compression";
    ui.beforeSize.textContent = sizeText(image.bytes);
    ui.beforeDimensions.textContent = dimensionText(image.width, image.height);
    ui.afterLabel.textContent = details.original ? "Original file (unchanged)" : `After (${Kit.FORMATS[blob.type].label})`;
    ui.afterSize.textContent = sizeText(blob.size);
    ui.afterDimensions.textContent = dimensionText(details.width, details.height);
    const goal = Compress.targetLabel(details.target);
    if (details.original) {
      ui.resultTitle.textContent = "Already within the target";
      ui.verdict.textContent = `Target met: the original image is already ${goal} or smaller.`;
      ui.savings.textContent = "No compression was applied. The original file is offered unchanged, including any metadata it contains.";
      ui.download.textContent = "Download original";
    } else {
      ui.resultTitle.textContent = "Compressed image";
      ui.verdict.textContent = `Target met: ${Kit.formatBytes(blob.size)} is at or below ${goal}.`;
      const saved = Compress.percentSaved(image.bytes, blob.size);
      const resized = details.resized ? " Dimensions were reduced to fit." : "";
      ui.savings.textContent = saved >= 0 ? `${saved}% smaller than the original.${resized}` : `${Math.abs(saved)}% larger than the original.${resized}`;
      ui.download.textContent = "Download image";
    }
    ui.encodeAnyway.hidden = !details.original;
    ui.encodeAnyway.textContent = `Encode as ${Kit.FORMATS[ui.format.value].label} anyway`;
    ui.downloadName.textContent = `File name: ${details.name}`;
    ui.result.hidden = false;
    if (typeof ui.result.scrollIntoView === "function") ui.result.scrollIntoView({ block: "nearest" });
  }

  async function run(force = false) {
    if (!current || job) return;
    clearOutput();
    const target = readTarget();
    if (!target.ok) {
      setStatus(target.error, true);
      ui.value.focus();
      updateControls();
      return;
    }
    const { file, image } = current;
    const type = ui.format.value;
    if (!supported.includes(type)) {
      setStatus("Choose an available output format.", true);
      return;
    }
    if (!force && image.bytes <= target.bytes) {
      const original = file.type === image.type ? file : new Blob([file], { type: image.type });
      showOutput(original, {
        original: true,
        width: image.width,
        height: image.height,
        target: target.bytes,
        name: Compress.originalName(file.name, image.type),
      });
      setStatus("Your image is already within the target size.");
      updateControls();
      return;
    }

    const controller = new AbortController();
    job = controller;
    updateControls();
    setStatus(`Compressing to ${Compress.targetLabel(target.bytes)} or less…`);
    const encoder = Kit.createEncoder(image, type);
    try {
      const outcome = await Compress.compressToTarget({
        width: image.width,
        height: image.height,
        target: target.bytes,
        type,
        allowResize: ui.resize.checked,
        encode: encoder.encode,
        signal: controller.signal,
        onProgress: ({ attempt, width, height }) => {
          if (job === controller) ui.progress.textContent = `Attempt ${attempt} at ${dimensionText(width, height)}`;
        },
      });
      if (job !== controller) return;
      job = null;
      ui.progress.textContent = "";
      if (!outcome.ok) {
        setStatus(Compress.failureMessage(outcome, target.bytes), true);
        ui.recovery.hidden = !outcome.canResize;
      } else if (outcome.blob.size > target.bytes) {
        setStatus("The compressed image was larger than the target. Try again.", true);
      } else {
        showOutput(outcome.blob, {
          width: outcome.width,
          height: outcome.height,
          resized: outcome.resized,
          target: target.bytes,
          name: Compress.downloadName(file.name, target.bytes, outcome.type),
        });
        setStatus(`Done. The compressed image is ${sizeText(outcome.blob.size)}.`);
      }
    } catch (error) {
      if (job !== controller) return;
      job = null;
      ui.progress.textContent = "";
      clearOutput();
      setStatus(error && error.name === "ImageError" ? error.message : "Compression failed. Try again or choose another image.", true);
    } finally {
      encoder.release();
      updateControls();
    }
  }

  function download() {
    if (!output) return;
    const link = document.createElement("a");
    link.href = output.url;
    link.download = output.name;
    document.body.append(link);
    link.click();
    link.remove();
  }

  async function sampleImage() {
    const width = 1600;
    const height = 1200;
    const canvas = Kit.createCanvas(width, height);
    try {
      const context = canvas.getContext("2d");
      const sky = context.createLinearGradient(0, 0, 0, height);
      sky.addColorStop(0, "#1d4e89");
      sky.addColorStop(0.6, "#f2a65a");
      sky.addColorStop(1, "#2f4f3a");
      context.fillStyle = sky;
      context.fillRect(0, 0, width, height);
      context.fillStyle = "#ffe8a3";
      context.beginPath();
      context.arc(1100, 420, 140, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = "#243b2e";
      context.beginPath();
      context.moveTo(0, 900);
      context.lineTo(500, 520);
      context.lineTo(900, 860);
      context.lineTo(1250, 640);
      context.lineTo(1600, 880);
      context.lineTo(1600, 1200);
      context.lineTo(0, 1200);
      context.fill();
      const pixels = context.getImageData(0, 0, width, height);
      let seed = 7;
      for (let i = 0; i < pixels.data.length; i += 4) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const noise = (seed % 41) - 20;
        pixels.data[i] += noise;
        pixels.data[i + 1] += noise;
        pixels.data[i + 2] += noise;
      }
      context.putImageData(pixels, 0, 0);
      const blob = await Kit.toBlob(canvas, "image/jpeg", 0.95);
      if (!blob) throw new Error("sample");
      return new File([blob], "sample-photo.jpg", { type: blob.type });
    } finally {
      Kit.releaseCanvas(canvas);
    }
  }

  function settingsChanged() {
    invalidate("Settings changed. Select Compress Image to create a new result.");
    const target = readTarget();
    if (!target.ok) setStatus(target.error, true);
    else if (ui.status.dataset.state === "error" && current) setStatus("");
  }

  for (const button of ui.presets) {
    button.addEventListener("click", () => {
      const parts = Compress.targetParts(Number(button.dataset.target));
      ui.value.value = parts.value;
      ui.unit.value = parts.unit;
      settingsChanged();
    });
  }
  ui.value.addEventListener("input", settingsChanged);
  ui.unit.addEventListener("change", settingsChanged);
  ui.resize.addEventListener("change", settingsChanged);
  ui.format.addEventListener("change", () => {
    formatChosen = true;
    settingsChanged();
  });

  ui.file.addEventListener("change", () => openFiles(ui.file.files));
  ui.change.addEventListener("click", () => ui.file.click());
  ui.compress.addEventListener("click", () => run());
  ui.encodeAnyway.addEventListener("click", () => run(true));
  ui.download.addEventListener("click", download);
  ui.again.addEventListener("click", () => {
    ui.advanced.open = true;
    ui.value.focus();
  });
  ui.resizeRetry.addEventListener("click", () => {
    ui.resize.checked = true;
    updateControls();
    run();
  });
  ui.cancel.addEventListener("click", () => {
    stopJob();
    clearOutput();
    updateControls();
    setStatus("Compression cancelled.");
    ui.compress.focus();
  });
  ui.reset.addEventListener("click", () => {
    const parts = Compress.targetParts(Compress.DEFAULT_TARGET);
    ui.value.value = parts.value;
    ui.unit.value = parts.unit;
    ui.resize.checked = false;
    ui.advanced.open = false;
    formatChosen = false;
    clearSource();
    syncFormat();
    updateControls();
    setStatus("Reset. Choose an image to start again.");
  });
  ui.example.addEventListener("click", async () => {
    const id = loadId;
    ui.example.disabled = true;
    try {
      const file = await sampleImage();
      if (id === loadId) openFile(file);
    } catch {
      setStatus("The sample image could not be created in this browser.", true);
    } finally {
      ui.example.disabled = false;
    }
  });

  const hasFiles = (event) => Boolean(event.dataTransfer && Array.from(event.dataTransfer.types || []).includes("Files"));
  ui.tool.addEventListener("dragover", (event) => {
    event.preventDefault();
    ui.tool.classList.add("is-dragover");
  });
  ui.tool.addEventListener("dragleave", (event) => {
    if (!ui.tool.contains(event.relatedTarget)) ui.tool.classList.remove("is-dragover");
  });
  ui.tool.addEventListener("drop", (event) => {
    event.preventDefault();
    ui.tool.classList.remove("is-dragover");
    openFiles(event.dataTransfer && event.dataTransfer.files);
  });
  // Keep a missed drop from navigating away from the page.
  window.addEventListener("dragover", (event) => {
    if (hasFiles(event)) event.preventDefault();
  });
  window.addEventListener("drop", (event) => {
    if (hasFiles(event)) event.preventDefault();
  });

  document.addEventListener("paste", (event) => {
    const data = event.clipboardData;
    if (!data) return;
    const files = Array.from(data.files || []);
    if (!files.length) {
      for (const item of Array.from(data.items || [])) {
        if (item.kind === "file") {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
    }
    if (!files.length) return;
    event.preventDefault();
    openFiles(files);
  });

  window.addEventListener("pagehide", (event) => {
    if (event.persisted) {
      invalidate();
      return;
    }
    clearSource();
  });

  ui.limit.textContent = Kit.describeLimits(limits);
  updateControls();
})();
