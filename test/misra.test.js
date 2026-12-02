const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('scanDeviations + registerCsv', async () => {
  const { scanDeviations, registerCsv } = await import('../out/misra.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'misra-'));
  fs.writeFileSync(path.join(dir, 'a.c'),
    'int f() {\n  // MISRA-DEVIATION: Rule 17.7 — cast needed [lead] [expires:2027-01-01]\n  return 0;\n}\n');
  const rows = scanDeviations(dir);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].rule, '17.7');
  assert.strictEqual(rows[0].approver, 'lead');
  assert.strictEqual(rows[0].expires, '2027-01-01');
  assert.ok(registerCsv(rows).includes('17.7'));
});
