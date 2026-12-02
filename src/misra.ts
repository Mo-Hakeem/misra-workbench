// MISRA/CERT compliance engine: deviation scan, cppcheck runner, register.
// vscode-free so it can be unit-tested under plain node.
import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export interface Deviation {
  file: string; line: number; rule: string;
  justification: string; approver: string; expires: string;
}

const DEV_RE = /MISRA-DEVIATION:\s*Rule\s+([\w.]+)\s*[—–-]\s*(.+?)(?:\s*\[(.*?)\])?\s*(?:\[expires:([\d-]+)\])?\s*(?:\*\/|\/\/|$)/i;

export function scanDeviations(root: string): Deviation[] {
  const rows: Deviation[] = [];
  const walk = (dir: string) => {
    let ents: fs.Dirent[];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || ['node_modules', 'build', 'out', '.pio'].includes(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.(c|cpp|h|hpp)$/i.test(e.name)) continue;
      let lines: string[];
      try { lines = fs.readFileSync(p, 'utf8').split(/\r?\n/); } catch { continue; }
      lines.forEach((line, idx) => {
        const m = DEV_RE.exec(line);
        if (m) {
          rows.push({
            file: path.relative(root, p), line: idx + 1,
            rule: m[1].trim(), justification: m[2].trim(),
            approver: (m[3] ?? '').trim(), expires: (m[4] ?? '').trim(),
          });
        }
      });
    }
  };
  walk(root);
  return rows;
}

export function registerMarkdown(root: string, rows: Deviation[]): string {
  const today = new Date().toISOString().slice(0, 10);
  const expired = rows.filter((r) => r.expires && r.expires < today);
  const esc = (s: string) => s.replace(/\|/g, '\\|');
  let md = `# MISRA Deviation Register — ${path.basename(root)}\n\n`;
  md += `${rows.length} deviations, ${expired.length} EXPIRED\n\n`;
  md += '| Rule | Location | Justification | Approver | Expires |\n|---|---|---|---|---|\n';
  for (const r of rows) {
    const flag = r.expires && r.expires < today ? ' **EXPIRED**' : '';
    md += `| ${r.rule} | \`${r.file}:${r.line}\` | ${esc(r.justification)} | ${r.approver || '—'} | ${r.expires || '—'}${flag} |\n`;
  }
  return md;
}

export function registerCsv(rows: Deviation[]): string {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const lines = ['file,line,rule,justification,approver,expires'];
  for (const r of rows) {
    lines.push([String(r.file), String(r.line), r.rule, r.justification, r.approver, r.expires].map(q).join(','));
  }
  return lines.join('\n') + '\n';
}

export interface Finding {
  tool: string; rule: string; severity: string;
  file: string; line: number; msg: string;
}

function which(cmd: string): Promise<boolean> {
  return new Promise((resolve) => {
    cp.execFile(cmd, ['--version'], { timeout: 8000 }, (err) => resolve(!err));
  });
}

export interface CheckerResult { findings: Finding[]; error?: string; addonActive?: boolean }

export async function detectTools(cppcheckPath = 'cppcheck', clangTidyPath = 'clang-tidy') {
  return {
    cppcheck: await which(cppcheckPath),
    'clang-tidy': await which(clangTidyPath),
  };
}

