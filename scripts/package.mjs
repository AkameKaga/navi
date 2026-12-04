#!/usr/bin/env node
/**
 * 打包上架用 zip，并在打包前做一遍静态校验。
 *
 *   node scripts/package.mjs                 # 校验 + 打包到 release/
 *   node scripts/package.mjs --out dist      # 自定义输出目录
 *   node scripts/package.mjs --no-zip        # 只校验
 *
 * 校验项对应 Chrome Web Store / Edge Add-ons 的真实拒审点：
 * 清单字段、_locales 完整性、被引用文件是否存在、远程代码迹象、
 * manifest_version、update_url、非 ASCII 文件名。
 */

import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, existsSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EXT = join(ROOT, 'extension');

const args = process.argv.slice(2);
const outArg = args.indexOf('--out');
const OUT = outArg >= 0 ? resolve(ROOT, args[outArg + 1]) : join(ROOT, 'release');
const NO_ZIP = args.includes('--no-zip');

const problems = [];
const warnings = [];
const fail = (m) => problems.push(m);
const warn = (m) => warnings.push(m);

// ---------------------------------------------------------------- 收集文件

function walk(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const rel = full.slice(base.length + 1).split('\\').join('/');
    if (statSync(full).isDirectory()) out.push(...walk(full, base));
    else out.push({ rel, full });
  }
  return out;
}

// ---------------------------------------------------------------- 校验

const manifestPath = join(EXT, 'manifest.json');
if (!existsSync(manifestPath)) {
  console.error('找不到 extension/manifest.json');
  process.exit(1);
}
const manifestRaw = readFileSync(manifestPath, 'utf8');
let manifest;
try {
  manifest = JSON.parse(manifestRaw);
} catch (e) {
  console.error('manifest.json 不是合法 JSON：' + e.message);
  process.exit(1);
}

if (manifest.manifest_version !== 3) fail('manifest_version 必须是 3，当前是 ' + manifest.manifest_version);
if (manifest.update_url) fail('manifest 里不能有 update_url（商店自己管更新）');
if (!/^\d+(\.\d+){0,3}$/.test(String(manifest.version || ''))) {
  fail('version 必须是 1–4 段数字，当前是 ' + JSON.stringify(manifest.version));
}
if (!manifest.name) fail('缺少 name');
if (!manifest.description) fail('缺少 description');
if (String(manifest.description || '').length > 132 && !String(manifest.description).startsWith('__MSG_')) {
  warn('description 超过 132 字符，商店列表里会被截断');
}

// 被引用的文件必须存在
const referenced = [];
const addRef = (p) => { if (typeof p === 'string' && p) referenced.push(p); };
for (const p of Object.values(manifest.icons || {})) addRef(p);
for (const p of Object.values((manifest.action && manifest.action.default_icon) || {})) addRef(p);
addRef(manifest.side_panel && manifest.side_panel.default_path);
addRef(manifest.background && manifest.background.service_worker);
for (const cs of manifest.content_scripts || []) for (const p of cs.js || []) addRef(p);
addRef(manifest.options_page);
addRef(manifest.options_ui && manifest.options_ui.page);
for (const p of referenced) {
  if (!existsSync(join(EXT, p))) fail('manifest 引用的文件不存在：' + p);
}

// _locales：任一 locale 缺 key，Chrome 会在加载时报错
const msgKeys = [...manifestRaw.matchAll(/__MSG_([A-Za-z0-9_]+?)__/g)].map((m) => m[1]);
const localesDir = join(EXT, '_locales');
if (msgKeys.length && !manifest.default_locale) fail('manifest 用了 __MSG_ 但没写 default_locale');
if (manifest.default_locale) {
  if (!existsSync(localesDir)) fail('写了 default_locale 但没有 _locales 目录');
  else {
    const locales = readdirSync(localesDir).filter((n) => statSync(join(localesDir, n)).isDirectory());
    if (!locales.includes(manifest.default_locale)) fail('_locales 里没有默认语言目录 ' + manifest.default_locale);
    for (const loc of locales) {
      const file = join(localesDir, loc, 'messages.json');
      if (!existsSync(file)) { fail('_locales/' + loc + ' 缺少 messages.json'); continue; }
      let msgs;
      try { msgs = JSON.parse(readFileSync(file, 'utf8')); }
      catch (e) { fail('_locales/' + loc + '/messages.json 不是合法 JSON：' + e.message); continue; }
      for (const key of new Set(msgKeys)) {
        if (!msgs[key] || typeof msgs[key].message !== 'string') fail('_locales/' + loc + ' 缺少 key：' + key);
      }
    }
  }
}

