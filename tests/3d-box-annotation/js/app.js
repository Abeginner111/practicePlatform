/**
 * 3D 点云标注 · Annotate3D.vue 移植独立版
 * UI/交互对照 annotation-platform Annotate3D.vue；后端改为本地 PCD + JSON 导入导出
 */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const MIN_BOX_SIZE = 0.1;
  const SUB_VIEW_FRUSTUM = 60;
  const POINT_SIZE_MIN = 0.01;
  const POINT_SIZE_MAX = 0.3;
  const POINT_SIZE_STEP = 0.01;
  const ROT_HANDLE_RADIUS = 0.1;
  const ROT_HANDLE_GAP = 0.35;
  const HANDLE_LAYER = 3;
  /** 朝向指示箭头：仅主视图相机 enable，三视图不显示 */
  const ORIENT_LAYER = 4;
  /** 3D 框浮动标签：仅主视图相机 enable，三视图不显示 */
  const LABEL_LAYER = 5;
  /** 旋转中心靶心：仅主视图相机 enable，三视图不显示 */
  const ORIGIN_LAYER = 6;
  /** 浮动标签目标屏幕高度占比（不随相机距离/框尺寸变化） */
  const LABEL_SCREEN_H = 0.0225;
  /** 旋转中心靶心目标屏幕高度占比 */
  const ORIGIN_SCREEN_H = 0.04;
  const GIZMO_SIZE = 0.45;
  const DEFAULT_DRAW_DEPTH = 2.5;
  /** 绘制时估算地面高度向外扩的搜索余量（米），保证房顶/树冠下方也能取到真实地面 */
  const GROUND_SEARCH_MARGIN = 2;
  const SETTINGS_KEY = "annotate3d_local_settings";

  /**
   * 标签表：按《纯点云3D边界框标注指南_V2》
   * id 与指南序号对齐；other 不再标注故不入绘制列表
   */
  const DEFAULT_LABELS = [
    { id: 1, name: "行人 person", color: "#ff6b9d", hotkey: "1", minPts: 5 },
    { id: 2, name: "二轮车 rider", color: "#4ade80", hotkey: "2", minPts: 5 },
    {
      id: 3,
      name: "三轮车 tricyclist",
      color: "#2dd4bf",
      hotkey: "3",
      minPts: 100,
    },
    { id: 4, name: "汽车 car", color: "#60a5fa", hotkey: "4", minPts: 100 },
    {
      id: 5,
      name: "警车 policeCar",
      color: "#818cf8",
      hotkey: "5",
      minPts: 100,
    },
    {
      id: 6,
      name: "救护车 ambulance",
      color: "#f472b6",
      hotkey: "6",
      minPts: 100,
    },
    {
      id: 7,
      name: "消防车 fireTruck",
      color: "#fb7185",
      hotkey: "7",
      minPts: 100,
    },
    {
      id: 8,
      name: "洒水车 sprinkler",
      color: "#38bdf8",
      hotkey: "8",
      minPts: 100,
    },
    {
      id: 9,
      name: "客车卡车 truck",
      color: "#fbbf24",
      hotkey: "9",
      minPts: 100,
    },
    {
      id: 11,
      name: "工程车 constructVehicle",
      color: "#a3e635",
      // Q/E 已被全局用于上一帧/下一帧，改用不冲突的逗号键（类别格角标自动同步）
      hotkey: ",",
      minPts: 100,
    },
    {
      id: 12,
      name: "叉车 forklift",
      color: "#c084fc",
      hotkey: "w",
      minPts: 100,
    },
    {
      id: 13,
      name: "异形车 outlierCar",
      color: "#f97316",
      // 同上：E 被全局用于下一帧，改用句点键
      hotkey: ".",
      minPts: 100,
    },
    {
      id: 14,
      name: "交通锥 trafficCone",
      color: "#facc15",
      hotkey: "r",
      minPts: 5,
    },
  ];

  /** 参考尺寸 长×宽×高 (m) —— 指南第三部分；长沿本地 X，宽沿 Y，高沿 Z 约定见平台绘制 */
  const SIZE_REF = {
    1: [
      { name: "儿童", l: 0.4, w: 0.4, h: 1.3 },
      { name: "成人", l: 0.5, w: 0.5, h: 1.8 },
    ],
    2: [{ name: "自行车/摩托/电动", l: 1.5, w: 0.4, h: 1.0 }],
    3: [{ name: "三轮/巡逻", l: 2.5, w: 1.4, h: 1.2 }],
    4: [
      { name: "轿车", l: 4.5, w: 1.8, h: 1.5 },
      { name: "SUV", l: 4.8, w: 1.9, h: 1.8 },
      { name: "MPV", l: 5.4, w: 2.0, h: 1.85 },
      { name: "Van", l: 3.9, w: 1.6, h: 1.95 },
    ],
    6: [{ name: "救护车", l: 5.8, w: 2.0, h: 2.6 }],
    8: [
      { name: "大型", l: 8.5, w: 2.5, h: 3.0 },
      { name: "小型", l: 4.0, w: 2.0, h: 1.89 },
    ],
    9: [{ name: "客车/货车", l: 12, w: 2.5, h: 3.5 }],
    11: [{ name: "挖掘机等", l: 6, w: 2.5, h: 4.0 }],
    12: [{ name: "叉车", l: 4, w: 2, h: 3 }],
    13: [{ name: "异形", l: 3, w: 1.5, h: 2.5 }],
    14: [
      { name: "交通锥", l: 0.35, w: 0.35, h: 0.5 },
      { name: "防护柱", l: 0.2, w: 0.2, h: 0.5 },
    ],
  };

  /** 本地属性分类（对照指南：遮挡/截断补全） */
  const ATTRIBUTE_CATEGORIES = [
    { id: 1, name: "遮挡", options: "无,部分,严重" },
    { id: 2, name: "截断补全", options: "无,已按尺寸表补全" },
    { id: 3, name: "骑乘状态", options: "人车整体,仅人,推行分离,不适用" },
  ];

  // ===================== state =====================
  let loading = false;
  let tool = "select";
  let pointSize = 0.06;
  let colorByHeight = true;
  let pointColor = "#ffffff";
  let gridVisible = true;
  let axesVisible = true;
  let cameraPreset = "perspective";
  let drawDepth = DEFAULT_DRAW_DEPTH;
  /** 三视图显示开关 */
  let subViewsVisible = true;
  /** 3D 框浮动标签显示开关（默认所有框都显示） */
  let boxLabelsVisible = true;
  /** 主视图旋转中心靶心显示开关（默认开启，标记 controls.target） */
  let rotationOriginVisible = true;
  /** 悬停的子视图 key：top/front/side，无则 null */
  let hoverSubViewKey = null;
  /** Q/E 每次旋转步长（度） */
  let rotateStepDeg = 5;
  /** WASD 每次位移步长（米） */
  let moveStepM = 0.1;
  let selectedLabelId = null;
  let selectedAnnotationId = null;
  /** 选中记录所属帧：物体 id 跨帧重复，(id, frameIndex) 才唯一定位一条记录 */
  let selectedAnnotationFrame = null;
  let selectedTrackId = null;
  /** 撤销/重做：整批标注快照（对照模板 beginGesture） */
  const MAX_UNDO = 80;
  let undoStack = [];
  let redoStack = [];
  /** 欢迎/引导只弹一次 */
  const LS_WELCOME = "annotate3d_welcome_v1";
  const LS_TOUR = "annotate3d_tour_v1";
  let showAnnotationList = true;
  let showSettingsPanel = false;
  let showShortcuts = false;
  let showRangePanel = false;
  let reviewLocked = false;
  let playing = false;
  let playTimer = 0;
  let labelMenuOpen = false;
  /** 浮动标签看板唯一真相源：false=下拉态，true=独立浮动态 */
  let labelMenuFloating = false;
  /** 浮动看板矩形（会话内记忆，刷新重置） */
  let labelFloatRect = { x: 0, y: 0, w: 420, h: 320 };
  let annSeq = 0;
  let trackSeq = 0;
  let localTaskBase = 1000;

  /**
   * 当前选中轨迹在"空帧"上显示的虚线预览框。
   * 它不是真正的标注，只是按两侧关键帧插值算出的占位框：
   * 双击它或用它的坐标轴移动，就落地成该帧的关键帧。
   */
  let ghostBox = {
    group: null, // THREE.Group（虚线框体）
    handleFrame: null, // 红球手柄
    orientFrame: null, // 朝向箭头
    trackId: null, // 属于哪条轨迹
    frameIndex: null, // 显示在哪一帧
    box: null, // 插值出的 {position, rotation, scale}
  };
  /** 虚线框落地过程中，避免重复触发 */
  let ghostCommitting = false;

  /**
   * Alt + 拖坐标轴复制的待处理状态。
   * 拖动开始时记录原框姿态，首次真实位移再落地为副本，
   * 这样 Alt 只是点一下坐标轴、没有位移时不会凭空空生出一个框。
   */
  let altDup = null;

  /** frames: [{ name, task_id, index, positions, object }] */
  let frames = [];
  /** 内置数据的计划总帧数：按帧懒加载时由 manifest 先给出，用于显示 1/8 这类总数 */
  let framesTotal = 0;
  /** 装载批次号：换数据源时递增，让上一次的后台预加载自行退出 */
  let framesLoadToken = 0;
  let currentFrameIndex = 0;
  /** annotations: backend-like objects with group */
  let annotations = [];
  /** annotationsByTask: task_id -> ann[]（本地缓存，对照 sequence） */
  let annotationsByTask = {};

  let scene,
    camera,
    perspectiveCamera,
    orthographicCamera,
    renderer,
    controls,
    transformControls;
  let pointCloudGroup, annotationGroup;
  let raycaster, mouse;
  let subRaycaster, subMouse;
  let gridHelper, axesHelper, rotationOriginSprite;
  let drawLockPlane = null,
    drawStartPoint = null,
    drawPreview = null;
  /** 绘制时「足印内地面高度」的缓存，避免鼠标每次移动都全量扫点 */
  let drawGroundCache = null;
  /** 绘制时「整帧场景地面高度」的缓存 */
  let drawSceneGround = null;
  let drag = null,
    subDrag = null;

  const subViews = {
    top: { renderer: null, camera: null, container: null, clipAxis: 2 },
    front: { renderer: null, camera: null, container: null, clipAxis: 1 },
    side: { renderer: null, camera: null, container: null, clipAxis: 0 },
  };
  const subViewClipRanges = {
    top: { min: -100, max: 100 },
    front: { min: -100, max: 100 },
    side: { min: -100, max: 100 },
  };

  const measureState = { points: [], line: null, dots: [], distance: null };
  const contextMenu = {
    visible: false,
    x: 0,
    y: 0,
    annotationId: null,
    labelName: "",
  };
  let liveBoxPosition = null;
  let liveBoxSize = null;
  let gizmoSaveTimer = null;

  // ===================== toast / ui helpers =====================
  let toastTimer = 0;
  function toast(msg, ms) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), ms || 2200);
  }

  function setLoading(v) {
    loading = v;
    $("loadingOverlay").hidden = !v;
  }

  function getLabelColor(id) {
    const l = labels.find((x) => x.id === id);
    return l ? l.color : "#999";
  }
  function getLabelName(id) {
    const l = labels.find((x) => x.id === id);
    return l ? l.name : "Unknown";
  }
  let labels = DEFAULT_LABELS.slice();

  function parseOptions(options) {
    if (!options) return [];
    return String(options)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function getAttrValue(annId, catName) {
    const ann = getAnn(annId);
    if (!ann || !ann.attribute_values) return "";
    try {
      const vals = JSON.parse(ann.attribute_values);
      return vals[catName] || "";
    } catch {
      return "";
    }
  }

  function setAttrValue(annId, catName, opt) {
    if (guardReviewLock()) return;
    const ann = getAnn(annId);
    if (!ann) return;
    beginGesture();
    let vals = {};
    try {
      vals = JSON.parse(ann.attribute_values || "{}");
    } catch {
      vals = {};
    }
    vals[catName] = opt;
    ann.attribute_values = JSON.stringify(vals);
    toast(catName + " → " + opt, 1200);
    refreshBoxLabel(annId);
    refreshUI();
  }

  function guardReviewLock() {
    if (reviewLocked) {
      toast("审核锁已开启：请先解锁后再修改标注");
      return true;
    }
    return false;
  }

  // ===================== settings persistence =====================
  function saveSettings() {
    try {
      localStorage.setItem(
        SETTINGS_KEY,
        JSON.stringify({
          pointSize,
          colorByHeight,
          pointColor,
          gridVisible,
          axesVisible,
          boxLabelsVisible,
          rotationOriginVisible,
          cameraPreset,
          drawDepth,
          subViewsVisible,
          rotateStepDeg,
          moveStepM,
        }),
      );
    } catch (e) {
      /* ignore */
    }
  }
  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (d.pointSize != null) pointSize = d.pointSize;
      if (d.colorByHeight != null) colorByHeight = d.colorByHeight;
      if (d.pointColor) pointColor = d.pointColor;
      if (d.gridVisible != null) gridVisible = d.gridVisible;
      if (d.axesVisible != null) axesVisible = d.axesVisible;
      if (d.boxLabelsVisible != null) boxLabelsVisible = !!d.boxLabelsVisible;
      if (d.rotationOriginVisible != null)
        rotationOriginVisible = !!d.rotationOriginVisible;
      if (d.cameraPreset) cameraPreset = d.cameraPreset;
      if (d.drawDepth != null) drawDepth = d.drawDepth;
      if (d.subViewsVisible != null) subViewsVisible = !!d.subViewsVisible;
      if (d.rotateStepDeg != null) rotateStepDeg = Number(d.rotateStepDeg) || 5;
      if (d.moveStepM != null) moveStepM = Number(d.moveStepM) || 0.1;
    } catch (e) {
      /* ignore */
    }
  }

  // ===================== 撤销 / 重做（整表快照） =====================
  function snapshotAnnotations() {
    return JSON.stringify(
      annotations.map((a) => ({
        id: a.id,
        label_id: a.label_id,
        track_id: a.track_id,
        frame_index: a.frame_index,
        is_keyframe: a.is_keyframe,
        attribute_values: a.attribute_values,
        facing: facingFromAnn(a),
        data: a.data,
      })),
    );
  }

  function clearAnnotationVisuals() {
    annotations.forEach((a) => {
      ["group", "handleFrame", "orientFrame"].forEach((k) => {
        const obj = a[k];
        if (!obj) return;
        annotationGroup.remove(obj);
        obj.traverse((o) => {
          if (o.geometry) o.geometry.dispose();
          if (o.material) o.material.dispose();
        });
      });
    });
    annotations = [];
    selectedAnnotationId = null;
    selectedAnnotationFrame = null;
    transformControls.detach();
  }

  function restoreFromSnapshot(jsonStr) {
    hydrating = true;
    try {
      clearAnnotationVisuals();
      annotationsByTask = {};
      const list = JSON.parse(jsonStr) || [];
      list.forEach((item) => {
        let d = item.data;
        try {
          if (typeof d === "string") d = JSON.parse(d);
        } catch (e) {
          return;
        }
        if (!d || !d.position || !d.scale) return;
        const ann = createAnnotation(
          d.position,
          d.rotation || { x: 0, y: 0, z: 0 },
          d.scale,
          {
            id: item.id,
            facing: item.facing,
            frameIndex: item.frame_index,
            trackId: item.track_id,
            isKeyframe: !!item.is_keyframe,
            labelId: item.label_id,
          },
        );
        if (item.attribute_values) ann.attribute_values = item.attribute_values;
        if (item.id != null && item.id > annSeq) annSeq = item.id;
        if (ann.orientFrame) placeOrientFrame(ann.orientFrame, ann.group);
        if (ann.group) {
          ann.group.visible = ann.frame_index === currentFrameIndex;
          if (ann.handleFrame)
            ann.handleFrame.visible = ann.frame_index === currentFrameIndex;
          if (ann.orientFrame)
            ann.orientFrame.visible = ann.frame_index === currentFrameIndex;
        }
      });
      showFrame(currentFrameIndex);
    } finally {
      hydrating = false;
      saveNow(true);
    }
  }

  function beginGesture() {
    if (hydrating) return;
    undoStack.push(snapshotAnnotations());
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    redoStack = [];
    updateUndoButtons();
  }

  function undo() {
    if (!undoStack.length) {
      toast("没有可撤销的操作");
      return;
    }
    redoStack.push(snapshotAnnotations());
    restoreFromSnapshot(undoStack.pop());
    updateUndoButtons();
    toast("已撤销");
  }

  function redo() {
    if (!redoStack.length) {
      toast("没有可重做的操作");
      return;
    }
    undoStack.push(snapshotAnnotations());
    restoreFromSnapshot(redoStack.pop());
    updateUndoButtons();
    toast("已重做");
  }

  function updateUndoButtons() {
    if ($("btnUndo")) $("btnUndo").disabled = !undoStack.length;
    if ($("btnRedo")) $("btnRedo").disabled = !redoStack.length;
  }

  // ===================== 复制 / 下载 =====================
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function downloadText(text, filename, mime) {
    downloadBlob(
      new Blob([text], { type: mime || "text/plain;charset=utf-8" }),
      filename,
    );
  }

  function copyText(text, okMsg) {
    const done = () => toast(okMsg || "已复制到剪贴板");
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(done)
        .catch(() => fallbackCopy(text, done));
    } else fallbackCopy(text, done);
  }

  function fallbackCopy(text, done) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      done();
    } catch (e) {
      toast("复制失败");
    }
    document.body.removeChild(ta);
  }

  function buildJSONL() {
    const lines = annotations.map((a) =>
      JSON.stringify({
        annotation_type: "cuboid",
        label_id: a.label_id,
        label_name: getLabelName(a.label_id),
        track_id: a.track_id,
        frame_index: a.frame_index,
        frame_name: frames[a.frame_index] ? frames[a.frame_index].name : null,
        is_keyframe: a.is_keyframe,
        attribute_values: safeParse(a.attribute_values, {}),
        facing: facingFromAnn(a),
        orientation:
          ["front", "right", "back", "left"][facingFromAnn(a)] || "front",
        data: safeParse(a.data, {}),
      }),
    );
    return lines.join("\n") + (lines.length ? "\n" : "");
  }

  function safeParse(s, def) {
    try {
      return typeof s === "string" ? JSON.parse(s) : s;
    } catch (e) {
      return def;
    }
  }

  function buildReport() {
    const stats = computeBatchStats();
    const lines = [];
    lines.push("# 3D 点云标注试标报告");
    lines.push("");
    lines.push("> 生成时间：" + new Date().toLocaleString("zh-CN"));
    lines.push("> 标注员：" + (annotator || "（未填写）"));
    lines.push("> 数据源：内置 Scene_01 帧序列（本地）");
    lines.push("");
    lines.push("## 总览");
    lines.push("");
    lines.push("| 指标 | 值 |");
    lines.push("|------|-----|");
    lines.push("| 帧总数 | " + stats.total + " |");
    lines.push("| 完成帧（有标注或跳过） | " + stats.done + " |");
    lines.push("| 标注总数 | " + stats.totalObjects + " |");
    lines.push("| 轨迹数 | " + stats.tracks + " |");
    lines.push("| 关键帧数 | " + stats.keyframes + " |");
    lines.push("| 存疑帧 | " + stats.flagged + " |");
    lines.push("| 跳过帧 | " + stats.skipped + " |");
    lines.push("| 累计耗时 | " + fmtMs(stats.totalMs) + " |");
    lines.push("| 平均耗时/帧 | " + fmtMs(stats.avgMs) + " |");
    if (stats.throughput)
      lines.push("| 预估产能 | " + stats.throughput + " 帧/小时 |");
    lines.push("");
    lines.push("## 类别分布");
    lines.push("");
    lines.push("| 类别 | 目标数 |");
    lines.push("|------|--------|");
    stats.classCounts.forEach((c) => {
      lines.push("| " + c.name + " | " + c.n + " |");
    });
    lines.push("");
    lines.push("## 逐帧明细");
    lines.push("");
    lines.push("| # | 帧 | 标注 | 耗时 | 状态 | 备注 |");
    lines.push("|---|----|------|------|------|------|");
    frames.forEach((f, i) => {
      const m = frameMeta[f.name] || {};
      const n = annotations.filter((a) => a.frame_index === i).length;
      let st = "—";
      if (m.skipped) st = "跳过";
      else if (m.flagged) st = "存疑";
      else if (n) st = "有标注";
      lines.push(
        "| " +
          (i + 1) +
          " | " +
          f.name +
          " | " +
          n +
          " | " +
          fmtMs(m.activeMs || 0) +
          " | " +
          st +
          " | " +
          (m.note || "").replace(/\|/g, "\\|") +
          " |",
      );
    });
    lines.push("");
    lines.push("## 存疑与备注");
    lines.push("");
    let any = false;
    frames.forEach((f, i) => {
      const m = frameMeta[f.name] || {};
      if (!m.flagged && !m.note) return;
      any = true;
      lines.push("### 帧 " + (i + 1) + " · " + f.name);
      if (m.flagged) lines.push("- 标记：**存疑**");
      if (m.note) lines.push("- 备注：" + m.note);
      lines.push("");
    });
    if (!any) lines.push("（无）");
    lines.push("");
    lines.push("## 规则依据");
    lines.push("");
    lines.push(
      "《纯点云3D边界框标注指南 V2》：无 2D 图像；50m ROI；点数门槛 5/100；遮挡按尺寸表补全；误差 5cm / 15cm。",
    );
    lines.push("");
    return lines.join("\n");
  }

  function downloadReport() {
    downloadText(
      buildReport(),
      "annotate3d_trial_report.md",
      "text/markdown;charset=utf-8",
    );
    toast("试标报告已下载");
  }

  // ===================== 重置本帧 =====================
  function resetCurrentFrame() {
    const f = frames[currentFrameIndex];
    if (!f) return;
    const list = annotations.filter((a) => a.frame_index === currentFrameIndex);
    if (
      list.length &&
      !window.confirm(
        "将清空本帧全部 " +
          list.length +
          " 个标注（备注与存疑标记保留）。确认？",
      )
    )
      return;
    beginGesture();
    list.forEach((a) => {
      ["group", "handleFrame", "orientFrame"].forEach((k) => {
        const obj = a[k];
        if (!obj) return;
        annotationGroup.remove(obj);
        obj.traverse((o) => {
          if (o.geometry) o.geometry.dispose();
          if (o.material) o.material.dispose();
        });
      });
    });
    annotations = annotations.filter(
      (a) => a.frame_index !== currentFrameIndex,
    );
    selectedAnnotationId = null;
    selectedAnnotationFrame = null;
    const m = ensureFrameMeta(f.name);
    m.skipped = false;
    transformControls.detach();
    updateTimerText();
    refreshUI();
    scheduleSave();
    toast("已重置本帧");
  }

  // ===================== 欢迎 / 功能讲解 =====================
  function openWelcomeModal() {
    const body =
      '<div class="guide-note info"><span>本页为 <b>纯点云 3D 边界框</b> 试标工作台：无 2D 图像，仅依赖点云几何与多帧轨迹。</span></div>' +
      '<div class="rule-block"><h5>STEP 1 · 加载点云</h5><p>打开时自动加载内置 8 帧；也可用工具栏「打开点云」替换序列。</p></div>' +
      '<div class="rule-block"><h5>STEP 2 · 绘制与编辑</h5><p>顶栏选类别 → 绘制框；三视图边缘改尺寸、红球旋转；主视图 gizmo 平移。</p></div>' +
      '<div class="rule-block"><h5>STEP 3 · 轨迹与导出</h5><p>K 关键帧、T 补全轨迹；自检后导出 JSON；报告含备注与存疑。</p></div>' +
      '<div class="guide-note"><span>数据保存在浏览器本机，清除浏览器数据会丢失，请及时导出。</span></div>';
    openModal({
      title: "欢迎使用 3D 点云标注试标平台",
      body,
      foot:
        '<button type="button" class="btn ghost" data-modal-act="guide">查看标注规范</button>' +
        '<button type="button" class="btn primary" data-modal-act="tour">下一步：功能讲解</button>',
      actions: {
        guide: () => {
          closeModal();
          openGuideModal();
        },
        tour: () => {
          closeModal();
          openTourModal(0);
        },
      },
    });
  }

  const TOUR_STEPS = [
    {
      title: "加载与帧导航",
      desc: "左侧无样本列表；用底部帧条或 Q/E、Z/X 切换帧。空格在绘制/选择模式间切换。当前帧计时在舞台标题右侧。",
      keys: ["Q/E Z/X", "Space"],
    },
    {
      title: "绘制立方体",
      desc: "选择标签后点「绘制」，在主视图拖出框；深度默认 2.5m（可在工具菜单调整）。新建默认关键帧 ◆。",
      keys: ["1–9 / , W . R", "1"],
    },
    {
      title: "三视图编辑",
      desc: "选中框后：边缘拖动改尺寸，内部拖动平移，红球旋转。悬停子视图可用 Q/E 旋转、WASD 平移（步长可在设置里改）。",
      keys: ["Q/E", "WASD"],
    },
    {
      title: "轨迹与关键帧",
      desc: "K 设/消关键帧；T 在相邻关键帧间线性插值补全；C 复制到当前帧。",
      keys: ["K", "T", "C"],
    },
    {
      title: "质检与交付",
      desc: "右键框设遮挡/截断属性；「自检 / 导出」看校验；「统计」看分布；备注写在右栏底部，进入试标报告。",
      keys: ["右键", "H"],
    },
  ];

  let tourIndex = 0;

  function openTourModal(startIndex) {
    tourIndex = typeof startIndex === "number" ? startIndex : 0;
    renderTour();
  }

  function renderTour() {
    const total = TOUR_STEPS.length;
    if (tourIndex >= total) {
      try {
        localStorage.setItem(LS_TOUR, "1");
      } catch (e) {
        /* ignore */
      }
      openModal({
        title: "功能讲解完成",
        body: '<div class="guide-note info"><span>可以开始标注了。随时按 <b>H</b> 或点右上角「?」查看快捷键；「标注规范」含完整指南。</span></div>',
        foot: '<button type="button" class="btn primary" data-modal-act="close">开始标注</button>',
        actions: { close: closeModal },
      });
      return;
    }
    if (tourIndex < 0) tourIndex = 0;
    const step = TOUR_STEPS[tourIndex];
    const last = tourIndex >= total - 1;
    const dots = TOUR_STEPS.map(
      (_, i) =>
        '<i style="display:inline-block;width:6px;height:6px;border-radius:50%;background:' +
        (i === tourIndex ? "#5eead4" : "#2a3d52") +
        ';margin-right:4px"></i>',
    ).join("");
    const body =
      '<div class="tour-step-num" style="font-size:11px;color:var(--faint);margin-bottom:8px">功能讲解 ' +
      (tourIndex + 1) +
      " / " +
      total +
      "</div>" +
      '<h4 style="margin:0 0 8px;font-size:15px;color:var(--text)">' +
      esc(step.title) +
      "</h4>" +
      '<p style="margin:0 0 12px;font-size:12.5px;color:var(--text2);line-height:1.7">' +
      esc(step.desc) +
      "</p>" +
      (step.keys
        ? '<div style="display:flex;gap:12px;margin-bottom:12px;flex-wrap:wrap">' +
          step.keys
            .map((k) => '<span class="kbd">' + esc(k) + "</span>")
            .join("") +
          "</div>"
        : "") +
      '<div style="margin-top:14px">' +
      dots +
      "</div>";
    openModal({
      title: "功能讲解",
      body,
      foot:
        '<div class="spacer">' +
        dots +
        "</div>" +
        '<button type="button" class="btn ghost" data-modal-act="skip">跳过</button>' +
        (tourIndex > 0
          ? '<button type="button" class="btn ghost" data-modal-act="prev">上一步</button>'
          : "") +
        '<button type="button" class="btn primary" data-modal-act="next">' +
        (last ? "完成" : "下一步") +
        "</button>",
      actions: {
        skip: () => {
          try {
            localStorage.setItem(LS_TOUR, "1");
          } catch (e) {
            /* ignore */
          }
          closeModal();
        },
        prev: () => {
          tourIndex -= 1;
          renderTour();
        },
        next: () => {
          tourIndex += 1;
          renderTour();
        },
      },
    });
  }

  function maybeShowWelcome() {
    let seenW = null,
      seenT = null;
    try {
      seenW = localStorage.getItem(LS_WELCOME);
      seenT = localStorage.getItem(LS_TOUR);
    } catch (e) {
      /* ignore */
    }
    if (!seenW) {
      try {
        localStorage.setItem(LS_WELCOME, "1");
        // 同时标记讲解已处理：直接关闭欢迎窗后刷新不再被动弹出"功能讲解"。
        // 想看讲解的用户仍可通过欢迎窗的"下一步：功能讲解"主动进入。
        localStorage.setItem(LS_TOUR, "1");
      } catch (e) {
        /* ignore */
      }
      openWelcomeModal();
      return;
    }
    if (!seenT) openTourModal(0);
  }

  const DATA_KEY = "annotate3d_local_data_v1";
  let annotator = "";
  let frameMeta = {};
  let saveTimer = 0;
  let saveDirty = false;
  let lastSavedAt = 0;
  let hydrating = false;

  function ensureFrameMeta(name) {
    if (!frameMeta[name]) {
      frameMeta[name] = {
        flagged: false,
        skipped: false,
        note: "",
        activeMs: 0,
      };
    }
    return frameMeta[name];
  }

  function currentFrameMeta() {
    const f = frames[currentFrameIndex];
    if (!f) return null;
    return ensureFrameMeta(f.name);
  }

  function frameHasContent(name, fi) {
    const m = frameMeta[name];
    if (m && (m.flagged || m.skipped || m.note || m.activeMs)) return true;
    return annotations.some((a) => a.frame_index === fi);
  }

  /** 序列化：模板同构 —— 按帧名字典，只写有内容的帧 */
  function serializeState() {
    const out = {
      v: 1,
      annotator: annotator,
      frames: {},
      annSeq: annSeq,
      trackSeq: trackSeq,
      selectedTrackId: selectedTrackId,
      savedAt: Date.now(),
    };
    frames.forEach((f, fi) => {
      if (!frameHasContent(f.name, fi)) return;
      const m = frameMeta[f.name] || {
        flagged: false,
        skipped: false,
        note: "",
        activeMs: 0,
      };
      out.frames[f.name] = {
        skipped: !!m.skipped,
        flagged: !!m.flagged,
        note: m.note || "",
        activeMs: m.activeMs || 0,
        objects: annotations
          .filter((a) => a.frame_index === fi)
          .map((a) => ({
            id: a.id,
            label_id: a.label_id,
            track_id: a.track_id,
            is_keyframe: a.is_keyframe,
            attribute_values: a.attribute_values,
            facing: facingFromAnn(a),
            data: safeParse(a.data, null),
          })),
      };
    });
    return out;
  }

  function setSaveState(kind) {
    const el = $("saveState");
    const txt = $("saveText");
    if (!el || !txt) return;
    el.classList.remove("saving", "error");
    if (kind === "saving") {
      el.classList.add("saving");
      txt.textContent = "保存中…";
    } else if (kind === "error") {
      el.classList.add("error");
      txt.textContent = "本地保存失败";
    } else if (kind === "saved") {
      lastSavedAt = Date.now();
      const d = new Date();
      const pad = (n) => (n < 10 ? "0" + n : String(n));
      txt.textContent =
        "已自动保存 " +
        pad(d.getHours()) +
        ":" +
        pad(d.getMinutes()) +
        ":" +
        pad(d.getSeconds());
    } else {
      txt.textContent = "本地已就绪";
    }
  }

  /** 400ms 防抖（对照模板） */
  function scheduleSave() {
    if (hydrating) return;
    saveDirty = true;
    setSaveState("saving");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveNow(true), 400);
  }

  function saveNow(silent) {
    clearTimeout(saveTimer);
    saveTimer = 0;
    if (hydrating) return;
    try {
      localStorage.setItem(DATA_KEY, JSON.stringify(serializeState()));
      saveDirty = false;
      setSaveState("saved");
    } catch (e) {
      setSaveState("error");
      if (!silent)
        toast("本地保存失败：" + (e && e.message ? e.message : e), 3000);
    }
  }

  /** 旧格式（annotations 数组）→ 新 frames 字典 */
  function migrateLegacy(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (
      raw.frames &&
      typeof raw.frames === "object" &&
      !Array.isArray(raw.frames)
    )
      return raw;
    if (!Array.isArray(raw.annotations)) return null;
    const out = {
      v: 1,
      annotator: raw.annotator || "",
      frames: {},
      annSeq: raw.annSeq || 0,
      trackSeq: raw.trackSeq || 0,
      selectedTrackId: raw.selectedTrackId != null ? raw.selectedTrackId : null,
      savedAt: raw.savedAt || Date.now(),
    };
    const meta = raw.frameMeta || {};
    raw.annotations.forEach((item) => {
      const name = item.frame_name || "idx_" + item.frame_index;
      if (!out.frames[name]) {
        const m = meta[name] || {};
        out.frames[name] = {
          skipped: !!m.skipped,
          flagged: !!m.flagged,
          note: m.note || "",
          activeMs: m.activeMs || 0,
          objects: [],
        };
      }
      out.frames[name].objects.push({
        id: item.id,
        label_id: item.label_id,
        track_id: item.track_id,
        is_keyframe: item.is_keyframe,
        attribute_values: item.attribute_values,
        facing: item.facing != null ? item.facing : 0,
        data:
          typeof item.data === "string"
            ? safeParse(item.data, null)
            : item.data,
      });
    });
    return out;
  }

  function loadState() {
    let raw;
    try {
      raw = localStorage.getItem(DATA_KEY);
    } catch (e) {
      return false;
    }
    if (!raw) return false;
    let data;
    try {
      data = JSON.parse(raw);
    } catch (e) {
      return false;
    }
    data = migrateLegacy(data);
    if (!data || typeof data !== "object") return false;
    hydrating = true;
    try {
      annotator = typeof data.annotator === "string" ? data.annotator : "";
      if ($("annotatorInput")) $("annotatorInput").value = annotator;
      frameMeta = {};
      if (typeof data.annSeq === "number") annSeq = data.annSeq;
      if (typeof data.trackSeq === "number") trackSeq = data.trackSeq;
      if (data.selectedTrackId != null) selectedTrackId = data.selectedTrackId;
      let n = 0;
      const stored = data.frames || {};
      Object.keys(stored).forEach((name) => {
        const d = stored[name];
        if (!d || typeof d !== "object") return;
        frameMeta[name] = {
          skipped: !!d.skipped,
          flagged: !!d.flagged,
          note: typeof d.note === "string" ? d.note : "",
          activeMs:
            typeof d.activeMs === "number" && isFinite(d.activeMs)
              ? Math.max(0, d.activeMs)
              : 0,
        };
        const fi = frames.findIndex((f) => f.name === name);
        if (fi < 0) return;
        (Array.isArray(d.objects) ? d.objects : []).forEach((o) => {
          if (!o || !o.data || !o.data.position || !o.data.scale) return;
          if (o.label_id != null && !labels.some((l) => l.id === o.label_id))
            return;
          const ann = createAnnotation(
            o.data.position,
            o.data.rotation || { x: 0, y: 0, z: 0 },
            o.data.scale,
            {
              id: o.id,
              frameIndex: fi,
              trackId: o.track_id != null ? o.track_id : null,
              isKeyframe: !!o.is_keyframe,
              labelId: o.label_id != null ? o.label_id : DEFAULT_LABELS[0].id,
            },
          );
          if (o.id != null && o.id > annSeq) annSeq = o.id;
          if (o.attribute_values) ann.attribute_values = o.attribute_values;
          if (o.facing != null) setFacingOnAnn(ann, o.facing);
          if (ann.group) {
            ann.group.visible = fi === currentFrameIndex;
            if (ann.handleFrame)
              ann.handleFrame.visible = fi === currentFrameIndex;
            if (ann.orientFrame)
              ann.orientFrame.visible = fi === currentFrameIndex;
          }
          if (ann.orientFrame) placeOrientFrame(ann.orientFrame, ann.group);
          n++;
        });
      });
      if (n) {
        showFrame(currentFrameIndex);
        toast("已恢复本地标注 " + n + " 条");
      }
      setSaveState("saved");
      return true;
    } finally {
      hydrating = false;
      if (saveDirty) saveNow(true);
    }
  }

  // 帧计时（对照模板 startTimer）
  let timerHandle = 0;
  function startFrameTimer() {
    clearInterval(timerHandle);
    timerHandle = setInterval(() => {
      if (document.hidden) return;
      const f = frames[currentFrameIndex];
      if (!f) return;
      const m = ensureFrameMeta(f.name);
      m.activeMs = (m.activeMs || 0) + 1000;
      updateTimerText();
      if (m.activeMs % 30000 === 0) scheduleSave();
    }, 1000);
  }

  function fmtMs(ms) {
    const s = Math.floor((ms || 0) / 1000);
    const mm = String(Math.floor(s / 60)).padStart(2, "0");
    const ss = String(s % 60).padStart(2, "0");
    return mm + ":" + ss;
  }

  function updateTimerText() {
    const m = currentFrameMeta();
    if ($("timerText"))
      $("timerText").textContent = m ? fmtMs(m.activeMs) : "00:00";
    if ($("btnFlag")) {
      const on = !!(m && m.flagged);
      $("btnFlag").classList.toggle("flag-on", on);
      $("btnFlag").textContent = on ? "已存疑" : "存疑";
    }
    if ($("btnSkip")) {
      const on = !!(m && m.skipped);
      $("btnSkip").classList.toggle("skip-on", on);
      $("btnSkip").classList.toggle("active", on);
      $("btnSkip").textContent = on ? "已跳过 · 恢复" : "跳过本帧";
    }
  }

  function toggleFlagFrame() {
    const m = currentFrameMeta();
    if (!m) return;
    m.flagged = !m.flagged;
    scheduleSave();
    updateTimerText();
    refreshUI();
    toast(m.flagged ? "已标记存疑" : "已取消存疑", m.flagged ? 0 : 1600);
  }

  function toggleSkipFrame() {
    const m = currentFrameMeta();
    if (!m) return;
    if (m.skipped) {
      m.skipped = false;
      scheduleSave();
      updateTimerText();
      toast("已恢复本帧");
      return;
    }
    const list = annotations.filter((a) => a.frame_index === currentFrameIndex);
    if (list.length) {
      if (
        !window.confirm(
          "本帧已有 " + list.length + " 个标注，跳过将清空本帧标注。确认？",
        )
      )
        return;
      list.forEach((a) => {
        if (a.group) {
          annotationGroup.remove(a.group);
          a.group.traverse((o) => {
            if (o.geometry) o.geometry.dispose();
            if (o.material) o.material.dispose();
          });
        }
        if (a.handleFrame) annotationGroup.remove(a.handleFrame);
        if (a.orientFrame) annotationGroup.remove(a.orientFrame);
      });
      annotations = annotations.filter(
        (a) => a.frame_index !== currentFrameIndex,
      );
      if (selectedAnnotationId != null) {
        const sel = getAnn(selectedAnnotationId, selectedAnnotationFrame);
        if (!sel || sel.frame_index !== currentFrameIndex) {
          selectedAnnotationId = null;
          selectedAnnotationFrame = null;
        }
      }
    }
    m.skipped = true;
    scheduleSave();
    updateTimerText();
    refreshUI();
    toast("已标记本帧跳过", 0);
  }

  // ===================== 通用弹窗（对照模板 openModal） =====================
  function openModal(opts) {
    const ov = $("modalOverlay");
    const box = $("modalBox");
    if (!ov) return;
    $("modalTitle").textContent = opts.title || "";
    $("modalBody").innerHTML = opts.body || "";
    $("modalFoot").innerHTML =
      opts.foot ||
      '<button type="button" class="btn primary" data-modal-act="close">关闭</button>';
    box.classList.toggle("wide", !!opts.wide);
    ov.hidden = false;
    $("modalFoot")
      .querySelectorAll("[data-modal-act]")
      .forEach((btn) => {
        btn.onclick = () => {
          const act = btn.getAttribute("data-modal-act");
          if (opts.actions && opts.actions[act]) opts.actions[act]();
          else if (act === "close") closeModal();
        };
      });
    if (opts.onMount) opts.onMount();
  }

  function closeModal() {
    const ov = $("modalOverlay");
    if (ov) ov.hidden = true;
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  }

  function computeBatchStats() {
    const total = frames.length;
    let flagged = 0,
      skipped = 0,
      totalMs = 0,
      done = 0;
    frames.forEach((f) => {
      const m = frameMeta[f.name] || {
        flagged: false,
        skipped: false,
        activeMs: 0,
      };
      if (m.flagged) flagged++;
      if (m.skipped) skipped++;
      totalMs += m.activeMs || 0;
      const n = annotations.filter(
        (a) => a.frame_index === frames.indexOf(f),
      ).length;
      if (n > 0 || m.skipped) done++;
    });
    const classCounts = labels.map((l) => ({
      id: l.id,
      name: l.name,
      color: l.color,
      n: annotations.filter((a) => a.label_id === l.id).length,
    }));
    const tracks = getTrackList();
    const kfs = annotations.filter((a) => a.is_keyframe).length;
    const avgMs = total ? Math.round(totalMs / Math.max(1, total)) : 0;
    const throughput = avgMs > 5000 ? Math.round(3600000 / avgMs) : 0;
    // 类别覆盖：含该类别的帧数（对照模板「类别覆盖图像数」）
    const classCoverage = labels.map((l) => ({
      id: l.id,
      name: l.name,
      color: l.color,
      n: frames.filter((f, i) =>
        annotations.some((a) => a.frame_index === i && a.label_id === l.id),
      ).length,
    }));
    return {
      total,
      done,
      flagged,
      skipped,
      totalMs,
      avgMs,
      throughput,
      totalObjects: annotations.length,
      tracks: tracks.length,
      keyframes: kfs,
      classCounts: classCounts,
      classCoverage: classCoverage,
      avgPerImage: total ? annotations.length / total : 0,
      passRate: total ? done / total : 0,
    };
  }

  function openHelpModal() {
    const rows = [
      ["Q / E / Z / X", "上一帧 / 下一帧；悬停三视图时 Q/E 旋转选中框"],
      ["W A S D", "悬停三视图时平移选中框"],
      ["Space", "绘制 / 选择模式切换"],
      ["工具栏 ▶", "播放 / 暂停"],
      ["V", "选择工具"],
      ["M", "测量工具"],
      ["S", "工具菜单"],
      ["H / ?", "本帮助"],
      ["1–9 , W . R", "切换绘制类别并进入绘制"],
      ["K", "关键帧 ◆"],
      ["J", "人/车辆朝向（前/右/后/左，导出含 facing）"],
      ["T", "补全轨迹"],
      ["C", "复制到当前帧"],
      ["F", "适应视图"],
      ["Ctrl+Z / Y", "撤销 / 重做"],
      ["Del", "删除选中标注"],
      ["Esc", "退出绘制 / 清除测量 / 取消选中"],
      ["− / =", "点大小"],
    ];
    const body =
      '<p class="guide-lead">本页为 3D 点云立方体标注工作台：底部三视图可边缘缩放、红球旋转；数据自动保存在本机浏览器。</p>' +
      '<div class="guide-note info"><span>规则以「标注规范」内 V2 指南 + 平台补充细则为准；不完整处已按行业常识补全。</span></div>' +
      '<div class="grid-2">' +
      '<div class="rule-block"><h5>基础操作</h5><ul>' +
      "<li>顶栏选择标签 → 拖拽绘制立方体；选中后可 gizmo 平移。</li>" +
      "<li>子视图：边缘拖动改尺寸，内部拖动平移，红球旋转。</li>" +
      "<li>关键帧 ◆ +「补全轨迹」做线性插值（旋转最短弧）。</li>" +
      "</ul></div>" +
      '<div class="rule-block"><h5>存储</h5><ul>' +
      "<li>标注、存疑/跳过/备注、标注员、耗时写入 localStorage。</li>" +
      "<li>600ms 防抖自动保存；可导出 JSON / JSONL / 试标报告。</li>" +
      "<li>清除浏览器数据会丢失进度，请及时导出。</li>" +
      "</ul></div>" +
      "</div>" +
      '<div class="section-title">快捷键 <small>输入框聚焦时不生效</small></div>' +
      '<table class="data-table"><tbody>' +
      rows
        .map(
          (r) =>
            '<tr><td class="mono-cell" style="width:140px">' +
            esc(r[0]) +
            "</td><td>" +
            esc(r[1]) +
            "</td></tr>",
        )
        .join("") +
      "</tbody></table>";
    openModal({
      title: "使用说明与快捷键",
      body,
      foot:
        '<button type="button" class="btn ghost" data-modal-act="guide">标注规范</button>' +
        '<button type="button" class="btn primary" data-modal-act="close">关闭</button>',
      actions: {
        close: closeModal,
        guide: () => {
          closeModal();
          openGuideModal();
        },
      },
    });
  }

  const GUIDE_TABS = [
    { id: "core", name: "核心对象" },
    { id: "size", name: "尺寸补全" },
    { id: "confuse", name: "易混对照" },
    { id: "orient", name: "朝向与框" },
    { id: "qa", name: "质检与属性" },
  ];

  function openGuideModal(activeTab) {
    const tab = activeTab || "core";
    const sizeRows = [];
    Object.keys(SIZE_REF).forEach((id) => {
      const l = labels.find((x) => x.id === Number(id));
      if (!l) return;
      SIZE_REF[id].forEach((r, i) => {
        sizeRows.push(
          "<tr>" +
            (i === 0
              ? '<td rowspan="' +
                SIZE_REF[id].length +
                '">' +
                esc(l.name) +
                "</td>"
              : "") +
            "<td>" +
            esc(r.name) +
            "</td>" +
            '<td class="mono-cell">' +
            r.l +
            " × " +
            r.w +
            " × " +
            r.h +
            " m</td></tr>",
        );
      });
    });

    const tabsHtml =
      '<div class="tabs" style="display:flex;gap:6px;margin-bottom:14px;flex-wrap:wrap">' +
      GUIDE_TABS.map(
        (t) =>
          '<button type="button" class="btn tiny' +
          (t.id === tab ? " primary" : " ghost") +
          '" data-guide-tab="' +
          t.id +
          '">' +
          esc(t.name) +
          "</button>",
      ).join("") +
      "</div>";

    let panel = "";
    if (tab === "core") {
      panel =
        '<div class="guide-note info"><span><b>核心原则：</b>本项目无 2D 图像。判断、朝向、尺寸补全只能依赖点云几何、多帧轨迹与上下文，严禁凭空臆测。</span></div>' +
        '<div class="grid-2">' +
        '<div class="rule-block"><h5>行人 person</h5><ul>' +
        "<li>随身物品（背包、手持）并入行人；拖行行李箱/宠物、推行车辆单独标。</li>" +
        "<li>仅标行人：点数 ≥5；成人约 0.5×0.5×1.8，儿童约 0.4×0.4×1.3。</li>" +
        "</ul></div>" +
        '<div class="rule-block"><h5>二轮 / 三轮 rider · tricyclist</h5><ul>' +
        "<li>有人乘坐：人车整体一个框；无人或推行：人车分开。</li>" +
        "<li>二轮含自行车/摩托/电动/轮椅；三轮含四轮巡逻车（特征接近时）。</li>" +
        "</ul></div>" +
        '<div class="rule-block"><h5>汽车与特种车</h5><ul>' +
        "<li>car：轿车/SUV/MPV/Van/皮卡等。</li>" +
        "<li>警车/救护车/消防车：仅顶部灯组或云梯点云极明显时区分，否则归 car/truck。</li>" +
        "</ul></div>" +
        '<div class="rule-block"><h5>客车卡车 truck</h5><ul>' +
        "<li>公交/校车/各类货车；集装箱头+箱必须整体框。</li>" +
        "<li>装载货物或有人站在车上：车+货+人一体。</li>" +
        "</ul></div>" +
        '<div class="rule-block"><h5>工程车 / 叉车</h5><ul>' +
        "<li>吊臂、铲刀、门架必须框入，旋转视角确认无遗漏。</li>" +
        "</ul></div>" +
        '<div class="rule-block"><h5>交通锥 / 防护柱</h5><ul>' +
        "<li>紧贴地面；点云不全按标准尺寸补全。</li>" +
        "<li>纵向车道朝前，横向车道朝左。</li>" +
        "</ul></div>" +
        '<div class="rule-block"><h5>异形车 outlierCar</h5><ul>' +
        "<li>起重机、厂内货运车、手推车等非标准车形，按整体长宽高比例判断。</li>" +
        "</ul></div>" +
        '<div class="rule-block"><h5>不标（含 other）</h5><ul>' +
        "<li>石柱、配电箱、三角牌、动物等距地 ≥10cm 非车辆障碍。</li>" +
        "<li>水马：孤立块状要标；连续排成线不标。</li>" +
        "<li>路缘石、瓶、鸟、自车点云。</li>" +
        "</ul></div>" +
        "</div>";
    } else if (tab === "size") {
      panel =
        '<div class="guide-note"><span>遮挡或点云不足目标尺寸一半时，<b>必须</b>按表补全，禁止「有多少点画多大框」。</span></div>' +
        '<table class="data-table"><thead><tr><th>类型</th><th>细分</th><th>参考尺寸 长×宽×高</th></tr></thead><tbody>' +
        sizeRows.join("") +
        "</tbody></table>" +
        '<div class="rule-block" style="margin-top:12px"><h5>补全优先级</h5><ul>' +
        "<li>优先：多帧同目标尺寸 → 表内最接近细分 → 表中典型值。</li>" +
        "<li>卡车/工程车允许长度区间；叉车门架可到 10–20m 高。</li>" +
        "</ul></div>";
    } else if (tab === "confuse") {
      panel =
        '<div class="rule-block"><h5>人车 vs 推行</h5><p>整体：车点云上方有直立人形。分离：人在侧后、运动同向且车顶无人形 → 行人 + 无人车。</p></div>' +
        '<div class="rule-block"><h5>car vs truck</h5><p>长度明显大于典型 SUV（约 &gt;6m）或厢体高度明显更高 → truck。公交/校车一律 truck。</p></div>' +
        '<div class="rule-block"><h5>特种车</h5><p>无图像时默认 car/truck；仅消防云梯、超高顶灯等显著结构才用特种标签。</p></div>' +
        '<div class="rule-block"><h5>水马 vs 防护栏</h5><p>孤立/乱放块状 → 按障碍逻辑评估（指南要求孤立水马要标）；连续长线排列 → 不标。</p></div>' +
        '<div class="rule-block"><h5>工程车 vs 叉车</h5><p>有长吊臂/铲斗回转结构 → 工程车；门架+货叉短车身 → 叉车。</p></div>' +
        '<div class="rule-block"><h5>噪声</h5><p>尾气、雨雾、地面反光拖影绝不标；与地面融为一体的极小点不标。</p></div>';
    } else if (tab === "orient") {
      panel =
        '<div class="rule-block"><h5>坐标系约定（本平台）</h5><ul>' +
        "<li>世界系：Z 向上（与点云一致）；主视图朝向箭头指示框本地 <b>+Y 前方</b>。</li>" +
        "<li>尺寸：长沿本地 X，宽沿 Y，高沿 Z（绘制深度默认沿视线，落框后请在三视图校准）。</li>" +
        "</ul></div>" +
        '<div class="rule-block"><h5>车辆朝向</h5><ul>' +
        "<li>车头朝向行驶方向；多帧轨迹方向优先于单帧猜测。</li>" +
        "<li>静止车：按车身长轴对齐道路走向。</li>" +
        "</ul></div>" +
        '<div class="rule-block"><h5>交通锥朝向</h5><ul>' +
        "<li>纵向车道 → 朝前；横向车道 → 朝左。同路锥尽量统一。</li>" +
        "</ul></div>" +
        '<div class="rule-block"><h5>框体贴合</h5><ul>' +
        "<li>刚体紧贴点云；遮挡边按尺寸表补，不顺着切断点封死。</li>" +
        "<li>不包含后视镜、打开的车门；顶灯不单独出框。</li>" +
        "</ul></div>";
    } else {
      panel =
        '<div class="grid-2">' +
        '<div class="rule-block"><h5>点数门槛</h5><ul>' +
        "<li>行人 / 二轮 / 锥：<b>≥5</b> 点。</li>" +
        "<li>汽车 / 卡车 / 工程 / 特种 / 三轮：<b>≥100</b> 点。</li>" +
        "<li>不足则不标，不纳入考核。</li>" +
        "</ul></div>" +
        '<div class="rule-block"><h5>误差与准确率</h5><ul>' +
        "<li>需补全：左右各 <b>15cm</b>；完整框：尺寸 <b>5cm</b>。</li>" +
        "<li>要素准确率目标 ≥ <b>97%</b>。</li>" +
        "</ul></div>" +
        '<div class="rule-block"><h5>属性（右键框）</h5><ul>' +
        "<li>遮挡：无 / 部分 / 严重。</li>" +
        "<li>截断补全：是否已按尺寸表补全。</li>" +
        "<li>骑乘：人车整体 / 仅人 / 推行分离 / 不适用。</li>" +
        "</ul></div>" +
        '<div class="rule-block"><h5>ROI 与轨迹</h5><ul>' +
        "<li>自车前后左右 <b>50m</b>；自车不标。</li>" +
        "<li>短暂消失后轨迹顺滑则沿用 track_id。</li>" +
        "<li>密集粘连群体无法分割则整群不标。</li>" +
        "</ul></div>" +
        "</div>" +
        '<div class="guide-note info"><span>存疑 / 备注写在舞台与右栏，进入「试标报告」；跳过本帧会清空未导出标注，请先导出。</span></div>';
    }

    const body =
      tabsHtml +
      panel +
      '<div class="section-title">平台操作补充</div>' +
      '<div class="rule-block"><p>选标签 → 绘制；子视图边缘改尺寸、红球旋转；K/T/C 处理轨迹；Ctrl+Z 撤销。数据自动保存本机。</p></div>';

    openModal({
      title: "纯点云 3D 边界框标注指南（V2 + 平台补充）",
      wide: true,
      body,
      foot:
        '<div class="spacer">原文 V2；易混/朝向/属性为平台补全</div>' +
        '<button type="button" class="btn primary" data-modal-act="close">开始标注</button>',
      actions: { close: closeModal },
      onMount: () => {
        document.querySelectorAll("[data-guide-tab]").forEach((btn) => {
          btn.onclick = () => {
            closeModal();
            openGuideModal(btn.getAttribute("data-guide-tab"));
          };
        });
      },
    });
  }

  /** 统计框内点数（AABB 近似，用于点数门槛） */
  function countPointsInBox(ann) {
    const f = frames[ann.frame_index];
    if (!f || !f.positions) return 0;
    const group = ann.group;
    if (!group) return 0;
    group.updateMatrixWorld(true);
    // matrixWorld 含 scale：逆变换后落在单位立方体局部系，半边为 ±0.5（不是 size/2）
    const inv = new THREE.Matrix4().copy(group.matrixWorld).invert();
    const p = new THREE.Vector3();
    const pos = f.positions;
    const half = 0.5 + 1e-4;
    let n = 0;
    for (let i = 0; i < pos.length; i += 3) {
      p.set(pos[i], pos[i + 1], pos[i + 2]).applyMatrix4(inv);
      if (
        Math.abs(p.x) <= half &&
        Math.abs(p.y) <= half &&
        Math.abs(p.z) <= half
      )
        n++;
    }
    return n;
  }

  function labelMinPts(labelId) {
    const l = labels.find((x) => x.id === labelId);
    return l && l.minPts != null ? l.minPts : 5;
  }

  function validateFrame(fi) {
    const issues = [];
    const f = frames[fi];
    if (!f) return issues;
    const m = frameMeta[f.name] || {};
    if (m.skipped) return issues;
    const list = annotations.filter((a) => a.frame_index === fi);
    if (!list.length) issues.push({ level: "warn", msg: "本帧无标注" });
    list.forEach((a) => {
      const d = parseAnnData(a);
      if (!d) {
        issues.push({ level: "bad", msg: "#" + a.id + " 数据损坏" });
        return;
      }
      const s = d.scale;
      if (!(s.x > 0 && s.y > 0 && s.z > 0))
        issues.push({ level: "bad", msg: "#" + a.id + " 尺寸非法" });
      if (a.track_id == null)
        issues.push({ level: "warn", msg: "#" + a.id + " 未分配轨迹" });
      if (!a.label_id) {
        issues.push({ level: "bad", msg: "#" + a.id + " 缺少标签" });
        return;
      }
      // ROI：|x|,|y| ≤ 50m 提示
      const p = d.position;
      if (Math.abs(p.x) > 50 || Math.abs(p.y) > 50) {
        issues.push({ level: "warn", msg: "#" + a.id + " 超出 50m ROI" });
      }
      // 点数门槛
      try {
        const pts = countPointsInBox(a);
        const need = labelMinPts(a.label_id);
        if (pts < need) {
          issues.push({
            level: "warn",
            msg: "#" + a.id + " 框内约 " + pts + " 点 < 门槛 " + need,
          });
        }
      } catch (e) {
        /* ignore */
      }
      // 尺寸参考粗检（最长边偏离参考过大）
      const refs = SIZE_REF[a.label_id];
      if (refs && refs.length) {
        const maxS = Math.max(s.x, s.y, s.z);
        const refMax = Math.max.apply(
          null,
          refs.map((r) => Math.max(r.l, r.w, r.h)),
        );
        if (maxS > refMax * 2.2) {
          issues.push({
            level: "warn",
            msg: "#" + a.id + " 尺寸明显大于参考（" + maxS.toFixed(1) + "m）",
          });
        }
      }
    });
    return issues;
  }

  function openCheckModal() {
    const stats = computeBatchStats();
    const pct = Math.round(stats.passRate * 100);
    let bad = 0,
      warn = 0;
    const rows = frames
      .map((f, i) => {
        const issues = validateFrame(i);
        issues.forEach((x) => {
          if (x.level === "bad") bad++;
          else warn++;
        });
        const m = frameMeta[f.name] || {};
        const n = annotations.filter((a) => a.frame_index === i).length;
        let pill = '<span class="status-pill ok">通过</span>';
        if (m.skipped) pill = '<span class="status-pill muted">跳过</span>';
        else if (issues.some((x) => x.level === "bad"))
          pill = '<span class="status-pill bad">未通过</span>';
        else if (m.flagged)
          pill = '<span class="status-pill warn">通过 · 存疑</span>';
        else if (issues.length)
          pill = '<span class="status-pill warn">有提示</span>';
        return (
          "<tr>" +
          '<td class="mono-cell">' +
          String(i + 1).padStart(2, "0") +
          "</td>" +
          "<td>" +
          esc(f.name) +
          "</td>" +
          "<td>" +
          n +
          "</td>" +
          "<td>" +
          pill +
          "</td>" +
          "<td>" +
          (issues.length
            ? issues
                .map(
                  (x) =>
                    '<div style="color:' +
                    (x.level === "bad" ? "#fca5a5" : "#fcd34d") +
                    '">' +
                    esc(x.msg) +
                    "</div>",
                )
                .join("")
            : "—") +
          "</td>" +
          "</tr>"
        );
      })
      .join("");

    const body =
      '<div class="summary-grid">' +
      '<div class="summary-card' +
      (stats.done === stats.total ? " ok" : "") +
      '"><div class="k">完成帧</div><div class="v">' +
      stats.done +
      "<small> / " +
      stats.total +
      '</small></div><div class="d">含标注或跳过</div></div>' +
      '<div class="summary-card' +
      (bad === 0 ? " ok" : " bad") +
      '"><div class="k">格式问题</div><div class="v">' +
      bad +
      '</div><div class="d">阻断：尺寸/标签/数据</div></div>' +
      '<div class="summary-card"><div class="k">标注总数</div><div class="v">' +
      stats.totalObjects +
      '</div><div class="d">轨迹 ' +
      stats.tracks +
      " · 关键帧 " +
      stats.keyframes +
      "</div></div>" +
      '<div class="summary-card"><div class="k">累计耗时</div><div class="v">' +
      fmtMs(stats.totalMs) +
      '</div><div class="d">平均 ' +
      fmtMs(stats.avgMs) +
      " / 帧</div></div>" +
      "</div>" +
      '<div class="guide-note info"><span>通过率按「有标注或已跳过」估算 ' +
      pct +
      "%；提示项不阻断导出。规则正文接入后将按验收表收紧。</span></div>" +
      '<div class="section-title">逐帧校验 <small>红色为阻断问题</small></div>' +
      '<table class="data-table"><thead><tr><th>#</th><th>帧</th><th>标注</th><th>状态</th><th>问题</th></tr></thead><tbody>' +
      rows +
      "</tbody></table>";

    openModal({
      title: "自检与导出 · 阻断 " + bad + " / 提示 " + warn,
      wide: true,
      body:
        body +
        '<div class="section-title">导出</div>' +
        '<div class="guide-note' +
        (bad === 0 ? " info" : "") +
        '"><span>' +
        (bad === 0
          ? "可通过导出正式 JSON / JSONL。"
          : "存在 <b>" +
            bad +
            " 项阻断问题</b>，可先下载<b>草稿</b>预览，修正后再导出正式文件。") +
        "</span></div>",
      foot:
        '<div class="spacer">格式未 100% 通过时请用草稿</div>' +
        '<button type="button" class="btn ghost" data-modal-act="import">导入 JSON</button>' +
        '<button type="button" class="btn ghost" data-modal-act="copy">复制 JSONL</button>' +
        '<button type="button" class="btn ghost" data-modal-act="draft">下载草稿 JSONL</button>' +
        '<button type="button" class="btn' +
        (bad === 0 ? " primary" : "") +
        '" data-modal-act="export">下载 JSON</button>',
      actions: {
        close: closeModal,
        export: () => {
          if (bad > 0 && !window.confirm("仍有阻断问题，确定下载正式 JSON？"))
            return;
          closeModal();
          exportJSON();
        },
        draft: () => {
          downloadText(
            buildJSONL(),
            "annotations_3d_draft.jsonl",
            "application/x-ndjson;charset=utf-8",
          );
          toast("草稿 JSONL 已下载");
        },
        copy: () => copyText(buildJSONL(), "已复制 JSONL"),
        import: () => {
          closeModal();
          if ($("importInput")) $("importInput").click();
        },
      },
    });
    const badge = $("checkBadge");
    if (badge) {
      const n = bad + warn;
      badge.textContent = String(n);
      badge.classList.toggle("show", n > 0);
      badge.classList.toggle("ok", bad === 0 && n > 0);
    }
  }

  /** 试标统计弹窗 —— 布局对照模板 openStatsModal */
  function openStatsModal() {
    const stats = computeBatchStats();
    const maxClass = Math.max.apply(
      null,
      stats.classCounts.map((c) => c.n).concat([1]),
    );
    const maxCov = Math.max.apply(
      null,
      (stats.classCoverage || stats.classCounts).map((c) => c.n).concat([1]),
    );
    const cov = stats.classCoverage || stats.classCounts;

    function barRowHTML(name, count, max, color) {
      const pct = Math.round((count / max) * 100);
      return (
        '<div class="bar-row"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
        esc(name) +
        '</span><div class="bar-track"><div class="bar-fill" style="width:' +
        pct +
        "%;background:" +
        color +
        '"></div></div><span class="bar-val">' +
        count +
        "</span></div>"
      );
    }

    const body =
      '<div class="summary-grid">' +
      '<div class="summary-card"><div class="k">目标总数</div><div class="v">' +
      stats.totalObjects +
      '</div><div class="d">平均 ' +
      stats.avgPerImage.toFixed(1) +
      " 目标 / 帧</div></div>" +
      '<div class="summary-card' +
      (stats.done === stats.total ? " ok" : "") +
      '"><div class="k">完成帧数</div><div class="v">' +
      stats.done +
      "<small> / " +
      stats.total +
      '</small></div><div class="d">存疑 ' +
      stats.flagged +
      " · 跳过 " +
      stats.skipped +
      "</div></div>" +
      '<div class="summary-card"><div class="k">累计标注耗时</div><div class="v">' +
      fmtMs(stats.totalMs) +
      '</div><div class="d">平均 ' +
      fmtMs(stats.avgMs) +
      " / 帧</div></div>" +
      '<div class="summary-card"><div class="k">预估产能</div><div class="v">' +
      (stats.throughput ? stats.throughput : "—") +
      '<small> 帧/小时</small></div><div class="d">' +
      (stats.throughput ? "按当前平均耗时估算" : "标注耗时较短，暂不估算") +
      "</div></div>" +
      "</div>" +
      '<div class="grid-2">' +
      '<div class="chart-block rule-block"><h4 style="margin:0 0 10px;font-size:12.5px;color:var(--text)">类别分布 <small style="color:var(--faint);font-weight:400">目标数（立方体）</small></h4>' +
      '<div class="bar-chart">' +
      stats.classCounts
        .map((c) =>
          barRowHTML(c.name + " (class " + c.id + ")", c.n, maxClass, c.color),
        )
        .join("") +
      "</div></div>" +
      '<div class="chart-block rule-block"><h4 style="margin:0 0 10px;font-size:12.5px;color:var(--text)">类别覆盖帧数 <small style="color:var(--faint);font-weight:400">含该类别的帧</small></h4>' +
      '<div class="bar-chart">' +
      cov
        .map((c) =>
          barRowHTML(c.name + " (class " + c.id + ")", c.n, maxCov, c.color),
        )
        .join("") +
      "</div></div>" +
      "</div>" +
      '<div class="section-title">逐帧明细 <small>目标数 / 关键帧 / 耗时 / 状态 / 备注</small></div>' +
      '<div class="table-wrap"><table class="data-table"><thead><tr>' +
      "<th>#</th><th>帧</th><th>目标数</th><th>关键帧</th><th>耗时</th><th>状态</th><th>备注</th>" +
      "</tr></thead><tbody>" +
      frames
        .map((f, i) => {
          const m = frameMeta[f.name] || {};
          const list = annotations.filter((a) => a.frame_index === i);
          const n = list.length;
          const kfN = list.filter((a) => a.is_keyframe).length;
          const issues = validateFrame(i);
          let st = '<span class="status-pill">—</span>';
          if (m.skipped) st = '<span class="status-pill muted">整帧跳过</span>';
          else if (issues.some((x) => x.level === "bad"))
            st = '<span class="status-pill bad">未通过</span>';
          else if (m.flagged)
            st = '<span class="status-pill warn">通过 · 存疑</span>';
          else if (n) st = '<span class="status-pill ok">通过</span>';
          return (
            "<tr>" +
            '<td class="mono-cell">' +
            String(i + 1).padStart(2, "0") +
            "</td>" +
            "<td>" +
            esc(f.name) +
            "</td>" +
            "<td>" +
            n +
            "</td>" +
            "<td>" +
            kfN +
            "</td>" +
            '<td class="mono-cell">' +
            fmtMs(m.activeMs || 0) +
            "</td>" +
            "<td>" +
            st +
            "</td>" +
            '<td style="color:var(--muted);font-size:11px;max-width:180px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' +
            esc(m.note || "") +
            "</td>" +
            "</tr>"
          );
        })
        .join("") +
      "</tbody></table></div>";

    openModal({
      title: "试标统计",
      wide: true,
      body,
      foot:
        '<div class="spacer">统计基于本机浏览器中的实时标注状态</div>' +
        '<button type="button" class="btn ghost" data-modal-act="guide">查看标注规范</button>' +
        '<button type="button" class="btn ghost" data-modal-act="report">下载试标报告</button>' +
        '<button type="button" class="btn primary" data-modal-act="close">关闭</button>',
      actions: {
        close: closeModal,
        guide: () => {
          closeModal();
          openGuideModal();
        },
        report: () => {
          closeModal();
          downloadReport();
        },
      },
    });
  }

  function applySubViewsVisible() {
    const bar = $("subViewsBar");
    if (bar) bar.hidden = !subViewsVisible;
    if (!subViewsVisible) {
      hoverSubViewKey = null;
      // 隐藏时不渲染，省 GPU
    } else {
      // 重新显示后刷新尺寸与裁剪
      resize();
      if (selectedAnnotationId != null) {
        centerSubViewsOnAnnotation(selectedAnnotationId, { keepZoom: true });
      }
    }
    if ($("swSubViews"))
      $("swSubViews").classList.toggle("on", subViewsVisible);
    saveSettings();
  }

  /**
   * 子视图内键盘微调选中框
   * 计算逻辑：
   * - 旋转 Q/E：绕「该子视图相机视线反方向」（指向观察者）旋转，步长 rotateStepDeg
   *   轴与红球拖拽一致；转向也与红球拖拽一致：屏幕上顺时针为正（E+ / Q-），
   *   即按下 E 的效果等于用红球顺时针拖一段。
   * - 平移 WASD：在相机 right/up 平面内移动（屏幕上下左右），步长 moveStepM
   *   W=上 S=下 A=左 D=右（相对该子视图画面）
   * @returns {boolean} 是否消费了该按键
   */
  function trySubViewKeyAdjust(key) {
    if (!subViewsVisible || !hoverSubViewKey) return false;
    const ann = getAnn(selectedAnnotationId, selectedAnnotationFrame);
    if (!ann || !ann.group || ann.frame_index !== currentFrameIndex)
      return false;
    if (guardReviewLock()) return true;
    const sv = subViews[hoverSubViewKey];
    if (!sv || !sv.camera) return false;
    const group = ann.group;
    const k = key.toLowerCase();

    if (k === "q" || k === "e") {
      // 红球拖拽里「顺时针」= 绕指向观察者的轴取负角，键盘沿用同一转向：
      // E 顺时针、Q 逆时针（此前写反，E 表现为逆时针）
      const sign = k === "e" ? -1 : 1;
      const rad = THREE.MathUtils.degToRad(sign * rotateStepDeg);
      const camDir = new THREE.Vector3();
      sv.camera.getWorldDirection(camDir);
      // 指向观察者：与子视图红球旋转 axisWorld 一致
      const axis = camDir.negate();
      const q = new THREE.Quaternion().setFromAxisAngle(axis, rad);
      // 世界轴左乘：视觉上在该视图平面内转
      group.quaternion.premultiply(q);
      group.updateMatrixWorld(true);
      syncRotationHandles();
      // 键盘微调也算人工调整 → 中间帧自动升为关键帧
      promoteIfManualEdit(ann);
      syncFromAnn(ann);
      cacheAnn(ann);
      // 动了关键帧就重算中间帧，保证步长递进
      if (ann.is_keyframe) scheduleInterpolateAfterEdit(ann.track_id);
      updateFloatingInfo();
      // 三视图裁剪与取景立即跟随
      refreshBoxDepthClipping(group);
      centerSubViewsOnAnnotation(ann.id, { keepZoom: true });
      // 键盘旋转改了框的 OBB，立即重算框内点云高亮（否则要点一下鼠标才刷新）
      refreshPointHighlight();
      toast(
        hoverSubViewKey +
          " 旋转 " +
          (k === "e" ? "顺时针 " : "逆时针 ") +
          rotateStepDeg +
          "°",
        800,
      );
      return true;
    }

    if (k === "w" || k === "a" || k === "s" || k === "d") {
      const camRight = new THREE.Vector3();
      const camUp = new THREE.Vector3();
      sv.camera.matrixWorld.extractBasis(camRight, camUp, new THREE.Vector3());
      // 屏幕坐标系：W 上 / S 下 / A 左 / D 右
      const delta = new THREE.Vector3();
      if (k === "w") delta.addScaledVector(camUp, moveStepM);
      else if (k === "s") delta.addScaledVector(camUp, -moveStepM);
      else if (k === "a") delta.addScaledVector(camRight, -moveStepM);
      else if (k === "d") delta.addScaledVector(camRight, moveStepM);
      group.position.add(delta);
      group.updateMatrixWorld(true);
      syncRotationHandles();
      // 键盘微调也算人工调整 → 中间帧自动升为关键帧
      promoteIfManualEdit(ann);
      syncFromAnn(ann);
      cacheAnn(ann);
      // 动了关键帧就重算中间帧，保证步长递进
      if (ann.is_keyframe) scheduleInterpolateAfterEdit(ann.track_id);
      updateFloatingInfo();
      // 三视图裁剪与取景立即跟随
      refreshBoxDepthClipping(group);
      centerSubViewsOnAnnotation(ann.id, { keepZoom: true });
      // 键盘平移改了框的 OBB，立即重算框内点云高亮（否则要点一下鼠标才刷新）
      refreshPointHighlight();
      toast(
        hoverSubViewKey + " " + k.toUpperCase() + " +" + moveStepM + "m",
        800,
      );
      return true;
    }
    return false;
  }

  // ===================== three init =====================
  function initScene() {
    const container = $("mainCanvas");
    const w = container.clientWidth || 800;
    const h = container.clientHeight || 500;

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x000000);

    perspectiveCamera = new THREE.PerspectiveCamera(60, w / h, 0.1, 2000);
    perspectiveCamera.position.set(0, -30, 15);
    perspectiveCamera.up.set(0, 0, 1);

    const frustumSize = 60;
    // 正交相机 near 用负值：正交投影下画面大小只由 left/right/top/bottom/zoom 决定，
    // 与相机到目标的距离无关。允许相机身后的点进入视锥，避免相机落在点云包围盒内时
    // near 平面变成一把「空气墙」把身后/近处点云整片切掉（旋转时尤其明显）。
    orthographicCamera = new THREE.OrthographicCamera(
      (-frustumSize * w) / h / 2,
      (frustumSize * w) / h / 2,
      frustumSize / 2,
      -frustumSize / 2,
      -500,
      3000,
    );
    orthographicCamera.position.set(0, -30, 15);
    orthographicCamera.up.set(0, 0, 1);
    camera = perspectiveCamera;

    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.setSize(w, h);
    container.insertBefore(renderer.domElement, container.firstChild);

    controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.1;
    controls.rotateSpeed = 0.8;

    transformControls = new THREE.TransformControls(
      camera,
      renderer.domElement,
    );
    transformControls.setMode("translate");
    transformControls.setSpace("local");
    transformControls.setSize(GIZMO_SIZE);
    scene.add(transformControls);
    // Alt + 拖坐标轴 = 复制：拖动起点先记下原框姿态，首次位移时再把原框还原、
    // 按当前姿态生成副本并让 gizmo 接管副本（见 finishAltDuplicate）
    let altAtPointerDown = false;
    window.addEventListener(
      "pointerdown",
      (e) => {
        altAtPointerDown = !!e.altKey;
      },
      true,
    );
    transformControls.addEventListener("dragging-changed", (e) => {
      controls.enabled = !e.value;
      if (e.value) {
        beginGesture();
        altDup = null;
        const g = transformControls.object;
        if (
          altAtPointerDown &&
          g &&
          g.userData &&
          g.userData.isGhost !== true &&
          g.userData.annotationId != null &&
          !reviewLocked
        ) {
          const src = getAnn(g.userData.annotationId, g.userData.frameIndex);
          if (src) {
            altDup = {
              src,
              group: g,
              pos: g.position.clone(),
              quat: g.quaternion.clone(),
              size: getBoxSize(g),
            };
          }
        }
      } else {
        altDup = null;
        // 主视图 gizmo 拖动结束：动了关键帧就要重算两侧差值帧。
        // 此前只有三视图拖动/键盘微调会触发，主视图拖动被漏掉，
        // 表现为"拖了关键帧但中间差值帧停在旧位置"。
        const g = transformControls.object;
        if (g && g.userData && g.userData.isGhost !== true && g.userData.annotationId != null) {
          const a = getAnn(g.userData.annotationId, g.userData.frameIndex);
          if (a && a.is_keyframe && a.track_id != null) {
            syncFromAnn(a);
            cacheAnn(a);
            scheduleInterpolateAfterEdit(a.track_id);
          }
        }
        // A 方案：拖动过程中不重算框内点，松手后按最终位置重算一次荧光高亮
        refreshPointHighlight();
      }
    });
    // 拖动 gizmo：每帧同步三视图（裁剪跟随 + keepZoom 对齐），不等防抖
    let gizmoFollowRaf = 0;
    transformControls.addEventListener("objectChange", () => {
      const g = transformControls.object;
      if (!g) return;
      // Alt 拖动：把这次位移变成"复制一个"，原框留在起点
      if (altDup && altDup.group === g) {
        finishAltDuplicate(g);
        return;
      }
      // 情况一：正在拖虚线框 → 一旦有位移/旋转/缩放，立刻落地为关键帧
      if (g.userData.isGhost) {
        if (ghostBox.group === g) {
          if (!gizmoFollowRaf) {
            gizmoFollowRaf = requestAnimationFrame(() => {
              gizmoFollowRaf = 0;
              commitGhostBox();
            });
          }
        }
        return;
      }
      if (g.userData.annotationId == null) return;
      // id 跨帧重复，必须按 (id, 帧) 解析到被拖动的这一条记录
      const a = getAnn(g.userData.annotationId, g.userData.frameIndex);
      if (!a) return;
      // 人工调整过位置的中间帧 → 自动转为关键帧
      promoteIfManualEdit(a);
      syncFromAnn(a);
      syncRotationHandles();
      updateFloatingInfo();
      if (!gizmoFollowRaf) {
        gizmoFollowRaf = requestAnimationFrame(() => {
          gizmoFollowRaf = 0;
          const ann = getAnn(a.id, a.frame_index);
          if (!ann || !ann.group) return;
          refreshBoxDepthClipping(ann.group);
          centerSubViewsOnAnnotation(ann.id, { keepZoom: true });
        });
      }
      if (gizmoSaveTimer) clearTimeout(gizmoSaveTimer);
      gizmoSaveTimer = setTimeout(() => {
        if (guardReviewLock()) return;
        const a2 = getAnn(a.id, a.frame_index);
        if (a2) {
          syncFromAnn(a2);
          cacheAnn(a2);
        }
      }, 150);
    });

    scene.add(new THREE.AmbientLight(0xffffff, 0.75));
    const dirLight = new THREE.DirectionalLight(0xffffff, 0.7);
    dirLight.position.set(20, -20, 30);
    scene.add(dirLight);

    gridHelper = new THREE.GridHelper(100, 50, 0x444466, 0x333355);
    gridHelper.rotation.x = Math.PI / 2;
    gridHelper.visible = gridVisible;
    scene.add(gridHelper);

    axesHelper = new THREE.AxesHelper(3);
    axesHelper.layers.set(1);
    axesHelper.visible = axesVisible;
    scene.add(axesHelper);

    createRotationOriginMarker();

    pointCloudGroup = new THREE.Group();
    annotationGroup = new THREE.Group();
    scene.add(pointCloudGroup, annotationGroup);

    raycaster = new THREE.Raycaster();
    mouse = new THREE.Vector2();
    subRaycaster = new THREE.Raycaster();
    subRaycaster.layers.enable(HANDLE_LAYER);
    subMouse = new THREE.Vector2();

    initSubViews();
    window.addEventListener("resize", resize);
    observeMainCanvas();
    // 布局稳定后再同步一次尺寸
    requestAnimationFrame(resize);
  }

  function initSubViews() {
    const defs = [
      {
        key: "top",
        el: $("topViewContainer"),
        pos: [0, 0, 100],
        up: [0, 1, 0],
        clipAxis: 2,
      },
      {
        key: "front",
        el: $("frontViewContainer"),
        pos: [0, -100, 0],
        up: [0, 0, 1],
        clipAxis: 1,
      },
      {
        key: "side",
        el: $("sideViewContainer"),
        pos: [100, 0, 0],
        up: [0, 0, 1],
        clipAxis: 0,
      },
    ];
    for (const def of defs) {
      const container = def.el;
      if (!container) continue;
      const w = container.clientWidth || 200;
      const h = container.clientHeight || 160;
      const aspect = w / h;
      // 正交相机：固定裁剪半径，靠 zoom 缩放（与原版一致）
      const cam = new THREE.OrthographicCamera(
        (-SUB_VIEW_FRUSTUM * aspect) / 2,
        (SUB_VIEW_FRUSTUM * aspect) / 2,
        SUB_VIEW_FRUSTUM / 2,
        -SUB_VIEW_FRUSTUM / 2,
        0.1,
        1000,
      );
      cam.position.set(def.pos[0], def.pos[1], def.pos[2]);
      cam.up.set(def.up[0], def.up[1], def.up[2]);
      cam.lookAt(0, 0, 0);
      cam.zoom = 1;
      // 仅 enable 旋转手柄层（与原版一致；坐标轴 layer1 不在子视图显示）
      cam.layers.enable(HANDLE_LAYER);

      const rend = new THREE.WebGLRenderer({ antialias: true });
      rend.setSize(w, h);
      rend.setPixelRatio(window.devicePixelRatio || 1);
      rend.setClearColor(0x000000);
      container.appendChild(rend.domElement);

      subViews[def.key] = {
        renderer: rend,
        camera: cam,
        container,
        clipAxis: def.clipAxis,
        key: def.key,
      };

      rend.domElement.addEventListener("pointerdown", (e) =>
        onSubViewPointerDown(e, def.key),
      );
      rend.domElement.addEventListener("dblclick", (e) =>
        onSubViewDoubleClick(e, def.key),
      );
      rend.domElement.addEventListener(
        "wheel",
        (e) => onSubViewWheel(e, def.key),
        { passive: false },
      );
      rend.domElement.addEventListener("contextmenu", (e) =>
        e.preventDefault(),
      );
      updateSubViewClipping(def.key);
    }
    // window 级 move/up：拖出面板也能结束；与原版一致
    // （pointer 版本见 bindUI）
  }

  /** 原版滚轮：向上放大 factor 1.1，向下 0.9，zoom∈[0.02,200] */
  function onSubViewWheel(e, key) {
    e.preventDefault();
    const sv = subViews[key];
    if (!sv.camera) return;
    const factor = e.deltaY > 0 ? 0.9 : 1.1;
    sv.camera.zoom = Math.max(0.02, Math.min(200, sv.camera.zoom * factor));
    sv.camera.updateProjectionMatrix();
  }

  function resize() {
    const container = $("mainCanvas");
    if (!container || !renderer) return;
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    if (camera.isOrthographicCamera) {
      // 正交相机用 left/right 更新即可，aspect 无意义
    }
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false); // false：不写内联 style，交给 CSS !important 铺满
    Object.keys(subViews).forEach((k) => {
      const sv = subViews[k];
      if (!sv || !sv.container || !sv.renderer) return;
      const cw = sv.container.clientWidth || 1;
      const ch = sv.container.clientHeight || 1;
      sv.renderer.setSize(cw, ch, false);
      const aspect = cw / ch;
      sv.camera.left = (-SUB_VIEW_FRUSTUM * aspect) / 2;
      sv.camera.right = (SUB_VIEW_FRUSTUM * aspect) / 2;
      sv.camera.top = SUB_VIEW_FRUSTUM / 2;
      sv.camera.bottom = -SUB_VIEW_FRUSTUM / 2;
      sv.camera.updateProjectionMatrix();
    });
  }

  /** 主画布尺寸变化时自动 resize，避免留黑边/被遮挡感 */
  function observeMainCanvas() {
    const el = $("mainCanvas");
    if (!el || typeof ResizeObserver === "undefined") return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        resize();
      });
    });
    ro.observe(el);
  }

  /**
   * 正交相机放到当前帧点云包围盒外：正交投影画面大小与距离无关，
   * 沿视线方向把相机推到盒外不会改变构图，却能让整个点云都落在 near/far 之间。
   * 保留当前的观察方向（相机→target），只改变距离。
   */
  function placeOrthoCameraOutside(target) {
    if (!orthographicCamera) return;
    let radius = 120; // 无数据时兜底半径（米）
    const f = frames[currentFrameIndex];
    if (f && f.object && f.object.geometry) {
      if (!f.object.geometry.boundingBox) f.object.geometry.computeBoundingBox();
      const bb = f.object.geometry.boundingBox;
      if (bb) {
        const size = bb.getSize(new THREE.Vector3());
        radius = Math.max(size.x, size.y, size.z, 1) * 0.5 * 1.4;
      }
    }
    // 当前视线方向：从 target 指向相机；退化时给一个默认斜向
    const dir = orthographicCamera.position.clone().sub(target);
    if (dir.lengthSq() < 1e-8) dir.set(30, -40, 25);
    dir.normalize();
    // 推到包围球外：距离 = 半径 + 余量，保证相机在盒外
    const dist = radius + 80;
    orthographicCamera.position.copy(target).addScaledVector(dir, dist);
    orthographicCamera.lookAt(target);
    orthographicCamera.updateProjectionMatrix();
  }

  function applyCameraPreset(preset) {
    cameraPreset = preset;
    $("setCameraPreset").value = preset;
    $("viewModeBtn").textContent =
      preset === "orthographic"
        ? "正交"
        : preset === "top"
          ? "顶视"
          : preset === "front"
            ? "前视"
            : preset === "side"
              ? "侧视"
              : "透视";
    $("viewModeLabel").textContent = $("viewModeBtn").textContent;
    const t = controls.target.clone();
    if (preset === "orthographic") {
      camera = orthographicCamera;
      camera.up.set(0, 0, 1);
      camera.zoom = 1;
      camera.position.set(t.x + 30, t.y - 40, t.z + 25);
      // 从当前方向把相机推到点云包围盒外，避免落在点云里被 near 平面切掉
      placeOrthoCameraOutside(t);
    } else {
      camera = perspectiveCamera;
      if (preset === "top") {
        camera.position.set(t.x, t.y, t.z + 60);
        camera.up.set(0, 1, 0);
      } else if (preset === "front") {
        camera.position.set(t.x, t.y - 60, t.z);
        camera.up.set(0, 0, 1);
      } else if (preset === "side") {
        camera.position.set(t.x + 60, t.y, t.z);
        camera.up.set(0, 0, 1);
      } else {
        camera.position.set(t.x + 20, t.y - 30, t.z + 18);
        camera.up.set(0, 0, 1);
      }
      camera.lookAt(t);
    }
    transformControls.camera = camera;
    controls.object = camera;
    controls.update();
    centerSubViewsOnAnnotation(selectedAnnotationId, { keepZoom: false });
    saveSettings();
  }

  // ===================== parsers =====================
  function parsePCD(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    let headerEnd = 0;
    const textHeader = [];
    let line = "";
    for (let i = 0; i < bytes.length; i++) {
      const ch = String.fromCharCode(bytes[i]);
      if (ch === "\n") {
        textHeader.push(line.trim());
        line = "";
        if (textHeader[textHeader.length - 1].indexOf("DATA") === 0) {
          headerEnd = i + 1;
          break;
        }
      } else if (ch !== "\r") line += ch;
    }
    const meta = {
      fields: [],
      size: [],
      type: [],
      count: [],
      points: 0,
      data: "ascii",
    };
    textHeader.forEach((ht) => {
      const p = ht.split(/\s+/);
      const k = (p[0] || "").toUpperCase();
      if (k === "FIELDS") meta.fields = p.slice(1);
      else if (k === "SIZE") meta.size = p.slice(1).map(Number);
      else if (k === "TYPE") meta.type = p.slice(1);
      else if (k === "COUNT") meta.count = p.slice(1).map(Number);
      else if (k === "POINTS") meta.points = Number(p[1]);
      else if (k === "WIDTH") meta.points = meta.points || Number(p[1]);
      else if (k === "DATA") meta.data = (p[1] || "ascii").toLowerCase();
    });
    const offset = {};
    let stride = 0;
    for (let i = 0; i < meta.fields.length; i++) {
      const sz = meta.size[i] || 4;
      offset[meta.fields[i].toLowerCase()] = {
        off: stride,
        size: sz,
        type: meta.type[i] || "F",
      };
      stride += sz * (meta.count[i] || 1);
    }
    const xi = offset.x,
      yi = offset.y,
      zi = offset.z;
    if (!xi || !yi || !zi) throw new Error("PCD 缺少 x/y/z");
    const n = Math.min(meta.points || 200000, 400000);
    const positions = new Float32Array(n * 3);
    let used = 0;
    function readNum(dv, off, size, type) {
      if (type === "F" || type === "f")
        return size === 8 ? dv.getFloat64(off, true) : dv.getFloat32(off, true);
      if (type === "U" || type === "u")
        return size === 1
          ? dv.getUint8(off)
          : size === 2
            ? dv.getUint16(off, true)
            : dv.getUint32(off, true);
      return size === 1
        ? dv.getInt8(off)
        : size === 2
          ? dv.getInt16(off, true)
          : dv.getInt32(off, true);
    }
    if (meta.data === "ascii") {
      const body = new TextDecoder().decode(bytes.subarray(headerEnd));
      const flds = meta.fields.map((f) => f.toLowerCase());
      const ix = flds.indexOf("x"),
        iy = flds.indexOf("y"),
        iz = flds.indexOf("z");
      body.split("\n").forEach((ln) => {
        if (used >= n) return;
        const vals = ln.trim().split(/\s+/);
        const x = parseFloat(vals[ix >= 0 ? ix : 0]);
        const y = parseFloat(vals[iy >= 0 ? iy : 1]);
        const z = parseFloat(vals[iz >= 0 ? iz : 2]);
        if (!isFinite(x) || !isFinite(y) || !isFinite(z)) return;
        positions[used * 3] = x;
        positions[used * 3 + 1] = y;
        positions[used * 3 + 2] = z;
        used++;
      });
    } else {
      const dv = new DataView(arrayBuffer);
      const count = Math.min(
        n,
        Math.floor((bytes.length - headerEnd) / stride),
      );
      for (let i = 0; i < count; i++) {
        const base = headerEnd + i * stride;
        positions[used * 3] = readNum(dv, base + xi.off, xi.size, xi.type);
        positions[used * 3 + 1] = readNum(dv, base + yi.off, yi.size, yi.type);
        positions[used * 3 + 2] = readNum(dv, base + zi.off, zi.size, zi.type);
        used++;
      }
    }
    return positions.subarray(0, used * 3);
  }

  function parsePLY(arrayBuffer) {
    const raw = new TextDecoder("utf-8", { fatal: false }).decode(
      new Uint8Array(arrayBuffer).subarray(0, 30000),
    );
    const eh = raw.indexOf("end_header");
    if (eh < 0) throw new Error("PLY 头无效");
    const dataStart = raw.indexOf("\n", eh) + 1;
    const header = raw.slice(0, eh).split(/\r?\n/);
    let fmt = "ascii",
      vcount = 0,
      inV = false;
    const props = [];
    header.forEach((ln) => {
      const p = ln.trim().split(/\s+/);
      if (p[0] === "format") fmt = p[1];
      else if (p[0] === "element" && p[1] === "vertex") {
        vcount = Number(p[2]);
        inV = true;
      } else if (p[0] === "element") inV = false;
      else if (p[0] === "property" && inV && p[1] !== "list")
        props.push({ type: p[1], name: p[2] });
    });
    const n = Math.min(vcount, 400000);
    const positions = new Float32Array(n * 3);
    const ix = props.findIndex((p) => p.name === "x");
    const iy = props.findIndex((p) => p.name === "y");
    const iz = props.findIndex((p) => p.name === "z");
    let used = 0;
    if (fmt === "ascii") {
      const body = new TextDecoder().decode(
        new Uint8Array(arrayBuffer).subarray(dataStart),
      );
      body.split("\n").forEach((ln) => {
        if (used >= n) return;
        const vals = ln.trim().split(/\s+/);
        const x = parseFloat(vals[ix >= 0 ? ix : 0]);
        const y = parseFloat(vals[iy >= 0 ? iy : 1]);
        const z = parseFloat(vals[iz >= 0 ? iz : 2]);
        if (!isFinite(x) || !isFinite(y) || !isFinite(z)) return;
        positions[used * 3] = x;
        positions[used * 3 + 1] = y;
        positions[used * 3 + 2] = z;
        used++;
      });
    } else {
      const typeSize = {
        float: 4,
        float32: 4,
        double: 8,
        uchar: 1,
        uint8: 1,
        char: 1,
        int8: 1,
        ushort: 2,
        uint16: 2,
        short: 2,
        int16: 2,
        uint: 4,
        uint32: 4,
        int: 4,
        int32: 4,
      };
      let stride = 0;
      props.forEach((p) => {
        p.size = typeSize[p.type] || 4;
        p.off = stride;
        stride += p.size;
      });
      const dv = new DataView(arrayBuffer);
      for (let v = 0; v < vcount && used < n; v++) {
        const base = dataStart + v * stride;
        positions[used * 3] = dv.getFloat32(base + props[ix].off, true);
        positions[used * 3 + 1] = dv.getFloat32(base + props[iy].off, true);
        positions[used * 3 + 2] = dv.getFloat32(base + props[iz].off, true);
        used++;
      }
    }
    return positions.subarray(0, used * 3);
  }

  // ===================== point cloud =====================
  function paintCloudColors(positions, colors) {
    const n = positions.length / 3;
    if (colorByHeight) {
      let minZ = Infinity,
        maxZ = -Infinity;
      for (let i = 2; i < positions.length; i += 3) {
        const z = positions[i];
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      const zRange = maxZ - minZ || 1;
      for (let i = 0; i < n; i++) {
        const t = (positions[i * 3 + 2] - minZ) / zRange;
        colors[i * 3] = t * 0.3;
        colors[i * 3 + 1] = t < 0.5 ? t * 1.6 : 0.8 + t * 0.2;
        colors[i * 3 + 2] = 0.3 + t * 0.7;
      }
    } else {
      const c = new THREE.Color(pointColor);
      for (let i = 0; i < n; i++) {
        colors[i * 3] = c.r;
        colors[i * 3 + 1] = c.g;
        colors[i * 3 + 2] = c.b;
      }
    }
  }

  /** 类别色 → 高饱和荧光色（色相保留，饱和度拉满，亮度提到荧光区间） */
  function neonColor(baseHex) {
    const c = new THREE.Color(baseHex);
    const hsl = { h: 0, s: 0, l: 0 };
    c.getHSL(hsl);
    // 饱和度拉满；亮度不低于 0.5 且提亮一档，得到"荧光感"
    return new THREE.Color().setHSL(hsl.h, 1, Math.min(0.72, Math.max(0.52, hsl.l * 0.7 + 0.28)));
  }

  /**
   * 选中框内点云高亮：所有帧先还原基础色，再对当前帧选中框内的点着色。
   * 主视图与三视图共用同一 scene/点云对象，改一次 color attribute 两边同时生效。
   * A 方案：仅在选中/切帧/松手时调用，拖动过程中不重算（避免逐帧 OBB 卡顿）。
   */
  function refreshPointHighlight() {
    // 1) 全量还原基础色（先清干净，再叠加，杜绝残留）
    frames.forEach((f) => {
      if (!f.object) return;
      const attr = f.object.geometry.getAttribute("color");
      const base = f.object.userData.baseColors;
      if (!attr || !base) return;
      attr.array.set(base);
      attr.needsUpdate = true;
    });

    // 2) 取当前帧真正选中的框（id + 帧号精确定位）
    const ann = getAnn(selectedAnnotationId, currentFrameIndex);
    if (
      !ann ||
      ann.frame_index !== currentFrameIndex ||
      !ann.group ||
      selectedAnnotationId == null
    )
      return;
    const f = frames[currentFrameIndex];
    if (!f || !f.object || !f.positions) return;
    const attr = f.object.geometry.getAttribute("color");
    if (!attr) return;

    // 3) OBB 判定：世界点用 group.matrixWorld 逆变换到单位立方体局部系，
    //    |x|,|y|,|z| <= 0.5 即在框内（与 countPointsInBox 同一套逻辑）
    const group = ann.group;
    group.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(group.matrixWorld).invert();
    const p = new THREE.Vector3();
    const pos = f.positions;
    const col = attr.array;
    const half = 0.5 + 1e-4;
    const neon = neonColor(getLabelColor(ann.label_id));
    let hit = 0;
    for (let i = 0; i < pos.length; i += 3) {
      p.set(pos[i], pos[i + 1], pos[i + 2]).applyMatrix4(inv);
      if (
        Math.abs(p.x) <= half &&
        Math.abs(p.y) <= half &&
        Math.abs(p.z) <= half
      ) {
        col[i] = neon.r;
        col[i + 1] = neon.g;
        col[i + 2] = neon.b;
        hit++;
      }
    }
    if (hit) attr.needsUpdate = true;
    return hit;
  }

  function updatePointSize() {
    frames.forEach((f) => {
      if (f.object) f.object.material.size = pointSize;
    });
    if ($("setPointSize")) $("setPointSize").value = String(pointSize);
    if ($("chipPsize"))
      $("chipPsize").textContent = "点 " + pointSize.toFixed(2);
    saveSettings();
  }

  function updateColors() {
    frames.forEach((f) => {
      if (!f.object) return;
      const attr = f.object.geometry.getAttribute("color");
      if (!attr) return;
      paintCloudColors(f.positions, attr.array);
      // 同步基础色副本，避免高亮还原时拿到旧配色
      if (f.object.userData.baseColors)
        f.object.userData.baseColors.set(attr.array);
      attr.needsUpdate = true;
    });
    $("rowPointColor").classList.toggle("disabled", colorByHeight);
    $("swColorH").classList.toggle("on", colorByHeight);
    $("setPointColor").disabled = colorByHeight;
    // 重绘后按当前选中态重新叠加高亮
    refreshPointHighlight();
    saveSettings();
  }

  function onPointColorChange() {
    pointColor = $("setPointColor").value;
    if (!colorByHeight) updateColors();
    saveSettings();
  }

  function updateSubViewClipping(key) {
    const sv = subViews[key];
    if (!sv || !sv.renderer) return;
    const r = subViewClipRanges[key];
    const axis = sv.clipAxis; // 0=X, 1=Y, 2=Z
    const nMin = new THREE.Vector3();
    nMin.setComponent(axis, 1);
    const planeMin = new THREE.Plane(nMin, -r.min);
    const nMax = new THREE.Vector3();
    nMax.setComponent(axis, -1);
    const planeMax = new THREE.Plane(nMax, r.max);
    sv.renderer.clippingPlanes = [planeMin, planeMax];
  }

  /** 无选中/切帧后：恢复三视图默认深度裁剪（世界轴 ±100 或滑条范围） */
  function resetSubViewClipping() {
    ["top", "front", "side"].forEach(updateSubViewClipping);
  }

  function clearPointCloudGroup() {
    while (pointCloudGroup.children.length) {
      const c = pointCloudGroup.children[0];
      c.geometry.dispose();
      c.material.dispose();
      pointCloudGroup.remove(c);
    }
  }

  function makeCloudObject(positions) {
    const colors = new Float32Array(positions.length);
    paintCloudColors(positions, colors);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.PointsMaterial({
      size: pointSize,
      vertexColors: true,
      sizeAttenuation: true,
    });
    const obj = new THREE.Points(geo, mat);
    // 基础色副本：高亮时从它派生荧光色，取消/切帧时用它无损还原
    obj.userData.baseColors = colors.slice();
    return obj;
  }

  // ===================== cuboid helpers =====================
  function getBoxAxes(group) {
    return {
      x: new THREE.Vector3(1, 0, 0).applyQuaternion(group.quaternion),
      y: new THREE.Vector3(0, 1, 0).applyQuaternion(group.quaternion),
      z: new THREE.Vector3(0, 0, 1).applyQuaternion(group.quaternion),
    };
  }
  function getBoxSize(group) {
    const s = group.userData && group.userData.size;
    return s
      ? { x: s.x, y: s.y, z: s.z }
      : { x: group.scale.x, y: group.scale.y, z: group.scale.z };
  }
  function setBoxSize(group, size) {
    const nx = Math.max(size.x, MIN_BOX_SIZE);
    const ny = Math.max(size.y, MIN_BOX_SIZE);
    const nz = Math.max(size.z, MIN_BOX_SIZE);
    group.scale.set(nx, ny, nz);
    group.userData.size = { x: nx, y: ny, z: nz };
  }

  // ===================== 3D 框浮动标签（Sprite + CanvasTexture） =====================
  /** A 方案：类别名 + 所有"已设置"的属性，格式「类别 · 遮挡:部分 · 截断补全:无」 */
  function buildBoxLabelText(ann) {
    const name = getLabelName(ann.label_id);
    const parts = [];
    ATTRIBUTE_CATEGORIES.forEach((cat) => {
      const v = getAttrValue(ann.id, cat.name);
      if (v) parts.push(cat.name + ":" + v);
    });
    return parts.length ? name + " · " + parts.join(" · ") : name;
  }

  function makeBoxLabelTexture(ann) {
    const text = buildBoxLabelText(ann);
    // 标签画到更小尺寸后，纹理分辨率提高一档，避免小字号发虚
    const dpr = 3;
    const fontPx = 20;
    const padX = 12, padY = 7;
    const cv = document.createElement("canvas");
    const ctx = cv.getContext("2d");
    ctx.font = "600 " + fontPx + "px system-ui, sans-serif";
    const w = Math.ceil(ctx.measureText(text).width) + padX * 2;
    const h = fontPx + padY * 2;
    cv.width = w * dpr;
    cv.height = h * dpr;
    ctx.scale(dpr, dpr);
    ctx.font = "600 " + fontPx + "px system-ui, sans-serif";
    ctx.textBaseline = "middle";
    const r = 7;
    ctx.beginPath();
    ctx.moveTo(r, 0);
    ctx.lineTo(w - r, 0);
    ctx.quadraticCurveTo(w, 0, w, r);
    ctx.lineTo(w, h - r);
    ctx.quadraticCurveTo(w, h, w - r, h);
    ctx.lineTo(r, h);
    ctx.quadraticCurveTo(0, h, 0, h - r);
    ctx.lineTo(0, r);
    ctx.quadraticCurveTo(0, 0, r, 0);
    ctx.closePath();
    ctx.fillStyle = "rgba(12,18,26,0.82)";
    ctx.fill();
    ctx.strokeStyle = getLabelColor(ann.label_id);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = "#e8f0f7";
    ctx.fillText(text, padX, h / 2 + 1);
    const tex = new THREE.CanvasTexture(cv);
    tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return { texture: tex, aspect: w / h };
  }

  function createBoxLabel(ann) {
    if (ann.labelSprite) return;
    const { texture, aspect } = makeBoxLabelTexture(ann);
    const mat = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      // 屏幕大小固定：不随相机距离、框尺寸缩放而改变
      sizeAttenuation: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.userData.labelAspect = aspect;
    sprite.scale.set(aspect, 1, 1); // 占位，真实尺寸每帧由 syncBoxLabels 按相机投影算
    sprite.renderOrder = 999;
    sprite.userData.isBoxLabel = true;
    sprite.userData.annotationId = ann.id;
    sprite.userData.frameIndex = ann.frame_index;
    // 专用层：主视图相机 enable，三视图相机不 enable → 只在主视图显示
    sprite.layers.set(LABEL_LAYER);
    sprite.visible = false;
    annotationGroup.add(sprite);
    ann.labelSprite = sprite;
    ann._labelSig = buildBoxLabelText(ann);
  }

  /** 属性/类别变化后重绘标签纹理 */
  function refreshBoxLabel(annId) {
    annotations.forEach((ann) => {
      if (ann.id !== annId) return;
      if (!ann.labelSprite) {
        createBoxLabel(ann);
        return;
      }
      const text = buildBoxLabelText(ann);
      if (text === ann._labelSig) return; // 文字没变，跳过重绘
      const { texture, aspect } = makeBoxLabelTexture(ann);
      const old = ann.labelSprite.material.map;
      ann.labelSprite.material.map = texture;
      ann.labelSprite.material.needsUpdate = true;
      if (old && old.dispose) old.dispose();
      ann.labelSprite.userData.labelAspect = aspect;
      ann._labelSig = text;
    });
  }

  /** 所有 3D 框标签统一开关 */
  function setAllBoxLabelsVisible(v) {
    boxLabelsVisible = !!v;
    syncBoxLabels();
  }

  const _boxLabelPos = new THREE.Vector3();
  /** 标签世界尺寸：按相机投影反算，使屏幕高度占比恒为 LABEL_SCREEN_H */
  function labelWorldScaleY() {
    if (camera.isOrthographicCamera) {
      const frustumH = camera.top - camera.bottom;
      return (LABEL_SCREEN_H * frustumH) / (camera.zoom || 1);
    }
    const fovRad = ((camera.fov || 60) * Math.PI) / 180;
    return LABEL_SCREEN_H * 2 * Math.tan(fovRad / 2);
  }
  /** 每帧：标签锚定在框的顶点角（随框旋转），屏幕大小恒定；显隐跟随框所在帧 + 全局开关 */
  function syncBoxLabels() {
    if (!annotationGroup) return;
    const sy = labelWorldScaleY();
    annotations.forEach((ann) => {
      if (!ann.labelSprite) {
        createBoxLabel(ann); // 兜底：restore/import 路径新建的框补建标签
        return;
      }
      // 兜底检测：任何路径改了类别/属性都会让签名变化 → 重绘纹理
      const text = buildBoxLabelText(ann);
      if (text !== ann._labelSig) refreshBoxLabel(ann.id);
      const show =
        boxLabelsVisible &&
        ann.group &&
        ann.group.visible &&
        ann.frame_index === currentFrameIndex;
      ann.labelSprite.visible = !!show;
      if (!show) return;
      // 以框本地顶角 (0.5,0.5,0.5) 为锚点：框旋转时标签跟着那个角走
      _boxLabelPos.set(0.5, 0.5, 0.5);
      ann.group.localToWorld(_boxLabelPos);
      ann.labelSprite.position.copy(_boxLabelPos);
      const aspect = ann.labelSprite.userData.labelAspect || 1;
      ann.labelSprite.scale.set(sy * aspect, sy, 1);
    });
  }

  // ===================== 主视图旋转中心靶心 =====================
  // 主视图 OrbitControls 围绕 controls.target 旋转；此靶心实时标记该点，
  // 便于在调试/改代码时直观看到「绕哪个原点旋转」。注意与世界原点 AxesHelper 不同：
  // controls.target 会随 fitView / 聚焦标注而移动，靶心始终跟随它。
  function makeRotationOriginTexture() {
    const S = 128;
    const c = document.createElement("canvas");
    c.width = c.height = S;
    const ctx = c.getContext("2d");
    const mid = S / 2;
    const arm = S * 0.42; // 十字臂长
    const gap = S * 0.12; // 中心留空，避免遮住中心点
    ctx.clearRect(0, 0, S, S);
    // 白色描边保证在任意点云颜色上都可见
    ctx.lineCap = "round";
    const drawCross = (color, width, len) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(mid - len, mid);
      ctx.lineTo(mid - gap, mid);
      ctx.moveTo(mid + gap, mid);
      ctx.lineTo(mid + len, mid);
      ctx.moveTo(mid, mid - len);
      ctx.lineTo(mid, mid - gap);
      ctx.moveTo(mid, mid + gap);
      ctx.lineTo(mid, mid + len);
      ctx.stroke();
    };
    drawCross("rgba(0,0,0,0.85)", 10, arm);
    drawCross("#22e0c8", 5, arm);
    // 中心圆环 + 实心点
    ctx.strokeStyle = "rgba(0,0,0,0.85)";
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(mid, mid, S * 0.085, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "#22e0c8";
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(mid, mid, S * 0.03, 0, Math.PI * 2);
    ctx.fill();
    const tex = new THREE.CanvasTexture(c);
    tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  }

  function createRotationOriginMarker() {
    if (rotationOriginSprite) return;
    const mat = new THREE.SpriteMaterial({
      map: makeRotationOriginTexture(),
      transparent: true,
      opacity: 0.8, // 略透明，弱化存在感但仍清晰可辨
      depthTest: false,
      depthWrite: false,
      sizeAttenuation: false, // 屏幕大小固定
    });
    const sprite = new THREE.Sprite(mat);
    sprite.renderOrder = 1000;
    sprite.layers.set(ORIGIN_LAYER); // 主相机 enable，三视图不 enable → 只在主视图显示
    scene.add(sprite);
    rotationOriginSprite = sprite;
  }

  /** 每帧：靶心跟随旋转中心 controls.target，屏幕尺寸恒定，显隐随全局开关 */
  function syncRotationOrigin() {
    if (!rotationOriginSprite) return;
    rotationOriginSprite.visible = !!rotationOriginVisible;
    if (!rotationOriginVisible) return;
    rotationOriginSprite.position.copy(controls.target);
    const sy = (ORIGIN_SCREEN_H / LABEL_SCREEN_H) * labelWorldScaleY();
    rotationOriginSprite.scale.set(sy, sy, 1);
  }

  function createRotationHandles(group) {
    // 半径与原版一致 0.1m；depthTest=false + renderOrder 保证不被框体遮住拾取
    const handleGeo = new THREE.SphereGeometry(ROT_HANDLE_RADIUS, 16, 12);
    const handleMat = new THREE.MeshBasicMaterial({
      color: 0xff4444,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    });
    const container = new THREE.Group();
    const top = new THREE.Mesh(handleGeo, handleMat);
    const side = new THREE.Mesh(handleGeo, handleMat.clone());
    top.userData = { isRotateHandle: true, handleKind: "top" };
    side.userData = { isRotateHandle: true, handleKind: "side" };
    top.renderOrder = 10;
    side.renderOrder = 10;
    top.layers.set(HANDLE_LAYER);
    side.layers.set(HANDLE_LAYER);
    container.add(top, side);
    container.userData = {
      isHandleFrame: true,
      boxId: group.userData.annotationId,
      frameIndex: group.userData.frameIndex,
      handles: [top, side],
    };
    placeRotationHandles(container, group);
    return container;
  }

  function placeRotationHandles(handleGroup, group) {
    if (!handleGroup) return;
    const size = getBoxSize(group);
    const gap = ROT_HANDLE_GAP + ROT_HANDLE_RADIUS;
    handleGroup.position.copy(group.position);
    handleGroup.quaternion.copy(group.quaternion);
    const handles = handleGroup.userData.handles || [];
    if (handles[0]) handles[0].position.set(0, 0, size.z / 2 + gap);
    if (handles[1]) handles[1].position.set(size.x / 2 + gap, 0, 0);
    handleGroup.updateMatrixWorld(true);
  }

  function syncRotationHandles() {
    annotationGroup.children.forEach((g) => {
      if (!g.userData) return;
      // 同一物体的 id 跨帧重复，找"所属框"必须同时比对帧号且限定是框体
      const findOwner = (boxId, frameIndex) =>
        annotationGroup.children.find(
          (c) =>
            c.userData &&
            c.userData.annotationId === boxId &&
            c.userData.frameIndex === frameIndex &&
            c.userData.isCuboid,
        );
      if (g.userData.isHandleFrame) {
        const target = findOwner(g.userData.boxId, g.userData.frameIndex);
        if (target) placeRotationHandles(g, target);
      }
      if (g.userData.isOrient) {
        const target = findOwner(g.userData.boxId, g.userData.frameIndex);
        if (target) placeOrientFrame(g, target);
      }
    });
  }

  function createCuboidMesh(ann) {
    const data = JSON.parse(ann.data);
    const color = new THREE.Color(getLabelColor(ann.label_id));
    const unitGeo = new THREE.BoxGeometry(1, 1, 1);
    const edges = new THREE.EdgesGeometry(unitGeo);
    const lineBox = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color }),
    );
    const fillMesh = new THREE.Mesh(
      unitGeo,
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.15,
        depthWrite: false,
      }),
    );
    // 标记为框的半透明填充面：三视图渲染期间临时隐藏，避免蒙版冲淡荧光点
    fillMesh.userData.isFillMesh = true;
    const group = new THREE.Group();
    group.add(lineBox, fillMesh);
    group.position.set(data.position.x, data.position.y, data.position.z);
    group.rotation.set(data.rotation.x, data.rotation.y, data.rotation.z);
    setBoxSize(group, data.scale);
    group.userData.annotationId = ann.id;
    // 记录该网格属于哪一帧：id 跨帧重复，高亮/拾取都需要 (id, frameIndex)
    group.userData.frameIndex = ann.frame_index;
    group.userData.isCuboid = true;
    return group;
  }

  /** 朝向箭头：0=+Y 1=+X 2=-Y 3=-X（本地系） */
  function facingFromAnn(ann) {
    if (!ann) return 0;
    if (ann.facing != null) return ann.facing | 0;
    try {
      const raw = safeParse(ann.attribute_values, {});
      if (raw && raw.facing != null) return raw.facing | 0;
    } catch (e) {
      /* ignore */
    }
    return 0;
  }

  function setFacingOnAnn(ann, facing) {
    ann.facing = (((facing | 0) % 4) + 4) % 4;
    let vals = {};
    try {
      vals = JSON.parse(ann.attribute_values || "{}");
    } catch (e) {
      vals = {};
    }
    vals.facing = ann.facing;
    ann.attribute_values = JSON.stringify(vals);
  }

  const ORIENTATION_NAMES = ["前 +Y", "右 +X", "后 −Y", "左 −X"];

  function cycleFacing() {
    const ann = getAnn(selectedAnnotationId, selectedAnnotationFrame);
    if (!ann || !ann.group || ann.frame_index !== currentFrameIndex) {
      toast("请先选中本帧的一个框");
      return;
    }
    if (guardReviewLock()) return;
    beginGesture();
    const next = (facingFromAnn(ann) + 1) % 4;
    setFacingOnAnn(ann, next);
    placeOrientFrame(ann.orientFrame, ann.group);
    cacheAnn(ann);
    updateFloatingInfo();
    // 顶视图按新箭头方向重新取景（箭头朝上）
    centerSubViewsOnAnnotation(ann.id, { keepZoom: false });
    toast(
      "人/车辆朝向 → " + ORIENTATION_NAMES[next] + "（已写入导出字段）",
      1400,
    );
  }

  /**
   * 主视图朝向指示：按 facing 指定本地方向
   * facing 0:+Y 1:+X 2:-Y 3:-X；仅 ORIENT_LAYER，三视图不显示
   */
  function createOrientFrame(group) {
    const matCone = new THREE.MeshBasicMaterial({
      color: 0x409eff,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    const matStem = new THREE.MeshBasicMaterial({
      color: 0x6eb6ff,
      depthTest: false,
      transparent: true,
      opacity: 0.85,
    });
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.4, 12), matCone);
    // ConeGeometry 顶点朝 +Y
    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.045, 0.045, 0.28, 8),
      matStem,
    );
    cone.layers.set(ORIENT_LAYER);
    stem.layers.set(ORIENT_LAYER);
    cone.renderOrder = 8;
    stem.renderOrder = 8;
    const frame = new THREE.Group();
    frame.add(stem, cone);
    frame.userData = {
      isOrient: true,
      boxId: group.userData.annotationId,
      frameIndex: group.userData.frameIndex,
      cone,
      stem,
    };
    placeOrientFrame(frame, group);
    return frame;
  }

  function placeOrientFrame(frame, group) {
    if (!frame || !group) return;
    const size = getBoxSize(group);
    frame.position.copy(group.position);
    frame.quaternion.copy(group.quaternion);
    // 虚线框没有对应标注（boxId 为空），朝向由创建时写入 facingOverride 指定
    const ann = getAnn(frame.userData && frame.userData.boxId);
    const facing =
      ann != null
        ? facingFromAnn(ann)
        : frame.userData && frame.userData.facingOverride != null
          ? frame.userData.facingOverride
          : 0;
    // 在框本地系：0=+Y 1=+X 2=-Y 3=-X，再叠到 world（frame 已随框旋转）
    const dirs = [
      { ax: "y", sign: 1 },
      { ax: "x", sign: 1 },
      { ax: "y", sign: -1 },
      { ax: "x", sign: -1 },
    ];
    const d = dirs[facing] || dirs[0];
    const half = d.ax === "y" ? size.y / 2 : size.x / 2;
    const tip = half + 0.32;
    const tipPos = { x: 0, y: 0, z: 0 };
    tipPos[d.ax] = d.sign * tip;
    const stemPos = { x: 0, y: 0, z: 0 };
    stemPos[d.ax] = d.sign * (tip - 0.28);
    // 圆锥默认 +Y；需转到目标轴
    // +Y 不动；-Y 绕 X 转 π；+X 绕 Z 转 -π/2；-X 绕 Z 转 π/2
    let quat = null;
    if (d.ax === "y" && d.sign > 0) quat = new THREE.Quaternion();
    else if (d.ax === "y" && d.sign < 0)
      quat = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(Math.PI, 0, 0),
      );
    else if (d.ax === "x" && d.sign > 0)
      quat = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(0, 0, -Math.PI / 2),
      );
    else
      quat = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(0, 0, Math.PI / 2),
      );
    if (frame.userData.cone) {
      frame.userData.cone.position.set(tipPos.x, tipPos.y, tipPos.z);
      frame.userData.cone.quaternion.copy(quat);
    }
    if (frame.userData.stem) {
      frame.userData.stem.position.set(stemPos.x, stemPos.y, stemPos.z);
      frame.userData.stem.quaternion.copy(quat);
    }
    frame.updateMatrixWorld(true);
  }

  function syncOrientFrames() {
    annotationGroup.children.forEach((g) => {
      if (!g.userData || !g.userData.isOrient) return;
      const target = annotationGroup.children.find(
        (c) =>
          c.userData &&
          c.userData.annotationId === g.userData.boxId &&
          c.userData.frameIndex === g.userData.frameIndex &&
          c.userData.isCuboid,
      );
      if (target) placeOrientFrame(g, target);
    });
  }

  function setOrientColor(frame, colorHex) {
    if (!frame || !frame.userData) return;
    if (frame.userData.cone) frame.userData.cone.material.color.set(colorHex);
    if (frame.userData.stem) frame.userData.stem.material.color.set(colorHex);
  }

  /**
   * 按 id 取标注。同一物体在各帧共用一个 id，因此这里默认只在「当前帧」内解析，
   * 必要时用 frameIndex 显式指定帧；(id, frame_index) 才是唯一定位。
   */
  function getAnn(id, frameIndex) {
    if (id == null) return null;
    const fi = frameIndex != null ? frameIndex : currentFrameIndex;
    // 优先当前帧内匹配
    let hit = annotations.find((a) => a.id === id && a.frame_index === fi);
    if (hit) return hit;
    // 该 id 在当前帧没有 → 取任意一帧（用于跨帧取来源框等场景）
    return annotations.find((a) => a.id === id) || null;
  }

  function parseAnnData(ann) {
    try {
      return JSON.parse(ann.data);
    } catch {
      return null;
    }
  }

  function syncFromAnn(a) {
    const p = a.group.position;
    // 与原版一致：用四元数取欧拉角（XYZ），避免只改 quaternion 后 rotation 不同步
    const eul = new THREE.Euler().setFromQuaternion(a.group.quaternion, "XYZ");
    a.group.rotation.copy(eul);
    const s = getBoxSize(a.group);
    a.data = JSON.stringify({
      position: { x: p.x, y: p.y, z: p.z },
      rotation: { x: eul.x, y: eul.y, z: eul.z },
      scale: s,
    });
    liveBoxPosition = { x: p.x, y: p.y, z: p.z };
    liveBoxSize = { x: s.x, y: s.y, z: s.z };
  }

  // corner scale handles (main view, layer 0)
  function rebuildCornerHandles() {
    // keep simple: platform uses subview edge resize; main uses gizmo only
  }

  /** 下一个物体 ID：同一运动物体的所有帧共用，取值与轨迹序列同源（先到先得） */
  function nextObjectId() {
    const t = ++trackSeq;
    return Math.max(++annSeq, t);
  }

  /**
   * 为一个全新的物体同时分配 id 与 track_id（两者取值相同，保证「同物体同 id」）。
   * 只有新画的框走这里；补全/复制一律沿用来源框的 id 与 track_id。
   */
  function newObjectIdentities() {
    const n = ++trackSeq;
    annSeq = Math.max(annSeq, n);
    selectedTrackId = n;
    return { id: n, trackId: n };
  }

  function createAnnotation(pos, rot, scale, opts) {
    if (!hydrating) beginGesture();
    // 物体 ID：同一轨迹的所有帧共用同一个 id；补全/复制沿用来源框的 id，
    // 不再每帧新建编号（因此 (id, frame_index) 才是唯一位置，见 getAnn）。
    let trackId = opts && opts.trackId != null ? opts.trackId : null;
    if (trackId == null && !(opts && opts.id != null)) {
      // 既没有 track 也没有 id：这是一条全新的独立标注，分配新身份
      const ids = newObjectIdentities();
      trackId = ids.trackId;
      opts = Object.assign({}, opts, { id: ids.id, trackId });
    }
    let id;
    if (opts && opts.id != null) {
      id = opts.id;
      if (id > annSeq) annSeq = id;
    } else if (trackId != null) {
      // 同一轨迹在其他帧已有记录 → 直接沿用其物体 ID
      const sibling = annotations.find((a) => a.track_id === trackId);
      id = sibling && sibling.id != null ? sibling.id : nextObjectId();
    } else {
      id = nextObjectId();
    }
    const labelId =
      opts && opts.labelId != null
        ? opts.labelId
        : selectedLabelId || DEFAULT_LABELS[0].id;
    const ann = {
      id,
      label_id: labelId,
      track_id: trackId,
      frame_index:
        opts && opts.frameIndex != null ? opts.frameIndex : currentFrameIndex,
      is_keyframe: opts && opts.isKeyframe != null ? !!opts.isKeyframe : true,
      annotation_type: "cuboid",
      attribute_values: "{}",
      data: JSON.stringify({ position: pos, rotation: rot, scale }),
      group: null,
      handleFrame: null,
    };
    const group = createCuboidMesh(ann);
    annotationGroup.add(group);
    const hf = createRotationHandles(group);
    // 原版：当前帧的框在子视图始终有红球手柄（layer 3）
    hf.visible = ann.frame_index === currentFrameIndex;
    annotationGroup.add(hf);
    const of = createOrientFrame(group);
    of.visible = ann.frame_index === currentFrameIndex;
    annotationGroup.add(of);
    ann.group = group;
    ann.handleFrame = hf;
    ann.orientFrame = of;
    annotations.push(ann);
    createBoxLabel(ann);
    placeOrientFrame(of, group);
    cacheAnn(ann);
    return ann;
  }

  function cacheAnn(ann) {
    const key = String(frameTaskId(ann.frame_index));
    if (!annotationsByTask[key]) annotationsByTask[key] = [];
    // 同一物体跨帧共用 id，缓存键必须带上帧号才能唯一定位一条记录
    const idx = annotationsByTask[key].findIndex(
      (a) => a.id === ann.id && a.frame_index === ann.frame_index,
    );
    const plain = {
      id: ann.id,
      label_id: ann.label_id,
      track_id: ann.track_id,
      frame_index: ann.frame_index,
      is_keyframe: ann.is_keyframe,
      annotation_type: "cuboid",
      attribute_values: ann.attribute_values,
      data: ann.data,
    };
    if (idx >= 0) annotationsByTask[key][idx] = plain;
    else annotationsByTask[key].push(plain);
    scheduleSave();
  }

  function frameTaskId(fi) {
    const f = frames[fi];
    return f && f.task_id != null ? f.task_id : localTaskBase + fi;
  }

  function refreshAnnotationsFromCache() {
    // rebuild scene meshes for current frame from annotations list
    annotations.forEach((ann) => {
      if (!ann.group) {
        ann.group = createCuboidMesh(ann);
        ann.handleFrame = createRotationHandles(ann.group);
      }
      createBoxLabel(ann);
    });
  }

  function selectAnnotation(id) {
    selectedAnnotationId = id;
    // 同一物体跨帧共用 id，因此「当前选中的是哪一条记录」必须带上帧号
    selectedAnnotationFrame = id != null ? currentFrameIndex : null;
    // 取消选中（点空白 / Esc）时连轨迹一起清掉，帧条小点随之消失。
    // 注意：切帧导致当前帧无框走的是 showFrame 里的直接赋值，不经过这里，
    // 因此选中轨迹仍保留（A 方案：小点继续按轨迹关键帧分布显示）。
    if (id == null) selectedTrackId = null;

    const pickedAnn = getAnn(id, selectedAnnotationFrame);
    if (id != null && pickedAnn && pickedAnn.track_id != null) {
      selectedTrackId = pickedAnn.track_id;
    }

    transformControls.detach();

    // 遍历 annotationGroup：框体高亮 + 手柄可见性
    // ★ 手柄坐标系没有 annotationId（只有 boxId），不能用 annotationId 过滤
    annotationGroup.children.forEach((g) => {
      if (!g.userData) return;

      // --- 旋转手柄坐标系：仅当前帧显示（与原版一致，子视图 layer3） ---
      if (g.userData.isHandleFrame) {
        // id 跨帧重复，必须按 (id, 帧) 解析；箭头/手柄自带 frameIndex
        const owner = getAnn(g.userData.boxId, g.userData.frameIndex);
        g.visible =
          !!owner &&
          owner.frame_index === currentFrameIndex &&
          (g.userData.frameIndex == null ||
            g.userData.frameIndex === currentFrameIndex);
        return;
      }
      if (g.userData.isOrient) {
        // 朝向箭头是"选中框"的辅助信息：只在选中**同一帧**该框时显示。
        // 只比 id 会把其它帧的同号箭头一起点亮（多个箭头乱飘）。
        const isSel =
          id != null &&
          g.userData.boxId === id &&
          g.userData.frameIndex === selectedAnnotationFrame;
        g.visible = isSel && selectedAnnotationFrame === currentFrameIndex;
        if (g.visible) setOrientColor(g, 0x00ffff);
        return;
      }

      // --- 立方体框体 ---
      if (g.userData.annotationId == null) return;
      // id 在跨帧间重复，高亮要同时比对帧号，避免把别的帧的同号框也点亮
      const isSelected =
        g.userData.annotationId === id &&
        g.userData.frameIndex === selectedAnnotationFrame;
      const ann = getAnn(g.userData.annotationId, g.userData.frameIndex);
      g.traverse((c) => {
        if (c.userData && c.userData.isRotateHandle) return;
        if (c.isLineSegments && c.material) {
          if (isSelected) {
            c.material.color.set(0x00ffff);
          } else {
            c.material.color.set(getLabelColor(ann ? ann.label_id : null));
          }
        }
        if (c.isMesh && c.material && c.material.transparent) {
          c.material.opacity = isSelected ? 0.3 : 0.15;
        }
      });
    });

    if (id != null) {
      // id 在跨帧间重复（同一物体共用），必须同时按帧号定位，
      // 否则会拿到别的帧的同号框，导致 gizmo 挂在 A 框、屏幕上是 B 框，
      // 表现为"拖动时框不动、坐标轴和箭头在动"。
      const target = annotationGroup.children.find(
        (g) =>
          g.userData &&
          g.userData.annotationId === id &&
          g.userData.frameIndex === selectedAnnotationFrame &&
          g.userData.isCuboid,
      );
      if (target) {
        transformControls.attach(target);
        transformControls.setMode("translate");
        transformControls.setSpace("local");
        // attach 时 TransformControls 会重建内部 gizmo 子对象，重新锁一次图层
        liveBoxSize = getBoxSize(target);
        liveBoxPosition = {
          x: target.position.x,
          y: target.position.y,
          z: target.position.z,
        };
        centerSubViewsOnAnnotation(id);
      }
    } else {
      liveBoxPosition = null;
      liveBoxSize = null;
      // 取消选中：恢复默认深度裁剪，避免三视图仍卡在上一个框的薄片
      resetSubViewClipping();
    }
    refreshGhostBox();
    refreshUI();
    // 选中/取消选中：同步框内点云荧光高亮（A 方案：此刻重算一次）
    refreshPointHighlight();
  }

  function selectTrack(trackId) {
    selectedTrackId = selectedTrackId === trackId ? null : trackId;
    const ann = annotations.find(
      (a) =>
        a.track_id === selectedTrackId && a.frame_index === currentFrameIndex,
    );
    if (ann) {
      selectAnnotation(ann.id);
    } else {
      // 当前帧没有该轨迹的框 → 显示虚线预览框
      selectedAnnotationId = null;
      selectedAnnotationFrame = null;
      transformControls.detach();
      refreshGhostBox();
      refreshUI();
    }
  }

  function selectLabelAndDraw(labelId) {
    selectedLabelId = labelId;
    setTool("cuboid");
    updateLabelButton();
  }

  function updateLabelButton() {
    const l = labels.find((x) => x.id === selectedLabelId);
    $("labelBtnText").textContent = l ? l.name : "请选择标签";
    $("labelBtnText").style.color = l ? l.color : "";
    // 快捷键切标签时同步看板高亮
    if (labelMenuOpen) renderLabelGrid();
  }

  function updateFloatingInfo() {
    const ann = getAnn(selectedAnnotationId, selectedAnnotationFrame);
    const box = $("floatingInfo");
    if (!ann) {
      if (box) box.hidden = true;
      if ($("btnDelete")) $("btnDelete").disabled = true;
      if ($("btnDelete2")) $("btnDelete2").disabled = true;
      if ($("dimTop")) $("dimTop").textContent = "长 - · 宽 - · 高 -";
      if ($("dimFront")) $("dimFront").textContent = "长 - · 宽 - · 高 -";
      if ($("dimSide")) $("dimSide").textContent = "长 - · 宽 - · 高 -";
      return;
    }
    if (box) box.hidden = false;
    if ($("btnDelete")) $("btnDelete").disabled = false;
    if ($("btnDelete2")) $("btnDelete2").disabled = false;
    if ($("infoId")) $("infoId").textContent = ann.id;
    if ($("infoLabel")) $("infoLabel").textContent = getLabelName(ann.label_id);
    const d = parseAnnData(ann) || {};
    const p = liveBoxPosition || d.position || { x: 0, y: 0, z: 0 };
    const s = liveBoxSize || d.scale || { x: 0, y: 0, z: 0 };
    if ($("infoPos"))
      $("infoPos").textContent =
        p.x.toFixed(2) + "/" + p.y.toFixed(2) + "/" + p.z.toFixed(2);
    if ($("infoSize"))
      $("infoSize").textContent =
        s.x.toFixed(2) + "/" + s.y.toFixed(2) + "/" + s.z.toFixed(2);
    if ($("infoTrack"))
      $("infoTrack").textContent =
        ann.track_id != null ? "T" + ann.track_id : "-";
    if ($("infoFacing"))
      $("infoFacing").textContent =
        ORIENTATION_NAMES[facingFromAnn(ann)] || "前 +Y";
    let pts = "—";
    try {
      pts = String(countPointsInBox(ann));
    } catch (e) {
      /* ignore */
    }
    if ($("infoPts")) $("infoPts").textContent = pts;
    if ($("infoDist"))
      $("infoDist").textContent =
        Math.sqrt(p.x * p.x + p.y * p.y + p.z * p.z).toFixed(2) + "m";
    const f = frames[currentFrameIndex];
    const n = f ? f.positions.length / 3 : 0;
    if ($("infoCloud"))
      $("infoCloud").textContent =
        n >= 10000 ? (n / 10000).toFixed(2) + "万" : String(n);
    const refs = SIZE_REF[ann.label_id];
    if ($("infoRef")) {
      $("infoRef").textContent = refs
        ? refs
            .map((r) => r.name + " " + r.l + "×" + r.w + "×" + r.h)
            .join(" | ")
        : "—";
    }
    const dimText =
      "长 " +
      s.x.toFixed(2) +
      " · 宽 " +
      s.y.toFixed(2) +
      " · 高 " +
      s.z.toFixed(2);
    if ($("dimTop")) $("dimTop").textContent = dimText;
    if ($("dimFront")) $("dimFront").textContent = dimText;
    if ($("dimSide")) $("dimSide").textContent = dimText;
  }

  // ===================== center subviews（照搬 Annotate3D.vue） =====================
  function projectBoxOnAxis(group, axisName) {
    const size = getBoxSize(group);
    const axes = getBoxAxes(group);
    const center = group.position;
    const half = size[axisName] / 2;
    const c = center.dot(axes[axisName]);
    return { min: c - half, max: c + half, size: size[axisName] };
  }

  /** 框 + 旋转手柄在屏幕上的投影包围盒 */
  function measureSubViewContent(group, sv) {
    const cam = sv && sv.camera;
    if (!cam || !sv.container) return null;
    const rect = sv.container.getBoundingClientRect();
    const screen = projectCuboidCorners(group, cam, rect);
    const pts = screen.map((p) => ({ x: p.x - rect.left, y: p.y - rect.top }));
    const size = getBoxSize(group);
    const axes = getBoxAxes(group);
    const gap = ROT_HANDLE_GAP + ROT_HANDLE_RADIUS;
    for (const handleWorld of [
      group.position.clone().addScaledVector(axes.z, size.z / 2 + gap),
      group.position.clone().addScaledVector(axes.x, size.x / 2 + gap),
    ]) {
      const hp = projectToScreen(handleWorld, cam, rect);
      pts.push({ x: hp.x - rect.left, y: hp.y - rect.top });
    }
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    return {
      rect,
      minX: Math.min.apply(null, xs),
      maxX: Math.max.apply(null, xs),
      minY: Math.min.apply(null, ys),
      maxY: Math.max.apply(null, ys),
      w: Math.max.apply(null, xs) - Math.min.apply(null, xs),
      h: Math.max.apply(null, ys) - Math.min.apply(null, ys),
    };
  }

  function fitSubViewZoomToBox(group, sv) {
    const cam = sv && sv.camera;
    if (!cam || !sv.container) return;
    const viewW = sv.container.clientWidth || 1;
    const viewH = sv.container.clientHeight || 1;
    const marginX = 1.12;
    const marginY = 1.4;
    for (let i = 0; i < 2; i++) {
      const m = measureSubViewContent(group, sv);
      if (!m || m.w < 1e-6 || m.h < 1e-6) return;
      const factor = Math.min(viewW / (m.w * marginX), viewH / (m.h * marginY));
      cam.zoom = Math.max(0.02, Math.min(200, cam.zoom * factor));
      cam.updateProjectionMatrix();
    }
  }

  /** 框局部系下的朝向单位向量（与箭头/facing 一致） */
  function facingLocalDir(ann, axes) {
    const f = facingFromAnn(ann);
    const a = axes || (ann && ann.group ? getBoxAxes(ann.group) : null);
    if (!a) return new THREE.Vector3(0, 1, 0);
    // 0:+Y 1:+X 2:-Y 3:-X
    if (f === 1) return a.x.clone();
    if (f === 2) return a.y.clone().negate();
    if (f === 3) return a.x.clone().negate();
    return a.y.clone();
  }

  function centerSubViewsOnAnnotation(annotationId, options) {
    const keepZoom = options && options.keepZoom === true;
    if (annotationId == null) return;
    const ann = getAnn(annotationId);
    const group = ann && ann.group;
    if (!group) return;

    group.updateMatrixWorld(true);
    const axes = getBoxAxes(group);
    const localX = axes.x,
      localY = axes.y,
      localZ = axes.z;
    const boxCenter = group.position.clone();
    const size = getBoxSize(group);
    const handleGap = ROT_HANDLE_GAP + ROT_HANDLE_RADIUS;
    const handleTop = size.z / 2 + handleGap;
    const handleSide = size.x / 2 + handleGap;
    const center = boxCenter
      .clone()
      .addScaledVector(localZ, handleTop / 2)
      .addScaledVector(localX, handleSide / 2);

    const facingDir = facingLocalDir(ann, axes);

    // 侧视图：视线沿 ±X，翻转 dirSign 使箭头朝左
    //   up=Z、眼点+X → right≈+Y；眼点−X → right≈−Y
    const sideFacingY = facingDir.dot(localY);
    const sideDirSign = sideFacingY > 0.05 ? -1 : 1;

    // 前视图：视线沿 ±Y，同样只翻转 dirSign 使箭头朝左
    //   up=Z、眼点−Y → right≈+X；眼点+Y → right≈−X
    const frontFacingX = facingDir.dot(localX);
    const frontDirSign = frontFacingX > 0.05 ? 1 : -1;

    const views = [
      {
        sv: subViews.top,
        dir: localZ,
        // 顶视图：箭头朝屏幕上方
        up: facingDir.clone(),
        dirSign: 1,
      },
      {
        sv: subViews.front,
        dir: localY,
        up: localZ,
        dirSign: frontDirSign,
      },
      {
        sv: subViews.side,
        dir: localX,
        up: localZ,
        dirSign: sideDirSign,
      },
    ];

    for (const v of views) {
      const cam = v.sv && v.sv.camera;
      if (!cam || !v.sv.container) continue;

      cam.position.copy(
        boxCenter.clone().addScaledVector(v.dir, v.dirSign * 100),
      );
      cam.up.copy(v.up);
      cam.lookAt(boxCenter);
      cam.updateMatrixWorld(true);
      const m = measureSubViewContent(group, v.sv);
      if (m) {
        const right = new THREE.Vector3(),
          up = new THREE.Vector3();
        cam.matrixWorld.extractBasis(right, up, new THREE.Vector3());
        const mppX =
          (cam.right - cam.left) /
          ((v.sv.container.clientWidth || 1) * (cam.zoom || 1));
        const mppY =
          (cam.top - cam.bottom) /
          ((v.sv.container.clientHeight || 1) * (cam.zoom || 1));
        const offX =
          ((m.minX + m.maxX) / 2 - (v.sv.container.clientWidth || 1) / 2) *
          mppX;
        const offY =
          -((m.minY + m.maxY) / 2 - (v.sv.container.clientHeight || 1) / 2) *
          mppY;
        center
          .copy(boxCenter)
          .addScaledVector(right, offX)
          .addScaledVector(up, offY);
        cam.position.copy(
          center.clone().addScaledVector(v.dir, v.dirSign * 100),
        );
        cam.up.copy(v.up);
        cam.lookAt(center);
        cam.updateMatrixWorld(true);
      }
      if (!keepZoom) fitSubViewZoomToBox(group, v.sv);
    }
    refreshBoxDepthClipping(group);
  }

  function refreshBoxDepthClipping(group) {
    if (!group) return;
    group.updateMatrixWorld(true);
    const center = group.position.clone();
    // 用「该视图相机实际视线方向」切薄片：框旋转后依然切出正对相机的切片。
    // 厚度取框在该视线方向上的投影半长（OBB 投影），不加任何余量——要精确贴合框体。
    const views = [
      { sv: subViews.top, key: "top" },
      { sv: subViews.front, key: "front" },
      { sv: subViews.side, key: "side" },
    ];
    for (const v of views) {
      if (!v.sv || !v.sv.renderer || !v.sv.camera) continue;
      // 相机看向场景的方向（世界系单位向量）
      const viewDir = new THREE.Vector3();
      v.sv.camera.getWorldDirection(viewDir);
      if (viewDir.lengthSq() < 1e-12) continue;
      viewDir.normalize();
      // 框沿该视线方向的精确投影半厚（无 pad）
      const half = extentAlongDir(group, viewDir);
      const upper = center.clone().addScaledVector(viewDir, half);
      const lower = center.clone().addScaledVector(viewDir, -half);
      const pMax = new THREE.Plane().setFromNormalAndCoplanarPoint(
        viewDir.clone().negate(),
        upper,
      );
      const pMin = new THREE.Plane().setFromNormalAndCoplanarPoint(
        viewDir.clone(),
        lower,
      );
      v.sv.renderer.clippingPlanes = [pMin, pMax];
    }
  }

  /** 框在 dir 上的半投影长度（OBB 粗算） */
  function extentAlongDir(group, dir) {
    const size = getBoxSize(group);
    const axes = getBoxAxes(group);
    let half = 0;
    half += (Math.abs(axes.x.dot(dir)) * size.x) / 2;
    half += (Math.abs(axes.y.dot(dir)) * size.y) / 2;
    half += (Math.abs(axes.z.dot(dir)) * size.z) / 2;
    return half;
  }

  // ===================== frames =====================
  function showFrame(fi) {
    if (fi < 0 || fi >= frames.length) return;
    currentFrameIndex = fi;
    frames.forEach((f, i) => {
      if (f.object) f.object.visible = i === fi;
    });
    annotations.forEach((ann) => {
      if (!ann.group) return;
      const vis = ann.frame_index === fi;
      ann.group.visible = vis;
      if (ann.handleFrame) ann.handleFrame.visible = vis;
      // 朝向箭头只跟随"选中框"，由 selectAnnotation 统一决定可见性，
      // 这里不按帧打开，避免未选中的框也显示箭头。
      if (ann.orientFrame) ann.orientFrame.visible = false;
    });
    transformControls.detach();
    const ann = getAnn(selectedAnnotationId, fi);
    if (ann && ann.frame_index === fi && ann.group) {
      // 同一 ID 的框在目标帧存在：选中态跨帧延续。
      // 这里必须把「选中帧号」一并更新到当前帧，否则三视图/浮层仍按旧帧号
      // 解析这条记录（subViewShownAnn 要求 ann.frame_index === currentFrameIndex），
      // 表现为「主视图的框是选中态，三视图却不加载这条框」。
      if (selectedAnnotationFrame !== fi) {
        selectAnnotation(ann.id);
      } else {
        transformControls.attach(ann.group);
        centerSubViewsOnAnnotation(ann.id, { keepZoom: false });
        // 重新点亮选中框的朝向箭头（上面已把所有箭头按帧关闭）
        if (ann.orientFrame) {
          ann.orientFrame.visible = true;
          setOrientColor(ann.orientFrame, 0x00ffff);
        }
      }
    } else {
      // 当前帧无选中框：恢复默认裁剪，避免沿用上一帧的局部切片
      if (selectedAnnotationId != null && (!ann || ann.frame_index !== fi)) {
        selectedAnnotationId = null;
        selectedAnnotationFrame = null;
      }
      resetSubViewClipping();
    }
    // 选中轨迹在当前帧没有框时，显示/更新虚线预览框
    refreshGhostBox();
    if ($("noteInput")) {
      const m = currentFrameMeta();
      // 仅当用户未在输入时更新
      if (document.activeElement !== $("noteInput")) {
        $("noteInput").value = (m && m.note) || "";
      }
    }
    updateTimerText();
    refreshUI();
    // 切帧：高亮跟随当前帧的选中框（无框则该帧还原基础色）
    refreshPointHighlight();
  }

  function goToFrame(i) {
    showFrame(i);
  }
  function prevFrame() {
    showFrame(Math.max(0, currentFrameIndex - 1));
  }
  function nextFrame() {
    showFrame(Math.min(frames.length - 1, currentFrameIndex + 1));
  }
  function togglePlay() {
    if (!frames.length) return;
    playing = !playing;
    $("btnPlay").textContent = playing ? "❚❚" : "▶";
    clearInterval(playTimer);
    if (playing)
      playTimer = setInterval(
        () => showFrame((currentFrameIndex + 1) % frames.length),
        900,
      );
  }

  function formatFrameList(list) {
    if (!Array.isArray(list) || !list.length) return "";
    return list.map((i) => i + 1).join(",");
  }

  function getTrackList() {
    const map = {};
    annotations.forEach((ann) => {
      if (ann.track_id == null) return;
      if (!map[ann.track_id]) {
        map[ann.track_id] = {
          track_id: ann.track_id,
          label_id: ann.label_id,
          frames: [],
          keyframes: [],
        };
      }
      map[ann.track_id].frames.push(ann.frame_index);
      if (ann.is_keyframe) map[ann.track_id].keyframes.push(ann.frame_index);
    });
    return Object.values(map).sort((a, b) => a.track_id - b.track_id);
  }

  function refreshUI() {
    const total = framesTotal || frames.length;
    const cur = currentFrameIndex + 1;
    if ($("chipFrames"))
      $("chipFrames").textContent = total ? cur + "/" + total : "0/0";
    if ($("frameTotal")) $("frameTotal").textContent = cur + " /" + total;
    if ($("chipTask"))
      $("chipTask").textContent = total
        ? String(frameTaskId(currentFrameIndex))
        : "-";
    if ($("progressTotal")) $("progressTotal").textContent = String(total);
    if ($("progressDone"))
      $("progressDone").textContent = String(total ? cur : 0);
    if ($("progressFill")) {
      const pct = total ? (cur / total) * 100 : 0;
      $("progressFill").style.width = pct + "%";
    }
    if ($("stageIndex"))
      $("stageIndex").textContent = total ? String(cur).padStart(2, "0") : "—";
    if ($("stageName")) {
      const f = frames[currentFrameIndex];
      $("stageName").textContent = f ? f.name : total ? "—" : "加载中…";
    }
    const trackEl = $("chipTrack");
    if (trackEl) {
      if (selectedTrackId != null) {
        trackEl.hidden = false;
        trackEl.textContent = "T" + selectedTrackId;
      } else trackEl.hidden = true;
    }

    // 底部帧条 + 左侧帧列表
    const fb = $("frameBar");
    if (fb) {
      // 小点只反映"当前选中轨迹"的关键帧分布；未选中任何框时不显示
      const selKfFrames =
        selectedTrackId != null
          ? new Set(
              annotations
                .filter(
                  (a) => a.track_id === selectedTrackId && a.is_keyframe,
                )
                .map((a) => a.frame_index),
            )
          : null;
      fb.innerHTML = "";
      frames.forEach((f, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        const hasBox = annotations.some((a) => a.frame_index === idx);
        btn.className =
          "frame-num" +
          (idx === currentFrameIndex ? " active" : "") +
          (hasBox ? " has-box" : "");
        const isSelKf = selKfFrames != null && selKfFrames.has(idx);
        btn.innerHTML =
          String(idx + 1) +
          (isSelKf ? '<span class="frame-kf-mark">◆</span>' : "");
        btn.title = isSelKf
          ? "选中轨迹 T" + selectedTrackId + " 在该帧是关键帧"
          : hasBox
            ? f.name + "（该帧有框）"
            : f.name;
        btn.onclick = () => goToFrame(idx);
        fb.appendChild(btn);
      });
    }
    if ($("railCount")) $("railCount").textContent = String(total);

    // 类别面板 classGrid
    if ($("classGrid")) {
      $("classGrid").innerHTML = labels
        .map(
          (l) =>
            '<button type="button" class="class-btn' +
            (selectedLabelId === l.id ? " on" : "") +
            '" data-label="' +
            l.id +
            '">' +
            '<span class="class-swatch" style="background:' +
            l.color +
            '"></span>' +
            '<span style="overflow:hidden;text-overflow:ellipsis">' +
            l.name +
            "</span>" +
            (l.hotkey ? '<span class="class-hk">' + l.hotkey + "</span>" : "") +
            "</button>",
        )
        .join("");
      $("classGrid")
        .querySelectorAll("[data-label]")
        .forEach((el) => {
          el.onclick = () =>
            selectLabelAndDraw(Number(el.getAttribute("data-label")));
        });
    }

    // subbar 图例
    if ($("legend")) {
      $("legend").innerHTML = labels
        .map(
          (l) =>
            '<button type="button" class="legend-item' +
            (selectedLabelId === l.id ? " on" : "") +
            '" data-label="' +
            l.id +
            '">' +
            '<span class="legend-dot" style="background:' +
            l.color +
            '"></span>' +
            l.name +
            "</button>",
        )
        .join("");
      $("legend")
        .querySelectorAll("[data-label]")
        .forEach((el) => {
          el.onclick = () =>
            selectLabelAndDraw(Number(el.getAttribute("data-label")));
        });
    }

    // tracks
    const tracks = getTrackList();
    if ($("trackCount")) $("trackCount").textContent = String(tracks.length);
    ["btnFill", "btnFill2", "btnCopy", "btnCopy2"].forEach((id) => {
      const el = $(id);
      if (el) el.disabled = selectedTrackId == null;
    });
    const delBtns = ["btnDelete", "btnDelete2"];
    delBtns.forEach((id) => {
      const el = $(id);
      if (el) el.disabled = selectedAnnotationId == null;
    });
    const tl = $("trackList");
    if (tl) {
      if (!tracks.length) {
        tl.innerHTML = '<div class="track-empty">暂无轨迹</div>';
        if ($("trackHint")) $("trackHint").textContent = "";
      } else {
        tl.innerHTML = tracks
          .map(
            (t) =>
              '<div class="track-item' +
              (selectedTrackId === t.track_id ? " active" : "") +
              '" data-t="' +
              t.track_id +
              '">' +
              '<span class="ann-color" style="background:' +
              getLabelColor(t.label_id) +
              '"></span>' +
              '<span class="track-name">T' +
              t.track_id +
              " " +
              getLabelName(t.label_id) +
              "</span>" +
              '<span class="track-meta">' +
              t.frames.length +
              "帧 ◆" +
              (formatFrameList(t.keyframes) || "-") +
              "</span>" +
              "</div>",
          )
          .join("");
        const st = tracks.find((t) => t.track_id === selectedTrackId);
        if ($("trackHint")) {
          $("trackHint").textContent = st
            ? "已选 T" +
              st.track_id +
              " · 关键帧 " +
              (formatFrameList(st.keyframes) || "无（可先标关键帧）")
            : "";
        }
      }
    }

    // annotations list (current frame)
    const list = annotations
      .filter((a) => a.frame_index === currentFrameIndex)
      .sort((a, b) =>
        getLabelName(a.label_id).localeCompare(getLabelName(b.label_id)),
      );
    if ($("nAnns")) $("nAnns").textContent = String(list.length);
    const al = $("annList");
    if (al) {
      if (!list.length) {
        al.innerHTML = '<div class="track-empty">暂无标注</div>';
      } else {
        al.innerHTML = list
          .map(
            (ann) =>
              '<div class="right-ann-item' +
              (ann.id === selectedAnnotationId &&
              ann.frame_index === selectedAnnotationFrame
                ? " active"
                : "") +
              '" data-id="' +
              ann.id +
              '" data-fid="' +
              ann.frame_index +
              '">' +
              '<span class="ann-color" style="background:' +
              getLabelColor(ann.label_id) +
              '"></span>' +
              '<span class="ann-label">#' +
              ann.id +
              " " +
              getLabelName(ann.label_id) +
              "</span>" +
              (ann.track_id != null
                ? '<span class="ann-track" data-t="' +
                  ann.track_id +
                  '">T' +
                  ann.track_id +
                  "</span>"
                : "") +
              (ann.is_keyframe ? '<span class="ann-kf">◆</span>' : "") +
              '<button type="button" class="ann-icon" data-focus="' +
              ann.id +
              '" title="聚焦">◎</button>' +
              '<button type="button" class="ann-icon" data-del="' +
              ann.id +
              '" title="删除">✕</button>' +
              "</div>",
          )
          .join("");
      }
    }

    // stage-foot 指标
    if ($("footCount")) $("footCount").textContent = String(list.length);
    if ($("footTracks")) $("footTracks").textContent = String(tracks.length);
    if ($("footKf")) {
      $("footKf").textContent = String(
        annotations.filter((a) => a.is_keyframe).length,
      );
    }

    updateFloatingInfo();
  }

  // ===================== measure =====================
  function clearMeasureVisual() {
    if (measureState.line) {
      scene.remove(measureState.line);
      measureState.line.geometry.dispose();
      measureState.line.material.dispose();
      measureState.line = null;
    }
    measureState.dots.forEach((m) => {
      scene.remove(m);
      m.geometry.dispose();
      m.material.dispose();
    });
    measureState.dots = [];
    measureState.points = [];
    measureState.distance = null;
    updateMeasureHud();
  }

  function updateMeasureHud() {
    const hud = $("measureHud");
    if (tool !== "measure") {
      hud.classList.remove("show");
      return;
    }
    hud.classList.add("show");
    if (measureState.distance != null)
      hud.textContent = "距离 " + measureState.distance.toFixed(3) + " m";
    else if (measureState.points.length === 1) hud.textContent = "点击第二点…";
    else hud.textContent = "点击两点测距（M / Esc 退出）";
  }

  function addMeasurePoint(p) {
    if (measureState.points.length >= 2) clearMeasureVisual();
    measureState.points.push(p.clone());
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.12, 10, 10),
      new THREE.MeshBasicMaterial({ color: 0xf5a524, depthTest: false }),
    );
    mesh.position.copy(p);
    mesh.renderOrder = 30;
    scene.add(mesh);
    measureState.dots.push(mesh);
    if (measureState.points.length === 2) {
      const a = measureState.points[0];
      const b = measureState.points[1];
      const geo = new THREE.BufferGeometry().setFromPoints([a, b]);
      measureState.line = new THREE.Line(
        geo,
        new THREE.LineBasicMaterial({ color: 0xf5a524, depthTest: false }),
      );
      measureState.line.renderOrder = 29;
      scene.add(measureState.line);
      measureState.distance = a.distanceTo(b);
      toast("距离 " + measureState.distance.toFixed(3) + " m");
    }
    updateMeasureHud();
  }

  function getMainViewPlanePoint(e) {
    const rect = renderer.domElement.getBoundingClientRect();
    mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(mouse, camera);
    const cloud = frames[currentFrameIndex] && frames[currentFrameIndex].object;
    if (cloud) {
      const hits = raycaster.intersectObject(cloud, false);
      if (hits.length) return hits[0].point.clone();
    }
    const n = camera.getWorldDirection(new THREE.Vector3()).negate();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
      n,
      controls.target.clone(),
    );
    const hit = new THREE.Vector3();
    return raycaster.ray.intersectPlane(plane, hit) ? hit : null;
  }

  // ===================== tools =====================
  function setTool(t) {
    tool = t;
    $("mainCanvas").classList.toggle("draw-mode", t === "cuboid");
    $("mainCanvas").classList.toggle("measure-mode", t === "measure");
    $("btnSelect").classList.toggle("primary", t === "select");
    $("btnCuboid").classList.toggle("primary", t === "cuboid");
    $("btnMeasure").classList.toggle("primary", t === "measure");
    if (t !== "measure") clearMeasureVisual();
    else updateMeasureHud();
  }

  // ===================== interpolate / track ops =====================
  function lerpNum(a, b, t) {
    return a + (b - a) * t;
  }
  function shortestAngleDelta(a, b) {
    let d = (b - a) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
  }
  function lerpAngle(a, b, t) {
    return a + shortestAngleDelta(a, b) * t;
  }
  function interpolateBox(a, b, t) {
    return {
      position: {
        x: lerpNum(a.position.x, b.position.x, t),
        y: lerpNum(a.position.y, b.position.y, t),
        z: lerpNum(a.position.z, b.position.z, t),
      },
      rotation: {
        x: lerpAngle(a.rotation.x, b.rotation.x, t),
        y: lerpAngle(a.rotation.y, b.rotation.y, t),
        z: lerpAngle(a.rotation.z, b.rotation.z, t),
      },
      scale: {
        x: lerpNum(a.scale.x, b.scale.x, t),
        y: lerpNum(a.scale.y, b.scale.y, t),
        z: lerpNum(a.scale.z, b.scale.z, t),
      },
    };
  }

  function interpolateTrack(silent) {
    if (guardReviewLock()) return;
    const trackId = selectedTrackId;
    if (trackId == null) {
      if (!silent) toast("请先选中一条轨迹");
      return;
    }
    const kfs = annotations
      .filter((a) => a.track_id === trackId && a.is_keyframe)
      .slice()
      .sort((x, y) => x.frame_index - y.frame_index);
    if (kfs.length < 2) {
      if (!silent)
        toast("轨迹 T" + trackId + " 关键帧不足 2 个，无法插值");
      return;
    }
    // 批量重建差值帧：整批只压一次撤销快照。
    // createAnnotation 内部会 beginGesture（全量 JSON 快照），逐帧创建时
    // 会让"虚框落地"产生 N 次快照 + N 次 DOM 保存，这正是落地卡顿的来源。
    // 用 hydrating 抑制这些中间副作用，循环结束后统一落一次。
    beginGesture();
    const wasHydrating = hydrating;
    hydrating = true;
    let created = 0;
    for (let k = 0; k < kfs.length - 1; k++) {
      const from = kfs[k];
      const to = kfs[k + 1];
      const span = to.frame_index - from.frame_index;
      if (span <= 1) continue;
      for (let seq = from.frame_index + 1; seq < to.frame_index; seq++) {
        const t = (seq - from.frame_index) / span;
        const box = interpolateBox(parseAnnData(from), parseAnnData(to), t);
        const exist = annotations.find(
          (a) => a.track_id === trackId && a.frame_index === seq,
        );
        if (exist && exist.group) {
          exist.group.position.set(
            box.position.x,
            box.position.y,
            box.position.z,
          );
          exist.group.rotation.set(
            box.rotation.x,
            box.rotation.y,
            box.rotation.z,
          );
          setBoxSize(exist.group, box.scale);
          // 与「复制到当前帧」一致：朝向与属性一并沿用起始关键帧
          exist.label_id = from.label_id;
          exist.attribute_values = from.attribute_values || "{}";
          setFacingOnAnn(exist, facingFromAnn(from));
          syncFromAnn(exist);
          exist.is_keyframe = false;
          if (exist.orientFrame) placeOrientFrame(exist.orientFrame, exist.group);
          cacheAnn(exist);
        } else if (!exist) {
          const ann = createAnnotation(box.position, box.rotation, box.scale, {
            id: from.id,
            trackId,
            frameIndex: seq,
            isKeyframe: false,
            labelId: from.label_id,
          });
          // 与「复制到当前帧」一致：朝向与属性一并沿用起始关键帧
          ann.attribute_values = from.attribute_values || "{}";
          setFacingOnAnn(ann, facingFromAnn(from));
          if (ann.orientFrame) placeOrientFrame(ann.orientFrame, ann.group);
          ann.group.visible = seq === currentFrameIndex;
          if (ann.handleFrame) ann.handleFrame.visible = false;
          created++;
        }
      }
    }
    hydrating = wasHydrating;
    // 整批重建只做一次持久化（cacheAnn 在 hydrating 下被抑制）
    scheduleSave();
    showFrame(currentFrameIndex);
    toast("轨迹 T" + trackId + " 已补全（新增 " + created + " 帧）");
  }

  // ===================== 虚线预览框（ghost box） =====================
  /**
   * 选中一条轨迹后，切到该轨迹"没有框"的帧时，按两侧关键帧插值算出一个占位框，
   * 用虚线绘制。它不写入 annotations，只是提示"这一帧物体大概在这里"。
   * 双击它、或用它的坐标轴拖动，就落地成该帧的关键帧，并重算两侧中间帧。
   */

  /** 找到包裹 frameIndex 的左右两个关键帧 */
  function surroundKeyframes(trackId, frameIndex) {
    const kfs = annotations
      .filter((a) => a.track_id === trackId && a.is_keyframe)
      .sort((x, y) => x.frame_index - y.frame_index);
    let prev = null;
    let next = null;
    for (const k of kfs) {
      if (k.frame_index < frameIndex) prev = k;
      else if (k.frame_index > frameIndex && next === null) next = k;
    }
    return { kfs, prev, next };
  }

  /**
   * 算出 frameIndex 处的虚线预览框。
   * - 两侧都有相邻关键帧 → 按其位置、按帧数均分插值
   * - 只有一侧关键帧（轨迹刚建立/末端帧） → 沿用该关键帧的几何原地预览，
   *   这样"画完第一个框就切帧"也能看到虚线框，而不是什么都不显示
   * - 没有任何关键帧 → 返回 null
   */
  function computeGhostBox(trackId, frameIndex) {
    const { kfs, prev, next } = surroundKeyframes(trackId, frameIndex);
    if (!kfs.length) return null;
    if (prev && next) {
      const span = next.frame_index - prev.frame_index;
      if (span <= 0) return null;
      const t = (frameIndex - prev.frame_index) / span;
      const a = parseAnnData(prev);
      const b = parseAnnData(next);
      if (!a || !b) return null;
      return {
        box: interpolateBox(a, b, t),
        from: prev,
        to: next,
      };
    }
    // 只有一侧：把最近的关键帧几何搬过来做原地预览
    const ref = next || prev || kfs[0];
    const d = parseAnnData(ref);
    if (!d) return null;
    return {
      box: {
        position: { x: d.position.x, y: d.position.y, z: d.position.z },
        rotation: { x: d.rotation.x, y: d.rotation.y, z: d.rotation.z },
        scale: { x: d.scale.x, y: d.scale.y, z: d.scale.z },
      },
      from: ref,
      to: ref,
      single: true,
    };
  }

  function disposeGhostBox() {
    const g = ghostBox.group;
    if (g) {
      annotationGroup.remove(g);
      g.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
    }
    if (ghostBox.handleFrame) {
      annotationGroup.remove(ghostBox.handleFrame);
      ghostBox.handleFrame.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
    }
    if (ghostBox.orientFrame) {
      annotationGroup.remove(ghostBox.orientFrame);
      ghostBox.orientFrame.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
    }
    ghostBox = {
      group: null,
      handleFrame: null,
      orientFrame: null,
      trackId: null,
      frameIndex: null,
      box: null,
    };
  }

  /** 创建一个虚线框体（不进 annotations，只是视觉） */
  function createGhostMesh(box, labelId) {
    const unitGeo = new THREE.BoxGeometry(1, 1, 1);
    const edges = new THREE.EdgesGeometry(unitGeo);
    // 必须用 LineDashedMaterial 才真的画虚线（LineBasicMaterial 不支持 dashed）
    const lineMat = new THREE.LineDashedMaterial({
      color: 0xa9b8cc,
      dashSize: 0.35,
      gapSize: 0.22,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
    });
    const lineBox = new THREE.LineSegments(edges, lineMat);
    lineBox.computeLineDistances();
    lineBox.renderOrder = 9;

    const fillMesh = new THREE.Mesh(
      unitGeo,
      new THREE.MeshBasicMaterial({
        color: 0x8fa3b8,
        transparent: true,
        opacity: 0.06,
        depthWrite: false,
      }),
    );
    fillMesh.userData.isFillMesh = true;
    const group = new THREE.Group();
    group.add(lineBox, fillMesh);
    group.position.set(box.position.x, box.position.y, box.position.z);
    group.rotation.set(box.rotation.x, box.rotation.y, box.rotation.z);
    setBoxSize(group, box.scale);
    group.userData = {
      isGhost: true,
      isCuboid: true, // 让拾取/高亮把它当框处理
      annotationId: null, // 非真实标注
      frameIndex: null,
    };
    return group;
  }

  /** 重新计算并显示/隐藏虚线框（在切帧、选中变化后调用） */
  function refreshGhostBox() {
    ghostCommitting = false;
    const trackId = selectedTrackId;
    // 只在"选中了轨迹"且当前帧该轨迹没有框时显示
    if (trackId == null) {
      disposeGhostBox();
      return;
    }
    const existHere = annotations.find(
      (a) => a.track_id === trackId && a.frame_index === currentFrameIndex,
    );
    if (existHere) {
      disposeGhostBox();
      return;
    }
    const res = computeGhostBox(trackId, currentFrameIndex);
    if (!res) {
      disposeGhostBox();
      return;
    }
    const labelId = res.from.label_id;
    const already =
      ghostBox.group &&
      ghostBox.trackId === trackId &&
      ghostBox.frameIndex === currentFrameIndex;
    if (already) {
      // 同一条轨迹同一帧：若正在被拖动/已挂 gizmo，不要重置它的几何
      const attached = transformControls && transformControls.object === ghostBox.group;
      if (attached || (transformControls && transformControls.dragging)) return;
      // 否则只更新几何，不重建
      const b = res.box;
      ghostBox.box = b;
      ghostBox.group.position.set(b.position.x, b.position.y, b.position.z);
      ghostBox.group.rotation.set(b.rotation.x, b.rotation.y, b.rotation.z);
      setBoxSize(ghostBox.group, b.scale);
      if (ghostBox.orientFrame)
        placeOrientFrame(ghostBox.orientFrame, ghostBox.group);
      refreshBoxDepthClipping(ghostBox.group);
      return;
    }
    // 重建
    if (transformControls) transformControls.detach();
    disposeGhostBox();
    const g = createGhostMesh(res.box, labelId);
    g.userData.frameIndex = currentFrameIndex;
    annotationGroup.add(g);
    // 红球手柄（可在三视图用，也可作为 gizmo 的锚）
    const hf = createRotationHandles(g);
    annotationGroup.add(hf);
    // 朝向箭头
    const of = createOrientFrame(g);
    of.userData.boxId = null;
    annotationGroup.add(of);
    ghostBox = {
      group: g,
      handleFrame: hf,
      orientFrame: of,
      trackId,
      frameIndex: currentFrameIndex,
      box: res.box,
      fromId: res.from.id,
      fromFacing: facingFromAnn(res.from),
    };
    // 朝向沿用起始关键帧
    of.userData.facingOverride = facingFromAnn(res.from);
    placeOrientFrame(of, g);
    of.visible = false; // 选中时才显示
    hf.visible = false;
    // 三视图按虚框位置切片，便于对着点云微调
    refreshBoxDepthClipping(g);
  }

  /**
   * 把虚线框落地为真实关键帧。
   * didMove=true 表示用户在虚线框上做了拖动，需要按拖动后的几何落地。
   */
  function commitGhostBox() {
    if (ghostCommitting) return null;
    const g = ghostBox.group;
    if (!g || ghostBox.trackId == null) return null;
    ghostCommitting = true;
    const trackId = ghostBox.trackId;
    const frameIndex = ghostBox.frameIndex;
    // 参照关键帧：优先用左侧，没有左侧（轨迹只有 1 个关键帧）就取任意同轨迹的框
    const { kfs, prev, next } = surroundKeyframes(trackId, frameIndex);
    const ref =
      prev ||
      next ||
      kfs[0] ||
      annotations.find((a) => a.track_id === trackId) ||
      null;
    if (!ref) {
      ghostCommitting = false;
      return null;
    }
    beginGesture();
    // 以虚框当前几何落地
    const pos = { x: g.position.x, y: g.position.y, z: g.position.z };
    const eul = new THREE.Euler().setFromQuaternion(g.quaternion, "XYZ");
    const rot = { x: eul.x, y: eul.y, z: eul.z };
    const size = getBoxSize(g);

    const ann = createAnnotation(pos, rot, size, {
      id: ref.id,
      trackId,
      frameIndex,
      isKeyframe: true, // 落地即成关键帧
      labelId: ref.label_id,
    });
    ann.attribute_values = ref.attribute_values || "{}";
    setFacingOnAnn(ann, facingFromAnn(ref));
    if (ann.orientFrame) placeOrientFrame(ann.orientFrame, ann.group);
    cacheAnn(ann);

    const newId = ann.id;
    disposeGhostBox();
    ghostCommitting = false;
    // 选中新落地的关键帧
    selectedTrackId = trackId;
    selectAnnotation(newId);
    // 落地成关键帧后必须重算两侧差值帧：只要前后有关键帧，
    // 中间帧就该按新位置重新插值，不再依赖"落地前该轨迹是否恰好选中"。
    interpolateTrack(true);
    refreshUI();
    toast("已转为关键帧（第 " + (frameIndex + 1) + " 帧）");
    return ann;
  }

  /**
   * Alt 拖动落地：把正在拖的框变回起点，按当前被拖到的姿态复制出一个全新物体，
   * 并让 gizmo 接着拖副本。新物体分配独立 id / track_id（不并入原轨迹）。
   */
  function finishAltDuplicate(g) {
    const pending = altDup;
    altDup = null;
    if (!pending || pending.group !== g) return null;
    const src = pending.src;
    // 当前（已位移）姿态 → 副本；原框先还原到拖动起点
    const pos = { x: g.position.x, y: g.position.y, z: g.position.z };
    const eul = new THREE.Euler().setFromQuaternion(g.quaternion, "XYZ");
    const rot = { x: eul.x, y: eul.y, z: eul.z };
    const size = getBoxSize(g);
    g.position.copy(pending.pos);
    g.quaternion.copy(pending.quat);
    setBoxSize(g, pending.size);
    refreshBoxDepthClipping(g);
    // 原框的 ann.data 可能已被防抖保存成拖动中的姿态，这里同步回起点
    syncFromAnn(src);
    cacheAnn(src);

    // 不传 id / trackId → 走 newObjectIdentities，成为独立标注意义上的新物体
    const copy = createAnnotation(pos, rot, size, {
      frameIndex: src.frame_index,
      isKeyframe: true,
      labelId: src.label_id,
    });
    copy.attribute_values = src.attribute_values || "{}";
    setFacingOnAnn(copy, facingFromAnn(src));
    if (copy.orientFrame) placeOrientFrame(copy.orientFrame, copy.group);
    cacheAnn(copy);

    // 选中态与 gizmo 交给副本。selectAnnotation 内部会 detach（axis 被清空），
    // 必须把 axis 还原，否则拖动会在这里断掉。
    const axis = transformControls.axis;
    selectAnnotation(copy.id);
    transformControls.axis = axis;
    transformControls.dragging = true;
    transformControls.setMode("translate");
    transformControls.setSpace("local");
    syncRotationHandles();
    updateFloatingInfo();
    refreshUI();
    toast("Alt 拖动：已复制出新框（T" + copy.track_id + "）", 1800);
    return copy;
  }


  /** 判断某个网格是否为虚线框的子对象 */
  function isGhostMesh(obj) {
    let o = obj;
    while (o) {
      if (o.userData && o.userData.isGhost) return true;
      o = o.parent;
    }
    return false;
  }

  /** 主视图当前指针是否命中虚线框体 */
  function hitGhostAtEvent(e) {
    if (!ghostBox.group || !ghostBox.group.visible) return false;
    annotationGroup.updateMatrixWorld(true);
    const rect = renderer.domElement.getBoundingClientRect();
    mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(mouse, camera);
    const meshes = [];
    ghostBox.group.traverse((c) => {
      if (c.isMesh) meshes.push(c);
    });
    return raycaster.intersectObjects(meshes).length > 0;
  }

  /**
   * 人工调整过中间帧（非关键帧）后，自动把它升为关键帧。
   * 触发点：gizmo 拖动、三视图拖动/缩放/旋转、键盘微调。
   */
  function promoteIfManualEdit(ann) {
    if (!ann || ann.is_keyframe === true) return false;
    if (ann.track_id == null) return false;
    ann.is_keyframe = true;
    // 升为关键帧后，两侧中间帧需要按新的关键帧重算
    if (selectedTrackId === ann.track_id) {
      scheduleInterpolateAfterEdit(ann.track_id);
    }
    toast("已转为关键帧（第 " + (ann.frame_index + 1) + " 帧）", 1200);
    return true;
  }

  /** 编辑结束后延迟重算一次插值，避免拖动过程中反复重算 */
  let interpTimer = 0;
  function scheduleInterpolateAfterEdit(trackId) {
    clearTimeout(interpTimer);
    interpTimer = setTimeout(() => {
      if (selectedTrackId === trackId) interpolateTrack(true);
    }, 220);
  }

  function copyToCurrentFrame() {
    if (guardReviewLock()) return;
    const trackId = selectedTrackId;
    if (trackId == null) {
      toast("请先选中一条轨迹");
      return;
    }
    let source = getAnn(selectedAnnotationId, selectedAnnotationFrame);
    if (!source || source.track_id !== trackId) {
      const pool = annotations.filter((a) => a.track_id === trackId);
      const kfs = pool.filter((a) => a.is_keyframe);
      const list = kfs.length ? kfs : pool;
      let best = Infinity;
      source = null;
      list.forEach((a) => {
        const d = Math.abs(a.frame_index - currentFrameIndex);
        if (d < best) {
          best = d;
          source = a;
        }
      });
    }
    if (!source) {
      toast("该轨迹暂无可复制的框");
      return;
    }
    const box = parseAnnData(source);
    const srcFacing = facingFromAnn(source);
    const srcAttrs = source.attribute_values || "{}";
    const same = annotations.find(
      (a) => a.track_id === trackId && a.frame_index === currentFrameIndex,
    );
    if (same && same.group) {
      same.group.position.set(box.position.x, box.position.y, box.position.z);
      same.group.rotation.set(box.rotation.x, box.rotation.y, box.rotation.z);
      setBoxSize(same.group, box.scale);
      // 朝向与属性一并复制
      same.label_id = source.label_id;
      same.attribute_values = srcAttrs;
      setFacingOnAnn(same, srcFacing);
      syncFromAnn(same);
      if (same.orientFrame) placeOrientFrame(same.orientFrame, same.group);
      cacheAnn(same);
      selectAnnotation(same.id);
      updateFloatingInfo();
      toast("已用 T" + trackId + " 刷新当前帧（含朝向）");
    } else {
      const ann = createAnnotation(box.position, box.rotation, box.scale, {
        id: source.id,
        trackId,
        frameIndex: currentFrameIndex,
        isKeyframe: false,
        labelId: source.label_id,
      });
      ann.attribute_values = srcAttrs;
      setFacingOnAnn(ann, srcFacing);
      if (ann.orientFrame) placeOrientFrame(ann.orientFrame, ann.group);
      cacheAnn(ann);
      selectAnnotation(ann.id);
      updateFloatingInfo();
      toast("已复制 T" + trackId + " 到当前帧（含朝向）");
    }
    refreshUI();
  }

  function toggleKeyframe() {
    if (guardReviewLock()) return;
    const ann = getAnn(selectedAnnotationId, selectedAnnotationFrame);
    if (!ann) {
      toast("请先选中一个标注框");
      return;
    }
    beginGesture();
    ann.is_keyframe = !ann.is_keyframe;
    if (ann.track_id == null) {
      ann.track_id = selectedTrackId || newTrack();
    }
    cacheAnn(ann);
    toast(ann.is_keyframe ? "已设为关键帧 ◆" : "已取消关键帧");
    refreshUI();
  }

  function newTrack() {
    const id = ++trackSeq;
    selectedTrackId = id;
    refreshUI();
    toast("已新建轨迹 T" + id);
    return id;
  }

  function deleteSelected() {
    if (guardReviewLock()) return;
    const ann = getAnn(selectedAnnotationId, selectedAnnotationFrame);
    if (!ann) return;
    beginGesture();
    transformControls.detach();
    if (ann.group) {
      annotationGroup.remove(ann.group);
      ann.group.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
    }
    if (ann.handleFrame) {
      annotationGroup.remove(ann.handleFrame);
      ann.handleFrame.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
    }
    if (ann.orientFrame) {
      annotationGroup.remove(ann.orientFrame);
      ann.orientFrame.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
    }
    // 只删除这一条记录：id 跨帧重复，必须同时比对帧号，否则会连带删掉同轨迹其他帧
    annotations = annotations.filter(
      (x) => !(x.id === ann.id && x.frame_index === ann.frame_index),
    );
    const key = String(frameTaskId(ann.frame_index));
    if (annotationsByTask[key]) {
      annotationsByTask[key] = annotationsByTask[key].filter(
        (a) => !(a.id === ann.id && a.frame_index === ann.frame_index),
      );
    }
    selectedAnnotationId = null;
    selectedAnnotationFrame = null;
    refreshUI();
    scheduleSave();
    toast("已删除");
  }

  function deleteAnnotationById(id) {
    selectedAnnotationId = id;
    selectedAnnotationFrame = currentFrameIndex;
    deleteSelected();
  }

  // ===================== main pointer =====================
  function screenToNDC(e) {
    const rect = renderer.domElement.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * 2 - 1,
      y: -((e.clientY - rect.top) / rect.height) * 2 + 1,
    };
  }
  function planeFromCam(cam, point) {
    const n = cam.getWorldDirection(new THREE.Vector3()).negate();
    return new THREE.Plane().setFromNormalAndCoplanarPoint(n, point.clone());
  }
  function ndcToPlane(ndc, plane) {
    raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
    const hit = new THREE.Vector3();
    return raycaster.ray.intersectPlane(plane, hit) ? hit : null;
  }

  function getScreenPlanePoint(e, plane) {
    const rect = renderer.domElement.getBoundingClientRect();
    mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(mouse, camera);
    const hit = new THREE.Vector3();
    return raycaster.ray.intersectPlane(plane, hit) ? { point: hit } : null;
  }

  // ===================== 绘制用的水平坐标系 =====================
  /**
   * 绘制立方体时用的水平基：up 固定为世界 Z（地面法线），
   * right 取相机右向在地面内的投影，fwd 为地面内与 right 正交的方向。
   * 用它们算出来的框只带 yaw，底面恒为水平面。
   */
  function drawHorizontalFrame() {
    const up = new THREE.Vector3(0, 0, 1);
    const right = new THREE.Vector3();
    camera.matrixWorld.extractBasis(
      right,
      new THREE.Vector3(),
      new THREE.Vector3(),
    );
    right.z = 0; // 投影到水平面
    if (right.lengthSq() < 1e-8) right.set(1, 0, 0); // 正俯视等退化情况兜底
    right.normalize();
    const fwd = new THREE.Vector3().crossVectors(up, right).normalize();
    return { up, right, fwd };
  }

  /**
   * 从一组高度里估地面：0.1m 直方图取点数最多的那一层（地面点最多，抗噪），
   * 只在低于中位数的一半里找，避免被屋顶/树冠的大平面骗走。
   */
  function groundFromHeights(zs) {
    if (!zs || zs.length < 8) return null;
    const sorted = zs.slice().sort((a, b) => a - b);
    const median = sorted[sorted.length >> 1];
    const bins = new Map();
    for (const z of zs) {
      if (z > median) continue;
      const b = Math.round(z * 10) / 10;
      bins.set(b, (bins.get(b) || 0) + 1);
    }
    let best = null,
      bestN = -1;
    for (const [b, n] of bins) {
      if (n > bestN) {
        best = b;
        bestN = n;
      }
    }
    return best;
  }

  /**
   * 足印周围一定范围内的点云地面高度，点太少返回 null。
   * 搜索范围比足印稍大：房顶、树冠这类足印里没有地面回波的区域也能取到真实地面。
   */
  function groundHeightInFootprint(center, w, dep, right, fwd) {
    const f = frames[currentFrameIndex];
    const pos = f && f.positions;
    if (!pos || !pos.length) return null;
    const hw = w / 2 + GROUND_SEARCH_MARGIN;
    const hd = dep / 2 + GROUND_SEARCH_MARGIN;
    const rx = right.x,
      ry = right.y,
      fx = fwd.x,
      fy = fwd.y;
    const zs = [];
    for (let i = 0; i < pos.length; i += 3) {
      const dx = pos[i] - center.x;
      const dy = pos[i + 1] - center.y;
      const u = dx * rx + dy * ry;
      if (u < -hw || u > hw) continue;
      const v = dx * fx + dy * fy;
      if (v < -hd || v > hd) continue;
      zs.push(pos[i + 2]);
    }
    return groundFromHeights(zs);
  }

  /** 整帧点云的地面参考高度，按帧缓存 */
  function sceneGroundZ() {
    const f = frames[currentFrameIndex];
    const pos = f && f.positions;
    if (!pos || !pos.length) return null;
    if (drawSceneGround && drawSceneGround.frame === currentFrameIndex)
      return drawSceneGround.z;
    const zs = [];
    // 抽稀采样即可，地面是平整的
    const step = 3 * Math.max(1, Math.floor(pos.length / 3 / 20000));
    for (let i = 0; i < pos.length; i += step) zs.push(pos[i + 2]);
    const z = groundFromHeights(zs);
    drawSceneGround = { frame: currentFrameIndex, z };
    return z;
  }

  /** 带缓存的地面高度（绘制预览每次鼠标移动都会调，不能全量重算） */
  function drawGroundZ(center, w, dep, right, fwd) {
    const c = drawGroundCache;
    if (
      c &&
      Math.abs(c.x - center.x) < 0.25 &&
      Math.abs(c.y - center.y) < 0.25 &&
      Math.abs(c.w - w) < 0.25 &&
      Math.abs(c.dep - dep) < 0.25
    )
      return c.z;
    const z = groundHeightInFootprint(center, w, dep, right, fwd);
    drawGroundCache = { x: center.x, y: center.y, w, dep, z };
    return z;
  }

  /**
   * 由拖拽起止点算出立方体。
   * 旧实现把框的朝向直接设成相机基向量，底面会随视角倾斜；
   * 这里局部 Z 轴固定为世界 Z（与全项目「框的 +Z 为高度/顶面」的约定一致），
   * 局部 X/Y 取水平面内的方向，旋转只剩 yaw，因此底面永远与地面平行。
   * 绘制完成后的旋转/缩放逻辑不受影响。
   */
  function cuboidFromDrag(start, end) {
    const { up, right, fwd } = drawHorizontalFrame();
    const d = new THREE.Vector3().subVectors(end, start);
    let w = Math.abs(d.dot(right)); // 水平面内宽度 → 局部 X
    let dep = Math.abs(d.dot(fwd)); // 水平面内进深 → 局部 Y
    let h = Math.abs(d.z); // 世界 Z 方向的拖动量（前视/侧视里就是高度）→ 局部 Z
    if (h < 0.3) h = drawDepth; // 俯视/斜视没有竖直拖动 → 高度用绘制深度
    w = Math.max(w, MIN_BOX_SIZE);
    dep = Math.max(dep, MIN_BOX_SIZE);
    h = Math.max(h, MIN_BOX_SIZE);

    const center = start
      .clone()
      .addScaledVector(right, d.dot(right) / 2)
      .addScaledVector(fwd, d.dot(fwd) / 2);
    // 底面贴到足印下方的地面；取不到点云就退回拖拽点的高度
    const footGround = drawGroundZ(center, w, dep, right, fwd);
    const sceneGround = sceneGroundZ();
    let baseZ;
    if (footGround == null) {
      baseZ = sceneGround != null ? sceneGround : Math.min(start.z, end.z);
    } else if (sceneGround != null && Math.abs(footGround - sceneGround) > 1) {
      // 足印处被遮挡 / 只有屋顶墙面点云 / 落到噪点里：退回场景地面
      baseZ = sceneGround;
    } else {
      baseZ = footGround;
    }
    center.z = baseZ + h / 2;

    // 局部系：X=水平 right，Y=水平 fwd，Z=世界 Z（right×fwd=up，右手系）
    const quat = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(right, fwd, up),
    );
    const euler = new THREE.Euler().setFromQuaternion(quat, "XYZ");
    return {
      position: { x: center.x, y: center.y, z: center.z },
      rotation: { x: euler.x, y: euler.y, z: euler.z },
      size: { x: w, y: dep, z: h },
    };
  }

  /** 按 cuboidFromDrag 的结果更新绘制预览线框 */
  function updateDrawPreview(box) {
    if (drawPreview) {
      annotationGroup.remove(drawPreview);
      drawPreview.geometry.dispose();
      drawPreview.material.dispose();
      drawPreview = null;
    }
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const edges = new THREE.EdgesGeometry(geo);
    geo.dispose();
    const mat = new THREE.LineBasicMaterial({ color: 0xffff00 });
    drawPreview = new THREE.LineSegments(edges, mat);
    drawPreview.position.set(box.position.x, box.position.y, box.position.z);
    drawPreview.rotation.set(box.rotation.x, box.rotation.y, box.rotation.z);
    drawPreview.scale.set(box.size.x, box.size.y, box.size.z);
    annotationGroup.add(drawPreview);
  }

  function onMouseDown(e) {
    // 右键属性菜单
    if (e.button === 2) {
      e.preventDefault();
      closeContextMenu();
      const rect = renderer.domElement.getBoundingClientRect();
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(mouse, camera);
      const meshes = [];
      annotations
        .filter((a) => a.frame_index === currentFrameIndex)
        .forEach((ann) => {
          if (ann.group)
            ann.group.traverse((c) => {
              if (c.isMesh) meshes.push(c);
            });
        });
      const hits = raycaster.intersectObjects(meshes);
      if (hits.length) {
        let group = hits[0].object;
        while (group && group.userData.annotationId == null)
          group = group.parent;
        if (group && group.userData.annotationId != null) {
          const ann = getAnn(group.userData.annotationId);
          contextMenu.visible = true;
          contextMenu.x = e.clientX;
          contextMenu.y = e.clientY;
          contextMenu.annotationId = ann.id;
          contextMenu.labelName = getLabelName(ann.label_id);
          renderContextMenu();
          selectAnnotation(ann.id);
          return;
        }
      }
      return;
    }

    if (e.button !== 0) return;

    if (tool === "measure") {
      const p = getMainViewPlanePoint(e);
      if (p) addMeasurePoint(p);
      return;
    }

    // 虚线框优先于绘制/选择工具：单击=选中（挂 gizmo 微调），
    // 再次单击或双击=落地为关键帧；拖 gizmo 轴由 TransformControls 接管，
    // objectChange 里落地（见 transformControls objectChange 监听）。
    if (hitGhostAtEvent(e)) {
      if (guardReviewLock()) return;
      // 命中 gizmo 轴时 TransformControls 已置 dragging，不要抢这次 pointerdown
      if (transformControls.dragging) return;
      if (transformControls.object === ghostBox.group) commitGhostBox();
      else selectGhostBox();
      return;
    }

    if (tool === "cuboid") {
      if (guardReviewLock()) return;
      if (!selectedLabelId) {
        toast("请先选择一个标签");
        return;
      }
      // 锚点：优先取鼠标下的点云命中点；没命中就用穿过旋转中心的视平面，
      // 不再用「过世界原点」的平面（旧实现会让框永远落在原点/地面附近）。
      const anchor = getMainViewPlanePoint(e);
      if (!anchor) return;
      const camDir = new THREE.Vector3();
      camera.getWorldDirection(camDir);
      drawLockPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(
        camDir.clone().negate(),
        anchor.clone(),
      );
      const again = getScreenPlanePoint(e, drawLockPlane);
      drawStartPoint = (again ? again.point : anchor).clone();
      drawGroundCache = null;
      controls.enabled = false;
      return;
    }

    // select
    if (transformControls.dragging) return;
    annotationGroup.updateMatrixWorld(true);
    const rect = renderer.domElement.getBoundingClientRect();
    mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(mouse, camera);
    const meshes = [];
    annotations
      .filter((a) => a.frame_index === currentFrameIndex)
      .forEach((ann) => {
        if (ann.group)
          ann.group.traverse((c) => {
            if (c.isMesh) meshes.push(c);
          });
      });
    // 虚线框也参与拾取
    if (ghostBox.group && ghostBox.group.visible) {
      ghostBox.group.traverse((c) => {
        if (c.isMesh) meshes.push(c);
      });
    }
    const hits = raycaster.intersectObjects(meshes);
    if (hits.length) {
      let group = hits[0].object;
      // 虚线框命中已在前面 hitGhostAtEvent 分支处理，这里跳过虚线网格
      if (isGhostMesh(group)) return;
      while (group && group.userData.annotationId == null) group = group.parent;
      if (group && group.userData.annotationId != null) {
        selectAnnotation(group.userData.annotationId);
        return;
      }
    }
    selectAnnotation(null);
  }


  /** 选中虚线框：挂上 gizmo，拖动即转关键帧 */
  function selectGhostBox() {
    const g = ghostBox.group;
    if (!g) return;
    selectedAnnotationId = null;
    selectedAnnotationFrame = null;
    if (ghostBox.trackId != null) selectedTrackId = ghostBox.trackId;
    transformControls.detach();
    // 只显示这一个虚线框的手柄/箭头
    if (ghostBox.handleFrame) ghostBox.handleFrame.visible = true;
    if (ghostBox.orientFrame) {
      ghostBox.orientFrame.visible = true;
      setOrientColor(ghostBox.orientFrame, 0x8fa3b8);
    }
    transformControls.attach(g);
    transformControls.setMode("translate");
    transformControls.setSpace("local");
    // attach 后 TransformControls 可能残留 dragging 状态，会让后续所有 pointerdown
    // 被 onMouseDown 的 `if (transformControls.dragging) return` 吞掉，这里复位
    transformControls.dragging = false;
    liveBoxSize = getBoxSize(g);
    liveBoxPosition = { x: g.position.x, y: g.position.y, z: g.position.z };
    toast("已选中虚线框：拖坐标轴调整位置，双击或再点一次框体落地为关键帧", 2400);
    refreshUI();
  }

  /** 双击虚线框：直接落地为该帧关键帧（与帮助文案一致） */
  function onMainDblClick(e) {
    if (guardReviewLock()) return;
    if (tool === "measure") return;
    if (!hitGhostAtEvent(e)) return;
    if (transformControls.dragging) return;
    commitGhostBox();
  }

  function onMouseMove(e) {
    // 鼠标位置读数
    if (selectedAnnotationId != null && tool === "select") {
      const p = getMainViewPlanePoint(e);
      if (p)
        $("infoMouse").textContent =
          p.x.toFixed(2) + "/" + p.y.toFixed(2) + "/" + p.z.toFixed(2);
    }

    if (tool === "cuboid" && drawStartPoint && drawLockPlane) {
      const result = getScreenPlanePoint(e, drawLockPlane);
      if (!result) return;
      const box = cuboidFromDrag(drawStartPoint, result.point);
      if (box.size.x < 0.02 && box.size.y < 0.02) return;
      updateDrawPreview(box);
    }
  }

  function onMouseUp(e) {
    if (tool === "cuboid" && drawStartPoint && drawLockPlane) {
      const start = drawStartPoint.clone();
      const result = getScreenPlanePoint(e, drawLockPlane);
      controls.enabled = true;
      drawLockPlane = null;
      drawStartPoint = null;
      if (drawPreview) {
        annotationGroup.remove(drawPreview);
        drawPreview.geometry.dispose();
        drawPreview.material.dispose();
        drawPreview = null;
      }
      if (!result) return;
      const box = cuboidFromDrag(start, result.point);
      // 水平足印太小就判为误触（高度有 drawDepth 兜底，不做门槛）
      if (Math.max(box.size.x, box.size.y) < 0.5) {
        toast("框太小，请重新拖拽");
        return;
      }
      saveCuboid(box.position, box.rotation, box.size);
    }
  }

  function saveCuboid(position, rotation, scale) {
    if (guardReviewLock()) return;
    if (!selectedLabelId) {
      toast("请先选择一个标签");
      return;
    }
    const ann = createAnnotation(
      { x: position.x, y: position.y, z: position.z },
      { x: rotation.x, y: rotation.y, z: rotation.z },
      { x: scale.x, y: scale.y, z: scale.z },
      { frameIndex: currentFrameIndex, isKeyframe: true },
    );
    // createAnnotation 已为全新框分配好 id 与 track_id（两者相同），这里无需再建轨迹
    cacheAnn(ann);
    selectAnnotation(ann.id);
    toast("标注已保存（T" + ann.track_id + " ◆ 关键帧）");
  }

  // ===================== subview geometry helpers =====================
  function pointToSegDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax,
      dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1) return Math.hypot(px - ax, py - ay);
    let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }
  function convexHull2D(pts) {
    const sorted = pts.slice().sort((a, b) => a.x - b.x || a.y - b.y);
    if (sorted.length <= 1) return sorted;
    const cross = (O, A, B) =>
      (A.x - O.x) * (B.y - O.y) - (A.y - O.y) * (B.x - O.x);
    const lower = [];
    for (const p of sorted) {
      while (
        lower.length >= 2 &&
        cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0
      )
        lower.pop();
      lower.push(p);
    }
    const upper = [];
    for (const p of sorted.slice().reverse()) {
      while (
        upper.length >= 2 &&
        cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0
      )
        upper.pop();
      upper.push(p);
    }
    return lower.slice(0, -1).concat(upper.slice(0, -1));
  }
  function pointInConvexHull(px, py, hull) {
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i],
        b = hull[(i + 1) % hull.length];
      if ((b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x) < 0) return false;
    }
    return true;
  }
  function projectToScreen(worldPos, cam, rect) {
    const v = worldPos.clone().project(cam);
    return {
      x: (v.x * 0.5 + 0.5) * rect.width + rect.left,
      y: (-v.y * 0.5 + 0.5) * rect.height + rect.top,
    };
  }
  function projectCuboidCorners(group, cam, rect) {
    group.updateMatrixWorld(true);
    const screen = [];
    for (let ix = -1; ix <= 1; ix += 2) {
      for (let iy = -1; iy <= 1; iy += 2) {
        for (let iz = -1; iz <= 1; iz += 2) {
          const c = new THREE.Vector3(
            0.5 * ix,
            0.5 * iy,
            0.5 * iz,
          ).applyMatrix4(group.matrixWorld);
          const v = c.clone().project(cam);
          screen.push({
            x: (v.x * 0.5 + 0.5) * rect.width + rect.left,
            y: (-v.y * 0.5 + 0.5) * rect.height + rect.top,
          });
        }
      }
    }
    return screen;
  }
  const CUBOID_EDGES = [
    [0, 1],
    [2, 3],
    [4, 5],
    [6, 7],
    [0, 2],
    [1, 3],
    [4, 6],
    [5, 7],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
  ];
  function detectBoxEdge(event, sv, group) {
    const cam = sv.camera;
    const rect = sv.container.getBoundingClientRect();
    const screen = projectCuboidCorners(group, cam, rect);
    const hull = convexHull2D(screen);
    if (hull.length < 3) return null;
    const mx = event.clientX,
      my = event.clientY;
    let minDist = Infinity;
    let closestDir = null;
    for (const [ia, ib] of CUBOID_EDGES) {
      const a = screen[ia],
        b = screen[ib];
      const dist = pointToSegDist(mx, my, a.x, a.y, b.x, b.y);
      if (dist < minDist) {
        minDist = dist;
        const dx = b.x - a.x,
          dy = b.y - a.y;
        if (Math.abs(dx) >= Math.abs(dy)) {
          closestDir = (a.y + b.y) / 2 < my ? "top" : "bottom";
        } else {
          closestDir = (a.x + b.x) / 2 < mx ? "right" : "left";
        }
      }
    }
    const inside = pointInConvexHull(mx, my, hull);
    const pxW =
      Math.max.apply(
        null,
        screen.map((s) => s.x),
      ) -
      Math.min.apply(
        null,
        screen.map((s) => s.x),
      );
    const pxH =
      Math.max.apply(
        null,
        screen.map((s) => s.y),
      ) -
      Math.min.apply(
        null,
        screen.map((s) => s.y),
      );
    const boxPx = Math.min(pxW, pxH);
    const FACE_CORNERS = {
      x: [4, 5, 6, 7],
      y: [2, 3, 6, 7],
      z: [1, 3, 5, 7],
    };
    let faceSize = 0;
    Object.keys(FACE_CORNERS).forEach((k) => {
      const idx = FACE_CORNERS[k];
      const xs = idx.map((i) => screen[i].x);
      const ys = idx.map((i) => screen[i].y);
      const w = Math.max.apply(null, xs) - Math.min.apply(null, xs);
      const h = Math.max.apply(null, ys) - Math.min.apply(null, ys);
      faceSize = Math.max(faceSize, Math.min(w, h));
    });
    return { edge: closestDir, dist: minDist, inside, hull, boxPx, faceSize };
  }

  // ===================== 三视图双击自动贴合点云（方案 A：轴对齐） =====================
  // 语义：【向框内贴合】只取当前框内的点云，把边收紧到框内点云的边界，绝不外扩。
  // 贴单边：把命中的那条边向内收紧到框内点云该侧的外沿，对侧边保持不动。
  // 贴四边：把视图平面内的两条轴都收紧到框内点云的边界，视线方向轴保持不变。
  // 候选点严格限定在「当前视图可见薄片」（与 clippingPlanes 同一口径）且在当前框内。
  const FIT_ALIGN_MIN = 0.85; // 框轴与视图轴的最小对齐度（约 32°）
  const FIT_MIN_POINTS = 4;
  const FIT_EPS = 1e-4; // 半边范围容差（浮点）

  /**
   * 边界 = 框内点云在该方向的真实最外侧坐标。
   * 不做任何离群点/空档剔除：数据形态多样，看似孤立的点也可能是真实边缘，
   * 一律参与贴合，保证精度完全由「容器内最边缘的点」决定。
   * vals：沿某轴相对框中心的投影值；high=true 取上界(max 侧)，false 取下界(min 侧)。
   */
  function fitEdgeValue(vals, high) {
    if (!vals || !vals.length) return null;
    let best = high ? -Infinity : Infinity;
    for (let i = 0; i < vals.length; i++) {
      if (high ? vals[i] > best : vals[i] < best) best = vals[i];
    }
    return best;
  }

  function fitNearestAxis(axes, dir) {
    let name = "x",
      best = -1;
    ["x", "y", "z"].forEach((n) => {
      const a = Math.abs(axes[n].dot(dir));
      if (a > best) {
        best = a;
        name = n;
      }
    });
    return { name, align: best };
  }

  /**
   * 收集当前视图可见薄片内、且落在 filters 指定邻域条带中的点。
   * filters: [{ axis:Vector3, range?:number }]，range 为沿该轴相对框中心的允许半宽。
   * 返回每个点在各 filter 轴上的投影值数组。
   */
  function fitCollectSamples(ann, viewDir, halfDepth, filters) {
    const f = frames[ann.frame_index];
    if (!f || !f.positions) return [];
    const pos = f.positions;
    const c = ann.group.position;
    const q = new THREE.Vector3();
    const out = [];
    for (let i = 0; i < pos.length; i += 3) {
      q.set(pos[i] - c.x, pos[i + 1] - c.y, pos[i + 2] - c.z);
      // 与 refreshBoxDepthClipping 的裁剪带保持一致（不加额外余量）
      if (Math.abs(q.dot(viewDir)) > halfDepth + 1e-4) continue;
      const vals = [];
      let ok = true;
      for (let k = 0; k < filters.length; k++) {
        const flt = filters[k];
        const t = q.dot(flt.axis);
        if (flt.range != null && Math.abs(t) > flt.range) {
          ok = false;
          break;
        }
        vals.push(t);
      }
      if (ok) out.push(vals);
    }
    return out;
  }

  function autoFitBoxToPoints(ann, sv, mode, edge) {
    if (!ann || !ann.group || !sv || !sv.camera) return false;
    if (guardReviewLock()) return false;
    const group = ann.group;
    group.updateMatrixWorld(true);
    sv.camera.updateMatrixWorld(true);

    const axes = getBoxAxes(group);
    const size = getBoxSize(group);
    const center = group.position.clone();

    // 正交相机的三个世界基向量：right=屏幕右，up=屏幕上，back=指向观察者
    const camRight = new THREE.Vector3();
    const camUp = new THREE.Vector3();
    const camBack = new THREE.Vector3();
    sv.camera.matrixWorld.extractBasis(camRight, camUp, camBack);
    const viewDir = camBack.clone().normalize();
    const halfDepth = extentAlongDir(group, viewDir);

    // 视图平面两轴 → 框上最对齐的局部轴
    const hAxis = fitNearestAxis(axes, camRight);
    const vAxis = fitNearestAxis(axes, camUp);
    if (
      hAxis.align < FIT_ALIGN_MIN ||
      vAxis.align < FIT_ALIGN_MIN ||
      hAxis.name === vAxis.name
    ) {
      toast("当前视图下框倾斜较大，请先把框摆正再贴合");
      return false;
    }
    const nameH = hAxis.name,
      nameV = vAxis.name;
    const axisH = axes[nameH].clone(),
      axisV = axes[nameV].clone();

    let plan = null;
    if (mode === "edge") {
      const isHorizontal = edge === "left" || edge === "right";
      const targetName = isHorizontal ? nameH : nameV;
      const targetAxis = isHorizontal ? axisH : axisV;
      const crossName = isHorizontal ? nameV : nameH;
      const crossAxis = isHorizontal ? axisV : axisH;
      const crossSize = size[crossName];
      // 只取框内点：交叉轴范围严格限制在当前框半边内，不纳入框外点云
      const crossRange = crossSize / 2 + FIT_EPS;
      // faceSign：命中的是框局部轴的哪一面（朝向屏幕正向 or 反向）
      const screenDir = isHorizontal ? camRight : camUp;
      const axisWorldSign = Math.sign(targetAxis.dot(screenDir)) || 1;
      const faceSign =
        edge === "right" || edge === "top" ? axisWorldSign : -axisWorldSign;
      const faceAxis = targetAxis.clone().multiplyScalar(faceSign);
      // 目标轴同样只取框内半边，杜绝把框外的点算进来导致外扩
      const faceRange = size[targetName] / 2 + FIT_EPS;

      const samples = fitCollectSamples(ann, viewDir, halfDepth, [
        { axis: faceAxis, range: faceRange },
        { axis: crossAxis, range: crossRange },
      ]);
      if (samples.length < FIT_MIN_POINTS) {
        toast("这条边附近点云不足，无法贴合");
        return false;
      }
      // 面法线朝外，面目标位置 = 框内点沿 faceAxis 的最大投影（真实最外侧，不做离群剔除）。
      const targetDist = fitEdgeValue(
        samples.map((s) => s[0]),
        true,
      );
      // targetDist 是「该面的目标位置」（相对框中心，沿 faceAxis）。
      // 采样已限制在框内 → targetDist ≤ 当前半边；再夹一次确保绝不外扩。
      const faceTarget = Math.min(targetDist, size[targetName] / 2);
      const delta = faceTarget - size[targetName] / 2; // ≤ 0，只向内收紧
      if (!isFinite(delta)) return false;
      const newSize = Object.assign({}, size);
      newSize[targetName] = Math.max(MIN_BOX_SIZE, size[targetName] + delta);
      // 对侧边固定：中心沿被收紧面方向移动实际尺寸变化的一半
      const actualDelta = newSize[targetName] - size[targetName];
      plan = {
        newSize,
        moves: [{ axis: faceAxis, amount: actualDelta / 2 }],
      };
    } else {
      // 只取框内点：范围严格限制在当前框半边内，杜绝纳入框外点云导致外扩
      const rangeH = size[nameH] / 2 + FIT_EPS;
      const rangeV = size[nameV] / 2 + FIT_EPS;
      const samples = fitCollectSamples(ann, viewDir, halfDepth, [
        { axis: axisH, range: rangeH },
        { axis: axisV, range: rangeV },
      ]);
      if (samples.length < FIT_MIN_POINTS) {
        toast("框附近点云不足，无法贴合");
        return false;
      }
      // 每个轴各取框内点云的真实最外侧（纯极值，不做离群剔除），
      // 低侧/高侧分开算，保证偏心点云也能分别贴紧两条边、不外扩、对侧按各自结果定位。
      const hVals = samples.map((s) => s[0]);
      const vVals = samples.map((s) => s[1]);
      const hMin = fitEdgeValue(hVals, false);
      const hMax = fitEdgeValue(hVals, true);
      const vMin = fitEdgeValue(vVals, false);
      const vMax = fitEdgeValue(vVals, true);
      if (
        hMin == null ||
        hMax == null ||
        vMin == null ||
        vMax == null ||
        hMin >= hMax ||
        vMin >= vMax
      ) {
        toast("框内点云分布异常，无法贴合");
        return false;
      }
      const newSize = Object.assign({}, size);
      newSize[nameH] = Math.max(MIN_BOX_SIZE, hMax - hMin);
      newSize[nameV] = Math.max(MIN_BOX_SIZE, vMax - vMin);
      plan = {
        newSize,
        moves: [
          { axis: axisH, amount: (hMin + hMax) / 2 },
          { axis: axisV, amount: (vMin + vMax) / 2 },
        ],
      };
    }

    // 应用：与三视图拖动松手保持同一套联动流程。
    // 双击的第一次点击会 push 一条与当前数据等价的快照（无位移的点击），
    // 先合并掉它，保证一次撤销即可回到贴合前。
    const curSnap = snapshotAnnotations();
    if (undoStack.length && undoStack[undoStack.length - 1] === curSnap) {
      undoStack.pop();
    }
    beginGesture();
    setBoxSize(group, plan.newSize);
    const newCenter = center.clone();
    plan.moves.forEach((m) => newCenter.addScaledVector(m.axis, m.amount));
    group.position.copy(newCenter);
    group.updateMatrixWorld(true);
    syncFromAnn(ann);
    cacheAnn(ann);
    const promoted = promoteIfManualEdit(ann);
    if (ann.is_keyframe || promoted) scheduleInterpolateAfterEdit(ann.track_id);
    centerSubViewsOnAnnotation(ann.id, { keepZoom: true });
    refreshPointHighlight();
    refreshUI();
    toast(mode === "edge" ? "已将该边贴合点云" : "已将四条边贴合点云");
    return true;
  }

  /** 双击三视图：命中框边缘 → 贴单边；命中框内部 → 贴四边 */
  function onSubViewDoubleClick(e, key) {
    const sv = subViews[key];
    if (!sv || !sv.camera) return;
    e.preventDefault();
    annotationGroup.updateMatrixWorld(true);
    const pick = resolveSubViewPick(sv, e);
    if (!pick || pick.ghost || pick.rotate || !pick.ann || !pick.group) return;
    const result = detectBoxEdge(e, sv, pick.group);
    if (!result || !result.inside) return;
    const th = getEdgeThresholds(result);
    const onEdge =
      result.dist <= th.resizeThreshold &&
      result.faceSize >= th.resizeThreshold * 1.5;
    if (onEdge) autoFitBoxToPoints(pick.ann, sv, "edge", result.edge);
    else autoFitBoxToPoints(pick.ann, sv, "all");
  }

  const EDGE_RESIZE_THRESHOLD = 8;
  const EDGE_MOVE_THRESHOLD = 20;
  const EDGE_RESIZE_RATIO = 0.25;
  const EDGE_MOVE_RATIO = 0.35;

  function getEdgeThresholds(result) {
    const boxPx = (result && result.boxPx) || 0;
    const resizeThreshold = Math.min(
      EDGE_RESIZE_THRESHOLD,
      Math.max(2, boxPx * EDGE_RESIZE_RATIO),
    );
    const moveThreshold = Math.min(
      EDGE_MOVE_THRESHOLD,
      Math.max(resizeThreshold + 1, boxPx * EDGE_MOVE_RATIO),
    );
    return { resizeThreshold, moveThreshold };
  }

  /**
   * 判断一个世界坐标点是否落在该子视图当前的裁剪平面「可见侧」。
   * 与 WebGLRenderer 的裁剪语义一致：plane.distanceToPoint(p) >= 0 保留（clippingPlanes 默认交集）。
   * 三视图「选中某框后只显示该框附近薄片」靠的就是这些平面，拾取必须遵守同一组平面，
   * 否则射线会命中画面上根本看不到的框（点自己看到的框却选中别的框）。
   */
  function pointPassesSubViewClipping(sv, point) {
    const planes =
      sv && sv.renderer && sv.renderer.clippingPlanes
        ? sv.renderer.clippingPlanes
        : null;
    if (!planes || !planes.length) return true;
    for (let i = 0; i < planes.length; i++) {
      const p = planes[i];
      if (!p) continue;
      if (p.distanceToPoint(point) < 0) return false;
    }
    return true;
  }

  /**
   * 判断某个网格是否可见拾取：除 group.visible 外，还要求它（或其所属框）在裁剪范围内。
   * 用框中心判断，保持「整个框要么可拾、要么不可拾」的整块语义。
   */
  function isMeshPickableWithClipping(sv, ann, mesh) {
    if (!ann) return false;
    const ownerGroup = ann.group;
    if (!ownerGroup) return false;
    return pointPassesSubViewClipping(sv, ownerGroup.position);
  }

  /** 三视图里唯一会显示/可交互的那个框：当前帧的选中框（没有则 null） */
  function subViewShownAnn() {
    const ann = getAnn(selectedAnnotationId, selectedAnnotationFrame);
    if (!ann || !ann.group || ann.frame_index !== currentFrameIndex) return null;
    return ann;
  }

  /** 与原版 resolveSubViewPick 一致：框体优先，手柄其次；subRaycaster 已 enable(layer 3) */
  function resolveSubViewPick(sv, e) {
    annotationGroup.updateMatrixWorld(true);
    const rect = sv.container.getBoundingClientRect();
    subMouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    subMouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    subRaycaster.setFromCamera(subMouse, sv.camera);

    const meshes = [];
    // 只收集「画面里真的看得见」的框：三视图只渲染选中框，拾取也只看它。
    const meshToAnn = new Map();
    const shown = subViewShownAnn();
    if (shown) {
      const ann = shown;
      if (isMeshPickableWithClipping(sv, ann, ann.group)) {
        if (ann.group && ann.group.visible) {
          ann.group.traverse((c) => {
            if (c.isMesh) {
              meshes.push(c);
              meshToAnn.set(c, ann);
            }
          });
        }
        if (ann.handleFrame && ann.handleFrame.visible) {
          ann.handleFrame.traverse((c) => {
            if (c.isMesh) {
              meshes.push(c);
              meshToAnn.set(c, ann);
            }
          });
        }
      }
    }
    const hits = subRaycaster.intersectObjects(meshes, false);

    // 虚线框优先：命中即返回一个"虚拟标注"描述，由上层挂 gizmo / 落地为关键帧
    if (ghostBox.group && ghostBox.group.visible) {
      const ghostMeshes = [];
      ghostBox.group.traverse((c) => {
        if (c.isMesh) ghostMeshes.push(c);
      });
      const gh = subRaycaster.intersectObjects(ghostMeshes, false);
      if (gh.length && hits.length === 0) {
        return {
          ghost: true,
          boxId: null,
          rotate: false,
          group: ghostBox.group,
          ann: null,
        };
      }
    }

    // 命中结果一律回查它所属的标注（框体与红球手柄都映射到同一条 ann）
    let boxGroup = null;
    let handleBoxId = null;
    for (let i = 0; i < hits.length; i++) {
      const hitObj = hits[i].object;
      const owner = meshToAnn.get(hitObj) || null;
      if (!owner || !owner.group) continue;
      const isHandle = !!(hitObj.userData && hitObj.userData.isRotateHandle);
      if (isHandle) {
        if (handleBoxId == null) handleBoxId = owner.id;
        continue;
      }
      // 框体优先：第一个非手柄命中即决定
      boxGroup = owner.group;
      break;
    }

    if (boxGroup) {
      const a = getAnn(boxGroup.userData.annotationId, boxGroup.userData.frameIndex);
      return a ? { boxId: a.id, rotate: false, group: a.group, ann: a } : null;
    }
    if (handleBoxId != null) {
      const a = getAnn(handleBoxId);
      if (a) return { boxId: a.id, rotate: true, group: a.group, ann: a };
    }
    return null;
  }

  function onSubViewPointerDown(e, key) {
    const sv = subViews[key];
    if (!sv || !sv.camera || !sv.container) return;

    // 双击由 dblclick 单独处理；第二次按下不再走拖拽，避免产生冗余撤销记录
    if (e.detail > 1) return;

    // 右键平移
    if (e.button === 2) {
      e.preventDefault();
      subDrag = {
        mode: "pan",
        key,
        startX: e.clientX,
        startY: e.clientY,
        origCamPos: sv.camera.position.clone(),
      };
      return;
    }
    if (e.button !== 0) return;

    annotationGroup.updateMatrixWorld(true);
    const pick = resolveSubViewPick(sv, e);
    if (!pick) return;

    // 命中虚线框：进入"幽灵拖动"模式，松手时落地为关键帧
    if (pick.ghost) {
      if (guardReviewLock()) return;
      beginGesture();
      subDrag = {
        isGhost: true,
        mode: "move",
        key,
        startX: e.clientX,
        startY: e.clientY,
        origPosition: pick.group.position.clone(),
      };
      return;
    }

    if (pick.rotate) {
      if (guardReviewLock()) return;
      beginGesture();
      // 已选中则跳过 selectAnnotation，避免重置 zoom
      if (
        selectedAnnotationId !== pick.ann.id ||
        selectedAnnotationFrame !== pick.ann.frame_index
      )
        selectAnnotation(pick.ann.id);
      const rect = sv.container.getBoundingClientRect();
      const center2D = projectToScreen(pick.group.position, sv.camera, rect);
      const startAngle = Math.atan2(
        e.clientY - center2D.y,
        e.clientX - center2D.x,
      );
      const camDir = new THREE.Vector3();
      sv.camera.getWorldDirection(camDir);
      // 屏幕 Y 向下：atan2 顺时针为正；视觉逆时针 = 绕指向观察者轴正向 → 取 -delta
      subDrag = {
        mode: "rotate",
        key,
        annId: pick.ann.id,
        startAngle,
        axisWorld: camDir.negate(),
        origQuaternion: pick.group.quaternion.clone(),
      };
      return;
    }

    // ★ 先边缘检测再选中（选中会重排相机/zoom）
    const result = detectBoxEdge(e, sv, pick.group);
    const dist = result ? result.dist : Infinity;
    const inside = result ? result.inside : false;
    const { resizeThreshold, moveThreshold } = getEdgeThresholds(result);
    const faceTooNarrow = !result || result.faceSize < resizeThreshold * 1.5;
    const canResize = inside && dist <= resizeThreshold && !faceTooNarrow;

    let resizePlan = null;
    if (canResize) {
      sv.camera.updateMatrixWorld();
      const camRight = new THREE.Vector3();
      const camUp = new THREE.Vector3();
      sv.camera.matrixWorld.extractBasis(camRight, camUp, new THREE.Vector3());
      const isH = result.edge === "left" || result.edge === "right";
      const screenDir = (isH ? camRight : camUp).clone();
      const axesAtStart = getBoxAxes(pick.group);
      let axisName = "x";
      let bestAlign = -1;
      ["x", "y", "z"].forEach((name) => {
        const align = Math.abs(axesAtStart[name].dot(screenDir));
        if (align > bestAlign) {
          bestAlign = align;
          axisName = name;
        }
      });
      const rectAtStart = sv.container.getBoundingClientRect();
      const centerClient = projectToScreen(
        pick.group.position,
        sv.camera,
        rectAtStart,
      );
      const zoomAtStart = sv.camera.zoom || 1;
      const wppX =
        (sv.camera.right - sv.camera.left) /
        ((sv.container.clientWidth || 1) * zoomAtStart);
      const wppY =
        (sv.camera.top - sv.camera.bottom) /
        ((sv.container.clientHeight || 1) * zoomAtStart);
      const grabWorld = new THREE.Vector3()
        .addScaledVector(camRight, (e.clientX - centerClient.x) * wppX)
        .addScaledVector(camUp, -(e.clientY - centerClient.y) * wppY);
      const axisSign = grabWorld.dot(axesAtStart[axisName]) >= 0 ? 1 : -1;
      resizePlan = { centerClient, axisName, axisSign, screenDir };
    }

    // 选中（重新居中）
    if (
      selectedAnnotationId !== pick.ann.id ||
      selectedAnnotationFrame !== pick.ann.frame_index
    )
      selectAnnotation(pick.ann.id);

    if (canResize && resizePlan) {
      beginGesture();
      subDrag = {
        mode: "resize",
        key,
        edge: result.edge,
        startX: e.clientX,
        startY: e.clientY,
        annId: pick.ann.id,
        origScale: pick.group.scale.clone(),
        origSize: getBoxSize(pick.group),
        origPosition: pick.group.position.clone(),
        axisName: resizePlan.axisName,
        axisSign: resizePlan.axisSign,
        screenDir: resizePlan.screenDir,
      };
    } else if (inside && dist > moveThreshold) {
      beginGesture();
      subDrag = {
        mode: "move",
        key,
        startX: e.clientX,
        startY: e.clientY,
        annId: pick.ann.id,
        origPosition: pick.group.position.clone(),
      };
    } else if (inside) {
      // 窄带：优先保证可拖动
      beginGesture();
      subDrag = {
        mode: "move",
        key,
        startX: e.clientX,
        startY: e.clientY,
        annId: pick.ann.id,
        origPosition: pick.group.position.clone(),
      };
    }
  }

  /** 子视图悬停：无拖拽时根据框边/手柄切换光标 */
  function updateSubViewHover(e, key) {
    if (subDrag) return;
    const sv = subViews[key];
    if (!sv || !sv.camera || !sv.container) return;
    const pick = resolveSubViewPick(sv, e);
    const canvas = sv.renderer && sv.renderer.domElement;
    if (!canvas) return;
    if (pick && pick.rotate) {
      canvas.style.cursor = "crosshair";
      return;
    }
    if (pick && pick.group) {
      const result = detectBoxEdge(e, sv, pick.group);
      const th = getEdgeThresholds(result);
      if (
        result &&
        result.inside &&
        result.dist <= th.resizeThreshold &&
        result.faceSize >= th.resizeThreshold * 1.5
      ) {
        const isH = result.edge === "left" || result.edge === "right";
        canvas.style.cursor = isH ? "ew-resize" : "ns-resize";
      } else if (result && result.inside) {
        canvas.style.cursor = "grab";
      } else {
        canvas.style.cursor = "pointer";
      }
      return;
    }
    canvas.style.cursor = "default";
  }

  function onSubViewPointerMove(e) {
    if (!subDrag) return;
    const sv = subViews[subDrag.key];
    if (!sv || !sv.camera) return;

    // 悬停光标提示（原版也有）
    if (subDrag.mode === "rotate") {
      sv.container.style.cursor = "crosshair";
    } else if (subDrag.mode === "resize") {
      const isH = subDrag.edge === "left" || subDrag.edge === "right";
      sv.container.style.cursor = isH ? "ew-resize" : "ns-resize";
    } else if (subDrag.mode === "move") {
      sv.container.style.cursor = "grab";
    }

    if (subDrag.mode === "pan") {
      const dx = e.clientX - subDrag.startX;
      const dy = e.clientY - subDrag.startY;
      const w = sv.container.clientWidth;
      const h = sv.container.clientHeight;
      const zoom = sv.camera.zoom || 1;
      const camRight = new THREE.Vector3();
      const camUp = new THREE.Vector3();
      sv.camera.matrixWorld.extractBasis(camRight, camUp, new THREE.Vector3());
      const pan = new THREE.Vector3()
        .addScaledVector(
          camRight,
          -dx * ((sv.camera.right - sv.camera.left) / (w * zoom)),
        )
        .addScaledVector(
          camUp,
          dy * ((sv.camera.top - sv.camera.bottom) / (h * zoom)),
        );
      sv.camera.position.copy(subDrag.origCamPos).add(pan);
      return;
    }
    // 虚线框拖动：只移动它自身的 group，松手时落地为关键帧
    if (subDrag.isGhost) {
      const g = ghostBox.group;
      if (!g) return;
      const zoom = sv.camera.zoom || 1;
      const camRight = new THREE.Vector3();
      const camUp = new THREE.Vector3();
      sv.camera.matrixWorld.extractBasis(camRight, camUp, new THREE.Vector3());
      const wppX =
        (sv.camera.right - sv.camera.left) /
        ((sv.container.clientWidth || 1) * zoom);
      const wppY =
        (sv.camera.top - sv.camera.bottom) /
        ((sv.container.clientHeight || 1) * zoom);
      const dx = e.clientX - subDrag.startX;
      const dy = e.clientY - subDrag.startY;
      g.position
        .copy(subDrag.origPosition)
        .addScaledVector(camRight, dx * wppX)
        .addScaledVector(camUp, -dy * wppY);
      g.updateMatrixWorld(true);
      return;
    }
    const ann = getAnn(subDrag.annId);
    if (!ann || !ann.group) return;
    const group = ann.group;
    if (subDrag.mode === "rotate") {
      const rect = sv.container.getBoundingClientRect();
      const center2D = projectToScreen(group.position, sv.camera, rect);
      const curAngle = Math.atan2(
        e.clientY - center2D.y,
        e.clientX - center2D.x,
      );
      let delta = curAngle - subDrag.startAngle;
      if (delta > Math.PI) delta -= Math.PI * 2;
      if (delta < -Math.PI) delta += Math.PI * 2;
      const angle = -delta;
      const q = new THREE.Quaternion().setFromAxisAngle(
        subDrag.axisWorld,
        angle,
      );
      group.quaternion.copy(q.multiply(subDrag.origQuaternion));
      group.updateMatrixWorld(true);
      syncRotationHandles();
      syncFromAnn(ann);
      updateFloatingInfo();
      // 旋转时另两个视图裁剪带立即跟随
      refreshBoxDepthClipping(group);
      return;
    }
    if (subDrag.mode === "move") {
      const dx = e.clientX - subDrag.startX,
        dy = e.clientY - subDrag.startY;
      const w = sv.container.clientWidth,
        h = sv.container.clientHeight;
      const zoom = sv.camera.zoom || 1;
      const wppX = (sv.camera.right - sv.camera.left) / (w * zoom);
      const wppY = (sv.camera.top - sv.camera.bottom) / (h * zoom);
      const camRight = new THREE.Vector3(),
        camUp = new THREE.Vector3();
      sv.camera.matrixWorld.extractBasis(camRight, camUp, new THREE.Vector3());
      const worldDX = dx * wppX,
        worldDY = -dy * wppY;
      group.position.set(
        subDrag.origPosition.x + camRight.x * worldDX + camUp.x * worldDY,
        subDrag.origPosition.y + camRight.y * worldDX + camUp.y * worldDY,
        subDrag.origPosition.z + camRight.z * worldDX + camUp.z * worldDY,
      );
      group.updateMatrixWorld(true);
      syncRotationHandles();
      syncFromAnn(ann);
      updateFloatingInfo();
      refreshBoxDepthClipping(group);
      return;
    }
    if (subDrag.mode === "resize") {
      const dx = e.clientX - subDrag.startX,
        dy = e.clientY - subDrag.startY;
      const w = sv.container.clientWidth,
        h = sv.container.clientHeight;
      const zoom = sv.camera.zoom || 1;
      const wppX = (sv.camera.right - sv.camera.left) / (w * zoom);
      const wppY = (sv.camera.top - sv.camera.bottom) / (h * zoom);
      const camRight = new THREE.Vector3(),
        camUp = new THREE.Vector3();
      sv.camera.matrixWorld.extractBasis(camRight, camUp, new THREE.Vector3());
      const dragWorld = new THREE.Vector3()
        .addScaledVector(camRight, dx * wppX)
        .addScaledVector(camUp, -dy * wppY);
      const axes = getBoxAxes(group);
      const axisVec = axes[subDrag.axisName];
      if (!axisVec) return;
      const denom = subDrag.axisSign * axisVec.dot(subDrag.screenDir);
      if (Math.abs(denom) < 1e-4) return;
      const sizeDelta = dragWorld.dot(subDrag.screenDir) / denom;
      const origSize = subDrag.origSize;
      const newSize = { x: origSize.x, y: origSize.y, z: origSize.z };
      newSize[subDrag.axisName] = Math.max(
        MIN_BOX_SIZE,
        origSize[subDrag.axisName] + sizeDelta,
      );
      const effectiveDelta =
        newSize[subDrag.axisName] - origSize[subDrag.axisName];
      setBoxSize(group, newSize);
      // 对侧边固定：中心沿被拖面法线移动 Δ/2
      group.position
        .copy(subDrag.origPosition)
        .addScaledVector(
          axisVec.clone().multiplyScalar(subDrag.axisSign),
          effectiveDelta / 2,
        );
      group.updateMatrixWorld(true);
      syncRotationHandles();
      refreshBoxDepthClipping(group);
      syncFromAnn(ann);
      updateFloatingInfo();
    }
  }

  function onSubViewPointerUp() {
    if (!subDrag) return;
    // 三视图里拖动虚线框 → 落地为关键帧
    if (subDrag.isGhost) {
      const moved =
        subDrag.mode === "move" || subDrag.mode === "resize" || subDrag.mode === "rotate";
      subDrag = null;
      if (moved) commitGhostBox();
      else refreshUI();
      return;
    }
    const ann = getAnn(subDrag.annId);
    if (ann && subDrag.mode !== "pan") {
      if (!guardReviewLock()) {
        // 人工调整过中间帧 → 自动升为关键帧
        const promoted = promoteIfManualEdit(ann);
        syncFromAnn(ann);
        cacheAnn(ann);
        // 无论是否刚升格，只要动了关键帧就必须重算两侧中间帧，
        // 否则中间帧会停在旧位置（表现为"插值帧没有步长变化"）
        if (ann.is_keyframe) scheduleInterpolateAfterEdit(ann.track_id);
        else if (promoted) scheduleInterpolateAfterEdit(ann.track_id);
        centerSubViewsOnAnnotation(ann.id, { keepZoom: true });
      }
    }
    subDrag = null;
    refreshUI();
    // A 方案：三视图拖动松手后按最终位置重算一次框内点云高亮
    refreshPointHighlight();
  }

  // ===================== context menu =====================
  function closeContextMenu() {
    contextMenu.visible = false;
    $("contextMenu").hidden = true;
  }
  function changeAnnotationLabel(annId, labelId) {
    if (guardReviewLock()) return;
    const ann = getAnn(annId);
    if (!ann || ann.label_id === labelId) {
      closeContextMenu();
      return;
    }
    beginGesture();
    ann.label_id = labelId;
    if (ann.group) {
      const color = new THREE.Color(getLabelColor(labelId));
      ann.group.traverse((c) => {
        if (c.userData && c.userData.isRotateHandle) return;
        if (c.isLineSegments && c.material) c.material.color.set(color);
        if (
          c.isMesh &&
          c.material &&
          c.material.color &&
          c.material.transparent
        )
          c.material.color.set(color);
      });
    }
    cacheAnn(ann);
    closeContextMenu();
    refreshBoxLabel(annId);
    refreshUI();
    updateFloatingInfo();
    // 类别色变了 → 选中框的荧光高亮基准色同步更新
    refreshPointHighlight();
    toast("类别 → " + getLabelName(labelId), 1400);
  }

  function renderContextMenu() {
    const menu = $("contextMenu");
    if (!contextMenu.visible) {
      menu.hidden = true;
      return;
    }
    menu.hidden = false;
    const mw = menu.offsetWidth || 200;
    const mh = menu.offsetHeight || 90;
    let x = contextMenu.x;
    let y = contextMenu.y;
    if (x + mw > window.innerWidth - 8)
      x = Math.max(8, window.innerWidth - mw - 8);
    if (y + mh > window.innerHeight - 8)
      y = Math.max(8, window.innerHeight - mh - 8);
    menu.style.left = x + "px";
    menu.style.top = y + "px";

    const ann = getAnn(contextMenu.annotationId);
    const cur = ann ? ann.label_id : "";
    $("ctxHeader").textContent =
      (ann ? getLabelName(ann.label_id) : contextMenu.labelName) + " · 属性设置";
    // 类别下拉 + 属性按钮组（原右栏「选中框属性」已移入此菜单）
    $("ctxBody").innerHTML =
      '<div class="context-menu-label">更改类别</div>' +
      '<select id="ctxLabelSelect" class="cam-select" style="width:100%;margin-bottom:10px">' +
      labels
        .map(
          (l) =>
            '<option value="' +
            l.id +
            '"' +
            (cur === l.id ? " selected" : "") +
            ">" +
            esc(l.name) +
            (l.hotkey ? " (" + l.hotkey + ")" : "") +
            "</option>",
        )
        .join("") +
      "</select>" +
      renderAttrOptions(contextMenu.annotationId);

    const sel = $("ctxLabelSelect");
    if (sel) {
      sel.onchange = () => {
        changeAnnotationLabel(contextMenu.annotationId, Number(sel.value));
      };
      // 打开即聚焦，方便直接上下键选择
      try {
        sel.focus({ preventScroll: true });
      } catch (e) {
        sel.focus();
      }
    }
  }

  /** 右键菜单：属性按钮组 HTML（原右栏「选中框属性」迁移而来） */
  function renderAttrOptions(annId) {
    if (annId == null) return "";
    return ATTRIBUTE_CATEGORIES.map((cat) => {
      const cur = getAttrValue(annId, cat.name);
      return (
        '<div style="margin-bottom:10px">' +
        '<div class="context-menu-label" style="margin-bottom:6px">' +
        esc(cat.name) +
        "</div>" +
        '<div class="context-menu-options">' +
        parseOptions(cat.options)
          .map(
            (opt) =>
              '<button type="button" class="context-option' +
              (cur === opt ? " active" : "") +
              '" data-attr-cat="' +
              esc(cat.name) +
              '" data-attr-opt="' +
              esc(opt) +
              '">' +
              esc(opt) +
              "</button>",
          )
          .join("") +
        "</div></div>"
      );
    }).join("");
  }

  // ===================== load / export =====================
  function base64ToArrayBuffer(b64) {
    const bin = atob(b64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  function disposeAnnotationVisual(ann) {
    ["group", "handleFrame", "orientFrame", "labelSprite"].forEach((k) => {
      const obj = ann[k];
      if (!obj) return;
      annotationGroup.remove(obj);
      if (obj.material && obj.material.map && obj.material.map.dispose)
        obj.material.map.dispose();
      obj.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
      ann[k] = null;
    });
  }

  /** 从内存条目加载：{ name, base64 } 或 { name, arrayBuffer } */
  async function loadFromEntries(entries) {
    setLoading(true);
    annotations.slice().forEach(disposeAnnotationVisual);
    annotations = [];
    annotationsByTask = {};
    selectedAnnotationId = null;
    selectedAnnotationFrame = null;
    frames.forEach((f) => {
      if (f.object) {
        pointCloudGroup.remove(f.object);
        f.object.geometry.dispose();
        f.object.material.dispose();
      }
    });
    frames = [];
    clearPointCloudGroup();

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      try {
        const buf = entry.arrayBuffer || base64ToArrayBuffer(entry.base64);
        const positions = entry.name.toLowerCase().endsWith(".ply")
          ? parsePLY(buf)
          : parsePCD(buf);
        const obj = makeCloudObject(positions);
        obj.visible = false;
        pointCloudGroup.add(obj);
        frames.push({
          name: entry.name,
          task_id: localTaskBase + i,
          index: i,
          positions,
          object: obj,
        });
      } catch (err) {
        toast("解析失败 " + entry.name + "：" + err.message, 3200);
      }
    }
    setLoading(false);
    if (!frames.length) {
      toast("未加载点云");
      return false;
    }
    showFrame(0);
    fitView();
    if ($("chipFile")) $("chipFile").textContent = frames.length + " 帧";
    if ($("footHint"))
      $("footHint").textContent =
        "已加载 " +
        frames.length +
        " 帧 · " +
        frames[0].name +
        "–" +
        frames[frames.length - 1].name;
    toast("已加载 " + frames.length + " 帧");
    return true;
  }

  /* ===== 内置帧数据：清单 + 按帧懒加载 ===== */
  const frameScriptPromises = Object.create(null);

  /** 注入一帧的数据脚本，同一地址只加载一次；失败时清掉缓存以便重试 */
  function loadFrameScript(src) {
    if (!frameScriptPromises[src]) {
      frameScriptPromises[src] = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = src;
        s.async = true;
        s.onload = () => resolve(true);
        s.onerror = () => reject(new Error("加载失败 " + src));
        document.head.appendChild(s);
      });
      frameScriptPromises[src].catch(() => {
        delete frameScriptPromises[src];
      });
    }
    return frameScriptPromises[src];
  }

  /** 重新装数据前清空当前点云与标注 */
  function resetForFrameLoad() {
    setLoading(true);
    annotations.slice().forEach(disposeAnnotationVisual);
    annotations = [];
    annotationsByTask = {};
    selectedAnnotationId = null;
    selectedAnnotationFrame = null;
    frames.forEach((f) => {
      if (f.object) {
        pointCloudGroup.remove(f.object);
        f.object.geometry.dispose();
        f.object.material.dispose();
      }
    });
    frames = [];
    clearPointCloudGroup();
  }

  /** 取第 i 帧：没下载就先下载，再解析成几何体。成功返回 true */
  async function loadFrameAt(i, list) {
    const entry = list[i];
    if (!entry) return false;
    if (frames[i] && frames[i].object) return true;
    if (!entry.base64 && !entry.arrayBuffer && entry.__src)
      await loadFrameScript(entry.__src);
    const buf = entry.arrayBuffer || base64ToArrayBuffer(entry.base64);
    const positions = entry.name.toLowerCase().endsWith(".ply")
      ? parsePLY(buf)
      : parsePCD(buf);
    const obj = makeCloudObject(positions);
    obj.visible = false;
    pointCloudGroup.add(obj);
    frames.push({
      name: entry.name,
      task_id: localTaskBase + i,
      index: i,
      positions,
      object: obj,
    });
    // 已解析成几何体，把几十 MB 的 base64 字符串还回去
    entry.base64 = null;
    entry.arrayBuffer = null;
    return true;
  }

  /** 更新帧数相关界面：加载中显示进度，加载完显示区间 */
  function setFrameProgress(done) {
    if ($("chipFile")) $("chipFile").textContent = frames.length + " 帧";
    if ($("footHint")) {
      if (done >= framesTotal && frames.length) {
        $("footHint").textContent =
          "已加载 " +
          frames.length +
          " 帧 · " +
          frames[0].name +
          "–" +
          frames[frames.length - 1].name;
      } else if (frames.length) {
        $("footHint").textContent =
          "正在加载帧 " +
          done +
          "/" +
          framesTotal +
          " · 可先用第 1 帧标注";
      }
    }
    refreshUI();
  }

  /**
   * 内置帧数据。manifest 里每帧带 __src 时按帧懒加载：先加载第 1 帧出画面，
   * 其余帧在后台顺序补齐；旧的内联单文件（整份 base64）仍走 loadFromEntries。
   */
  async function loadBuiltinFrames() {
    const list = window.PCD_FRAMES;
    if (!Array.isArray(list) || !list.length) return Promise.resolve(false);
    if (!list.some((e) => e && e.__src)) return loadFromEntries(list);

    framesTotal = window.PCD_FRAME_TOTAL || list.length;
    const token = ++framesLoadToken;
    resetForFrameLoad();

    let ok = false;
    try {
      ok = await loadFrameAt(0, list);
    } catch (err) {
      toast("解析失败 " + list[0].name + "：" + err.message, 3200);
    }
    setLoading(false);
    if (token !== framesLoadToken) return false;
    if (!ok || !frames.length) {
      toast("未加载点云");
      return false;
    }
    showFrame(0);
    fitView();
    setFrameProgress(1);

    // 其余帧后台补齐，不阻塞首屏
    (async () => {
      for (let i = 1; i < list.length; i++) {
        if (token !== framesLoadToken) return;
        await new Promise((r) => setTimeout(r, i === 1 ? 80 : 200));
        if (token !== framesLoadToken) return;
        try {
          if (!(await loadFrameAt(i, list))) break;
        } catch (err) {
          toast("解析失败 " + list[i].name + "：" + err.message, 3200);
          break;
        }
        if (token !== framesLoadToken) return;
        setFrameProgress(frames.length);
      }
      if (token === framesLoadToken && frames.length === list.length) {
        setFrameProgress(list.length);
        toast("已加载 " + frames.length + " 帧");
      }
    })();
    return true;
  }

  async function loadFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    files.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true }),
    );
    const entries = [];
    for (const f of files) {
      entries.push({ name: f.name, arrayBuffer: await f.arrayBuffer() });
    }
    await loadFromEntries(entries);
    $("fileInput").value = "";
  }

  function fitView() {
    const f = frames[currentFrameIndex];
    if (!f || !f.object) return;
    f.object.geometry.computeBoundingBox();
    const bb = f.object.geometry.boundingBox;
    const c = bb.getCenter(new THREE.Vector3());
    const s = bb.getSize(new THREE.Vector3());
    const r = Math.max(s.x, s.y, s.z, 1);
    camera.position.set(c.x + r * 1.1, c.y - r * 1.5, c.z + r * 0.8);
    controls.target.copy(c);
    if (camera.isOrthographicCamera) placeOrthoCameraOutside(c);
    controls.update();
    centerSubViewsOnAnnotation(selectedAnnotationId, { keepZoom: false });
  }

  function exportJSON() {
    const payload = {
      version: "3.0",
      source: "annotate3d-local-port",
      frames: frames.map((f) => ({
        name: f.name,
        task_id: f.task_id,
        index: f.index,
      })),
      annotations: annotations.map((ann, idx) => ({
        /**
         * id = 物体 ID：同一运动物体的所有帧共用同一个值（= track_id）。
         * 定位唯一一条记录请用 (id, frame_index)，或下面的 annotation_id。
         */
        id: ann.id,
        object_id: ann.id,
        /** 记录级唯一编号（每帧一条，稳定且不重复），用于需要逐条引用的下游系统 */
        annotation_id: ann.frame_index * 100000 + (idx % 100000),
        annotation_type: "cuboid",
        label_id: ann.label_id,
        label_name: getLabelName(ann.label_id),
        track_id: ann.track_id,
        frame_index: ann.frame_index,
        frame_name: frames[ann.frame_index]
          ? frames[ann.frame_index].name
          : null,
        is_keyframe: ann.is_keyframe,
        attribute_values: ann.attribute_values,
        /** 人/车辆朝向（与主视图箭头一致）：0=+Y前 1=+X右 2=-Y后 3=-X左 */
        facing: facingFromAnn(ann),
        orientation:
          ["front", "right", "back", "left"][facingFromAnn(ann)] || "front",
        data: ann.data,
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const el = document.createElement("a");
    el.href = url;
    el.download = "annotations_3d.json";
    el.click();
    URL.revokeObjectURL(url);
    toast("已导出");
  }

  function importJSON(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const obj = JSON.parse(String(reader.result));
        (obj.annotations || []).forEach((item) => {
          let data = item.data;
          if (typeof data === "string") data = JSON.parse(data);
          if (!data || !data.position || !data.scale) return;
          const ann = createAnnotation(
            data.position,
            data.rotation || { x: 0, y: 0, z: 0 },
            data.scale,
            {
              id: item.id,
              facing: item.facing,
              frameIndex:
                item.frame_index != null ? item.frame_index : currentFrameIndex,
              trackId: item.track_id != null ? item.track_id : null,
              isKeyframe: !!item.is_keyframe,
              labelId:
                item.label_id != null ? item.label_id : DEFAULT_LABELS[0].id,
            },
          );
          if (item.attribute_values)
            ann.attribute_values = item.attribute_values;
          if (ann.orientFrame) placeOrientFrame(ann.orientFrame, ann.group);
          if (ann.group) {
            ann.group.visible = ann.frame_index === currentFrameIndex;
            if (ann.handleFrame) ann.handleFrame.visible = false;
          }
          if (ann.track_id != null) selectedTrackId = ann.track_id;
          if (ann.track_id != null && ann.track_id > trackSeq)
            trackSeq = ann.track_id;
          if (ann.id > annSeq) annSeq = ann.id;
          cacheAnn(ann);
        });
        showFrame(currentFrameIndex);
        toast("已导入");
      } catch (e) {
        toast("导入失败: " + e.message, 3000);
      }
    };
    reader.readAsText(file);
  }

  // ===================== 浮动标签看板 =====================
  const LABEL_FLOAT_MIN_W = 260;
  const LABEL_FLOAT_MIN_H = 180;
  const LABEL_DRAG_THRESHOLD = 4;

  /** 重建标签网格内容（不动拖拽结构，innerHTML 只作用于 body） */
  function renderLabelGrid() {
    const body = $("labelMenuBody");
    if (!body) return;
    body.innerHTML = labels
      .map(
        (l) =>
          '<button type="button" class="label-dropdown-item' +
          (l.id === selectedLabelId ? " active" : "") +
          '" data-label="' +
          l.id +
          '" title="' +
          esc(l.name) +
          '">' +
          '<span class="label-dropdown-color" style="background:' +
          l.color +
          '"></span>' +
          '<span class="label-dropdown-name">' +
          esc(l.name) +
          "</span></button>",
      )
      .join("");
  }

  /** 约束浮动矩形：最小尺寸 + 视口边界 */
  function clampLabelFloatRect(r) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    r.w = Math.max(LABEL_FLOAT_MIN_W, Math.min(r.w, vw - 8));
    r.h = Math.max(LABEL_FLOAT_MIN_H, Math.min(r.h, vh - 8));
    r.x = Math.max(4, Math.min(r.x, vw - r.w - 4));
    r.y = Math.max(4, Math.min(r.y, vh - r.h - 4));
    return r;
  }

  /** 把当前矩形应用到 DOM；下拉态跳过浮动定位 */
  function applyLabelFloatRect() {
    const menu = $("labelMenu");
    if (!menu) return;
    if (labelMenuFloating) {
      const r = labelFloatRect;
      menu.style.left = r.x + "px";
      menu.style.top = r.y + "px";
      menu.style.width = r.w + "px";
      menu.style.height = r.h + "px";
    } else {
      const br = $("btnLabelMenu").getBoundingClientRect();
      menu.style.left = br.left + "px";
      menu.style.top = br.bottom + 6 + "px";
      menu.style.width = "";
      menu.style.height = "";
    }
  }

  /** 同步按钮禁用态与 aria */
  function syncLabelMenuState() {
    const btn = $("btnLabelMenu");
    if (!btn) return;
    btn.disabled = labelMenuFloating;
    btn.classList.toggle("is-disabled", labelMenuFloating);
    btn.setAttribute("aria-disabled", labelMenuFloating ? "true" : "false");
    btn.setAttribute("aria-expanded", labelMenuOpen ? "true" : "false");
  }

  /** 开关看板；关闭一律回到下拉态，矩形保留供下次拖出复用 */
  function setLabelMenuOpen(open) {
    labelMenuOpen = open;
    const menu = $("labelMenu");
    if (!open) {
      labelMenuFloating = false;
      menu.classList.remove("label-menu-floating");
      menu.hidden = true;
      syncLabelMenuState();
      return;
    }
    renderLabelGrid();
    menu.hidden = false;
    if (!labelMenuFloating) applyLabelFloatRect();
    syncLabelMenuState();
  }

  /** 一次性绑定：标签选择、×关闭、grip 拖出、顶栏拖动、8 向缩放 */
  function bindLabelFloating() {
    const menu = $("labelMenu");
    const grip = $("labelMenuGrip");
    const head = $("labelMenuHead");
    const closeBtn = $("labelMenuClose");
    if (!menu || !grip || !head || !closeBtn) return;

    // 标签选择：下拉态选中即关；浮动态保持打开，可连续切换（含 Shift/Ctrl）
    menu.addEventListener("click", (e) => {
      const item = e.target.closest("[data-label]");
      if (!item) return;
      selectLabelAndDraw(Number(item.getAttribute("data-label")));
      renderLabelGrid();
      if (!labelMenuFloating) setLabelMenuOpen(false);
      e.stopPropagation();
    });

    // × 是浮动态唯一关闭入口
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setLabelMenuOpen(false);
    });

    // grip：位移 >4px 才切浮动态，位置跟随鼠标
    grip.addEventListener("pointerdown", (e) => {
      if (labelMenuFloating || !labelMenuOpen) return;
      e.preventDefault();
      e.stopPropagation();
      const sx = e.clientX;
      const sy = e.clientY;
      const origin = menu.getBoundingClientRect();
      let floating = false;
      const move = (ev) => {
        const dx = ev.clientX - sx;
        const dy = ev.clientY - sy;
        if (!floating) {
          if (Math.hypot(dx, dy) <= LABEL_DRAG_THRESHOLD) return;
          floating = true;
          labelMenuFloating = true;
          menu.classList.add("label-menu-floating");
          syncLabelMenuState();
        }
        clampLabelFloatRect(
          Object.assign(labelFloatRect, {
            x: origin.left + dx,
            y: origin.top + dy,
          }),
        );
        applyLabelFloatRect();
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });

    // 顶栏拖动（排除 ×）
    head.addEventListener("pointerdown", (e) => {
      if (!labelMenuFloating || e.target.closest(".label-menu-close")) return;
      e.preventDefault();
      const sx = e.clientX;
      const sy = e.clientY;
      const start = Object.assign({}, labelFloatRect);
      const move = (ev) => {
        clampLabelFloatRect(
          Object.assign(labelFloatRect, {
            x: start.x + ev.clientX - sx,
            y: start.y + ev.clientY - sy,
          }),
        );
        applyLabelFloatRect();
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });

    // 8 向缩放
    menu.querySelectorAll("[data-resize]").forEach((handle) => {
      handle.addEventListener("pointerdown", (e) => {
        if (!labelMenuFloating) return;
        e.preventDefault();
        e.stopPropagation();
        const dir = handle.getAttribute("data-resize");
        const sx = e.clientX;
        const sy = e.clientY;
        const start = Object.assign({}, labelFloatRect);
        const move = (ev) => {
          const dx = ev.clientX - sx;
          const dy = ev.clientY - sy;
          const next = Object.assign({}, start);
          if (dir.includes("e")) next.w = start.w + dx;
          if (dir.includes("s")) next.h = start.h + dy;
          if (dir.includes("w")) {
            next.x = start.x + dx;
            next.w = start.w - dx;
          }
          if (dir.includes("n")) {
            next.y = start.y + dy;
            next.h = start.h - dy;
          }
          clampLabelFloatRect(next);
          Object.assign(labelFloatRect, next);
          applyLabelFloatRect();
        };
        const up = () => {
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
      });
    });

    // 视口变化：把浮动看板拉回可见区域
    window.addEventListener("resize", () => {
      if (!labelMenuFloating) return;
      clampLabelFloatRect(labelFloatRect);
      applyLabelFloatRect();
    });
  }

  // ===================== UI wiring =====================
  function bindUI() {
    // 标签看板：下拉态 + 可拖出浮动
    bindLabelFloating();
    $("btnLabelMenu").onclick = () => {
      if (labelMenuFloating) return;
      setLabelMenuOpen(!labelMenuOpen);
    };
    document.addEventListener("click", (e) => {
      // 浮动态只允许 × 关闭；下拉态保留点外部关闭
      if (
        labelMenuOpen &&
        !labelMenuFloating &&
        !e.target.closest(".label-dropdown") &&
        !e.target.closest("#labelMenu")
      ) {
        setLabelMenuOpen(false);
      }
    });

    $("btnToolMenu").onclick = () => {
      showSettingsPanel = !showSettingsPanel;
      $("settingsPanel").hidden = !showSettingsPanel;
    };
    $("btnCloseSettings").onclick = () => {
      showSettingsPanel = false;
      $("settingsPanel").hidden = true;
    };
    // 标签列表：侧边中轴箭头收起/展开
    // 布局：左列（主视图+三视图）宽度固定；右列覆盖显示，收起不挤压主视图
    function applyPanelCollapsed() {
      const ws = $("workspace");
      const label = $("panelToggleLabel");
      if (ws) {
        ws.classList.toggle("insp-open", showAnnotationList);
        ws.classList.toggle("insp-collapsed", !showAnnotationList);
        // 三视图 bar 的 padding 跟随面板，主 canvas 宽度不变
        ws.classList.toggle("panel-open", showAnnotationList);
      }
      if (label) label.textContent = showAnnotationList ? "〉" : "〈";
      // 主画布不改尺寸；仅子视图 bar 因 padding 需刷新 renderer
      requestAnimationFrame(() => {
        Object.keys(subViews).forEach((k) => {
          const sv = subViews[k];
          if (!sv || !sv.container || !sv.renderer) return;
          const cw = sv.container.clientWidth || 1;
          const ch = sv.container.clientHeight || 1;
          sv.renderer.setSize(cw, ch);
          const aspect = cw / ch;
          sv.camera.left = (-SUB_VIEW_FRUSTUM * aspect) / 2;
          sv.camera.right = (SUB_VIEW_FRUSTUM * aspect) / 2;
          sv.camera.top = SUB_VIEW_FRUSTUM / 2;
          sv.camera.bottom = -SUB_VIEW_FRUSTUM / 2;
          sv.camera.updateProjectionMatrix();
        });
        if (selectedAnnotationId != null) {
          centerSubViewsOnAnnotation(selectedAnnotationId, { keepZoom: true });
        }
      });
    }
    if ($("btnPanelToggle")) {
      $("btnPanelToggle").onclick = () => {
        showAnnotationList = !showAnnotationList;
        applyPanelCollapsed();
      };
    }
    applyPanelCollapsed();

    // 三视图高度拖拽（上边沿手柄）
    (function bindSubViewsResize() {
      const handle = $("subviewsResize");
      const bar = $("subViewsBar");
      if (!handle || !bar) return;
      const MIN_H = 120;
      const MAX_H = 480;
      let dragging = false;
      let startY = 0;
      let startH = 0;

      function applyH(h) {
        const nh = Math.max(MIN_H, Math.min(MAX_H, Math.round(h)));
        bar.style.height = nh + "px";
        bar.style.minHeight = nh + "px";
        // 三视图为覆盖层：主画布高度不变，无需 resize 主相机
        // 仅刷新子视图尺寸
        Object.keys(subViews).forEach((k) => {
          const sv = subViews[k];
          if (!sv || !sv.container || !sv.renderer) return;
          const cw = sv.container.clientWidth || 1;
          const ch = sv.container.clientHeight || 1;
          sv.renderer.setSize(cw, ch, false);
          const aspect = cw / ch;
          sv.camera.left = (-SUB_VIEW_FRUSTUM * aspect) / 2;
          sv.camera.right = (SUB_VIEW_FRUSTUM * aspect) / 2;
          sv.camera.top = SUB_VIEW_FRUSTUM / 2;
          sv.camera.bottom = -SUB_VIEW_FRUSTUM / 2;
          sv.camera.updateProjectionMatrix();
        });
        if (selectedAnnotationId != null) {
          centerSubViewsOnAnnotation(selectedAnnotationId, { keepZoom: true });
        }
      }

      handle.addEventListener("pointerdown", (e) => {
        if (bar.hidden) return;
        e.preventDefault();
        dragging = true;
        startY = e.clientY;
        startH = bar.clientHeight || 260;
        handle.classList.add("active");
        handle.setPointerCapture && handle.setPointerCapture(e.pointerId);
        document.body.style.cursor = "ns-resize";
        document.body.style.userSelect = "none";
      });
      handle.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        // 向下拖变矮，向上拖变高
        applyH(startH - (e.clientY - startY));
      });
      handle.addEventListener("pointerup", () => {
        dragging = false;
        handle.classList.remove("active");
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      });
      handle.addEventListener("pointercancel", () => {
        dragging = false;
        handle.classList.remove("active");
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      });
    })();
    $("btnHelp").onclick = () => {
      showShortcuts = !showShortcuts;
      $("shortcutsPanel").hidden = !showShortcuts;
    };
    if ($("btnGuide")) $("btnGuide").onclick = openGuideModal;
    if ($("btnCheck")) $("btnCheck").onclick = openCheckModal;
    if ($("btnStats")) $("btnStats").onclick = openStatsModal;
    if ($("modalClose")) $("modalClose").onclick = closeModal;
    if ($("modalOverlay")) {
      $("modalOverlay").addEventListener("click", (e) => {
        if (e.target === $("modalOverlay")) closeModal();
      });
    }
    if ($("annotatorInput")) {
      $("annotatorInput").value = annotator;
      $("annotatorInput").addEventListener("change", (e) => {
        annotator = (e.target.value || "").trim();
        scheduleSave();
      });
      $("annotatorInput").addEventListener("input", (e) => {
        annotator = (e.target.value || "").trim();
        scheduleSave();
      });
    }
    if ($("btnFlag")) $("btnFlag").onclick = toggleFlagFrame;
    if ($("btnSkip")) $("btnSkip").onclick = toggleSkipFrame;

    if ($("btnBack")) $("btnBack").onclick = () => toast("本地模式：无上级路由");
    if ($("btnUndo")) $("btnUndo").onclick = undo;
    if ($("btnRedo")) $("btnRedo").onclick = redo;
    updateUndoButtons();

    // 帧备注
    if ($("noteInput")) {
      $("noteInput").addEventListener("input", (e) => {
        const m = currentFrameMeta();
        if (!m) return;
        m.note = e.target.value;
        scheduleSave();
      });
    }
    if ($("btnResetFrame")) $("btnResetFrame").onclick = resetCurrentFrame;
    if ($("btnCopyJson"))
      $("btnCopyJson").onclick = () => {
        copyText(buildJSONL(), "已复制 JSONL 到剪贴板");
      };
    if ($("btnDownloadReport")) $("btnDownloadReport").onclick = downloadReport;

    $("btnSelect").onclick = () => setTool("select");
    $("btnCuboid").onclick = () => {
      if (!selectedLabelId) selectLabelAndDraw(labels[0].id);
      else setTool("cuboid");
    };
    // 模板别名：检视栏内按钮
    if ($("btnFill2")) $("btnFill2").onclick = interpolateTrack;
    if ($("btnCopy2")) $("btnCopy2").onclick = copyToCurrentFrame;
    if ($("btnDelete2")) $("btnDelete2").onclick = deleteSelected;
    if ($("btnShortcuts")) {
      $("btnShortcuts").onclick = () => {
        showShortcuts = !showShortcuts;
        $("shortcutsPanel").hidden = !showShortcuts;
      };
    }
    $("btnMeasure").onclick = () =>
      setTool(tool === "measure" ? "select" : "measure");
    $("btnDelete").onclick = deleteSelected;
    $("btnFill").onclick = interpolateTrack;
    $("btnCopy").onclick = copyToCurrentFrame;
    if ($("btnToggleKf")) $("btnToggleKf").onclick = toggleKeyframe; // 面板已移除，保留兼容
    $("btnPlay").onclick = togglePlay;
    $("btnPrev").onclick = prevFrame;
    $("btnNext").onclick = nextFrame;
    $("btnExport").onclick = exportJSON;
    $("btnRange").onclick = () => {
      $("rangeOverlay").hidden = false;
    };
    $("btnCloseRange").onclick = () => {
      $("rangeOverlay").hidden = true;
    };

    $("trackList").addEventListener("click", (e) => {
      const el = e.target.closest("[data-t]");
      if (!el) return;
      selectTrack(Number(el.getAttribute("data-t")));
    });
    $("annList").addEventListener("click", (e) => {
      const del = e.target.closest("[data-del]");
      if (del) {
        e.stopPropagation();
        deleteAnnotationById(Number(del.getAttribute("data-del")));
        return;
      }
      const focus = e.target.closest("[data-focus]");
      if (focus) {
        e.stopPropagation();
        const ann = getAnn(Number(focus.getAttribute("data-focus")));
        if (ann && ann.group) {
          controls.target.copy(ann.group.position);
          camera.position.set(
            ann.group.position.x + 8,
            ann.group.position.y - 10,
            ann.group.position.z + 6,
          );
          if (camera.isOrthographicCamera)
            placeOrthoCameraOutside(ann.group.position);
          controls.update();
          selectAnnotation(ann.id);
        }
        return;
      }
      const t = e.target.closest("[data-t]");
      if (t) {
        e.stopPropagation();
        selectTrack(Number(t.getAttribute("data-t")));
        return;
      }
      const el = e.target.closest("[data-id]");
      if (el) selectAnnotation(Number(el.getAttribute("data-id")));
    });

    $("ctxBody").addEventListener("click", (e) => {
      // 属性选项：改当前右键指向的框，并保持菜单打开 + 刷新 active 状态
      const attrBtn = e.target.closest("[data-attr-cat]");
      if (attrBtn) {
        setAttrValue(
          contextMenu.annotationId,
          attrBtn.getAttribute("data-attr-cat"),
          attrBtn.getAttribute("data-attr-opt"),
        );
        if (contextMenu.visible) renderContextMenu();
        return;
      }
      const labelEl = e.target.closest("[data-label]");
      if (labelEl) {
        changeAnnotationLabel(
          contextMenu.annotationId,
          Number(labelEl.getAttribute("data-label")),
        );
      }
    });

    // 左键点任意处关闭右键菜单（含主视图、右栏、工具栏）
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!contextMenu.visible) return;
        if (e.target.closest && e.target.closest("#contextMenu")) return;
        closeContextMenu();
      },
      true,
    );

    // settings
    function bindSwitch(id, get, set) {
      const el = $(id);
      el.classList.toggle("on", get());
      el.onclick = () => {
        set(!get());
        el.classList.toggle("on", get());
        saveSettings();
      };
    }
    bindSwitch(
      "swGrid",
      () => gridVisible,
      (v) => {
        gridVisible = v;
        if (gridHelper) gridHelper.visible = v;
      },
    );
    bindSwitch(
      "swAxes",
      () => axesVisible,
      (v) => {
        axesVisible = v;
        if (axesHelper) axesHelper.visible = v;
      },
    );
    bindSwitch(
      "swBoxLabels",
      () => boxLabelsVisible,
      (v) => setAllBoxLabelsVisible(v),
    );
    bindSwitch(
      "swRotationOrigin",
      () => rotationOriginVisible,
      (v) => {
        rotationOriginVisible = v;
        syncRotationOrigin();
      },
    );
    bindSwitch(
      "swColorH",
      () => colorByHeight,
      (v) => {
        colorByHeight = v;
        $("setPointColor").disabled = v;
        $("rowPointColor").classList.toggle("disabled", v);
        updateColors();
      },
    );
    $("setPointColor").value = pointColor;
    $("setPointColor").disabled = colorByHeight;
    $("rowPointColor").classList.toggle("disabled", colorByHeight);
    $("setPointColor").oninput = onPointColorChange;
    $("setPointSize").value = String(pointSize);
    $("setPointSize").oninput = (e) => {
      pointSize = Number(e.target.value);
      updatePointSize();
    };
    $("setCameraPreset").value = cameraPreset;
    $("setCameraPreset").onchange = (e) => applyCameraPreset(e.target.value);
    $("setDrawDepth").value = String(drawDepth);
    $("setDrawDepth").onchange = (e) => {
      const v = Number(e.target.value);
      if (isFinite(v) && v > 0) {
        drawDepth = v;
        saveSettings();
      }
    };

    // 三视图显示 + 键盘微调步长
    const swSub = $("swSubViews");
    if (swSub) {
      swSub.classList.toggle("on", subViewsVisible);
      swSub.onclick = () => {
        subViewsVisible = !subViewsVisible;
        applySubViewsVisible();
      };
    }
    if ($("setRotateStep")) {
      $("setRotateStep").value = String(rotateStepDeg);
      $("setRotateStep").onchange = (e) => {
        const v = Number(e.target.value);
        if (isFinite(v) && v > 0.1) {
          rotateStepDeg = v;
          saveSettings();
        }
      };
    }
    if ($("setMoveStep")) {
      $("setMoveStep").value = String(moveStepM);
      $("setMoveStep").onchange = (e) => {
        const v = Number(e.target.value);
        if (isFinite(v) && v > 0) {
          moveStepM = v;
          saveSettings();
        }
      };
    }

    // settings drag
    let draggingSettings = false,
      dragOX = 0,
      dragOY = 0;
    $("settingsHeader").addEventListener("mousedown", (e) => {
      if (e.target.closest("button")) return;
      draggingSettings = true;
      const panel = $("settingsPanel");
      dragOX = e.clientX - panel.offsetLeft;
      dragOY = e.clientY - panel.offsetTop;
      e.preventDefault();
    });
    window.addEventListener("mousemove", (e) => {
      if (!draggingSettings) return;
      const panel = $("settingsPanel");
      panel.style.left = e.clientX - dragOX + "px";
      panel.style.top = e.clientY - dragOY + "px";
    });
    window.addEventListener("mouseup", () => {
      draggingSettings = false;
    });

    // range sliders
    function bindRange(key, minEl, maxEl, valEl) {
      const sync = () => {
        let a = Number($(minEl).value),
          b = Number($(maxEl).value);
        if (a > b) {
          const t = a;
          a = b;
          b = t;
        }
        subViewClipRanges[key].min = a;
        subViewClipRanges[key].max = b;
        $(valEl).textContent = a + "m ~ " + b + "m";
        updateSubViewClipping(key);
      };
      $(minEl).oninput = sync;
      $(maxEl).oninput = sync;
    }
    bindRange("top", "rangeTopMin", "rangeTopMax", "rangeTopVal");
    bindRange("front", "rangeFrontMin", "rangeFrontMax", "rangeFrontVal");
    bindRange("side", "rangeSideMin", "rangeSideMax", "rangeSideVal");

    $("fileInput").addEventListener("change", () =>
      loadFiles($("fileInput").files),
    );
    $("importInput").addEventListener("change", () => {
      const f = $("importInput").files && $("importInput").files[0];
      if (f) importJSON(f);
      $("importInput").value = "";
    });

    // main canvas events
    renderer.domElement.addEventListener("pointerdown", onMouseDown);
    renderer.domElement.addEventListener("dblclick", onMainDblClick);
    window.addEventListener("pointermove", (e) => {
      // 1) 子视图拖拽中：优先交给发起手势的视图
      if (subDrag && subViews[subDrag.key]) {
        hoverSubViewKey = subDrag.key;
        onSubViewPointerMove(e);
        return;
      }
      // 2) 主视图绘制等
      onMouseMove(e);
      // 3) 悬停子视图 → 光标 + 记录 hover key（键盘微调用）
      hoverSubViewKey = null;
      if (subViewsVisible) {
        for (const key of ["top", "front", "side"]) {
          const sv = subViews[key];
          if (!sv || !sv.container) continue;
          const r = sv.container.getBoundingClientRect();
          if (
            e.clientX >= r.left &&
            e.clientX <= r.right &&
            e.clientY >= r.top &&
            e.clientY <= r.bottom
          ) {
            hoverSubViewKey = key;
            updateSubViewHover(e, key);
            return;
          }
        }
      }
    });
    window.addEventListener("pointerup", onMouseUp);
    window.addEventListener("pointerup", onSubViewPointerUp);
    renderer.domElement.addEventListener("contextmenu", (e) =>
      e.preventDefault(),
    );
    // 左键点主视图：关闭右键菜单（pointerdown capture 已全局处理，此处兼容旧 click）
    document.addEventListener("click", (e) => {
      if (!contextMenu.visible) return;
      if (e.target.closest && e.target.closest("#contextMenu")) return;
      closeContextMenu();
    });

    // keyboard
    window.addEventListener("keydown", (e) => {
      if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
      const k = e.key;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && (k === "s" || k === "S")) {
        e.preventDefault();
        saveNow(false);
        toast("已保存到本机");
        return;
      }
      if (mod && !e.altKey && (k === "z" || k === "Z")) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && !e.altKey && (k === "y" || k === "Y")) {
        e.preventDefault();
        redo();
        return;
      }

      // 悬停在三视图 + 已选中框：Q/E 旋转、WASD 平移（优先于全局 Q/E/S）
      if (trySubViewKeyAdjust(k)) {
        e.preventDefault();
        return;
      }

      // Ctrl+Z/Y 已在前面作为撤销/重做拦截，单独 z/x 才用于切帧
      if (k === "q" || k === "Q" || k === "z" || k === "Z") prevFrame();
      else if (k === "e" || k === "E" || k === "x" || k === "X") nextFrame();
      else if (k === " ") {
        e.preventDefault();
        // 空格在绘制 / 选择两模式间切换（原播放功能改由工具栏按钮触发）
        setTool(tool === "cuboid" ? "select" : "cuboid");
      } else if (k === "v" || k === "V") setTool("select");
      else if (k === "m" || k === "M")
        setTool(tool === "measure" ? "select" : "measure");
      else if (k === "s" || k === "S") {
        showSettingsPanel = !showSettingsPanel;
        $("settingsPanel").hidden = !showSettingsPanel;
      } else if (k === "h" || k === "H") {
        showShortcuts = !showShortcuts;
        $("shortcutsPanel").hidden = !showShortcuts;
      } else if (k === "Delete" || k === "Backspace") deleteSelected();
      else if (k === "j" || k === "J") cycleFacing();
      else if (k === "k" || k === "K") toggleKeyframe();
      else if (k === "t" || k === "T") interpolateTrack();
      else if (k === "c" || k === "C") copyToCurrentFrame();
      else if (k === "f" || k === "F") fitView();
      else if (k === "-" || k === "_") {
        pointSize = Math.max(
          POINT_SIZE_MIN,
          +(pointSize - POINT_SIZE_STEP).toFixed(2),
        );
        updatePointSize();
        toast("点大小 " + pointSize.toFixed(2), 1200);
      } else if (k === "=" || k === "+") {
        pointSize = Math.min(
          POINT_SIZE_MAX,
          +(pointSize + POINT_SIZE_STEP).toFixed(2),
        );
        updatePointSize();
        toast("点大小 " + pointSize.toFixed(2), 1200);
      } else if (k === "Escape") {
        if (drawPreview) {
          annotationGroup.remove(drawPreview);
          drawPreview.geometry.dispose();
          drawPreview.material.dispose();
          drawPreview = null;
        }
        drawStartPoint = null;
        drawLockPlane = null;
        controls.enabled = true;
        closeContextMenu();
        clearMeasureVisual();
        setTool("select");
        selectAnnotation(null);
        showShortcuts = false;
        $("shortcutsPanel").hidden = true;
      } else {
        const label = labels.find((l) => l.hotkey === k);
        if (label) selectLabelAndDraw(label.id);
      }
    });
  }

  // ===================== loop =====================
  /**
   * 三视图渲染：主视图选中框后出现的平移 gizmo（TransformControls）只属于主视图，
   * 三视图里不应显示。
   *
   * ⚠ 不能通过改图层来隐藏：TransformControls 内部用 `new THREE.Raycaster()` 做拾取，
   * 而 Raycaster 默认只测试 layer 0；把手柄挪到别的图层会让射线打不中，
   * 导致 gizmo 看得见却拖不动。
   * 因此这里采用「渲染三视图期间临时隐藏 gizmo 子树、渲染后立即恢复」的方式，
   * 不改图层、不动场景图，主视图的拾取与拖动完全不受影响。
   */
  function renderSubViews() {
    if (!subViewsVisible) return;
    const tc = transformControls;
    const gz = tc && tc._gizmo;
    const pl = tc && tc._plane;
    const prevGz = gz ? gz.visible : null;
    const prevPl = pl ? pl.visible : null;
    if (gz) gz.visible = false;
    if (pl) pl.visible = false;

    // 三视图只显示「当前选中」的那一个框：同帧其它框的线框投影会糊在点云上，
    // 既看不清选中框的点云，也容易误判边界。同样用临时隐藏 + 渲染后恢复，
    // 不改 layer、不动场景图，主视图照旧渲染所有框。
    const hidden = [];
    const hide = (obj) => {
      if (!obj || !obj.visible) return;
      hidden.push(obj);
      obj.visible = false;
    };
    const selAnn = subViewShownAnn();
    const selGroup = selAnn ? selAnn.group : null;
    for (const ann of annotations) {
      if (ann.frame_index !== currentFrameIndex) continue;
      if (ann.group === selGroup) continue;
      hide(ann.group);
      hide(ann.handleFrame);
    }

    // 三视图不渲染框的半透明填充面（蒙版）：临时隐藏，渲染后立即恢复。
    // 与 gizmo 同理不改 layer——fillMesh 仍在 layer 0，主视图拾取/渲染不受影响。
    // 三视图只剩线框 + 荧光点，框内点云上色清晰可见。
    const fills = [];
    const collectFills = (root) => {
      if (!root) return;
      root.traverse((c) => {
        if (c.userData && c.userData.isFillMesh) fills.push(c);
      });
    };
    collectFills(annotationGroup);
    if (ghostBox && ghostBox.group) collectFills(ghostBox.group);
    const prevFill = fills.map((m) => m.visible);
    fills.forEach((m) => (m.visible = false));

    Object.keys(subViews).forEach((k) => {
      const sv = subViews[k];
      if (sv && sv.renderer) sv.renderer.render(scene, sv.camera);
    });

    fills.forEach((m, i) => (m.visible = prevFill[i]));
    hidden.forEach((o) => (o.visible = true));
    if (gz && prevGz !== null) gz.visible = prevGz;
    if (pl && prevPl !== null) pl.visible = prevPl;
  }

  function animate() {
    requestAnimationFrame(animate);
    controls.update();
    syncBoxLabels();
    syncRotationOrigin();
    // 主相机：坐标轴1 / gizmo2 / 朝向箭头4 / 框标签5 / 旋转中心靶心6；不用旋转手柄层3
    camera.layers.enable(1);
    camera.layers.enable(2);
    camera.layers.enable(ORIENT_LAYER);
    camera.layers.enable(LABEL_LAYER);
    camera.layers.enable(ORIGIN_LAYER);
    camera.layers.disable(HANDLE_LAYER);
    renderer.render(scene, camera);
    // 三视图：仅在显示时渲染（渲染期间 gizmo 不入场景）
    renderSubViews();
  }

  // ===================== boot =====================
  function init() {
    loadSettings();
    initScene();
    bindUI();
    if (selectedLabelId == null) selectedLabelId = DEFAULT_LABELS[0].id;
    // 先定下标签再刷新按钮，避免初始停在"请选择"而类别格已高亮
    updateLabelButton();
    setTool("select");
    applyCameraPreset(cameraPreset);
    applySubViewsVisible();
    refreshUI();
    animate();
    // 自动加载内置点云 → 恢复本地存储的标注 → 计时 → 欢迎
    loadBuiltinFrames().then((ok) => {
      if (ok) {
        loadState();
        updateTimerText();
        startFrameTimer();
        updateUndoButtons();
        refreshUI();
        maybeShowWelcome();
      } else {
        toast("请打开 .pcd / .ply，或确认 frames_data.js 已就绪", 3200);
      }
    });
    // 对照模板：切页/关闭时强制落盘；Ctrl+S 立即保存
    window.addEventListener("beforeunload", () => {
      if (saveDirty) saveNow(true);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && saveDirty) saveNow(true);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else init();
})();
