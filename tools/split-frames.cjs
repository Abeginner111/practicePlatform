/**
 * 把一个内联的 window.PCD_FRAMES 单文件，拆成「清单 + 每帧一个文件」。
 *
 * 用法：
 *   node tools/split-frames.cjs <源文件.js> <输出目录> [srcPrefix]
 *
 * 例：
 *   node tools/split-frames.cjs tests/3d-box-annotation/data/frames_data.js \
 *        tests/3d-box-annotation/data/frames ./data/frames/
 *
 * 产出（输出目录内）：
 *   manifest.js   window.PCD_FRAME_TOTAL + window.PCD_FRAMES[{name, __src}]
 *   f00.js …      每帧一份 window.PCD_FRAMES[i].base64 = "..."
 *
 * srcPrefix 是 __src 的前缀，必须相对 **index.html**（页面里注入 script 时按
 * 文档路径解析），默认 ./data/frames/。可以重复执行，用于更换数据后重新切分。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const args = process.argv.slice(2);
const input = args[0];
const outDir = args[1];
const srcPrefix = args[2] || './data/frames/';

if (!input || !outDir) {
  console.error('用法: node tools/split-frames.cjs <源文件.js> <输出目录> [srcPrefix]');
  process.exit(1);
}
if (!fs.existsSync(input)) {
  console.error('找不到源文件: ' + input);
  process.exit(1);
}

const code = fs.readFileSync(input, 'utf8');
const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: input, timeout: 300000 });

const frames = sandbox.window.PCD_FRAMES;
if (!Array.isArray(frames) || !frames.length) {
  console.error('源文件里没有 window.PCD_FRAMES 数组');
  process.exit(2);
}

fs.mkdirSync(outDir, { recursive: true });

const manifest = [];
let totalBytes = 0;
frames.forEach((frame, i) => {
  if (!frame || typeof frame.base64 !== 'string' || !frame.base64) {
    console.error('第 ' + i + ' 帧缺少 base64 字段，中止');
    process.exit(3);
  }
  const file = 'f' + String(i).padStart(2, '0') + '.js';
  const body =
    '/* 第 ' +
    (i + 1) +
    ' 帧 · ' +
    (frame.name || '') +
    ' · 由 tools/split-frames.cjs 生成，勿手改 */\n' +
    'window.PCD_FRAMES[' +
    i +
    '].base64="' +
    frame.base64 +
    '";\n';
  fs.writeFileSync(path.join(outDir, file), body, 'utf8');
  totalBytes += Buffer.byteLength(body);
  manifest.push({ name: frame.name || 'frame-' + i, src: srcPrefix + file });
  console.log(
    '  ' + file.padEnd(8) + String((body.length / 1048576).toFixed(2)).padStart(8) + ' MB  ' + (frame.name || ''),
  );
});

const head =
  '/* 帧清单 · 由 tools/split-frames.cjs 生成，勿手改 */\n' +
  'window.PCD_FRAME_TOTAL = ' +
  frames.length +
  ';\n' +
  'window.PCD_FRAMES = [\n' +
  manifest
    .map(
      (m) =>
        '  { name: ' + JSON.stringify(m.name) + ', __src: ' + JSON.stringify(m.src) + ' }',
    )
    .join(',\n') +
  '\n];\n';

fs.writeFileSync(path.join(outDir, 'manifest.js'), head, 'utf8');

console.log('共 ' + frames.length + ' 帧，写出 ' + (totalBytes / 1048576).toFixed(2) + ' MB');
console.log('manifest.js ' + head.length + ' 字节 → ' + path.join(outDir, 'manifest.js'));
