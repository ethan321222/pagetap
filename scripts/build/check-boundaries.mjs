#!/usr/bin/env node
/**
 * 模块边界检查 —— 把仓库约定变成可执行的检查：
 *
 *   1. apps/* 之间禁止相互引用（apps/cli 不得 import apps/server，反之亦然）；
 *   2. packages/* 不得引用 apps/*（依赖方向只能是 apps → packages）；
 *   3. 唯一允许同时看到多个 app 的是 scripts/build/（组合根，不在扫描范围）。
 *
 *   node scripts/build/check-boundaries.mjs
 *
 * 仅做静态扫描（import / export-from / 动态 import / require 的字符串字面量），
 * 不依赖 TypeScript 编译器，毫秒级完成，适合挂进 verify。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

const SCAN_EXT = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.jsx']);
const SPECIFIER_PATTERNS = [
  // import x from '...' / export { x } from '...' / import type { x } from '...'
  /\bfrom\s*['"]([^'"\n]+)['"]/g,
  // import '...'（副作用导入）
  /\bimport\s*['"]([^'"\n]+)['"]/g,
  // import('...') / require('...')
  /\b(?:import|require)\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
];

/** 发现模块：apps/* 与 packages/* 下带 package.json 的目录。 */
function discoverModules() {
  const modules = [];
  for (const group of ['apps', 'packages']) {
    const groupDir = path.join(ROOT, group);
    if (!fs.existsSync(groupDir)) continue;
    for (const entry of fs.readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const root = path.join(groupDir, entry.name);
      const pkgFile = path.join(root, 'package.json');
      if (!fs.existsSync(pkgFile)) continue;
      let name = entry.name;
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
        if (typeof pkg.name === 'string' && pkg.name) name = pkg.name;
      } catch {
        /* 包名解析失败就用目录名 */
      }
      modules.push({ kind: group === 'apps' ? 'app' : 'package', dir: root.replace(/\\/g, '/'), name });
    }
  }
  return modules;
}

/** 相对路径归属的模块：取最长前缀匹配。 */
function moduleOfPath(absPath, modules) {
  const normalized = absPath.replace(/\\/g, '/');
  let best = null;
  for (const m of modules) {
    if (normalized === m.dir || normalized.startsWith(m.dir + '/')) {
      if (!best || m.dir.length > best.dir.length) best = m;
    }
  }
  return best;
}

/** 裸包名归属的模块（@scope/name/sub → @scope/name；name/sub → name）。 */
function moduleOfBare(specifier, modules) {
  for (const m of modules) {
    if (specifier === m.name || specifier.startsWith(m.name + '/')) return m;
  }
  return null;
}

function listFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else if (SCAN_EXT.has(path.extname(entry.name))) out.push(full);
  }
  return out;
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function ruleFor(source, target) {
  if (!target || source === target) return null;
  if (source.kind === 'app' && target.kind === 'app') return 'apps 之间禁止相互引用（组合只允许在 scripts/build）';
  if (source.kind === 'package' && target.kind === 'app') return 'packages 不得引用 apps（依赖方向只能是 apps → packages）';
  return null;
}

function main() {
  const modules = discoverModules();
  const violations = [];

  for (const source of modules) {
    const files = [...listFiles(path.join(source.dir, 'src')), ...listFiles(path.join(source.dir, 'scripts'))];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      for (const pattern of SPECIFIER_PATTERNS) {
        pattern.lastIndex = 0;
        let match;
        while ((match = pattern.exec(text)) !== null) {
          const specifier = match[1];
          const target = specifier.startsWith('.')
            ? moduleOfPath(path.resolve(path.dirname(file), specifier), modules)
            : moduleOfBare(specifier, modules);
          const reason = ruleFor(source, target);
          if (!reason) continue;
          violations.push({
            file: path.relative(ROOT, file).replace(/\\/g, '/'),
            line: lineOf(text, match.index),
            specifier,
            reason,
          });
        }
      }
    }
  }

  const appCount = modules.filter((m) => m.kind === 'app').length;
  const pkgCount = modules.length - appCount;
  if (violations.length === 0) {
    console.log(`boundaries ok — ${appCount} app(s), ${pkgCount} package(s), 0 violation(s)`);
    return 0;
  }
  console.error(`boundaries: ${violations.length} violation(s)`);
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line}  →  ${v.specifier}\n    ${v.reason}`);
  }
  return 1;
}

process.exit(main());
