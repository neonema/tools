// Shared by the JSON toolkit and the standalone JSON to CSV converter.
function jsonRowsToCsv(value) {
  const rows = Array.isArray(value) ? value : [value];
  const isRecord = (item) => item !== null && typeof item === "object" && !Array.isArray(item);
  const keys = new Set();
  for (const row of rows) {
    if (isRecord(row)) {
      for (const key of Object.keys(row)) keys.add(key);
    } else {
      keys.add("value");
    }
  }
  if (!keys.size) return "";
  // A small sparse array can expand into a huge rectangular table.
  if (rows.length * keys.size > 1_000_000) {
    throw new Error("The CSV would exceed one million cells. Convert fewer rows or columns at a time.");
  }

  function cell(item) {
    const text = item === null || item === undefined ? "" :
      typeof item === "object" ? JSON.stringify(item) : String(item);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  const headers = [...keys];
  const lines = [headers.map(cell).join(",")];
  for (const item of rows) {
    const row = isRecord(item) ? item : { value: item };
    lines.push(headers.map((key) => Object.hasOwn(row, key) ? cell(row[key]) : "").join(","));
  }
  return lines.join("\n");
}
