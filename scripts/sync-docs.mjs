#!/usr/bin/env node
// Copies each project's guides into content/docs/<project>/.
//
//   node scripts/sync-docs.mjs                              all projects, from git
//   node scripts/sync-docs.mjs --local dxcore=../dxcore     use a checkout on disk
//   node scripts/sync-docs.mjs --only dxcore                just one project
//   node scripts/sync-docs.mjs --local dxcore=../dxcore --only dxcore --watch
//
// Projects are listed in projects.json. content/docs/<project>/ is generated
// and git-ignored: edit the guides in the project repo, never the copy.
//
// Code snippets are not pasted into the guides. A line of the form
//
//   {{#include crates/core/examples/order_book.rs:setup}}
//
// is replaced with the region of that file between `ANCHOR: setup` and
// `ANCHOR_END: setup` comments (the whole file without `:setup`). The path is
// relative to the project's repository root, so the project's compiled
// examples are the single source of its snippets.
//
// A project's API reference is served at /api/<project>/ (public/api/<project>/,
// generated and git-ignored). Guides link to it by path, and sync fails if a
// link points at a page that is not there. With --api the reference comes from
// the tarball the project's CI publishes (manifest `api.url`), or, for a
// --local checkout, from its own build (`api.out`).

import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const contentDir = join(root, 'content', 'docs');
const cacheDir = join(root, '.cache', 'sources');
const publicDir = join(root, 'public');
const gitBase = process.env.DOCS_GIT_BASE ?? 'https://github.com';
const manifest = JSON.parse(readFileSync(join(root, 'projects.json'), 'utf8'));

