import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
import { env, execPath } from 'node:process';
import { Script } from 'node:vm';

const root = import.meta.dirname;
const skipped = new Set(['.git', '.local', 'node_modules']);
function inventory(directory) {
  return readdirSync(directory, {withFileTypes:true}).flatMap(entry => {
    if (skipped.has(entry.name)) return [];
    const path = resolve(directory, entry.name);
    assert.ok(!entry.isSymbolicLink(), 'Unexpected symlink: ' + path);
    if (entry.isDirectory()) return inventory(path);
    return [relative(root, path).split(sep).join('/')];
  }).sort();
}
function run(args, options = {}) {
  const result = spawnSync(execPath, args, { cwd: root, encoding:'utf8', timeout: 60000, ...options });
  assert.equal(result.status, 0, [result.error, result.stdout, result.stderr].filter(Boolean).join('\n'));
}
function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
function check(path, source, files) {
  assert.ok(source.trim(), path + ' is empty');
  assert.ok(!source.includes('\0') && !source.includes('\uFFFD'), path + ' is not clean UTF-8');
  assert.ok(!/^(?:<{7}|>{7})(?:\s|$)/m.test(source), path + ' has merge-conflict markers');
  assert.ok(!/(?:github_pat_|gh[pousr]_)[A-Za-z0-9_]{25,}|https:\/\/hooks\.slack\.com\/services\/[A-Z0-9]{5,}\/[^\s]+/.test(source),
    path + ' appears to contain a credential');
  if (path.endsWith('.mjs')) run(['--check', path]);
  else if (path.endsWith('.js')) new Script(source, {filename:path});
  else if (path.endsWith('.md')) {
    for (const match of source.matchAll(/\]\(([^\s)]+)\)/g)) {
      if (/^(?:https?:|mailto:|#)/.test(match[1])) continue;
      const target = resolve(root, path, '..', match[1].split('#')[0]);
      assert.ok(files.includes(relative(root,target).split(sep).join('/')), path + ': missing link ' + match[1]);
    }
  } else if (path.endsWith('.html')) {
    for (const asset of source.matchAll(/(?:src|href)="\/([^"]+)"/g)) {
      assert.ok(files.includes(asset[1]), path + ': missing asset ' + asset[1]);
    }
    assert.match(source, /<!doctype html>/i);
  } else if (path.endsWith('.css')) {
    let depth=0;
    for (const c of source) {
      if(c==='{') depth++;
      if(c==='}') depth--;
      assert.ok(depth>=0,path+' has an unmatched closing brace');
    }
    assert.equal(depth,0,path+' has an unmatched opening brace');
  } else if (path.endsWith('.ps1')) {
    assert.match(source, /\$ErrorActionPreference = 'Stop'/);
    assert.match(source, /\$PSScriptRoot/);
    for (const name of ['start.mjs','workflow.test.mjs','server.test.mjs']) {
      assert.ok(files.includes(name) && source.includes(name), 'Launcher entry missing: ' + name);
    }
  } else if (path.endsWith('.yml')) {
    assert.match(source, /permissions:\s*contents: read/);
    assert.match(source, /node --test workflow\.test\.mjs server\.test\.mjs/);
  } else if (path === '.gitignore') {
    for (const ignore of ['.local/', '*.sqlite', '*.sqlite-shm', '*.sqlite-wal', '.env']) {
      assert.ok(source.split(/\r?\n/).includes(ignore), 'Missing ignore: ' + ignore);
    }
  } else if (!path.endsWith('.txt')) throw new Error('No release check defined for ' + path);
}
const files = inventory(root);
const original = Object.fromEntries(files.map(path => [path, hash(readFileSync(resolve(root,path)))]));
for (let round=1; round<=42; round++) {
  assert.deepEqual(inventory(root),files);
  for (let i=0;i<files.length;i++) {
    const path=files[(round+i-1)%files.length];
    const bytes=readFileSync(resolve(root,path));
    assert.equal(hash(bytes),original[path],path+' changed during the release check');
    check(path,bytes.toString('utf8'),files);
  }
  run(['--test','workflow.test.mjs','server.test.mjs','operations.test.mjs','integrations.test.mjs'],
    {env:{...env,DD_TEST_SEED:String(round)}});
  if (round===1 || round%7===0) console.log('Pass ' + round + '/42 · ' + files.length + ' files · regression suite passed');
}
console.log(JSON.stringify({rounds:42,files:files.length,fileChecks:42*files.length,inventory:files}));

