# 标注试题中转站

一个只做跳转的入口页，把标注试题的静态页面收在一处。双击 `index.html` 即可打开，不需要起服务器。

## 目录结构

```
标注试题中转站/
├─ index.html                            入口页（链接列表 + 管理功能）
├─ README.md                             本说明
├─ tools/
│  └─ split-frames.cjs                   把内联的单文件帧数据拆成 manifest + 逐帧文件
└─ tests/                                每个试题一个独立目录
   ├─ 3d-box-annotation/                 3D 边界框标注 · 纯点云
   │  ├─ index.html                      页面入口，所有引用都是 ./ 相对路径
   │  ├─ vendor/                         three.min.js / OrbitControls / TransformControls
   │  ├─ js/                             app.js
   │  ├─ data/                           frames/（按帧拆开的数据）、sample.pcd
   │  └─ docs/                           README、标注指南
   └─ 3d-pointcloud-segmentation/        点云分割 · 8 帧裁剪
      ├─ index.html
      ├─ vendor/                         three.min.js / OrbitControls
      ├─ js/                             app.js
      ├─ data/                           frames/（按帧拆开的数据）、ground_truth.js、sample.pcd
      └─ docs/                           README、标注指南
   └─ rural-road-segmentation/           乡村道路分割 · 多边形试标
      └─ index.html                      单文件自包含（15 张样本图内联为 data URI，无需服务器）
```

## 数据是按帧加载的

两个试题页的点云数据都不再是一个几十 MB 的单文件，而是拆成「清单 + 每帧一个文件」：

```
data/frames/
├─ manifest.js      只含帧数、帧名和每帧脚本地址，几百字节
├─ f00.js           第 1 帧（完整 PCD 的 base64）
├─ f01.js
└─ ...
```

页面打开时只加载 `manifest.js` 和第 1 帧，点云立刻出来；其余帧在后台顺序下载、解析，同时把已解析帧的 base64 字符串释放掉。加载期间顶部帧数显示 `1/8`、页脚提示「正在加载帧 N/8」，可以先用已到的帧标注，补齐后再自由切换。

三个注意点：

- 帧文件必须和 `index.html` 保持相对位置，manifest 里的脚本地址是相对页面写的（`./data/frames/f00.js`）。
- 后台补齐是「顺序」的，先来先解析，避免同时解码多帧把主线程卡住。
- 只加载 `manifest.js` 而不给逐帧文件，会停在「未加载点云」。

### 重新拆分数据

拿到旧格式（`window.PCD_FRAMES = [{ name, base64 }, ...]`）的数据文件时，用 Node 跑一次：

```bash
node tools/split-frames.cjs <源数据.js> <输出目录> [脚本地址前缀]
```

例如：

```bash
node tools/split-frames.cjs tests/3d-box-annotation/data/frames_data.js tests/3d-box-annotation/data/frames ./data/frames/
```

会生成 `manifest.js` + `f00.js…fNN.js`。然后把 `index.html` 里的

```html
<script src="./data/frames_data.js"></script>
```

换成

```html
<script src="./data/frames/manifest.js"></script>
```

`js/app.js` 里只要 `loadBuiltinFrames` 支持按帧懒加载（两个工具已改好），就会自动走「先第 1 帧、后台补齐」的路径；如果数据是整份内联的老格式，仍回落到一次性加载。

## 入口页怎么用

- 点条目在新标签页打开对应试题页。
- 右上角「管理」：可编辑名称与地址、复制地址、删除、新增入口。
- 填的地址可以是完整链接（`https://...`），也可以是相对路径（`tests/xxx/index.html`）。
- 改动只保存在本机浏览器（localStorage），不上传、不联网；换浏览器或清缓存会回到默认两条。

## 新增一个试题页

1. 在 `tests/` 下新建目录，用英文短横线命名，如 `tests/2d-image-box/`。
2. 页面命名为 `index.html`，静态资源按 `vendor/`、`js/`、`data/`、`docs/` 分开放，引用写 `./` 相对路径。
3. 回到入口页点「管理」→「新增入口」，地址填 `tests/2d-image-box/index.html`，保存。

## 注意

- 这两个页面用的是普通 `<script>` 标签加载，没有模块加载或 `fetch`，所以 `file://` 双击打开可以正常工作。按帧懒加载也是往 `<head>` 里插 `<script>`，同样适用于双击打开。
- 用 `file://` 直接打开时，浏览器的脚本加载是同步阻塞的，首帧会稍慢一点；走 http（本地或 Pages）时首帧更快。
- 页面只能用相对路径引用同目录下的资源；如果整体搬走，请连同所在目录一起搬，不要只挪 `index.html`。

## 在线访问

GitHub Pages：https://abeginner111.github.io/practicePlatform/

仓库：https://github.com/Abeginner111/practicePlatform （源仓库另有一份在 Gitee）

根目录的 `index.html` 就是入口页，Pages 直接以仓库根目录发布；`.nojekyll` 用来跳过 Jekyll 处理，保证 `tests/` 等目录原样发布。