// cppcheck --xml writes XML to stderr on Windows; check both streams.
// Tries --addon=misra first (MISRA C:2012 rule IDs), falls back to plain.
export function runCppcheck(root: string, exe = 'cppcheck'): Promise<CheckerResult> {
  const baseArgs = ['--enable=warning,style,performance,portability',
                    '--xml', '--xml-version=2'];
  const runOnce = (extra: string[]): Promise<string | null> =>
    new Promise((res) => {
      cp.execFile(exe, [...extra, ...baseArgs, '.'],
        { cwd: root, timeout: 300000, maxBuffer: 64 * 1024 * 1024 },
        (_err, stdout, stderr) => {
          const xml = stdout.includes('<results') ? stdout : stderr;
          res(xml.includes('<results') ? xml : null);
        });
    });
  const parseFindings = (xml: string): Finding[] => {
    const findings: Finding[] = [];
    const errRe = /<error\s+([^>]*)>([\s\S]*?)<\/error>/g;
    let m: RegExpExecArray | null;
    const attr = (s: string, k: string) =>
      new RegExp(`${k}="([^"]*)"`).exec(s)?.[1] ?? '';
    while ((m = errRe.exec(xml))) {
      const attrs = m[1];
      const locRe = /<location\s+([^>]*?)\/>|<location\s+([^>]*?)>/g;
      let lm: RegExpExecArray | null;
      let file = '', line = 0;
      while ((lm = locRe.exec(m[2]))) {
        const la = lm[1] ?? lm[2] ?? '';
        file = attr(la, 'file'); line = parseInt(attr(la, 'line') || '0', 10);
        break;
      }
      findings.push({
        tool: 'cppcheck', rule: attr(attrs, 'id'),
        severity: attr(attrs, 'severity') || 'note',
        file: path.isAbsolute(file) ? file : path.join(root, file),
        line, msg: attr(attrs, 'msg').replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'),
      });
    }
    return findings;
  };
  return (async () => {
    try {
      let xml = await runOnce(['--addon=misra']);
      if (xml === null) xml = await runOnce([]);
      if (xml === null) return { findings: [], error: 'cppcheck produced no XML' };
      const findings = parseFindings(xml);
      return { findings, addonActive: findings.some((f) => f.rule.startsWith('misra')) };
    } catch (e) {
      return { findings: [], error: String(e) };
    }
  })();
}

// clang-tidy over compile_commands.json entries (needs embedded-compiledb output).
export function runClangTidy(root: string, exe = 'clang-tidy',
                             limit = 100, configFile?: string): Promise<CheckerResult> {
  const db = path.join(root, 'compile_commands.json');
  if (!fs.existsSync(db)) {
    return Promise.resolve({ findings: [], error: 'no compile_commands.json — run CompileDB: Generate first' });
  }
  let entries: { file?: string; directory?: string; arguments?: string[] }[];
  try { entries = JSON.parse(fs.readFileSync(db, 'utf8')); }
  catch (e) { return Promise.resolve({ findings: [], error: `bad compile DB: ${e}` }); }
  const findings: Finding[] = [];
  const runOne = (file: string, cwd: string): Promise<void> =>
    new Promise((res) => {
      const args = [file, '-quiet'];
      if (configFile) args.push(`--config-file=${configFile}`);
      cp.execFile(exe, args, { cwd, timeout: 120000, maxBuffer: 16 * 1024 * 1024 },
        (_e, stdout, stderr) => {
          const text = stdout + '\n' + stderr;
          const lineRe = /([^:\n]+\.(?:c|cpp|cc|cxx|h|hpp)):(\d+):(\d+):\s*(warning|error):\s*(.+?)\s*\[([\w.-]+)\]/g;
          let m: RegExpExecArray | null;
          while ((m = lineRe.exec(text))) {
            findings.push({
              tool: 'clang-tidy', rule: m[6], severity: m[4],
              file: path.isAbsolute(m[1]) ? m[1] : path.join(cwd, m[1]),
              line: parseInt(m[2], 10), msg: m[5].trim(),
            });
          }
          res();
        });
    });
  return (async () => {
    let processed = 0;
    for (const e of entries) {
      if (processed >= limit || findings.length > 5000) break;
      const file = e.file;
      if (!file || !fs.existsSync(file)) continue;
      processed++;
      await runOne(file, e.directory && fs.existsSync(e.directory) ? e.directory : root);
    }
    return { findings };
  })();
}

export interface DiagEntry {
  uri: string; line: number; severity: 'error' | 'warning' | 'info';
  message: string; source: string;
}
export function findingsToDiagnostics(findings: Finding[]): DiagEntry[] {
  const out: DiagEntry[] = [];
  for (const f of findings) {
    if (!f.file || !fs.existsSync(f.file)) continue;
    out.push({
      uri: 'file://' + f.file.replace(/\\/g, '/'),
      line: Math.max(0, f.line - 1),
      severity: f.severity === 'error' ? 'error'
        : f.severity === 'warning' ? 'warning' : 'info',
      message: `[${f.rule}] ${f.msg}`,
      source: `misra:${f.tool}`,
    });
  }
  return out;
}
