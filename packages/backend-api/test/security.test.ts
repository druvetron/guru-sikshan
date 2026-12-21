import './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';

const { checkJwtSecret } = await import('../src/config.js');
const { loginLockout, recordLoginFailure, resetLoginFailures, isPdfSignature, schemas } = await import('../src/security.js');
const { fetchWithRetry } = await import('../src/supabaseClient.js');

test('weak JWT secrets are refused', () => {
  assert.match(checkJwtSecret('change-me-to-a-long-random-string')!, /placeholder/);
  assert.match(checkJwtSecret('short')!, /at least 32/);
  assert.match(checkJwtSecret('a'.repeat(40))!, /placeholder|random/);
  assert.equal(checkJwtSecret('9f2c1e7a4b6d8f0e3a5c7b9d1f3e5a7c9b1d3f5e7a9c1b3d'), null);
});

function fakeReqRes(email = 'teacher@example.org', ip = '10.0.0.1') {
  const req: any = { body: { email }, ip };
  const res: any = { statusCode: 200, headers: {} as Record<string, string>,
    status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; },
    setHeader(k: string, v: string) { this.headers[k] = v; } };
  return { req, res };
}

test('the 6th wrong login within 15 minutes gets HTTP 429', () => {
  resetLoginFailures();
  for (let i = 1; i <= 5; i++) {
    const { req, res } = fakeReqRes();
    let passed = false;
    loginLockout(req, res, () => { passed = true; });
    assert.ok(passed, `attempt ${i} should reach the login handler`);
    recordLoginFailure(req);
  }
  const { req, res } = fakeReqRes();
  let passed = false;
  loginLockout(req, res, () => { passed = true; });
  assert.equal(passed, false);
  assert.equal(res.statusCode, 429);
  assert.ok(Number(res.headers['Retry-After']) > 0);

  // another teacher at the same school (same IP) can still sign in
  const sameSchool = fakeReqRes('someone@example.org', '10.0.0.1');
  let ok = false;
  loginLockout(sameSchool.req, sameSchool.res, () => { ok = true; });
  assert.ok(ok);
});

test('an IP is locked only after many wrong passwords across accounts', () => {
  resetLoginFailures();
  for (let i = 0; i < 50; i++) recordLoginFailure(fakeReqRes(`t${i}@example.org`, '10.0.0.9').req);
  const { req, res } = fakeReqRes('fresh@example.org', '10.0.0.9');
  let passed = false;
  loginLockout(req, res, () => { passed = true; });
  assert.equal(passed, false);
  assert.equal(res.statusCode, 429);
});

test('PDF signature check looks at the bytes, not the name', () => {
  assert.ok(isPdfSignature(Buffer.from('%PDF-1.7\n')));
  assert.ok(!isPdfSignature(Buffer.from('PK\u0003\u0004')));   // a .docx renamed to .pdf
  assert.ok(!isPdfSignature(Buffer.from('')));
});

test('login and message validation', () => {
  assert.ok(!schemas.login.safeParse({ email: 'not-an-email', password: 'x' }).success);
  assert.ok(schemas.login.safeParse({ email: 'A@B.org', password: 'x', as: 'teacher' }).success);
  assert.ok(!schemas.login.safeParse({ email: 'a@b.org', password: 'x', as: 'super_admin' }).success);
  assert.ok(!schemas.message.safeParse({ message: 'x'.repeat(5000) }).success);
});

test('reads are retried after a dropped connection ("TypeError: terminated")', async () => {
  let calls = 0;
  const server = http.createServer((req, res) => {
    calls += 1;
    if (calls < 3) { req.socket.destroy(); return; }   // drop the first two connections
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  try {
    const res = await fetchWithRetry(`http://127.0.0.1:${port}/rest/v1/x`, { method: 'GET' });
    assert.equal(res.status, 200);
    assert.equal(calls, 3);

    calls = 0;
    await assert.rejects(fetchWithRetry(`http://127.0.0.1:${port}/rest/v1/x`, { method: 'POST', body: '{}' }));
    assert.equal(calls, 1, 'a write that reached the server is not repeated');
  } finally {
    server.close();
  }
});

test('CSV export keeps spreadsheet formulas as text', async () => {
  const { csvCell } = await import('../src/insights-routes.js');
  assert.equal(csvCell('=HYPERLINK("http://x","click")'), `"'=HYPERLINK(""http://x"",""click"")"`);
  assert.equal(csvCell('+91 phone'), "'+91 phone");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell(-3), '-3');
  assert.equal(csvCell('-3.5'), '-3.5');
  assert.equal(csvCell('How do I, um, start?'), '"How do I, um, start?"');
});