// 远程代码迹象（MV3 硬性禁止）
const files = walk(EXT);
for (const f of files) {
  if (!/\.(js|mjs)$/.test(f.rel)) continue;
  const code = readFileSync(f.full, 'utf8');
  for (const [re, what] of [
    [/\beval\s*\(/, 'eval('],
    [/new\s+Function\s*\(/, 'new Function('],
    [/document\.write\s*\(/, 'document.write('],
    [/import\s*\(\s*(?!['"`]\.)/, '动态 import()']
  ]) {
    if (re.test(code)) warn(f.rel + ' 里出现 ' + what + '，远程代码审核会重点看');
  }
  if (/https?:\/\//.test(code) && !/127\.0\.0\.1|github\.com|w3\.org|schemas|example\.com/.test(code)) {
    // 只是提示：桥只允许访问回环地址
    const m = code.match(/https?:\/\/[^\s'"`)]+/g) || [];
    const external = [...new Set(m)].filter((u) => !/127\.0\.0\.1|localhost|w3\.org|example\.com/.test(u));
    if (external.length) warn(f.rel + ' 里出现外部地址：' + external.slice(0, 3).join(', '));
  }
  if (/\.(js|mjs)$/.test(f.rel)) {
    const bad = f.rel.split('/').some((seg) => /[^\x20-\x7E]/.test(seg));
    if (bad) warn('文件名含非 ASCII 字符：' + f.rel);
  }
}

// ---------------------------------------------------------------- ZIP 写入

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosTime(d) {
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  return { date, time };
}

function buildZip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.rel, 'utf8');
    const raw = readFileSync(e.full);
    const crc = crc32(raw);
    const deflated = deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const body = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const { date, time } = dosTime(statSync(e.full).mtime);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(time, 10);
    lh.writeUInt16LE(date, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, body);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);

    offset += lh.length + nameBuf.length + body.length;
  }

  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralBuf, eocd]);
}

// ---------------------------------------------------------------- 输出

const rawBytes = files.reduce((n, f) => n + statSync(f.full).size, 0);

/** 把 __MSG_x__ 解析成默认语言里的真实文案，只用于日志好看 */
function resolveMsg(value) {
  const m = String(value || '').match(/^__MSG_([A-Za-z0-9_]+?)__$/);
  if (!m || !manifest.default_locale) return String(value || '');
  try {
    const msgs = JSON.parse(readFileSync(join(localesDir, manifest.default_locale, 'messages.json'), 'utf8'));
    return (msgs[m[1]] && msgs[m[1]].message) || String(value);
  } catch (_) {
    return String(value);
  }
}

console.log('扩展：' + files.length + ' 个文件，' + (rawBytes / 1024).toFixed(1) + ' KB');
console.log('清单：' + resolveMsg(manifest.name) + ' v' + manifest.version + ' · 默认语言 ' + (manifest.default_locale || '(无)'));

for (const w of warnings) console.log('  ! ' + w);
if (problems.length) {
  for (const p of problems) console.log('  ✗ ' + p);
  console.log('\n校验未通过，共 ' + problems.length + ' 个问题。');
  process.exit(1);
}
console.log('  ✓ 校验通过');

if (!NO_ZIP) {
  mkdirSync(OUT, { recursive: true });
  const zipPath = join(OUT, 'navi-extension-' + manifest.version + '.zip');
  const buf = buildZip(files);
  writeFileSync(zipPath, buf);
  console.log('  ✓ 已打包 ' + zipPath + '（' + (buf.length / 1024).toFixed(1) + ' KB）');
  console.log('\n下一步：把这个 zip 传到 Chrome Web Store 或 Partner Center。');
}
