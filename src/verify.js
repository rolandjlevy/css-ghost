import { readFileSync } from 'fs';
import { extname, relative } from 'path';
import pc from 'picocolors';
import { scan } from './scanner.js';

// ─── CSS brace-balance checker ───────────────────────────────────────────────

/**
 * Walk a CSS/SCSS/LESS file character by character and return an error string
 * if the braces are unbalanced, or null if the file looks syntactically clean.
 * Skips block comments and quoted strings to avoid false positives.
 */
function checkBraceBalance(content) {
  let depth = 0;
  let inComment = false;
  let inString = false;
  let stringChar = '';

  for (let i = 0; i < content.length; i++) {
    const ch   = content[i];
    const next = content[i + 1] ?? '';

    // Block comments: /* ... */
    if (!inString && !inComment && ch === '/' && next === '*') {
      inComment = true; i++; continue;
    }
    if (inComment && ch === '*' && next === '/') {
      inComment = false; i++; continue;
    }
    if (inComment) continue;

    // Quoted strings: "..." or '...'
    if (!inString && (ch === '"' || ch === "'")) {
      inString = true; stringChar = ch; continue;
    }
    if (inString && ch === stringChar) {
      inString = false; continue;
    }
    if (inString) continue;

    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth < 0) return 'unexpected closing brace — possible deletion artifact';
    }
  }

  if (depth !== 0) {
    return `unbalanced braces (net depth ${depth > 0 ? `+${depth}` : depth}) — file may be malformed`;
  }
  return null;
}

/**
 * Run the brace checker over every CSS/SCSS/SASS/LESS file in modifiedFiles.
 * Returns an array of { filePath, error } for any file that fails.
 */
function checkSyntax(modifiedFiles) {
  const issues = [];
  for (const filePath of modifiedFiles) {
    const ext = extname(filePath);
    if (!['.css', '.scss', '.sass', '.less'].includes(ext)) continue;

    try {
      const content = readFileSync(filePath, 'utf-8');
      const error   = checkBraceBalance(content);
      if (error) issues.push({ filePath, error });
    } catch (err) {
      issues.push({ filePath, error: `could not read: ${err.message}` });
    }
  }
  return issues;
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Post-delete sanity check:
 *   1. Brace-balance check on every modified CSS/SCSS/LESS file.
 *   2. Re-scan the same dirs — confirm no orphans remain in the modified files.
 *
 * @param {string[]} dirs           - directories that were scanned
 * @param {object}   opts
 * @param {string[]} opts.ignore         - dirs to ignore (passed through to scan)
 * @param {string[]} opts.modifiedFiles  - absolute paths of files that were edited
 * @param {number}   opts.totalRemoved   - number of items deleted (for the summary)
 */
export async function runVerify(dirs, { ignore = [], modifiedFiles = [], totalRemoved = 0 } = {}) {
  console.log(`\n🔍 ${pc.bold('Running sanity check...')}\n`);

  const modifiedSet = new Set(modifiedFiles);
  let passed = true;

  // ── 1. Syntax check ──────────────────────────────────────────────────────
  const syntaxIssues = checkSyntax(modifiedFiles);

  if (syntaxIssues.length > 0) {
    passed = false;
    console.log(`${pc.red('❌ CSS syntax issues detected after deletion:')}\n`);
    for (const { filePath, error } of syntaxIssues) {
      const rel = relative(process.cwd(), filePath);
      console.log(`   ${pc.bold(rel)}: ${pc.red(error)}`);
    }
    console.log('');
  }

  // ── 2. Re-scan: check modified files are now clean ───────────────────────
  const freshResults = scan(dirs, { ignore });
  const stillDirty   = freshResults.filter(r =>
    modifiedSet.has(r.filePath) &&
    (r.orphaned.length > 0 || (r.orphanedVars?.length ?? 0) > 0)
  );

  if (stillDirty.length > 0) {
    passed = false;
    console.log(`${pc.yellow('⚠️  Unexpected orphans still found in modified files:')}\n`);
    for (const { filePath, orphaned, orphanedVars } of stillDirty) {
      const rel = relative(process.cwd(), filePath);
      console.log(`   ${pc.bold(rel)}`);
      orphaned.forEach(o =>
        console.log(`     ${pc.yellow('•')} .${o.name} ${pc.dim(`(line ${o.line})`)}`)
      );
      (orphanedVars ?? []).forEach(o =>
        console.log(`     ${pc.magenta('•')} ${o.name} ${pc.dim(`(line ${o.line})`)}`)
      );
    }
    console.log('');
  }

  // ── Summary ──────────────────────────────────────────────────────────────
  if (passed) {
    const noun = totalRemoved === 1 ? 'item' : 'items';
    console.log(
      `${pc.green('✅ Verification passed.')} ` +
      `${totalRemoved} ${noun} removed · no orphans remaining · CSS syntax clean.\n`
    );
  } else {
    console.log(
      `${pc.yellow('⚠️  Verification flagged issues above.')} ` +
      `Review the modified files before committing.\n`
    );
  }

  return passed;
}
