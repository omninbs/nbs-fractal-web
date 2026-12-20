// 布局目录：界面文案（desc 多数取自上游 CLI doc 首句的中文译法），
// fields 声明该布局用到哪些参数（`split` 是伪字段，提交时展开）
const LAYOUTS = {
  compact: {
    name: '紧凑布局',
    term: 'Compact',
    desc: '可变长，紧密堆叠',
    fields: ['coarse', 'wrap', 'gap', 'split', 'floor'],
  },
  conveyor: {
    name: '传送带布局',
    term: 'Conveyor',
    desc: '长等待折成蛇形环路，按列切片可折行',
    fields: ['coarse', 'wrap', 'gap', 'split', 'floor'],
  },
  linear: {
    name: '线性布局',
    term: 'Linear',
    desc: '可折叠的时间轴，带侧向分支',
    fields: ['wrap', 'gap', 'split', 'floor'],
    gravity: true,
    step: 'linear',
    wrap: 16,
  },
  linear_free: {
    name: '线性布局（不换行）',
    term: 'Linear',
    desc: '整首一条，不折行',
    fields: ['gap', 'split', 'floor'],
    gravity: true,
    step: 'linear',
    wrap: 0,
  },
  fishbone: {
    name: '鱼骨布局',
    term: 'Fishbone',
    desc: '线性时间轴，带侧向分支',
    fields: ['gap', 'split', 'floor'],
    gravity: true,
  },
  cascade: {
    name: '瀑布布局',
    term: 'Cascade',
    desc: '逐刻铺开的音墙，带声像与音量',
    fields: ['floor'],
  },
  torrent: {
    name: '洪流布局',
    term: 'Torrent',
    desc: '切片隧道，带声像与音量',
    fields: ['ticks', 'tracks', 'all_tracks'],
    experimental: true,
  },
  tapped: {
    name: '抽头延迟线',
    term: 'Tapped',
    desc: '用抽头延迟线模拟 TEC',
    fields: ['wrap', 'gap', 'max_gain', 'floor', 'no_balance'],
    needsTec: true,
    wrap: 18,
  },
};

// 布局选择页的分组顺序
const GROUPS = [
  { label: '常用', types: ['compact', 'conveyor', 'linear', 'linear_free', 'fishbone', 'cascade'] },
  { label: '其他', types: ['torrent'] },
  { label: '先要 TEC', types: ['tapped'] },
];

const STRUCTURE_STEPS = [
  { id: 'song', name: '歌曲', sub: '文件' },
  { id: 'layout', name: '布局', sub: '形态' },
  { id: 'tec', name: 'TEC 分组', sub: '切法', onlyTapped: true },
  { id: 'params', name: '参数', sub: '细节' },
  { id: 'build', name: '生成', sub: '输出' },
  { id: 'preview', name: '预览', sub: '下载' },
];

const TEC_STEPS = [
  { id: 'song', name: '歌曲', sub: '文件' },
  { id: 'mode', name: '切法', sub: 'TEC' },
  { id: 'export', name: '导出', sub: '分组' },
];

const PAGE = document.body.dataset.page || '';

// 参数默认值：所有布局共用一份，参数名在允许的管线里互不重叠
function defaultParams() {
  return {
    coarse: 0,
    wrap: 16,
    gap: 0,
    max_gain: '',
    floor: 'none',
    layers: 3,
    rules: '',
    ticks: '',
    tracks: '',
    all_tracks: false,
    halves: false,
    breaks: false,
    no_breaks: false,
    no_balance: false,
  };
}

// 布局骨架图：读取由真实 NBS 生成并提取的方块数据（skeleton-data.js），
// 做等轴投影后输出 SVG。方块可带非整数尺寸，红石粉、中继器、火把等按真实形状绘制。
const skeletonCache = new Map();

