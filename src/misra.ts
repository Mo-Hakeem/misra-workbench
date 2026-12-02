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

export async function detectTools(cppcheckPath = 'cppcheck', clangTidyPath = 'clang-tidy') {
  return {
    cppcheck: await which(cppcheckPath),
    'clang-tidy': await which(clangTidyPath),
  };
}

// cppcheck --xml writes XML to stderr on Windows; check both streams.
export function runCppcheck(root: string, exe = 'cppcheck'): Promise<{ findings: Finding[]; error?: string }> {
  return new Promise((resolve) => {
    cp.execFile(exe,
      ['--enable=warning,style,performance,portability', '--xml', '--xml-version=2', '.'],
      { cwd: root, timeout: 300000, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const xml = stdout.includes('<results') ? stdout : stderr;
        if (!xml.includes('<results')) {
          resolve({ findings: [], error: err ? String(err.message ?? err) : 'cppcheck produced no XML' });
          return;
        }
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
            const attrs = lm[1] ?? lm[2] ?? '';
            file = attr(attrs, 'file'); line = parseInt(attr(attrs, 'line') || '0', 10);
            break;
          }
          findings.push({
            tool: 'cppcheck', rule: attr(attrs, 'id'),
            severity: attr(attrs, 'severity') || 'note',
            file: path.isAbsolute(file) ? file : path.join(root, file),
            line, msg: attr(attrs, 'msg').replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'),
          });
        }
        resolve({ findings });
      });
  });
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
