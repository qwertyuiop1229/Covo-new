import assert from 'node:assert/strict';
import test from 'node:test';
import { scrubDiagnosticText } from '../security/diagnosticSchema';

test('diagnostics redact compound credential fields and preserve unrelated context', () => {
  for (const field of ['client_secret_value', 'API_TOKEN_ID', 'refreshToken', 'private-key', 'authorization']) {
    const clean = scrubDiagnosticText(`Failed: ${field}=sample; retry later`);
    assert.equal(clean, 'Failed: [非表示]; retry later');
    assert.equal(scrubDiagnosticText(clean), clean);
  }
});
