// Shared image loading, inspection and encoding helpers.
// Other image tools can load this file from /image-compressor/image-kit.js.
(function (root) {
  const FORMATS = {
    "image/jpeg": { label: "JPEG", extension: "jpg" },
    "image/png": { label: "PNG", extension: "png" },
    "image/webp": { label: "WebP", extension: "webp" },
  };

  const LIMITS = {
    desktop: { maxBytes: 50_000_000, maxPixels: 40_000_000, maxSide: 12_000 },
    mobile: { maxBytes: 30_000_000, maxPixels: 25_000_000, maxSide: 8_000 },
  };

  class ImageError extends Error {
    constructor(message, code) {
      super(message);
      this.name = "ImageError";
      this.code = code;
    }
  }

  const invalid = (message) => new ImageError(message || "This image file is damaged or incomplete. Try another copy of the image.", "invalid");
  const unsupported = (what) => new ImageError(
    `${what ? `${what} images are not supported.` : "This file is not a supported image."} Choose a JPEG, PNG or WebP image.`,
    "unsupported",
  );
  const animated = (what) => new ImageError(
    `This is an animated ${what}. Only still images can be compressed. Save a single frame as a JPEG or PNG and try again.`,
    "animated",
  );

  function pickLimits(env = root) {
    const nav = env.navigator || {};
    const coarse = typeof env.matchMedia === "function" && env.matchMedia("(pointer: coarse)").matches;
    const lowMemory = typeof nav.deviceMemory === "number" && nav.deviceMemory <= 4;
    const touchMac = /Mac/.test(nav.platform || "") && nav.maxTouchPoints > 1;
    return coarse || lowMemory || touchMac ? LIMITS.mobile : LIMITS.desktop;
  }

  function formatBytes(bytes) {
    if (bytes < 1000) return `${bytes} bytes`;
    if (bytes < 1_000_000) return `${trim(bytes / 1000, 1)} KB`;
    return `${trim(bytes / 1_000_000, 2)} MB`;
  }

  function trim(value, digits) {
    return String(Number(value.toFixed(digits)));
  }

  function exactBytes(bytes) {
    return `${bytes.toLocaleString("en-US")} bytes`;
  }

  function megapixels(pixels) {
    return `${trim(pixels / 1_000_000, 1)} megapixels`;
  }

  function describeLimits(limits) {
    return `Up to ${formatBytes(limits.maxBytes)} and ${megapixels(limits.maxPixels)} on this device.`;
  }

  function assertFileSize(size, limits = LIMITS.desktop) {
    if (!Number.isFinite(size) || size <= 0) throw invalid("This file is empty. Choose another image.");
    if (size > limits.maxBytes) {
      throw new ImageError(
        `This file is ${formatBytes(size)}. The limit on this device is ${formatBytes(limits.maxBytes)}. Choose a smaller image.`,
        "limit",
      );
    }
  }

  function assertDimensions(width, height, limits = LIMITS.desktop) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw invalid();
    if (width > limits.maxSide || height > limits.maxSide || width * height > limits.maxPixels) {
      throw new ImageError(
        `This image is ${width} × ${height} pixels. The limit on this device is ${megapixels(limits.maxPixels)} and ${limits.maxSide.toLocaleString("en-US")} pixels per side. Choose a smaller image.`,
        "limit",
      );
    }
  }

  function ascii(bytes, start, length) {
    let text = "";
    for (let i = start; i < start + length && i < bytes.length; i += 1) text += String.fromCharCode(bytes[i]);
    return text;
  }

  const u16be = (b, o) => (b[o] << 8) | b[o + 1];
  const u32be = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  const u16le = (b, o) => b[o] | (b[o + 1] << 8);
  const u24le = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
  const u32le = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;

  function sniff(bytes) {
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(bytes, 1, 7) === "PNG\r\n\x1a\n") return "image/png";
    if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return "image/webp";
    return null;
  }

  function otherFormat(bytes) {
    const head = ascii(bytes, 0, 16);
    if (head.startsWith("GIF8")) return "GIF";
    if (head.startsWith("BM")) return "BMP";
    if (head.startsWith("II*\0") || head.startsWith("MM\0*")) return "TIFF";
    if (head.startsWith("%PDF")) return "PDF";
    if (head.slice(4, 8) === "ftyp") {
      const brand = head.slice(8, 12);
      if (brand === "avif" || brand === "avis") return "AVIF";
      if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand)) return "HEIC";
    }
    const text = ascii(bytes, 0, 512).toLowerCase();
    if (text.includes("<svg")) return "SVG";
    return null;
  }

  // Reads only the orientation tag from a TIFF-structured EXIF block.
  function readExifOrientation(bytes, start, end) {
    if (end - start < 8) return null;
    const order = ascii(bytes, start, 2);
    if (order !== "II" && order !== "MM") return null;
    const little = order === "II";
    const r16 = little ? u16le : u16be;
    const r32 = little ? u32le : u32be;
    if (r16(bytes, start + 2) !== 42) return null;
    const ifd = start + r32(bytes, start + 4);
    if (ifd < start + 8 || ifd + 2 > end) return null;
    const count = r16(bytes, ifd);
    for (let i = 0; i < count; i += 1) {
      const entry = ifd + 2 + i * 12;
      if (entry + 12 > end) return null;
      if (r16(bytes, entry) !== 0x0112) continue;
      if (r16(bytes, entry + 2) !== 3) return null;
      const value = r16(bytes, entry + 8);
      if (value < 1 || value > 8) return null;
      return { value, offset: entry + 8, little };
    }
    return null;
  }

  function parseJpeg(bytes) {
    let offset = 2;
    let width = 0;
    let height = 0;
    const orientations = [];
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xff) throw invalid();
      const marker = bytes[offset + 1];
      if (marker === 0xff) {
        offset += 1;
        continue;
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      if (marker === 0xd9) break;
      const length = u16be(bytes, offset + 2);
      const end = offset + 2 + length;
      if (length < 2 || end > bytes.length) throw invalid();
      if (marker === 0xda) {
        if (!width) throw invalid();
        return { width, height, orientations, mayHaveAlpha: false };
      }
      if (marker === 0xe1 && length >= 8 && ascii(bytes, offset + 4, 6) === "Exif\0\0") {
        const found = readExifOrientation(bytes, offset + 10, end);
        if (found) orientations.push(found);
      }
      const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isFrame && !width) {
        if (length < 8) throw invalid();
        height = u16be(bytes, offset + 5);
        width = u16be(bytes, offset + 7);
        if (!width || !height) throw invalid();
      }
      offset = end;
    }
    throw invalid();
  }

  function parsePng(bytes) {
    let offset = 8;
    let width = 0;
    let height = 0;
    let mayHaveAlpha = false;
    let seenData = false;
    const orientations = [];
    while (offset + 12 <= bytes.length) {
      const length = u32be(bytes, offset);
      const type = ascii(bytes, offset + 4, 4);
      const data = offset + 8;
      const end = data + length;
      if (end + 4 > bytes.length) throw invalid();
      if (offset === 8) {
        if (type !== "IHDR" || length !== 13) throw invalid();
        width = u32be(bytes, data);
        height = u32be(bytes, data + 4);
        const colorType = bytes[data + 9];
        mayHaveAlpha = colorType === 4 || colorType === 6;
      } else if (type === "acTL" && !seenData) {
        throw animated("PNG");
      } else if (type === "tRNS") {
        mayHaveAlpha = true;
      } else if (type === "eXIf") {
        const found = readExifOrientation(bytes, data, end);
        if (found) orientations.push({ ...found, chunk: offset, chunkEnd: end });
      } else if (type === "IDAT") {
        seenData = true;
      } else if (type === "IEND") {
        break;
      }
      offset = end + 4;
    }
    if (!width || !height || !seenData) throw invalid();
    return { width, height, orientations, mayHaveAlpha };
  }

  function parseWebp(bytes) {
    const riffEnd = 8 + u32le(bytes, 4);
    if (riffEnd > bytes.length || riffEnd < 20) throw invalid();
    let offset = 12;
    let width = 0;
    let height = 0;
    let mayHaveAlpha = false;
    let seenImage = false;
    const orientations = [];
    while (offset + 8 <= riffEnd) {
      const type = ascii(bytes, offset, 4);
      const length = u32le(bytes, offset + 4);
      const data = offset + 8;
      const end = data + length;
      if (end > riffEnd) throw invalid();
      if (type === "VP8X") {
        if (length < 10) throw invalid();
        const flags = bytes[data];
        if (flags & 0x02) throw animated("WebP");
        mayHaveAlpha = Boolean(flags & 0x10);
        width = u24le(bytes, data + 4) + 1;
        height = u24le(bytes, data + 7) + 1;
      } else if (type === "ANIM" || type === "ANMF") {
        throw animated("WebP");
      } else if (type === "VP8 ") {
        if (length < 10 || bytes[data + 3] !== 0x9d || bytes[data + 4] !== 0x01 || bytes[data + 5] !== 0x2a) throw invalid();
        const w = u16le(bytes, data + 6) & 0x3fff;
        const h = u16le(bytes, data + 8) & 0x3fff;
        if (width && (w !== width || h !== height)) throw invalid();
        width = w;
        height = h;
        seenImage = true;
      } else if (type === "VP8L") {
        if (length < 5 || bytes[data] !== 0x2f) throw invalid();
        const bits = u32le(bytes, data + 1);
        const w = (bits & 0x3fff) + 1;
        const h = ((bits >>> 14) & 0x3fff) + 1;
        if (width && (w !== width || h !== height)) throw invalid();
        width = w;
        height = h;
        mayHaveAlpha = mayHaveAlpha || Boolean((bits >>> 28) & 1);
        seenImage = true;
      } else if (type === "ALPH") {
        mayHaveAlpha = true;
      } else if (type === "EXIF") {
        const start = ascii(bytes, data, 6) === "Exif\0\0" ? data + 6 : data;
        const found = readExifOrientation(bytes, start, end);
        if (found) orientations.push(found);
      }
      offset = end + (length & 1);
    }
    if (!seenImage || !width || !height) throw invalid();
    return { width, height, orientations, mayHaveAlpha };
  }

  const PARSERS = { "image/jpeg": parseJpeg, "image/png": parsePng, "image/webp": parseWebp };

  function orientedSize(width, height, orientation) {
    return orientation >= 5 ? { width: height, height: width } : { width, height };
  }

  function inspect(bytes, limits = LIMITS.desktop) {
    assertFileSize(bytes.length, limits);
    const type = sniff(bytes);
    if (!type) {
      const other = otherFormat(bytes);
      if (other === "GIF") throw new ImageError("GIF images are not supported. Choose a still JPEG, PNG or WebP image.", "unsupported");
      if (other === "PDF") throw new ImageError("This file is a PDF. Choose a JPEG, PNG or WebP image.", "unsupported");
      throw unsupported(other);
    }
    const parsed = PARSERS[type](bytes);
    assertDimensions(parsed.width, parsed.height, limits);
    const orientation = parsed.orientations.length ? parsed.orientations[0].value : 1;
    const size = orientedSize(parsed.width, parsed.height, orientation);
    return {
      type,
      label: FORMATS[type].label,
      rawWidth: parsed.width,
      rawHeight: parsed.height,
      width: size.width,
      height: size.height,
      orientation,
      orientations: parsed.orientations,
      mayHaveAlpha: parsed.mayHaveAlpha,
      bytes: bytes.length,
    };
  }

  function crc32(bytes, start, end) {
    let crc = 0xffffffff;
    for (let i = start; i < end; i += 1) {
      crc ^= bytes[i];
      for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  // Clears the orientation tag in the decoding copy so the browser cannot rotate it too.
  function neutralizeOrientation(bytes, info) {
    for (const tag of info.orientations) {
      bytes[tag.offset] = tag.little ? 1 : 0;
      bytes[tag.offset + 1] = tag.little ? 0 : 1;
      if (tag.chunk !== undefined) {
        const crc = crc32(bytes, tag.chunk + 4, tag.chunkEnd);
        for (let i = 0; i < 4; i += 1) bytes[tag.chunkEnd + i] = (crc >>> (24 - i * 8)) & 0xff;
      }
    }
    return bytes;
  }

  // Maps raw image coordinates onto an upright canvas of size w × h.
  function orientationTransform(orientation, w, h) {
    switch (orientation) {
      case 2: return [-1, 0, 0, 1, w, 0];
      case 3: return [-1, 0, 0, -1, w, h];
      case 4: return [1, 0, 0, -1, 0, h];
      case 5: return [0, 1, 1, 0, 0, 0];
      case 6: return [0, 1, -1, 0, w, 0];
      case 7: return [0, -1, -1, 0, w, h];
      case 8: return [0, -1, 1, 0, 0, h];
      default: return [1, 0, 0, 1, 0, 0];
    }
  }

  function createCanvas(width, height) {
    const canvas = root.document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }

  function releaseCanvas(canvas) {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
  }

  async function decode(blob) {
    if (typeof root.createImageBitmap === "function") {
      const bitmap = await root.createImageBitmap(blob);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    }
    const url = root.URL.createObjectURL(blob);
    const image = new root.Image();
    try {
      image.src = url;
      await image.decode();
    } catch (error) {
      root.URL.revokeObjectURL(url);
      throw error;
    }
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      close: () => {
        image.removeAttribute("src");
        root.URL.revokeObjectURL(url);
      },
    };
  }

  function drawUpright(context, image, width, height, background) {
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    if (background) {
      context.fillStyle = background;
      context.fillRect(0, 0, width, height);
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    const swapped = image.orientation >= 5;
    context.setTransform(...orientationTransform(image.orientation, width, height));
    context.drawImage(image.source, 0, 0, swapped ? height : width, swapped ? width : height);
    context.setTransform(1, 0, 0, 1, 0, 0);
  }

  function hasTransparentPixels(source, width, height) {
    const rows = Math.max(1, Math.min(height, Math.floor(1_000_000 / width)));
    const canvas = createCanvas(width, rows);
    try {
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) return true;
      for (let y = 0; y < height; y += rows) {
        const count = Math.min(rows, height - y);
        context.clearRect(0, 0, width, rows);
        context.drawImage(source, 0, y, width, count, 0, 0, width, count);
        const data = context.getImageData(0, 0, width, count).data;
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] < 255) return true;
        }
      }
      return false;
    } finally {
      releaseCanvas(canvas);
    }
  }

  async function loadImage(file, limits = LIMITS.desktop) {
    assertFileSize(file.size, limits);
    let bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      throw invalid("This file could not be read. Choose it again.");
    }
    const info = inspect(bytes, limits);
    neutralizeOrientation(bytes, info);
    let decoded;
    try {
      decoded = await decode(new root.Blob([bytes], { type: info.type }));
    } catch {
      throw new ImageError(
        `This browser could not open this ${info.label} image. The file may be damaged, or your browser may not support it.`,
        "decode",
      );
    }
    if (decoded.width !== info.rawWidth || decoded.height !== info.rawHeight) {
      decoded.close();
      throw invalid("This image's decoded size does not match its file header. Try another copy of the image.");
    }
    let transparent = false;
    try {
      transparent = info.mayHaveAlpha && hasTransparentPixels(decoded.source, decoded.width, decoded.height);
    } catch {
      transparent = info.mayHaveAlpha;
    }
    return {
      type: info.type,
      label: info.label,
      width: info.width,
      height: info.height,
      orientation: info.orientation,
      bytes: info.bytes,
      transparent,
      source: decoded.source,
      close: decoded.close,
    };
  }

  function toBlob(canvas, type, quality) {
    return new Promise((resolve) => {
      try {
        canvas.toBlob((blob) => resolve(blob), type, quality);
      } catch {
        resolve(null);
      }
    });
  }

  async function readHeader(blob) {
    return new Uint8Array(await blob.slice(0, 64).arrayBuffer());
  }

  async function supportsEncoding(type) {
    const canvas = createCanvas(2, 2);
    try {
      const context = canvas.getContext("2d");
      if (!context) return false;
      context.fillStyle = "#808080";
      context.fillRect(0, 0, 2, 2);
      const blob = await toBlob(canvas, type, 0.8);
      return Boolean(blob && blob.size > 0 && blob.type === type && sniff(await readHeader(blob)) === type);
    } catch {
      return false;
    } finally {
      releaseCanvas(canvas);
    }
  }

  // Confirms that an encoded blob really is the requested format and size.
  async function verifyOutput(blob, type, width, height) {
    const label = FORMATS[type] ? FORMATS[type].label : type;
    if (!blob || !(blob.size > 0)) {
      throw new ImageError(`Your browser could not create the ${label} image. Try again, or close other tabs to free memory.`, "encoder");
    }
    if (blob.type !== type) {
      throw new ImageError(`Your browser cannot save ${label} images. Choose another output format.`, "format");
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.length !== blob.size || sniff(bytes) !== type) {
      throw new ImageError(`Your browser did not produce a valid ${label} image. Choose another output format.`, "format");
    }
    let parsed;
    try {
      parsed = PARSERS[type](bytes);
    } catch {
      throw new ImageError(`Your browser produced an unreadable ${label} image. Try again.`, "encoder");
    }
    if (parsed.width !== width || parsed.height !== height) {
      throw new ImageError(`Your browser produced a ${label} image with unexpected dimensions. Try again.`, "encoder");
    }
    return blob;
  }

  // Oversized canvases can fail silently and stay blank.
  function canvasWorks(context, width, height) {
    if (width * height <= 16_000_000) return true;
    try {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.fillStyle = "#ff0000";
      context.fillRect(width - 1, height - 1, 1, 1);
      const pixel = context.getImageData(width - 1, height - 1, 1, 1).data;
      return pixel[0] > 200 && pixel[3] > 200;
    } catch {
      return false;
    }
  }

  // One reusable canvas. Every frame is drawn from the original decoded image.
  function createEncoder(image, type, background = "#ffffff") {
    const canvas = createCanvas(1, 1);
    let context = null;
    let drawnWidth = 0;
    let drawnHeight = 0;
    const fill = type === "image/jpeg" ? background : null;
    return {
      async encode(width, height, quality) {
        if (width > image.width || height > image.height) throw new ImageError("Images are never enlarged.", "range");
        if (width !== drawnWidth || height !== drawnHeight) {
          canvas.width = width;
          canvas.height = height;
          context = canvas.getContext("2d");
          if (!context || !canvasWorks(context, width, height)) {
            throw new ImageError("Your browser cannot process an image this large. Try a smaller image.", "encoder");
          }
          drawUpright(context, image, width, height, fill);
          drawnWidth = width;
          drawnHeight = height;
        }
        const blob = await toBlob(canvas, type, quality);
        if (!blob || !(blob.size > 0) || blob.type !== type) await verifyOutput(blob, type, width, height);
        return blob;
      },
      release() {
        context = null;
        releaseCanvas(canvas);
      },
    };
  }

  function scaledSize(width, height, scale) {
    const s = Math.min(1, scale);
    return {
      width: Math.max(1, Math.min(width, Math.round(width * s))),
      height: Math.max(1, Math.min(height, Math.round(height * s))),
    };
  }

  function safeBaseName(name) {
    const base = String(name || "").replace(/^.*[\\/]/, "").replace(/\.[^.]*$/, "");
    const cleaned = base
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/, "");
    return cleaned || "image";
  }

  root.ImageKit = {
    FORMATS,
    LIMITS,
    ImageError,
    pickLimits,
    describeLimits,
    formatBytes,
    exactBytes,
    assertFileSize,
    assertDimensions,
    sniff,
    inspect,
    neutralizeOrientation,
    orientedSize,
    orientationTransform,
    drawUpright,
    loadImage,
    supportsEncoding,
    verifyOutput,
    createEncoder,
    createCanvas,
    releaseCanvas,
    toBlob,
    scaledSize,
    safeBaseName,
  };
})(globalThis);
