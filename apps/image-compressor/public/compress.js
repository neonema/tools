// Target-size compression search. The encoder is passed in, so this file has no DOM access.
(function (root) {
  const Kit = root.ImageKit;

  const KB = 1000;
  const MB = 1_000_000;
  const PRESETS = [20 * KB, 50 * KB, 100 * KB, 200 * KB, 500 * KB, MB, 2 * MB];
  const DEFAULT_TARGET = 200 * KB;
  const MIN_TARGET = KB;
  const MAX_TARGET = 50 * MB;

  const SEARCH = {
    minQuality: 10,
    maxQuality: 92,
    maxQualitySteps: 7,
    maxResizeSteps: 12,
    maxEncodes: 32,
    minSide: 64,
  };

  const OUTPUT_TYPES = ["image/jpeg", "image/webp"];

  function parseTarget(value, unit) {
    const text = String(value ?? "").trim();
    const factor = unit === "MB" ? MB : unit === "KB" ? KB : 0;
    if (!factor) return { ok: false, error: "Choose KB or MB." };
    if (!/^\d*\.?\d+$|^\d+\.$/.test(text)) return { ok: false, error: "Enter a target size as a number, such as 150." };
    const bytes = Math.floor(Number(text) * factor + 1e-6);
    if (!Number.isFinite(bytes) || bytes < MIN_TARGET) return { ok: false, error: "Enter a target of at least 1 KB." };
    if (bytes > MAX_TARGET) return { ok: false, error: `Enter a target of ${Kit.formatBytes(MAX_TARGET)} or less.` };
    return { ok: true, bytes };
  }

  function targetParts(bytes) {
    return bytes >= MB && bytes % 10_000 === 0
      ? { value: String(bytes / MB), unit: "MB" }
      : { value: String(bytes / KB), unit: "KB" };
  }

  function targetLabel(bytes) {
    const { value, unit } = targetParts(bytes);
    return `${value} ${unit}`;
  }

  function defaultOutput(image, supported) {
    if (image.transparent && supported.includes("image/webp")) return "image/webp";
    if (supported.includes("image/jpeg")) return "image/jpeg";
    return supported[0] || null;
  }

  function downloadName(originalName, target, type) {
    const format = Kit.FORMATS[type];
    if (!format || !OUTPUT_TYPES.includes(type)) throw new Kit.ImageError("Unknown output format.", "format");
    const { value, unit } = targetParts(target);
    return `${Kit.safeBaseName(originalName)}-compressed-${value}${unit.toLowerCase()}.${format.extension}`;
  }

  function originalName(name, type) {
    const format = Kit.FORMATS[type];
    return `${Kit.safeBaseName(name)}-original.${format.extension}`;
  }

  function percentSaved(before, after) {
    if (!(before > 0)) return 0;
    const saved = Math.round(((before - after) / before) * 1000) / 10;
    return after > 0 ? Math.min(saved, 99.9) : saved;
  }

  function cancelled() {
    return new Kit.ImageError("Compression was cancelled.", "cancelled");
  }

  const nextTick = () => new Promise((resolve) => {
    if (typeof root.MessageChannel !== "function") {
      setTimeout(resolve, 0);
      return;
    }
    const channel = new root.MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(0);
  });

  async function compressToTarget(options) {
    const {
      width,
      height,
      target,
      type,
      allowResize = false,
      encode,
      verify = (blob, w, h) => Kit.verifyOutput(blob, type, w, h),
      signal,
      onProgress = () => {},
      yieldControl = nextTick,
    } = options;
    const limits = { ...SEARCH, ...(options.search || {}) };

    if (!Number.isInteger(target) || target <= 0) throw new Kit.ImageError("Enter a valid target size.", "range");
    if (!OUTPUT_TYPES.includes(type)) throw new Kit.ImageError("Choose JPEG or WebP output.", "format");
    if (!(width >= 1 && height >= 1)) throw new Kit.ImageError("This image has no usable size.", "range");

    let encodes = 0;
    let smallest = null;
    const check = () => {
      if (signal && signal.aborted) throw cancelled();
    };

    async function attempt(w, h, quality) {
      check();
      if (encodes >= limits.maxEncodes) return null;
      if (w > width || h > height) throw new Kit.ImageError("Images are never enlarged.", "range");
      encodes += 1;
      onProgress({ attempt: encodes, width: w, height: h, quality });
      await yieldControl();
      check();
      const blob = await encode(w, h, quality / 100);
      check();
      if (!blob || !(blob.size > 0)) {
        throw new Kit.ImageError("Your browser could not create the compressed image. Try again, or close other tabs to free memory.", "encoder");
      }
      if (blob.type !== type) {
        throw new Kit.ImageError(`Your browser cannot save ${Kit.FORMATS[type].label} images. Choose another output format.`, "format");
      }
      const candidate = { blob, width: w, height: h, quality, size: blob.size };
      if (!smallest || candidate.size < smallest.size) smallest = candidate;
      return candidate;
    }

    const fits = (candidate) => Boolean(candidate && candidate.size <= target);

    // Returns the highest-quality tested candidate that fits at this size.
    async function searchQuality(w, h, tryTopFirst) {
      let low = limits.minQuality;
      let high = limits.maxQuality;
      let best = null;
      if (tryTopFirst) {
        const top = await attempt(w, h, high);
        if (fits(top)) return top;
        high -= 1;
      }
      const floor = await attempt(w, h, low);
      if (!fits(floor)) return null;
      best = floor;
      low += 1;
      for (let step = 0; step < limits.maxQualitySteps && low <= high; step += 1) {
        const mid = Math.ceil((low + high) / 2);
        const candidate = await attempt(w, h, mid);
        if (!candidate) break;
        if (fits(candidate)) {
          if (candidate.quality > best.quality) best = candidate;
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }
      return best;
    }

    let result = await searchQuality(width, height, true);
    const minScale = Math.min(1, limits.minSide / Math.min(width, height));
    let reachedMinimum = minScale >= 1;

    if (!result && allowResize && !reachedMinimum) {
      let scale = 1;
      let last = smallest;
      for (let step = 0; step < limits.maxResizeSteps; step += 1) {
        const ratio = Math.sqrt(target / last.size) * 0.95;
        const factor = Math.min(0.85, Math.max(0.5, ratio));
        const isLast = step === limits.maxResizeSteps - 1;
        scale = isLast ? minScale : Math.max(minScale, scale * factor);
        const size = Kit.scaledSize(width, height, scale);
        if (scale <= minScale) reachedMinimum = true;
        result = await searchQuality(size.width, size.height, false);
        if (result || reachedMinimum || encodes >= limits.maxEncodes) break;
        last = smallest;
      }
    }

    if (!result) {
      return {
        ok: false,
        reason: !allowResize ? "resize-off" : reachedMinimum ? "minimum" : "budget",
        smallest: smallest ? { size: smallest.size, width: smallest.width, height: smallest.height } : null,
        canResize: !allowResize && minScale < 1,
        encodes,
      };
    }

    await verify(result.blob, result.width, result.height);
    check();
    if (result.blob.size > target) {
      throw new Kit.ImageError("The compressed image was larger than the target. Try again.", "encoder");
    }
    return {
      ok: true,
      blob: result.blob,
      type,
      size: result.blob.size,
      width: result.width,
      height: result.height,
      quality: result.quality,
      resized: result.width !== width || result.height !== height,
      encodes,
    };
  }

  function failureMessage(outcome, target) {
    const goal = targetLabel(target);
    const tried = outcome.smallest
      ? `The smallest version tried was ${Kit.formatBytes(outcome.smallest.size)} at ${outcome.smallest.width} × ${outcome.smallest.height} pixels.`
      : "";
    if (outcome.reason === "resize-off") {
      return outcome.canResize
        ? `Lowering quality alone cannot get this image to ${goal}. ${tried} Allow resizing or choose a larger target.`
        : `This image cannot be compressed to ${goal}. ${tried} Choose a larger target.`;
    }
    if (outcome.reason === "minimum") {
      return `${goal} is too small for this image, even at the minimum size. ${tried} Choose a larger target.`;
    }
    return `No version at or below ${goal} was found within the search limit. ${tried} Choose a larger target and try again.`;
  }

  root.ImageCompress = {
    KB,
    MB,
    PRESETS,
    DEFAULT_TARGET,
    MIN_TARGET,
    MAX_TARGET,
    SEARCH,
    OUTPUT_TYPES,
    parseTarget,
    targetParts,
    targetLabel,
    defaultOutput,
    downloadName,
    originalName,
    percentSaved,
    compressToTarget,
    failureMessage,
  };
})(globalThis);