function fail(message) {
  console.error(`sync-docs: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const opts = { local: new Map(), only: new Set(), api: false, watch: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--watch') {
      opts.watch = true;
    } else if (arg === '--local') {
      const [name, path] = (argv[++i] ?? '').split('=');
      if (!name || !path) fail('--local expects <project>=<path>');
      opts.local.set(name, resolve(path));
    } else if (arg === '--api') {
      opts.api = true;
    } else if (arg === '--only') {
      for (const name of (argv[++i] ?? '').split(',')) opts.only.add(name);
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  for (const name of [...opts.local.keys(), ...opts.only]) {
    if (!(name in manifest)) fail(`unknown project "${name}" (see projects.json)`);
  }
  return opts;
}

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, stdio: ['ignore', 'inherit', 'inherit'] });
  if (result.status !== 0) fail(`git ${args.join(' ')} failed`);
}

// Sparse, shallow checkout of the docs and example directories only.
function fetchSource(name, entry) {
  const dir = join(cacheDir, name);
  const token = process.env.GITHUB_TOKEN;
  const auth = token ? `x-access-token:${token}@` : '';
  const url = `${gitBase.replace('://', `://${auth}`)}/${entry.repo}.git`;
  const sparse = ['set', entry.docs, ...(entry.paths ?? [])];

  if (!existsSync(join(dir, '.git'))) {
    mkdirSync(dirname(dir), { recursive: true });
    git(root, 'clone', '--depth', '1', '--filter=blob:none', '--no-checkout', '--branch', entry.ref, url, dir);
    git(dir, 'sparse-checkout', ...sparse);
    git(dir, 'checkout');
  } else {
    git(dir, 'sparse-checkout', ...sparse);
    git(dir, 'fetch', '--depth', '1', 'origin', entry.ref);
    git(dir, 'reset', '--hard', 'FETCH_HEAD');
  }
  return dir;
}

function snippet(file, anchor) {
  let lines = readFileSync(file, 'utf8').split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (anchor) {
    const start = lines.findIndex((l) => new RegExp(`ANCHOR: ${anchor}\\s*$`).test(l));
    const end = lines.findIndex((l) => new RegExp(`ANCHOR_END: ${anchor}\\s*$`).test(l));
    if (start < 0 || end < start) throw new Error(`anchor "${anchor}" not found in ${file}`);
    lines = lines.slice(start + 1, end);
  }
  // Drop the markers of any anchors nested inside the region.
  lines = lines.filter((l) => !/ANCHOR(_END)?: [\w-]+\s*$/.test(l));
  const indent = Math.min(
    ...lines.filter((l) => l.trim()).map((l) => l.match(/^[ \t]*/)[0].length),
  );
  return lines.map((l) => l.slice(Number.isFinite(indent) ? indent : 0));
}

const INCLUDE = /^([ \t]*)\{\{#include\s+([^\s:}]+)(?::([\w-]+))?\s*\}\}\s*$/;

function expandIncludes(text, repoRoot, file) {
  const out = [];
  for (const [i, line] of text.split('\n').entries()) {
    const match = INCLUDE.exec(line);
    if (!match) {
      out.push(line);
      continue;
    }
    const [, indent, path, anchor] = match;
    const target = join(repoRoot, path);
    if (!existsSync(target)) {
      throw new Error(`${relative(repoRoot, file)}:${i + 1}: included file ${path} not found`);
    }
    for (const l of snippet(target, anchor)) out.push(l ? indent + l : l);
  }
  return out.join('\n');
}

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

// The files content/docs/<project>/ should contain, as relative path -> bytes.
// Guides are .mdx; plain .md files (a README for contributors) are not synced.
function collect(entry, repoRoot) {
  const docsRoot = join(repoRoot, entry.docs);
  if (!existsSync(docsRoot)) throw new Error(`${entry.docs}/ does not exist in ${repoRoot}`);
  const files = new Map();
  for (const file of walk(docsRoot)) {
    if (file.endsWith('.md')) continue;
    const bytes = readFileSync(file);
    files.set(
      relative(docsRoot, file),
      file.endsWith('.mdx')
        ? Buffer.from(expandIncludes(bytes.toString('utf8'), repoRoot, file))
        : bytes,
    );
  }
  if (![...files.keys()].some((rel) => rel.endsWith('.mdx'))) {
    throw new Error(`no .mdx guides in ${entry.docs}/ of ${repoRoot}`);
  }
  return files;
}

function pruneEmptyDirs(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) pruneEmptyDirs(join(dir, entry.name));
  }
  if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true });
}

// Write only what changed, so the dev server sees edits and no transient deletions.
function mirror(outDir, files) {
  let written = 0;
  let removed = 0;
  for (const [rel, bytes] of files) {
    const path = join(outDir, rel);
    if (existsSync(path) && readFileSync(path).equals(bytes)) continue;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    written++;
  }
  if (existsSync(outDir)) {
    for (const path of walk(outDir)) {
      if (files.has(relative(outDir, path))) continue;
      rmSync(path);
      removed++;
    }
    pruneEmptyDirs(outDir);
  }
  return { written, removed };
}

// Links such as /api/dxcore/dxcore/core/index.html must point at a file in public/.
function checkApiLinks(files) {
  const missing = [];
  for (const [rel, bytes] of files) {
    if (!rel.endsWith('.mdx')) continue;
    for (const [, target] of bytes.toString('utf8').matchAll(/\]\((\/api\/[^)\s#?]+)/g)) {
      if (!existsSync(join(publicDir, target))) missing.push(`${rel}: ${target}`);
    }
  }
  if (missing.length) throw new Error(`links to API pages that do not exist:\n  ${missing.join('\n  ')}`);
}

function syncProject(name, entry, repoRoot) {
  const files = collect(entry, repoRoot);
  if (existsSync(join(publicDir, 'api', name))) checkApiLinks(files);
  const { written, removed } = mirror(join(contentDir, name), files);
  console.log(`synced ${name}: ${files.size} files (${written} written, ${removed} removed) from ${repoRoot}`);
}

// The project's generated API reference (rustdoc, odoc, Sphinx, ...) is served
// by this site under /api/<project>/, so guides can link to it by path. A local
// checkout contributes its own build (`api.out`); otherwise the tarball its CI
// publishes (`api.url`) is downloaded and unpacked.
async function syncApi(name, entry, localRoot) {
  if (!entry.api) return;
  const dest = join(publicDir, 'api', name);

  if (localRoot) {
    const out = join(localRoot, entry.api.out);
    if (!existsSync(out)) throw new Error(`${name}: no API docs in ${out}; build them first`);
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(out, dest, { recursive: true });
    console.log(`copied ${name} API docs from ${out} to public/api/${name}/`);
    return;
  }

  const response = await fetch(entry.api.url);
  if (!response.ok) {
    throw new Error(`${name}: downloading ${entry.api.url} failed (HTTP ${response.status})`);
  }
  const tmp = mkdtempSync(join(tmpdir(), 'docs-api-'));
  try {
    const tarball = join(tmp, 'api.tar.gz');
    writeFileSync(tarball, Buffer.from(await response.arrayBuffer()));
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dest, { recursive: true });
    const result = spawnSync('tar', ['-xzf', tarball, '-C', dest], { stdio: 'inherit' });
    if (result.status !== 0) throw new Error(`${name}: could not unpack ${entry.api.url}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`downloaded ${name} API docs from ${entry.api.url} to public/api/${name}/`);
}

function watchProject(name, entry, repoRoot) {
  let timer;
  const resync = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        syncProject(name, entry, repoRoot);
      } catch (error) {
        console.error(`sync-docs: ${error.message}`);
      }
    }, 100);
  };
  for (const path of [entry.docs, ...(entry.paths ?? [])]) {
    const dir = join(repoRoot, path);
    if (existsSync(dir) && statSync(dir).isDirectory()) {
      watch(dir, { recursive: true }, resync);
    }
  }
}

const opts = parseArgs(process.argv.slice(2));
const names = Object.keys(manifest).filter((name) => opts.only.size === 0 || opts.only.has(name));

try {
  for (const name of names) {
    const entry = manifest[name];
    const local = opts.local.get(name);
    const repoRoot = local ?? fetchSource(name, entry);
    if (opts.api) await syncApi(name, entry, local);
    syncProject(name, entry, repoRoot);
    if (opts.watch) watchProject(name, entry, repoRoot);
  }
} catch (error) {
  fail(error.message);
}

if (opts.watch) console.log('watching for changes (Ctrl-C to stop)');
