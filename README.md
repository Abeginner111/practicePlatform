# 标注试题中转站

一个只做跳转的入口页，把标注试题的静态页面收在一处。双击 `标注试题中转站.html` 即可打开，不需要起服务器。

## 目录结构

```
标注试题中转站/
├─ index.html                            跳转页（GitHub Pages 根路径用，自动跳到入口页）
├─ 标注试题中转站.html                    入口页（链接列表 + 管理功能）
├─ README.md                             本说明
└─ tests/                                每个试题一个独立目录
   ├─ 3d-box-annotation/                 3D 边界框标注 · 纯点云
   │  ├─ index.html                      页面入口，所有引用都是 ./ 相对路径
   │  ├─ vendor/                         three.min.js / OrbitControls / TransformControls
   │  ├─ js/                             app.js
   │  ├─ data/                           frames_data.js、sample.pcd
   │  └─ docs/                           README、标注指南
   └─ 3d-pointcloud-segmentation/        点云分割 · 8 帧裁剪
      ├─ index.html
      ├─ vendor/                         three.min.js / OrbitControls
      ├─ js/                             app.js
      ├─ data/                           frames_data_cut100.js、ground_truth.js、sample.pcd
      └─ docs/                           README、标注指南
```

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

- 这两个页面用的是普通 `<script>` 标签加载，没有模块加载或 `fetch`，所以 `file://` 双击打开可以正常工作。
- `data/` 下是体量较大的点云数据（合计约 107 MB），首次打开会读几秒，属正常。
- 页面只能用相对路径引用同目录下的资源；如果整体搬走，请连同所在目录一起搬，不要只挪 `index.html`。

## 在线访问

GitHub Pages：https://abeginner111.github.io/practicePlatform/

仓库：https://github.com/Abeginner111/practicePlatform （源仓库另有一份在 Gitee）

根目录的 `index.html` 只是跳转页，把 Pages 根路径转到 `标注试题中转站.html`；`.nojekyll` 用来跳过 Jekyll 处理，保证 `tests/` 等目录原样发布。
