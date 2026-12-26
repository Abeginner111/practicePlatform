/**
 * 3D 点云分割 · 点云渲染平台
 * 由 Annotate3D 移植版裁剪而来：保留 PCD/PLY 解析、点云渲染、多帧浏览、
 * 三视图与相机/着色设置，已移除全部 3D 框绘制与标注管理。
 */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const SUB_VIEW_FRUSTUM = 60;
  const POINT_SIZE_MIN = 0.01;
  const POINT_SIZE_MAX = 0.3;
  const POINT_SIZE_STEP = 0.01;
  const SETTINGS_KEY = "annotate3d_local_settings";
  /** 默认相机视角：正交（旧版为透视，见 loadSettings 内的一次性迁移） */
  const DEFAULT_CAMERA_PRESET = "orthographic";
  /** 一次性迁移标记：把旧版持久化的「透视」默认升级为「正交」 */
  const CAM_DEFAULT_MIGRATED_KEY = "annotate3d_cam_default_ortho_v1";
  const CAMERA_PRESET_LABEL = {
    perspective: "透视",
    orthographic: "正交",
    top: "顶视",
    front: "前视",
    side: "侧视",
  };

  /**
   * 语义分割标签表（3D 点云分割项目）
   * id 用作导出时的类别索引，颜色用于面板标识
   */
  /** 大分类：同类标签归在同一大类下 */
  const LABEL_GROUPS = [
    { id: "dynamic", name: "动态目标" },
    { id: "road", name: "道路" },
    { id: "static", name: "静态环境" },
    { id: "other", name: "其他" },
  ];

  /**
   * 语义分割标签表
   * group 指向 LABEL_GROUPS，用于按大类分组显示
   * id 可直接用作导出时的类别索引
   */
  const DEFAULT_LABELS = [
    { id: 1, name: "汽车", color: "#60a5fa", group: "dynamic" },
    { id: 2, name: "行人", color: "#f472b6", group: "dynamic" },
    { id: 3, name: "地面", color: "#78716c", group: "road" },
    { id: 4, name: "机动车道", color: "#94a3b8", group: "road" },
    { id: 5, name: "路沿", color: "#fbbf24", group: "road" },
    { id: 6, name: "植被/树木", color: "#4ade80", group: "static" },
    { id: 7, name: "杆状物", color: "#a78bfa", group: "static" },
    { id: 8, name: "固定结构", color: "#22d3ee", group: "static" },
    { id: 9, name: "静态障碍", color: "#fb923c", group: "static" },
    { id: 10, name: "噪点", color: "#ef4444", group: "other" },
    {
      id: 11,
      name: "忽略",
      color: "#9ca3af",
      group: "other",
      ignored: true,
    },
  ];

  /** 忽略标签：该类分割不计入有效标注点数，导出时带 ignored 标记 */
  const IGNORE_LABEL_ID = 11;
  /** 标注范围（ROI）默认：前后左右各 50m，红色平面正方形 */
  const ROI_DEFAULT = { half: 50, height: 0, color: 0xff3030 };
  /** 旋转中心靶心专用图层：仅主相机 enable，三个子视图相机保持默认 layer0 */
  const ORIGIN_LAYER = 6;
  /** 靶心屏幕高度占视口的比例（不随缩放 / 相机类型变化） */
  const ORIGIN_SCREEN_H = 0.04;

  // ===================== state =====================
  let loading = false;
  let tool = "select";
  let pointSize = 0.06;
  let colorByHeight = true;
  /** 当前选中的语义标签 id（null = 未选） */
  let selectedLabelId = null;
  /**
   * 多边形分割状态
   *  draft   当前正在绘制的多边形顶点（屏幕坐标 {x,y}）
   *  mask    已确认的选区（屏幕多边形），null 表示未进入隔离
   *  iso     隔离中显示的点下标（Uint32Array）
   *  brush   增/删点笔刷半径（像素）
   */
  let polyDraft = [];
  let polyMask = null;
  /**
   * 隔离编辑的点集。结构：{ [帧索引]: Uint32Array(原始全量下标) }
   * 单帧时只有一项；叠帧时每个参与帧各自一项。
   * null 表示不在隔离状态。
   */
  let polyIso = null;
  let polyBrush = 24;
  let polyShift = false;
  /** 隔离模式编辑历史（用于撤销） */
  let polyHistory = [];
  /** 上一次左键点击（用于自行判定双击） */
  let polyLastClick = null;
  /**
   * 铅笔式自由圈选：按住左键拖动时连续采样轨迹，松手只保留线段路径，
   * 不自动闭合；所有状态统一由「双击」完成绘制。
   * 与「单击落点 + 双击闭合」共用 polyDraft，按位移区分两种手势。
   */
  const FREEHAND_START_DIST = 8; // 位移超过该值才判定为拖动绘制
  const FREEHAND_SAMPLE_DIST = 5; // 轨迹采样最小间距（像素）
  const FREEHAND_MAX_TRAIL = 1000; // 拖动过程中的轨迹点上限
  const FREEHAND_MAX_POINTS = 160; // 闭合后保留的顶点上限
  const FREEHAND_SIMPLIFY_TOL = 1.4; // RDP 简化容差（像素）
  let freehand = null; // { pointerId, start, baseLen, trail, active, last, dblCandidate }
  let polyOverlayRaf = 0;

  /**
   * 是否「正在绘制多边形」——滚轮缩放禁用的唯一依据。
   * 只有多边形工具下已经开始画才算：已落点 / 描边轨迹保留在草稿里，
   * 或左键正按下描边（freehand 存在）。
   * 刚切到绘制模式尚未落点、以及双击完成绘制后草稿已清空，都不算，
   * 这两种情况滚轮照常缩放视角。
   */
  function drawingNow() {
    return tool === "polygon" && (polyDraft.length > 0 || !!freehand);
  }

  /** 隔离模式下的按下位置（用于区分点击与拖动旋转） */
  let isoPress = null;
  /**
   * 隔离编辑模式：
   *   add  增点 —— 显示全部点云：本分割灰色、已分割灰色、未分割白色
   *   del  删点 —— 只显示本分割点云，可删除
   * Shift 切换两种模式（按一次切一次，不是按住）。
   */
  let isoModeAdd = true;
  /** 已分割点（所有分割记录的并集）的查找表，避免逐次遍历 */
  let segPointSet = new Set();
  /** 语义标签下拉菜单是否展开 */
  let labelMenuOpen = false;
  /**
   * 标签选择列表是否被「拖出来」变成浮动面板。
   * 浮动态下：原「请选择标签」按钮禁用、点菜单外部不再自动关闭、
   * setLabelMenuOpen() 不再按按钮位置重定位，只有面板右上角 × 能关闭。
   */
  let labelMenuFloating = false;
  /** 浮动面板的会话内位置/尺寸记忆（刷新重置） */
  let labelFloatRect = null;
  /** 当前拖拽/缩放会话（null = 空闲） */
  let labelDrag = null;
  const LABEL_FLOAT_MIN = { w: 260, h: 180 };

  /** 当前分割点集的 Set 形式（便于增删） */
  /** 覆盖模式：允许把已分割点归入当前标签 */
  let overwriteMode = false;
  /** 上一次覆盖从其他分割抢走的点数（仅用于提示） */
  let lastStolenCount = 0;

  /** Alt 是否按住（隔离视图下 Alt+左键 = 旋转） */
  let altDown = false;
  /** 双击已分割点云的点击记录（用于自行判定双击） */
  let segLastClick = null;
  /** 上一次拖动是否发生过位移（避免拖动视图时误触发单击） */
  /** 浏览模式下的按下位置（用于区分单击与拖动） */
  let segPress = null;
  /**
   * 分割记录表：每次框选确认后生成一条
   *   { id, labelId, labelName, color, frameIndex, pointCount, indices }
   * indices 存原始点下标，用于上色与导出
   */
  let segmentList = [];
  let segSeq = 0;
  /** 全局撤回栈：保存「变更前」的分割状态快照 */
  const UNDO_LIMIT = 20;
  let undoStack = [];
  /** 合并功能的多选状态：分割记录 id / 语义标签类别 id */
  let selectedSegIds = new Set();
  let selectedLabelIds = new Set();
  /**
   * 合并范围：false = 按标签类别分别合并（默认，每个类别各生成一条新记录，
   * 结果保留自己的类别）；true = 跨类别把所有参与记录融合成一条
   * （结果归入当前语义标签，仅显式勾选时使用）
   */
  let mergeCrossLabel = false;
  /**
   * 未分割点提示：unsegHint 控制信息面板里的点数/占比提示；
   * unsegHighlight 控制是否把未分割点染成琥珀色（默认关闭，不改变既有视图观感）
   */
  let unsegHint = true;
  let unsegHighlight = false;
  let unsegColorCache = null;
  function unsegColor() {
    if (!unsegColorCache) unsegColorCache = new THREE.Color("#f59e0b");
    return unsegColorCache;
  }
  /** 当前隔离中右键菜单的按下位置（用于区分右键拖动平移与右键单击） */
  let ctxRightDown = null;
  /** 当前正在编辑的分割记录 id（隔离中增删点会归到它） */
  let activeSegmentId = null;
  let pointColor = "#ffffff";
  let gridVisible = true;
  let axesVisible = true;
  /** 标注范围红线框：前后左右各 roiHalf 米（50x50x50x50），高度>0 时拉伸成立体框 */
  let roiVisible = true;
  let roiHalf = ROI_DEFAULT.half;
  let roiHeight = ROI_DEFAULT.height;
  /** scene 中的 ROI 线框 Group（不属于 pointCloudGroup，切帧/换数据源不会被清掉） */
  let roiGroup = null;
  /** 旋转中心靶心：显隐状态（持久化）与 scene 中的 Sprite 引用 */
  let rotationOriginVisible = true;
  let rotationOriginSprite = null;
  let cameraPreset = DEFAULT_CAMERA_PRESET;
  /** 三视图显示开关 */
  let subViewsVisible = true;
  /** 当前鼠标悬停的子视图 key（top/front/side），无则 null */
  let hoverSubViewKey = null;
  /** 叠帧：是否开启多帧重叠渲染 */
  let overlapEnabled = false;
  /** 叠帧选中的帧号集合（索引） */
  let overlapSelection = new Set();
  /** 参与叠帧的帧以「选中帧」为基准做相对位移可视化（0 = 不做，单位米） */
  let overlapJitter = 0;
  /** 欢迎只弹一次 */
  const LS_WELCOME = "annotate3d_welcome_v1";
  let showSettingsPanel = false;
  let showShortcuts = false;
  let showRangePanel = false;
  /** 右栏（检视栏）展开状态 */
  let showAnnotationList = true;
  let playing = false;
  let playTimer = 0;
  let localTaskBase = 1000;

  /** frames: [{ name, task_id, index, positions, object }] */
  let frames = [];
  /** 内置数据的计划总帧数：按帧懒加载时由 manifest 先给出，用于显示 1/8 这类总数 */
  let framesTotal = 0;
  /** 装载批次号：换数据源时递增，让上一次的后台预加载自行退出 */
  let framesLoadToken = 0;
  let currentFrameIndex = 0;

  let scene,
    camera,
    perspectiveCamera,
    orthographicCamera,
    renderer,
    controls;
  let pointCloudGroup;
  let raycaster, mouse;
  let subRaycaster, subMouse;
  let gridHelper, axesHelper;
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
          cameraPreset,
          subViewsVisible,
          selectedLabelId,
          roiVisible,
          roiHalf,
          roiHeight,
          rotationOriginVisible,
          mergeCrossLabel,
          unsegHint,
          unsegHighlight,
          verifyOpts,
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
      // 一次性迁移：旧版默认视角是「透视」并被持久化。升级后首次加载忽略
      // 旧的持久化视角，让新默认「正交」生效；之后用户主动选择的视角照常恢复。
      let camDefaultMigrated = false;
      try {
        camDefaultMigrated = localStorage.getItem(CAM_DEFAULT_MIGRATED_KEY) === "1";
      } catch (e) {
        /* ignore */
      }
      if (camDefaultMigrated) {
        if (d.cameraPreset) cameraPreset = d.cameraPreset;
      } else {
        try {
          localStorage.setItem(CAM_DEFAULT_MIGRATED_KEY, "1");
        } catch (e) {
          /* ignore */
        }
      }
      if (d.subViewsVisible != null) subViewsVisible = !!d.subViewsVisible;
      if (d.selectedLabelId != null && getLabel(d.selectedLabelId))
        selectedLabelId = d.selectedLabelId;
      if (d.roiVisible != null) roiVisible = !!d.roiVisible;
      if (d.rotationOriginVisible != null)
        rotationOriginVisible = !!d.rotationOriginVisible;
      if (Number.isFinite(d.roiHalf))
        roiHalf = Math.min(500, Math.max(1, d.roiHalf));
      if (Number.isFinite(d.roiHeight))
        roiHeight = Math.min(200, Math.max(0, d.roiHeight));
      if (d.mergeCrossLabel != null) mergeCrossLabel = !!d.mergeCrossLabel;
      if (d.unsegHint != null) unsegHint = !!d.unsegHint;
      if (d.unsegHighlight != null) unsegHighlight = !!d.unsegHighlight;
      if (d.verifyOpts && typeof d.verifyOpts === "object")
        verifyOpts = Object.assign({}, VERIFY_DEFAULTS, d.verifyOpts);
    } catch (e) {
      /* ignore */
    }
  }

  // ===================== 欢迎 =====================
  function openWelcomeModal() {
    const body =
      '<div class="guide-note info"><span>本页为 <b>3D 点云查看 / 分割</b> 工作台：无 2D 图像，仅点云渲染。</span></div>' +
      '<div class="rule-block"><h5>STEP 1 · 加载点云</h5><p>打开时自动加载内置 ' +
      frames.length +
      " 帧（" +
      (frames[0] ? frames[0].name : "-") +
      " 起，共 " +
      frames.reduce((n, f) => n + (f.positions ? f.positions.length / 3 : 0), 0).toLocaleString() +
      " 点）；也可用工具栏「打开点云」选择本地 .pcd / .ply / .bin 替换序列。</p></div>" +
      '<div class="rule-block"><h5>STEP 2 · 浏览</h5><p>左键旋转、右键平移、滚轮缩放；底部帧条或 Q/E、Z/X 切帧，空格在绘制 / 选择模式间切换，播放请用帧条 ▶ 按钮。</p></div>' +
      '<div class="rule-block"><h5>STEP 3 · 显示设置</h5><p>工具菜单可调点大小、高度着色、纯色、网格与坐标轴、相机预设、点云范围。</p></div>';
    openModal({
      title: "欢迎使用 3D 点云平台",
      body,
      foot: '<button type="button" class="btn primary" data-modal-act="close">开始使用</button>',
      actions: { close: closeModal },
    });
  }

  function maybeShowWelcome() {
    let seenW = null;
    try {
      seenW = localStorage.getItem(LS_WELCOME);
    } catch (e) {
      /* ignore */
    }
    if (seenW) return;
    try {
      localStorage.setItem(LS_WELCOME, "1");
    } catch (e) {
      /* ignore */
    }
    openWelcomeModal();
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

  function frameHasContent(name) {
    const m = frameMeta[name];
    if (m && (m.flagged || m.skipped || m.note || m.activeMs)) return true;
    const fi = frames.findIndex((f) => f.name === name);
    if (fi >= 0 && segmentList.some((s) => s.frameIndex === fi)) return true;
    return false;
  }

  /** 数据源指纹：换点云后旧存档里的点下标会失效，用它判断标注能否恢复 */
  function frameSourceSignature() {
    return {
      names: frames.map((f) => f.name),
      counts: frames.map((f) => (f.positions ? f.positions.length / 3 : 0)),
    };
  }

  /** 序列化：帧备注 + 分割记录，附带数据源指纹 */
  function serializeState() {
    const out = {
      v: 4,
      annotator: annotator,
      frames: {},
      source: frameSourceSignature(),
      // 分割记录持久化：只存存在帧上、带点下标
      segSeq: segSeq,
      segments: segmentList.map((s) => ({
        id: s.id,
        labelId: s.labelId,
        labelName: s.labelName,
        groupName: s.groupName,
        color: s.color,
        frameIndex: s.frameIndex,
        frameCount: s.frameCount,
        pointCount: s.pointCount,
        framePoints: s.framePoints,
      })),
      savedAt: Date.now(),
    };
    frames.forEach((f) => {
      if (!frameHasContent(f.name)) return;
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

  /** 恢复本地状态：仅备注/存疑/跳过/计时（忽略历史版本里的标注） */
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
    if (!data || typeof data !== "object") return false;
    hydrating = true;
    try {
      annotator = typeof data.annotator === "string" ? data.annotator : "";
      if ($("annotatorInput")) $("annotatorInput").value = annotator;
      frameMeta = {};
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
      });
      // 数据源指纹：换点云后旧存档的点下标会错位，必须整批作废
      const sig = data.source;
      const cur = frameSourceSignature();
      // 完全一致，或存档帧是当前数据的前缀（追加导入了新帧）：
      // 追加不会改变已有帧的下标，旧分割记录仍然有效，不该被整批作废。
      const validSig =
        !!sig &&
        Array.isArray(sig.names) &&
        Array.isArray(sig.counts) &&
        sig.names.length > 0 &&
        sig.names.length === sig.counts.length &&
        sig.names.length <= cur.names.length;
      const sameSource =
        validSig &&
        sig.names.every(
          (nm, i) => nm === cur.names[i] && sig.counts[i] === cur.counts[i],
        );
      const staleSegs =
        !sameSource && Array.isArray(data.segments) && data.segments.length;
      // 恢复分割记录（仅当数据源未变更；支持新「多帧」格式与旧单帧格式）
      segmentList = [];
      resetUndo(); // 存档恢复后从干净的历史开始
      const segs = sameSource && Array.isArray(data.segments) ? data.segments : [];
      segs.forEach((s) => {
        if (!s) return;
        let fp = null;
        if (s.framePoints && typeof s.framePoints === "object") {
          fp = {};
          Object.keys(s.framePoints).forEach((k) => {
            const fi = Number(k);
            const arr = s.framePoints[k];
            if (fi < 0 || fi >= frames.length || !Array.isArray(arr)) return;
            if (arr.length) fp[fi] = arr;
          });
        } else if (Array.isArray(s.indices) && typeof s.frameIndex === "number") {
          // 兼容 v3 旧格式
          if (s.frameIndex >= 0 && s.frameIndex < frames.length && s.indices.length)
            fp = { [s.frameIndex]: s.indices };
        }
        if (!fp) return;
        const ids = Object.keys(fp)
          .map(Number)
          .sort((a, b) => a - b);
        if (!ids.length) return;
        let total = 0;
        ids.forEach((fi) => (total += fp[fi].length));
        segmentList.push({
          id: s.id,
          labelId: s.labelId != null ? s.labelId : null,
          labelName: s.labelName || "未分类",
          groupName: s.groupName || "未分类",
          color: s.color || "#5eead4",
          framePoints: fp,
          frameCount: ids.length,
          pointCount: total,
          frameIndex: ids[0],
        });
      });
      segSeq =
        sameSource && typeof data.segSeq === "number" && data.segSeq > 0
          ? data.segSeq
          : segmentList.reduce((mx, s) => Math.max(mx, s.id || 0), 0);
      if (staleSegs)
        toast(
          "点云数据源已变更，已跳过 " + staleSegs + " 条旧标注记录（避免点下标错乱）",
          4200,
        );
      // 按恢复的记录重绘当前帧颜色
      rebuildSegPointSet();
      repaintAllVisibleFrames();
      renderSegmentList();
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
    m.skipped = !m.skipped;
    scheduleSave();
    updateTimerText();
    toast(m.skipped ? "已标记本帧跳过" : "已恢复本帧", m.skipped ? 0 : 1600);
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
      noted = 0;
    frames.forEach((f) => {
      const m = frameMeta[f.name] || {
        flagged: false,
        skipped: false,
        note: "",
        activeMs: 0,
      };
      if (m.flagged) flagged++;
      if (m.skipped) skipped++;
      if (m.note) noted++;
      totalMs += m.activeMs || 0;
    });
    const avgMs = total ? Math.round(totalMs / Math.max(1, total)) : 0;
    return {
      total,
      flagged,
      skipped,
      noted,
      totalMs,
      avgMs,
    };
  }

  function openHelpModal() {
    const rows = [
      ["左键拖动", "普通视图旋转"],
      ["右键拖动", "平移视角"],
      ["滚轮", "缩放（仅绘制过程中禁用）"],
      ["Alt+左键", "隔离视图下旋转（默认左键为框选）"],
      ["Shift", "隔离视图下切换为删点"],
      ["P", "切换多边形工具"],
      ["按住左键拖动", "绘制模式下铅笔描边，松手保留轨迹，双击完成绘制"],
      ["Q / E 或 Z / X", "上一帧 / 下一帧"],
      ["Space", "绘制模式 ↔ 选择模式"],
      ["Ctrl / ⌘ + Z", "撤回上一步"],
      ["帧条 ▶ 按钮", "播放 / 暂停（空格已不再播放）"],
      ["M", "两点测距"],
      ["F", "适应视图"],
      ["S", "工具菜单"],
      ["H / ?", "本帮助"],
      ["Esc", "清除测量 / 取消工具"],
      ["− / =", "点大小"],
      ["Alt+点击帧号", "把该帧加入/移出叠帧"],
      ["右键帧号", "把该帧加入/移出叠帧"],
    ];
    const body =
      '<p class="guide-lead">本页为 3D 点云查看 / 分割工作台：加载 PCD / PLY / BIN 点云并渲染，支持多帧浏览、<b>叠帧重叠渲染</b>、高度着色与三视图。</p>' +
      '<div class="guide-note info"><span>点大小、着色方式、相机预设与点云范围可在「工具菜单」(S) 中调整，设置自动保存在本机。</span></div>' +
      '<div class="rule-block"><h5>叠帧渲染</h5><ul>' +
      "<li>点帧条左侧的<b>「叠帧」按钮</b>弹出面板，填<b>起始帧 - 结束帧</b>后点「确认」即可把该区间所有帧重叠渲染（回车同样生效）。</li>" +
      "<li>帧号从 1 开始，与帧条一致；反向输入自动交换，超界自动裁剪。</li>" +
      "<li>帧号色块可单独点击增删某帧；帧条 Alt+点击 / 右键 亦可。</li>" +
      "<li>叠帧统一按<b>高度着色</b>；当前帧以实色渲染，其他帧半透明，便于区分。</li>" +
      "</ul></div>" +
      '<div class="rule-block"><h5>分割结果</h5><ul>' +
      "<li>多边形工具<b>两种画法并存</b>：依次单击落点，或按住左键像铅笔一样自由描边；<b>松手只保留线段路径，所有状态统一由「双击」完成绘制并生效</b>。位移小于 8px 仍算单击。</li>" +
      "<li>描边轨迹自动抽稀简化（顶点上限 160）后保留为<b>开放线段</b>，视图上不会预先把首尾连起来；只有双击才封口生效。叠帧、隔离编辑的增/删点、覆盖模式与 Ctrl+Z 撤回同样适用，Esc 可放弃。</li>" +
      "<li>仅在<b>正在绘制多边形</b>时（已落点 / 描边中 / 草稿保留未闭合）<b>禁用鼠标滚轮缩放</b>，主视图与三视图都不漂移；刚切到绘制模式还没落点、双击完成绘制或 Esc 清空草稿后，滚轮照常缩放。</li>" +
      "<li>框选确认后生成分割记录：<b>ID / 标签 / 大分类 / 点数</b>，并按标签颜色上色。</li>" +
      "<li>退出隔离后上色保留；右侧「分割记录」列出本帧全部分割。</li>" +
      "<li>浏览模式下<b>双击已分割的点云</b>，或点击记录条目，可重新进入该分割的隔离编辑。</li>" +
      "</ul></div>" +
      '<div class="rule-block"><h5>标注范围 / 忽略标签</h5><ul>' +
      "<li>红色范围框以自车原点为中心，<b>前后左右各 50m</b>（X/Y ±50m，总边长 100m），边中点标出距离。</li>" +
      "<li>工具菜单可开关范围框、修改距离与高度（高度大于 0 时变立体范围盒），「取景」把视角对准整个范围。</li>" +
      "<li><b>忽略</b>标签用于标记不参与质检的点云：仍会导出并保留上色，但带 ignored 标记、不计入有效点数。</li>" +
      "</ul></div>" +
      '<div class="rule-block"><h5>合并标签 / 分割记录</h5><ul>' +
      "<li>默认<b>按标签类别分别合并</b>：每个类别内部把 #1 #2 #3 融合成该类别的一条新 #ID，其它类别不受影响，也不会被改成当前绘制标签。</li>" +
      "<li>「合并可见」只合并未隐藏的分割：隐藏的行与隐藏类别都不参与；某类别只剩 1 条可合并记录时保持不变。</li>" +
      "<li>单击行选中一条，<b>Shift+单击</b>可多选；点分组标题整组选中；语义标签下拉里 Shift+单击可多选类别，然后点「合并选中」。</li>" +
      "<li>也可<b>直接在主视图多选</b>：浏览模式下 <b>Shift/Ctrl/⌘+单击</b>已分割点云，逐个加入/移出多选（被选分割会显示示廓框、列表行同步高亮），随后点「合并选中」即可，效果与列表多选相同；普通单击空白处退出多选。</li>" +
      "<li>「合并全部」忽略显示/隐藏状态，仍然按类别分别执行合并。</li>" +
      "<li>需要把参与记录跨类别合成一条时，勾选右栏「跨类别融合」；此时结果归入当前语义标签，原类别信息会丢失。</li>" +
      "<li><b>单帧模式</b>合并只作用于当前帧：新记录仅含当前帧的点，跨帧原记录只剥离当前帧的点、其它帧保持原样（ID 不变）。<b>叠帧模式</b>才跨帧合并：新 ID 在各帧各自有点、原记录整条删除。结果强制可见并立即落盘。</li>" +
      "</ul></div>" +
      '<div class="rule-block"><h5>未分割提示 / 右键改类别</h5><ul>' +
      "<li>右上角「点云信息」里的<b>未分割</b>一行显示当前帧尚未归入任何分割的点数与占比，切帧、增删分割、合并后实时刷新；可在工具菜单关闭。</li>" +
      "<li>工具菜单「<b>高亮未分割点</b>」把未分割点染成琥珀色，已分割点仍保持标签色；开启时会覆盖高度着色/纯色。</li>" +
      "<li><b>右键单击已分割的点云</b>弹出类别菜单，选择新标签即可改掉整条分割记录的类别（点集不变，叠帧下跨帧整体生效）；右键拖动仍是平移视图，Esc 或点击别处关闭菜单。</li>" +
      "<li>范围框、网格、坐标轴都是背景参考层，水平旋转视角时不会遮挡点云。</li>" +
      "</ul></div>" +
      '<div class="rule-block"><h5>模糊校验（顶栏「校验」）</h5><ul>' +
      "<li>内置了标准答案（<code>ground_truth.js</code>，按需加载），也可在面板里上传任意导出 JSON 作为标准答案或待校验答案，离线批改两份文件也支持。</li>" +
      "<li><b>标准答案必须与当前点云同批</b>：默认内置点云是完整 8 帧按原点 ±50m（100×100m）裁剪的版本，内置答案对应裁前的完整 08–15.pcd，两者不同批，要校验请上传同批答案，或用 build_ground_truth.cjs 重新生成。帧名对不上时报告会明确警告。</li>" +
      "<li><b>正确率达到 90% 即通过</b>（通过线与口径可调：逐点准确率 / 综合分 / mIoU）；报告顶部直接给出「✓ 通过 / ✕ 未通过」与差距。</li>" +
      "<li>主分是<b>逐点类别比对</b>：混淆矩阵、逐类 IoU / 精确率 / 召回率、mIoU、准确率、覆盖率；辅助诊断是实例级 IoU 贪心匹配（命中 / 漏标 / 多标 / 类别不符）。</li>" +
      "<li><b>记录 #ID 完全不参与评分</b>：配对只看点集空间重合度，#ID 仅用于列表定位；重编号、拆分、合并、条数不同都不影响结果。</li>" +
      "<li>模糊项：实例 IoU 阈值、边界容差半径（附近存在同类 GT 点即豁免）、「忽略」类豁免、大类内混标容错、最小实例点数。</li>" +
      "<li>校验后<b>错误点直接标在点云视图</b>：红=类别错标、橙=漏标、紫=多标、灰=忽略区误标，放大加亮显示；右上角图例可一键定位、查看报告，工具菜单「校验差异标记」可随时开关。</li>" +
      "<li>报告可导出 JSON（含通过判定、逐类指标、混淆、实例明细、逐帧错误分布）。</li>" +
      "</ul></div>" +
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
      foot: '<button type="button" class="btn primary" data-modal-act="close">关闭</button>',
      actions: { close: closeModal },
    });
  }

  /** 点云统计：纯渲染版只统计帧与点数信息 */
  function openStatsModal() {
    const total = frames.length;
    const m = total ? computeBatchStats() : null;
    const cur = frames[currentFrameIndex];
    const pts = cur && cur.positions ? cur.positions.length / 3 : 0;
    let ignoredSegs = 0;
    let ignoredPts = 0;
    segmentList.forEach((s) => {
      if (!isIgnoredSegment(s)) return;
      ignoredSegs++;
      ignoredPts += s.pointCount || 0;
    });
    const body =
      '<div class="grid-2">' +
      '<div class="rule-block"><h5>当前帧</h5><ul>' +
      "<li>帧：" + esc(cur ? cur.name : "未加载") + "</li>" +
      "<li>点数：" + pts.toLocaleString() + "</li>" +
      "</ul></div>" +
      '<div class="rule-block"><h5>序列</h5><ul>' +
      "<li>总帧数：" + total + "</li>" +
      "<li>累计浏览：" + fmtMs(m ? m.totalMs : 0) + "</li>" +
      "<li>存疑帧：" + (m ? m.flagged : 0) + " · 跳过帧：" + (m ? m.skipped : 0) + "</li>" +
      "<li>有备注帧：" + (m ? m.noted : 0) + "</li>" +
      "<li>忽略分割：" + ignoredSegs + " 条 · " +
      ignoredPts.toLocaleString() + " 点（不计入有效标注）</li>" +
      "</ul></div>" +
      "</div>";
    openModal({
      title: "点云统计",
      body,
      foot: '<button type="button" class="btn primary" data-modal-act="close">关闭</button>',
      actions: { close: closeModal },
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
    }
    if ($("swSubViews"))
      $("swSubViews").classList.toggle("on", subViewsVisible);
    saveSettings();
  }

  // ===================== 标注范围（ROI）红线框 =====================
  /** 释放 ROI 线框及其材质/贴图 */
  function disposeRoiFrame() {
    if (!roiGroup) return;
    if (roiGroup.parent) roiGroup.parent.remove(roiGroup);
    roiGroup.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (!o.material) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m) => {
        if (m.map) m.map.dispose();
        m.dispose();
      });
    });
    roiGroup = null;
  }

  // ===================== 旋转中心靶心 =====================
  /**
   * 靶心纹理：四段十字（中心留空）+ 中心圆环 + 白点。
   * 先铺一层黑色粗描边再叠青绿细线，任意点云底色下都有轮廓，不会糊进背景。
   */
  function makeRotationOriginTexture() {
    const S = 128;
    const cv = document.createElement("canvas");
    cv.width = cv.height = S;
    const ctx = cv.getContext("2d");
    const c = S / 2;
    const gap = 12;
    const arm = 44;
    const ring = 14;
    const arms = [
      [c - gap - arm, c, c - gap, c],
      [c + gap, c, c + gap + arm, c],
      [c, c - gap - arm, c, c - gap],
      [c, c + gap, c, c + gap + arm],
    ];
    const stroke = (color, width) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineCap = "round";
      ctx.beginPath();
      arms.forEach((a) => {
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(a[2], a[3]);
      });
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(c, c, ring, 0, Math.PI * 2);
      ctx.stroke();
    };
    stroke("rgba(0,0,0,0.92)", 8);
    stroke("#5eead4", 3.2);
    const dot = (color, r) => {
      ctx.beginPath();
      ctx.arc(c, c, r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    };
    dot("rgba(0,0,0,0.92)", 4.4);
    dot("#ffffff", 2.4);
    return new THREE.CanvasTexture(cv);
  }

  /** 创建靶心 Sprite：layer6 隔离 + 不写深度 + 最高 renderOrder */
  function createRotationOriginMarker() {
    if (!scene) return null;
    if (rotationOriginSprite) return rotationOriginSprite;
    const sp = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: makeRotationOriginTexture(),
        transparent: true,
        depthTest: false,
        depthWrite: false,
        sizeAttenuation: false,
        opacity: 0.8,
      }),
    );
    sp.layers.set(ORIGIN_LAYER);
    // 靶心恒在屏幕正中且不参与深度，视锥剔除没有意义，关掉避免包围球误判
    sp.frustumCulled = false;
    sp.renderOrder = 1100;
    sp.visible = rotationOriginVisible;
    scene.add(sp);
    rotationOriginSprite = sp;
    return sp;
  }

  /**
   * 反算让靶心屏幕高度恒为视口 ORIGIN_SCREEN_H 的世界 scale。
   * sizeAttenuation:false 时 sprite shader 对透视相机会执行 scale *= -mvPosition.z，
   * 随后投影又被 -z 除掉，净结果与正交一致：NDC 高度 = scale * proj[5]。
   * 因此两类相机、任意 fov / zoom / aspect 都能用同一条公式。
   */
  function originWorldScale() {
    if (!camera || !camera.projectionMatrix) return 1;
    const p5 = camera.projectionMatrix.elements[5];
    if (!isFinite(p5) || Math.abs(p5) < 1e-9) return 1;
    return (2 * ORIGIN_SCREEN_H) / Math.abs(p5);
  }

  /**
   * 每帧把靶心贴到 OrbitControls 的旋转中心，并同步显隐与屏幕尺寸。
   * OrbitControls 恒 lookAt(target)，所以靶心屏幕投影永远在正中；
   * 旋转不改 target 时它不动，右键平移改了 target 它就跟着走。
   */
  function syncRotationOrigin() {
    const sp = rotationOriginSprite || createRotationOriginMarker();
    if (!sp) return;
    sp.visible = rotationOriginVisible;
    if (!sp.visible) return;
    if (controls && controls.target) sp.position.copy(controls.target);
    const s = originWorldScale();
    sp.scale.set(s, s, 1);
  }

  /** 边中点距离文字（Sprite 始终面向相机，主视图 / 三视图都可读） */
  function makeRoiLabel(text, x, y, z) {
    const cv = document.createElement("canvas");
    cv.width = 256;
    cv.height = 72;
    const ctx = cv.getContext("2d");
    ctx.font = "bold 38px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#ff5555";
    ctx.fillText(text, cv.width / 2, cv.height / 2);
    const tex = new THREE.CanvasTexture(cv);
    const sp = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        opacity: 0.9,
      }),
    );
    sp.position.set(x, y, z);
    const s = Math.max(2, Math.min(12, roiHalf * 0.12));
    sp.scale.set(s * 2.3, s * 0.65, 1);
    sp.renderOrder = 1000;
    return sp;
  }

  /**
   * 重建 ROI 线框：以原点为中心、X/Y 各 ±roiHalf 米的红色正方形（z≈0）。
   * roiHeight > 0 时额外绘制顶面与四根立柱，形成 3D 范围盒。
   */
  function buildRoiFrame() {
    if (!scene) return;
    disposeRoiFrame();
    const h = roiHalf;
    const top = roiHeight;
    const z0 = 0.05; // 略高于网格，避免 z-fighting
    const corners = [
      [-h, -h],
      [h, -h],
      [h, h],
      [-h, h],
    ];
    const v = [];
    const seg = (a, b) => v.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    /** 水平边只画 1px 线段（LineBasicMaterial 线宽恒为 1 设备像素），不再叠粗条带 */
    const ring = (z) => {
      for (let i = 0; i < 4; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % 4];
        seg([a[0], a[1], z], [b[0], b[1], z]);
      }
    };
    ring(z0);
    if (top > 0) {
      ring(top);
      corners.forEach((c) => seg([c[0], c[1], z0], [c[0], c[1], top]));
    }
    // 四角 L 形角标
    const mark = Math.max(0.5, Math.min(4, h * 0.06));
    corners.forEach((c) => {
      const sx = c[0] < 0 ? 1 : -1;
      const sy = c[1] < 0 ? 1 : -1;
      seg([c[0], c[1], z0], [c[0] + sx * mark, c[1], z0]);
      seg([c[0], c[1], z0], [c[0], c[1] + sy * mark, z0]);
    });
    // 原点十字（自车中心）
    const cross = Math.max(0.8, h * 0.03);
    seg([-cross, 0, z0], [cross, 0, z0]);
    seg([0, -cross, z0], [0, cross, z0]);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(v, 3));
    // 范围框属于「背景参考层」：不写深度、不参与深度测试、先于点云绘制。
    // 这样低视角水平旋转时红色边条不会横贯画面盖住点云，
    // 同时在没有点云的空白区域依然完整清晰可见。
    const ROI_ORDER = -10;
    const lines = new THREE.LineSegments(
      geo,
      new THREE.LineBasicMaterial({
        color: ROI_DEFAULT.color,
        depthTest: false,
        depthWrite: false,
        transparent: false,
      }),
    );
    lines.renderOrder = ROI_ORDER;
    lines.frustumCulled = false;

    const g = new THREE.Group();
    g.name = "roiFrame";
    g.add(lines);
    const lz = Math.max(0.6, top * 0.35);
    g.add(makeRoiLabel("+" + h + "m", h, 0, lz));
    g.add(makeRoiLabel("-" + h + "m", -h, 0, lz));
    g.add(makeRoiLabel("+" + h + "m", 0, h, lz));
    g.add(makeRoiLabel("-" + h + "m", 0, -h, lz));
    g.visible = roiVisible;
    scene.add(g);
    roiGroup = g;
  }

  function setRoiVisible(v) {
    roiVisible = !!v;
    if (roiGroup) roiGroup.visible = roiVisible;
    else if (roiVisible) buildRoiFrame();
    saveSettings();
  }

  /** 尺寸变更：钳制范围后重建几何 */
  function setRoiSize(half, height) {
    const nh = Number(half);
    const nz = Number(height);
    if (!Number.isFinite(nh) || nh < 1) return false;
    roiHalf = Math.min(500, Math.round(nh));
    roiHeight = Number.isFinite(nz) ? Math.min(200, Math.max(0, nz)) : 0;
    buildRoiFrame();
    saveSettings();
    return true;
  }

  /**
   * 把正交相机放到点云包围盒之外。
   * 正交投影的 x/y 与相机距离无关，所以拉远不会改变看到的画面大小，
   * 但能让整个点云落在近平面前方：既不会被切掉，深度前后关系也不会颠倒。
   * 距离按当前可见点云的实际包围盒计算，换数据源 / 导入更大点云同样适用。
   */
  function placeOrthoCameraOutside(target, dir) {
    const d = (dir && dir.lengthSq() > 0.0001
      ? dir.clone()
      : new THREE.Vector3(30, -40, 25)).normalize();
    let radius = 60;
    try {
      if (pointCloudGroup) {
        const box = new THREE.Box3();
        pointCloudGroup.traverse((o) => {
          if (!o.isPoints || !o.visible || !o.geometry) return;
          const g = o.geometry;
          if (!g.boundingBox) g.computeBoundingBox();
          if (g.boundingBox) {
            o.updateWorldMatrix(true, false);
            box.union(g.boundingBox.clone().applyMatrix4(o.matrixWorld));
          }
        });
        if (!box.isEmpty()) {
          const c = box.getCenter(new THREE.Vector3());
          const s = box.getSize(new THREE.Vector3());
          radius = c.distanceTo(target) + 0.5 * s.length();
        }
      }
    } catch (e) {
      /* 点云尚未就绪，用默认半径 */
    }
    const dist = Math.max(200, Math.min(3000, radius * 1.3 + 40));
    camera.position.copy(target).addScaledVector(d, dist);
    camera.up.set(0, 0, 1);
    camera.lookAt(target);
    camera.updateProjectionMatrix();
    return dist;
  }

  /** 把视角对准整个标注范围（正交相机用 zoom，透视相机复用 focusOnBox） */
  function focusRoi() {
    if (!roiVisible) {
      toast("标注范围框已隐藏，请先开启", 1800);
      return;
    }
    // 三个正交子视图同步缩放到能装下 ±roiHalf，否则 ±50m 的边框会落在视野外
    Object.keys(subViews).forEach((k) => {
      const cam = subViews[k] && subViews[k].camera;
      if (!cam) return;
      const fw = cam.right - cam.left;
      const fh = cam.top - cam.bottom;
      cam.zoom = Math.min(fw, fh) / (2 * roiHalf * 1.12);
      cam.updateProjectionMatrix();
    });
    if (camera && camera.isOrthographicCamera) {
      const fw = camera.right - camera.left;
      const fh = camera.top - camera.bottom;
      camera.zoom = Math.min(fw, fh) / (2 * roiHalf * 1.15);
      const oldDir = camera.position.clone().sub(controls.target);
      controls.target.set(0, 0, 0);
      // 取景会改 target，必须同步把相机拉回包围盒外，否则会重新落进点云内部
      placeOrthoCameraOutside(controls.target, oldDir);
      controls.update();
      return;
    }
    focusOnBox(
      new THREE.Box3(
        new THREE.Vector3(-roiHalf, -roiHalf, 0),
        new THREE.Vector3(roiHalf, roiHalf, Math.max(roiHeight, 1)),
      ),
      1.15,
    );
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

    // 正交投影下相机经常落在点云包围盒内部（旋转 / 取景 / 换帧之后）。
    // 若 near = 0.1，近平面会像一把刀把相机后方的点云整片裁掉，形成随视角
    // 移动的笔直「空气墙」；旋转时切面跟着转，看起来就是点云时隐时现。
    // 正交相机的 near 允许为负（透视相机不行）：把近平面退到相机后方，
    // 整个点云都能参与投影。配合 placeOrthoCameraOutside() 把相机放到包围盒
    // 外，正常情况下深度顺序仍然正确，负 near 只作为兜底。
    const ORTHO_NEAR = -500;
    const ORTHO_FAR = 3000;
    const frustumSize = 60;
    orthographicCamera = new THREE.OrthographicCamera(
      (-frustumSize * w) / h / 2,
      (frustumSize * w) / h / 2,
      frustumSize / 2,
      -frustumSize / 2,
      ORTHO_NEAR,
      ORTHO_FAR,
    );
    orthographicCamera.position.set(0, -30, 15);
    orthographicCamera.up.set(0, 0, 1);
    // 初始主相机跟随默认视角（init() 随后会用 applyCameraPreset 再校准一次）
    camera =
      DEFAULT_CAMERA_PRESET === "orthographic"
        ? orthographicCamera
        : perspectiveCamera;

    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.setSize(w, h);
    container.insertBefore(renderer.domElement, container.firstChild);

    controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.1;
    controls.rotateSpeed = 0.8;

    scene.add(new THREE.AmbientLight(0xffffff, 0.75));
    const dirLight = new THREE.DirectionalLight(0xffffff, 0.7);
    dirLight.position.set(20, -20, 30);
    scene.add(dirLight);

    gridHelper = new THREE.GridHelper(100, 50, 0x444466, 0x333355);
    gridHelper.rotation.x = Math.PI / 2;
    gridHelper.visible = gridVisible;
    // 网格同样是参考层：不写深度且先画，点云始终能盖住它，
    // 避免低视角水平旋转时密集网格线看起来像「挡住」了点云
    gridHelper.material.depthWrite = false;
    gridHelper.material.depthTest = false;
    gridHelper.renderOrder = -9;
    scene.add(gridHelper);

    axesHelper = new THREE.AxesHelper(3);
    axesHelper.layers.set(1);
    axesHelper.visible = axesVisible;
    axesHelper.material.depthWrite = false;
    axesHelper.material.depthTest = false;
    axesHelper.renderOrder = -9;
    scene.add(axesHelper);

    pointCloudGroup = new THREE.Group();
    scene.add(pointCloudGroup);

    // 旋转中心靶心：挂在 scene 上，切帧 / 换数据源都不受影响
    createRotationOriginMarker();

    // 标注范围红线框挂在 scene 上：切帧 / 换数据源都不会被清掉
    buildRoiFrame();

    raycaster = new THREE.Raycaster();
    mouse = new THREE.Vector2();
    subRaycaster = new THREE.Raycaster();
    subMouse = new THREE.Vector2();

    initSubViews();
    // 启动「绘制中视图旋转自动取消」探测
    lastCamState = captureCamState();
    requestAnimationFrame(tickViewProbe);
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
  }

  /** 原版滚轮：向上放大 factor 1.1，向下 0.9，zoom∈[0.02,200] */
  function onSubViewWheel(e, key) {
    e.preventDefault();
    // 绘制过程中三视图同样不响应滚轮缩放；未开始绘制时照常缩放
    if (drawingNow()) return;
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
      // 正交下距离不影响画面大小，放到包围盒外可避免近平面切掉半个点云
      placeOrthoCameraOutside(t, new THREE.Vector3(30, -40, 25));
      camera.zoom = 1;
      camera.updateProjectionMatrix();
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
    controls.object = camera;
    controls.update();
    // 切换相机后重置基线，避免误判为「用户旋转」
    lastCamState = captureCamState();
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

  /** 内容嗅探：内置帧名可能是 .bin，但内容是 PCD binary（带文本头） */
  function hasPCDHeader(arrayBuffer) {
    const len = Math.min(128, arrayBuffer.byteLength);
    const u = new Uint8Array(arrayBuffer, 0, len);
    let s = "";
    for (let i = 0; i < len; i++) s += String.fromCharCode(u[i]);
    return /FIELDS\s|VERSION\s+0\./.test(s);
  }

  /**
   * 解析 nuScenes / Tage 导出的 LIDAR_TOP .bin：
   * 每点 20 字节 = 5 x float32 小端 (x, y, z, channel, timestamp)，只取 xyz。
   * 兼容每点 16 字节 (x, y, z, intensity) 的常见格式作为兜底。
   */
  function parseBIN(arrayBuffer) {
    const dv = new DataView(arrayBuffer);
    const total = arrayBuffer.byteLength;
    let stride = 20;
    if (total % 20 !== 0 && total % 16 === 0) stride = 16;
    const n = Math.min(Math.floor(total / stride), 400000);
    if (!n) throw new Error("BIN 数据为空或字节数不合法");
    const positions = new Float32Array(n * 3);
    let used = 0;
    for (let i = 0; i < n; i++) {
      const o = i * stride;
      const x = dv.getFloat32(o, true);
      const y = dv.getFloat32(o + 4, true);
      const z = dv.getFloat32(o + 8, true);
      if (!isFinite(x) || !isFinite(y) || !isFinite(z)) continue;
      positions[used * 3] = x;
      positions[used * 3 + 1] = y;
      positions[used * 3 + 2] = z;
      used++;
    }
    if (!used) throw new Error("BIN 中没有有效坐标");
    return positions.subarray(0, used * 3);
  }

  // ===================== point cloud =====================
  function paintCloudColors(positions, colors) {
    const n = positions.length / 3;
    if (colorByHeight && !unsegHighlight) {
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
      // 高亮开启时先给全量点铺琥珀色，随后的分割染色会覆盖已分割点为标签色，
      // 留下的琥珀色即为「未分割点云」；逐帧天然正确，无需下标映射
      const c = unsegHighlight ? unsegColor() : new THREE.Color(pointColor);
      for (let i = 0; i < n; i++) {
        colors[i * 3] = c.r;
        colors[i * 3 + 1] = c.g;
        colors[i * 3 + 2] = c.b;
      }
    }
  }

  function updatePointSize() {
    frames.forEach((f) => {
      if (f.object) f.object.material.size = pointSize;
    });
    if (verifyDiffOverlay)
      verifyDiffOverlay.material.size = Math.max(pointSize * 2.6, 0.16);
    if ($("setPointSize")) $("setPointSize").value = String(pointSize);
    if ($("chipPsize"))
      $("chipPsize").textContent = "点 " + pointSize.toFixed(2);
    saveSettings();
  }

  // ===================== 叠帧（多帧重叠渲染） =====================
  /** 当前生效的叠帧帧列表（升序）；未开启时返回空数组 */
  function activeOverlapFrames() {
    if (!overlapEnabled) return [];
    return Array.from(overlapSelection)
      .filter((i) => i >= 0 && i < frames.length)
      .sort((a, b) => a - b);
  }

  /** 是否由叠帧接管渲染 */
  function overlapActive() {
    return overlapEnabled && overlapSelection.size > 0;
  }

  /**
   * 应用叠帧可见性与配色：
   *  - 未开启叠帧：只显示当前帧
   *  - 开启叠帧：显示选中帧 + 当前帧（若当前帧未选中也显示，避免"看不到自己"）
   */
  function applyOverlapView() {
    // 兜底：叠帧未生效时只显示当前帧（否则 selection 为空会把所有帧都隐藏）
    if (!overlapActive()) {
      frames.forEach((f, i) => {
        if (!f.object) return;
        f.object.visible = i === currentFrameIndex;
        const mat = f.object.material;
        mat.transparent = false;
        mat.opacity = 1.0;
        mat.depthWrite = true;
      });
      return;
    }
    const list = activeOverlapFrames();
    const show = new Set(list);
    if (frames.length) show.add(currentFrameIndex);

    frames.forEach((f, i) => {
      if (!f.object) return;
      f.object.visible = show.has(i);
      // 当前帧实色渲染，其他帧半透明且不写深度，叠加时才不会互相遮挡
      const mat = f.object.material;
      mat.transparent = true;
      mat.opacity = i === currentFrameIndex ? 1.0 : 0.82;
      mat.depthWrite = i === currentFrameIndex;
    });

    // 注意：这里不能重置颜色。
    // 旧版本在此调用 paintCloudColors 把所有帧洗成默认高度色，
    // 会抹掉分割染色（叠帧视图里分割点变回普通点）。
    // 染色统一由 repaintAllVisibleFrames 负责。
  }

  /** 重置颜色回默认（单帧模式） */
  function restoreDefaultColors() {
    frames.forEach((f) => {
      if (!f.object) return;
      const attr = f.object.geometry.getAttribute("color");
      if (!attr) return;
      paintCloudColors(f.positions, attr.array);
      attr.needsUpdate = true;
      const mat = f.object.material;
      mat.transparent = false;
      mat.opacity = 1.0;
      mat.depthWrite = true;
    });
  }

  /** 叠帧浮层面板的开合 */
  function setOverlapPanelOpen(open) {
    const panel = $("overlapPanel");
    if (!panel) return;
    panel.hidden = !open;
    if (open) {
      // 打开时回填当前选中区间，方便直接改
      syncOverlapUI(activeOverlapFrames(), 0);
      const s = $("ovStart");
      if (s) setTimeout(() => s.focus(), 30);
    }
  }

  /**
   * 读取「起始帧 - 结束帧」输入框并应用叠帧。
   * 帧号是 1 基（与帧条 UI 一致），自动裁剪到有效范围，反向输入自动交换。
   */
  function applyOverlapRange() {
    if (!frames.length) {
      toast("请先加载点云");
      return;
    }
    const sEl = $("ovStart");
    const eEl = $("ovEnd");
    let a = sEl ? parseInt(sEl.value, 10) : NaN;
    let b = eEl ? parseInt(eEl.value, 10) : NaN;
    // 缺省：起始取 1，结束取当前帧
    if (!isFinite(a)) a = 1;
    if (!isFinite(b)) b = currentFrameIndex + 1;
    a = Math.max(1, Math.min(frames.length, a));
    b = Math.max(1, Math.min(frames.length, b));
    if (a > b) {
      const t = a;
      a = b;
      b = t;
    }
    overlapSelection.clear();
    for (let i = a - 1; i <= b - 1; i++) overlapSelection.add(i);
    overlapEnabled = true;
    applyOverlapView();
    // 开启叠帧后重绘分割染色（含新可见的帧）
    rebuildSegPointSet();
    repaintAllVisibleFrames();
    fitView();
    refreshUI();
    toast("叠帧 " + a + "–" + b + "（" + (b - a + 1) + " 帧）", 2000);
  }

  /** 单个帧切换（帧条 Alt+点击 / 右键） */
  function toggleOverlapFrame(fi) {
    if (fi < 0 || fi >= frames.length) return;
    if (overlapSelection.has(fi)) overlapSelection.delete(fi);
    else overlapSelection.add(fi);
    overlapEnabled = overlapSelection.size > 0;
    if (!overlapEnabled) restoreDefaultColors();
    applyOverlapView();
    // 切换帧可见性后重绘分割染色
    rebuildSegPointSet();
    repaintAllVisibleFrames();
    if (overlapActive()) fitView();
    refreshUI();
  }

  /** 快捷：把连续区间 [a,b] 加入叠帧选择 */
  function selectOverlapRange(a, b) {
    const lo = Math.min(a, b),
      hi = Math.max(a, b);
    for (let i = lo; i <= hi; i++) overlapSelection.add(i);
    if (overlapSelection.size > 0) overlapEnabled = true;
    applyOverlapView();
    rebuildSegPointSet();
    repaintAllVisibleFrames();
    if (overlapActive()) fitView();
    refreshUI();
  }

  function clearOverlapSelection() {
    overlapSelection.clear();
    overlapEnabled = false;
    restoreDefaultColors();
    // 叠帧已关闭：回到"只显示当前帧"，而不是走 applyOverlapView
    // （后者在 selection 为空时会把所有帧都隐藏）
    frames.forEach((f, i) => {
      if (f.object) f.object.visible = i === currentFrameIndex;
    });
    // restoreDefaultColors 把所有帧洗成默认高度色，
    // 这里需要把分割的染色重新画回去，否则要等到下次切帧才显示
    rebuildSegPointSet();
    repaintAllVisibleFrames();
    // 退出叠帧后回到默认视角并重新取景，避免停在叠帧时选的顶视/远处视角。
    // 不再写死「透视」：默认视角改由 DEFAULT_CAMERA_PRESET 统一控制（正交）。
    if (cameraPreset !== DEFAULT_CAMERA_PRESET)
      applyCameraPreset(DEFAULT_CAMERA_PRESET);
    fitView();
    refreshUI();
  }

  /** 同步叠帧面板上的文字/开关状态 */
  function syncOverlapUI(list, totalPts) {
    // 帧条按钮状态
    const btn = $("btnOverlapPanel");
    if (btn) {
      btn.classList.toggle("on", overlapEnabled && overlapSelection.size > 0);
      const t = $("overlapBtnText");
      if (t)
        t.textContent =
          overlapEnabled && overlapSelection.size > 1
            ? "叠帧 " + overlapSelection.size
            : "叠帧";
    }
    // 起止帧输入框回填（1 基显示）
    const s = $("ovStart");
    const e = $("ovEnd");
    const sel = Array.from(overlapSelection).sort((a, b) => a - b);
    if (s && document.activeElement !== s)
      s.value = sel.length ? String(sel[0] + 1) : "";
    if (e && document.activeElement !== e)
      e.value = sel.length ? String(sel[sel.length - 1] + 1) : "";

    const box = $("overlapBody");
    if (!box) return;
    const chips = frames
      .map((f, i) => {
        const on = overlapSelection.has(i);
        return (
          '<button type="button" class="ov-chip' +
          (on ? " on" : "") +
          (i === currentFrameIndex ? " cur" : "") +
          '" data-ov="' +
          i +
          '">' +
          (i + 1) +
          "</button>"
        );
      })
      .join("");
    box.innerHTML =
      '<div class="ov-chips">' +
      chips +
      "</div>" +
      '<div class="ov-note">' +
      (overlapEnabled
        ? "已叠 " +
          list.length +
          " 帧 · 合计 " +
          totalPts.toLocaleString() +
          " 点"
        : "未叠帧（输入起止帧后点确认）") +
      "</div>";
    box.querySelectorAll("[data-ov]").forEach((el) => {
      el.onclick = () => toggleOverlapFrame(Number(el.getAttribute("data-ov")));
    });
  }

  function updateColors() {
    if (overlapActive()) {
      // 叠帧模式下由叠帧配色接管，仅同步开关状态
      applyOverlapView();
    } else {
      frames.forEach((f) => {
        if (!f.object) return;
        const attr = f.object.geometry.getAttribute("color");
        if (!attr) return;
        paintCloudColors(f.positions, attr.array);
        attr.needsUpdate = true;
      });
    }
    $("rowPointColor").classList.toggle("disabled", colorByHeight);
    $("swColorH").classList.toggle("on", colorByHeight);
    $("setPointColor").disabled = colorByHeight;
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

  /**
   * 点尺寸兜底：
   *  - 透视相机：Three.js 原生 gl_PointSize = size * scale / distance，
   *    size 调到下限 0.01 时距离稍远会被压到 1px 以下整片消失（旧「空气墙」问题），
   *    这里给衰减结果一个下限（当前 0.1px）。
   *  - 正交相机：原生 shader 不执行距离衰减，gl_PointSize 直接等于 size（0.01~0.3），
   *    远小于 WebGL 的 1px 下限，全部被夹成 1px——表现就是「调节点大小没有反应」。
   *    默认视角已改为正交，因此这里在正交分支把 size 按 scale（= 画布高/2）放大到
   *    可见像素范围，让 0.01~0.3 的滑块重新产生明显变化。
   *  两条分支互斥，互不影响；三视图与验证叠加层共用本 shader，行为一致。
   */
  function clampPointSizeShader(shader) {
    shader.vertexShader = shader.vertexShader.replace(
      "if ( isPerspective ) gl_PointSize *= ( scale / - mvPosition.z );",
      [
        "if ( isPerspective ) {",
        // 透视：原生衰减 + 下限（当前 0.1px）
        "  gl_PointSize = max( gl_PointSize * ( scale / - mvPosition.z ), 0.1 );",
        "} else {",
        // 正交：原生不衰减，size 直接当像素（0.01~0.3）会被夹成 1px；
        // 这里按画布比例放大到可见范围，让滑块重新生效（放大系数当前 0.1，下限 0.1px，上限 48px）。
        "  gl_PointSize = clamp( gl_PointSize * scale * 0.1, 0.1, 48.0 );",
        "}",
      ].join("\n      "),
    );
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
    mat.onBeforeCompile = clampPointSizeShader;
    const obj = new THREE.Points(geo, mat);
    // 隔离 / 隐藏分割 / 叠帧都会替换 geometry，包围球随之变小。默认视锥剔除
    // 会在旋转到某些角度时把整个对象判为视野外，点云忽隐忽现。点云本来就只
    // 显示当前帧（叠帧时也就几帧），直接关掉剔除，杜绝这种「空气墙」。
    obj.frustumCulled = false;
    return obj;
  }

  // ===================== frames =====================
  function showFrame(fi) {
    if (fi < 0 || fi >= frames.length) return;
    // 切帧前：把上一帧的隔离几何还原，避免几何被替换后残留
    if (polyIso) {
      restoreIsolatedGeometry();
      polyMask = null;
      polyIso = null;
      polyDraft = [];
      polyHistory = [];
      syncOrbitLock();
      updatePolyOverlay();
      if (overlapActive()) applyOverlapView();
    }
    // 清掉上一帧的双击记录，避免切帧后首次双击被误判
    polyLastClick = null;
    segLastClick = null;
    currentFrameIndex = fi;
    // 叠帧开启时由 applyOverlapView 决定可见性，单帧模式只显示当前帧
    if (overlapActive()) applyOverlapView();
    else
      frames.forEach((f, i) => {
        if (f.object) f.object.visible = i === fi;
      });
    // 切帧后重绘分割颜色（叠帧下含多帧）
    rebuildSegPointSet();
    repaintAllVisibleFrames();
    // 切帧后刷新分割记录列表（含当前帧 / 叠帧范围变化）
    renderSegmentList();
    updateTimerText();
    refreshUI();
    // 切帧后重建错误点放大层（叠帧时包含所有可见帧）
    updateVerifyDiffOverlay();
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

  // ===================== 语义标签 =====================
  function getLabel(id) {
    return DEFAULT_LABELS.find((l) => l.id === id) || null;
  }

  /** 是否「忽略」标签的分割（兼容旧数据只带 labelName 的情况） */
  function isIgnoredSegment(seg) {
    if (!seg) return false;
    if (seg.labelId === IGNORE_LABEL_ID) return true;
    const l = getLabel(seg.labelId);
    if (l) return !!l.ignored;
    return seg.labelName === "忽略";
  }

  /** 渲染右侧「语义标签」按钮网格 */
  /** 渲染语义标签下拉菜单 */
  function renderLabelGrid() {
    const menu = $("labelMenu");
    const body = $("labelMenuBody");
    const sel = $("labelSelect");
    const dot = $("labelSelectDot");
    const txt = $("labelSelectText");
    if (!menu || !body || !sel) return;

    // 当前选中标签回填到选择框
    const cur = getLabel(selectedLabelId);
    if (txt) txt.textContent = cur ? cur.name : "请选择标签";
    if (dot)
      dot.style.background = cur ? cur.color : "var(--faint)";
    sel.classList.toggle("has", !!cur);
    if (cur) sel.style.setProperty("--lb", cur.color);
    else sel.style.removeProperty("--lb");

    // 菜单内容：按大类分组；顶部提示多选方式（合并选中标签用）
    const tip =
      '<div class="lbl-menu-tip">Shift+单击可多选类别（用于合并）</div>';
    body.innerHTML =
      tip +
      LABEL_GROUPS.map((g) => {
        const items = DEFAULT_LABELS.filter((l) => l.group === g.id);
        if (!items.length) return "";
        const rows = items
          .map(
            (l) =>
              '<button type="button" class="lbl-menu-item' +
              (selectedLabelId === l.id ? " on" : "") +
              (selectedLabelIds.has(l.id) ? " multi-on" : "") +
              '" data-label="' +
              l.id +
              '" style="--lb:' +
              l.color +
              '">' +
              '<span class="lbl-menu-dot" style="background:' +
              l.color +
              '"></span>' +
              '<span>' +
              l.name +
              "</span>" +
              "</button>",
          )
          .join("");
        return (
          '<div class="lbl-menu-group">' + g.name + "</div>" + rows
        );
      }).join("");

    body.querySelectorAll("[data-label]").forEach((el) => {
      el.onclick = (e) => {
        e.stopPropagation();
        const id = Number(el.getAttribute("data-label"));
        // Shift / Ctrl / Cmd：只加入多选集合，不改变当前绘制标签、不关闭菜单
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          if (selectedLabelIds.has(id)) selectedLabelIds.delete(id);
          else selectedLabelIds.add(id);
          renderLabelGrid();
          setLabelMenuOpen(true);
          updateMergeInfo();
          toast(
            "已多选 " + selectedLabelIds.size + " 个类别 · 可点「合并选中」",
            1700,
          );
          return;
        }
        selectedLabelIds.clear();
        updateMergeInfo();
        selectLabel(id);
        // 浮动态保持面板打开，方便连续选标签；下拉态维持「选中即关」
        if (!labelMenuFloating) setLabelMenuOpen(false);
      };
    });
  }

  /** 把「下拉 / 浮动」状态同步到原按钮（唯一真相源：labelMenuFloating） */
  function syncLabelMenuState() {
    const sel = $("labelSelect");
    if (!sel) return;
    sel.classList.toggle("disabled", labelMenuFloating);
    sel.setAttribute("aria-disabled", labelMenuFloating ? "true" : "false");
    sel.title = labelMenuFloating
      ? "标签面板已浮动，请点面板右上角 × 关闭"
      : "点击展开标签选择列表";
    const open = labelMenuFloating || labelMenuOpen;
    sel.classList.toggle("open", open);
    sel.setAttribute("aria-expanded", open ? "true" : "false");
  }

  /** 把 labelFloatRect 写进面板内联样式 */
  function applyLabelFloatRect() {
    const menu = $("labelMenu");
    if (!menu || !labelFloatRect) return;
    const r = labelFloatRect;
    menu.style.left = Math.round(r.left) + "px";
    menu.style.top = Math.round(r.top) + "px";
    menu.style.width = Math.round(r.width) + "px";
    menu.style.height = Math.round(r.height) + "px";
  }

  /** 限制浮动面板最小尺寸、并让标题栏始终留在视口内 */
  function clampLabelFloatRect(r) {
    const maxW = Math.max(LABEL_FLOAT_MIN.w, window.innerWidth - 40);
    const maxH = Math.max(LABEL_FLOAT_MIN.h, window.innerHeight - 40);
    return {
      left: Math.round(
        Math.min(Math.max(0, r.left), Math.max(0, window.innerWidth - 120)),
      ),
      top: Math.round(
        Math.min(Math.max(0, r.top), Math.max(0, window.innerHeight - 60)),
      ),
      width: Math.round(Math.min(Math.max(LABEL_FLOAT_MIN.w, r.width), maxW)),
      height: Math.round(Math.min(Math.max(LABEL_FLOAT_MIN.h, r.height), maxH)),
    };
  }

  /** 从下拉态脱离，变成可拖拽 / 缩放的浮动面板 */
  function enterLabelFloating(orig, dx, dy) {
    const menu = $("labelMenu");
    if (!menu || labelMenuFloating) return;
    labelFloatRect = clampLabelFloatRect({
      left: orig.left + dx,
      top: orig.top + dy,
      width: labelFloatRect ? labelFloatRect.width : Math.max(420, orig.width),
      height: labelFloatRect ? labelFloatRect.height : Math.max(320, orig.height),
    });
    labelMenuFloating = true;
    labelMenuOpen = true;
    menu.classList.add("floating");
    menu.style.minWidth = "";
    menu.hidden = false;
    applyLabelFloatRect();
    syncLabelMenuState();
  }

  /** 关闭浮动面板，恢复成普通下拉（按钮重新可用） */
  function exitLabelFloating() {
    const menu = $("labelMenu");
    labelDrag = null;
    labelMenuFloating = false;
    labelMenuOpen = false;
    if (menu) {
      menu.classList.remove("floating");
      menu.hidden = true;
      menu.style.left = "";
      menu.style.top = "";
      menu.style.width = "";
      menu.style.height = "";
      menu.style.minWidth = "";
    }
    syncLabelMenuState();
  }

  /** 展开 / 收起标签下拉；浮动态下只同步状态，不重定位、不隐藏 */
  function setLabelMenuOpen(open) {
    const menu = $("labelMenu");
    const sel = $("labelSelect");
    if (!menu || !sel) return;
    if (labelMenuFloating) {
      menu.hidden = false;
      labelMenuOpen = true;
      syncLabelMenuState();
      return;
    }
    if (open) {
      // fixed 定位：贴在选择框左下方
      const r = sel.getBoundingClientRect();
      menu.style.left = Math.round(r.left) + "px";
      menu.style.top = Math.round(r.bottom + 4) + "px";
      menu.style.minWidth = Math.max(156, Math.round(r.width)) + "px";
    }
    menu.hidden = !open;
    labelMenuOpen = !!open;
    syncLabelMenuState();
  }

  /** 绑定手柄拖拽、八向缩放与 X 关闭（初始化时调用一次） */
  function bindLabelFloating() {
    const menu = $("labelMenu");
    if (!menu) return;

    const startMove = (e) => {
      if (e.button !== 0) return;
      if (e.target.closest && e.target.closest("#labelMenuClose")) return;
      const r = menu.getBoundingClientRect();
      e.preventDefault();
      e.stopPropagation();
      labelDrag = {
        mode: "move",
        startX: e.clientX,
        startY: e.clientY,
        orig: { left: r.left, top: r.top, width: r.width, height: r.height },
        moved: false,
      };
    };
    // 下拉态拖小手柄，浮动态拖顶部标题栏（左侧竖条已移除）
    ["labelMenuGrip", "labelMenuHead"].forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener("pointerdown", startMove);
    });

    menu.querySelectorAll(".lbl-rz").forEach((el) => {
      el.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || !labelMenuFloating || !labelFloatRect) return;
        e.preventDefault();
        e.stopPropagation();
        labelDrag = {
          mode: "resize",
          dir: el.getAttribute("data-rz") || "se",
          startX: e.clientX,
          startY: e.clientY,
          orig: Object.assign({}, labelFloatRect),
        };
      });
    });

    document.addEventListener("pointermove", onLabelDragMove);
    document.addEventListener("pointerup", onLabelDragEnd);
    document.addEventListener("pointercancel", onLabelDragEnd);
    window.addEventListener("blur", onLabelDragEnd);
    // 窗口尺寸变化时把浮动面板收回可视区，避免标题栏被挤出屏幕
    window.addEventListener("resize", () => {
      if (!labelMenuFloating || !labelFloatRect) return;
      labelFloatRect = clampLabelFloatRect(labelFloatRect);
      applyLabelFloatRect();
    });

    const close = $("labelMenuClose");
    if (close)
      close.onclick = (e) => {
        e.stopPropagation();
        exitLabelFloating();
      };
  }

  function onLabelDragEnd() {
    labelDrag = null;
  }

  function onLabelDragMove(e) {
    if (!labelDrag) return;
    const d = labelDrag;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;

    if (d.mode === "move") {
      // 4px 阈值：只是点一下手柄不会误变成浮动面板
      if (!d.moved && Math.hypot(dx, dy) < 4) return;
      d.moved = true;
      e.preventDefault();
      if (!labelMenuFloating) {
        enterLabelFloating(d.orig, dx, dy);
      } else {
        labelFloatRect = clampLabelFloatRect(
          Object.assign({}, labelFloatRect, {
            left: d.orig.left + dx,
            top: d.orig.top + dy,
          }),
        );
        applyLabelFloatRect();
      }
      return;
    }

    // 八向缩放：宽度变化时内容区 grid auto-fill 会自动重排列数
    e.preventDefault();
    const o = d.orig;
    const dir = d.dir;
    let w = o.width;
    let h = o.height;
    if (dir.includes("e")) w = o.width + dx;
    if (dir.includes("w")) w = o.width - dx;
    if (dir.includes("s")) h = o.height + dy;
    if (dir.includes("n")) h = o.height - dy;
    w = Math.max(LABEL_FLOAT_MIN.w, w);
    h = Math.max(LABEL_FLOAT_MIN.h, h);
    labelFloatRect = clampLabelFloatRect({
      left: dir.includes("w") ? o.left + o.width - w : o.left,
      top: dir.includes("n") ? o.top + o.height - h : o.top,
      width: w,
      height: h,
    });
    applyLabelFloatRect();
  }

  function selectLabel(id) {
    const label = getLabel(id);
    if (!label) return;
    // 再次点击已选标签 = 取消选择，并退出绘制工具
    if (selectedLabelId === id) {
      selectedLabelId = null;
      renderLabelGrid();
    renderSegmentList();
      if (tool === "polygon" && !isoActive()) setTool("select");
      refreshLabelChips();
      saveSettings();
      return;
    }
    selectedLabelId = id;
    renderLabelGrid();
    // 选中标签后直接进入多边形绘制（隔离中则保持隔离，可继续增删点）
    if (!polyIso) {
      polyDraft = [];
      polyLastClick = null;
      setTool("polygon");
      toast(
        "已选「" + label.name + "」· 单击落点 / 按住左键描边，双击完成绘制",
        2400,
      );
    } else {
      toast("已选「" + label.name + "」", 1600);
    }
    refreshLabelChips();
    saveSettings();
  }

  /** 顶栏 chip 上显示当前标签 */
  function refreshLabelChips() {
    const el = $("chipTool");
    if (!el) return;
    if (tool === "measure") {
      el.textContent = "测量";
      return;
    }
    const label = getLabel(selectedLabelId);
    if (label && tool === "polygon") el.textContent = label.name + " · 多边形";
    else if (label) el.textContent = label.name;
    else el.textContent = "浏览";
  }

  /** 帧条上次渲染的帧数：仅在帧数变化（导入/换源）时自动把当前帧滚进可视区 */
  let frameBarRenderedCount = -1;

  function refreshUI() {
    const total = framesTotal || frames.length;
    const cur = currentFrameIndex + 1;
    if ($("chipFrames"))
      $("chipFrames").textContent = total ? cur + "/" + total : "0/0";
    if ($("frameTotal")) $("frameTotal").textContent = cur + " /" + total;
    if ($("chipTask"))
      $("chipTask").textContent = total
        ? String(frames[currentFrameIndex].task_id)
        : "-";
    if ($("stageIndex"))
      $("stageIndex").textContent = total ? String(cur).padStart(2, "0") : "—";
    if ($("stageName")) {
      const f = frames[currentFrameIndex];
      $("stageName").textContent = f ? f.name : total ? "—" : "加载中…";
    }

    // 底部帧条：普通点击切帧；Ctrl/⌘+点击 或 Alt+点击 切换叠帧选中
    const fb = $("frameBar");
    if (fb) {
      const keepScroll = fb.scrollLeft;
      const countChanged = frameBarRenderedCount !== frames.length;
      frameBarRenderedCount = frames.length;
      fb.innerHTML = "";
      frames.forEach((f, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        const sel = overlapSelection.has(idx);
        btn.className =
          "frame-num" +
          (idx === currentFrameIndex ? " active" : "") +
          (sel ? " overlap-sel" : "");
        btn.textContent = String(idx + 1);
        btn.title =
          f.name + (sel ? "（已加入叠帧，右键或 Alt+点击移除）" : "（Alt+点击加入叠帧）");
        btn.onclick = (e) => {
          if (e.altKey || e.ctrlKey || e.metaKey) toggleOverlapFrame(idx);
          else goToFrame(idx);
        };
        btn.oncontextmenu = (e) => {
          e.preventDefault();
          toggleOverlapFrame(idx);
        };
        fb.appendChild(btn);
      });
      // 重建后恢复横向位置，避免每次刷新都跳回最左边；
      // 导入/换源导致帧数变化时，再把当前帧滚进可视区
      fb.scrollLeft = keepScroll;
      if (countChanged) {
        const active = fb.querySelector(".frame-num.active");
        if (active) {
          const a = active.getBoundingClientRect();
          const c = fb.getBoundingClientRect();
          if (a.left < c.left) fb.scrollLeft += a.left - c.left - 6;
          else if (a.right > c.right) fb.scrollLeft += a.right - c.right + 6;
        }
      }
    }

    // 单帧信息（叠帧时改为显示叠帧点数）
    const curFrame = frames[currentFrameIndex];
    const pts = curFrame && curFrame.positions ? curFrame.positions.length / 3 : 0;
    const ovList = activeOverlapFrames();
    const ovPts = ovList.reduce((s, i) => {
      const f = frames[i];
      return s + (f && f.positions ? f.positions.length / 3 : 0);
    }, 0);
    const showPts =
      overlapActive() && overlapSelection.size > 1 ? ovPts : pts;
    if ($("infoCloud"))
      $("infoCloud").textContent = showPts
        ? showPts.toLocaleString() + " 点"
        : "-";
    // 未分割点云提示：点数 + 占比，开关控制整行显隐
    updateUnsegHint();
    if ($("chipPsize")) $("chipPsize").textContent = "点 " + pointSize.toFixed(2);
    if ($("chipTool")) $("chipTool").textContent = tool === "measure" ? "测量" : "浏览";
    if ($("viewModeBtn"))
      $("viewModeBtn").textContent = CAMERA_PRESET_LABEL[cameraPreset] || "透视";
    if ($("viewModeLabel"))
      $("viewModeLabel").textContent = CAMERA_PRESET_LABEL[cameraPreset] || "透视";

    // 叠帧面板同步
    syncOverlapUI(ovList, ovPts);

    // 右栏帧信息
    if ($("panelFrame"))
      $("panelFrame").textContent = curFrame ? curFrame.name : "-";
    if ($("panelPoints"))
      $("panelPoints").textContent = pts ? pts.toLocaleString() : "-";

    // 底部状态栏
    if ($("footHint")) {
      if (overlapActive()) {
        $("footHint").textContent =
          "叠帧 · 已选 " +
          overlapSelection.size +
          " 帧 · 合计 " +
          ovPts.toLocaleString() +
          " 点 · 当前帧 " +
          (curFrame ? curFrame.name : "-");
      } else if (!total) {
        $("footHint").textContent = "就绪 · 打开内置点云";
      } else if (frames.length < total) {
        // 按帧懒加载：其余帧还在后台下载解析，先让用户用已到的帧
        $("footHint").textContent =
          "正在加载帧 " +
          frames.length +
          "/" +
          total +
          " · 可先用第 " +
          (currentFrameIndex + 1) +
          " 帧标注 · 当前帧 " +
          (curFrame ? curFrame.name : "-");
      } else {
        $("footHint").textContent =
          "浏览器 · 左键旋转 / 右键平移 / 滚轮缩放 · 当前帧 " + curFrame.name;
      }
    }
    if ($("footCount")) $("footCount").textContent = String(total);
    if ($("timerText")) updateTimerText();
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
  /**
   * 轨道控制锁定策略：
   * 只有「多边形工具且尚未进入隔离」时才禁用旋转/平移，避免落点被当成视角操作；
   * 一旦进入隔离（polyIso 非空）就必须解锁，否则隔离视图无法旋转查看。
   */
  /**
   * 轨道控制策略：任何状态下都允许移动/旋转视图。
   * 多边形绘制与隔离编辑用左键操作，因此把旋转挂到右键、平移挂到中键，
   * 避免"左键既是落点又是旋转"的冲突（之前禁用旋转导致完全无法移动视图）。
   */
  /**
   * 视角操作约定：
   *   普通视图  —— 左键旋转、右键平移、滚轮缩放
   *   隔离视图  —— 左键默认为框选（笔刷增删点）；
   *                按住 Alt + 左键拖动 = 旋转视图，Shift+左键 = 删点
   *
   * OrbitControls 的左键动作需要在按下前就定好，所以这里根据
   * 「是否隔离中」和「是否按住 Alt」动态改写 mouseButtons.LEFT。
   */
  // ===================== 绘制中检测视图旋转 =====================
  /** 上一帧记录的相机态（用于判断视图是否发生旋转/缩放/平移） */
  let lastCamState = null;
  /** 相机态变化的探测间隔（ms） */
  const CAM_PROBE_INTERVAL = 80;
  let camProbeTimer = 0;
  let camProbeLast = 0;

  function captureCamState() {
    if (!camera) return null;
    const e = camera.matrixWorld.elements;
    return [e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10],
            camera.position.x, camera.position.y, camera.position.z];
  }

  /** 对比两次相机态是否有明显变化 */
  function camStateChanged(a, b) {
    if (!a || !b) return false;
    for (let i = 0; i < a.length; i++) {
      if (Math.abs(a[i] - b[i]) > 1e-4) return true;
    }
    return false;
  }

  /**
   * 每帧检测：若正在绘制多边形，且相机被旋转（按住 Alt 拖动、
   * 中键/右键相关操作），则自动取消本次绘制。
   */
  function probeViewDuringDraw() {
    const st = captureCamState();
    const changed = camStateChanged(lastCamState, st);
    lastCamState = st;
    if (!changed) return;
    if (tool !== "polygon" || (!polyDraft.length && !freehand)) return;
    // 左键按下绘制中、或非 Alt 主动旋转时，绝不因相机微小变化
    // （OrbitControls 阻尼残留、滚轮等）清空草稿——否则按下鼠标瞬间
    // 已画出的线段路径会被误判为「视图旋转」而消失。
    if (freehand || !altDown) return;
    // 清除本次绘制（含进行中的铅笔轨迹）
    cancelFreehand();
    polyDraft = [];
    polyLastClick = null;
    updatePolyOverlay();
    toast("视图已旋转，已取消本次多边形绘制", 1800);
  }

  /** 启动相机态监视（与渲染循环同步） */
  function tickViewProbe(ts) {
    if (ts - camProbeLast >= CAM_PROBE_INTERVAL) {
      camProbeLast = ts;
      probeViewDuringDraw();
    }
    requestAnimationFrame(tickViewProbe);
  }

  function syncOrbitLock() {
    if (!controls) return;
    controls.enableRotate = true;
    controls.enablePan = true;
    // 只在「正在绘制多边形」时禁用滚轮缩放（含触摸板 pinch）；
    // 绘制模式但还没落点、或双击完成后草稿清空，都照常允许缩放。
    controls.enableZoom = !drawingNow();
    // OrbitControls: 0=左键 1=中键 2=右键
    // 左键何时不交给相机：
    //   1) 隔离视图（框选笔刷）且未按 Alt
    //   2) 当前处于多边形绘制工具（落点/双击闭合）且未按 Alt
    if (altDown) {
      controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
    } else if (isoActive()) {
      // 隔离：左键 = 框选
      controls.mouseButtons.LEFT = undefined;
    } else if (tool === "polygon") {
      // 绘制多边形：左键 = 落点，不能旋转视图
      controls.mouseButtons.LEFT = undefined;
    } else {
      controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
    }
    controls.mouseButtons.MIDDLE = THREE.MOUSE.PAN;
    controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
    // 触摸设备：单指旋转、双指缩放/平移
    controls.touches.ONE = THREE.TOUCH.ROTATE;
    controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
  }

  function setTool(t) {
    tool =
      t === "measure" ? "measure" : t === "polygon" ? "polygon" : "select";
    const stage = $("mainCanvas");
    if (stage) {
      stage.classList.toggle("measure-mode", tool === "measure");
      stage.classList.toggle("poly-mode", tool === "polygon");
    }
    if ($("btnSelect"))
      $("btnSelect").classList.toggle("primary", tool === "select");
    if ($("btnMeasure"))
      $("btnMeasure").classList.toggle("primary", tool === "measure");
    if ($("btnPolygon"))
      $("btnPolygon").classList.toggle("primary", tool === "polygon");
    syncOrbitLock();
    if (tool !== "measure") clearMeasureVisual();
    else updateMeasureHud();
    if (tool !== "polygon") {
      // 离开多边形工具时清掉未闭合的草稿（含未抬起的铅笔轨迹）
      cancelFreehand();
      polyDraft = [];
      polyLastClick = null;
      updatePolyOverlay();
    }
    refreshLabelChips();
    renderSegmentList();
  }

  /** 空格：在「绘制（多边形）」与「选择（浏览）」之间切换 */
  function toggleDrawSelectMode() {
    if (polyIso) {
      toast("隔离编辑中，按 Esc 退出后再切换模式", 1800);
      return;
    }
    if (tool === "polygon") {
      setTool("select");
      toast("选择模式 · 可点选分割 / 旋转视角", 1500);
    } else {
      polyDraft = [];
      setTool("polygon");
      toast("绘制模式 · 单击落点 / 按住左键描边，双击完成绘制", 1800);
    }
  }

  // ===================== 多边形分割 =====================
  /** 屏幕坐标 → 主画布内的像素坐标 */
  function eventToCanvasPx(e) {
    const rect = renderer.domElement.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  /** 射线-三角形/射线-凸包的点在多边形内判定：用投影后的 2D 多边形做射线法 */
  function pointInPolygon(px, py, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].x,
        yi = pts[i].y;
      const xj = pts[j].x,
        yj = pts[j].y;
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi)
        inside = !inside;
    }
    return inside;
  }

  /** 点到线段距离平方 */
  function distToSegSq(px, py, ax, ay, bx, by) {
    const dx = bx - ax,
      dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const qx = ax + t * dx,
      qy = ay + t * dy;
    return (px - qx) * (px - qx) + (py - qy) * (py - qy);
  }

  /**
   * 把当前帧所有点投影到屏幕，返回落在多边形内的点下标。
   * 只在主视图可见区域内判定；被视图外的点按"在视锥内"正常投影。
   */
  function pointsInPolygonMask(poly) {
    return pointsInPolygonMaskForFrame(poly, currentFrameIndex);
  }

  /** 某帧下「被隐藏分割」占用的点下标集合（隐藏点不参与选择） */
  function hiddenPointsOfFrame(fi) {
    const set = new Set();
    segmentList.forEach((seg) => {
      if (segVisible(seg)) return;
      const arr = seg.framePoints && seg.framePoints[fi];
      if (!arr) return;
      for (let k = 0; k < arr.length; k++) set.add(arr[k]);
    });
    return set;
  }

  /** 对指定帧做多边形内点投影判定（叠帧标注需要逐帧计算） */
  function pointsInPolygonMaskForFrame(poly, fi) {
    const f = frames[fi];
    if (!f || !f.positions || poly.length < 3) return new Uint32Array(0);
    const pos = f.positions;
    const n = pos.length / 3;
    const rect = renderer.domElement.getBoundingClientRect();
    const out = [];
    const v = new THREE.Vector3();
    camera.updateMatrixWorld();
    const skip = hiddenPointsOfFrame(fi);
    for (let i = 0; i < n; i++) {
      if (skip.has(i)) continue; // 隐藏的点不可选中
      v.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
      v.project(camera);
      // 视图后方/超远裁剪：z 超出 [-1,1] 视为不可见
      if (v.z < -1 || v.z > 1) continue;
      const sx = ((v.x + 1) / 2) * rect.width;
      const sy = ((1 - v.y) / 2) * rect.height;
      if (pointInPolygon(sx, sy, poly)) out.push(i);
    }
    return Uint32Array.from(out);
  }

  /** 更新 SVG 浮层：草稿路径 / 悬停点（闭合后的多边形轮廓不再显示） */
  function updatePolyOverlay() {
    // 草稿 / 描边状态一变，「是否正在绘制」就可能翻转，同步缩放锁
    syncOrbitLock();
    const done = $("polyPathDone");
    const live = $("polyPathLive");
    const hover = $("polyHover");
    if (!done || !live) return;
    // 草稿只保留「开放的」线段路径：绝不预先把首尾连起来，
    // 否则看起来像自动闭合了。封口只发生在双击完成绘制的那一刻。
    done.setAttribute("d", "");
    done.classList.remove("closing");
    live.setAttribute(
      "d",
      polyDraft && polyDraft.length
        ? "M" +
            polyDraft
              .map((p) => p.x.toFixed(1) + " " + p.y.toFixed(1))
              .join("L")
        : "",
    );
    if (hover) {
      // 仅绘制过程中显示跟随光标的点
      hover.classList.toggle(
        "on",
        polyDraft.length > 0 && tool === "polygon" && !isoActive(),
      );
    }
    if ($("isoBar")) $("isoBar").hidden = !isoActive();
    if ($("isoCount")) {
      const fc = isoFrameCount();
      $("isoCount").textContent = isoActive()
        ? isoTotal().toLocaleString() + (fc > 1 ? " · " + fc + " 帧" : "")
        : "0";
    }
    // 隔离条上显示分割 ID 与标签分类
    const curSeg = segmentList.find((s) => s.id === activeSegmentId);
    if ($("isoSeg"))
      $("isoSeg").textContent = curSeg ? "#" + curSeg.id : "#-";
    if ($("isoLabel"))
      $("isoLabel").textContent = curSeg
        ? curSeg.groupName + "/" + curSeg.labelName
        : "-";
    if ($("isoMode")) {
      const m = $("isoMode");
      m.textContent = isoModeAdd ? "增点" : "删点";
      m.classList.toggle("add", isoModeAdd);
      m.classList.toggle("del", !isoModeAdd);
    }
    syncIsolationOutline();
  }

  // ===================== 分割记录 =====================
  /** 当前标签对应的分割颜色（无标签时用浅青） */
  function currentSegColor() {
    const l = getLabel(selectedLabelId);
    return l ? l.color : "#5eead4";
  }

  /** 根据存储的分割记录重建当前帧的颜色缓冲（出隔离后仍能看到上色） */
  /**
   * 重绘当前帧的分割染色。
   * 若该帧因隐藏而被剔除过点，几何下标与原始全量下标不再一致，
   * 这里用 f.geoIndexMap 做转换，避免错位染色。
   */
  function repaintSegmentsOnCurrentFrame() {
    const f = frames[currentFrameIndex];
    if (!f || !f.object) return;
    const attr = f.object.geometry.getAttribute("color");
    if (!attr) return;
    const arr = attr.array;
    const posAttr = f.object.geometry.getAttribute("position");
    const geoPos = posAttr ? posAttr.array : f.positions;
    // 默认高度着色（用当前几何的坐标，保证长度一致）
    paintCloudColors(geoPos, arr);
    // 分割点上色（需要下标转换）
    const map = f.geoIndexMap || null;
    // 全量下标 -> 几何下标
    let reverse = null;
    if (map) {
      reverse = new Map();
      for (let g = 0; g < map.length; g++) reverse.set(map[g], g);
    }
    segmentList.forEach((seg) => {
      const vis = segVisible(seg);
      // 高亮模式下把隐藏分割的点染成暗灰，避免它们混进「未分割」的琥珀点里
      if (!vis && !unsegHighlight) return; // 未高亮时隐藏分割不染色
      const idxs = seg.framePoints && seg.framePoints[currentFrameIndex];
      if (!idxs || !idxs.length) return;
      const c = vis ? new THREE.Color(seg.color) : new THREE.Color("#4b5563");
      for (let k = 0; k < idxs.length; k++) {
        const orig = idxs[k];
        const gi = reverse ? reverse.get(orig) : orig;
        if (gi === undefined) continue;
        arr[gi * 3] = c.r;
        arr[gi * 3 + 1] = c.g;
        arr[gi * 3 + 2] = c.b;
      }
    });
    // 校验差异：最后叠加，保证错误点颜色不被分割色覆盖
    paintVerifyDiff(currentFrameIndex, arr);
    attr.needsUpdate = true;
  }

  /** 为隔离中的点上色（按当前标签） */
  function paintIsolated(indices) {
    const f = frames[currentFrameIndex];
    if (!f || !f.object) return;
    const attr = f.object.geometry.getAttribute("color");
    if (!attr) return;
    const arr = attr.array;
    const c = new THREE.Color(currentSegColor());
    for (let k = 0; k < indices.length; k++) {
      arr[k * 3] = c.r;
      arr[k * 3 + 1] = c.g;
      arr[k * 3 + 2] = c.b;
    }
    attr.needsUpdate = true;
  }

  /** 生成一条新的分割记录 */
  /**
   * 生成一条分割记录。
   * framePoints: { 帧索引: [点下标...] } —— 支持单帧与叠帧
   */
  function createSegment(framePoints) {
    segSeq += 1;
    const label = getLabel(selectedLabelId);
    const grp = label ? LABEL_GROUPS.find((g) => g.id === label.group) : null;
    const fp = {};
    let total = 0;
    Object.keys(framePoints).forEach((k) => {
      const arr = framePoints[k];
      if (!arr || !arr.length) return;
      const fi = Number(k);
      fp[fi] = Array.from(arr);
      total += fp[fi].length;
    });
    const frameIdxs = Object.keys(fp)
      .map(Number)
      .sort((a, b) => a - b);
    const seg = {
      id: segSeq,
      labelId: selectedLabelId,
      labelName: label ? label.name : "未分类",
      groupName: grp ? grp.name : "未分类",
      color: currentSegColor(),
      framePoints: fp,
      frameCount: frameIdxs.length,
      pointCount: total,
      // 保留主帧供列表展示
      frameIndex: frameIdxs.length ? frameIdxs[0] : currentFrameIndex,
    };
    segmentList.push(seg);
    activeSegmentId = seg.id;
    scheduleSave();
    return seg;
  }

  /** 分割记录是否覆盖某帧 */
  function segHasFrame(seg, fi) {
    return !!(seg.framePoints && seg.framePoints[fi] && seg.framePoints[fi].length);
  }

  /** 当前帧下，所有分割记录在该帧占用的点下标并集 */
  function segPointsOfFrame(fi) {
    const set = new Set();
    segmentList.forEach((seg) => {
      const arr = seg.framePoints && seg.framePoints[fi];
      if (!arr) return;
      for (let k = 0; k < arr.length; k++) set.add(arr[k]);
    });
    return set;
  }

  /** 当前帧未分割点统计：隐藏的记录只是不显示，其点仍算「已分割」 */
  function unsegStats() {
    const f = frames[currentFrameIndex];
    const total = f && f.positions ? f.positions.length / 3 : 0;
    let used = 0;
    segPointsOfFrame(currentFrameIndex).forEach((i) => {
      if (i >= 0 && i < total) used++;
    });
    const unseg = Math.max(0, total - used);
    return {
      total: total,
      used: used,
      unseg: unseg,
      pct: total ? (unseg / total) * 100 : 0,
    };
  }

  /** 刷新信息面板里的「未分割」一行 */
  function updateUnsegHint() {
    if ($("infoUnsegRow")) $("infoUnsegRow").hidden = !unsegHint;
    if ($("infoUnseg")) {
      const us = unsegStats();
      $("infoUnseg").textContent = us.total
        ? us.unseg.toLocaleString() + " 点 · " + us.pct.toFixed(1) + "%"
        : "-";
    }
  }

  /** 把当前隔离点集同步回活动分割记录 */
  function syncSegFromIso() {
    const seg = segmentList.find((s) => s.id === activeSegmentId);
    if (!seg || !polyIso) return;
    if (!seg.framePoints) seg.framePoints = {};
    // 只更新参与隔离的帧，保留其他帧
    Object.keys(polyIso).forEach((k) => {
      const fi = Number(k);
      const arr = polyIso[fi];
      if (arr && arr.length) seg.framePoints[fi] = Array.from(arr);
      else delete seg.framePoints[fi];
    });
    let total = 0;
    let fcount = 0;
    Object.keys(seg.framePoints).forEach((k) => {
      const n = seg.framePoints[k].length;
      if (n) {
        total += n;
        fcount++;
      }
    });
    seg.pointCount = total;
    seg.frameCount = fcount;
    const ids = Object.keys(seg.framePoints).map(Number).sort((a, b) => a - b);
    seg.frameIndex = ids.length ? ids[0] : currentFrameIndex;
  }

  /** 进入隔离：框选确认 → 生成分割记录 → 上色 */
  /**
   * 进入隔离：框选确认 → 生成分割记录 → 上色
   * 叠帧开启时，会对「参与叠帧的每一帧」分别投影并框选，
   * 从而一次标注多帧上的同一目标（叠帧标注）。
   */
  function enterIsolation(poly) {
    // 覆盖模式会先改动已有分割，所以快照必须在采集命中点之前
    pushUndo("新建分割");
    const targetFrames = overlapActive()
      ? Array.from(new Set(activeOverlapFrames().concat([currentFrameIndex])))
          .filter((i) => i >= 0 && i < frames.length)
          .sort((a, b) => a - b)
      : [currentFrameIndex];

    // 逐帧采集命中的点
    const collected = {};
    let stolen = 0;
    targetFrames.forEach((fi) => {
      const hits = pointsInPolygonMaskForFrame(poly, fi);
      if (!hits.length) return;
      const occupied = segPointsOfFrame(fi);
      if (overwriteMode) {
        // 覆盖模式：把被占用的点从原分割移除
        const occ = [];
        for (let k = 0; k < hits.length; k++) {
          if (occupied.has(hits[k])) occ.push(hits[k]);
        }
        if (occ.length) stolen += removePointsFromOtherSegmentsInFrame(fi, occ);
        collected[fi] = Array.from(hits);
      } else {
        const keep = [];
        for (let k = 0; k < hits.length; k++) {
          if (!occupied.has(hits[k])) keep.push(hits[k]);
        }
        if (keep.length) collected[fi] = keep;
      }
    });

    const totalPts = Object.keys(collected).reduce(
      (s, k) => s + collected[k].length,
      0,
    );
    if (!totalPts) {
      cancelUndo(); // 无效框选不占用历史
      toast(
        overwriteMode
          ? "多边形内没有点云"
          : "该区域已全部分割完成，可开启「覆盖」重新归属",
        2600,
      );
      polyDraft = [];
      polyLastClick = null;
      updatePolyOverlay();
      return;
    }

    polyMask = null;
    polyDraft = [];
    polyHistory = [];
    // 进入隔离模式：示廓框自动消失
    clearSegmentOutline();
    // 所有参与帧的命中点作为隔离编辑基准集
    polyIso = {};
    Object.keys(collected).forEach((k) => {
      const fi = Number(k);
      const arr = collected[fi];
      if (arr && arr.length) polyIso[fi] = Uint32Array.from(arr);
    });
    if (!Object.keys(polyIso).length) polyIso = null;

    const seg = createSegment(collected);
    rebuildSegPointSet();
    // 默认进入删点模式（只显示已框选点云）
    isoModeAdd = false;
    // 隔离显示：单帧与叠帧统一由 paintIsolationState 处理
    // （叠帧下会逐帧剪裁 / 上色）
    paintIsolationState();
    syncOrbitLock();
    updatePolyOverlay();
    renderSegmentList();
    const extra = stolen ? " · 覆盖 " + stolen + " 点" : "";
    toast(
      "分割 #" +
        seg.id +
        " · " +
        seg.groupName +
        "/" +
        seg.labelName +
        " · " +
        seg.pointCount.toLocaleString() +
        " 点" +
        (seg.frameCount > 1 ? "（" + seg.frameCount + " 帧）" : "") +
        extra +
        " · 默认删点，Shift 切换",
      3000,
    );
  }

  /**
   * 退出隔离编辑。
   * @param {{silent?: boolean}} [opts] silent=true 时不弹「已保存分割结果」
   *        （用于「点云被全部剔除，自动退出并删除记录」这类由调用方自己提示的场景）
   */
  function exitIsolation(opts) {
    const silent = !!(opts && opts.silent);
    // 退出前把增删结果写回记录
    syncSegFromIso();
    // 先清掉隔离状态，再统一重建几何与颜色
    polyMask = null;
    polyIso = null;
    polyDraft = [];
    polyHistory = [];
    activeSegmentId = null;
    isoModeAdd = true;
    segPointSet = new Set();
    polyLastClick = null;
    clearSegmentOutline();
    restoreIsolatedGeometry();
    // 退出后重新应用叠帧可见性（叠帧下仍然显示多帧）
    applyOverlapView();
    rebuildSegPointSet();
    // 关键：重新剔除仍处于隐藏状态的分割点，
    // 否则几何已还原为全量、而颜色数组仍按旧下标，会整体错位
    applyHiddenStripping();
    // 回到全景后重绘所有分割记录的颜色（叠帧下含多帧）
    repaintAllVisibleFrames();
    // 退出后：若仍选中标签则保持多边形工具，
    // 否则回浏览模式（可双击已分割点云重新编辑）
    if (getLabel(selectedLabelId)) setTool("polygon");
    else setTool("select");
    syncOrbitLock();
    updatePolyOverlay();
    renderSegmentList();
    saveNow(true);
    if (!silent) toast("已保存分割结果");
  }

  /**
   * 眼睛切换后的统一重建：
   * 被隐藏的分割点会从几何中剔除，视图中完全不显示。
   * （每帧的完整几何保存在 f.isoSaved，可随时还原）
   */
  function applyVisibilityAndRepaint() {
    if (polyIso) return; // 隔离编辑中不干扰
    applyHiddenStripping();
    // 剔除后重新给剩余可见分割染色（叠帧下需覆盖所有可见帧）
    rebuildSegPointSet();
    repaintAllVisibleFrames();
    if (typeof renderSegmentList === "function") renderSegmentList();
    // 叠帧下 activeOverlapFrames 可能比当前帧序号小，确保当前帧也重绘
    if (overlapActive()) repaintSegmentsOnCurrentFrame();
    // 隐藏状态变化后同步主视图多选示廓框
    refreshMultiSegBoxes();
  }

  /**
   * 按「当前隐藏状态」重建各帧几何：
   *   无隐藏          → 还原全量几何，geoIndexMap 置空
   *   有隐藏          → 从全量几何剔除隐藏点，并记录下标映射
   * 不负责重绘颜色（由调用方选择 repaintSegmentsOnCurrentFrame / repaintAllVisibleFrames）。
   */
  function applyHiddenStripping() {
    if (polyIso) return;
    const list = overlapActive()
      ? Array.from(
          new Set(activeOverlapFrames().concat([currentFrameIndex])),
        ).filter((i) => i >= 0 && i < frames.length)
      : [currentFrameIndex];
    // 统一走 stripHiddenPointsFor：它始终以 f.positions 为基准重建，
    // 不会因为反复调用而叠加剔除或错位
    list.forEach((fi) => {
      stripHiddenPointsFor(fi);
    });
  }

  /** 某条分割是否处于可见状态（行级 + 类别级） */
  function segVisible(seg) {
    if (!seg) return false;
    if (seg.hidden) return false;
    if (hiddenLabels.has(seg.labelName || "未分类")) return false;
    return true;
  }

  /** 把当前帧下所有分割的颜色在所有可见帧上重绘（叠帧模式下） */
  function repaintAllVisibleFrames() {
    if (!overlapActive()) {
      repaintSegmentsOnCurrentFrame();
      return;
    }
    const list = Array.from(
      new Set(activeOverlapFrames().concat([currentFrameIndex])),
    ).filter((i) => i >= 0 && i < frames.length);
    list.forEach((fi) => {
      const f = frames[fi];
      if (!f || !f.object) return;
      const attr = f.object.geometry.getAttribute("color");
      if (!attr) return;
      const arr = attr.array;
      const posAttr = f.object.geometry.getAttribute("position");
      const geoPos = posAttr ? posAttr.array : f.positions;
      // 默认高度着色
      paintCloudColors(geoPos, arr);
      // 下标转换（隐藏剔除后几何下标与全量不一致）
      const map = f.geoIndexMap || null;
      let reverse = null;
      if (map) {
        reverse = new Map();
        for (let g = 0; g < map.length; g++) reverse.set(map[g], g);
      }
      segmentList.forEach((seg) => {
        const vis = segVisible(seg);
        if (!vis && !unsegHighlight) return;
        const idxs = seg.framePoints && seg.framePoints[fi];
        if (!idxs || !idxs.length) return;
        const c = vis ? new THREE.Color(seg.color) : new THREE.Color("#4b5563");
        for (let k = 0; k < idxs.length; k++) {
          const orig = idxs[k];
          const gi = reverse ? reverse.get(orig) : orig;
          if (gi === undefined) continue;
          arr[gi * 3] = c.r;
          arr[gi * 3 + 1] = c.g;
          arr[gi * 3 + 2] = c.b;
        }
      });
      paintVerifyDiff(fi, arr);
      attr.needsUpdate = true;
    });
  }

  /** 渲染用户侧边栏的「分割记录」列表 */
  /** 被隐藏的标签类别（按 labelName），为后续「左侧眼睛隐藏」预留 */
  let hiddenLabels = new Set();

  /** 某类别是否处于隐藏态（组级） */
  function groupHidden(lName) {
    return hiddenLabels.has(lName);
  }

  // 眼睛图标（显示 / 隐藏）
  const EYE_OPEN_SVG =
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M1.5 8s2.4-4.3 6.5-4.3S14.5 8 14.5 8s-2.4 4.3-6.5 4.3S1.5 8 1.5 8z"/>' +
    '<circle cx="8" cy="8" r="1.9"/></svg>';
  const EYE_CLOSED_SVG =
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M2.2 5.1C1.8 5.6 1.5 8 1.5 8s2.4 4.3 6.5 4.3c1.2 0 2.2-.3 3.1-.8"/>' +
    '<path d="M13.8 10.9c.4-.5.7-2.9.7-2.9S12.1 3.7 8 3.7c-.9 0-1.7.2-2.4.5"/>' +
    '<path d="M2.8 2.8l10.4 10.4"/></svg>';

  /**
   * 渲染「分割记录」：按标签分组，每个标签下列出属于它的 ID 与点数。
   * 例：噪点 → #5 1,203 点 / #7 88 点
   */
  function renderSegmentList() {
    const box = $("segList");
    if (!box) return;
    // 叠帧标注的分割可能跨多帧：展示与参与帧有交集的分割
    const ovSet = new Set(
      overlapActive() ? activeOverlapFrames() : [currentFrameIndex],
    );
    ovSet.add(currentFrameIndex);
    const list = segmentList.filter((s) =>
      Object.keys(s.framePoints || {}).some((k) => ovSet.has(Number(k))),
    );
    if ($("segCount")) $("segCount").textContent = String(list.length);
    if (!list.length) {
      box.innerHTML = '<div class="seg-empty">本帧暂无分割</div>';
      return;
    }

    // 按标签分组
    const tree = new Map();
    list.forEach((s) => {
      const l = s.labelName || "未分类";
      if (!tree.has(l)) tree.set(l, []);
      tree.get(l).push(s);
    });
    // 按标签表顺序排序，未知标签放末尾
    const lKeys = [...tree.keys()].sort((a, b) => {
      const ia = DEFAULT_LABELS.findIndex((x) => x.name === a);
      const ib = DEFAULT_LABELS.findIndex((x) => x.name === b);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    });

    const html = lKeys
      .map((lName) => {
        const segs = tree.get(lName).slice().sort((a, b) => a.id - b.id);
        const lbl = DEFAULT_LABELS.find((x) => x.name === lName);
        const color = lbl ? lbl.color : (segs[0] && segs[0].color) || "#999";
        const rows = segs
          .map((s) => {
            // 单帧视图下显示「本帧点数」，与「删除只影响当前帧」的口径一致；
            // 叠帧下仍显示整条记录的总点数。
            const localArr = s.framePoints && s.framePoints[currentFrameIndex];
            const shownN = overlapActive()
              ? s.pointCount
              : localArr
                ? localArr.length
                : s.pointCount;
            return (
              '<div class="seg-row' +
              (s.id === activeSegmentId ? " on" : "") +
              (s.id === segBoxSegId ? " box-on" : "") +
              (selectedSegIds.has(s.id) ? " pick-on" : "") +
              (s.hidden ? " hidden-seg" : "") +
              '" data-seg="' +
              s.id +
              '" style="--sc:' +
              s.color +
              '" title="' +
              lName +
              (s.frameCount > 1
                ? " · 共 " +
                  s.pointCount.toLocaleString() +
                  " 点 · " +
                  s.frameCount +
                  " 帧"
                : "") +
              '">' +
              '<span class="seg-row-id">#' +
              s.id +
              "</span>" +
              '<span class="seg-row-pts">' +
              shownN.toLocaleString() +
              " 点</span>" +
              (s.frameCount > 1
                ? '<span class="seg-row-frames">' + s.frameCount + " 帧</span>"
                : "") +
              '<button type="button" class="seg-eye" data-eye="' +
              s.id +
              '" title="显示/隐藏">' +
              (s.hidden ? EYE_CLOSED_SVG : EYE_OPEN_SVG) +
              "</button>" +
              '<button type="button" class="seg-row-del" data-del="' +
              s.id +
              '" title="删除">✕</button>' +
              "</div>"
            );
          })
          .join("");
        return (
          '<div class="seg-group' +
          (groupHidden(lName) ? " hidden-group" : "") +
          (segs.length && segs.every((s) => selectedSegIds.has(s.id))
            ? " pick-on"
            : "") +
          '">' +
          '<div class="seg-group-head">' +
          '<span class="seg-group-dot" style="background:' +
          color +
          '"></span>' +
          '<span class="seg-group-name">' +
          lName +
          "</span>" +
          '<span class="seg-group-n">' +
          segs.length +
          "</span>" +
          '<button type="button" class="seg-eye seg-eye-group" data-eye-group="' +
          lName +
          '" title="显示/隐藏该类别">' +
          (groupHidden(lName) ? EYE_CLOSED_SVG : EYE_OPEN_SVG) +
          "</button>" +
          "</div>" +
          rows +
          "</div>"
        );
      })
      .join("");

    box.innerHTML = html;
    box.querySelectorAll("[data-seg]").forEach((el) => {
      const sid = Number(el.getAttribute("data-seg"));
      el.onclick = (e) => {
        e.stopPropagation();
        // Shift / Ctrl / Cmd：切换多选，不画示廓框
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          if (selectedSegIds.has(sid)) selectedSegIds.delete(sid);
          else selectedSegIds.add(sid);
          updateMergeInfo();
          renderSegmentList();
          return;
        }
        // 普通单击：单选该行 + 显示示廓框（保持原有行为）
        selectedSegIds = new Set([sid]);
        updateMergeInfo();
        if (segBoxSegId === sid) {
          // 再次点击同一个：关闭示廓框
          clearSegmentOutline();
        } else {
          showSegmentOutline(sid, { jumpFrame: true, focus: false });
        }
        renderSegmentList();
      };
      // 双击：不做任何操作（防止浏览器默认选中/冒泡）
      el.ondblclick = (e) => {
        e.stopPropagation();
        e.preventDefault();
      };
    });
    box.querySelectorAll("[data-del]").forEach((el) => {
      el.onclick = (e) => {
        e.stopPropagation();
        deleteSegment(Number(el.getAttribute("data-del")));
      };
    });
    // 眼睛：行级显示/隐藏（此处只切换状态与图标）
    box.querySelectorAll("[data-eye]").forEach((el) => {
      el.onclick = (e) => {
        e.stopPropagation();
        const sid = Number(el.getAttribute("data-eye"));
        const s = segmentList.find((x) => x.id === sid);
        if (!s) return;
        pushUndo((s.hidden ? "显示" : "隐藏") + "分割 #" + sid);
        s.hidden = !s.hidden;
        applyVisibilityAndRepaint();
        renderSegmentList();
      };
    });
    // 眼睛：类别级显示/隐藏
    box.querySelectorAll("[data-eye-group]").forEach((el) => {
      el.onclick = (e) => {
        e.stopPropagation();
        const lName = el.getAttribute("data-eye-group");
        pushUndo((hiddenLabels.has(lName) ? "显示" : "隐藏") + "类别「" + lName + "」");
        if (hiddenLabels.has(lName)) hiddenLabels.delete(lName);
        else hiddenLabels.add(lName);
        applyVisibilityAndRepaint();
        renderSegmentList();
      };
    });
    // 分组标题：单击整组选中，Shift 叠加或移除整组（用于「合并选中」）
    box.querySelectorAll(".seg-group-head").forEach((head) => {
      head.onclick = (e) => {
        if (e.target.closest && e.target.closest("[data-eye-group]")) return;
        e.stopPropagation();
        const group = head.parentElement;
        const ids = Array.from(group.querySelectorAll("[data-seg]")).map((el) =>
          Number(el.getAttribute("data-seg")),
        );
        if (!ids.length) return;
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          const allOn = ids.every((id) => selectedSegIds.has(id));
          ids.forEach((id) => {
            if (allOn) selectedSegIds.delete(id);
            else selectedSegIds.add(id);
          });
        } else {
          selectedSegIds = new Set(ids);
        }
        updateMergeInfo();
        renderSegmentList();
      };
    });
    updateMergeInfo();
    updateUndoButton(); // 分割记录刷新时同步「撤回」按钮可用状态
  }

  // ===================== 标签 / 分割记录合并 =====================
  /** 更新右栏「已选 N 条」提示 */
  function updateMergeInfo() {
    const el = $("mergeSelInfo");
    if (!el) return;
    const live = new Set(segmentList.map((s) => s.id));
    const n = Array.from(selectedSegIds).filter((id) => live.has(id)).length;
    el.textContent =
      "已选 " +
      n +
      " 条分割" +
      (selectedLabelIds.size ? " · " + selectedLabelIds.size + " 类" : "") +
      (mergeCrossLabel ? " · 跨类别融合" : " · 按类别分别合并");
    // 主视图多选示廓框与列表多选保持同步
    refreshMultiSegBoxes();
  }

  /**
   * 当前合并操作的帧作用域：
   *  - 叠帧模式（多帧同时可见）：null，表示跨帧合并，保持原有行为；
   *  - 单帧模式：currentFrameIndex，合并严格限制在当前帧，其他帧不受影响。
   */
  function mergeScopeFrame() {
    return overlapActive() ? null : currentFrameIndex;
  }

  /**
   * 按合并方式收集参与的分割 id。
   * scopeFi 为数字时，只纳入覆盖该帧的记录（单帧合并）。
   */
  function mergeCandidateIds(mode, scopeFi) {
    const inScope = (s) =>
      scopeFi == null || segHasFrame(s, scopeFi);
    if (mode === "all")
      return segmentList.filter(inScope).map((s) => s.id);
    if (mode === "visible")
      return segmentList.filter((s) => inScope(s) && segVisible(s)).map((s) => s.id);
    // selected：行/分组多选 + 语义标签类别多选，取并集
    const ids = new Set(selectedSegIds);
    if (selectedLabelIds.size) {
      segmentList.forEach((s) => {
        if (inScope(s) && selectedLabelIds.has(s.labelId)) ids.add(s.id);
      });
    }
    // 单帧模式下，直接点选的 id 也必须覆盖当前帧才参与
    if (scopeFi != null) {
      Array.from(ids).forEach((id) => {
        const s = segmentList.find((x) => x.id === id);
        if (!s || !inScope(s)) ids.delete(id);
      });
    }
    return Array.from(ids);
  }

  /** 合并结果的归属标签：仅在「跨类别融合」时使用，优先当前标签 */
  function mergeTargetLabel(picked) {
    const cur = getLabel(selectedLabelId);
    if (cur) return cur;
    const first = picked.slice().sort((a, b) => a.id - b.id)[0];
    return labelFromSegment(first);
  }

  /** 从一条记录还原标签描述（导入数据可能带未知 labelId） */
  function labelFromSegment(s) {
    return (
      getLabel(s.labelId) || {
        id: s.labelId,
        name: s.labelName || "未分类",
        color: s.color || "#5eead4",
      }
    );
  }

  /** 同类别分组时沿用该组自身的类别，绝不套用当前绘制标签 */
  function groupLabelOf(group) {
    return labelFromSegment(group.slice().sort((a, b) => a.id - b.id)[0]);
  }

  /**
   * 对一组分割逐帧取点下标并集，过滤越界下标；返回 { fp, total }。
   * scopeFi 为数字时只取该帧的点（单帧合并），其余帧完全跳过。
   */
  function unionFramePoints(group, scopeFi) {
    const frameSets = new Map();
    group.forEach((s) => {
      Object.keys(s.framePoints || {}).forEach((k) => {
        const fi = Number(k);
        if (!Number.isInteger(fi) || fi < 0 || fi >= frames.length) return;
        if (scopeFi != null && fi !== scopeFi) return; // 单帧合并：跳过其他帧
        const f = frames[fi];
        const max = f && f.positions ? f.positions.length / 3 : 0;
        if (!max) return;
        if (!frameSets.has(fi)) frameSets.set(fi, new Set());
        const set = frameSets.get(fi);
        const arr = s.framePoints[k] || [];
        for (let i = 0; i < arr.length; i++) {
          const idx = Number(arr[i]);
          if (Number.isInteger(idx) && idx >= 0 && idx < max) set.add(idx);
        }
      });
    });
    const fp = {};
    let total = 0;
    frameSets.forEach((set, fi) => {
      if (!set.size) return;
      fp[fi] = Array.from(set).sort((a, b) => a - b);
      total += set.size;
    });
    return { fp: fp, total: total };
  }

  /**
   * 合并参与记录：
   *   - 默认按 labelId 分组：每个类别内部各自合并、各自生成新 segSeq ID，
   *     结果保留该类别，别的类别不会被并进当前绘制标签
   *   - 勾选「跨类别融合」时才把所有参与记录合成一条，归入当前语义标签
   *   - 单帧模式默认：候选、点集、原记录剥离都严格限制在当前帧——
   *     跨帧记录只在当前帧被合并，其他帧的点留在原记录（原 ID 不变），互不影响；
   *   - 叠帧模式：合并跨所有相关帧（同一新 ID 在各帧各自有点集，帧间不混点），
   *     原记录整条删除。
   *   - 组内少于 2 条的类别保持不变；结果强制可见
   */
  function mergeSegments(mode) {
    if (isoActive()) {
      toast("请先退出隔离编辑，再执行合并", 2200);
      return;
    }
    // 单帧模式：合并只作用于当前帧；叠帧模式：维持跨帧合并
    const scopeFi = mergeScopeFrame();
    const idSet = new Set(mergeCandidateIds(mode, scopeFi));
    const picked = segmentList.filter((s) => idSet.has(s.id));
    if (picked.length < 2) {
      toast(
        mode === "visible"
          ? "可见分割不足 2 条，无法合并"
          : mode === "selected"
            ? "请先选中至少 2 条分割（Shift+单击可多选）"
            : "分割不足 2 条，无法合并",
        2400,
      );
      return;
    }

    // 分组：默认按标签类别；跨类别融合时全部丢进同一个桶
    const buckets = new Map();
    picked.forEach((s) => {
      const key = mergeCrossLabel
        ? "*"
        : s.labelId != null
          ? "id:" + s.labelId
          : "name:" + (s.labelName || "未分类");
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(s);
    });
    // 组内只有 1 条的类别保持不变，不无谓地换 ID
    const groups = Array.from(buckets.values()).filter((g) => g.length >= 2);
    if (!groups.length) {
      toast(
        mergeCrossLabel
          ? "参与记录不足 2 条，无法合并"
          : "没有任何类别含 2 条及以上可合并记录（单条类别保持不变）",
        2800,
      );
      return;
    }

    const oldIds = new Set();
    const added = [];
    let grandTotal = 0;
    groups.forEach((group) => {
      const u = unionFramePoints(group, scopeFi);
      if (!u.total) return; // 该组无有效点：保留原记录不删除
      const label = mergeCrossLabel
        ? mergeTargetLabel(group)
        : groupLabelOf(group);
      const grp = LABEL_GROUPS.find((g) => g.id === label.group);
      const frameIdxs = Object.keys(u.fp).map(Number).sort((a, b) => a - b);
      segSeq += 1;
      added.push({
        id: segSeq,
        labelId: label.id != null ? label.id : group[0].labelId,
        labelName: label.name,
        groupName: grp ? grp.name : group[0].groupName || "未分类",
        color: label.color,
        framePoints: u.fp,
        frameCount: frameIdxs.length,
        pointCount: u.total,
        frameIndex: frameIdxs[0],
        hidden: false,
      });
      group.forEach((s) => oldIds.add(s.id));
      grandTotal += u.total;
    });
    if (!added.length) {
      toast("所选分割没有有效点，未合并", 2200);
      return;
    }

    pushUndo("合并分割（" + oldIds.size + " 条）");
    if (scopeFi == null) {
      // 叠帧模式：整条删除原记录（原有跨帧行为）
      segmentList = segmentList.filter((s) => !oldIds.has(s.id));
    } else {
      // 单帧模式：只从原记录剥离当前帧的点。
      // 其他帧仍持有点的记录保留原 ID，仅更新统计字段——其他帧完全不受影响。
      segmentList = segmentList
        .map((s) => {
          if (!oldIds.has(s.id)) return s;
          const fp = s.framePoints || {};
          if (!fp[scopeFi] || !fp[scopeFi].length) return s;
          const rest = {};
          Object.keys(fp).forEach((k) => {
            if (Number(k) !== scopeFi && fp[k] && fp[k].length) rest[k] = fp[k];
          });
          const restKeys = Object.keys(rest)
            .map(Number)
            .sort((a, b) => a - b);
          if (!restKeys.length) return null; // 已无其他帧的点：整条删除
          let total = 0;
          restKeys.forEach((k) => (total += rest[k].length));
          return Object.assign({}, s, {
            framePoints: rest,
            frameCount: restKeys.length,
            pointCount: total,
            frameIndex: restKeys[0],
          });
        })
        .filter(Boolean);
    }
    segmentList.push.apply(segmentList, added);
    if (segBoxSegId != null && oldIds.has(segBoxSegId)) clearSegmentOutline();
    if (activeSegmentId != null && oldIds.has(activeSegmentId))
      activeSegmentId = null;
    selectedSegIds.clear();
    selectedLabelIds.clear();
    renderLabelGrid(); // 清掉标签下拉里的多选高亮
    // 合并结果必须可见：只解除真正生成了结果的类别的组级隐藏
    added.forEach((m) => hiddenLabels.delete(m.labelName));

    applyVisibilityAndRepaint();
    rebuildSegPointSet();
    renderSegmentList();
    updateMergeInfo();
    saveNow(true);
    refreshUI();
    toast(
      (mergeCrossLabel
        ? "已跨类别融合 " + oldIds.size + " 条 → "
        : "已按 " + added.length + " 个类别分别合并 → ") +
        added.map((m) => "#" + m.id).join(" ") +
        " · " +
        grandTotal.toLocaleString() +
        " 点",
      3200,
    );
  }

  // ===================== 结果导出 / 导入 =====================
  /** 导出文件格式版本 */
  const EXPORT_VERSION = 1;

  /** 测量当前数据量（供导出前提示） */
  function exportStats() {
    const segs = segmentList.length;
    let pts = 0;
    segmentList.forEach((s) => {
      pts += s.pointCount || 0;
    });
    return { segs: segs, pts: pts };
  }

  /** 构造导出对象 */
  function buildExportData() {
    const segs = segmentList.map((s) => ({
      id: s.id,
      labelId: s.labelId,
      labelName: s.labelName,
      groupName: s.groupName,
      color: s.color,
      frameCount: s.frameCount,
      pointCount: s.pointCount,
      hidden: !!s.hidden,
      ignored: isIgnoredSegment(s),
      framePoints: s.framePoints,
    }));
    const totalPts = segs.reduce((n, s) => n + (s.pointCount || 0), 0);
    const ignoredPts = segs.reduce(
      (n, s) => n + (s.ignored ? s.pointCount || 0 : 0),
      0,
    );
    // 各帧名称，便于导入时校验帧序
    return {
      format: "3d-pointcloud-segmentation",
      version: EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      annotator: annotator || "",
      frameNames: frames.map((f) => f.name),
      segSeq: segSeq,
      segmentCount: segs.length,
      pointCount: totalPts,
      validPointCount: totalPts - ignoredPts,
      ignoredPointCount: ignoredPts,
      labels: DEFAULT_LABELS.map((l) => ({
        id: l.id,
        name: l.name,
        color: l.color,
        ignored: !!l.ignored,
      })),
      segments: segs,
    };
  }

  /** 导出为 JSON 文件 */
  function exportResults() {
    if (!segmentList.length) {
      toast("没有可导出的分割记录", 2000);
      return;
    }
    const data = buildExportData();
    const text = JSON.stringify(data, null, 2);
    const blob = new Blob([text], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const ts = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const stamp =
      ts.getFullYear() +
      pad(ts.getMonth() + 1) +
      pad(ts.getDate()) +
      "_" +
      pad(ts.getHours()) +
      pad(ts.getMinutes()) +
      pad(ts.getSeconds());
    a.href = url;
    a.download = "segmentation_" + stamp + ".json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast(
      "已导出 " +
        data.segmentCount +
        " 条分割、" +
        data.validPointCount.toLocaleString() +
        " 有效点" +
        (data.ignoredPointCount
          ? "（忽略 " + data.ignoredPointCount.toLocaleString() + " 点）"
          : ""),
      2600,
    );
  }

  /** 校验并解析导入文件 */
  function parseImportData(text) {
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      throw new Error("文件不是合法的 JSON");
    }
    if (!data || typeof data !== "object") throw new Error("文件内容为空");
    if (data.format && data.format !== "3d-pointcloud-segmentation") {
      throw new Error("不是分割结果文件");
    }
    if (!Array.isArray(data.segments)) throw new Error("缺少 segments 字段");
    // 帧数校验
    const fileFrameCount = Array.isArray(data.frameNames) ? data.frameNames.length : 0;
    if (fileFrameCount && frames.length && fileFrameCount !== frames.length) {
      throw new Error(
        "帧数不匹配：文件 " +
          fileFrameCount +
          " 帧，当前 " +
          frames.length +
          " 帧",
      );
    }
    return data;
  }

  /** 把导入数据应用到当前会话 */
  function applyImportData(data, mode) {
    // mode: "replace" | "merge"
    const maxPt = frames.length ? frames[0].positions.length / 3 : 0;
    const imported = [];
    let skipped = 0;
    data.segments.forEach((s) => {
      if (!s || typeof s !== "object") {
        skipped++;
        return;
      }
      const fp = {};
      const raw = s.framePoints;
      if (raw && typeof raw === "object") {
        Object.keys(raw).forEach((k) => {
          const fi = Number(k);
          const arr = raw[k];
          if (!Number.isInteger(fi) || fi < 0 || fi >= frames.length) return;
          if (!Array.isArray(arr) || !arr.length) return;
          // 下标越界保护
          const framePts = frames[fi] ? frames[fi].positions.length / 3 : maxPt;
          const clean = arr.filter(
            (i) => Number.isInteger(i) && i >= 0 && i < framePts,
          );
          if (clean.length) fp[fi] = clean;
        });
      } else if (Array.isArray(s.indices) && Number.isInteger(s.frameIndex)) {
        // 兼容旧格式
        if (s.frameIndex >= 0 && s.frameIndex < frames.length && s.indices.length) {
          fp[s.frameIndex] = s.indices.slice();
        }
      }
      const ids = Object.keys(fp)
        .map(Number)
        .sort((a, b) => a - b);
      if (!ids.length) {
        skipped++;
        return;
      }
      let total = 0;
      ids.forEach((fi) => (total += fp[fi].length));
      // 标签信息：优先用 labelId 匹配当前标签表
      let label = getLabel(s.labelId);
      if (!label && s.labelName) {
        label = DEFAULT_LABELS.find((l) => l.name === s.labelName) || null;
      }
      const grp = label ? LABEL_GROUPS.find((g) => g.id === label.group) : null;
      imported.push({
        id: 0, // 稍后分配
        labelId: label ? label.id : s.labelId != null ? s.labelId : null,
        labelName: label ? label.name : s.labelName || "未分类",
        groupName: grp ? grp.name : s.groupName || "未分类",
        color: label ? label.color : s.color || "#5eead4",
        framePoints: fp,
        frameCount: ids.length,
        pointCount: total,
        frameIndex: ids[0],
        hidden: !!s.hidden,
      });
    });

    if (!imported.length) {
      toast(
        "没有可导入的有效分割" +
          (skipped ? "（跳过 " + skipped + " 条）" : ""),
        2600,
      );
      return false;
    }

    pushUndo(mode === "replace" ? "覆盖导入分割" : "追加导入分割");
    if (mode === "replace") {
      segmentList = [];
      segSeq = 0;
    }
    // 分配 ID：追加在现有最大 ID 之后
    imported.forEach((seg) => {
      segSeq += 1;
      seg.id = segSeq;
      segmentList.push(seg);
    });

    rebuildSegPointSet();
    repaintAllVisibleFrames();
    renderSegmentList();
    scheduleSave();
    refreshUI();
    const totalPts = imported.reduce((n, s) => n + s.pointCount, 0);
    toast(
      "已导入 " +
        imported.length +
        " 条分割、" +
        totalPts.toLocaleString() +
        " 点" +
        (skipped ? "，跳过 " + skipped + " 条无效记录" : ""),
      3000,
    );
    return true;
  }

  /** 读取用户选择的导入文件 */
  function handleImportFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = parseImportData(String(reader.result));
        const hasExisting = segmentList.length > 0;
        const stats =
          data.segments.length +
          " 条分割（" +
          (data.pointCount != null
            ? data.pointCount.toLocaleString()
            : data.segments.reduce((n, s) => n + (s.pointCount || 0), 0).toLocaleString()) +
          " 点）";
        if (hasExisting) {
          // 已有数据：询问是覆盖还是追加
          openModal({
            title: "导入分割结果",
            body:
              '<p style="line-height:1.7">文件包含 <b>' +
              stats +
              "</b>。<br/>当前已有 <b>" +
              segmentList.length +
              " 条</b>分割记录，请选择导入方式：</p>",
            foot:
              '<button type="button" class="btn ghost" data-modal-act="close">取消</button>' +
              '<button type="button" class="btn ghost" data-import="merge">追加</button>' +
              '<button type="button" class="btn primary" data-import="replace">覆盖</button>',
          });
          setTimeout(() => {
            document.querySelectorAll("[data-import]").forEach((btn) => {
              btn.onclick = () => {
                const mode = btn.getAttribute("data-import");
                closeModal();
                applyImportData(data, mode);
              };
            });
          }, 0);
        } else {
          applyImportData(data, "replace");
        }
      } catch (err) {
        toast("导入失败：" + err.message, 3600);
      }
    };
    reader.onerror = () => toast("文件读取失败", 2600);
    reader.readAsText(file);
  }

  /** 清空所有分割记录 */
  function clearAllSegments() {
    if (!segmentList.length) return;
    pushUndo("清空全部分割");
    segmentList = [];
    segSeq = 0;
    rebuildSegPointSet();
    repaintAllVisibleFrames();
    renderSegmentList();
    scheduleSave();
    refreshUI();
  }

  // ===================== 全局撤回（撤销上一步） =====================
  /**
   * 快照式撤销：在每次「即将改变分割状态」前压入一份变更前快照。
   * framePoints 的点下标数组逐帧 slice，避免后续 syncSegFromIso 覆盖历史。
   */
  function cloneSegmentState() {
    return {
      segments: segmentList.map((s) => {
        const fp = {};
        Object.keys(s.framePoints || {}).forEach((k) => {
          const arr = s.framePoints[k];
          if (arr && arr.length) fp[k] = Array.prototype.slice.call(arr);
        });
        return {
          id: s.id,
          labelId: s.labelId,
          labelName: s.labelName,
          groupName: s.groupName,
          color: s.color,
          hidden: !!s.hidden,
          framePoints: fp,
          frameCount: s.frameCount,
          pointCount: s.pointCount,
          frameIndex: s.frameIndex,
        };
      }),
      segSeq,
      hiddenLabels: Array.from(hiddenLabels),
      selectedSegIds: Array.from(selectedSegIds),
      selectedLabelIds: Array.from(selectedLabelIds),
    };
  }

  /** 记录一步操作前的状态；返回后可再用 cancelUndo() 撤掉这步空记录 */
  function pushUndo(label) {
    undoStack.push({ label, state: cloneSegmentState() });
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    updateUndoButton();
  }

  function cancelUndo() {
    undoStack.pop();
    updateUndoButton();
  }

  /** 换数据源时点下标会失效，历史必须整体作废 */
  function resetUndo() {
    undoStack = [];
    updateUndoButton();
  }

  function undoLast() {
    // 隔离编辑中优先用细粒度撤销（上一次增/删点）
    if (polyIso && polyHistory.length) {
      undoIsoEdit();
      updateUndoButton();
      return;
    }
    if (!undoStack.length) {
      toast("没有可撤回的操作", 1800);
      return;
    }
    if (polyIso) exitIsolation(); // 先收尾，避免隔离几何残留
    const snap = undoStack.pop();
    segmentList = snap.state.segments;
    segSeq = snap.state.segSeq;
    hiddenLabels = new Set(snap.state.hiddenLabels);
    selectedSegIds = new Set(snap.state.selectedSegIds);
    selectedLabelIds = new Set(snap.state.selectedLabelIds);
    activeSegmentId = null;
    clearSegmentOutline();
    renderLabelGrid();
    applyVisibilityAndRepaint();
    rebuildSegPointSet();
    repaintAllVisibleFrames();
    renderSegmentList();
    updateMergeInfo();
    refreshUI();
    saveNow(true);
    updateUndoButton();
    toast("已撤回：" + snap.label, 2200);
  }

  function updateUndoButton() {
    const btn = $("btnUndo");
    if (!btn) return;
    const isoEdit = !!polyIso && polyHistory.length > 0;
    btn.disabled = !undoStack.length && !isoEdit;
    btn.title =
      (isoEdit
        ? "撤销上一次增删点"
        : undoStack.length
          ? "撤回「" + undoStack[undoStack.length - 1].label + "」"
          : "暂无可撤回的操作") + "（Ctrl / ⌘ + Z）";
  }

  // ===================== 模糊校验（与标准答案比对） =====================
  /**
   * 设计要点
   *  - 不要求分割记录的 ID / 条数 / 拆分方式一致：主分是「逐点类别」，
   *    辅助诊断是「实例级 IoU 匹配」，两者都不依赖记录编号。
   *  - 一次逐点遍历同时累加 类别混淆矩阵 与 GT×标注 实例共现矩阵，
   *    复杂度 O(点数)，N 条记录 × M 条记录 不需要两两求交集。
   *  - 模糊项：类别大类容错、空间边界容差、忽略类豁免、实例 IoU 阈值、
   *    最小实例点数。严格分与宽松分并列输出，不互相覆盖。
   */
  const VERIFY_DEFAULTS = {
    iouThreshold: 0.5,
    tolerance: 0,
    ignoreIgnored: true,
    softGroup: false,
    minInstancePts: 50,
    /** 通过线：正确率 ≥ 90% 判定通过；passMetric 决定「正确率」取哪个口径 */
    passLine: 90,
    passMetric: "accuracy",
  };
  let verifyOpts = Object.assign({}, VERIFY_DEFAULTS);
  /** 用户上传的标准答案 / 待校验答案（不落盘，仅本次会话有效） */
  let gtUploaded = null;
  let predUploaded = null;
  /** 内置标准答案缓存 */
  let gtBuiltin = null;
  /** 最近一次结果（含差异标记，供视图高亮） */
  let verifyResult = null;
  let verifyDiffHighlight = false;
  const VERIFY_DIFF_COLORS = ["#ef4444", "#f97316", "#a855f7", "#64748b"];

  /** 按需注入 ground_truth.js（script 标签在 file:// 下也能加载） */
  function loadBuiltinGroundTruth() {
    if (gtBuiltin) return Promise.resolve(gtBuiltin);
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "./data/ground_truth.js";
      s.onload = () => {
        const d = window.GROUND_TRUTH;
        if (!d || !Array.isArray(d.segments)) {
          reject(new Error("内置标准答案格式错误"));
          return;
        }
        gtBuiltin = d;
        resolve(d);
      };
      s.onerror = () =>
        reject(new Error("未找到 ground_truth.js，可改用「上传标准答案」"));
      document.head.appendChild(s);
    });
  }

  /** RLE token（数字或 [start,end]）展开为下标数组 */
  function expandRleTokens(tokens) {
    let n = 0;
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      n += Array.isArray(t) ? Math.max(0, t[1] - t[0] + 1) : 1;
    }
    const out = new Uint32Array(n);
    let p = 0;
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (Array.isArray(t)) {
        for (let v = t[0]; v <= t[1]; v++) out[p++] = v;
      } else {
        out[p++] = t;
      }
    }
    return out;
  }

  /** 普通下标数组 → 去重排序的 Uint32Array */
  function toIndexArray(arr) {
    const clean = [];
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (Number.isInteger(v) && v >= 0) clean.push(v);
    }
    const a = Uint32Array.from(clean);
    a.sort(); // TypedArray.sort 默认按数值
    let w = 0;
    for (let i = 0; i < a.length; i++)
      if (i === 0 || a[i] !== a[i - 1]) a[w++] = a[i];
    return a.subarray(0, w);
  }

  /** 把「导出 JSON / 内置 GT / 当前 segmentList」规范成统一结构 */
  function normalizeAnswer(data) {
    const segs = (data && Array.isArray(data.segments) ? data.segments : []).map(
      (s, i) => {
        const isRle = !s.framePoints && !!s.framePointsRle;
        const raw = s.framePoints || s.framePointsRle || {};
        const fp = {};
        Object.keys(raw).forEach((k) => {
          const fi = Number(k);
          if (!Number.isInteger(fi) || fi < 0) return;
          const v = raw[k];
          if (!Array.isArray(v) || !v.length) return;
          fp[fi] = isRle ? expandRleTokens(v) : toIndexArray(v);
        });
        let pts = 0;
        Object.keys(fp).forEach((k) => (pts += fp[k].length));
        return {
          id: s.id != null ? s.id : i + 1,
          labelId: s.labelId,
          labelName: s.labelName || "",
          fp: fp,
          pointCount: pts,
          frameCount: Object.keys(fp).length,
        };
      },
    );
    return {
      frameNames: Array.isArray(data && data.frameNames)
        ? data.frameNames.slice()
        : [],
      labels: Array.isArray(data && data.labels) ? data.labels : [],
      segments: segs,
      source: (data && (data.source || data.exportedAt)) || "",
    };
  }

  /** 当前工作区的标注作为「待校验答案」 */
  function currentAnswer() {
    return normalizeAnswer({
      frameNames: frames.map((f) => f.name),
      labels: DEFAULT_LABELS,
      segments: segmentList,
      source: "当前标注",
    });
  }

  /** 合并标签表：以项目标签为准，补上答案文件里额外的类别 */
  function verifyClassTable(gtLabels, predLabels) {
    const byId = new Map(); // labelId -> code (1..C)
    const info = new Map(); // code -> {id,name,ignored,group}
    const add = (l) => {
      if (!l || l.id == null) return;
      const id = Number(l.id);
      if (!Number.isInteger(id) || id <= 0) return;
      if (byId.has(id)) {
        if (l.ignored) {
          const old = info.get(byId.get(id));
          if (old) old.ignored = true;
        }
        return;
      }
      const code = byId.size + 1;
      byId.set(id, code);
      info.set(code, {
        id: id,
        name: l.name || "类别" + id,
        ignored: !!l.ignored,
        group: l.group || "",
      });
    };
    DEFAULT_LABELS.forEach(add);
    (gtLabels || []).forEach(add);
    (predLabels || []).forEach(add);
    return { byId: byId, info: info, count: byId.size };
  }

  function classCodeOf(seg, table, unknowns) {
    if (table.byId.has(seg.labelId)) return table.byId.get(seg.labelId);
    let found = 0;
    table.info.forEach((v, code) => {
      if (!found && v.name === seg.labelName) found = code;
    });
    if (!found && seg.labelName) {
      unknowns.add(String(seg.labelId) + ":" + seg.labelName);
    }
    return found;
  }

  /** 帧对齐：按帧名映射（不强制顺序），同时找当前 frames 里的实体帧用于取坐标 */
  function alignVerifyFrames(gt, pred, warnings) {
    const curNames = frames.map((f) => f.name);
    const gtNames = gt.frameNames || [];
    const prNames = pred.frameNames || [];
    // 换了点云数据源后，旧标准答案会按帧序静默对齐成一份无意义的分数，必须显式警告
    if (
      gtNames.length &&
      prNames.length &&
      !gtNames.some((n) => n && prNames.indexOf(n) >= 0)
    ) {
      warnings.push(
        "⚠ 标准答案与待校验答案的帧名完全不一致（" +
          (gtNames[0] || "?") +
          " ↔ " +
          (prNames[0] || "?") +
          "）：目前是按顺序强行对齐，评分结果无效。请确认两份答案来自同一批点云；" +
          "若刚替换过内置点云，需重新生成 ground_truth.js",
      );
    }
    if (
      gtNames.length &&
      curNames.length &&
      !gtNames.some((n) => n && curNames.indexOf(n) >= 0)
    ) {
      warnings.push(
        "当前视图点云与标准答案帧名不匹配，错误点无法在 3D 视图中定位（离线批改的数值仍可计算）",
      );
    }
    const gtCount = gt.frameNames.length || maxFrameKey(gt) + 1;
    const predCount = pred.frameNames.length || maxFrameKey(pred) + 1;
    if (gtCount !== predCount) {
      warnings.push(
        "帧数不一致：标准答案 " + gtCount + " 帧，待校验 " + predCount + " 帧，仅比对可配对的帧",
      );
    }
    const pairs = [];
    const usedP = new Set();
    for (let g = 0; g < gtCount; g++) {
      const name = gt.frameNames[g] || "";
      let p = name ? pred.frameNames.indexOf(name) : -1;
      if (p < 0) p = g < predCount ? g : -1; // 无帧名时按顺序对齐
      if (p < 0 || usedP.has(p)) continue;
      usedP.add(p);
      let curFi = name ? curNames.indexOf(name) : -1;
      if (curFi < 0 && !name) curFi = g < frames.length ? g : -1;
      const f = curFi >= 0 ? frames[curFi] : null;
      let n = f && f.positions ? f.positions.length / 3 : 0;
      if (!n) {
        n = Math.max(
          maxIndexAt(gt, g) + 1,
          maxIndexAt(pred, p) + 1,
        );
        warnings.push("「" + (name || "帧 " + (g + 1)) + "」未加载点云，按答案中的下标范围评估（无法做空间容差）");
      }
      if (n > 0)
        pairs.push({
          gFi: g,
          pFi: p,
          curFi: curFi,
          name: name || "帧 " + (g + 1),
          n: n,
        });
    }
    if (!pairs.length) warnings.push("没有可配对的帧，无法校验");
    return pairs;
  }

  function maxFrameKey(ans) {
    let m = -1;
    ans.segments.forEach((s) =>
      Object.keys(s.fp).forEach((k) => (m = Math.max(m, Number(k) || 0))),
    );
    return m;
  }
  function maxIndexAt(ans, fi) {
    let m = -1;
    ans.segments.forEach((s) => {
      const a = s.fp[fi];
      if (a && a.length) m = Math.max(m, a[a.length - 1]);
    });
    return m;
  }

  /** 体素 key（容差半径即体素边长） */
  function voxelKey(pos, i, r) {
    return (
      Math.floor(pos[i * 3] / r) +
      "," +
      Math.floor(pos[i * 3 + 1] / r) +
      "," +
      Math.floor(pos[i * 3 + 2] / r)
    );
  }

  /**
   * 主计算。返回报告对象；result.diff[curFi] 是逐点差异标记
   * 0 正常 / 1 类别错标 / 2 漏标 / 3 多标 / 4 忽略区误标
   */
  function computeFuzzyVerify(gt, pred, opts) {
    const warnings = [];
    const unknowns = new Set();
    const table = verifyClassTable(gt.labels, pred.labels);
    const C = table.count;
    const G = gt.segments.length;
    const P = pred.segments.length;
    const gtCode = new Uint8Array(G);
    const prCode = new Uint8Array(P);
    for (let i = 0; i < G; i++)
      gtCode[i] = classCodeOf(gt.segments[i], table, unknowns);
    for (let i = 0; i < P; i++)
      prCode[i] = classCodeOf(pred.segments[i], table, unknowns);
    if (unknowns.size)
      warnings.push("未识别的类别：" + Array.from(unknowns).join("、"));

    // 类别码 0 = 未标注；ignored / group 查表
    const isIgnored = (c) => c > 0 && !!(table.info.get(c) || {}).ignored;
    const groupOf = (c) => (table.info.get(c) || {}).group || "";
    const softGroupOK = (a, b) =>
      opts.softGroup && a > 0 && b > 0 && groupOf(a) && groupOf(a) === groupOf(b);

    const STRIDE = C + 1;
    const confusion = new Float64Array(STRIDE * STRIDE);
    const co = new Float64Array((G + 1) * (P + 1));
    const gtInstCount = new Float64Array(G);
    const prInstCount = new Float64Array(P);
    const tp = new Float64Array(STRIDE);
    const fp = new Float64Array(STRIDE);
    const fn = new Float64Array(STRIDE);
    const gtPts = new Float64Array(STRIDE);
    const prPts = new Float64Array(STRIDE);

    const diff = {};
    let denom = 0,
      correct = 0,
      missedPts = 0,
      extraPts = 0,
      confusedPts = 0,
      ignoreMislabeled = 0,
      overlapGt = 0,
      overlapPred = 0,
      outOfRange = 0,
      softCorrect = 0;

    const tol = Number(opts.tolerance) > 0 ? Number(opts.tolerance) : 0;
    const toleranceUsable = tol > 0 && C <= 30;
    if (tol > 0 && !toleranceUsable)
      warnings.push("类别数超过 30，空间容差已跳过");

    const pairs = alignVerifyFrames(gt, pred, warnings);
    pairs.forEach((pair) => {
      const n = pair.n;
      const gl = new Uint8Array(n);
      const pl = new Uint8Array(n);
      const gi = new Uint16Array(n);
      const pi = new Uint16Array(n);
      // 填充逐点类别 / 实例归属（同一帧内重叠时后者覆盖，并计数）
      for (let s = 0; s < G; s++) {
        const a = gt.segments[s].fp[pair.gFi];
        if (!a) continue;
        const c = gtCode[s];
        for (let k = 0; k < a.length; k++) {
          const i = a[k];
          if (i >= n) {
            outOfRange++;
            continue;
          }
          if (gi[i]) overlapGt++;
          gl[i] = c;
          gi[i] = s + 1;
        }
      }
      for (let s = 0; s < P; s++) {
        const a = pred.segments[s].fp[pair.pFi];
        if (!a) continue;
        const c = prCode[s];
        for (let k = 0; k < a.length; k++) {
          const i = a[k];
          if (i >= n) {
            outOfRange++;
            continue;
          }
          if (pi[i]) overlapPred++;
          pl[i] = c;
          pi[i] = s + 1;
        }
      }

      // 空间容差：本帧 GT 类别体素位掩码
      let vox = null;
      const f = pair.curFi >= 0 ? frames[pair.curFi] : null;
      const pos = toleranceUsable && f && f.positions ? f.positions : null;
      if (pos) {
        vox = new Map();
        for (let i = 0; i < n; i++) {
          const a = gl[i];
          if (!a || a > 30 || i * 3 + 2 >= pos.length) continue;
          const key = voxelKey(pos, i, tol);
          vox.set(key, (vox.get(key) || 0) | (1 << (a - 1)));
        }
      }
      const diffArr = pair.curFi >= 0 ? new Uint8Array(n) : null;
      if (diffArr) diff[pair.curFi] = diffArr;

      for (let i = 0; i < n; i++) {
        const a = gl[i];
        const b = pl[i];
        const g = gi[i];
        const p = pi[i];
        confusion[a * STRIDE + b]++;
        if (a) gtPts[a]++;
        if (b) prPts[b]++;
        if (g) gtInstCount[g - 1]++;
        if (p) prInstCount[p - 1]++;
        if (g && p) co[g * (P + 1) + p]++;

        const aIgn = isIgnored(a);
        const bIgn = isIgnored(b);
        if (opts.ignoreIgnored && aIgn) {
          if (b && !bIgn) ignoreMislabeled++;
          if (diffArr && b && !bIgn) diffArr[i] = 4;
          continue;
        }
        if (opts.ignoreIgnored && a === 0 && bIgn) continue;

        if (a === 0) {
          if (!b) continue;
          denom++;
          fp[b]++;
          extraPts++;
          if (diffArr) diffArr[i] = 3;
          continue;
        }
        denom++;
        if (!b || bIgn) {
          fn[a]++;
          missedPts++;
          if (diffArr) diffArr[i] = 2;
          continue;
        }
        if (a === b || softGroupOK(a, b)) {
          tp[a]++;
          correct++;
          continue;
        }
        fn[a]++;
        fp[b]++;
        confusedPts++;
        if (diffArr) diffArr[i] = 1;
        // 边界容差：附近 r 米内若确实存在 b 类 GT 点，判为模糊边界点
        if (vox && a <= 30 && b <= 30) {
          const bitB = 1 << (b - 1);
          const qx = Math.floor(pos[i * 3] / tol);
          const qy = Math.floor(pos[i * 3 + 1] / tol);
          const qz = Math.floor(pos[i * 3 + 2] / tol);
          let mask = vox.get(qx + "," + qy + "," + qz) || 0;
          if (!(mask & bitB)) {
            outer: for (let dx = -1; dx <= 1; dx++)
              for (let dy = -1; dy <= 1; dy++)
                for (let dz = -1; dz <= 1; dz++) {
                  if (!dx && !dy && !dz) continue;
                  mask |=
                    vox.get(
                      qx + dx + "," + (qy + dy) + "," + (qz + dz),
                    ) || 0;
                  if (mask & bitB) break outer;
                }
          }
          if (mask & bitB) {
            softCorrect++;
            fn[a]--;
            fp[b]--;
            tp[b]++;
            correct++;
            confusedPts--;
            if (diffArr) diffArr[i] = 0;
          }
        }
      }
    });

    if (outOfRange)
      warnings.push("有 " + outOfRange.toLocaleString() + " 个点下标越界，已跳过");
    if (overlapGt || overlapPred)
      warnings.push(
        "存在同帧点重叠：标准答案 " +
          overlapGt.toLocaleString() +
          " 处、待校验 " +
          overlapPred.toLocaleString() +
          " 处（同帧内以靠后的记录为准）",
      );

    // 逐类指标
    const classes = [];
    let iouSum = 0,
      iouN = 0;
    for (let c = 1; c <= C; c++) {
      const inf = table.info.get(c) || { name: "类别" + c, ignored: false };
      if (opts.ignoreIgnored && inf.ignored) continue;
      const T = tp[c],
        Fp = fp[c],
        Fn = fn[c];
      const union = T + Fp + Fn;
      if (!union && !gtPts[c] && !prPts[c]) continue;
      const iou = union ? T / union : 0;
      classes.push({
        code: c,
        id: inf.id,
        name: inf.name,
        ignored: !!inf.ignored,
        group: inf.group || "",
        gtPts: gtPts[c],
        prPts: prPts[c],
        tp: T,
        fp: Fp,
        fn: Fn,
        iou: iou,
        precision: T + Fp ? T / (T + Fp) : 0,
        recall: T + Fn ? T / (T + Fn) : 0,
        f1: 2 * T + Fp + Fn ? (2 * T) / (2 * T + Fp + Fn) : 0,
      });
      iouSum += iou;
      iouN++;
    }
    const mIoU = iouN ? iouSum / iouN : 0;
    const accuracy = denom ? correct / denom : 0;
    const gtValid = gtPts.reduce(
      (s, v, c) => s + (c && (!opts.ignoreIgnored || !isIgnored(c)) ? v : 0),
      0,
    );
    const coverage = gtValid ? (gtValid - missedPts) / gtValid : 0;

    // 类别混淆 Top（GT a -> 标注 b）
    const confTop = [];
    for (let a = 1; a <= C; a++) {
      if (opts.ignoreIgnored && isIgnored(a)) continue;
      for (let b = 1; b <= C; b++) {
        if (a === b || (opts.ignoreIgnored && isIgnored(b))) continue;
        const v = confusion[a * STRIDE + b];
        if (v > 0)
          confTop.push({
            from: (table.info.get(a) || {}).name || a,
            to: (table.info.get(b) || {}).name || b,
            n: v,
          });
      }
    }
    confTop.sort((x, y) => y.n - x.n);

    // 实例级 IoU 贪心匹配
    const gtQualified = new Uint8Array(G);
    const prQualified = new Uint8Array(P);
    let gN = 0,
      pN = 0;
    for (let g = 0; g < G; g++) {
      const skip =
        (opts.ignoreIgnored && isIgnored(gtCode[g])) ||
        gtInstCount[g] < opts.minInstancePts;
      if (!skip) {
        gtQualified[g] = 1;
        gN++;
      }
    }
    for (let p = 0; p < P; p++) {
      const skip =
        (opts.ignoreIgnored && isIgnored(prCode[p])) ||
        prInstCount[p] < opts.minInstancePts;
      if (!skip) {
        prQualified[p] = 1;
        pN++;
      }
    }
    const candidates = [];
    for (let g = 0; g < G; g++) {
      if (!gtQualified[g]) continue;
      for (let p = 0; p < P; p++) {
        if (!prQualified[p]) continue;
        const inter = co[(g + 1) * (P + 1) + (p + 1)];
        if (!inter) continue;
        const union = gtInstCount[g] + prInstCount[p] - inter;
        const iou = union ? inter / union : 0;
        if (iou >= opts.iouThreshold) candidates.push({ g: g, p: p, iou: iou });
      }
    }
    candidates.sort((x, y) => y.iou - x.iou);
    const usedG = new Uint8Array(G);
    const usedP = new Uint8Array(P);
    const matches = [];
    candidates.forEach((c) => {
      if (usedG[c.g] || usedP[c.p]) return;
      usedG[c.g] = 1;
      usedP[c.p] = 1;
      matches.push({
        gtId: gt.segments[c.g].id,
        gtLabel: (table.info.get(gtCode[c.g]) || {}).name || "?",
        gtPts: gtInstCount[c.g],
        predId: pred.segments[c.p].id,
        predLabel: (table.info.get(prCode[c.p]) || {}).name || "?",
        predPts: prInstCount[c.p],
        iou: c.iou,
        labelMatch: gtCode[c.g] === prCode[c.p],
      });
    });
    const H = matches.length;
    const instPrecision = pN ? H / pN : 0;
    const instRecall = gN ? H / gN : 0;
    const instF1 = gN + pN ? (2 * H) / (gN + pN) : 0;

    // 未匹配实例明细（按点数倒序，最多展示 40 条）
    const instances = [];
    for (let g = 0; g < G; g++) {
      if (usedG[g]) continue;
      instances.push({
        side: "gt",
        id: gt.segments[g].id,
        label: (table.info.get(gtCode[g]) || {}).name || "?",
        pts: gtInstCount[g],
        qualified: !!gtQualified[g],
        status: gtQualified[g] ? "漏标" : "不计分",
      });
    }
    for (let p = 0; p < P; p++) {
      if (usedP[p]) continue;
      instances.push({
        side: "pred",
        id: pred.segments[p].id,
        label: (table.info.get(prCode[p]) || {}).name || "?",
        pts: prInstCount[p],
        qualified: !!prQualified[p],
        status: prQualified[p] ? "多标" : "不计分",
      });
    }
    instances.sort((x, y) => y.pts - x.pts);

    const score = 100 * (0.6 * mIoU + 0.3 * accuracy + 0.1 * instF1);
    // 通过判定：默认用「逐点准确率」作为正确率口径，阈值 90%
    const passValues = {
      accuracy: accuracy * 100,
      score: score,
      miou: mIoU * 100,
    };
    const passKey = Object.prototype.hasOwnProperty.call(passValues, opts.passMetric)
      ? opts.passMetric
      : "accuracy";
    const passValue = passValues[passKey];
    const passLine = Number(opts.passLine);
    const pass = {
      passed: passValue >= passLine,
      metric: passKey,
      metricName:
        passKey === "accuracy"
          ? "逐点准确率"
          : passKey === "score"
            ? "综合分"
            : "mIoU",
      value: passValue,
      line: passLine,
      gap: passValue - passLine,
    };
    // 记录 #ID 只用于报告里定位，不参与任何比对；这里显式统计以便用户核对
    const gtIdSet = new Set(gt.segments.map((x) => x.id));
    const prIdSet = new Set(pred.segments.map((x) => x.id));
    const allIds = new Set([...gtIdSet, ...prIdSet]);
    const idInfo = {
      gt: gtIdSet.size,
      pred: prIdSet.size,
      common: gtIdSet.size + prIdSet.size - allIds.size,
      identical:
        gtIdSet.size === prIdSet.size && gtIdSet.size === allIds.size,
    };
    return {
      at: new Date().toISOString(),
      opts: Object.assign({}, opts),
      pass: pass,
      idInfo: idInfo,
      gt: {
        source: gt.source || "内置标准答案",
        frames: gt.frameNames.length || maxFrameKey(gt) + 1,
        segments: G,
        points: gt.segments.reduce((s, x) => s + x.pointCount, 0),
      },
      pred: {
        source: pred.source || "待校验答案",
        frames: pred.frameNames.length || maxFrameKey(pred) + 1,
        segments: P,
        points: pred.segments.reduce((s, x) => s + x.pointCount, 0),
      },
      summary: {
        score: score,
        mIoU: mIoU,
        accuracy: accuracy,
        coverage: coverage,
        instF1: instF1,
        instPrecision: instPrecision,
        instRecall: instRecall,
        matched: H,
        gtInstances: gN,
        predInstances: pN,
        classCount: iouN,
        denom: denom,
        correctPts: correct,
        missedPts: missedPts,
        extraPts: extraPts,
        confusedPts: confusedPts,
        ignoreMislabeled: ignoreMislabeled,
        softCorrect: softCorrect,
      },
      classes: classes.sort((a, b) => b.gtPts - a.gtPts),
      confusionTop: confTop.slice(0, 10),
      matches: matches,
      instances: instances.slice(0, 40),
      warnings: warnings,
      pairs: pairs.map((p) => ({ name: p.name, n: p.n, curFi: p.curFi })),
      table: table,
      diff: diff,
    };
  }

  // ---------- 模糊校验：面板 / 报告 / 差异高亮 ----------
  function verifyPct(v) {
    return (v * 100).toFixed(1) + "%";
  }
  function verifyNum(v) {
    return Math.round(v).toLocaleString();
  }

  /** 把校验参数写入 localStorage */
  function saveVerifyOpts() {
    saveSettings();
  }

  /** 校验参数面板 */
  function openVerifyPanel() {
    const o = verifyOpts;
    const body =
      '<div class="vf-form">' +
      '<div class="vf-block"><div class="vf-block-title">标准答案（GT）</div>' +
      '<label class="vf-radio"><input type="radio" name="vfGt" value="builtin"' +
      (gtUploaded ? "" : " checked") +
      ' /> 内置标准答案 <span class="vf-dim" id="vfGtBuiltinName">ground_truth.js</span></label>' +
      '<label class="vf-radio"><input type="radio" name="vfGt" value="upload"' +
      (gtUploaded ? " checked" : "") +
      ' /> 上传答案文件</label>' +
      '<div class="vf-file"><button type="button" class="btn ghost" id="vfGtPick">选择 JSON…</button>' +
      '<span id="vfGtName" class="vf-dim">' +
      esc(gtUploaded ? gtUploaded.name : "未选择") +
      "</span></div></div>" +
      '<div class="vf-block"><div class="vf-block-title">待校验答案</div>' +
      '<label class="vf-radio"><input type="radio" name="vfPred" value="current"' +
      (predUploaded ? "" : " checked") +
      ' /> 当前工作区标注 <span class="vf-dim" id="vfPredCurInfo">' +
      segmentList.length +
      " 条 / " +
      verifyNum(segmentList.reduce((s, x) => s + (x.pointCount || 0), 0)) +
      " 点</span></label>" +
      '<label class="vf-radio"><input type="radio" name="vfPred" value="upload"' +
      (predUploaded ? " checked" : "") +
      ' /> 上传导出文件（离线批改）</label>' +
      '<div class="vf-file"><button type="button" class="btn ghost" id="vfPredPick">选择 JSON…</button>' +
      '<span id="vfPredName" class="vf-dim">' +
      esc(predUploaded ? predUploaded.name : "未选择") +
      "</span></div></div>" +
      '<div class="vf-block"><div class="vf-block-title">模糊参数</div>' +
      '<div class="vf-grid">' +
      '<label>实例 IoU 阈值<input type="number" id="vfIou" min="0.1" max="1" step="0.05" value="' +
      o.iouThreshold +
      '" /></label>' +
      '<label>边界容差半径 (m)<input type="number" id="vfTol" min="0" max="5" step="0.05" value="' +
      o.tolerance +
      '" /></label>' +
      '<label>最小实例点数<input type="number" id="vfMinPts" min="0" step="10" value="' +
      o.minInstancePts +
      '" /></label>' +
      '<label>通过线 (%)<input type="number" id="vfPassLine" min="0" max="100" step="1" value="' +
      o.passLine +
      '" /></label>' +
      '<label>正确率口径<select id="vfPassMetric">' +
      '<option value="accuracy"' +
      (o.passMetric === "accuracy" ? " selected" : "") +
      '>逐点准确率</option>' +
      '<option value="score"' +
      (o.passMetric === "score" ? " selected" : "") +
      '>综合分</option>' +
      '<option value="miou"' +
      (o.passMetric === "miou" ? " selected" : "") +
      '>mIoU</option>' +
      "</select></label>" +
      "</div>" +
      '<label class="vf-check"><input type="checkbox" id="vfIgnore"' +
      (o.ignoreIgnored ? " checked" : "") +
      ' /> 豁免「忽略」类（GT 忽略区不参与评分，单独统计误标）</label>' +
      '<label class="vf-check"><input type="checkbox" id="vfSoftGroup"' +
      (o.softGroup ? " checked" : "") +
      ' /> 大类内混标不算错（如地面↔机动车道↔路沿 同属道路类）</label>' +
      '<p class="vf-tip">主分不要求记录 ID、条数、拆分方式一致；逐点类别占 60%、准确率 30%、实例命中 10%。边界容差只影响宽松口径。<br/><b>通过判定：正确率达到 ' +
      o.passLine +
      '% 即通过</b>（默认取逐点准确率，可在上方切换口径）。<br/>记录 <b>#ID 完全不参与评分</b>：实例按点集空间重合（IoU）配对，#ID 只是列表定位标签，重编号 / 拆分 / 合并都不影响结果。</p>' +
      "</div></div>";
    openModal({
      title: "模糊校验 · 与标准答案比对",
      body: body,
      wide: true,
      foot:
        '<button type="button" class="btn ghost" data-modal-act="close">取消</button>' +
        '<button type="button" class="btn primary" data-modal-act="run">开始校验</button>',
      actions: {
        run: () => {
          collectVerifyOpts();
          runVerify();
        },
      },
      onMount: () => {
        const pick = (btnId, cb) => {
          const btn = $(btnId);
          if (!btn) return;
          btn.onclick = () => {
            const inp = document.createElement("input");
            inp.type = "file";
            inp.accept = ".json,application/json";
            inp.onchange = () => {
              const f = inp.files && inp.files[0];
              if (!f) return;
              const r = new FileReader();
              r.onload = () => {
                try {
                  const d = JSON.parse(String(r.result));
                  if (!d || !Array.isArray(d.segments))
                    throw new Error("不是分割结果文件");
                  cb({ name: f.name, data: d });
                } catch (e) {
                  toast("读取失败：" + e.message, 3200);
                }
              };
              r.readAsText(f);
            };
            inp.click();
          };
        };
        pick("vfGtPick", (v) => {
          gtUploaded = v;
          const el = $("vfGtName");
          if (el) el.textContent = v.name;
          const r = document.querySelector('input[name="vfGt"][value="upload"]');
          if (r) r.checked = true;
        });
        pick("vfPredPick", (v) => {
          predUploaded = v;
          const el = $("vfPredName");
          if (el) el.textContent = v.name;
          const r = document.querySelector('input[name="vfPred"][value="upload"]');
          if (r) r.checked = true;
        });
      },
    });
  }

  function collectVerifyOpts() {
    const val = (id, dflt, lo, hi) => {
      const el = $(id);
      if (!el) return dflt;
      const v = Number(el.value);
      return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt;
    };
    verifyOpts = {
      iouThreshold: val("vfIou", VERIFY_DEFAULTS.iouThreshold, 0.1, 1),
      tolerance: val("vfTol", VERIFY_DEFAULTS.tolerance, 0, 5),
      minInstancePts: val("vfMinPts", VERIFY_DEFAULTS.minInstancePts, 0, 1000000),
      ignoreIgnored: $("vfIgnore") ? $("vfIgnore").checked : true,
      softGroup: $("vfSoftGroup") ? $("vfSoftGroup").checked : false,
      passLine: val("vfPassLine", VERIFY_DEFAULTS.passLine, 0, 100),
      passMetric: $("vfPassMetric")
        ? $("vfPassMetric").value
        : VERIFY_DEFAULTS.passMetric,
    };
    saveVerifyOpts();
  }

  /** 执行校验（异步：加载内置 GT → 让 UI 刷新 → 同步计算） */
  async function runVerify() {
    const gtMode = document.querySelector('input[name="vfGt"]:checked');
    const predMode = document.querySelector('input[name="vfPred"]:checked');
    const useGtUpload = gtMode && gtMode.value === "upload";
    const usePredUpload = predMode && predMode.value === "upload";
    if (useGtUpload && !gtUploaded) {
      toast("请先选择标准答案文件", 2400);
      return;
    }
    if (usePredUpload && !predUploaded) {
      toast("请先选择待校验文件", 2400);
      return;
    }
    setLoading(true);
    try {
      let rawGt;
      if (useGtUpload) rawGt = gtUploaded.data;
      else rawGt = await loadBuiltinGroundTruth();
      const gt = normalizeAnswer(rawGt);
      if (useGtUpload) gt.source = gtUploaded.name;
      else gt.source = "内置标准答案（" + (rawGt.source || "ground_truth.js") + "）";
      const pred = usePredUpload
        ? normalizeAnswer(predUploaded.data)
        : currentAnswer();
      if (usePredUpload) pred.source = predUploaded.name;
      if (!gt.segments.length || !pred.segments.length) {
        throw new Error("其中一份答案没有任何分割记录");
      }
      // 让 loading 有机会渲染，避免 134 万点的同步计算卡住首帧
      await new Promise((r) => setTimeout(r, 40));
      const res = computeFuzzyVerify(gt, pred, verifyOpts);
      verifyResult = res;
      // 校验完直接把错误点标到点云视图上（已加载点云时才有逐点坐标）
      if (Object.keys(res.diff || {}).length)
        setVerifyDiffHighlight(true, true);
      renderVerifyReport(res);
      toast(
        (res.pass.passed ? "✓ 校验通过 · " : "✕ 未通过 · ") +
          res.pass.metricName +
          " " +
          res.pass.value.toFixed(1) +
          "%（通过线 " +
          res.pass.line +
          "%）" +
          (verifyDiffHighlight ? " · 错误点已在视图中标记" : ""),
        4200,
      );
    } catch (e) {
      toast("校验失败：" + (e && e.message ? e.message : e), 4200);
    } finally {
      setLoading(false);
    }
  }

  /** 报告弹窗 */
  function renderVerifyReport(res) {
    if (!res) return;
    const s = res.summary;
    const scoreCls =
      s.score >= 90 ? "good" : s.score >= 70 ? "mid" : "bad";
    const card = (big, label, sub) =>
      '<div class="vf-card"><b>' +
      big +
      "</b><span>" +
      label +
      "</span>" +
      (sub ? '<i class="vf-dim">' + sub + "</i>" : "") +
      "</div>";
    const warnHtml = res.warnings.length
      ? '<div class="vf-warn"><b>⚠ 校验提示</b><ul>' +
        res.warnings.map((w) => "<li>" + esc(w) + "</li>").join("") +
        "</ul></div>"
      : "";
    const pass = res.pass;
    // 未通过时给出最主要的失分方向，便于定位
    let failHint = "";
    if (!pass.passed) {
      const worst = res.classes.slice().sort((a, b) => b.fn - a.fn)[0];
      const tips = [];
      if (res.summary.missedPts)
        tips.push("漏标 " + verifyNum(res.summary.missedPts) + " 点" + (worst ? "（" + esc(worst.name) + " 最多）" : ""));
      if (res.confusionTop.length)
        tips.push(
          "主要混淆 " +
            esc(res.confusionTop[0].from) +
            " → " +
            esc(res.confusionTop[0].to) +
            " " +
            verifyNum(res.confusionTop[0].n) +
            " 点",
        );
      if (res.summary.extraPts)
        tips.push("多标 " + verifyNum(res.summary.extraPts) + " 点");
      failHint =
        '<div class="vf-pass-hint">主要失分：' +
        (tips.length ? tips.join(" · ") : "请查看逐类指标") +
        "。开启「在视图中标记差异」可直接在点云上定位。</div>";
    }
    const passHtml =
      '<div class="vf-pass ' +
      (pass.passed ? "ok" : "no") +
      '"><span class="vf-pass-flag">' +
      (pass.passed ? "✓ 通过" : "✕ 未通过") +
      '</span><span class="vf-pass-detail">' +
      esc(pass.metricName) +
      " <b>" +
      pass.value.toFixed(1) +
      "%</b> " +
      (pass.passed ? "≥" : "&lt;") +
      " 通过线 " +
      pass.line +
      "%" +
      (pass.passed
        ? ""
        : "（还差 " + Math.abs(pass.gap).toFixed(1) + " 个百分点）") +
      "</span></div>" +
      failHint;

    const clsRows = res.classes
      .map((c) => {
        const bar = Math.round(c.iou * 100);
        return (
          "<tr><td>" +
          esc(c.name) +
          (c.ignored ? ' <i class="vf-dim">忽略</i>' : "") +
          "</td><td>" +
          verifyNum(c.gtPts) +
          "</td><td>" +
          verifyNum(c.prPts) +
          "</td><td>" +
          verifyNum(c.tp) +
          "</td><td>" +
          verifyNum(c.fp) +
          "</td><td>" +
          verifyNum(c.fn) +
          '</td><td><div class="vf-bar"><i style="width:' +
          bar +
          '%"></i></div>' +
          verifyPct(c.iou) +
          "</td><td>" +
          verifyPct(c.precision) +
          "</td><td>" +
          verifyPct(c.recall) +
          "</td></tr>"
        );
      })
      .join("");

    const confRows = res.confusionTop.length
      ? res.confusionTop
          .map(
            (c) =>
              "<tr><td>" +
              esc(c.from) +
              " → " +
              esc(c.to) +
              "</td><td>" +
              verifyNum(c.n) +
              "</td><td>" +
              verifyPct(c.n / (s.denom || 1)) +
              "</td></tr>",
          )
          .join("")
      : '<tr><td colspan="3" class="vf-dim">无类别混淆</td></tr>';

    const matchRows = res.matches.length
      ? res.matches
          .slice(0, 30)
          .map(
            (m) =>
              "<tr><td>#" +
              m.gtId +
              " " +
              esc(m.gtLabel) +
              "</td><td>#" +
              m.predId +
              " " +
              esc(m.predLabel) +
              "</td><td>" +
              verifyPct(m.iou) +
              "</td><td>" +
              (m.labelMatch
                ? '<span class="vf-ok">类别一致</span>'
                : '<span class="vf-bad">类别不符</span>') +
              "</td></tr>",
          )
          .join("")
      : '<tr><td colspan="4" class="vf-dim">没有达到阈值的实例配对</td></tr>';

    const instRows = res.instances.length
      ? res.instances
          .slice(0, 20)
          .map(
            (i) =>
              "<tr><td>" +
              (i.side === "gt" ? "标准答案" : "待校验") +
              "</td><td>#" +
              i.id +
              " " +
              esc(i.label) +
              "</td><td>" +
              verifyNum(i.pts) +
              "</td><td>" +
              (i.status === "漏标"
                ? '<span class="vf-bad">漏标</span>'
                : i.status === "多标"
                  ? '<span class="vf-warntext">多标</span>'
                  : '<i class="vf-dim">不计分</i>') +
              "</td></tr>",
          )
          .join("")
      : '<tr><td colspan="4" class="vf-dim">全部实例均已配对</td></tr>';

    const frameStats = verifyFrameStats(res);
    const frameRows = frameStats.length
      ? frameStats
          .map(
            (f) =>
              '<tr class="vf-frame-row" data-vf-frame="' +
              f.fi +
              '" title="点击切换到该帧查看错误点"><td>' +
              esc(f.name) +
              "</td><td>" +
              verifyNum(f.counts[0]) +
              "</td><td>" +
              verifyNum(f.counts[1]) +
              "</td><td>" +
              verifyNum(f.counts[2]) +
              "</td><td>" +
              verifyNum(f.counts[3]) +
              "</td><td><b>" +
              verifyNum(f.total) +
              "</b></td></tr>",
          )
          .join("")
      : '<tr><td colspan="6" class="vf-dim">当前会话未加载点云，无法生成逐点差异</td></tr>';

    const body =
      '<div class="vf-report">' +
      passHtml +
      '<div class="vf-head"><div class="vf-score ' +
      scoreCls +
      '"><b>' +
      s.score.toFixed(1) +
      "</b><span>综合分 / 100</span></div>" +
      '<div class="vf-headmeta"><div>标准答案：<b>' +
      esc(res.gt.source) +
      "</b> · " +
      res.gt.frames +
      " 帧 / " +
      res.gt.segments +
      " 条 / " +
      verifyNum(res.gt.points) +
      " 点</div><div>待校验：<b>" +
      esc(res.pred.source) +
      "</b> · " +
      res.pred.frames +
      " 帧 / " +
      res.pred.segments +
      " 条 / " +
      verifyNum(res.pred.points) +
      ' 点</div><div class="vf-dim">IoU 阈值 ' +
      res.opts.iouThreshold +
      " · 边界容差 " +
      res.opts.tolerance +
      "m · 忽略类" +
      (res.opts.ignoreIgnored ? "豁免" : "计分") +
      " · 大类容错" +
      (res.opts.softGroup ? "开" : "关") +
      "</div></div></div>" +
      '<div class="vf-idnote"><b>记录 #ID 无需一致</b> · 标准答案 ' +
      res.idInfo.gt +
      " 个编号 / 待校验 " +
      res.idInfo.pred +
      " 个 / 重合 " +
      res.idInfo.common +
      " 个" +
      (res.idInfo.identical ? "（恰好相同）" : "（编号不同，不影响评分）") +
      "。实例配对只看点集空间重合度（IoU），#ID 仅用于在列表里定位记录；" +
      "可任意重编号、拆分、合并，评分不变。</div>" +
      '<div class="vf-cards">' +
      card(verifyPct(s.mIoU), "mIoU", res.classes.length + " 类平均") +
      card(verifyPct(s.accuracy), "逐点准确率", verifyNum(s.correctPts) + " / " + verifyNum(s.denom)) +
      card(verifyPct(s.coverage), "有效点覆盖率", "漏标 " + verifyNum(s.missedPts) + " 点") +
      card(s.matched + " / " + s.gtInstances, "实例命中", "F1 " + verifyPct(s.instF1)) +
      card(verifyNum(s.confusedPts), "类别错标点") +
      card(verifyNum(s.extraPts), "多标点") +
      card(verifyNum(s.ignoreMislabeled), "忽略区误标") +
      card(verifyNum(s.softCorrect), "边界容差豁免") +
      "</div>" +
      warnHtml +
      '<div class="vf-sec"><h4>逐类指标</h4><div class="vf-scroll"><table class="vf-table"><thead><tr>' +
      "<th>类别</th><th>GT 点</th><th>标注点</th><th>TP</th><th>FP</th><th>FN</th><th>IoU</th><th>精确率</th><th>召回率</th>" +
      "</tr></thead><tbody>" +
      (clsRows ||
        '<tr><td colspan="9" class="vf-dim">无可评分类别</td></tr>') +
      "</tbody></table></div></div>" +
      '<div class="vf-sec vf-two"><div><h4>主要类别混淆</h4><table class="vf-table"><thead><tr><th>GT → 标注</th><th>点数</th><th>占比</th></tr></thead><tbody>' +
      confRows +
      "</tbody></table></div>" +
      "<div><h4>实例配对（IoU ≥ " +
      res.opts.iouThreshold +
      '） <span class="vf-dim">按点集重合配对 · 与 #ID 无关</span></h4><table class=' +
      '"vf-table"' +
      "><thead><tr><th>GT</th><th>标注</th><th>IoU</th><th>类别</th></tr></thead><tbody>" +
      matchRows +
      "</tbody></table></div></div>" +
      '<div class="vf-sec"><h4>逐帧错误点分布 <span class="vf-dim">点击行可切到该帧</span></h4>' +
      '<div class="vf-scroll"><table class="vf-table"><thead><tr><th>帧</th><th>类别错标</th><th>漏标</th><th>多标</th><th>忽略区误标</th><th>合计</th></tr></thead><tbody>' +
      frameRows +
      '</tbody></table></div><p class="vf-tip">错误点已在点云视图中以放大彩色点标出：' +
      '<span class="vf-bad">红=错标</span> · <span class="vf-warntext">橙=漏标</span> · 紫=多标 · 灰=忽略区误标。右上角图例可一键定位。</p></div>' +
      '<div class="vf-sec"><h4>未命中实例（按点数倒序） <span class="vf-dim">#ID 仅用于定位</span></h4><table class="vf-table"><thead><tr><th>来源</th><th>记录</th><th>点数</th><th>结论</th></tr></thead><tbody>' +
      instRows +
      '</tbody></table><p class="vf-tip">拆成多条或合并成一条不影响逐点分数，只影响实例命中率；标注记录 ID 与 GT 无需对应。</p></div>' +
      "</div>";

    openModal({
      title: "模糊校验报告",
      body: body,
      wide: true,
      foot:
        '<button type="button" class="btn ghost" data-modal-act="again">重新校验</button>' +
        '<button type="button" class="btn ghost" data-modal-act="export">导出报告</button>' +
        '<button type="button" class="btn ghost" data-modal-act="diff">' +
        (verifyDiffHighlight ? "关闭差异标记" : "在视图中标记差异") +
        "</button>" +
        '<button type="button" class="btn primary" data-modal-act="close">关闭</button>',
      actions: {
        again: () => openVerifyPanel(),
        export: () => exportVerifyReport(res),
        diff: () => {
          setVerifyDiffHighlight(!verifyDiffHighlight);
          const b = document.querySelector('[data-modal-act="diff"]');
          if (b)
            b.textContent = verifyDiffHighlight
              ? "关闭差异标记"
              : "在视图中标记差异";
        },
      },
      onMount: () => {
        document.querySelectorAll("[data-vf-frame]").forEach((row) => {
          row.onclick = () => {
            const fi = Number(row.getAttribute("data-vf-frame"));
            closeModal();
            if (Number.isInteger(fi) && fi >= 0 && fi < frames.length) {
              showFrame(fi);
              toast("已切到 " + (frames[fi].name || "帧 " + (fi + 1)), 1600);
            }
          };
        });
      },
    });
  }

  /** 导出报告（去掉体积大的差异标记与查表 Map） */
  function exportVerifyReport(res) {
    const out = {
      format: "3d-pointcloud-fuzzy-verify",
      version: 1,
      at: res.at,
      options: res.opts,
      gt: res.gt,
      pred: res.pred,
      score: Number(res.summary.score.toFixed(2)),
      pass: res.pass,
      idInfo: res.idInfo,
      idPolicy: "record-id-does-not-affect-scoring",
      summary: res.summary,
      classes: res.classes,
      confusionTop: res.confusionTop,
      matches: res.matches,
      unmatchedInstances: res.instances,
      frameErrors: verifyFrameStats(res).map((f) => ({
        frame: f.fi,
        name: f.name,
        wrong: f.counts[0],
        missed: f.counts[1],
        extra: f.counts[2],
        ignoreMislabeled: f.counts[3],
        total: f.total,
      })),
      warnings: res.warnings,
      frames: res.pairs,
    };
    const blob = new Blob([JSON.stringify(out, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "verify_report_" + res.at.slice(0, 19).replace(/[:T]/g, "") + ".json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast("校验报告已导出", 2200);
  }

  /** 差异高亮开关（silent 用于校验完成后自动开启，不弹多余提示） */
  function setVerifyDiffHighlight(on, silent) {
    if (on && (!verifyResult || !Object.keys(verifyResult.diff || {}).length)) {
      if (!silent) toast("请先执行一次校验，且需已加载点云", 2800);
      return;
    }
    verifyDiffHighlight = !!on;
    applyVisibilityAndRepaint();
    updateVerifyDiffOverlay();
    const sw = $("swVerifyDiff");
    if (sw) sw.classList.toggle("on", verifyDiffHighlight);
    if (!silent)
      toast(
        verifyDiffHighlight
          ? "差异标记已开启：红=错标 橙=漏标 紫=多标 灰=忽略区误标"
          : "差异标记已关闭",
        3200,
      );
  }

  /** 当前可见帧（叠帧时包含所有叠加帧） */
  function verifyVisibleFrames() {
    if (overlapActive()) {
      return Array.from(
        new Set(activeOverlapFrames().concat([currentFrameIndex])),
      ).filter((i) => i >= 0 && i < frames.length);
    }
    return [currentFrameIndex];
  }

  /** 逐帧错误点统计（用于报告表格与图例计数） */
  function verifyFrameStats(res) {
    const names = {};
    (res.pairs || []).forEach((p) => {
      if (p.curFi >= 0) names[p.curFi] = p.name;
    });
    const out = [];
    Object.keys(res.diff || {}).forEach((k) => {
      const fi = Number(k);
      const d = res.diff[k];
      const c = [0, 0, 0, 0];
      for (let i = 0; i < d.length; i++) if (d[i]) c[d[i] - 1]++;
      out.push({
        fi: fi,
        name: names[fi] || "帧 " + (fi + 1),
        counts: c,
        total: c[0] + c[1] + c[2] + c[3],
      });
    });
    return out.sort((a, b) => b.total - a.total);
  }

  /** 错误点放大叠加层：主视图里用更大的彩色点直接「指出」错误 */
  let verifyDiffOverlay = null;
  function updateVerifyDiffOverlay() {
    if (verifyDiffOverlay) {
      scene.remove(verifyDiffOverlay);
      verifyDiffOverlay.geometry.dispose();
      verifyDiffOverlay.material.dispose();
      verifyDiffOverlay = null;
    }
    const legend = $("verifyLegend");
    if (!verifyDiffHighlight || !verifyResult) {
      if (legend) legend.hidden = true;
      return;
    }
    const posArr = [];
    const colArr = [];
    const stats = [0, 0, 0, 0];
    if (!paintVerifyDiff.cache)
      paintVerifyDiff.cache = VERIFY_DIFF_COLORS.map((c) => new THREE.Color(c));
    const cs = paintVerifyDiff.cache;
    verifyVisibleFrames().forEach((fi) => {
      const d = verifyResult.diff[fi];
      const f = frames[fi];
      if (!d || !f || !f.positions) return;
      const pos = f.positions;
      const n = Math.min(d.length, pos.length / 3);
      for (let i = 0; i < n; i++) {
        const v = d[i];
        if (!v || !cs[v - 1]) continue;
        stats[v - 1]++;
        posArr.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
        const c = cs[v - 1];
        colArr.push(c.r, c.g, c.b);
      }
    });
    if (posArr.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(posArr, 3));
      geo.setAttribute("color", new THREE.Float32BufferAttribute(colArr, 3));
      const mat = new THREE.PointsMaterial({
        size: Math.max(pointSize * 2.6, 0.16),
        vertexColors: true,
        sizeAttenuation: true,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
        depthWrite: false,
      });
      const pts = new THREE.Points(geo, mat);
      pts.name = "verifyDiffOverlay";
      pts.renderOrder = 20;
      pts.frustumCulled = false;
      scene.add(pts);
      verifyDiffOverlay = pts;
    }
    if (legend) {
      legend.hidden = false;
      for (let i = 0; i < 4; i++) {
        const el = $("vfLg" + (i + 1));
        if (el) el.textContent = stats[i].toLocaleString();
      }
    }
  }

  /** 把相机对准当前可见帧的所有错误点 */
  function focusVerifyErrors() {
    if (!verifyResult) {
      toast("请先执行一次校验", 2000);
      return;
    }
    const box = new THREE.Box3();
    const v = new THREE.Vector3();
    let count = 0;
    verifyVisibleFrames().forEach((fi) => {
      const d = verifyResult.diff[fi];
      const f = frames[fi];
      if (!d || !f || !f.positions) return;
      const pos = f.positions;
      const n = Math.min(d.length, pos.length / 3);
      for (let i = 0; i < n; i++) {
        if (!d[i]) continue;
        box.expandByPoint(v.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]));
        count++;
      }
    });
    if (!count || box.isEmpty()) {
      toast("当前视图没有错误点", 2000);
      return;
    }
    if (camera && camera.isOrthographicCamera) {
      const s = box.getSize(new THREE.Vector3());
      const c = box.getCenter(new THREE.Vector3());
      const fw = camera.right - camera.left;
      const fh = camera.top - camera.bottom;
      camera.zoom = Math.min(fw / (s.x || 1), fh / (s.y || 1)) * 0.85;
      camera.updateProjectionMatrix();
      controls.target.copy(c);
      controls.update();
    } else {
      focusOnBox(box, 1.35);
    }
    toast("已定位到 " + count.toLocaleString() + " 个错误点", 2200);
  }

  /** 在重绘末尾叠加差异色：几何下标 → 原始下标 → 差异码 */
  function paintVerifyDiff(fi, arr) {
    if (!verifyDiffHighlight || !verifyResult) return;
    const d = verifyResult.diff[fi];
    if (!d) return;
    const f = frames[fi];
    const map = f && f.geoIndexMap;
    const n = Math.min(arr.length / 3, d.length);
    if (!paintVerifyDiff.cache)
      paintVerifyDiff.cache = VERIFY_DIFF_COLORS.map(
        (c) => new THREE.Color(c),
      );
    const cs = paintVerifyDiff.cache;
    for (let gi = 0; gi < n; gi++) {
      const orig = map ? map[gi] : gi;
      if (orig >= d.length) continue;
      const v = d[orig];
      if (!v) continue;
      const c = cs[v - 1];
      if (!c) continue;
      arr[gi * 3] = c.r;
      arr[gi * 3 + 1] = c.g;
      arr[gi * 3 + 2] = c.b;
    }
  }

  // ===================== 分割示廓框 =====================
  /** 当前显示的示廓框对象 */
  let segBoxHelper = null;
  /** 当前高亮的分割 id */
  let segBoxSegId = null;
  /** 主视图多选时：被选中分割的示廓框对象集合 */
  let multiSegBoxHelpers = [];

  /** 清除示廓框 */
  function clearSegmentOutline() {
    if (segBoxHelper) {
      scene.remove(segBoxHelper);
      if (segBoxHelper.geometry) segBoxHelper.geometry.dispose();
      if (segBoxHelper.material) segBoxHelper.material.dispose();
      segBoxHelper = null;
    }
    segBoxSegId = null;
  }

  /** 计算某条分割在指定帧的点云包围盒 */
  function segmentBBox(seg, fi) {
    const idxs = seg && seg.framePoints && seg.framePoints[fi];
    const f = frames[fi];
    if (!idxs || !idxs.length || !f || !f.positions) return null;
    const pos = f.positions;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let k = 0; k < idxs.length; k++) {
      const i = idxs[k];
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
    if (!isFinite(minX)) return null;
    return new THREE.Box3(
      new THREE.Vector3(minX, minY, minZ),
      new THREE.Vector3(maxX, maxY, maxZ),
    );
  }

  /**
   * 在主视图绘制分割的示廓框，并把相机飞到能看清它的位置。
   * 点击已有分割的 ID 时调用。
   */
  function showSegmentOutline(segId, opts) {
    const seg = segmentList.find((s) => s.id === segId);
    if (!seg) return;
    if (!segVisible(seg)) {
      // 隐藏的分割不画示廓框
      toast("该分割已隐藏，先点眼睛显示", 1800);
      return;
    }
    // 优先当前帧，否则选该分割的第一帧
    let fi = currentFrameIndex;
    if (!seg.framePoints || !seg.framePoints[fi] || !seg.framePoints[fi].length) {
      const ids = Object.keys(seg.framePoints || {}).map(Number).sort((a, b) => a - b);
      if (!ids.length) return;
      fi = ids[0];
      if (opts && opts.jumpFrame) showFrame(fi);
    }
    const box = segmentBBox(seg, fi);
    if (!box) return;
    clearSegmentOutline();
    const helper = new THREE.Box3Helper(box, new THREE.Color(seg.color || "#5eead4"));
    helper.material.depthTest = false;
    helper.material.depthWrite = false;
    helper.material.transparent = true;
    helper.material.opacity = 0.95;
    helper.renderOrder = 999;
    scene.add(helper);
    segBoxHelper = helper;
    segBoxSegId = seg.id;
    // 相机对准该包围盒
    if (!opts || opts.focus !== false) focusOnBox(box);
  }

  /** 清除主视图多选示廓框 */
  function clearMultiSegBoxes() {
    multiSegBoxHelpers.forEach((h) => {
      scene.remove(h);
      if (h.geometry) h.geometry.dispose();
      if (h.material) h.material.dispose();
    });
    multiSegBoxHelpers = [];
  }

  /**
   * 依据 selectedSegIds 在主视图为每个被选中的分割画一个示廓框，
   * 与右侧列表多选保持同步（两者共用 selectedSegIds）。
   * 不移动相机，避免多选时视角乱跳。
   */
  function refreshMultiSegBoxes() {
    clearMultiSegBoxes();
    if (!scene || !selectedSegIds.size) return;
    selectedSegIds.forEach((sid) => {
      const seg = segmentList.find((s) => s.id === sid);
      if (!seg || !segVisible(seg)) return;
      // 帧选择：优先当前帧，否则取该分割最早有点的帧（与 showSegmentOutline 一致）
      let fi = currentFrameIndex;
      if (!seg.framePoints || !seg.framePoints[fi] || !seg.framePoints[fi].length) {
        const ids = Object.keys(seg.framePoints || {}).map(Number).sort((a, b) => a - b);
        if (!ids.length) return;
        fi = ids[0];
      }
      const box = segmentBBox(seg, fi);
      if (!box) return;
      const helper = new THREE.Box3Helper(box, new THREE.Color(seg.color || "#5eead4"));
      helper.material.depthTest = false;
      helper.material.depthWrite = false;
      helper.material.transparent = true;
      helper.material.opacity = 0.85;
      helper.renderOrder = 998;
      scene.add(helper);
      multiSegBoxHelpers.push(helper);
    });
  }

  /** 把相机移到能完整看到包围盒的位置 */
  function focusOnBox(box, margin) {
    const c = box.getCenter(new THREE.Vector3());
    const s = box.getSize(new THREE.Vector3());
    const radius = Math.max(0.6, 0.5 * Math.sqrt(s.x * s.x + s.y * s.y + s.z * s.z));
    const fovV = THREE.MathUtils.degToRad((camera.fov || 60) * 0.5);
    const aspect =
      camera.aspect && isFinite(camera.aspect) && camera.aspect > 0
        ? camera.aspect
        : 1.6;
    const fovH = Math.atan(Math.tan(fovV) * aspect);
    const dist =
      Math.max(radius / Math.tan(fovV), radius / Math.tan(fovH)) *
      (margin == null ? 1.9 : margin);
    const dir = new THREE.Vector3(0.55, -0.8, 0.5).normalize();
    // 过渡动画
    const fromPos = camera.position.clone();
    const fromTarget = controls.target.clone();
    const toPos = c.clone().addScaledVector(dir, dist);
    const t0 = performance.now();
    const DUR = 420;
    const step = () => {
      const t = Math.min(1, (performance.now() - t0) / DUR);
      // easeOutCubic
      const k = 1 - Math.pow(1 - t, 3);
      camera.position.lerpVectors(fromPos, toPos, k);
      controls.target.lerpVectors(fromTarget, c, k);
      controls.update();
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /**
   * 屏幕坐标 -> 命中哪一条分割记录的点。
   * 把当前帧所有分割点投影到屏幕，取离单击位置最近且在阈值内的点，
   * 返回它所属的分割记录（多条重叠时取更靠近相机的一条）。
   */
  function pickSegmentAt(px, py, tolPx) {
    const hit = pickSegmentHit(px, py, tolPx);
    return hit ? hit.seg : null;
  }

  /**
   * 屏幕坐标 -> { seg, frameIndex }。
   * 叠帧开启时会扫描所有可见帧（不限于当前帧），
   * 这样即使目标点云不在当前帧也能被命中。
   */
  function pickSegmentHit(px, py, tolPx) {
    const rect = renderer.domElement.getBoundingClientRect();
    const tol = tolPx == null ? 14 : tolPx;
    const tol2 = tol * tol;
    const v = new THREE.Vector3();
    let best = null;
    let bestD = Infinity;
    // 需要检查的帧：叠帧时为所有可见帧，否则只有当前帧
    const scan = overlapActive()
      ? Array.from(
          new Set(activeOverlapFrames().concat([currentFrameIndex])),
        ).filter((i) => i >= 0 && i < frames.length)
      : [currentFrameIndex];
    camera.updateMatrixWorld();
    scan.forEach((fi) => {
      const f = frames[fi];
      if (!f || !f.positions || !f.object || f.object.visible === false) return;
      // 该帧如果因隐藏而被剔除了点，直接跳过
      const pos = f.positions;
      segmentList.forEach((seg) => {
        if (!segVisible(seg)) return;
        const idxs = seg.framePoints && seg.framePoints[fi];
        if (!idxs || !idxs.length) return;
        for (let k = 0; k < idxs.length; k++) {
          const i = idxs[k];
          v.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
          v.project(camera);
          if (v.z < -1 || v.z > 1) continue;
          const sx = ((v.x + 1) / 2) * rect.width;
          const sy = ((1 - v.y) / 2) * rect.height;
          const dx = sx - px;
          const dy = sy - py;
          const d2 = dx * dx + dy * dy;
          // 同等距离时优先当前帧
          const bias = fi === currentFrameIndex ? 0 : 1e-6;
          if (d2 <= tol2 && d2 + bias < bestD) {
            bestD = d2 + bias;
            best = { seg, frameIndex: fi };
          }
        }
      });
    });
    return best;
  }

  /** 重新进入某条已存在分割的隔离编辑态 */
  function reenterSegmentIsolation(segId) {
    const seg = segmentList.find((s) => s.id === segId);
    if (!seg) {
      toast("不存在该分割");
      return;
    }
    if (!segVisible(seg)) {
      toast("该分割已隐藏，先点眼睗显示", 1800);
      return;
    }
    // 当前帧没有这条分割的点时，自动跳到有点的帧
    let idxs = seg.framePoints && seg.framePoints[currentFrameIndex];
    if (!idxs || !idxs.length) {
      const avail = Object.keys(seg.framePoints || {})
        .map(Number)
        .sort((a, b) => a - b);
      if (!avail.length) {
        toast("该分割没有点");
        return;
      }
      showFrame(avail[0]);
      idxs = seg.framePoints[avail[0]];
    }
    // 进入隔离模式：示廓框自动消失
    pushUndo("编辑分割 #" + segId);
    clearSegmentOutline();
    restoreIsolatedGeometry();
    polyIso = {};
    Object.keys(seg.framePoints || {}).forEach((k) => {
      const fi = Number(k);
      const arr = seg.framePoints[fi];
      if (arr && arr.length) polyIso[fi] = Uint32Array.from(arr);
    });
    if (!Object.keys(polyIso).length) polyIso = null;
    polyDraft = [];
    polyHistory = [];
    activeSegmentId = seg.id;
    if (seg.labelId != null) {
      selectedLabelId = seg.labelId;
      renderLabelGrid();
    }
    rebuildSegPointSet();
    isoModeAdd = false;
    paintIsolationState();
    polyDraft = [];
    polyLastClick = null;
    setTool("polygon");
    syncOrbitLock();
    updatePolyOverlay();
    renderSegmentList();
    toast(
      "编辑分割 #" +
        seg.id +
        " · " +
        seg.groupName +
        "/" +
        seg.labelName +
        " · " +
        seg.pointCount.toLocaleString() +
        " 点" +
        (seg.frameCount > 1 ? "（" + seg.frameCount + " 帧）" : "") +
        " · Shift 切换",
      2600,
    );
  }

  /**
   * 删除一条分割记录。
   * 删除范围按「当前视图可见的帧」界定，避免叠帧标注出的跨帧记录被整条抹掉：
   *   单帧视图 → 只删当前帧上的点，其他帧的分割保持不变
   *   叠帧开启 → 删所有可见帧上的点，全部清空后才真正移除该记录
   */
  /**
   * 按「当前视图可见的帧」批量删除分割记录（合并为一次撤销）。
   *   单帧视图 → 只删当前帧上的点，其他帧的分割保持不变
   *   叠帧开启 → 删所有可见帧上的点，全部清空后才真正移除该记录
   * @returns {{dropped:number[], trimmed:Array<{id:number,framesLeft:number,removed:number}>, skipped:number[]}}
   */
  function removeSegmentsInScope(ids) {
    const out = { dropped: [], trimmed: [], skipped: [] };
    const scope = new Set(
      overlapActive() ? activeOverlapFrames() : [currentFrameIndex],
    );
    scope.add(currentFrameIndex);
    const jobs = [];
    (ids || []).forEach((id) => {
      const seg = segmentList.find((s) => s.id === id);
      if (!seg) {
        out.skipped.push(id);
        return;
      }
      const fp = seg.framePoints || {};
      const targets = Object.keys(fp)
        .map(Number)
        .filter((fi) => scope.has(fi) && fp[fi] && fp[fi].length);
      if (!targets.length) {
        out.skipped.push(id);
        return;
      }
      jobs.push({ seg: seg, targets: targets });
    });
    if (!jobs.length) return out;

    pushUndo(
      "删除 " +
        (jobs.length > 1 ? jobs.length + " 条分割" : "分割 #" + jobs[0].seg.id),
    );

    jobs.forEach((job) => {
      const seg = job.seg;
      const fp = seg.framePoints;
      job.targets.forEach((fi) => {
        delete fp[fi];
      });
      // 重新统计剩余点数 / 帧数
      let total = 0;
      const left = [];
      Object.keys(fp).forEach((k) => {
        const n = fp[k] ? fp[k].length : 0;
        if (!n) return;
        total += n;
        left.push(Number(k));
      });
      if (!total) {
        const idx = segmentList.indexOf(seg);
        if (idx >= 0) segmentList.splice(idx, 1);
        if (segBoxSegId === seg.id) clearSegmentOutline();
        selectedSegIds.delete(seg.id);
        out.dropped.push(seg.id);
      } else {
        left.sort((a, b) => a - b);
        seg.pointCount = total;
        seg.frameCount = left.length;
        seg.frameIndex = left[0];
        out.trimmed.push({
          id: seg.id,
          framesLeft: left.length,
          removed: job.targets.length,
        });
      }
    });

    repaintAllVisibleFrames();
    renderSegmentList();
    scheduleSave();
    refreshUI();
    return out;
  }

  /**
   * 删除一条分割记录（列表行 ✕）。
   * 删除范围按「当前视图可见的帧」界定，避免叠帧标注出的跨帧记录被整条抹掉。
   */
  function deleteSegment(id) {
    const seg = segmentList.find((s) => s.id === id);
    if (!seg) return;
    // 正在隔离编辑这条分割时不从列表直接删，避免隔离态与记录不同步
    if (polyIso && activeSegmentId === id) {
      toast("隔离编辑中，按 Esc 退出后再删除", 2200);
      return;
    }
    const r = removeSegmentsInScope([id]);
    if (r.dropped.length) {
      toast("已删除分割 #" + id);
      return;
    }
    const t = r.trimmed.find((x) => x.id === id);
    if (!t) return;
    toast(
      "已从本" +
        (t.removed > 1 ? " " + t.removed + " 帧" : "帧") +
        "移除分割 #" +
        id +
        "（其余 " +
        t.framesLeft +
        " 帧保留）",
    );
  }

  /**
   * Backspace / Delete：删除当前选中的分割。
   * 选中来源：多选集合 selectedSegIds 优先，否则用单选示廓框 segBoxSegId。
   */
  function deleteSelectedSegments() {
    if (polyIso) {
      toast("隔离编辑中，按 Esc 退出后再删除", 2200);
      return;
    }
    let ids = Array.from(selectedSegIds);
    if (!ids.length && segBoxSegId != null) ids = [segBoxSegId];
    if (!ids.length) {
      toast("先点选一个分割（Shift / Ctrl 可多选），再按 Backspace 删除", 2600);
      return;
    }
    const r = removeSegmentsInScope(ids);
    if (!r.dropped.length && !r.trimmed.length) {
      toast("选中的分割在本帧没有点，未删除", 2000);
      return;
    }
    ids.forEach((id) => selectedSegIds.delete(id));
    updateMergeInfo();
    renderSegmentList();
    const bits = [];
    if (r.dropped.length)
      bits.push("删除 " + r.dropped.map((i) => "#" + i).join(" "));
    if (r.trimmed.length)
      bits.push(
        "本帧移除 " +
          r.trimmed.map((t) => "#" + t.id).join(" ") +
          "（其他帧保留）",
      );
    toast("Backspace · " + bits.join("；"), 2800);
  }

  /** 清空当前帧的所有分割记录 */
  function clearFrameSegments() {
    if (!segmentList.length) return;
    pushUndo("清空当前帧分割");
    segmentList.forEach((s) => {
      if (s.framePoints) delete s.framePoints[currentFrameIndex];
    });
    segmentList = segmentList.filter((s) => s.pointCount > 0);
    repaintAllVisibleFrames();
    renderSegmentList();
    refreshUI();
  }

  /** 只还原几何与状态（供切帧等内部调用） */
  function restoreIsolatedGeometry() {
    frames.forEach((f, i) => {
      restoreIsolatedGeometryFor(i);
    });
    // 叠帧未开启时只有当前帧可见
    if (!overlapActive()) {
      frames.forEach((f, i) => {
        if (f.object) f.object.visible = i === currentFrameIndex;
      });
    }
  }

  /** 按点下标数组重建隔离几何 */
  function applyIsolationFromIndices(indices, frameIdx) {
    const fi = typeof frameIdx === "number" ? frameIdx : currentFrameIndex;
    const f = frames[fi];
    if (!f || !f.object || !f.positions) return;
    const obj = f.object;
    if (!f.isoSaved) f.isoSaved = { geometry: obj.geometry };
    const pos = f.positions;
    // 颜色基准：优先取当前几何的颜色数组；
    // 长度不匹配时就用默认高度色重算，
    // 不能依赖 isoSaved（它可能已被上游释放）
    const curAttr = obj.geometry.getAttribute("color");
    const savedAttr = f.isoSaved.geometry.getAttribute("color");
    let srcColors = null;
    if (curAttr && curAttr.count === pos.length / 3) srcColors = curAttr.array;
    else if (savedAttr && savedAttr.count === pos.length / 3) srcColors = savedAttr.array;

    const m = indices.length;
    const p2 = new Float32Array(m * 3);
    const c2 = new Float32Array(m * 3);
    for (let k = 0; k < m; k++) {
      const i = indices[k];
      p2[k * 3] = pos[i * 3];
      p2[k * 3 + 1] = pos[i * 3 + 1];
      p2[k * 3 + 2] = pos[i * 3 + 2];
      if (srcColors) {
        c2[k * 3] = srcColors[i * 3];
        c2[k * 3 + 1] = srcColors[i * 3 + 1];
        c2[k * 3 + 2] = srcColors[i * 3 + 2];
      }
    }
    // 无法复用旧颜色时，先按高度着色填充，
    // 保证 color 属性始终存在（否则 vertexColors 会渲染成黑色）
    if (!srcColors) paintCloudColors(p2, c2);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(p2, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(c2, 3));
    obj.geometry.dispose();
    obj.geometry = geo;
    obj.visible = true;
    // 记录几何下标 -> 原始全量下标的映射
    f.geoIndexMap =
      indices instanceof Uint32Array ? indices.slice() : Uint32Array.from(indices);
  }

  /** 重建「已分割点」查找表（仅当前帧） */
  function rebuildSegPointSet() {
    segPointSet = segPointsOfFrame(currentFrameIndex);
    // 分割点集变化后同步未分割点数提示
    updateUnsegHint();
  }

  /** 隔离点集是否存在（任一帧有点） */
  function isoActive() {
    if (!polyIso) return false;
    return Object.keys(polyIso).some((k) => polyIso[k] && polyIso[k].length);
  }

  /** 取某帧的隔离点下标数组 */
  function isoOf(fi) {
    if (!polyIso) return [];
    return polyIso[fi] || [];
  }

  /** 隔离点集总点数 */
  function isoTotal() {
    if (!polyIso) return 0;
    let n = 0;
    Object.keys(polyIso).forEach((k) => {
      if (polyIso[k]) n += polyIso[k].length;
    });
    return n;
  }

  /** 隔离点集涉及的帧数 */
  function isoFrameCount() {
    if (!polyIso) return 0;
    return Object.keys(polyIso).filter((k) => polyIso[k] && polyIso[k].length).length;
  }

  /** 从 {fi: Set} 形式生成 polyIso */
  function isoFromSets(sets) {
    const out = {};
    Object.keys(sets).forEach((k) => {
      const fi = Number(k);
      const s = sets[k];
      if (s && s.size) out[fi] = Uint32Array.from(s);
    });
    return Object.keys(out).length ? out : null;
  }

  /** 根据 polyIso 生成 {fi: Set} */
  function isoToSets() {
    const out = {};
    if (!polyIso) return out;
    Object.keys(polyIso).forEach((k) => {
      const fi = Number(k);
      out[fi] = new Set(polyIso[fi] || []);
    });
    return out;
  }

  /** 当前隔离编辑需要处理的帧（单帧：只有当前帧；叠帧：所有参与帧） */
  function isolationFrames() {
    if (!overlapActive()) return [currentFrameIndex];
    return Array.from(
      new Set(activeOverlapFrames().concat([currentFrameIndex])),
    )
      .filter((i) => i >= 0 && i < frames.length)
      .sort((a, b) => a - b);
  }

  /**
   * 隔离编辑态下的上色与几何处理。
   * 叠帧开启时对「每个参与帧」分别处理：
   *   删点模式 —— 各帧都剪裁到该帧自己的分割点，只显示被框选的点云
   *   增点模式 —— 各帧恢复全量，本分割标签色 / 其他已分割灰色 / 未分割白色
   */
  function paintIsolationState() {
    const list = isolationFrames();
    const seg = segmentList.find((s) => s.id === activeSegmentId);

    if (!isoModeAdd) {
      // ---- 删点模式：只显示已框选的点 ----
      list.forEach((fi) => {
        const f = frames[fi];
        if (!f || !f.object) return;
        // 该帧在本分割中的点
        const idxs = isoOf(fi);
        if (!idxs.length) {
          // 该帧没有本分割的点：直接隐藏，避免显示全量干扰
          restoreIsolatedGeometryFor(fi);
          f.object.visible = false;
          return;
        }
        applyIsolationFromIndices(idxs, fi);
        f.object.visible = true;
        const attr = f.object.geometry.getAttribute("color");
        if (attr) {
          const arr = attr.array;
          const c = new THREE.Color(
            seg ? seg.color || currentSegColor() : currentSegColor(),
          );
          for (let k = 0; k < idxs.length; k++) {
            arr[k * 3] = c.r;
            arr[k * 3 + 1] = c.g;
            arr[k * 3 + 2] = c.b;
          }
          attr.needsUpdate = true;
        }
      });
      return;
    }

    // ---- 增点模式：各帧恢复全量（但仍需剔除隐藏点）并按状态上色 ----
    const labColor = new THREE.Color(
      seg ? seg.color || currentSegColor() : currentSegColor(),
    );
    const grey = 0.36;
    list.forEach((fi) => {
      const f = frames[fi];
      if (!f || !f.object) return;
      restoreIsolatedGeometryFor(fi);
      f.object.visible = true;
      // 隐藏的点不应出现在增点模式里：先剔除
      stripHiddenPointsFor(fi);
      const attr = f.object.geometry.getAttribute("color");
      if (!attr) return;
      const arr = attr.array;
      const posAttr = f.object.geometry.getAttribute("position");
      const geoCount = posAttr ? posAttr.count : f.positions.length / 3;
      // 建立 全量下标 -> 几何下标 的反向映射
      const map = f.geoIndexMap || null;
      const reverse = new Map();
      if (map) {
        for (let g = 0; g < map.length; g++) reverse.set(map[g], g);
      }
      const toGeo = (orig) => (reverse.size ? reverse.get(orig) : orig);
      // 未分割 -> 白色（开启「高亮未分割点」时改为琥珀色）
      const uc = unsegHighlight ? unsegColor() : null;
      for (let i = 0; i < geoCount; i++) {
        arr[i * 3] = uc ? uc.r : 1.0;
        arr[i * 3 + 1] = uc ? uc.g : 1.0;
        arr[i * 3 + 2] = uc ? uc.b : 1.0;
      }
      // 已分割（该帧）-> 灰色
      const occupied = segPointsOfFrame(fi);
      occupied.forEach((i) => {
        const gi = toGeo(i);
        if (gi === undefined) return;
        arr[gi * 3] = grey;
        arr[gi * 3 + 1] = grey;
        arr[gi * 3 + 2] = grey;
      });
      // 本分割（该帧）-> 标签颜色
      const own = isoOf(fi);
      for (let k = 0; k < own.length; k++) {
        const gi = toGeo(own[k]);
        if (gi === undefined) continue;
        arr[gi * 3] = labColor.r;
        arr[gi * 3 + 1] = labColor.g;
        arr[gi * 3 + 2] = labColor.b;
      }
      attr.needsUpdate = true;
    });
  }

  /**
   * 按「当前隐藏状态」重建该帧几何。
   * 重建一律以 f.positions（原始全量坐标）为基准，不依赖当前几何状态，
   * 因此可以反复调用而不会叠加剔除。不负责染色（调用方需重绘）。
   */
  function stripHiddenPointsFor(fi) {
    const f = frames[fi];
    if (!f || !f.object || !f.positions) return;
    const hideSet = hiddenPointsOfFrame(fi);
    const n = f.positions.length / 3;
    const keep = [];
    if (hideSet.size) {
      for (let i = 0; i < n; i++) {
        if (!hideSet.has(i)) keep.push(i);
      }
    } else {
      for (let i = 0; i < n; i++) keep.push(i);
    }
    if (keep.length === n) {
      // 无需剔除：若当前几何已是完整的，直接返回
      const curAttr = f.object.geometry.getAttribute("position");
      if (curAttr && curAttr.count === n && !f.geoIndexMap) return;
      // 否则从原始坐标重建完整几何（不依赖 isoSaved，
      // 因为它可能已被释放）
      const pos0 = f.positions;
      const p3 = new Float32Array(n * 3);
      p3.set(pos0.subarray(0, n * 3));
      const c3 = new Float32Array(n * 3);
      paintCloudColors(p3, c3);
      const g3 = new THREE.BufferGeometry();
      g3.setAttribute("position", new THREE.BufferAttribute(p3, 3));
      g3.setAttribute("color", new THREE.BufferAttribute(c3, 3));
      if (f.isoSaved && f.isoSaved.geometry && f.isoSaved.geometry !== g3) {
        f.isoSaved.geometry.dispose();
      }
      f.isoSaved = null;
      if (f.object.geometry) f.object.geometry.dispose();
      f.object.geometry = g3;
      f.object.visible = true;
      f.geoIndexMap = null;
      return;
    }
    // 从原始坐标重建几何，颜色按默认高度色填充
    const pos = f.positions;
    const m = keep.length;
    const p2 = new Float32Array(m * 3);
    const c2 = new Float32Array(m * 3);
    for (let k = 0; k < m; k++) {
      const i = keep[k];
      p2[k * 3] = pos[i * 3];
      p2[k * 3 + 1] = pos[i * 3 + 1];
      p2[k * 3 + 2] = pos[i * 3 + 2];
    }
    paintCloudColors(p2, c2);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(p2, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(c2, 3));
    // 原完整几何不再需要（将来需要时可从 positions 重建）
    if (f.isoSaved) {
      if (f.isoSaved.geometry && f.isoSaved.geometry !== geo) f.isoSaved.geometry.dispose();
      f.isoSaved = null;
    }
    if (f.object.geometry) f.object.geometry.dispose();
    f.object.geometry = geo;
    f.object.visible = true;
    f.geoIndexMap = Uint32Array.from(keep);
  }

  /** 还原指定帧的隔离几何 */
  function restoreIsolatedGeometryFor(fi) {
    const f = frames[fi];
    if (!f) return;
    if (f.isoSaved && f.object) {
      f.object.geometry.dispose();
      f.object.geometry = f.isoSaved.geometry;
      f.isoSaved = null;
    }
    f.geoIndexMap = null;
  }

  /**
   * 覆盖开关：默认关闭，已分割点不可被其他标签重新框选；
   * 开启后允许把已分割的点归入当前标签（从原分割中移除）。
   */
  function setOverwriteMode(on) {
    overwriteMode = !!on;
    if ($("btnOverwrite")) {
      $("btnOverwrite").classList.toggle("on", overwriteMode);
      $("btnOverwrite").textContent = overwriteMode ? "覆盖开" : "覆盖";
    }
    toast(
      overwriteMode
        ? "覆盖已开启：可将已分割点归入当前标签"
        : "覆盖已关闭：已分割点不可操作",
      2000,
    );
  }

  /** 从所有分割记录中移除指定点（供覆盖使用） */
  function removePointsFromOtherSegments(indices) {
    return removePointsFromOtherSegmentsInFrame(currentFrameIndex, indices);
  }

  /** 从所有分割记录中移除指定帧的指定点 */
  function removePointsFromOtherSegmentsInFrame(fi, indices) {
    const set = new Set(indices);
    let moved = 0;
    segmentList.forEach((seg) => {
      if (seg.id === activeSegmentId) return;
      const arr = seg.framePoints && seg.framePoints[fi];
      if (!arr || !arr.length) return;
      const before = arr.length;
      seg.framePoints[fi] = arr.filter((i) => !set.has(i));
      if (seg.framePoints[fi].length !== before) {
        moved += before - seg.framePoints[fi].length;
        if (!seg.framePoints[fi].length) delete seg.framePoints[fi];
        // 重算统计
        let total = 0,
          fc = 0;
        Object.keys(seg.framePoints).forEach((k) => {
          if (seg.framePoints[k].length) {
            total += seg.framePoints[k].length;
            fc++;
          }
        });
        seg.pointCount = total;
        seg.frameCount = fc;
      }
    });
    // 清理空分割
    segmentList = segmentList.filter((s) => s.pointCount > 0);
    return moved;
  }

  /** 同步主视图左上角的模式徽标（提醒当前是增点还是删点） */
  function syncIsolationOutline() {
    const badge = $("isoBadge");
    if (!badge) return;
    const active = !!polyIso;
    badge.classList.toggle("show", active);
    badge.classList.toggle("add", active && isoModeAdd);
    badge.classList.toggle("del", active && !isoModeAdd);
    badge.textContent = !active
      ? ""
      : isoModeAdd
        ? "增点模式 · 框选白色未分割点"
        : "删点模式 · 框选移除本分割点";
  }

  /** 切换隔离编辑模式（增点 / 删点） */
  function toggleIsoMode() {
    if (!polyIso) return;
    isoModeAdd = !isoModeAdd;
    paintIsolationState();
    syncIsolationOutline();
    updatePolyOverlay();
    toast(isoModeAdd ? "增点模式：可纳入白色未分割点" : "删点模式：可移除本分割的点", 1800);
  }

  /** 撤销上一次多边形增/删点操作（按下标集合回滚） */
  function undoIsoEdit() {
    if (!isoActive() || !polyHistory.length) {
      toast("没有可撤销的操作");
      return;
    }
    const last = polyHistory.pop();
    const sets = isoToSets();
    const fi = last.fi != null ? last.fi : currentFrameIndex;
    if (!sets[fi]) sets[fi] = new Set();
    if (last.type === "add") last.idx.forEach((i) => sets[fi].delete(i));
    else last.idx.forEach((i) => sets[fi].add(i));
    polyIso = isoFromSets(sets);
    syncSegFromIso();
    rebuildSegPointSet();
    paintIsolationState();
    updatePolyOverlay();
    renderSegmentList();
    scheduleSave();
    toast("已撤销 " + last.idx.length.toLocaleString() + " 点", 1600);
  }

  // ===================== main pointer =====================
  /** 右键：轨道平移由 OrbitControls 处理；此处仅屏蔽浏览器菜单 */
  // ===================== 右键点云：更改类别 =====================
  function closeSegContextMenu() {
    const m = $("segCtxMenu");
    if (m) m.hidden = true;
  }

  /** 在光标处弹出类别菜单，列出标签表全部类别并标出当前类别 */
  function openSegContextMenu(clientX, clientY, seg, fi) {
    const menu = $("segCtxMenu");
    if (!menu || !seg) return;
    const head =
      '<div class="ctx-menu-head">#' +
      seg.id +
      " · 当前 <b>" +
      esc(seg.labelName || "未分类") +
      "</b>" +
      "<br>第 " +
      (fi + 1) +
      " 帧 · " +
      (seg.pointCount || 0).toLocaleString() +
      " 点 → 改为：</div>";
    const body = LABEL_GROUPS.map((g) => {
      const items = DEFAULT_LABELS.filter((l) => l.group === g.id);
      if (!items.length) return "";
      return (
        '<div class="ctx-menu-group">' +
        g.name +
        "</div>" +
        items
          .map(
            (l) =>
              '<button type="button" class="lbl-menu-item' +
              (l.id === seg.labelId ? " cur" : "") +
              '" data-ctx-label="' +
              l.id +
              '" style="--lb:' +
              l.color +
              '">' +
              '<span class="lbl-menu-dot" style="background:' +
              l.color +
              '"></span>' +
              "<span>" +
              l.name +
              "</span></button>",
          )
          .join("")
      );
    }).join("");
    menu.innerHTML =
      head + body + '<div class="ctx-menu-tip">Esc 或点击别处关闭</div>';
    menu.hidden = false;
    const w = menu.offsetWidth || 190;
    const h = menu.offsetHeight || 340;
    menu.style.left =
      Math.max(4, Math.min(clientX, window.innerWidth - w - 8)) + "px";
    menu.style.top =
      Math.max(4, Math.min(clientY, window.innerHeight - h - 8)) + "px";
    menu.querySelectorAll("[data-ctx-label]").forEach((el) => {
      el.onclick = (ev) => {
        ev.stopPropagation();
        changeSegmentLabel(seg.id, Number(el.getAttribute("data-ctx-label")));
        closeSegContextMenu();
      };
    });
  }

  /** 修改一条分割记录的语义类别：点集不变，跨帧记录整体生效 */
  function changeSegmentLabel(segId, labelId) {
    const seg = segmentList.find((s) => s.id === segId);
    const l = getLabel(labelId);
    if (!seg || !l) return;
    if (seg.labelId === l.id && seg.labelName === l.name) {
      toast("#" + seg.id + " 已是「" + l.name + "」", 1600);
      return;
    }
    pushUndo("修改 #" + segId + " 的类别");
    const old = seg.labelName || "未分类";
    seg.labelId = l.id;
    seg.labelName = l.name;
    seg.color = l.color;
    const g = LABEL_GROUPS.find((x) => x.id === l.group);
    if (g) seg.groupName = g.name;
    // 改完必须看得见：解除目标类别的组级隐藏
    hiddenLabels.delete(l.name);
    applyVisibilityAndRepaint();
    repaintSegmentsOnCurrentFrame();
    rebuildSegPointSet();
    renderSegmentList();
    refreshUI();
    saveNow(true);
    toast("#" + seg.id + "：" + old + " → " + l.name, 2200);
  }

  function onContextMenu(e) {
    e.preventDefault();
    const down = ctxRightDown;
    ctxRightDown = null;
    if (!down) return;
    const p = eventToCanvasPx(e);
    // 右键拖动是在平移视图，不应弹出菜单
    if (Math.hypot(p.x - down.x, p.y - down.y) > 5) return;
    const hit = pickSegmentHit(p.x, p.y, 14);
    if (!hit) {
      closeSegContextMenu();
      return;
    }
    openSegContextMenu(e.clientX, e.clientY, hit.seg, hit.frameIndex);
  }

  /** 主画布左键按下 */
  // ===================== 铅笔式自由圈选 =====================
  /** 释放指针捕获并清空拖动状态 */
  function resetFreehand() {
    if (!freehand) return;
    const pid = freehand.pointerId;
    freehand = null;
    if (pid != null && renderer && renderer.domElement) {
      try {
        if (renderer.domElement.hasPointerCapture(pid))
          renderer.domElement.releasePointerCapture(pid);
      } catch (_) {
        /* 指针已释放 */
      }
    }
  }

  /** 放弃本次拖动画出的轨迹，草稿回到按下前的状态 */
  function cancelFreehand() {
    if (!freehand) return;
    const baseLen = freehand.baseLen;
    resetFreehand();
    if (polyDraft.length > baseLen) polyDraft = polyDraft.slice(0, baseLen);
    updatePolyOverlay();
  }

  /** 拖动采样时按帧节流 SVG 重绘，避免高频拼字符串 */
  function schedulePolyOverlay() {
    if (polyOverlayRaf) return;
    polyOverlayRaf = requestAnimationFrame(() => {
      polyOverlayRaf = 0;
      updatePolyOverlay();
    });
  }

  /** 点到线段的距离（RDP 简化用） */
  function freehandDistToSeg(p, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
    let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  }

  /** RDP 简化 + 均匀抽稀：轨迹点太多会让逐点射线判定变慢 */
  function simplifyTrail(pts, tol, maxPts) {
    if (pts.length <= 3) return pts.slice();
    const keep = new Uint8Array(pts.length);
    keep[0] = 1;
    keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const seg = stack.pop();
      const s = seg[0];
      const e = seg[1];
      let maxD = -1;
      let idx = -1;
      for (let i = s + 1; i < e; i++) {
        const d = freehandDistToSeg(pts[i], pts[s], pts[e]);
        if (d > maxD) {
          maxD = d;
          idx = i;
        }
      }
      if (idx > 0 && maxD > tol) {
        keep[idx] = 1;
        stack.push([s, idx], [idx, e]);
      }
    }
    let out = [];
    for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
    if (out.length > maxPts) {
      const step = (out.length - 1) / (maxPts - 1);
      const thinned = [];
      for (let i = 0; i < maxPts - 1; i++)
        thinned.push(out[Math.round(i * step)]);
      thinned.push(out[out.length - 1]);
      out = thinned;
    }
    return out;
  }

  /** 按住左键移动：超过阈值才进入笔刷，之后按最小间距采样 */
  function handleFreehandMove(e) {
    if (!freehand) return;
    if (
      e.pointerId != null &&
      freehand.pointerId != null &&
      e.pointerId !== freehand.pointerId
    )
      return;
    const px = eventToCanvasPx(e);
    if (!freehand.active) {
      if (
        Math.hypot(px.x - freehand.start.x, px.y - freehand.start.y) <
        FREEHAND_START_DIST
      )
        return;
      freehand.active = true;
      freehand.dblCandidate = false;
      polyDraft = polyDraft.slice(0, freehand.baseLen);
      freehand.trail = [{ x: freehand.start.x, y: freehand.start.y }];
      polyDraft.push(freehand.trail[0]);
    }
    const trail = freehand.trail;
    const last = trail[trail.length - 1];
    if (Math.hypot(px.x - last.x, px.y - last.y) < FREEHAND_SAMPLE_DIST)
      return;
    const p = { x: px.x, y: px.y };
    trail.push(p);
    polyDraft.push(p);
    if (trail.length > FREEHAND_MAX_TRAIL) {
      const th = [trail[0]];
      for (let i = 1; i < trail.length - 1; i += 2) th.push(trail[i]);
      th.push(trail[trail.length - 1]);
      freehand.trail = th;
      polyDraft = polyDraft.slice(0, freehand.baseLen).concat(th);
    }
    schedulePolyOverlay();
  }

  /** 闭合当前草稿：隔离编辑态应用增删点，否则按选区新建分割 */
  function closePolygonDraft() {
    if (polyDraft.length < 3) {
      toast("至少需要 3 个点才能闭合");
      return false;
    }
    const poly = polyDraft.slice();
    resetFreehand();
    polyLastClick = null;
    if (polyIso) {
      applyPolygonToSegment(poly);
      polyDraft = [];
      updatePolyOverlay();
    } else {
      enterIsolation(poly);
    }
    return true;
  }

  /** 左键抬起：短按 = 单击落点 / 双击闭合，拖动 = 保留线段路径等待双击 */
  function onPolyPointerUp(e) {
    if (!freehand || e.button !== 0) return;
    if (
      e.pointerId != null &&
      freehand.pointerId != null &&
      e.pointerId !== freehand.pointerId
    )
      return;
    const fh = freehand;
    resetFreehand();
    if (fh.active) {
      const trail = fh.trail;
      // 刚过阈值的手抖不该算一次描边：轨迹太短时回退为普通单击
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (let i = 0; i < trail.length; i++) {
        const p = trail[i];
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      if (trail.length < 4 || Math.hypot(maxX - minX, maxY - minY) < 24) {
        polyDraft = polyDraft.slice(0, fh.baseLen);
        polyDraft.push({ x: fh.start.x, y: fh.start.y });
        polyLastClick = {
          x: fh.start.x,
          y: fh.start.y,
          t: performance.now(),
        };
        updatePolyOverlay();
        return;
      }
      let simplified = simplifyTrail(
        trail,
        FREEHAND_SIMPLIFY_TOL,
        FREEHAND_MAX_POINTS,
      );
      // 近似直线被简化成两点时补一个中点，保证后续双击能闭合成面
      if (simplified.length < 3 && trail.length >= 3) {
        simplified = [
          trail[0],
          trail[Math.floor(trail.length / 2)],
          trail[trail.length - 1],
        ];
      }
      // 松手只把轨迹并入草稿，线段路径保留在视图上，不自动闭合提交
      polyDraft = polyDraft.slice(0, fh.baseLen).concat(simplified);
      polyLastClick = null;
      updatePolyOverlay();
      toast("轨迹已保留 · 双击完成绘制", 1800);
      return;
    }
    // 没有产生拖动：完全保留原有的单击 / 双击语义
    if (fh.dblCandidate) {
      polyLastClick = null;
      // 双击的第一次点击会多落一个重合顶点，闭合前去掉避免形状出现尖刺
      const n = polyDraft.length;
      if (n >= 4) {
        const a = polyDraft[n - 1];
        const b = polyDraft[n - 2];
        if (Math.hypot(a.x - b.x, a.y - b.y) < 12) polyDraft.pop();
      }
      closePolygonDraft();
      return;
    }
    polyDraft.push({ x: fh.start.x, y: fh.start.y });
    polyLastClick = {
      x: fh.start.x,
      y: fh.start.y,
      t: performance.now(),
    };
    updatePolyOverlay();
  }

  function onMouseDown(e) {
    if (e.button === 2) {
      ctxRightDown = eventToCanvasPx(e);
      return;
    }
    if (e.button !== 0) return;
    if (tool === "measure") {
      const p = getMainViewPlanePoint(e);
      if (p) addMeasurePoint(p);
      return;
    }
    // Alt 按住：交给 OrbitControls 旋转视图（任何状态都一致）
    if (e.altKey) return;

    // 隔离编辑态：也用多边形工具操作（增点 / 删点）
    const inIso = !!polyIso;
    // 非隔离且非绘制工具：双击已分割点云 -> 重新进入隔离
    if (!inIso && tool !== "polygon") {
      const p0 = eventToCanvasPx(e);
      const now0 = performance.now();
      const isDbl0 =
        segLastClick &&
        now0 - segLastClick.t < 900 &&
        Math.abs(p0.x - segLastClick.x) < 8 &&
        Math.abs(p0.y - segLastClick.y) < 8;
      segLastClick = { x: p0.x, y: p0.y, t: now0 };
      if (isDbl0) {
        segLastClick = null;
        const hit = pickSegmentHit(p0.x, p0.y, 16);
        if (hit) {
          // 命中的分割不在当前帧时（叠帧下常见）：
          // 先切换到它所在的帧，再进入隔离编辑
          if (hit.frameIndex !== currentFrameIndex) {
            showFrame(hit.frameIndex);
            toast("已切换到第 " + (hit.frameIndex + 1) + " 帧", 1600);
          }
          reenterSegmentIsolation(hit.seg.id);
        }
        return;
      }
      // 单击待 pointerup 时判定（避开拖动旋转）
      segPress = { x: p0.x, y: p0.y };
      return;
    }
    // 隔离中但当前不是多边形工具：不处理（左键不旋转，右键平移）
    if (inIso && tool !== "polygon") return;

    // ---- 多边形落点 / 双击闭合 / 按住拖动描边 ----
    // 按下时先不落点：等抬起时才能区分「单击」与「铅笔描边」。
    // 描边松手只并入草稿并保留线段路径，最终一律由双击闭合。
    const px = eventToCanvasPx(e);
    const now = performance.now();
    const dblCandidate =
      !!polyLastClick &&
      now - polyLastClick.t < 1200 &&
      Math.abs(px.x - polyLastClick.x) < 10 &&
      Math.abs(px.y - polyLastClick.y) < 10;
    freehand = {
      pointerId: e.pointerId,
      start: { x: px.x, y: px.y },
      baseLen: polyDraft.length,
      trail: [],
      active: false,
      dblCandidate: dblCandidate,
    };
    try {
      renderer.domElement.setPointerCapture(e.pointerId);
    } catch (_) {
      /* 不支持指针捕获时由 window 的 pointerup 兜底 */
    }
    updatePolyOverlay();
  }

  /**
   * 把多边形内的点按当前隔离模式处理：
   *   增点模式 —— 只纳入「未分割」的点（已分割点不可操作）
   *   删点模式 —— 只移除属于本分割的点
   */
  /**
   * 把多边形内的点按当前隔离模式处理。
   * 叠帧下会对「每个参与帧」分别做屏幕投影判定，
   * 因此可以一次增删所有相关帧上的点。
   */
  function applyPolygonToSegment(poly) {
    const framesToDo = isolationFrames();
    const sets = isoToSets(); // {fi: Set}
    let changed = 0;
    let stolenTotal = 0;

    framesToDo.forEach((fi) => {
      const hits = pointsInPolygonMaskForFrame(poly, fi);
      if (!hits.length) return;
      if (!sets[fi]) sets[fi] = new Set();
      const own = sets[fi];
      // 该帧下被其他分割占用的点
      const occupied = segPointsOfFrame(fi);

      if (isoModeAdd) {
        const added = [];
        const stolen = [];
        for (let k = 0; k < hits.length; k++) {
          const i = hits[k];
          if (own.has(i)) continue;
          if (occupied.has(i)) {
            // 已被其他分割占用：仅在覆盖模式下可抢占
            if (overwriteMode) stolen.push(i);
            continue;
          }
          added.push(i);
        }
        if (stolen.length) {
          const moved = removePointsFromOtherSegmentsInFrame(fi, stolen);
          stolenTotal += moved;
          stolen.forEach((i) => own.add(i));
        }
        if (added.length) added.forEach((i) => own.add(i));
        const c = added.length + stolen.length;
        if (c) polyHistory.push({ type: "add", fi: fi, idx: added.concat(stolen) });
        changed += c;
      } else {
        const removed = [];
        for (let k = 0; k < hits.length; k++) {
          const i = hits[k];
          if (own.has(i)) removed.push(i);
        }
        if (removed.length) {
          polyHistory.push({ type: "del", fi: fi, idx: removed });
          removed.forEach((i) => own.delete(i));
          changed += removed.length;
        }
      }
    });

    if (!changed) {
      toast(
        isoModeAdd
          ? "多边形内没有可纳入的未分割点"
          : "多边形内没有本分割的点",
        1600,
      );
      return;
    }

    // 隔离范围内的点被剔除到 0：不能停在「空隔离」里（此时已无点可操作，也画不了框）。
    // 判空必须按「本次隔离范围」而不是整条记录：
    //   单帧隔离时 polyIso 里仍装着同一条记录在其他帧的点，
    //   用「整条记录为空」判断会永远不成立，隔离就退不出去。
    const emptyInScope =
      !framesToDo.length ||
      framesToDo.every((fi) => !(sets[fi] && sets[fi].size));
    if (emptyInScope) {
      const segId = activeSegmentId;
      const seg =
        segId != null ? segmentList.find((s) => s.id === segId) : null;
      let dropped = false;
      let keptFrames = 0;
      if (seg) {
        if (!seg.framePoints) seg.framePoints = {};
        // 只写回隔离范围内的帧：空的删掉，剩下的按当前点集写；
        // 范围外的帧一律不动（单帧删除不影响其他帧）。
        framesToDo.forEach((fi) => {
          const s = sets[fi];
          if (s && s.size) seg.framePoints[fi] = Array.from(s);
          else delete seg.framePoints[fi];
        });
        let total = 0;
        let fc = 0;
        Object.keys(seg.framePoints).forEach((k) => {
          const a = seg.framePoints[k];
          if (a && a.length) {
            total += a.length;
            fc++;
          }
        });
        seg.pointCount = total;
        seg.frameCount = fc;
        const ids = Object.keys(seg.framePoints)
          .map(Number)
          .sort((a, b) => a - b);
        seg.frameIndex = ids.length ? ids[0] : currentFrameIndex;
        if (!total) {
          const si = segmentList.indexOf(seg);
          if (si >= 0) segmentList.splice(si, 1);
          if (segBoxSegId === seg.id) clearSegmentOutline();
          selectedSegIds.delete(seg.id);
          dropped = true;
        } else {
          keptFrames = fc;
        }
      }
      // 记录已按范围写好：清掉 polyIso 再走 exitIsolation，
      // 避免它用旧的隔离点集把刚才的删除结果覆盖回去。
      polyIso = null;
      exitIsolation({ silent: true });
      refreshUI();
      renderSegmentList();
      scheduleSave();
      toast(
        !dropped && seg
          ? "范围内点云已全部剔除 · 已退出隔离（其余 " +
              keptFrames +
              " 帧保留）"
          : "点云已全部剔除 · 已退出隔离并删除分割 #" + segId,
        2600,
      );
      return;
    }

    polyIso = isoFromSets(sets);
    lastStolenCount = stolenTotal;
    syncSegFromIso();
    rebuildSegPointSet();
    paintIsolationState();
    updatePolyOverlay();
    renderSegmentList();
    scheduleSave();
    const stolenTip = stolenTotal > 0 ? " · 覆盖 " + stolenTotal + " 点" : "";
    lastStolenCount = 0;
    toast(
      (isoModeAdd ? "已纳入 " : "已移除 ") +
        changed.toLocaleString() +
        " 点" +
        stolenTip +
        " · 共 " +
        isoTotal().toLocaleString() +
        " 点" +
        (isoFrameCount() > 1 ? "（" + isoFrameCount() + " 帧）" : ""),
      2000,
    );
  }

  /**
   * 浏览模式下的 pointerup：若未拖动，则视为单击。
   * - Shift / Ctrl / Cmd + 单击：把命中的分割加入/移出多选集合 selectedSegIds，
   *   效果与右侧列表的多选完全一致（可「合并选中」），并在主视图画多个示廓框。
   * - 普通单击：命中已分割点云就显示单个示廓框；点空处则取消。
   */
  function onMouseUpSeg(e) {
    if (!segPress) return;
    const p0 = segPress;
    segPress = null;
    if (e.button !== 0) return;
    const up = eventToCanvasPx(e);
    if (Math.hypot(up.x - p0.x, up.y - p0.y) > 5) return; // 拖动视图

    // ---- 修饰键：主视图多选分割（与列表多选共用 selectedSegIds）----
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      const hit = pickSegmentHit(up.x, up.y, 14);
      if (!hit) return; // 点空处不改变多选
      const seg = hit.seg;
      if (selectedSegIds.has(seg.id)) selectedSegIds.delete(seg.id);
      else selectedSegIds.add(seg.id);
      // 多选态下清掉单选示廓框，避免与多选框视觉冲突
      if (segBoxSegId != null) {
        clearSegmentOutline();
      }
      updateMergeInfo(); // 内部会同步多选示廓框
      renderSegmentList();
      toast(
        "已选 " +
          selectedSegIds.size +
          " 条分割（主视图 · 可「合并选中」）",
        1700,
      );
      return;
    }

    // ---- 普通单击：单选 + 示廓框，并退出多选态 ----
    const seg = pickSegmentAt(up.x, up.y, 14);
    if (seg) {
      // 退出多选：清空多选集合及多选框（普通单击语义 = 单选）
      if (selectedSegIds.size) {
        selectedSegIds.clear();
        updateMergeInfo();
      }
      if (seg.id === segBoxSegId) {
        clearSegmentOutline();
      } else {
        showSegmentOutline(seg.id, { jumpFrame: false, focus: false });
      }
      renderSegmentList();
    } else if (segBoxSegId != null || selectedSegIds.size) {
      clearSegmentOutline();
      if (selectedSegIds.size) {
        selectedSegIds.clear();
        updateMergeInfo();
      }
      renderSegmentList();
    }
  }

  /** 跟随鼠标显示世界坐标读数 + 多边形悬停点 */
  function onMouseMove(e) {
    if (hoverSubViewKey) return;
    if (tool === "polygon" && polyDraft.length) {
      const px = eventToCanvasPx(e);
      const h = $("polyHover");
      if (h) {
        h.setAttribute("cx", px.x.toFixed(1));
        h.setAttribute("cy", px.y.toFixed(1));
      }
      // 实时预览：草稿路径 + 光标点
      const live = $("polyPathLive");
      if (live) {
        const pts = polyDraft.concat([{ x: px.x, y: px.y }]);
        live.setAttribute(
          "d",
          "M" + pts.map((p) => p.x.toFixed(1) + " " + p.y.toFixed(1)).join("L"),
        );
      }
    }
    const el = $("infoMouse");
    if (!el) return;
    const p = getMainViewPlanePoint(e);
    el.textContent = p
      ? p.x.toFixed(2) + "/" + p.y.toFixed(2) + "/" + p.z.toFixed(2)
      : "-";
  }

  // ===================== load / export =====================
  function base64ToArrayBuffer(b64) {
    const bin = atob(b64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  /**
   * 解析一条点云条目 → Float32Array(xyz)。
   * 先看内容（PCD header 嗅探）再看扩展名：nuScenes 的 .bin 与内置帧的
   * "PCD 内容 + .bin 名字" 都能正确分派。loadFromEntries / 追加导入共用。
   */
  function parseFrameEntry(entry) {
    const buf = entry.arrayBuffer || base64ToArrayBuffer(entry.base64);
    const lowerName = entry.name.toLowerCase();
    if (lowerName.endsWith(".ply")) return parsePLY(buf);
    if (hasPCDHeader(buf)) return parsePCD(buf);
    if (lowerName.endsWith(".bin")) return parseBIN(buf);
    return parsePCD(buf);
  }

  /** 从内存条目加载：{ name, base64 } 或 { name, arrayBuffer } */
  async function loadFromEntries(entries) {
    setLoading(true);
    frames.forEach((f) => {
      if (f.object) {
        pointCloudGroup.remove(f.object);
        f.object.geometry.dispose();
        f.object.material.dispose();
      }
    });
    frames = [];
    clearPointCloudGroup();
    // 换数据源后旧的帧索引失效，清空叠帧选择与分割记录
    overlapSelection.clear();
    overlapEnabled = false;
    segmentList = [];
    segSeq = 0;
    activeSegmentId = null;
    segPointSet = new Set();
    resetUndo(); // 旧快照的点下标已失效
    if (freehand) cancelFreehand();
    polyDraft = [];
    polyLastClick = null;

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      try {
        const positions = parseFrameEntry(entry);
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

  /** 重新装数据前清空点云、叠帧选择与分割记录（与 loadFromEntries 的开头保持一致） */
  function resetForFrameLoad() {
    setLoading(true);
    frames.forEach((f) => {
      if (f.object) {
        pointCloudGroup.remove(f.object);
        f.object.geometry.dispose();
        f.object.material.dispose();
      }
    });
    frames = [];
    clearPointCloudGroup();
    overlapSelection.clear();
    overlapEnabled = false;
    segmentList = [];
    segSeq = 0;
    activeSegmentId = null;
    segPointSet = new Set();
    resetUndo(); // 旧快照的点下标已失效
    if (freehand) cancelFreehand();
    polyDraft = [];
    polyLastClick = null;
  }

  /** 取第 i 帧：没下载就先下载，再解析成几何体。成功返回 true */
  async function loadFrameAt(i, list) {
    const entry = list[i];
    if (!entry) return false;
    if (frames[i] && frames[i].object) return true;
    if (!entry.base64 && !entry.arrayBuffer && entry.__src)
      await loadFrameScript(entry.__src);
    const positions = parseFrameEntry(entry);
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

  /** 更新帧数相关界面（本页 footHint 由 refreshUI 统一维护，这里只管帧数胶囊） */
  function setFrameProgress(done) {
    if ($("chipFile")) $("chipFile").textContent = frames.length + " 帧";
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

  /** 追加导入：保留现有帧与分割记录，只把新帧挂到末尾 */
  async function appendFromEntries(entries) {
    setLoading(true);
    let added = 0;
    for (const entry of entries) {
      try {
        const positions = parseFrameEntry(entry);
        if (!positions || !positions.length) throw new Error("空点云");
        const obj = makeCloudObject(positions);
        obj.visible = false;
        pointCloudGroup.add(obj);
        frames.push({
          name: entry.name,
          task_id: localTaskBase + frames.length,
          index: frames.length,
          positions,
          object: obj,
        });
        added++;
      } catch (err) {
        toast("解析失败 " + entry.name + "：" + err.message, 3200);
      }
    }
    setLoading(false);
    if (!added) return 0;
    showFrame(currentFrameIndex);
    refreshUI();
    if ($("chipFile")) $("chipFile").textContent = frames.length + " 帧";
    saveNow(true);
    return added;
  }

  // ===================== 数据导入面板 =====================
  /**
   * 三类数据入口：
   *  1) 点云数据集：文件夹 / 多文件 / 拖放；识别 nuScenes sample_data.json 后
   *     按 timestamp 排列 LIDAR_TOP 帧，自动忽略相机图等非点云文件
   *  2) 分割标注 JSON：复用 handleImportFile（覆盖 / 追加）
   *  3) 标准答案 JSON：设为本次校验的 GT（gtUploaded），仅会话有效
   */
  let diItems = []; // { file, path, name, kind }
  let diDataset = null;
  let diBusy = false;
  let dataSourceLabel = "内置 frames_data_cut100.js（原点 ±50m 裁剪）";
  const DI_MAX_FRAMES = 300;

  function diIsPointFile(p) {
    return /\.(bin|pcd|ply)$/i.test(p || "");
  }

  function diFmtSize(n) {
    if (!n) return "0 B";
    if (n < 1024) return n + " B";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    return (n / 1048576).toFixed(1) + " MB";
  }

  /** 嗅探每个文件的真实格式，预览里显示 PCD / PLY / BIN */
  async function diSniff(items) {
    for (const it of items) {
      if (!diIsPointFile(it.path)) {
        it.kind = "元数据";
        continue;
      }
      try {
        const head = await it.file.slice(0, 128).arrayBuffer();
        if (/^ply/i.test(String.fromCharCode.apply(null, new Uint8Array(head.slice(0, 4)))))
          it.kind = "PLY";
        else if (hasPCDHeader(head)) it.kind = "PCD";
        else it.kind = "BIN";
      } catch (e) {
        it.kind = "BIN";
      }
    }
  }

  /**
   * 识别 nuScenes 目录：sample_data.json 里 filename 含 LIDAR_TOP 的记录即一帧，
   * 按 timestamp 升序，再用 basename 去匹配选入的真实点云文件。
   */
  async function diDetectDataset(items) {
    const meta = items.find((x) => /(^|\/)sample_data\.json$/i.test(x.path));
    if (!meta) return null;
    let arr;
    try {
      arr = JSON.parse(await meta.file.text());
    } catch (e) {
      return null;
    }
    if (!Array.isArray(arr)) return null;
    const lidar = arr.filter(
      (r) =>
        r &&
        (r.channel === "LIDAR_TOP" || /LIDAR_TOP/i.test(r.filename || "")) &&
        diIsPointFile(r.filename || ""),
    );
    lidar.sort(
      (a, b) =>
        (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0) ||
        String(a.filename).localeCompare(String(b.filename), undefined, {
          numeric: true,
        }),
    );
    const points = items.filter((x) => diIsPointFile(x.path));
    const byBase = new Map();
    points.forEach((x) => byBase.set(x.name.toLowerCase(), x));
    const ordered = [];
    const missing = [];
    lidar.forEach((r) => {
      const base = String(r.filename).split(/[\\/]/).pop().toLowerCase();
      let hit = byBase.get(base);
      if (!hit)
        hit = points.find((x) => x.path.toLowerCase().endsWith(base));
      if (hit) ordered.push(hit);
      else missing.push(base);
    });
    let annCount = 0;
    const ann = items.find((x) =>
      /(^|\/)sample_annotation\.json$/i.test(x.path),
    );
    if (ann) {
      try {
        const a = JSON.parse(await ann.file.text());
        if (Array.isArray(a)) annCount = a.length;
      } catch (e) {
        /* 元数据读不动不影响点云导入 */
      }
    }
    return {
      metaName: meta.path,
      total: arr.length,
      lidarCount: lidar.length,
      camCount: arr.filter(
        (r) => /CAM_/i.test(r.filename || "") || /camera/i.test(r.channel || ""),
      ).length,
      annCount,
      ordered,
      missing,
    };
  }

  /** 本次将要导入的点云文件（已排好帧序） */
  function diOrderedFiles() {
    const points = diItems.filter((x) => diIsPointFile(x.path));
    if (diDataset && diDataset.ordered && diDataset.ordered.length)
      return diDataset.ordered.slice(0, DI_MAX_FRAMES);
    return points
      .sort((a, b) =>
        a.path.localeCompare(b.path, undefined, { numeric: true }),
      )
      .slice(0, DI_MAX_FRAMES);
  }

  function diCurrentMode() {
    const el = document.querySelector('input[name="diMode"]:checked');
    return el ? el.value : "replace";
  }

  function diUpdatePreview() {
    const el = $("diPreview");
    if (!el) return;
    const list = diOrderedFiles();
    const totalBytes = list.reduce((s, x) => s + (x.file.size || 0), 0);
    let html = "";
    if (diDataset) {
      html +=
        '<div class="di-ok">✓ 识别到 nuScenes 数据集 ' +
        esc(diDataset.metaName) +
        " · 共 " +
        diDataset.total +
        " 条记录，LIDAR_TOP " +
        diDataset.lidarCount +
        " 帧，相机 " +
        diDataset.camCount +
        " 条" +
        (diDataset.annCount ? "，3D 框 " + diDataset.annCount + " 个" : "") +
        "，已按时间戳排序</div>";
      if (diDataset.missing.length)
        html +=
          '<div class="di-warn">⚠ 元数据中 ' +
          diDataset.missing.length +
          " 帧未找到对应点云文件（只选了 v1.0-mini 目录？请连同 samples 一起选）</div>";
    } else if (diItems.some((x) => /sample_data\.json$/i.test(x.path))) {
      html +=
        '<div class="di-warn">⚠ sample_data.json 解析失败，将按文件名自然排序</div>';
    }
    if (!diItems.length) {
      html +=
        "<div>尚未选择文件。点上方按钮选择文件夹 / 点云文件，或把整个数据集文件夹拖进虚线框。</div>";
    } else {
      const kinds = {};
      list.forEach((x) => {
        const k = x.kind || "BIN";
        kinds[k] = (kinds[k] || 0) + 1;
      });
      html +=
        '<div>待导入 <b class="di-ok">' +
        list.length +
        "</b> 帧 · " +
        diFmtSize(totalBytes) +
        " · " +
        Object.keys(kinds)
          .map((k) => k + "×" + kinds[k])
          .join(" / ") +
        "（共选入 " +
        diItems.length +
        " 个文件，非点云自动忽略）</div>";
      html +=
        '<div class="di-filelist">' +
        list
          .slice(0, 10)
          .map(
            (x, i) =>
              '<div class="di-frow" title="' +
              esc(x.name) +
              '">' +
              String(i + 1).padStart(2, "0") +
              ". " +
              esc(x.name) +
              "  [" +
              (x.kind || "BIN") +
              "]</div>",
          )
          .join("") +
        (list.length > 10
          ? '<div class="di-frow">… 其余 ' + (list.length - 10) + " 帧</div>"
          : "") +
        "</div>";
      const allPoints = diItems.filter((x) => diIsPointFile(x.path)).length;
      if (allPoints > DI_MAX_FRAMES)
        html +=
          '<div class="di-warn">⚠ 超过 ' +
          DI_MAX_FRAMES +
          " 帧，本次只导入前 " +
          DI_MAX_FRAMES +
          " 帧</div>";
      if (diCurrentMode() === "replace" && segmentList.length)
        html +=
          '<div class="di-warn">⚠ 替换会清空当前 ' +
          segmentList.length +
          " 条分割记录与叠帧选择；数据源指纹变化后刷新也不会恢复旧标注。</div>";
      if (diCurrentMode() === "append")
        html +=
          '<div class="di-ok">追加模式：现有 ' +
          frames.length +
          " 帧与分割记录保持不动，新帧接在末尾。</div>";
    }
    el.innerHTML = html;
  }

  /** 合并新选入的文件（按路径去重，可多次选择叠加） */
  async function diAddFiles(raw) {
    const seen = new Set(diItems.map((x) => x.path));
    raw.forEach((x) => {
      const p = x.path || x.file.name;
      if (seen.has(p)) return;
      seen.add(p);
      diItems.push({ file: x.file, path: p, name: x.file.name, kind: "" });
    });
    await diSniff(diItems.filter((x) => !x.kind));
    diDataset = await diDetectDataset(diItems);
    diUpdatePreview();
  }

  /** 创建临时 file input：dir=true 选整个文件夹（含子目录） */
  function diCreatePicker(dir) {
    // 目录选择（webkitdirectory）在部分 Chrome 版本要求 input 挂在 DOM 上
    document.querySelectorAll(".di-tmp-input").forEach((n) => n.remove());
    const inp = document.createElement("input");
    inp.className = "di-tmp-input";
    inp.style.display = "none";
    inp.type = "file";
    inp.multiple = true;
    if (dir) inp.setAttribute("webkitdirectory", "");
    else inp.accept = ".bin,.pcd,.ply,.json";
    document.body.appendChild(inp);
    inp.onchange = () => {
      const files = Array.from(inp.files || []);
      inp.remove();
      diAddFiles(
        files.map((f) => ({
          file: f,
          path: f.webkitRelativePath || f.name,
        })),
      );
    };
    inp.click();
  }

  /** 拖放：优先用 webkitGetAsEntry 递归读目录，回退到 dataTransfer.files */
  async function diReadDrop(e) {
    const out = [];
    const entries = Array.from(e.dataTransfer.items || [])
      .map((it) => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null))
      .filter(Boolean);
    const walk = async (entry, prefix) => {
      if (entry.isFile) {
        const f = await new Promise((res, rej) => entry.file(res, rej));
        out.push({ file: f, path: prefix + entry.name });
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        let batch;
        do {
          batch = await new Promise((res, rej) => reader.readEntries(res, rej));
          for (const sub of batch)
            await walk(sub, prefix + entry.name + "/");
        } while (batch.length);
      }
    };
    for (const en of entries) await walk(en, "");
    if (!out.length) {
      Array.from(e.dataTransfer.files || []).forEach((f) =>
        out.push({ file: f, path: f.name }),
      );
    }
    return out;
  }

  function diSetTab(key) {
    document.querySelectorAll(".di-tab").forEach((t) => {
      t.classList.toggle("active", t.getAttribute("data-tab") === key);
    });
    document.querySelectorAll(".di-pane").forEach((p) => {
      p.hidden = p.getAttribute("data-pane") !== key;
    });
    const run = $("diRunBtn");
    if (run) {
      run.disabled = key !== "cloud";
      run.hidden = key !== "cloud";
    }
  }

  function openDataImport() {
    const totalPts = frames.reduce(
      (s, f) => s + (f.positions ? f.positions.length / 3 : 0),
      0,
    );
    const segPts = segmentList.reduce((s, x) => s + (x.pointCount || 0), 0);
    const body =
      '<div class="di-tabs">' +
      '<button type="button" class="di-tab active" data-tab="cloud">点云数据集</button>' +
      '<button type="button" class="di-tab" data-tab="seg">分割标注</button>' +
      '<button type="button" class="di-tab" data-tab="gt">标准答案</button>' +
      "</div>" +
      '<div class="di-pane" data-pane="cloud">' +
      '<div class="di-summary"><span>当前数据源</span><b>' +
      esc(dataSourceLabel) +
      "</b><span>帧数</span><b>" +
      frames.length +
      "</b><span>总点数</span><b>" +
      totalPts.toLocaleString() +
      "</b><span>分割记录</span><b>" +
      segmentList.length +
      "</b></div>" +
      '<div class="di-actions">' +
      '<button type="button" class="btn ghost" id="diPickDir">选择数据集文件夹</button>' +
      '<button type="button" class="btn ghost" id="diPickFiles">选择点云文件（可多选）</button>' +
      '<button type="button" class="btn ghost" id="diClear">清空选择</button>' +
      "</div>" +
      '<div class="di-drop" id="diDrop">把整个数据集文件夹，或多个 .bin / .pcd / .ply 拖到这里</div>' +
      '<div class="di-opts">' +
      '<label><input type="radio" name="diMode" value="replace" checked /> 替换当前点云（清空分割记录）</label>' +
      '<label><input type="radio" name="diMode" value="append" /> 追加到末尾（保留现有帧与标注）</label>' +
      "</div>" +
      '<div class="di-preview" id="diPreview"></div>' +
      '<div class="di-progress" id="diProgress" hidden></div>' +
      '<p class="di-tip">支持 nuScenes 目录（含 v1.0-mini/sample_data.json）：自动按时间戳排列 LIDAR_TOP 帧，相机图片等非点云文件自动忽略。也支持直接多选 .bin（20B/点 x,y,z,channel,timestamp）、PCD、PLY；扩展名与内容不符时按内容嗅探。<br/>⚠ 默认内置数据是原点 ±50m（100×100m）裁剪版；内置标准答案对应裁前的完整 8 帧，换源或裁剪后请到「标准答案」页上传同批答案再校验。</p>' +
      "</div>" +
      '<div class="di-pane" data-pane="seg" hidden>' +
      '<div class="di-summary"><span>当前工作区</span><b>' +
      segmentList.length +
      " 条分割</b><span>点数</span><b>" +
      segPts.toLocaleString() +
      "</b></div>" +
      '<div class="di-kv">导入本项目的分割结果 JSON（format = 3d-pointcloud-segmentation），帧数需与当前一致；已有记录时可选择覆盖或追加。</div>' +
      '<div class="di-actions"><button type="button" class="btn ghost" id="diPickSeg">选择分割结果 JSON…</button></div>' +
      '<p class="di-tip">与顶栏「导入」是同一套逻辑：标签按 ID / 名称匹配，越界点下标会被过滤。</p>' +
      "</div>" +
      '<div class="di-pane" data-pane="gt" hidden>' +
      '<div class="di-summary"><span>当前标准答案</span><b id="diGtState">' +
      esc(gtUploaded ? gtUploaded.name : "内置 ground_truth.js") +
      "</b></div>" +
      '<div class="di-kv">上传同批数据的正确答案 JSON，用作「校验」的标准答案；仅本次会话有效，刷新后恢复内置答案。</div>' +
      '<div class="di-actions">' +
      '<button type="button" class="btn ghost" id="diPickGt">选择答案 JSON…</button>' +
      '<button type="button" class="btn ghost" id="diResetGt">恢复内置答案</button>' +
      "</div>" +
      '<p class="di-tip">内置 ground_truth.js 对应裁前的完整 08–15.pcd，与当前默认原点 ±50m 裁剪点云不同批；要批改当前数据，请上传同批答案，或用 build_ground_truth.cjs 重建内置答案。</p>' +
      "</div>";
    openModal({
      title: "数据导入 · 点云 / 标注 / 标准答案",
      body: body,
      wide: true,
      foot:
        '<button type="button" class="btn ghost" data-modal-act="close">关闭</button>' +
        '<button type="button" class="btn primary di-run" id="diRunBtn" data-modal-act="import">开始导入</button>',
      actions: { import: () => diRunImport() },
      onMount: () => {
        document.querySelectorAll(".di-tab").forEach((t) => {
          t.onclick = () => diSetTab(t.getAttribute("data-tab"));
        });
        $("diPickDir").onclick = () => diCreatePicker(true);
        $("diPickFiles").onclick = () => diCreatePicker(false);
        $("diClear").onclick = () => {
          diItems = [];
          diDataset = null;
          diUpdatePreview();
        };
        document.querySelectorAll('input[name="diMode"]').forEach((r) => {
          r.onchange = diUpdatePreview;
        });
        const drop = $("diDrop");
        drop.ondragover = (e) => {
          e.preventDefault();
          drop.classList.add("over");
        };
        drop.ondragleave = () => drop.classList.remove("over");
        drop.ondrop = async (e) => {
          e.preventDefault();
          drop.classList.remove("over");
          try {
            const items = await diReadDrop(e);
            if (items.length) await diAddFiles(items);
            else toast("没有读到可导入的文件", 2400);
          } catch (err) {
            toast("拖放读取失败：" + err.message, 3200);
          }
        };
        $("diPickSeg").onclick = () => {
          const inp = document.createElement("input");
          inp.type = "file";
          inp.accept = ".json,application/json";
          inp.onchange = () => {
            const f = inp.files && inp.files[0];
            if (!f) return;
            closeModal(); // 让出通用弹窗给「覆盖 / 追加」对话框
            handleImportFile(f);
          };
          inp.click();
        };
        $("diPickGt").onclick = () => {
          const inp = document.createElement("input");
          inp.type = "file";
          inp.accept = ".json,application/json";
          inp.onchange = () => {
            const f = inp.files && inp.files[0];
            if (!f) return;
            const r = new FileReader();
            r.onload = () => {
              try {
                const d = JSON.parse(String(r.result));
                if (!d || !Array.isArray(d.segments))
                  throw new Error("不是分割结果文件");
                gtUploaded = { name: f.name, data: d };
                const st = $("diGtState");
                if (st) st.textContent = f.name;
                toast("已设为本次校验的标准答案：" + f.name, 3000);
              } catch (err) {
                toast("读取失败：" + err.message, 3200);
              }
            };
            r.readAsText(f);
          };
          inp.click();
        };
        $("diResetGt").onclick = () => {
          gtUploaded = null;
          const st = $("diGtState");
          if (st) st.textContent = "内置 ground_truth.js";
          toast("已恢复内置标准答案", 2200);
        };
        diSetTab("cloud");
        diUpdatePreview();
      },
    });
  }

  async function diRunImport() {
    if (diBusy) return;
    const list = diOrderedFiles();
    if (!list.length) {
      toast("请先选择点云文件或数据集文件夹", 2800);
      return;
    }
    const mode = diCurrentMode();
    const prog = $("diProgress");
    diBusy = true;
    try {
      const entries = [];
      for (let i = 0; i < list.length; i++) {
        if (prog) {
          prog.hidden = false;
          prog.textContent =
            "读取文件 " + (i + 1) + "/" + list.length + " · " + list[i].name;
        }
        await new Promise((r) => setTimeout(r, 0)); // 让进度刷新
        try {
          entries.push({
            name: list[i].name,
            arrayBuffer: await list[i].file.arrayBuffer(),
          });
        } catch (err) {
          toast("读取失败 " + list[i].name + "：" + err.message, 3000);
        }
      }
      if (!entries.length) {
        toast("没有可解析的点云文件", 3000);
        return;
      }
      if (prog) prog.textContent = "解析点云并重建视图…";
      closeModal();
      if (mode === "replace") resetUndo(); // 替换数据源后旧快照点下标失效
      // 换源前先退出隔离 / 清示廓框，避免引用即将被释放的旧几何
      if (polyIso) exitIsolation();
      clearSegmentOutline();
      // 换源后旧校验结果与错误点叠加层立即失效
      verifyResult = null;
      setVerifyDiffHighlight(false, true);
      const ok =
        mode === "replace"
          ? await loadFromEntries(entries)
          : (await appendFromEntries(entries)) > 0;
      if (!ok) {
        toast("导入失败：没有成功解析的点云", 3400);
        return;
      }
      updateVerifyDiffOverlay();
      dataSourceLabel =
        mode === "replace"
          ? "导入 · " + entries.length + " 帧（" + list[0].name + "…）"
          : dataSourceLabel + " + 导入 " + entries.length + " 帧";
      saveNow(true); // 写入新数据源指纹，避免刷新时旧存档误判
      refreshUI();
      updateUnsegHint();
      renderSegmentList();
      diItems = [];
      diDataset = null;
      const pts = frames.reduce(
        (s, f) => s + (f.positions ? f.positions.length / 3 : 0),
        0,
      );
      toast(
        "已" +
          (mode === "replace" ? "替换导入" : "追加导入") +
          " " +
          entries.length +
          " 帧 · 当前共 " +
          frames.length +
          " 帧 / " +
          pts.toLocaleString() +
          " 点",
        3400,
      );
    } finally {
      diBusy = false;
    }
  }

  /**
   * 稳健取景：用分位数裁剪掉远处稀疏离群点，
   * 否则包围盒会被 300m 外的零星点撑大，主体点云被缩得很小。
   * 用直方图估算分位数，避免对 16 万点做全排序。
   */
  function robustBounds(positions, loPct, hiPct) {
    const n = positions.length / 3;
    if (!n) return null;
    const lo = loPct == null ? 0.02 : loPct;
    const hi = hiPct == null ? 0.98 : hiPct;
    const BINS = 2048;
    const axisRange = (axis) => {
      let mn = Infinity,
        mx = -Infinity;
      for (let i = axis; i < positions.length; i += 3) {
        const v = positions[i];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      if (!isFinite(mn)) return [0, 0];
      const span = mx - mn || 1;
      const hist = new Uint32Array(BINS);
      for (let i = axis; i < positions.length; i += 3) {
        let b = Math.floor(((positions[i] - mn) / span) * BINS);
        if (b < 0) b = 0;
        else if (b >= BINS) b = BINS - 1;
        hist[b]++;
      }
      const pick = (p) => {
        const target = p * n;
        let acc = 0;
        for (let b = 0; b < BINS; b++) {
          acc += hist[b];
          if (acc >= target) return mn + ((b + 0.5) / BINS) * span;
        }
        return mx;
      };
      return [pick(lo), pick(hi)];
    };
    const [x0, x1] = axisRange(0);
    const [y0, y1] = axisRange(1);
    const [z0, z1] = axisRange(2);
    return {
      min: new THREE.Vector3(x0, y0, z0),
      max: new THREE.Vector3(x1, y1, z1),
    };
  }

  function fitView() {
    const list = overlapActive() ? activeOverlapFrames() : [currentFrameIndex];
    const valid = list.filter((i) => frames[i] && frames[i].positions);
    if (!valid.length) return;
    // 合并多帧的稳健范围
    const mn = new THREE.Vector3(Infinity, Infinity, Infinity);
    const mx = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    valid.forEach((i) => {
      const b = robustBounds(frames[i].positions);
      if (!b) return;
      mn.min(b.min);
      mx.max(b.max);
    });
    if (!isFinite(mn.x)) return;
    const c = mn.clone().add(mx).multiplyScalar(0.5);
    const s = mx.clone().sub(mn);
    // 取景距离：同时满足"纵向视野"和"横向视野"两个约束，取较小者，
    // 这样窄长地形也能尽量贴满画面，而不是被最大边推到很远。
    const fovV = THREE.MathUtils.degToRad(
      (camera && camera.fov ? camera.fov : 60) * 0.5,
    );
    const aspect =
      camera && camera.aspect && isFinite(camera.aspect) && camera.aspect > 0
        ? camera.aspect
        : 1.6;
    const fovH = Math.atan(Math.tan(fovV) * aspect);
    // 用水平面上的外接半径，垂直方向单独约束
    const halfDiag = 0.5 * Math.hypot(s.x, s.y);
    const halfZ = 0.5 * s.z;
    const distH = halfDiag / Math.tan(fovH);
    const distV = halfZ / Math.tan(fovV);
    const dist = Math.max(distH, distV, 8) * 1.15;
    const dir = new THREE.Vector3(0.55, -0.8, 0.5).normalize();
    camera.position.copy(c).addScaledVector(dir, dist);
    controls.target.copy(c);
    controls.update();
    resetSubViewClipping();
  }

  // ===================== UI wiring =====================
  function bindUI() {
    // 顶栏：工具菜单 / 关闭
    if ($("btnToolMenu"))
      $("btnToolMenu").onclick = () => {
        showSettingsPanel = !showSettingsPanel;
        $("settingsPanel").hidden = !showSettingsPanel;
      };
    if ($("btnCloseSettings"))
      $("btnCloseSettings").onclick = () => {
        showSettingsPanel = false;
        $("settingsPanel").hidden = true;
      };

    // 右栏收起/展开（面板是浮层，收起不挤压主视图）
    function applyPanelCollapsed() {
      const ws = $("workspace");
      const label = $("panelToggleLabel");
      if (ws) {
        ws.classList.toggle("insp-open", showAnnotationList);
        ws.classList.toggle("insp-collapsed", !showAnnotationList);
        ws.classList.toggle("panel-open", showAnnotationList);
      }
      if (label) label.textContent = showAnnotationList ? "〉" : "〈";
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
        applyH(startH - (e.clientY - startY));
      });
      const endDrag = () => {
        dragging = false;
        handle.classList.remove("active");
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      };
      handle.addEventListener("pointerup", endDrag);
      handle.addEventListener("pointercancel", endDrag);
    })();

    if ($("btnHelp")) $("btnHelp").onclick = openHelpModal;
    // 帧条帧数多时：纵向滚轮转为横向浏览，不必去拖那条细滚动条
    const frameBarEl = $("frameBar");
    if (frameBarEl && !frameBarEl.dataset.wheelBound) {
      frameBarEl.dataset.wheelBound = "1";
      frameBarEl.addEventListener(
        "wheel",
        (e) => {
          if (e.shiftKey || !e.deltaY) return; // Shift+滚轮交给浏览器原生横滚
          const max = frameBarEl.scrollWidth - frameBarEl.clientWidth;
          if (max <= 0) return;
          e.preventDefault();
          frameBarEl.scrollLeft += e.deltaY;
        },
        { passive: false },
      );
    }
    if ($("btnStats")) $("btnStats").onclick = openStatsModal;
    // 模糊校验：与内置/上传的标准答案比对
    if ($("btnVerify")) $("btnVerify").onclick = openVerifyPanel;
    if ($("btnDataImport")) $("btnDataImport").onclick = openDataImport;
    if ($("btnDataImportMenu")) $("btnDataImportMenu").onclick = openDataImport;
    if ($("vfLegendClose"))
      $("vfLegendClose").onclick = () => setVerifyDiffHighlight(false);
    if ($("vfLegendFocus"))
      $("vfLegendFocus").onclick = () => focusVerifyErrors();
    if ($("vfLegendReport"))
      $("vfLegendReport").onclick = () => renderVerifyReport(verifyResult);
    // 分割记录合并（可见 / 选中 / 全部）
    if ($("btnMergeVisible"))
      $("btnMergeVisible").onclick = () => mergeSegments("visible");
    if ($("btnMergeSelected"))
      $("btnMergeSelected").onclick = () => mergeSegments("selected");
    if ($("btnMergeAll"))
      $("btnMergeAll").onclick = () => mergeSegments("all");
    // 合并范围开关：默认按类别分别合并，勾选后才跨类别融合成一条
    const chkMergeCross = $("chkMergeCross");
    if (chkMergeCross) {
      chkMergeCross.checked = mergeCrossLabel;
      chkMergeCross.onchange = () => {
        mergeCrossLabel = !!chkMergeCross.checked;
        saveSettings();
        updateMergeInfo();
      };
    }
    if ($("modalClose")) $("modalClose").onclick = closeModal;
    if ($("modalOverlay")) {
      $("modalOverlay").addEventListener("click", (e) => {
        if (e.target === $("modalOverlay")) closeModal();
      });
    }
    if ($("annotatorInput")) {
      $("annotatorInput").value = annotator;
      const onName = (e) => {
        annotator = (e.target.value || "").trim();
        scheduleSave();
      };
      $("annotatorInput").addEventListener("change", onName);
      $("annotatorInput").addEventListener("input", onName);
    }
    // 语义标签下拉（工具菜单内）；面板已浮动时按钮不可再展开
    if ($("labelSelect"))
      $("labelSelect").onclick = (e) => {
        e.stopPropagation();
        if (labelMenuFloating) return;
        setLabelMenuOpen($("labelMenu").hidden);
      };
    // 拖拽把手 / 八向缩放 / X 关闭
    bindLabelFloating();
    // 点菜单外部关闭（浮动态豁免：只有 X 能关，否则拖到画布上点一下就关了）
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (labelMenuFloating) return;
        const menu = $("labelMenu");
        if (!menu || menu.hidden) return;
        if (menu.contains(e.target)) return;
        if (e.target.closest && e.target.closest("#labelSelect")) return;
        setLabelMenuOpen(false);
      },
      true,
    );


    // 叠帧：帧条按钮弹出浮层面板
    if ($("btnOverlapPanel"))
      $("btnOverlapPanel").onclick = (e) => {
        e.stopPropagation();
        setOverlapPanelOpen($("overlapPanel").hidden);
      };
    if ($("btnOverlapClose"))
      $("btnOverlapClose").onclick = () => setOverlapPanelOpen(false);
    if ($("btnOverlapApply"))
      $("btnOverlapApply").onclick = () => {
        applyOverlapRange();
        setOverlapPanelOpen(false);
      };
    if ($("btnOverlapClear"))
      $("btnOverlapClear").onclick = () => {
        clearOverlapSelection();
        setOverlapPanelOpen(false);
      };
    // 输入框回车 = 确认
    ["ovStart", "ovEnd"].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          applyOverlapRange();
          setOverlapPanelOpen(false);
        } else if (e.key === "Escape") {
          e.preventDefault();
          setOverlapPanelOpen(false);
        }
      });
    });
    // 点击面板外部 / Esc 关闭
    document.addEventListener(
      "pointerdown",
      (e) => {
        const panel = $("overlapPanel");
        if (!panel || panel.hidden) return;
        if (panel.contains(e.target)) return;
        if (e.target.closest && e.target.closest("#btnOverlapPanel")) return;
        setOverlapPanelOpen(false);
      },
      true,
    );


    if ($("btnSelect")) $("btnSelect").onclick = () => setTool("select");
    if ($("btnMeasure"))
      $("btnMeasure").onclick = () =>
        setTool(tool === "measure" ? "select" : "measure");
    if ($("btnPolygon"))
      $("btnPolygon").onclick = () => {
        if (tool === "polygon") setTool("select");
        else {
          polyDraft = [];
          polyMask = null;
          polyIso = null;
          setTool("polygon");
          toast("单击落点 / 按住左键描边，双击完成绘制", 2400);
        }
      };
    if ($("btnOverwrite"))
      $("btnOverwrite").onclick = (e) => {
        e.stopPropagation();
        setOverwriteMode(!overwriteMode);
      };
    // 导出 / 导入分割结果
    if ($("btnExport")) $("btnExport").onclick = () => exportResults();
    if ($("btnImport")) {
      $("btnImport").onclick = () => {
        const inp = $("importInput");
        if (inp) {
          inp.value = ""; // 允许重复选同一文件
          inp.click();
        }
      };
    }
    if ($("importInput")) {
      $("importInput").addEventListener("change", (e) => {
        const f = e.target.files && e.target.files[0];
        if (f) handleImportFile(f);
      });
    }
    if ($("btnIsoExit")) $("btnIsoExit").onclick = () => exitIsolation();
    if ($("btnIsoUndo")) $("btnIsoUndo").onclick = () => undoIsoEdit();
    if ($("btnUndo")) $("btnUndo").onclick = undoLast;
    if ($("btnPlay")) $("btnPlay").onclick = togglePlay;
    if ($("btnPrev")) $("btnPrev").onclick = prevFrame;
    if ($("btnNext")) $("btnNext").onclick = nextFrame;
    if ($("btnFit")) $("btnFit").onclick = fitView;
    if ($("btnShortcuts"))
      $("btnShortcuts").onclick = () => {
        showShortcuts = !showShortcuts;
        $("shortcutsPanel").hidden = !showShortcuts;
      };
    if ($("btnRange"))
      $("btnRange").onclick = () => {
        $("rangeOverlay").hidden = false;
      };
    if ($("btnCloseRange"))
      $("btnCloseRange").onclick = () => {
        $("rangeOverlay").hidden = true;
      };

    // settings
    function bindSwitch(id, get, set) {
      const el = $(id);
      if (!el) return;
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
    // 标注范围红线框
    bindSwitch("swRoi", () => roiVisible, (v) => setRoiVisible(v));
    // 旋转中心靶心：开关只改状态，显隐由每帧 syncRotationOrigin() 统一生效
    bindSwitch(
      "swRotationOrigin",
      () => rotationOriginVisible,
      (v) => {
        rotationOriginVisible = v;
        syncRotationOrigin();
      },
    );
    // 未分割点云提示：数字提示 / 琥珀色高亮
    bindSwitch(
      "swUnsegHint",
      () => unsegHint,
      (v) => {
        unsegHint = v;
        refreshUI();
      },
    );
    bindSwitch(
      "swUnsegHighlight",
      () => unsegHighlight,
      (v) => {
        unsegHighlight = v;
        applyVisibilityAndRepaint();
        repaintSegmentsOnCurrentFrame();
        refreshUI();
        toast(v ? "未分割点已高亮为琥珀色" : "已关闭未分割点高亮", 1800);
      },
    );
    // 校验差异标记：把错误点放大显示在点云上
    bindSwitch(
      "swVerifyDiff",
      () => verifyDiffHighlight,
      (v) => setVerifyDiffHighlight(v),
    );
    const roiHalfEl = $("setRoiHalf");
    const roiHeightEl = $("setRoiHeight");
    const syncRoiInputs = () => {
      if (roiHalfEl) roiHalfEl.value = String(roiHalf);
      if (roiHeightEl) roiHeightEl.value = String(roiHeight);
    };
    syncRoiInputs();
    const onRoiSizeChange = () => {
      const ok = setRoiSize(
        roiHalfEl ? roiHalfEl.value : roiHalf,
        roiHeightEl ? roiHeightEl.value : roiHeight,
      );
      syncRoiInputs(); // 回写钳制后的实际值
      if (ok)
        toast(
          "标注范围 ±" +
            roiHalf +
            "m" +
            (roiHeight > 0 ? " · 立体高 " + roiHeight + "m" : " · 地面正方形"),
          1900,
        );
      else toast("范围距离需为 ≥ 1 的数字", 1800);
    };
    if (roiHalfEl) roiHalfEl.onchange = onRoiSizeChange;
    if (roiHeightEl) roiHeightEl.onchange = onRoiSizeChange;
    if ($("btnRoiFocus")) $("btnRoiFocus").onclick = focusRoi;
    bindSwitch(
      "swAxes",
      () => axesVisible,
      (v) => {
        axesVisible = v;
        if (axesHelper) axesHelper.visible = v;
      },
    );
    bindSwitch(
      "swColorH",
      () => colorByHeight,
      (v) => {
        colorByHeight = v;
        if ($("setPointColor")) $("setPointColor").disabled = v;
        if ($("rowPointColor"))
          $("rowPointColor").classList.toggle("disabled", v);
        updateColors();
      },
    );
    if ($("setPointColor")) {
      $("setPointColor").value = pointColor;
      $("setPointColor").disabled = colorByHeight;
      $("setPointColor").oninput = onPointColorChange;
    }
    if ($("rowPointColor"))
      $("rowPointColor").classList.toggle("disabled", colorByHeight);
    if ($("setPointSize")) {
      $("setPointSize").value = String(pointSize);
      $("setPointSize").oninput = (e) => {
        pointSize = Number(e.target.value);
        updatePointSize();
      };
    }
    if ($("setCameraPreset")) {
      $("setCameraPreset").value = cameraPreset;
      $("setCameraPreset").onchange = (e) => applyCameraPreset(e.target.value);
    }

    // 三视图显示
    const swSub = $("swSubViews");
    if (swSub) {
      swSub.classList.toggle("on", subViewsVisible);
      swSub.onclick = () => {
        subViewsVisible = !subViewsVisible;
        applySubViewsVisible();
      };
    }

    // settings drag
    let draggingSettings = false,
      dragOX = 0,
      dragOY = 0;
    if ($("settingsHeader")) {
      $("settingsHeader").addEventListener("mousedown", (e) => {
        if (e.target.closest("button")) return;
        draggingSettings = true;
        const panel = $("settingsPanel");
        dragOX = e.clientX - panel.offsetLeft;
        dragOY = e.clientY - panel.offsetTop;
        e.preventDefault();
      });
    }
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

    if ($("fileInput"))
      $("fileInput").addEventListener("change", () =>
        loadFiles($("fileInput").files),
      );

    // 仅绘制过程中屏蔽滚轮缩放：捕获阶段拦掉，OrbitControls 收不到 wheel。
    // 实时判定 + 同步 enableZoom，避免「刚落点 / 刚完成绘制」状态漏更新。
    renderer.domElement.addEventListener(
      "wheel",
      (e) => {
        const drawing = drawingNow();
        if (controls) controls.enableZoom = !drawing;
        if (!drawing) return;
        e.preventDefault();
        e.stopImmediatePropagation();
      },
      { passive: false, capture: true },
    );
    // main canvas events
    renderer.domElement.addEventListener("pointerdown", onMouseDown);
    renderer.domElement.addEventListener("pointerup", onMouseUpSeg);
    renderer.domElement.addEventListener("pointerup", onPolyPointerUp);
    renderer.domElement.addEventListener("pointercancel", () =>
      cancelFreehand(),
    );
    renderer.domElement.addEventListener("contextmenu", onContextMenu);
    // 指针捕获失效时兜底：画布外抬起也要结束铅笔绘制
    window.addEventListener("pointerup", onPolyPointerUp);
    // 右键类别菜单：点击别处 / Esc 关闭
    document.addEventListener(
      "pointerdown",
      (e) => {
        const m = $("segCtxMenu");
        if (m && !m.hidden && !(e.target.closest && e.target.closest("#segCtxMenu")))
          closeSegContextMenu();
      },
      true,
    );
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeSegContextMenu();
    });
    window.addEventListener("pointermove", (e) => {
      // 铅笔轨迹采样优先：即使指针划到子视图上方也不丢点
      if (freehand) handleFreehandMove(e);
      // 子视图滚轮/悬停记录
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
            return;
          }
        }
      }
      onMouseMove(e);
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
        undoLast();
        return;
      }
      if (k === "z" || k === "Z") prevFrame();
      else if (k === "x" || k === "X") nextFrame();
      else if (k === "q" || k === "Q") prevFrame();
      else if (k === "e" || k === "E") nextFrame();
      else if (k === " ") {
        e.preventDefault();
        if (e.repeat) return; // 长按空格不来回闪模式
        toggleDrawSelectMode();
      } else if (k === "v" || k === "V") setTool("select");
      else if (k === "m" || k === "M")
        setTool(tool === "measure" ? "select" : "measure");
      else if (k === "p" || k === "P") {
        if (tool === "polygon") setTool("select");
        else {
          polyDraft = [];
          setTool("polygon");
          toast("单击落点 / 按住左键描边，双击完成绘制", 2400);
        }
      } else if (k === "s" || k === "S") {
        showSettingsPanel = !showSettingsPanel;
        $("settingsPanel").hidden = !showSettingsPanel;
      } else if (k === "h" || k === "H") {
        showShortcuts = !showShortcuts;
        $("shortcutsPanel").hidden = !showShortcuts;
      } else if (k === "f" || k === "F") fitView();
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
      } else if (k === "Backspace" || k === "Delete") {
        // 拦掉浏览器默认行为（Backspace 后退 / 删除键）
        e.preventDefault();
        if (e.repeat) return;
        if (e.target && e.target.isContentEditable) return;
        deleteSelectedSegments();
      } else if (k === "Escape") {
        cancelFreehand();
        if (polyIso) {
          exitIsolation();
        } else if (polyDraft.length) {
          polyDraft = [];
          updatePolyOverlay();
        }
        clearMeasureVisual();
        setTool("select");
        showShortcuts = false;
        $("shortcutsPanel").hidden = true;
      }
    });
    // Shift 切换增点 / 删点模式（按一次切一次，不需要按住）
    window.addEventListener("keydown", (e) => {
      if (e.key !== "Shift" || e.repeat) return;
      if (!polyIso) return;
      // 防抖：长按会不断触发 keydown
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      toggleIsoMode();
    });
    // Alt 按住：隔离视图下 Alt+左键 = 旋转视图
    window.addEventListener("keydown", (e) => {
      if (e.key !== "Alt" || altDown) return;
      altDown = true;
      syncOrbitLock();
      updatePolyOverlay();
    });
    window.addEventListener("keyup", (e) => {
      if (e.key !== "Alt" || !altDown) return;
      altDown = false;
      syncOrbitLock();
      updatePolyOverlay();
    });
    // 失焦时重置 Shift / Alt 与未抬起的铅笔轨迹，避免粘滞
    window.addEventListener("blur", () => {
      cancelFreehand();
      let dirty = false;
      if (altDown) {
        altDown = false;
        syncOrbitLock();
        dirty = true;
      }
      if (dirty) updatePolyOverlay();
    });
  }

  // ===================== loop =====================
  function renderSubViews() {
    if (!subViewsVisible) return;
    Object.keys(subViews).forEach((k) => {
      const sv = subViews[k];
      if (sv && sv.renderer) sv.renderer.render(scene, sv.camera);
    });
  }

  function animate() {
    requestAnimationFrame(animate);
    controls.update();
    // 主相机：坐标轴 layer1、旋转中心靶心 layer6 可见；三视图相机从不 enable
    camera.layers.enable(1);
    camera.layers.enable(ORIGIN_LAYER);
    syncRotationOrigin();
    renderer.render(scene, camera);
    // 三视图：仅在显示时渲染
    renderSubViews();
  }

  // ===================== boot =====================
  function init() {
    loadSettings();
    initScene();
    bindUI();
    renderLabelGrid();
    setTool("select");
    applyCameraPreset(cameraPreset);
    applySubViewsVisible();
    refreshUI();
    animate();
    // 自动加载内置点云 → 恢复本地帧备注 → 计时 → 欢迎
    loadBuiltinFrames().then((ok) => {
      if (ok) {
        loadState();
        updateTimerText();
        startFrameTimer();
        refreshUI();
        maybeShowWelcome();
      } else {
        toast("请打开 .pcd / .ply / .bin，或确认 frames_data.js 已就绪", 3200);
      }
    });
    // 切页/关闭时强制落盘；Ctrl+S 立即保存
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



