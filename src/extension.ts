import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import {
  scanDeviations, registerMarkdown, registerCsv,
  detectTools, runCppcheck, runClangTidy, findingsToDiagnostics,
} from './misra';

let diagnostics: vscode.DiagnosticCollection;

function wsRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

async function scan() {
  const root = wsRoot();
  if (!root) { vscode.window.showWarningMessage('MisraWorkbench: no workspace'); return; }
  const cfg = vscode.workspace.getConfiguration('misra');
  const tools = await detectTools(
    cfg.get<string>('cppcheckPath', 'cppcheck'),
    cfg.get<string>('clangTidyPath', 'clang-tidy'));
  const results: string[] = [];

  diagnostics.clear();

  if (cfg.get<boolean>('enableCppcheck', true)) {
    if (!tools.cppcheck) {
      results.push('cppcheck: not found');
    } else {
      const { findings, error, addonActive } = await runCppcheck(root, cfg.get<string>('cppcheckPath', 'cppcheck'));
      if (error) results.push(`cppcheck: ${error}`);
      else {
        results.push(`cppcheck: ${findings.length} findings${addonActive ? ' (MISRA addon active)' : ' (MISRA addon inactive — install misra.py addon for MISRA rule IDs)'}`);
        const byUri = new Map<string, vscode.Diagnostic[]>();
        for (const f of findingsToDiagnostics(findings)) {
          const sev = f.severity === 'error' ? vscode.DiagnosticSeverity.Error
            : f.severity === 'warning' ? vscode.DiagnosticSeverity.Warning
            : vscode.DiagnosticSeverity.Information;
          const d = new vscode.Diagnostic(
            new vscode.Range(f.line, 0, f.line, 0), f.message, sev);
          d.source = f.source;
          const arr = byUri.get(f.uri) ?? [];
          arr.push(d);
          byUri.set(f.uri, arr);
        }
        for (const [uri, diags] of byUri) {
          diagnostics.set(vscode.Uri.parse(uri), diags);
        }
      }
    }
  }
  if (cfg.get<boolean>('enableClangTidy', false)) {
    if (!tools['clang-tidy']) {
      results.push('clang-tidy: not found');
    } else {
      const { findings, error } = await runClangTidy(root, cfg.get<string>('clangTidyPath', 'clang-tidy'));
      if (error) results.push(`clang-tidy: ${error}`);
      else {
        results.push(`clang-tidy: ${findings.length} findings`);
        const byUri = new Map<string, vscode.Diagnostic[]>();
        for (const f of findingsToDiagnostics(findings)) {
          const sev = f.severity === 'error' ? vscode.DiagnosticSeverity.Error
            : f.severity === 'warning' ? vscode.DiagnosticSeverity.Warning
            : vscode.DiagnosticSeverity.Information;
          const d = new vscode.Diagnostic(new vscode.Range(f.line, 0, f.line, 0), f.message, sev);
          d.source = f.source;
          const arr = byUri.get(f.uri) ?? [];
          arr.push(d);
          byUri.set(f.uri, arr);
        }
        for (const [uri, diags] of byUri) diagnostics.set(vscode.Uri.parse(uri), diags);
      }
    }
  }
  vscode.window.showInformationMessage(`MisraWorkbench scan: ${results.join('; ')}`);
}

function showRegister() {
  const root = wsRoot();
  if (!root) return;
  const rows = scanDeviations(root);
  const md = registerMarkdown(root, rows);
  const panel = vscode.window.createWebviewPanel(
    'misra.register', 'MISRA Deviation Register', vscode.ViewColumn.One, {});
  panel.webview.html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
   body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:16px;background:var(--vscode-editor-background)}
   table{border-collapse:collapse;width:100%;font-size:12px}td,th{border:1px solid var(--vscode-panel-border);padding:4px 8px;text-align:left}
   th{background:var(--vscode-sideBar-background)}code{font-family:monospace;font-size:11px}.expired{color:var(--vscode-errorForeground);font-weight:600}
   </style></head><body>${mdToHtml(md)}</body></html>`;
}

function mdToHtml(md: string): string {
  // minimal md -> html for the register table
  const lines = md.split('\n');
  let html = '', inTable = false;
  for (const line of lines) {
    if (line.startsWith('|')) {
      const cells = line.split('|').slice(1, -1).map((c) => c.trim());
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      const tag = inTable ? 'td' : 'th';
      if (!inTable) { html += '<table>'; inTable = true; }
      html += `<tr>${cells.map((c) => `<${tag}>${c.replace(/\*\*/g, '<b>').replace(/\//g, '/')}</${tag}>`).join('')}</tr>`;
    } else {
      if (inTable) { html += '</table>'; inTable = false; }
      if (line.startsWith('# ')) html += `<h1>${line.slice(2)}</h1>`;
      else if (line.trim()) html += `<p>${line}</p>`;
    }
  }
  if (inTable) html += '</table>';
  return html;
}

async function exportRegister() {
  const root = wsRoot();
  if (!root) return;
  const rows = scanDeviations(root);
  const picked = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(path.join(root, 'misra_deviations.csv')),
    filters: { 'CSV': ['csv'], 'Markdown': ['md'] },
  });
  if (!picked) return;
  const csv = picked.fsPath.endsWith('.md');
  fs.writeFileSync(picked.fsPath,
    csv ? registerMarkdown(root, rows) : registerCsv(rows), 'utf8');
  vscode.window.showInformationMessage(`MisraWorkbench: exported ${rows.length} deviations`);
}

async function showTools() {
  const cfg = vscode.workspace.getConfiguration('misra');
  const tools = await detectTools(
    cfg.get<string>('cppcheckPath', 'cppcheck'),
    cfg.get<string>('clangTidyPath', 'clang-tidy'));
  const ch = vscode.window.createOutputChannel('MisraWorkbench');
  ch.clear();
  for (const [k, v] of Object.entries(tools)) ch.appendLine(`${k}: ${v ? 'found' : 'NOT FOUND'}`);
  ch.appendLine('Install cppcheck: https://cppcheck.sourceforge.io/');
  ch.appendLine('clang-tidy ships with LLVM/clang.');
  ch.show();
}

export function activate(context: vscode.ExtensionContext) {
  diagnostics = vscode.languages.createDiagnosticCollection('misra');
  context.subscriptions.push(diagnostics);
  context.subscriptions.push(
    vscode.commands.registerCommand('misra.scan', scan),
    vscode.commands.registerCommand('misra.register', showRegister),
    vscode.commands.registerCommand('misra.exportRegister', exportRegister),
    vscode.commands.registerCommand('misra.tools', showTools),
  );
}

export function deactivate() { diagnostics?.dispose(); }
