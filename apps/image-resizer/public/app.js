(function () {
  const Kit = globalThis.ImageKit;
  const Resize = globalThis.ImageResize;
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
    sourceWidth: $("source-width"),
    sourceHeight: $("source-height"),
    sourceSize: $("source-size"),
    change: $("change-btn"),
    empty: $("empty-state"),
    controls: $("controls"),
    modes: Array.from($("mode-group").querySelectorAll(".mode")),
    presets: Array.from($("presets").querySelectorAll(".preset")),
    width: $("width-input"),
    height: $("height-input"),
    widthLabel: $("width-label"),
    heightLabel: $("height-label"),
    lock: $("aspect-lock"),
    format: $("output-format"),
    formatNote: $("format-note"),
    planned: $("planned-size"),
    resize: $("resize-btn"),
    cancel: $("cancel-btn"),
    reset: $("reset-btn"),
    status: $("status"),
    error: $("error"),
    recovery: $("recovery"),
    retry: $("retry-btn"),
    result: $("result"),
    resultTitle: $("result-title"),
    beforePreview: $("before-preview"),
    afterPreview: $("after-preview"),
    beforeDimensions: $("before-dimensions"),
    beforeSize: $("before-size"),
    beforeFormat: $("before-format"),
    afterDimensions: $("after-dimensions"),
    afterSize: $("after-size"),
    afterFormat: $("after-format"),
    qualityNote: $("quality-note"),
    downloadName: $("download-name"),
    download: $("download-btn"),
    again: $("again-btn"),
  };

  if (!Kit || !Resize) {
    ui.status.textContent = "The image tools failed to load. Reload the page to try again.";
    ui.status.dataset.state = "error";
    return;
  }

  const limits = Kit.pickLimits(window);
  let current = null; // { file, image }
  let settings = Resize.defaultSettings(null);
  let output = null; // { blob, url, name, width, height }
  let job = null;
  let loadId = 0;
  let loading = false;
  let supported = [];
  let lastError = null;

  const encodersReady = Promise.all(Resize.OUTPUT_TYPES.map((type) => Kit.supportsEncoding(type))).then((flags) => {
    supported = Resize.OUTPUT_TYPES.filter((_, index) => flags[index]);
    for (const option of Array.from(ui.format.options)) {
      if (option.value) option.disabled = !supported.includes(option.value);
    }
    if (current) syncFormat();
    render();
  });

  const sizeText = (bytes) => `${Kit.formatBytes(bytes)} (${Kit.exactBytes(bytes)})`;
  const dimensionText = (width, height) => `${width} × ${height} px`;

  function setStatus(message) {
    ui.status.textContent = message;
    ui.error.textContent = "";
    lastError = null;
  }

  function setError(message, retry = false) {
    ui.error.textContent = message;
    ui.status.textContent = "";
    lastError = retry ? message : null;
    ui.recovery.hidden = !retry;
  }

  function original() {
    return current ? { width: current.image.width, height: current.image.height } : null;
  }

  function syncFormat() {
    const image = current ? current.image : null;
    ui.format.value = image ? Resize.defaultOutput(image, supported) : "";
  }

  function render() {
    const source = original();
    ui.controls.hidden = !source;
    ui.empty.hidden = Boolean(source);
    for (const button of ui.modes) button.setAttribute("aria-pressed", String(button.dataset.mode === settings.mode));
    ui.widthLabel.textContent = settings.mode === "percent" ? "Width (%)" : "Width (px)";
    ui.heightLabel.textContent = settings.mode === "percent" ? "Height (%)" : "Height (px)";
    if (ui.width.value !== settings.width) ui.width.value = settings.width;
    if (ui.height.value !== settings.height) ui.height.value = settings.height;
    ui.lock.checked = settings.locked;
    for (const side of ["width", "height"]) {
      const derived = settings.locked && settings.driver !== side;
      ui[side].readOnly = derived;
      ui[side].setAttribute("aria-readonly", String(derived));
    }
    const size = source ? Resize.computeSize(source, settings, limits) : null;
    const preset = source ? Resize.activePreset(source, settings, limits) : null;
    for (const button of ui.presets) button.setAttribute("aria-pressed", String(Number(button.dataset.percent) === preset));
    for (const side of ["width", "height"]) {
      ui[side].setAttribute("aria-invalid", String(Boolean(size && !size.ok && size.field === side)));
    }
    if (!source) ui.planned.textContent = "";
    else if (size.ok) ui.planned.textContent = `Result: ${dimensionText(size.width, size.height)}`;
    else ui.planned.textContent = size.error;
    const image = current ? current.image : null;
    ui.formatNote.textContent = image ? Resize.outputNote(image, ui.format.value, supported) : "";
    ui.resize.disabled = !current || loading || Boolean(job) || !size.ok || !supported.includes(ui.format.value);
    ui.cancel.hidden = !job;
    ui.recovery.hidden = !lastError;
  }

  function clearOutput() {
    if (output) URL.revokeObjectURL(output.url);
    output = null;
    ui.afterPreview.removeAttribute("src");
    Kit.releaseCanvas(ui.beforePreview);
    ui.result.hidden = true;
    ui.download.disabled = true;
    ui.downloadName.textContent = "";
  }

  function stopJob() {
    if (job) job.abort();
    job = null;
  }

  function invalidate(message) {
    const hadWork = Boolean(job || output);
    stopJob();
    clearOutput();
    if (hadWork && message) setStatus(message);
    render();
  }

  function clearSource() {
    loadId += 1;
    loading = false;
    stopJob();
    clearOutput();
    if (current) current.image.close();
    current = null;
    settings = Resize.defaultSettings(null);
    Kit.releaseCanvas(ui.sourcePreview);
    ui.source.hidden = true;
    ui.sourceName.textContent = "";
    ui.drop.hidden = false;
    ui.exampleRow.hidden = false;
    ui.file.value = "";
    ui.format.value = "";
    render();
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
    render();
    setStatus("Opening image…");
    let image;
    try {
      image = await Kit.loadImage(file, limits);
    } catch (error) {
      if (id !== loadId) return;
      loading = false;
      render();
      setError(Resize.loadError(error));
      return;
    }
    await encodersReady;
    if (id !== loadId) {
      image.close();
      return;
    }
    loading = false;
    current = { file, image };
    settings = Resize.defaultSettings(image);
    paintPreview(ui.sourcePreview, image);
    ui.sourceName.textContent = file.name || "Pasted image";
    ui.sourceFormat.textContent = image.transparent ? `${image.label} (transparent)` : image.label;
    ui.sourceWidth.textContent = `${image.width} px`;
    ui.sourceHeight.textContent = `${image.height} px`;
    ui.sourceSize.textContent = sizeText(image.bytes);
    ui.drop.hidden = true;
    ui.exampleRow.hidden = true;
    ui.source.hidden = false;
    syncFormat();
    render();
    if (supported.length) setStatus("Image ready. Choose a size and select Resize image.");
    else setError(Resize.outputNote(image, "", supported));
  }

  function openFiles(files) {
    const list = Array.from(files || []);
    if (!list.length) return;
    if (list.length > 1) {
      clearSource();
      setError("Choose one image at a time.");
      return;
    }
    openFile(list[0]);
  }

  function showOutput(result) {
    const { image } = current;
    const url = URL.createObjectURL(result.blob);
    output = { ...result, url };
    paintPreview(ui.beforePreview, image);
    ui.afterPreview.src = url;
    ui.afterPreview.alt = `Resized image, ${dimensionText(result.width, result.height)}`;
    ui.beforeDimensions.textContent = dimensionText(image.width, image.height);
    ui.beforeSize.textContent = sizeText(image.bytes);
    ui.beforeFormat.textContent = image.label;
    ui.afterDimensions.textContent = dimensionText(result.width, result.height);
    ui.afterSize.textContent = sizeText(result.bytes);
    ui.afterFormat.textContent = Kit.FORMATS[result.type].label;
    ui.qualityNote.textContent = Resize.outputNote(image, result.type, supported);
    ui.downloadName.textContent = `File name: ${result.name}`;
    ui.download.disabled = false;
    ui.result.hidden = false;
    if (typeof ui.result.scrollIntoView === "function") ui.result.scrollIntoView({ block: "nearest" });
  }

  async function run() {
    if (!current || job) return;
    clearOutput();
    const source = original();
    const size = Resize.computeSize(source, settings, limits);
    if (!size.ok) {
      setError(size.error);
      ui[size.field].focus();
      render();
      return;
    }
    const type = ui.format.value;
    if (!supported.includes(type)) {
      setError(Resize.outputNote(current.image, "", supported) || "Choose an available output format.");
      render();
      return;
    }
    const { file, image } = current;
    const controller = new AbortController();
    job = controller;
    render();
    setStatus(`Resizing to ${dimensionText(size.width, size.height)}…`);
    try {
      const result = await Resize.exportImage({
        image,
        width: size.width,
        height: size.height,
        type,
        name: file.name,
        limits,
        signal: controller.signal,
      });
      if (job !== controller) return;
      job = null;
      showOutput(result);
      setStatus(`Done. The resized image is ${dimensionText(result.width, result.height)} and ${sizeText(result.bytes)}.`);
    } catch (error) {
      if (job !== controller) return;
      job = null;
      clearOutput();
      if (error && error.code === "cancelled") setStatus("Resize cancelled.");
      else setError(error && error.name === "ImageError" ? error.message : "The image could not be resized. Try again or choose another image.", true);
    } finally {
      render();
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

  function settingsChanged(message) {
    invalidate(message);
    const source = original();
    if (source) {
      const size = Resize.computeSize(source, settings, limits);
      if (!size.ok) setError(size.error);
      else if (ui.error.textContent && current) setStatus("");
    }
    render();
  }

  for (const button of ui.modes) {
    button.addEventListener("click", () => {
      if (!current) return;
      settings = Resize.setMode(original(), settings, button.dataset.mode, limits);
      settingsChanged("Settings changed. Select Resize image to create a new result.");
    });
  }
  for (const button of ui.presets) {
    button.addEventListener("click", () => {
      if (!current) return;
      settings = Resize.preset(original(), settings, Number(button.dataset.percent), limits);
      settingsChanged("Settings changed. Select Resize image to create a new result.");
    });
  }
  for (const side of ["width", "height"]) {
    ui[side].addEventListener("input", () => {
      if (!current) return;
      settings = Resize.edit(original(), settings, side, ui[side].value, limits);
      settingsChanged("Settings changed. Select Resize image to create a new result.");
    });
    ui[side].addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !ui.resize.disabled) {
        event.preventDefault();
        run();
      }
    });
  }
  ui.lock.addEventListener("change", () => {
    if (!current) return;
    settings = Resize.setLocked(original(), settings, ui.lock.checked, limits);
    settingsChanged("Settings changed. Select Resize image to create a new result.");
  });
  ui.format.addEventListener("change", () => settingsChanged("Settings changed. Select Resize image to create a new result."));

  ui.file.addEventListener("change", () => openFiles(ui.file.files));
  ui.change.addEventListener("click", () => ui.file.click());
  ui.resize.addEventListener("click", () => run());
  ui.download.addEventListener("click", download);
  ui.again.addEventListener("click", () => ui.width.focus());
  ui.retry.addEventListener("click", () => run());
  ui.cancel.addEventListener("click", () => {
    stopJob();
    clearOutput();
    render();
    setStatus("Resize cancelled.");
    ui.resize.focus();
  });
  ui.reset.addEventListener("click", () => {
    clearSource();
    setStatus("Reset. Choose an image to start again.");
  });
  ui.example.addEventListener("click", async () => {
    const id = loadId;
    ui.example.disabled = true;
    try {
      const file = await sampleImage();
      if (id === loadId) openFile(file);
    } catch {
      setError("The sample image could not be created in this browser.");
    } finally {
      ui.example.disabled = false;
    }
  });

  async function sampleImage() {
    const width = 1600;
    const height = 900;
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
      context.arc(1180, 300, 110, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = "#243b2e";
      context.beginPath();
      context.moveTo(0, 680);
      context.lineTo(480, 420);
      context.lineTo(880, 660);
      context.lineTo(1240, 480);
      context.lineTo(1600, 700);
      context.lineTo(1600, 900);
      context.lineTo(0, 900);
      context.fill();
      const blob = await Kit.toBlob(canvas, "image/jpeg", 0.92);
      if (!blob) throw new Error("sample");
      return new File([blob], "sample-photo.jpg", { type: blob.type });
    } finally {
      Kit.releaseCanvas(canvas);
    }
  }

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
  render();
})();