function layoutSkeleton(type) {
  if (skeletonCache.has(type)) return skeletonCache.get(type);
  const blocks = window.LAYOUT_SKELETONS?.[type];
  if (!blocks || !blocks.length) return '';

  // 等轴投影：x 向右下、z 向左下、y 向上。
  // torrent 是竖直很高的隧道，按真实高度会自我遮挡，预览时压扁纵向以便看清全部轨道。
  const yScale = type === 'torrent' ? 0.7 : 1;
  const project = (x, y, z) => [(x - z) * 0.866, (x + z) * 0.5 - y * yScale];
  const source = blocks;

  // 数据格式：[x, y, z, w, d, h, type]
  const faces = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const push = (points, depth, t, shade) => {
    for (const [px, py] of points) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    faces.push({ points, depth, t, shade });
  };

  // 按面的中心深度排序（相机方向 1,1,1），远的先画，避免遮挡错乱
  for (const [x, y, z, w, d, h, t] of source) {
    const x1 = x + w;
    const y1 = y + h;
    const z1 = z + d;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const cz = z + d / 2;
    const top = [project(x, y1, z), project(x1, y1, z), project(x1, y1, z1), project(x, y1, z1)];
    if (t === 0 || t === 7 || (type === 'torrent' && t === 2)) {
      // 辅助方块、barrier 支撑与 torrent 的红石粉只画顶面：
      // 既省多边形，也避免细碎侧面把整片轨道糊成噪点
      push(top, cx + y1 + cz, t, 'top');
      continue;
    }
    const left = [top[3], top[2], project(x1, y, z1), project(x, y, z1)];
    const right = [top[1], top[2], project(x1, y, z1), project(x1, y, z)];
    push(top, cx + y1 + cz, t, 'top');
    push(left, cx + cy + z1, t, 'left');
    push(right, x1 + cy + cz, t, 'right');
  }
  faces.sort((a, b) => a.depth - b.depth);

  const width = Math.max(0.001, maxX - minX);
  const height = Math.max(0.001, maxY - minY);
  const scale = Math.min(184 / width, 100 / height);
  const tx = 100 - ((minX + maxX) / 2) * scale;
  const ty = 60 - ((minY + maxY) / 2) * scale;
  const polys = faces
    .map((f) => `<polygon class="sk-t${f.t}${f.t === 6 ? ' sk-glass' : ''} sk-${f.shade}" points="${f.points
      .map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1))
      .join(' ')}"/>`)
    .join('');
  const svg = `<svg class="skeleton" viewBox="0 0 200 120" aria-hidden="true"><g transform="translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${scale.toFixed(3)})">${polys}</g></svg>`;
  skeletonCache.set(type, svg);
  return svg;
}

// 把后端的英文错误转成用户看得懂的中文提示；认不出的原样返回
function friendlyError(text) {
  const raw = (text || '').trim();
  if (!raw) return '';
  // conveyor 单轨和弦超过 30 音符上限
  const chord = raw.match(/track (\d+), redstone tick (\d+): chord has (\d+) simultaneous notes.*?(\d+)-note/);
  if (chord) {
    const [, track, tick, count, limit] = chord;
    return `第 ${track} 轨在第 ${tick} 红石刻有 ${count} 个音符同时发声，超过结构上限（每轨最多 ${limit} 个）。`
      + '请勾选「空层处断开 Breaks」拆轨，或在 NBS 里用空层分隔这些音符。';
  }
  if (/Failed to read NBS file/i.test(raw)) {
    return '读取 NBS 文件失败，文件可能损坏或不是 .nbs 格式。';
  }
  return raw;
}

