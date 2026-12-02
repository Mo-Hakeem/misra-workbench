# MisraWorkbench — MISRA/CERT Compliance

IDE surface for idea #31 (CLI twin: `tools/misra/misra_check.py`).

- `MisraWorkbench: Run Compliance Scan` — cppcheck → VS Code diagnostics
  (cppcheck path configurable; MISRA addon auto-detected)
- `MisraWorkbench: Show Deviation Register` — webview table of
  `// MISRA-DEVIATION: Rule X.Y — just [approver] [expires:date]` with
  EXPIRED flagging
- `MisraWorkbench: Export Deviation Register` — CSV or Markdown for audits
- `MisraWorkbench: Detect Checkers` — cppcheck/clang-tidy status

clang-tidy runner is stubbed pending compile_commands.json integration
(use `embedded-compiledb` to generate one).
