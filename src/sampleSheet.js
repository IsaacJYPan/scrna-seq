// Fill the multi-condition sample design from a pasted sample sheet, so a study
// with dozens of files does not need every condition and donor typed by hand.
// One line per file: file or sample name, condition, donor (optional), batch
// (optional), separated by tabs or commas. A header line is optional.

const HEADER_WORDS = new Set(['file', 'filename', 'sample', 'sample_name', 'sample name', 'sample_id', 'condition']);

function key(value) {
  return String(value ?? '').trim().replace(/\.h5$/i, '').toLocaleLowerCase('en-US');
}

function splitLine(line) {
  const separator = line.includes('\t') ? '\t' : ',';
  return line.split(separator).map(cell => cell.trim().replace(/^"(.*)"$/, '$1').trim());
}

export function parseSampleSheet(text) {
  const lines = String(text ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const entries = [];
  lines.forEach((line, index) => {
    const cells = splitLine(line);
    if (index === 0 && HEADER_WORDS.has(cells[0]?.toLocaleLowerCase('en-US'))) return;
    entries.push({ line, name: cells[0] || '', conditionName: cells[1] || '', donorCode: cells[2] || '', batch: cells[3] || '' });
  });
  return entries;
}

// Match each entry to a selected file by its file name (with or without .h5)
// or its current sample name. Entries without a condition are reported, not
// applied, so a half-filled sheet never silently clears a condition.
export function applySampleSheet(text, rows = [], datasets = []) {
  const entries = parseSampleSheet(text);
  const filename = row => datasets.find(dataset => dataset.id === row.datasetId)?.originalFilename || '';
  const updates = new Map();
  const unmatched = [];
  const missingCondition = [];
  for (const entry of entries) {
    const target = rows.find(row => key(filename(row)) === key(entry.name) || key(row.sampleName) === key(entry.name));
    if (!target) { unmatched.push(entry.name || entry.line); continue; }
    if (!entry.conditionName) { missingCondition.push(entry.name); continue; }
    updates.set(target.datasetId, entry);
  }
  const nextRows = rows.map(row => {
    const entry = updates.get(row.datasetId);
    return entry ? { ...row, conditionName: entry.conditionName, donorCode: entry.donorCode, batch: entry.batch } : row;
  });
  const notCovered = rows.filter(row => !updates.has(row.datasetId)).map(row => row.sampleName || filename(row));
  return { rows: nextRows, filled: updates.size, unmatched, missingCondition, notCovered };
}

// A sheet a researcher can edit in a spreadsheet and paste back.
export function sampleSheetTemplate(rows = [], datasets = []) {
  const filename = row => datasets.find(dataset => dataset.id === row.datasetId)?.originalFilename || row.sampleName;
  return ['file\tcondition\tdonor\tbatch',
    ...rows.map(row => [filename(row), row.conditionName, row.donorCode, row.batch].map(value => value || '').join('\t'))].join('\n');
}