function app() {
  return {
    page: PAGE,
    catalog: LAYOUTS,
    groups: GROUPS,

    // 当前步骤 id
    step: 'song',
    // 结构任务选中的布局
    layout: '',
    // TEC 分割方式：'auto' / 'manual' / 'skip'（跳过，仅结构流程）
    tecMode: 'auto',
    // 所有参数集中一份，按管线需要平铺提交
    params: defaultParams(),

    // 预览状态
    preview: { ready: false, parsing: false, error: '', stats: null },
    viewer: null,
    // 本地 debug：强制纯色自绘，不读纹理
    solidOnly: false,

    // state
    ready: false,
    file: null,
    fileName: '',
    dragOver: false,
    loading: false,
    error: '',
    downloadUrl: '',
    downloadName: '',

    init() {
      // 允许 `#params` 之类的步骤深链
      const hash = location.hash.slice(1);
      this.$nextTick(() => {
        if (hash && this.canGo(hash)) this.step = hash;
        this.ready = true;
      });
    },

    // ── 步骤与导航 ─────────────────────────────────────────
    get steps() {
      if (this.page === 'structure') {
        return STRUCTURE_STEPS.filter((s) => !s.onlyTapped || this.layout === 'tapped');
      }
      if (this.page === 'tec') return TEC_STEPS;
      return [];
    },
    get stepIndex() {
      return this.steps.findIndex((s) => s.id === this.step);
    },
    get railCount() {
      const total = this.steps.length;
      const current = this.stepIndex < 0 ? 0 : this.stepIndex + 1;
      return `${String(current).padStart(2, '0')} / ${String(total).padStart(2, '0')}`;
    },
    get progress() {
      if (!this.steps.length) return 0;
      return Math.round(((this.stepIndex + 1) / this.steps.length) * 100);
    },
    isStep(id) {
      return this.step === id;
    },
    canGo(id) {
      if (id === 'song') return true;
      if (!this.file) return false;
      if (this.page === 'structure') {
        if (id === 'layout') return true;
        if (id === 'tec') return this.layout === 'tapped';
        if (id === 'params' || id === 'build') return !!this.layout;
        if (id === 'preview') return this.preview.ready;
      }
      if (this.page === 'tec') return id === 'mode' || id === 'export';
      return false;
    },
    go(id) {
      if (!this.canGo(id) || !this.steps.some((s) => s.id === id)) return;
      this.step = id;
      history.replaceState(null, '', '#' + id);
      if (id === 'preview') {
        this.$nextTick(() => {
          this.mountViewer();
          this.viewer?.resize();
        });
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    get nextStep() {
      const i = this.stepIndex;
      return i >= 0 && i + 1 < this.steps.length ? this.steps[i + 1] : null;
    },
    get prevStep() {
      const i = this.stepIndex;
      return i > 0 ? this.steps[i - 1] : null;
    },
    get nextLabel() {
      const next = this.nextStep;
      if (!next) return '';
      return `下一步：${next.name}`;
    },

    // ── 目录与参数查询 ─────────────────────────────────────
    typeDef(type) {
      return Object.prototype.hasOwnProperty.call(this.catalog, type)
        ? this.catalog[type]
        : { name: '', term: '', desc: '', fields: [] };
    },
    fieldsOf(type) {
      if (type === 'decompose') return ['layers'];
      if (type === 'match') return ['rules'];
      return this.typeDef(type).fields;
    },
    hasField(field) {
      return !!this.layout && this.fieldsOf(this.layout).includes(field);
    },
    get tecModes() {
      const modes = [
        { value: 'auto', label: '自动分解' },
        { value: 'manual', label: '手动匹配' },
      ];
      if (this.page === 'structure') {
        modes.push({ value: 'skip', label: '已分组' });
      }
      return modes;
    },
    get floorOptions() {
      const options = [
        { value: 'none', label: '不铺' },
        { value: 'full', label: '整个构建铺满' },
      ];
      if (this.typeDef(this.layout).gravity) {
        options.push({ value: 'gravity', label: '只铺重力方块下面' });
      }
      return options;
    },
    get canGenerate() {
      return !!this.file && !this.loading && this.pipeline().length > 0;
    },
    get fileSize() {
      return this.file ? (this.file.size / 1024).toFixed(1) + ' KB' : '';
    },
    get primaryLabel() {
      if (this.page === 'tec') {
        if (this.loading) return '导出中…';
        return this.downloadUrl ? '重新导出' : '导出 TEC 分组';
      }
      if (this.loading) return '生成中…';
      return this.downloadUrl ? '重新生成' : '生成结构';
    },
    get resultTitle() {
      return this.page === 'tec' ? '导出完成' : '生成完成';
    },
    get resultHint() {
      return this.page === 'tec'
        ? '这是 .tec.nbs，Tapped 流程读得了。'
        : '这是 litematic 结构文件，Minecraft 认它。';
    },
    get blockText() {
      const s = this.preview.stats;
      if (!s) return '';
      const fmt = (n) => n.toLocaleString('zh-CN');
      if (s.total > s.count) {
        const approx = s.approximate ? '约 ' : ' ';
        return `只画了 ${fmt(s.count)} / 共${approx}${fmt(s.total)}`;
      }
      return `${fmt(s.total)}`;
    },
    get sizeText() {
      const s = this.preview.stats;
      return s ? `${s.size[0]} × ${s.size[1]} × ${s.size[2]}` : '';
    },
    get summaryRows() {
      const rows = [['歌曲', this.fileName || '未选择']];
      if (this.page === 'tec') {
        rows.push(['切法', this.tecMode === 'manual' ? '手动匹配' : '自动分解']);
      } else {
        rows.push(['布局', this.layout ? this.typeDef(this.layout).name : '未选择']);
      }
      const pipeline = this.pipeline();
      rows.push(['管线', pipeline.length ? pipeline.join(' → ') : '空']);
      return rows;
    },
    get stepHint() {
      const hints = {
        song: '只接 .nbs 与 .tec.nbs；文件不出本机。',
        layout: '多数歌用紧凑，长曲用线性或鱼骨，Tapped 要先出 TEC。',
        tec: '自动分解按红石刻粒度分层，手动匹配按偏移逐层抽。',
        params: '参数只对当前布局有效，改完要重新生成。',
        build: '生成在本机跑，出来就是预览。',
        preview: '纹理取自本机 Minecraft 客户端。',
        mode: '自动分解由后端算偏移，手动匹配的偏移由你写。',
        export: '导出的 .tec.nbs 已经是分组过的歌曲。',
      };
      return hints[this.step] || '';
    },
    skeleton(type) {
      return layoutSkeleton(type);
    },

    // 由界面状态推导后端步骤管线（后端再校验一次）
    pipeline() {
      if (this.page === 'tec') return [this.tecType()];
      if (!this.layout) return [];
      // linear_free 与 linear 共用后端步骤，靠 wrap 区分
      if (this.layout !== 'tapped') return [this.typeDef(this.layout).step || this.layout];
      return this.tecMode === 'skip' ? ['tapped'] : [this.tecType(), 'tapped'];
    },
    tecType() {
      return this.tecMode === 'manual' ? 'match' : 'decompose';
    },

    setLayout(type) {
      if (this.layout === type) return;
      this.layout = type;
      // wrap 默认跟着布局走：不换行变体 0，其余 16
      this.params.wrap = this.typeDef(type).wrap ?? 16;
      // 新布局不支持重力地板时退回不铺
      if (this.params.floor === 'gravity' && !this.typeDef(type).gravity) {
        this.params.floor = 'none';
      }
      this.resetResult();
      // TEC 步骤只对 Tapped 存在；切走后回到参数页
      if (this.step === 'tec' && type !== 'tapped') this.step = 'params';
      history.replaceState(null, '', '#' + this.step);
    },
    setTecMode(mode) {
      if (this.tecMode === mode) return;
      this.tecMode = mode;
      this.resetResult();
    },

    resetResult() {
      if (this.downloadUrl) URL.revokeObjectURL(this.downloadUrl);
      this.downloadUrl = '';
      this.downloadName = '';
      this.error = '';
      this.resetPreview();
      if (this.step === 'preview') this.step = 'build';
    },
    resetPreview() {
      if (this.viewer) this.viewer.clear();
      this.previewData = null;
      this.preview = { ready: false, parsing: false, error: '', stats: null };
    },

    // ── 文件选择 ───────────────────────────────────────────
    handleFile(e) {
      const f = e.target.files?.[0];
      if (f) this.setFile(f);
    },
    handleDrop(e) {
      this.dragOver = false;
      const f = e.dataTransfer?.files?.[0];
      if (f) this.setFile(f);
    },
    setFile(f) {
      if (!f.name.endsWith('.nbs')) {
        this.error = '要 .nbs 文件';
        return;
      }
      this.file = f;
      this.fileName = f.name;
      this.error = '';
      this.resetResult();
    },

    // 按管线各阶段声明的字段平铺提交
    collect() {
      const fd = new FormData();
      const pipeline = this.pipeline();
      fd.append('steps', pipeline.join(','));
      const layoutStep = this.typeDef(this.layout).step;
      for (const step of pipeline) {
        // 共用后端步骤的前端变体按选中项取字段
        const type = step === layoutStep ? this.layout : step;
        for (const field of this.fieldsOf(type)) {
          if (field === 'split') {
            if (type === 'compact' || type === 'conveyor') {
              fd.append('breaks', this.params.breaks);
              fd.append('halves', this.params.halves);
            } else {
              fd.append('no_breaks', this.params.no_breaks);
            }
            continue;
          }
          fd.append(field, this.params[field] ?? '');
        }
      }
      return fd;
    },

    // ── 生成 ───────────────────────────────────────────────
    async generate() {
      if (!this.canGenerate) return;
      this.loading = true;
      this.error = '';
      this.resetResult();

      const fd = this.collect();
      fd.append('file', this.file);

      try {
        const res = await fetch('./api/generate', { method: 'POST', body: fd });
        if (!res.ok) {
          const text = await res.text();
          throw new Error(friendlyError(text) || '生成失败');
        }
        const blob = await res.blob();
        // 文件名由后端 Content-Disposition 决定
        const disp = res.headers.get('Content-Disposition');
        const match = disp?.match(/filename="?(.+?)"?$/);
        this.downloadName = match?.[1] || (this.page === 'tec' ? 'generated.tec.nbs' : 'generated.litematic');
        this.downloadUrl = URL.createObjectURL(blob);

        if (this.page === 'structure') {
          this.preview = { ready: true, parsing: true, error: '', stats: null };
          this.go('preview');
          try {
            await this.$nextTick();
            this.mountViewer();
            this.viewer?.resize();
            const data = await parseLitematic(blob);
            this.preview.stats = data;
            this.previewData = data;
            await this.paintPreview(data);
          } catch (err) {
            const reason = err?.message || '原因不明';
            this.preview.error = `预览解析失败：${reason}。文件仍可下载。`;
          } finally {
            this.preview.parsing = false;
          }
        }
      } catch (err) {
        this.error = err.message || '生成失败';
      } finally {
        this.loading = false;
      }
    },

    // ── 3D 预览 ────────────────────────────────────────────
    // 按当前开关拼图集并上传实例；切换纯色自绘时复用已解析的数据重画
    async paintPreview(data) {
      if (!this.viewer) return;
      window.FORCE_SOLID = this.solidOnly;
      const atlas = await buildBlockAtlas(data.names, data.colors);
      this.viewer.setAtlas(atlas.bitmap, atlas.cols, atlas.rows);
      atlas.bitmap.close?.();
      const instances = new Float32Array(data.count * 8);
      for (let i = 0; i < data.count; i++) {
        const p = i * 3;
        const o = i * 8;
        instances[o] = data.positions[p];
        instances[o + 1] = data.positions[p + 1];
        instances[o + 2] = data.positions[p + 2];
        instances[o + 3] = data.tiles[i];
        instances[o + 4] = data.scales[p];
        instances[o + 5] = data.scales[p + 1];
        instances[o + 6] = data.scales[p + 2];
        instances[o + 7] = data.rots[i];
      }
      this.viewer.setBlocks(instances, data.count, data.size);
    },
    async rebuildPreview() {
      if (!this.previewData) return;
      try {
        await this.paintPreview(this.previewData);
      } catch (err) {
        this.preview.error = `预览重绘失败：${err?.message || '原因不明'}`;
      }
    },
    mountViewer() {
      if (this.viewer) return;
      const canvas = this.$refs.previewCanvas || document.getElementById('preview-canvas');
      if (!canvas) return;
      try {
        this.viewer = new VoxelViewer(canvas);
        this.viewer.resize();
      } catch (err) {
        this.preview.error = err?.message || '3D 预览初始化失败';
      }
    },
    setView(name) {
      this.viewer?.setView(name);
    },
    resetCamera() {
      this.viewer?.reset();
    },

    // ── 提示文案 ───────────────────────────────────────────
    wrapPlaceholder() {
      return String(this.typeDef(this.layout).wrap ?? 16);
    },
    splitHelp() {
      const { breaks, halves, no_breaks } = this.params;
      if (this.layout !== 'compact' && this.layout !== 'conveyor') {
        return no_breaks
          ? '不拆，整首一条轨道。'
          : '按空层断开，一段一条轨道。';
      }
      if (breaks && halves) return '先按空层拆，再按奇偶游戏刻拆。';
      if (breaks) return '按空层拆，一段一条轨道。';
      if (halves) return '按奇偶游戏刻拆，两条轨道。';
      return '整首一条轨道。';
    },
    balanceHelp() {
      return this.params.no_balance
        ? '不对齐，每行保持基准音高。'
        : '对齐，每行拉到最长行的跟度。';
    },
    floorHelp() {
      if (this.params.floor === 'full') return '整个构建下面铺满平台。';
      if (this.params.floor === 'gravity') return '只在重力方块下方铺平台。';
      return '构建下面空着。';
    },
  };
}
