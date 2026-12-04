'use strict';

// Static check of agent-written R before it runs.
//
// It catches mistakes early, with a line number, but it is not the security
// boundary: R can build paths at run time (paste0, eval(parse()), do.call,
// packages that write caches), so no static check can prove where a script
// writes. The boundary is the kernel: the script runs with writes allowed only
// beneath its output folder (r-backend/confine.py on runners and HPC, a
// read-only container on the server).
//
// Errors (the run is refused):
//   - a write call whose target is a literal path outside the output folder
//     (absolute, home-relative, or climbing with "..");
//   - shell commands (system, system2, shell, pipe), whose effects cannot be
//     checked at all.
// Warnings (the run goes ahead): write calls whose target is computed; they
// can only write inside the output folder.

const WRITE_FUNCTIONS = new Map(Object.entries({
  writeLines: ['con'], write: ['file'], 'write.csv': ['file'], 'write.csv2': ['file'], 'write.table': ['file'],
  write_csv: ['file'], write_tsv: ['file'], write_delim: ['file'], fwrite: ['file'], saveRDS: ['file'],
  save: ['file'], 'save.image': ['file'], writeRDS: ['file'], cat: ['file'], sink: ['file'], dput: ['file'],
  dump: ['file'], png: ['filename'], pdf: ['file'], svg: ['filename'], jpeg: ['filename'], tiff: ['filename'],
  bmp: ['filename'], ggsave: ['filename'], 'file.create': [], 'dir.create': ['path'], 'file.copy': ['to'],
  'file.rename': ['to'], 'file.append': ['file1'], unlink: ['x'], 'file.remove': [], 'file.symlink': ['to'],
  'file.link': ['to'], 'download.file': ['destfile'], write_json: ['path'], 'writeBin': ['con'], 'writeChar': ['con'],
  'Sys.chmod': ['paths'], 'Sys.setFileTime': ['path'], 'saveWidget': ['file'], 'write_xlsx': ['path'],
}));
// Arguments that name the target when given by position (0-based).
const POSITION = { 'file.copy': 1, 'file.rename': 1, 'file.symlink': 1, 'file.link': 1, 'download.file': 1,
  writeLines: 1, write: 1, 'write.csv': 1, 'write.csv2': 1, 'write.table': 1, write_csv: 1, write_tsv: 1, write_delim: 1,
  fwrite: 1, saveRDS: 1, dput: 1, writeBin: 1, writeChar: 1, write_json: 1, ggsave: 0, saveWidget: 1, write_xlsx: 1,
  dump: 1 };
const SHELL = new Set(['system', 'system2', 'shell', 'pipe']);
const SAFE_HELPERS = new Set(['write_table', 'save_figure', 'save_workspace']);

// Blank out comments and string contents (keeping their positions) so the
// scan sees only code, and remember each string literal by its start offset.
function scan(source) {
  const code = source.split('');
  const strings = new Map();
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '#') {
      while (i < source.length && source[i] !== '\n') code[i++] = ' ';
    } else if (ch === '"' || ch === "'" || ch === '`') {
      const start = i;
      let value = '';
      i += 1;
      while (i < source.length && source[i] !== ch) {
        if (source[i] === '\\' && i + 1 < source.length) { value += source[i + 1]; code[i] = ' '; code[i + 1] = ' '; i += 2; continue; }
        value += source[i];
        if (source[i] !== '\n') code[i] = ' ';
        i += 1;
      }
      if (ch !== '`') strings.set(start, value);
      i += 1;
    } else {
      i += 1;
    }
  }
  return { code: code.join(''), strings };
}

// Split the argument list that starts after an opening parenthesis.
function callArguments(code, open) {
  const args = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open + 1; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) { args.push([start, i]); return args; }
      depth -= 1;
    } else if (ch === ',' && depth === 0) { args.push([start, i]); start = i + 1; }
  }
  return args;
}

function outsideOutput(path) {
  const value = String(path).trim().replace(/\\/g, '/');
  return value.startsWith('/') || value.startsWith('~') || /^[A-Za-z]:\//.test(value)
    || value.split('/').includes('..');
}

function lineOf(source, offset) {
  let line = 1;
  for (let i = 0; i < offset; i += 1) if (source[i] === '\n') line += 1;
  return line;
}

function lintRScript(source) {
  const text = String(source || '');
  const { code, strings } = scan(text);
  const errors = [];
  const warnings = [];
  const call = /(?:^|[^A-Za-z0-9._])((?:[A-Za-z][A-Za-z0-9._]*::)?[A-Za-z.][A-Za-z0-9._]*)\s*\(/g;
  let match;
  while ((match = call.exec(code))) {
    const full = match[1];
    const name = full.includes('::') ? full.split('::').pop() : full;
    const open = match.index + match[0].length - 1;
    const line = lineOf(text, open);
    if (SHELL.has(name)) {
      errors.push({ line, message: `${name}() runs a shell command, which cannot be checked; use R functions instead.` });
      continue;
    }
    if (SAFE_HELPERS.has(name) || !WRITE_FUNCTIONS.has(name)) continue;
    const args = callArguments(code, open);
    const named = WRITE_FUNCTIONS.get(name);
    let target = null;
    const positional = [];
    for (const [start, end] of args) {
      const raw = code.slice(start, end);
      const assign = /^\s*([A-Za-z.][A-Za-z0-9._]*)\s*=(?!=)/.exec(raw);
      if (assign) {
        if (named.includes(assign[1])) target = [start + assign[0].length, end];
      } else {
        positional.push([start, end]);
      }
    }
    if (!target) {
      if (name === 'cat' || name === 'sink' || name === 'save' || name === 'save.image') continue; // console output unless file= is given
      const index = POSITION[name] ?? 0;
      if (name === 'file.create' || name === 'file.remove' || name === 'unlink' || name === 'Sys.chmod' || name === 'dir.create'
          || name === 'Sys.setFileTime' || name === 'file.append') {
        for (const span of positional) checkTarget(name, span, line);
        continue;
      }
      target = positional[index] || null;
    }
    if (target) checkTarget(name, target, line);
  }

  function checkTarget(name, [start, end], line) {
    const raw = code.slice(start, end).trim();
    let literalStart = start;
    while (literalStart < end && /\s/.test(code[literalStart])) literalStart += 1;
    if (strings.has(literalStart) && /^(["'])\s*\1$/.test(raw)) {
      const path = strings.get(literalStart);
      if (outsideOutput(path)) errors.push({ line, message: `${name}() writes to "${path}", outside the output folder. Write relative names or use write_table(), save_figure() or save_workspace().` });
      return;
    }
    // file.path(output_dir, ...) and similar are fine; anything else is computed.
    if (/^(?:base::)?file\.path\s*\(\s*output_dir\b/.test(raw) || /^output_dir$/.test(raw)) return;
    warnings.push({ line, message: `${name}() writes to a computed path; it can only write inside the output folder.` });
  }

  return { errors, warnings };
}

module.exports = { lintRScript };
