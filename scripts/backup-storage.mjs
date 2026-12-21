#!/usr/bin/env node
// Copies every file in the Supabase storage bucket to a local folder.
// Called by backup.sh --with-files. Reads SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / SUPABASE_STORAGE_BUCKET from .env.
import fs from 'node:fs';
import path from 'node:path';

const outDir = process.argv[2] || `backups/storage-${Date.now()}`;
const env = Object.fromEntries(fs.readFileSync('.env', 'utf8').split('\n')
  .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/\s+#.*$/, '').trim()]));
const url = process.env.SUPABASE_URL || env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
const bucket = process.env.SUPABASE_STORAGE_BUCKET || env.SUPABASE_STORAGE_BUCKET || 'training-modules';
const headers = { Authorization: `Bearer ${key}`, apikey: key };

async function list(prefix = '') {
  const res = await fetch(`${url}/storage/v1/object/list/${bucket}`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefix, limit: 1000, offset: 0 }),
  });
  if (!res.ok) throw new Error(`list ${prefix}: HTTP ${res.status}`);
  const items = await res.json();
  const files = [];
  for (const it of items) {
    const p = prefix ? `${prefix}/${it.name}` : it.name;
    if (it.id) files.push(p); else files.push(...await list(p));
  }
  return files;
}

const files = await list();
let bytes = 0;
for (const f of files) {
  const res = await fetch(`${url}/storage/v1/object/${bucket}/${f.split('/').map(encodeURIComponent).join('/')}`, { headers });
  if (!res.ok) { console.warn(`skip ${f}: HTTP ${res.status}`); continue; }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.join(outDir, path.dirname(f)), { recursive: true });
  fs.writeFileSync(path.join(outDir, f), buf);
  bytes += buf.length;
}
console.log(`Storage backup: ${files.length} files, ${(bytes / 1e6).toFixed(1)} MB in ${outDir}`);
