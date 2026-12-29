(function () {
  const MAX_PDF_BYTES = 20 * 1024 * 1024;

  function editError(message, code) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function lib() {
    const pdfLib = globalThis.PDFLib;
    if (!pdfLib || typeof pdfLib.PDFDocument === "undefined") {
      throw editError("The PDF library did not load.", "library");
    }
    return pdfLib;
  }

  function checkFileSize(size) {
    if (!Number.isFinite(size) || size <= 0) {
      return { ok: false, error: "This file is empty." };
    }
    if (size > MAX_PDF_BYTES) {
      return { ok: false, error: "PDF files have to be 20 MB or smaller." };
    }
    return { ok: true };
  }

  function hasPdfHeader(bytes) {
    if (!bytes || bytes.length < 5) return false;
    const length = Math.min(bytes.length, 1024);
    let text = "";
    for (let index = 0; index < length; index += 1) {
      text += String.fromCharCode(bytes[index]);
    }
    return text.includes("%PDF-");
  }

  function downloadName(filename) {
    const base = String(filename || "")
      .split(/[/\\]/)
      .pop()
      .replace(/^\.+/, "")
      .trim()
      .replace(/[\u0000-\u001f]/g, "");
    if (!base) return "document.pdf";
    return base.toLowerCase().endsWith(".pdf") ? base : `${base}.pdf`;
  }

  function nextBoxName(names) {
    const used = new Set(names);
    let number = 1;
    let name = "TextBox1";
    while (used.has(name)) {
      number += 1;
      name = `TextBox${number}`;
    }
    return name;
  }

  function clampRect(rect, page) {
    const minSize = 12;
    let width = Math.max(minSize, rect.width);
    let height = Math.max(minSize, rect.height);
    if (width > page.width) width = page.width;
    if (height > page.height) height = page.height;
    let x = rect.x;
    let y = rect.y;
    if (x < 0) x = 0;
    if (y < 0) y = 0;
    if (x + width > page.width) x = Math.max(0, page.width - width);
    if (y + height > page.height) y = Math.max(0, page.height - height);
    return { x, y, width, height };
  }

  function defaultNewBox(page, index) {
    const width = Math.min(180, Math.max(40, page.width - 72));
    const height = 28;
    const row = (index || 0) % 8;
    return clampRect(
      {
        x: 36,
        y: page.height - 64 - row * (height + 10),
        width,
        height,
      },
      page,
    );
  }

  function fontSizeFromAppearance(appearance) {
    if (!appearance) return null;
    const match = String(appearance).match(/\/\S+\s+([0-9]*\.?[0-9]+)\s+Tf/);
    if (!match) return null;
    const size = Number(match[1]);
    if (!Number.isFinite(size) || size <= 0) return null;
    return size;
  }

  function normalizeRect(rect) {
    const width = Number(rect.width) || 0;
    const height = Number(rect.height) || 0;
    return {
      x: width < 0 ? rect.x + width : rect.x,
      y: height < 0 ? rect.y + height : rect.y,
      width: Math.abs(width),
      height: Math.abs(height),
    };
  }

  function rectsDiffer(a, b) {
    return (
      Math.abs(a.x - b.x) > 0.8 ||
      Math.abs(a.y - b.y) > 0.8 ||
      Math.abs(a.width - b.width) > 0.8 ||
      Math.abs(a.height - b.height) > 0.8
    );
  }

  function boxKey(box) {
    return box.added ? `added:${box.name}` : `${box.name}#${box.widgetIndex}`;
  }

  // A run of page text from PDF.js getTextContent(). Only horizontal, unrotated runs with
  // visible characters can be edited. Coordinates are PDF user space: x and baseline are where
  // the run starts, and rect is the area that gets covered when the run is replaced.
  function textRunFromItem(item, style, fontName) {
    if (!item || typeof item.str !== "string" || !item.str.trim()) return null;
    const [a, b, c, d, e, f] = item.transform || [];
    if (![a, b, c, d, e, f].every(Number.isFinite)) return null;
    if (Math.abs(b) > 0.01 * Math.abs(a) || Math.abs(c) > 0.01 * Math.abs(d) || a <= 0 || d <= 0) return null;
    const fontSize = Math.hypot(c, d);
    const width = Number(item.width) || 0;
    if (fontSize < 2 || width <= 0) return null;
    const family = style && style.fontFamily === "serif" ? "serif" : style && style.fontFamily === "monospace" ? "mono" : "sans";
    const name = String(fontName || "");
    return {
      x: e,
      baseline: f,
      width,
      fontSize,
      text: item.str,
      family,
      bold: /bold|black|heavy|semibold|demi/i.test(name),
      italic: /italic|oblique/i.test(name),
      rect: { x: e - 1, y: f - fontSize * 0.28, width: width + 2, height: fontSize * 1.28 },
    };
  }

  // style: the weight and slant read from the PDF font itself (PdfText), when known; otherwise the
  // run's font name decides.
  function standardFontName(run, style) {
    const bold = Boolean(style ? style.bold : run.bold);
    const italic = Boolean(style ? style.italic : run.italic);
    if (run.family === "serif") {
      return bold && italic ? "TimesRomanBoldItalic" : bold ? "TimesRomanBold" : italic ? "TimesRomanItalic" : "TimesRoman";
    }
    if (run.family === "mono") {
      return bold && italic ? "CourierBoldOblique" : bold ? "CourierBold" : italic ? "CourierOblique" : "Courier";
    }
    return bold && italic ? "HelveticaBoldOblique" : bold ? "HelveticaBold" : italic ? "HelveticaOblique" : "Helvetica";
  }

  function mergeRanges(ranges) {
    const spans = [];
    for (const span of ranges || []) {
      const start = Number(span.start) || 0;
      const end = Number(span.end) || 0;
      if (end > start) spans.push({ start, end });
    }
    spans.sort((a, b) => a.start - b.start || a.end - b.end);
    const merged = [];
    for (const span of spans) {
      const last = merged[merged.length - 1];
      if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
      else merged.push({ start: span.start, end: span.end });
    }
    return merged;
  }

  // The original text with each redacted span removed. Indices are into `original`.
  function textWithoutRanges(original, ranges) {
    const text = original || "";
    const spans = mergeRanges(ranges).filter((span) => span.start < text.length);
    let out = "";
    let cursor = 0;
    for (const span of spans) {
      out += text.slice(cursor, span.start);
      cursor = Math.min(text.length, span.end);
    }
    return out + text.slice(cursor);
  }

  // The ranges left after taking one span out of them. Pieces left holding only spaces are dropped.
  function subtractRange(original, ranges, cut) {
    const left = [];
    for (const span of mergeRanges(ranges)) {
      if (span.end <= cut.start || span.start >= cut.end) {
        left.push(span);
        continue;
      }
      if (span.start < cut.start) left.push({ start: span.start, end: cut.start });
      if (span.end > cut.end) left.push({ start: cut.end, end: span.end });
    }
    return left.filter((span) => (original || "").slice(span.start, span.end).trim());
  }

  // Groups a page's runs into lines, top to bottom, each line left to right.
  function readingLines(runs) {
    const sorted = [...runs].sort((a, b) => b.baseline - a.baseline || a.x - b.x);
    const lines = [];
    for (const run of sorted) {
      const line = lines[lines.length - 1];
      if (line && Math.abs(line.baseline - run.baseline) <= Math.min(line.size, run.fontSize) * 0.5) line.runs.push(run);
      else lines.push({ baseline: run.baseline, size: run.fontSize, runs: [run] });
    }
    for (const line of lines) line.runs.sort((a, b) => a.x - b.x);
    return lines;
  }

  // The letter boundary nearest x. edges holds x positions for each boundary of the text.
  function boundaryAt(edges, x) {
    let best = 0;
    for (let i = 1; i < edges.length; i += 1) if (Math.abs(edges[i] - x) < Math.abs(edges[best] - x)) best = i;
    return best;
  }

  function caretAt(lines, point, edgesOf) {
    let row = 0;
    let distance = Infinity;
    lines.forEach((line, index) => {
      const top = line.baseline + line.size;
      const bottom = line.baseline - line.size * 0.28;
      const away = point.y > top ? point.y - top : point.y < bottom ? bottom - point.y : 0;
      if (away < distance) {
        distance = away;
        row = index;
      }
    });
    const runs = lines[row].runs;
    for (let column = 0; column < runs.length; column += 1) {
      const edges = edgesOf(runs[column]);
      if (point.x <= edges[edges.length - 1]) return { row, column, index: boundaryAt(edges, point.x) };
    }
    const column = runs.length - 1;
    return { row, column, index: runs[column].text.length };
  }

  // Text between two points in reading order, as [{ run, start, end }].
  function selectBetween(runs, from, to, edgesOf) {
    const lines = readingLines(runs);
    if (!lines.length) return [];
    let a = caretAt(lines, from, edgesOf);
    let b = caretAt(lines, to, edgesOf);
    const order = (c) => [c.row, c.column, c.index];
    const [pa, pb] = [order(a), order(b)];
    const flip = pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2];
    if (flip > 0) [a, b] = [b, a];
    const parts = [];
    for (let row = a.row; row <= b.row; row += 1) {
      lines[row].runs.forEach((run, column) => {
        if (row === a.row && column < a.column) return;
        if (row === b.row && column > b.column) return;
        const start = row === a.row && column === a.column ? a.index : 0;
        const end = row === b.row && column === b.column ? b.index : run.text.length;
        if (end > start) parts.push({ run, start, end });
      });
    }
    return parts;
  }

  // Letters whose middle falls inside a rectangle, as [{ run, start, end }].
  function selectInside(runs, rect, edgesOf) {
    const parts = [];
    for (const line of readingLines(runs)) {
      for (const run of line.runs) {
        const middle = run.baseline + run.fontSize * 0.35;
        if (middle < rect.y || middle > rect.y + rect.height) continue;
        const edges = edgesOf(run);
        let start = -1;
        let end = -1;
        for (let i = 0; i < run.text.length; i += 1) {
          const center = (edges[i] + edges[i + 1]) / 2;
          if (center < rect.x || center > rect.x + rect.width) continue;
          if (start < 0) start = i;
          end = i + 1;
        }
        if (start >= 0) parts.push({ run, start, end });
      }
    }
    return parts;
  }

  async function letterEdges(bytes, pageIndex, runs) {
    if (!globalThis.PdfText) return new Map();
    const doc = await previewSource(bytes);
    const page = doc.getPages()[pageIndex];
    return page ? globalThis.PdfText.letterEdges(lib(), doc, page, runs) : new Map();
  }

  function changedTextEdits(textEdits) {
    return (textEdits || []).filter((edit) => (edit.text || "") !== (edit.original || "") || (edit.redactions && edit.redactions.length));
  }

  function hasChanges(originalBoxes, boxes, textEdits, images) {
    if (changedTextEdits(textEdits).length) return true;
    if (images && images.length) return true;
    const originalByKey = new Map(originalBoxes.map((box) => [boxKey(box), box]));
    const seen = new Set();
    for (const box of boxes) {
      const key = boxKey(box);
      seen.add(key);
      if (box.added) return true;
      const original = originalByKey.get(key);
      if (!original) return true;
      if ((original.text || "") !== (box.text || "") || (box.redactions && box.redactions.length)) return true;
      if (rectsDiffer(original, box)) return true;
    }
    for (const original of originalBoxes) {
      if (!seen.has(boxKey(original))) return true;
    }
    return false;
  }

  function loadError(error) {
    const message = String((error && error.message) || "");
    if ((error && error.name === "EncryptedPDFError") || /is encrypted/i.test(message)) {
      return editError("This PDF is password protected, so it can't be edited here.", "encrypted");
    }
    return editError("This file couldn't be read as a PDF.", "invalid");
  }

  function saveError(error) {
    const message = String((error && error.message) || "");
    if (/cannot encode|WinAnsi/i.test(message)) {
      return editError(
        "That text uses characters the standard PDF font can't draw. Use Latin letters, numbers, and common punctuation.",
        "font",
      );
    }
    if (/max(?:imum)? length|ExceededMaxLength/i.test(message)) {
      return editError("One text box is over its character limit.", "length");
    }
    if (/comb/i.test(message)) {
      return editError("One text box expects one character in each space.", "comb");
    }
    const failed = editError("The PDF could not be saved.", "save");
    failed.cause = error;
    return failed;
  }

  function loadSummary({ fileName, pageCount, boxCount, hasSignature, skipped }) {
    const pages = pageCount === 1 ? "1 page" : `${pageCount} pages`;
    let message =
      boxCount === 0
        ? `${fileName} is ready. Click any text to change it, select text and choose Redact to black it out, or add an image.`
        : `${fileName} is ready. ${boxCount === 1 ? "1 text box" : `${boxCount} text boxes`} across ${pages}.`;
    if (skipped > 0) message += " Password fields and file fields were left unchanged.";
    if (hasSignature) {
      message +=
        " This PDF has a digital signature. Saving changes the file, and the signature will no longer verify.";
    }
    return message;
  }

  function isTextField(pdfLib, field) {
    return typeof pdfLib.PDFTextField === "function" && field instanceof pdfLib.PDFTextField;
  }

  function isSignature(pdfLib, field) {
    return typeof pdfLib.PDFSignature === "function" && field instanceof pdfLib.PDFSignature;
  }

  function pageIndexOf(doc, form, widget) {
    const pages = doc.getPages();
    const ref = typeof widget.P === "function" ? widget.P() : undefined;
    if (ref) {
      const index = pages.findIndex((page) => page.ref === ref);
      if (index >= 0) return index;
    }
    if (typeof form.findWidgetPage === "function") {
      try {
        const page = form.findWidgetPage(widget);
        const index = pages.findIndex((item) => item.ref === page.ref);
        if (index >= 0) return index;
      } catch {
        return 0;
      }
    }
    return 0;
  }

  async function readPdf(bytes) {
    const pdfLib = lib();
    let doc;
    try {
      doc = await pdfLib.PDFDocument.load(bytes, { updateMetadata: false });
    } catch (error) {
      throw loadError(error);
    }

    let pages;
    try {
      pages = doc.getPages();
    } catch {
      throw editError("This file couldn't be read as a PDF.", "invalid");
    }
    if (!pages.length) throw editError("This PDF has no pages.", "invalid");

    let form;
    try {
      form = doc.getForm();
    } catch {
      throw editError("This file couldn't be read as a PDF.", "invalid");
    }
    const boxes = [];
    let hasSignature = false;
    let skipped = 0;

    for (const field of form.getFields()) {
      if (isSignature(pdfLib, field)) {
        hasSignature = true;
        continue;
      }
      if (!isTextField(pdfLib, field)) continue;
      if (field.isPassword() || field.isFileSelector()) {
        skipped += 1;
        continue;
      }

      let text = "";
      try {
        text = field.getText() || "";
      } catch {
        skipped += 1;
        continue;
      }

      const name = field.getName();
      let widgets = [];
      try {
        widgets = field.acroField.getWidgets();
      } catch {
        skipped += 1;
        continue;
      }

      widgets.forEach((widget, widgetIndex) => {
        const rect = normalizeRect(widget.getRectangle());
        if (rect.width < 1 || rect.height < 1) return;
        const appearance = widget.getDefaultAppearance() || field.acroField.getDefaultAppearance() || "";
        boxes.push({
          key: `${name}#${widgetIndex}`,
          name,
          widgetIndex,
          pageIndex: pageIndexOf(doc, form, widget),
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          text,
          multiline: Boolean(field.isMultiline()),
          maxLength: field.getMaxLength() ?? null,
          fontSize: fontSizeFromAppearance(appearance),
          added: false,
        });
      });
    }

    return {
      pageCount: pages.length,
      pageSizes: pages.map((page) => ({ width: page.getWidth(), height: page.getHeight() })),
      boxes,
      hasSignature,
      skipped,
    };
  }

  // Groups changed page text by page and rewrites each page's content stream. Returns the edits
  // whose new text still has to be drawn: "removed" ones in a standard font over the cleared spot,
  // "missing" ones over a cover because the original couldn't be found in the page's content.
  function rewritePageText(pdfLib, doc, pages, textEdits, options) {
    const results = new Map();
    const colors = new Map();
    const borrowed = new Set();
    const standardLetters = new Set();
    const libraryLetters = new Set();
    const librarySimilar = new Set();
    const libraryFamilies = new Map();
    const restricted = new Set();
    const styles = new Map();
    const redactions = new Map();
    const byPage = new Map();
    // A letter no font of the run's typeface has is drawn in the closest standard font.
    const pageOptions = { ...options, standardFontName };
    for (const edit of changedTextEdits(textEdits)) {
      if (!pages[edit.pageIndex]) throw editError("That text is on a page this PDF doesn't have.", "range");
      if (!byPage.has(edit.pageIndex)) byPage.set(edit.pageIndex, []);
      byPage.get(edit.pageIndex).push(edit);
    }
    for (const [index, edits] of byPage) {
      let outcome;
      try {
        outcome = globalThis.PdfText
          ? globalThis.PdfText.editPage(pdfLib, doc, pages[index], edits, pageOptions)
          : { results: new Map(edits.map((edit) => [edit, "missing"])) };
      } catch {
        outcome = { results: new Map(edits.map((edit) => [edit, "missing"])) };
      }
      for (const [edit, result] of outcome.results) results.set(edit, result);
      if (outcome.colors) for (const [edit, color] of outcome.colors) colors.set(edit, color);
      if (outcome.styles) for (const [edit, style] of outcome.styles) styles.set(edit, style);
      if (outcome.borrowed) for (const edit of outcome.borrowed) borrowed.add(edit);
      if (outcome.standardLetters) for (const edit of outcome.standardLetters) standardLetters.add(edit);
      if (outcome.libraryLetters) for (const edit of outcome.libraryLetters) libraryLetters.add(edit);
      if (outcome.librarySimilar) for (const edit of outcome.librarySimilar) librarySimilar.add(edit);
      if (outcome.libraryFamilies) for (const [edit, names] of outcome.libraryFamilies) libraryFamilies.set(edit, names);
      if (outcome.restricted) for (const edit of outcome.restricted) restricted.add(edit);
      if (outcome.redactions) for (const [edit, rects] of outcome.redactions) redactions.set(edit, rects);
    }
    results.colors = colors;
    results.styles = styles;
    results.borrowed = borrowed;
    results.standardLetters = standardLetters;
    results.libraryLetters = libraryLetters;
    results.librarySimilar = librarySimilar;
    results.libraryFamilies = libraryFamilies;
    results.restricted = restricted;
    results.redactions = redactions;
    return results;
  }

  // Black boxes over redacted page text, drawn after the letters themselves are gone.
  function drawRedactions(pdfLib, pages, results) {
    if (!results || !results.redactions) return;
    for (const [edit, rects] of results.redactions) {
      const page = pages[edit.pageIndex];
      if (!page) continue;
      for (const rect of rects || []) {
        if (!(rect.width > 0) || !(rect.height > 0)) continue;
        page.drawRectangle({
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          color: pdfLib.rgb(0, 0, 0),
          borderWidth: 0,
        });
      }
    }
  }

  // Letters no font in the PDF has can come from the site's free font library (font-library.js).
  // The page rewriter is synchronous and the fonts have to be downloaded, so a dry run first
  // records which letters each PDF font is missing, those fonts are fetched, and the returned
  // options let the real run use them. Without the library, or offline, the options are unchanged
  // and those letters use a standard font as before.
  async function withLibrary(pdfLib, doc, pages, textEdits, options) {
    const FontLibrary = globalThis.FontLibrary;
    const library = FontLibrary && FontLibrary.current();
    if (!library) return options;
    const collector = FontLibrary.collector();
    try {
      rewritePageText(pdfLib, doc, pages, textEdits, { ...options, dryRun: true, library: collector });
    } catch {
      return options;
    }
    if (!collector.size) return options;
    try {
      return { ...options, library: await library.prepare(collector.wants) };
    } catch {
      return options;
    }
  }

  // Text edits whose original was removed but whose letters the original font lacks ("removed")
  // are drawn in the closest standard font, in the colour read from the PDF. Throws when a
  // standard font can't draw the text either.
  async function drawInStandardFonts(pdfLib, doc, pages, textEdits, results) {
    const fonts = new Map();
    for (const edit of changedTextEdits(textEdits)) {
      if (results.get(edit) !== "removed") continue;
      const fontName = standardFontName(edit, results.styles && results.styles.get(edit));
      if (!fonts.has(fontName)) fonts.set(fontName, await doc.embedFont(pdfLib.StandardFonts[fontName]));
      // The colour read from the PDF itself comes first; the colour sampled from the screen is a fallback.
      const fg = results.colors.get(edit) || edit.color || [0, 0, 0];
      const text = (edit.text || "").replace(/[\r\n]+/g, " ");
      if (text) {
        pages[edit.pageIndex].drawText(text, {
          x: edit.x,
          y: edit.baseline,
          size: edit.fontSize,
          font: fonts.get(fontName),
          color: pdfLib.rgb(fg[0], fg[1], fg[2]),
        });
      }
    }
  }

  // The page as it will be saved, for showing text edits while they are typed: a one-page PDF
  // holding a copy of the page with the edits written by the same code that saves them. Edits
  // that can't be saved are left out; `applied` holds the ones that are drawn.
  async function previewPage(bytes, pageIndex, edits) {
    const pdfLib = lib();
    const source = await previewSource(bytes);
    const doc = await pdfLib.PDFDocument.create({ updateMetadata: false });
    const [page] = await doc.copyPages(source, source.getPageIndices().filter((index) => index === pageIndex));
    doc.addPage(page);
    const pages = doc.getPages();
    const local = new Map(edits.map((edit) => [{ ...edit, pageIndex: 0 }, edit]));
    const results = rewritePageText(pdfLib, doc, pages, [...local.keys()], await withLibrary(pdfLib, doc, pages, [...local.keys()]));
    const applied = new Set();
    for (const [copy, edit] of local) {
      const unchanged = (copy.text || "") === (copy.original || "") && !(copy.redactions && copy.redactions.length);
      const result = unchanged ? "replaced" : results.get(copy) || "missing";
      if (result === "missing") continue;
      if (result === "removed") {
        try {
          pdfLib.StandardFontEmbedder.for(pdfLib.StandardFonts[standardFontName(copy, results.styles.get(copy))]).encodeText(copy.text || "");
        } catch {
          // No font can draw it: the original is put back by leaving the edit out of the copy.
          results.set(copy, "missing");
          continue;
        }
      }
      applied.add(edit);
    }
    if ([...local.keys()].some((copy) => results.get(copy) === "missing" && ((copy.text || "") !== (copy.original || "") || (copy.redactions && copy.redactions.length)))) {
      // Rewriting is per page, so a page with an edit that can't be drawn is rewritten without it.
      return previewPage(bytes, pageIndex, edits.filter((edit) => applied.has(edit)));
    }
    await drawInStandardFonts(pdfLib, doc, pages, [...local.keys()], results);
    drawRedactions(pdfLib, pages, results);
    dropUnreachable(pdfLib, doc);
    const saved = await doc.save();
    const edges = new Map();
    const typed = [...local].filter(([copy, edit]) => applied.has(edit) && copy.text && !(copy.redactions && copy.redactions.length));
    if (typed.length && globalThis.PdfText) {
      try {
        const reread = await pdfLib.PDFDocument.load(saved.slice(0), { updateMetadata: false });
        const found = globalThis.PdfText.letterEdges(pdfLib, reread, reread.getPages()[0], typed.map(([copy]) => copy), { open: true });
        for (const [copy, edit] of typed) if (found.has(copy)) edges.set(edit, found.get(copy));
      } catch {
        /* Without positions the input keeps its own caret. */
      }
    }
    return { bytes: saved, applied, edges };
  }

  // When a PDF is opened, its fonts are read once: for each font whose letters can run out (a
  // subset of a font, or one that doesn't allow new text), the closest free font is chosen, by
  // name, widths, weight, and outline shape, and its Latin file downloaded in the background. Edits
  // then find it ready and draw straight away. Pages are read one at a time, yielding between them.
  async function prepareFonts(bytes) {
    const FontLibrary = globalThis.FontLibrary;
    const library = FontLibrary && FontLibrary.current();
    if (!library || !library.warm || !globalThis.PdfText) return 0;
    const pdfLib = lib();
    const doc = await previewSource(bytes);
    const keys = new Set();
    const warming = [];
    for (const page of doc.getPages()) {
      let infos = [];
      try {
        infos = globalThis.PdfText.pageFontInfos(pdfLib, doc, page);
      } catch {
        infos = [];
      }
      for (const info of infos) {
        if (keys.has(info.key)) continue;
        keys.add(info.key);
        warming.push(library.warm(info).catch(() => null));
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await Promise.all(warming);
    return keys.size;
  }

  // Cached read-only copy of the open PDF, for checking and drawing edits while they are typed.
  let previewCache = { bytes: null, doc: null };
  function previewSource(bytes) {
    if (previewCache.bytes !== bytes) {
      previewCache = { bytes, doc: lib().PDFDocument.load(bytes.slice(0), { updateMetadata: false }) };
    }
    return previewCache.doc;
  }

  // Says how an edit will be saved: "replaced" (in the original font), "removed" (some letters are
  // not in the original font, so a standard font is used), "redacted" (the letters are deleted and
  // covered with a black box), or "missing".
  async function previewTextEdit(bytes, edit) {
    return (await previewTextEdits(bytes, [edit])).get(edit) || "missing";
  }

  // The same check for many edits at once (find and replace): one dry run per page. Returns a Map
  // from each edit to "replaced" (keeps its original font and look), "borrowed" (some letters from
  // the same typeface elsewhere in the PDF), "library" (some letters from a free copy of the same
  // family), "similar" (some letters from a free font matched to it), "protected" (the PDF's font
  // doesn't allow new text, so the new letters come from a free font), "mixed" (some letters in a
  // standard font), "removed" (needs a standard font), "redacted" (letters deleted and covered),
  // "missing" (can't be removed from the file), or "unsupported" (no font can draw it).
  async function previewTextEdits(bytes, edits) {
    const pdfLib = lib();
    const modes = new Map();
    let results;
    try {
      const doc = await previewSource(bytes);
      const options = await withLibrary(pdfLib, doc, doc.getPages(), edits, { dryRun: true });
      results = rewritePageText(pdfLib, doc, doc.getPages(), edits, { ...options, dryRun: true });
    } catch {
      for (const edit of edits) modes.set(edit, "missing");
      return modes;
    }
    for (const edit of edits) {
      const unchanged = (edit.text || "") === (edit.original || "") && !(edit.redactions && edit.redactions.length);
      let result = unchanged ? "replaced" : results.get(edit) || "missing";
      if (result === "redacted") {
        modes.set(edit, "redacted");
        continue;
      }
      if (result === "replaced" && results.standardLetters.has(edit)) result = "mixed";
      else if (result === "replaced" && results.restricted.has(edit)) result = "protected";
      else if (result === "replaced" && results.librarySimilar.has(edit)) result = "similar";
      else if (result === "replaced" && results.libraryLetters.has(edit)) result = "library";
      else if (result === "replaced" && results.borrowed.has(edit)) result = "borrowed";
      if (result === "removed" || result === "missing") {
        try {
          pdfLib.StandardFontEmbedder.for(pdfLib.StandardFonts[standardFontName(edit, results.styles.get(edit))]).encodeText(edit.text || "");
        } catch {
          result = "unsupported";
        }
      }
      modes.set(edit, result);
    }
    return modes;
  }

  // ---- Leaving no trace of replaced text ---------------------------------------------------
  // A rewritten page gets new streams, but the old ones would stay in the file, unreferenced but
  // readable. The same wording can also sit in metadata, bookmarks, comments, alt text, and field
  // defaults. Before saving, every changed phrase is rewritten wherever it is stored as text, and
  // every object the document no longer uses is deleted.

  const WORD_CHAR = /[\p{L}\p{N}_]/u;

  // The changed part of an edit, widened to whole words: "Dear John Smith," -> "Dear Jane Doe,"
  // gives "John Smith" -> "Jane Doe". Changes of fewer than 3 letters or digits are not used, so a
  // one-digit edit can't rewrite unrelated text elsewhere in the file.
  function changedPhrase(before, after) {
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
    let end = 0;
    while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end += 1;
    while (start > 0 && WORD_CHAR.test(before[start - 1])) start -= 1;
    while (end > 0 && WORD_CHAR.test(before[before.length - end])) end -= 1;
    const from = before.slice(start, before.length - end).trim();
    const to = after.slice(start, after.length - end).trim();
    return from.replace(/[^\p{L}\p{N}]/gu, "").length >= 3 ? { from, to } : null;
  }

  function changePairs(originalBoxes, boxes, textEdits, extraPairs) {
    const pairs = [];
    const add = (from, to, matchCase = true) => {
      if (!from || from === to) return;
      if (pairs.some((pair) => pair.from === from && pair.matchCase === matchCase)) return;
      pairs.push({ from, to: to || "", matchCase });
    };
    const addEdit = (before, after) => {
      add(before, after);
      const phrase = changedPhrase(before, after);
      if (phrase) add(phrase.from, phrase.to);
    };
    for (const edit of changedTextEdits(textEdits)) addEdit(edit.original || "", edit.text || "");
    const now = new Map(boxes.filter((box) => !box.added).map((box) => [box.name, box.text || ""]));
    for (const box of originalBoxes) {
      if (box.added || !box.text) continue;
      const after = now.has(box.name) ? now.get(box.name) : "";
      if (after !== box.text) addEdit(box.text, after);
    }
    for (const pair of extraPairs || []) add(pair.from, pair.to, pair.matchCase !== false);
    // Longest first, so a whole run is replaced before the phrase inside it.
    return pairs.sort((a, b) => b.from.length - a.from.length);
  }

  function scrubberFor(pairs) {
    const rules = pairs.map(({ from, to, matchCase }) => {
      const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, (char) => `\\${char}`);
      const before = WORD_CHAR.test(from[0]) ? "(?<![\\p{L}\\p{N}_])" : "";
      const after = WORD_CHAR.test(from[from.length - 1]) ? "(?![\\p{L}\\p{N}_])" : "";
      return { pattern: new RegExp(before + escaped + after, matchCase ? "gu" : "giu"), to };
    });
    return (text) => rules.reduce((value, rule) => value.replace(rule.pattern, () => rule.to), text);
  }

  // Calls visit(container, key, value) for every object reachable from the document's trailer.
  function walkReachable(pdfLib, doc, visit) {
    const context = doc.context;
    const seen = new Set();
    const queue = [];
    const enqueue = (value) => {
      if (value instanceof pdfLib.PDFRef) {
        const tag = value.toString();
        if (seen.has(tag)) return;
        seen.add(tag);
        const target = context.lookup(value);
        if (target) queue.push(target);
      } else if (value) {
        queue.push(value);
      }
    };
    for (const key of ["Root", "Info", "Encrypt"]) enqueue(context.trailerInfo[key]);
    while (queue.length) {
      const object = queue.pop();
      const dict = object instanceof pdfLib.PDFDict ? object : object && object.dict instanceof pdfLib.PDFDict ? object.dict : null;
      if (dict) {
        for (const [key, value] of dict.entries()) {
          if (visit) visit(dict, key, value);
          enqueue(value);
        }
      } else if (object instanceof pdfLib.PDFArray) {
        object.asArray().forEach((value, index) => {
          if (visit) visit(object, index, value);
          enqueue(value);
        });
      }
    }
    return seen;
  }

  function scrubStrings(pdfLib, doc, scrub) {
    walkReachable(pdfLib, doc, (container, key, value) => {
      if (!(value instanceof pdfLib.PDFString || value instanceof pdfLib.PDFHexString)) return;
      let text;
      try {
        text = value.decodeText();
      } catch {
        return;
      }
      const next = scrub(text);
      if (next !== text) container.set(key, pdfLib.PDFHexString.fromText(next));
    });
  }

  // XMP metadata repeats the title and subject as XML. If it mentions a changed phrase, it is
  // dropped rather than edited; the document info keeps the (rewritten) title and author.
  function scrubXmp(pdfLib, doc, scrub) {
    const key = pdfLib.PDFName.of("Metadata");
    const stream = doc.catalog.lookup(key);
    if (!stream) return;
    let text = "";
    try {
      const raw = stream instanceof pdfLib.PDFRawStream ? pdfLib.decodePDFRawStream(stream).decode() : stream.getContents();
      text = new TextDecoder().decode(raw);
    } catch {
      return;
    }
    if (scrub(text) !== text) doc.catalog.delete(key);
  }

  function dropUnreachable(pdfLib, doc) {
    const reachable = walkReachable(pdfLib, doc);
    for (const [ref] of doc.context.enumerateIndirectObjects()) {
      if (!reachable.has(ref.toString())) doc.context.delete(ref);
    }
  }

  // Text-box redaction. The appearance is drawn from the text as it was when the redaction was
  // made, so the black box lands on those letters; then those letters are removed from the
  // appearance and from the field value. Every widget of the field is rewritten, because they
  // share one value. A failure throws: saving would leave the words in the appearance.
  async function redactFields(pdfLib, doc, form, originalBoxes, boxes) {
    const groups = new Map();
    for (const box of boxes) {
      if (!box.redactions || !box.redactions.length) continue;
      if (!groups.has(box.name)) {
        const original = originalBoxes.find((item) => item.name === box.name);
        groups.set(box.name, {
          source: box.sourceText ?? (original ? original.text || "" : box.text || ""),
          cleaned: box.text || "",
          ranges: [],
        });
      }
      groups.get(box.name).ranges.push(...box.redactions);
    }
    if (!groups.size) return;
    for (const [name, group] of groups) {
      let field;
      try {
        field = form.getTextField(name);
      } catch {
        throw editError("That text box couldn't be redacted.", "trace");
      }
      if (field.isReadOnly()) field.disableReadOnly();
      field.setText(group.source);
      group.field = field;
    }
    form.updateFieldAppearances();
    for (const [name, group] of groups) {
      const ranges = mergeRanges(group.ranges);
      const widgets = group.field.acroField.getWidgets();
      if (!widgets.length) throw editError("That text box couldn't be redacted.", "trace");
      for (const widget of widgets) {
        if (!globalThis.PdfText || !globalThis.PdfText.redactFieldAppearance(pdfLib, doc, widget, group.source, ranges)) {
          throw editError("That text couldn't be redacted: the original words couldn't be removed from the file.", "trace");
        }
      }
      const value = pdfLib.PDFHexString.fromText(group.cleaned);
      group.field.acroField.dict.set(pdfLib.PDFName.of("V"), value);
      if (group.field.acroField.dict.has(pdfLib.PDFName.of("DV"))) {
        group.field.acroField.dict.set(pdfLib.PDFName.of("DV"), value);
      }
      group.field.acroField.dict.delete(pdfLib.PDFName.of("RV"));
    }
  }

  // images: [{ pageIndex, x, y, width, height, png }] in PDF user space; png is PNG bytes, with
  // transparency kept, so a signature with its background removed lands on the page as ink only.
  // extraPairs: [{ from, to, matchCase }] from find and replace, scrubbed like the edits' own text.
  async function applyEdits(bytes, originalBoxes, boxes, textEdits, report, images, extraPairs) {
    if (!hasChanges(originalBoxes, boxes, textEdits, images)) return bytes.slice();

    const pdfLib = lib();
    let doc;
    try {
      doc = await pdfLib.PDFDocument.load(bytes, { updateMetadata: false });
    } catch (error) {
      throw loadError(error);
    }

    try {
      const form = doc.getForm();
      const pages = doc.getPages();
      const originalNames = new Set(originalBoxes.filter((box) => !box.added).map((box) => box.name));
      const currentExisting = boxes.filter((box) => !box.added);
      const currentNames = new Set(currentExisting.map((box) => box.name));

      for (const name of originalNames) {
        if (currentNames.has(name)) continue;
        form.removeField(form.getTextField(name));
      }

      for (const name of currentNames) {
        const field = form.getTextField(name);
        const current = currentExisting.filter((box) => box.name === name);
        const original = originalBoxes.filter((box) => box.name === name);
        const nextText = current[0] ? current[0].text || "" : "";
        const previousText = original[0] ? original[0].text || "" : "";
        if (nextText !== previousText) {
          if (field.isReadOnly()) field.disableReadOnly();
          const maxLength = field.getMaxLength();
          const text = maxLength !== undefined && nextText.length > maxLength ? nextText.slice(0, maxLength) : nextText;
          field.setText(text);
          // A field's default value (used by "reset form") would keep the old text otherwise.
          if (field.acroField.dict.has(pdfLib.PDFName.of("DV"))) {
            field.acroField.dict.set(pdfLib.PDFName.of("DV"), pdfLib.PDFHexString.fromText(text));
          }
        }

        const widgets = field.acroField.getWidgets();
        let geometryChanged = false;
        for (const box of current) {
          const widget = widgets[box.widgetIndex];
          if (!widget) continue;
          if (!rectsDiffer(normalizeRect(widget.getRectangle()), box)) continue;
          widget.setRectangle({
            x: box.x,
            y: box.y,
            width: Math.max(8, box.width),
            height: Math.max(8, box.height),
          });
          geometryChanged = true;
        }
        if (geometryChanged && nextText === previousText) field.markAsDirty();
      }

      for (const box of boxes) {
        if (!box.added) continue;
        const page = pages[box.pageIndex];
        if (!page) throw editError("That text box is on a page this PDF doesn't have.", "range");
        const field = form.createTextField(box.name);
        const text = box.text || "";
        if (text) field.setText(text);
        if (box.multiline || box.height >= 36) field.enableMultiline();
        field.addToPage(page, {
          x: box.x,
          y: box.y,
          width: Math.max(8, box.width),
          height: Math.max(8, box.height),
          borderWidth: 0,
        });
        const size = box.fontSize && box.fontSize > 0 ? box.fontSize : 12;
        try {
          field.setFontSize(size);
        } catch {
          /* The box still draws with the default size. */
        }
      }

      // Page text: the original glyphs are deleted from the stream that holds them and the new
      // text is written in their place in the original font. Letters the original font doesn't
      // have are drawn in the closest standard font instead. Text that can't be deleted is refused:
      // covering it would leave the original in the file.
      const pairs = changePairs(originalBoxes, boxes, textEdits, extraPairs);
      const scrub = pairs.length ? scrubberFor(pairs) : null;
      const results = rewritePageText(pdfLib, doc, pages, textEdits, await withLibrary(pdfLib, doc, pages, textEdits, scrub ? { scrub } : undefined));
      const stuck = changedTextEdits(textEdits).filter((edit) => (results.get(edit) || "missing") === "missing");
      if (stuck.length) {
        throw editError(
          `${stuck.length === 1 ? "One text change" : `${stuck.length} text changes`} can't be saved: the original text couldn't be removed from the file. Revert ${stuck.length === 1 ? "it" : "them"} and download again.`,
          "trace",
        );
      }
      if (report) {
        report.replaced = 0;
        report.standardFont = 0;
        report.borrowed = [...results.borrowed].filter((edit) => !results.standardLetters.has(edit) && !results.libraryLetters.has(edit)).length;
        report.standardLetters = results.standardLetters.size;
        report.libraryLetters = [...results.libraryLetters].filter((edit) => !results.standardLetters.has(edit)).length;
        report.restricted = results.restricted.size;
        report.libraryFamilies = [...new Set([...results.libraryFamilies.values()].flatMap((names) => [...names]))];
        report.redacted = 0;
        for (const edit of changedTextEdits(textEdits)) {
          const result = results.get(edit);
          if (result === "redacted") report.redacted += 1;
          else report[result === "replaced" ? "replaced" : "standardFont"] += 1;
        }
      }
      await drawInStandardFonts(pdfLib, doc, pages, textEdits, results);

      for (const image of images || []) {
        const page = pages[image.pageIndex];
        if (!page) throw editError("That image is on a page this PDF doesn't have.", "range");
        let embedded;
        try {
          embedded = await doc.embedPng(image.png);
        } catch {
          throw editError("One of the images couldn't be added. Try a PNG or JPEG file.", "image");
        }
        page.drawImage(embedded, { x: image.x, y: image.y, width: image.width, height: image.height });
      }
      drawRedactions(pdfLib, pages, results);

      if (scrub) {
        for (const page of pages) {
          if (globalThis.PdfText) globalThis.PdfText.scrubPage(pdfLib, doc, page, scrub);
        }
        scrubStrings(pdfLib, doc, scrub);
        scrubXmp(pdfLib, doc, scrub);
      }
      // Finish everything that adds objects (field appearances, fonts, images), then delete every
      // object the document no longer uses, such as the streams that held the old text.
      form.updateFieldAppearances();
      await redactFields(pdfLib, doc, form, originalBoxes, boxes);
      await doc.flush();
      dropUnreachable(pdfLib, doc);
      return await doc.save({ updateFieldAppearances: false });
    } catch (error) {
      if (error && error.code) throw error;
      throw saveError(error);
    }
  }

  globalThis.PdfEdit = {
    MAX_PDF_BYTES,
    checkFileSize,
    hasPdfHeader,
    downloadName,
    nextBoxName,
    defaultNewBox,
    clampRect,
    fontSizeFromAppearance,
    rectsDiffer,
    hasChanges,
    textRunFromItem,
    standardFontName,
    changedTextEdits,
    mergeRanges,
    textWithoutRanges,
    subtractRange,
    boundaryAt,
    selectBetween,
    selectInside,
    letterEdges,
    previewTextEdit,
    previewTextEdits,
    prepareFonts,
    previewPage,
    changePairs,
    scrubberFor,
    loadSummary,
    readPdf,
    applyEdits,
  };
})();
