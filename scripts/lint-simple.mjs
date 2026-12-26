import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// 扫描前端与后端源码；空骨架时也能通过，实现落地后约束自动生效。
function collect(dir, exts) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .filter((f) => typeof f === 'string' && exts.some((e) => f.endsWith(e)))
    .map((f) => join(dir, f));
}

const files = [
  ...collect('frontend/src', ['.ts', '.tsx']),
  ...collect('backend/app', ['.py']),
];
let errors = 0;
const fail = (file, line, msg) => {
  console.error(`${file}:${line}: ${msg}`);
  errors += 1;
};

// 分层契约（见 docs/10-architecture/架构总览.md 与红线与约束.md）：文件存在才检查。
// 前端：只有 api.ts 允许 fetch；App.tsx 不许直连 fetch；不许依赖后端。
// 后端：只有 storage.py 允许写盘；main.py 不许直连文件 IO；不许依赖前端。
const FETCH_ONLY = 'frontend/src/api.ts';

for (const file of files) {
  const norm = file.replace(/\\/g, '/');
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  const isFrontend = norm.startsWith('frontend/');

  lines.forEach((line, i) => {
    const n = i + 1;
    if (line.includes('debugger')) fail(file, n, '禁止 debugger');
    if (/[ \t]+$/.test(line)) fail(file, n, '行尾有多余空白');
    if (line.includes('console.log')) fail(file, n, '禁止 console.log');

    if (isFrontend) {
      if (/\bfetch\s*\(/.test(line) && norm !== FETCH_ONLY) {
        fail(file, n, 'API 调用统一收口到 frontend/src/api.ts');
      }
      if (/\.\.\/.*backend/.test(line)) {
        fail(file, n, '前端不许依赖 backend/');
      }
    } else {
      if (/\b(open\(|Path\(|\bpathlib\b)/.test(line) && norm !== 'backend/app/storage.py') {
        fail(file, n, '文件读写统一收口到 backend/app/storage.py');
      }
      if (/\.\.\/.*frontend/.test(line)) {
        fail(file, n, '后端不许依赖 frontend/');
      }
      if (norm === 'backend/app/storage.py' && /\b(Request|HTTPException|FastAPI)\b/.test(line)) {
        fail(file, n, 'storage.py 不许碰 HTTP 请求对象');
      }
    }
  });

  if (!text.endsWith('\n')) fail(file, 1, '文件末尾缺少换行');
}

if (errors > 0) {
  process.exit(1);
}
console.log('lint ok');
