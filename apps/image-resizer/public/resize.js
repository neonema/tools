// Resize calculations, output choices and verified export. No DOM access.
(function (root) {
  const Kit = root.ImageKit;
  if (!Kit) return;

  const PRESETS = [25, 50, 75, 100];
  const OUTPUT_TYPES = ["image/jpeg", "image/png", "image/webp"];
  const QUALITY = 0.92;
  const SIDES = ["width", "height"];

  const other = (side) => (side === "width" ? "height" : "width");
  const title = (side) => (side === "width" ? "Width" : "Height");
  const label = (type) => Kit.FORMATS[type].label;

  function defaultSettings(original) {
    return {
      mode: "pixels",
      locked: true,
      driver: "width",
      width: original ? String(original.width) : "",
      height: original ? String(original.height) : "",
    };
  }

  function parseValue(text, side, mode) {
    const raw = String(text ?? "").trim();
    const name = title(side);
    const unit = mode === "percent" ? "percentage" : "number of pixels";
    const fail = (error) => ({ ok: false, field: side, error });
    if (!raw) return fail(`Enter a ${side} ${mode === "percent" ? "percentage" : "in pixels"}.`);
    const value = Number(raw);
    if (!Number.isFinite(value)) return fail(`${name} must be a finite ${unit}.`);
    if (value <= 0) return fail(`${name} must be greater than 0.`);
    if (!/^(\d+(\.\d*)?|\.\d+)$/.test(raw)) return fail(`${name} must be a plain ${unit}.`);
    if (mode === "pixels" && !Number.isInteger(value)) return fail(`${name} must be a whole number of pixels.`);
    return { ok: true, value };
  }

  const roundSide = (value) => Math.max(1, Math.round(value));

  function checkLimit(value, side, mode, original, limits) {
    const max = mode === "percent" ? 100 : original[side];
    if (mode === "pixels" && value > limits.maxSide) {
      return `${title(side)} is too large. The limit on this device is ${limits.maxSide.toLocaleString("en-US")} pixels per side.`;
    }
    if (value > max) {
      return mode === "percent"
        ? `${title(side)} cannot be more than 100%. This tool only makes images smaller.`
        : `${title(side)} cannot be more than the original ${original[side]} pixels. This tool only makes images smaller.`;
    }
    return null;
  }

  // Always derives the output size from the original dimensions.
  function computeSize(original, settings, limits = Kit.LIMITS.desktop) {
    const { mode, locked } = settings;
    const driver = settings.driver === "height" ? "height" : "width";
    const inputs = {};
    for (const side of locked ? [driver] : SIDES) {
      const parsed = parseValue(settings[side], side, mode);
      if (!parsed.ok) return parsed;
      const problem = checkLimit(parsed.value, side, mode, original, limits);
      if (problem) return { ok: false, field: side, error: problem };
      inputs[side] = parsed.value;
    }
    if (locked) {
      const rest = other(driver);
      inputs[rest] = mode === "percent" ? inputs[driver] : roundSide((original[rest] * inputs[driver]) / original[driver]);
    }

    const size = {};
    for (const side of SIDES) {
      if (mode === "percent") {
        const exact = (original[side] * inputs[side]) / 100;
        if (Math.round(exact) < 1 && (!locked || side === driver)) {
          return { ok: false, field: side, error: `${title(side)} is too small. The result must be at least 1 pixel.` };
        }
        size[side] = roundSide(exact);
      } else {
        size[side] = inputs[side];
      }
    }

    if (size.width > original.width || size.height > original.height) {
      return { ok: false, field: driver, error: "This tool only makes images smaller." };
    }
    if (size.width > limits.maxSide || size.height > limits.maxSide || size.width * size.height > limits.maxPixels) {
      return { ok: false, field: driver, error: "That output size is too large for this device. Choose smaller dimensions." };
    }
    const fields = locked ? { [other(driver)]: String(inputs[other(driver)]) } : {};
    return { ok: true, width: size.width, height: size.height, fields };
  }

  function sync(original, settings, limits) {
    const size = computeSize(original, settings, limits);
    return size.ok ? { ...settings, ...size.fields } : { ...settings };
  }

  function edit(original, settings, side, value, limits) {
    return sync(original, { ...settings, [side]: String(value), driver: side }, limits);
  }

  function setLocked(original, settings, locked, limits) {
    return sync(original, { ...settings, locked: Boolean(locked) }, limits);
  }

  function percentText(value, total) {
    return String(Number(((value / total) * 100).toFixed(2)));
  }

  function setMode(original, settings, mode, limits) {
    if (mode === settings.mode) return { ...settings };
    const size = computeSize(original, settings, limits);
    const next = { ...settings, mode };
    const width = size.ok ? size.width : original.width;
    const height = size.ok ? size.height : original.height;
    if (mode === "percent") {
      next.width = percentText(width, original.width);
      next.height = percentText(height, original.height);
      // Keep the exact pixel size when the rounded percentage still describes it.
      for (const side of SIDES) {
        const target = side === "width" ? width : height;
        if (roundSide((original[side] * Number(next[side])) / 100) !== target) {
          next[side] = String(Number(((target / original[side]) * 100).toFixed(6)));
        }
      }
    } else {
      next.width = String(width);
      next.height = String(height);
    }
    return sync(original, next, limits);
  }

  function preset(original, settings, percent, limits) {
    if (!PRESETS.includes(percent)) throw new Kit.ImageError("Unknown resize shortcut.", "range");
    const next = { ...settings, driver: "width" };
    for (const side of SIDES) {
      next[side] = settings.mode === "percent" ? String(percent) : String(roundSide((original[side] * percent) / 100));
    }
    if (settings.mode === "pixels" && settings.locked) {
      // Both sides come straight from the original, so rounding happens once per side.
      return next;
    }
    return sync(original, next, limits);
  }

  function activePreset(original, settings, limits) {
    const size = computeSize(original, settings, limits);
    if (!size.ok) return null;
    return PRESETS.find((p) => SIDES.every((side) => size[side] === roundSide((original[side] * p) / 100))) ?? null;
  }

  function defaultOutput(image, supported) {
    return supported.includes(image.type) ? image.type : "";
  }

  function outputNote(image, type, supported) {
    if (!supported.length) return "This browser cannot save resized images. Try a current version of Chrome, Firefox, Edge or Safari.";
    if (!type) {
      const choices = supported.map(label).join(" or ");
      return `This browser cannot save ${image.label} images. Choose ${choices} as the output format.`;
    }
    const notes = [];
    if (type !== image.type) notes.push(`Your ${image.label} will be saved as ${label(type)}.`);
    if (type === "image/png") notes.push("PNG output is lossless.");
    else notes.push(`${label(type)} output is saved at ${Math.round(QUALITY * 100)}% quality, which can slightly reduce detail.`);
    if (image.transparent) {
      notes.push(type === "image/jpeg"
        ? "JPEG cannot keep transparency, so transparent areas will be filled with white."
        : "Transparency is kept.");
    }
    return notes.join(" ");
  }

  function downloadName(name, width, height, type) {
    if (!OUTPUT_TYPES.includes(type)) throw new Kit.ImageError("Unsupported output format.", "format");
    return `${Kit.safeBaseName(name)}-${width}x${height}.${Kit.FORMATS[type].extension}`;
  }

  function loadError(error) {
    if (!error || error.name !== "ImageError") return "This image could not be opened. Try another file.";
    if (error.code === "animated") {
      const kind = /WebP/.test(error.message) ? "WebP" : "PNG";
      return `This is an animated ${kind}. Only still images can be resized. Save a single frame as a JPEG or PNG and try again.`;
    }
    return error.message;
  }

  const cancelled = () => new Kit.ImageError("Resize cancelled.", "cancelled");
  const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));

  async function exportImage({ image, width, height, type, name, limits = Kit.LIMITS.desktop, signal, createEncoder = Kit.createEncoder, yieldControl = nextTick }) {
    if (!OUTPUT_TYPES.includes(type)) throw new Kit.ImageError("Choose an available output format.", "format");
    Kit.assertDimensions(width, height, limits);
    if (width > image.width || height > image.height) {
      throw new Kit.ImageError("This tool only makes images smaller.", "range");
    }
    const check = () => {
      if (signal && signal.aborted) throw cancelled();
    };
    check();
    await yieldControl();
    check();
    const encoder = createEncoder(image, type, "#ffffff");
    let blob;
    try {
      blob = await encoder.encode(width, height, type === "image/png" ? undefined : QUALITY);
    } finally {
      encoder.release();
    }
    check();
    await Kit.verifyOutput(blob, type, width, height);
    check();
    const info = Kit.inspect(new Uint8Array(await blob.arrayBuffer()), { ...limits, maxBytes: Infinity });
    check();
    if (info.orientation !== 1) throw new Kit.ImageError("Your browser produced an image with unexpected orientation. Try again.", "encoder");
    return {
      blob,
      type: info.type,
      width: info.width,
      height: info.height,
      bytes: blob.size,
      name: downloadName(name, info.width, info.height, info.type),
    };
  }

  root.ImageResize = {
    PRESETS,
    OUTPUT_TYPES,
    QUALITY,
    defaultSettings,
    parseValue,
    computeSize,
    edit,
    setLocked,
    setMode,
    preset,
    activePreset,
    defaultOutput,
    outputNote,
    downloadName,
    loadError,
    exportImage,
  };
})(globalThis);
