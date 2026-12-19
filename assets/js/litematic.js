// litematic 解析：gzip 解压 → NBT → 区域调色板 + 跨 long 的位流。
// 只取预览需要的字段，其余标签直接跳过。
(function () {
  'use strict';

  const MAX_BLOCKS = 150000; // 预览最多保留的方块数
  const MAX_SCAN = 20000000; // 最多扫描的格数，超出则按步长抽样

  // ── NBT 读取 ───────────────────────────────────────────────
  class Reader {
    constructor(buffer) {
      this.buf = buffer;
      this.view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      this.off = 0;
      this.decoder = new TextDecoder();
    }
    u8() { return this.view.getUint8(this.off++); }
    i8() { const v = this.view.getInt8(this.off); this.off += 1; return v; }
    i16() { const v = this.view.getInt16(this.off); this.off += 2; return v; }
    i32() { const v = this.view.getInt32(this.off); this.off += 4; return v; }
    f32() { const v = this.view.getFloat32(this.off); this.off += 4; return v; }
    f64() { const v = this.view.getFloat64(this.off); this.off += 8; return v; }
    str() {
      const len = this.view.getUint16(this.off);
      this.off += 2;
      const bytes = this.buf.subarray(this.off, this.off + len);
      this.off += len;
      return this.decoder.decode(bytes);
    }
    longArray() {
      const len = this.i32();
      const start = this.off;
      this.off += Math.max(0, len) * 8;
      return { start, len, buf: this.buf };
    }
    skip(type) {
      switch (type) {
        case 1: this.off += 1; break;
        case 2: this.off += 2; break;
        case 3: this.off += 4; break;
        case 4: this.off += 8; break;
        case 5: this.off += 4; break;
        case 6: this.off += 8; break;
        case 7: { const n = this.i32(); this.off += Math.max(0, n); break; }
        case 8: { const n = this.view.getUint16(this.off); this.off += 2 + n; break; }
        case 9: {
          const item = this.u8();
          const n = Math.max(0, this.i32());
          for (let i = 0; i < n; i++) this.skip(item);
          break;
        }
        case 10: {
          for (;;) {
            const t = this.u8();
            if (t === 0) break;
            this.str();
            this.skip(t);
          }
          break;
        }
        case 11: { const n = this.i32(); this.off += Math.max(0, n) * 4; break; }
        case 12: { const n = this.i32(); this.off += Math.max(0, n) * 8; break; }
        default: throw new Error('不认识的 NBT 标签：' + type);
      }
    }
    value(type) {
      switch (type) {
        case 1: return this.i8();
        case 2: return this.i16();
        case 3: return this.i32();
        case 4: {
          const v = Number(this.view.getBigInt64(this.off));
          this.off += 8;
          return v;
        }
        case 5: return this.f32();
        case 6: return this.f64();
        case 7: { const n = this.i32(); const arr = this.buf.subarray(this.off, this.off + n); this.off += n; return arr; }
        case 8: return this.str();
        case 9: {
          const item = this.u8();
          const n = Math.max(0, this.i32());
          const out = [];
          for (let i = 0; i < n; i++) out.push(this.value(item));
          return out;
        }
        case 10: {
          const obj = {};
          for (;;) {
            const t = this.u8();
            if (t === 0) break;
            const name = this.str();
            obj[name] = this.value(t);
          }
          return obj;
        }
        case 11: {
          const n = this.i32();
          const arr = new Int32Array(n);
          for (let i = 0; i < n; i++) { arr[i] = this.view.getInt32(this.off); this.off += 4; }
          return arr;
        }
        case 12: return this.longArray();
        default: throw new Error('不认识的 NBT 标签：' + type);
      }
    }
  }

  // ── 位流 ──────────────────────────────────────────────────
  // 条目 i 起始于第 i*bits 位，可能横跨两个 long（LSB 在前）。
  function bitReader(longStart, longCount, buf, bits) {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const lo = new Uint32Array(longCount);
    const hi = new Uint32Array(longCount);
    for (let j = 0; j < longCount; j++) {
      const o = longStart + j * 8;
      hi[j] = view.getUint32(o);
      lo[j] = view.getUint32(o + 4);
    }
    const mask = bits >= 32 ? 0xffffffff : (1 << bits) - 1;
    return function (index) {
      const bit = index * bits;
      const j = Math.floor(bit / 64);
      if (j >= longCount) return 0;
      const s = bit % 64;
      let v;
      if (s + bits <= 32) {
        v = lo[j] >>> s;
      } else if (s >= 32) {
        v = hi[j] >>> (s - 32);
      } else {
        const low = lo[j] >>> s;
        const upperBits = s + bits - 32;
        const high = hi[j] & ((1 << upperBits) - 1);
        v = low | (high << (32 - s));
      }
      return v & mask;
    };
  }

  // ── 方块配色 ──────────────────────────────────────────────
  const RULES = [
    [/redstone_wire/, [0.62, 0.09, 0.09]],
    [/redstone_block/, [0.75, 0.12, 0.12]],
    [/redstone_torch|^torch|wall_torch/, [0.92, 0.55, 0.13]],
    [/redstone_lamp/, [0.78, 0.61, 0.16]],
    // 红石类兜底：dust 的拆分名（redstone_dust_line0/dot）不含 wire/block，
    // 若落到下面的 stone 规则会被误判成石头灰
    [/redstone/, [0.62, 0.09, 0.09]],
    // glowstone 同样含 "stone"，单独给个暖黄
    [/glowstone/, [0.86, 0.72, 0.42]],
    [/repeater|comparator/, [0.55, 0.55, 0.58]],
    [/observer|piston/, [0.42, 0.48, 0.55]],
    [/note_block/, [0.47, 0.32, 0.2]],
    [/slime_block|honey_block/, [0.55, 0.75, 0.42]],
    [/glass/, [0.62, 0.82, 0.88]],
    [/white_wool|white_concrete/, [0.9, 0.9, 0.9]],
    [/black_wool/, [0.12, 0.12, 0.13]],
    [/wool|concrete/, [0.66, 0.55, 0.5]],
    [/oak|planks|log|wood/, [0.66, 0.48, 0.31]],
    [/deepslate/, [0.29, 0.29, 0.32]],
    [/stone|andesite|cobblestone/, [0.49, 0.49, 0.51]],
    [/quartz/, [0.9, 0.88, 0.82]],
    [/iron_block/, [0.78, 0.78, 0.78]],
    [/gold_block/, [0.9, 0.75, 0.29]],
    [/copper/, [0.75, 0.48, 0.32]],
    [/diamond/, [0.31, 0.76, 0.79]],
    [/emerald/, [0.25, 0.75, 0.5]],
    [/lapis/, [0.18, 0.37, 0.66]],
    [/netherrack/, [0.43, 0.2, 0.2]],
    [/sand/, [0.85, 0.77, 0.54]],
    [/dirt|grass_block|podzol/, [0.48, 0.36, 0.24]],
    [/terracotta/, [0.6, 0.42, 0.33]],
  ];

  function stateColor(state) {
    const id = state.split('[')[0].replace(/^minecraft:/, '');
    for (const [re, color] of RULES) if (re.test(id)) return color;
    // 兜底：按名字散列成低饱和颜色，保证不同方块有区分
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) & 0xffff;
    const hue = (h % 360) / 360;
    const c = 0.45 + ((h >> 3) % 20) / 100;
    const x = c * (1 - Math.abs((hue * 6) % 2 - 1));
    const seg = Math.floor(hue * 6) % 6;
    const rgb = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][seg];
    return rgb.map((v) => v * 0.7);
  }

  // ── 解析 ──────────────────────────────────────────────────
  async function parseLitematic(blob) {
    const stream = blob.stream().pipeThrough(new DecompressionStream('gzip'));
    const buffer = new Uint8Array(await new Response(stream).arrayBuffer());
    const r = new Reader(buffer);
    const rootType = r.u8();
    if (rootType !== 10) throw new Error('这不是 litematic 文件');
    r.str(); // 根名
    const root = r.value(10);
    const regions = root.Regions || {};
    let total = 0;
    let sampled = 0;
    let approximate = false;
    const positions = []; // x,y,z
    const scales = []; // sx,sy,sz
    const tiles = []; // 命名方块的下标
    const rots = []; // 绕竖直轴的 UV 旋转，0-3 个 90 度
    const names = []; // 用到的方块 id（去属性、去重）
    const colors = []; // 每个名字对应的兜底颜色
    const nameIndex = new Map();
    const indexOf = (name) => {
      if (nameIndex.has(name)) return nameIndex.get(name);
      const index = names.length;
      nameIndex.set(name, index);
      names.push(name);
      colors.push(stateColor(name));
      return index;
    };
    // 把方块拆成若干「薄片 / 小柱」实例，返回相对单元格的偏移、缩放、纹理与旋转
    const partsFor = (name, props) => {
      const id = name.replace(/^minecraft:/, '');
      const box = (sx, sy, sz, dx, dy, dz, rot) => [
        { sx, sy, sz, dx: dx || 0, dy: dy || 0, dz: dz || 0, tile: indexOf(name), rot: rot || 0 },
      ];
      if (id === 'redstone_wire') {
        const h = 0.015625; // 红石粉薄片厚度（原版是贴近地面的平面）
        const state = {};
        for (const key of ['north', 'east', 'south', 'west']) {
          state[key] = props[key] && props[key] !== 'none' ? props[key] : 'none';
        }
        const lineTile = indexOf('minecraft:redstone_dust_line0');
        const parts = [];
        const arm = (dx, dz, sx, sz, rot) => ({
          sx, sy: h, sz, dx, dy: 0, dz, tile: lineTile, rot,
        });
        const ramp = (dx, dz, sx, sz) => ({
          sx, sy: 1, sz, dx, dy: 0, dz, tile: lineTile, rot: 0,
        });
        const n = state.north !== 'none', e = state.east !== 'none';
        const s = state.south !== 'none', w = state.west !== 'none';
        // 原版在孤立点、拐角、T 形和十字的中心叠一层点状纹理
        const corner = (n && e) || (e && s) || (s && w) || (w && n);
        if ((!n && !e && !s && !w) || corner) {
          parts.push({
            sx: 1, sy: h, sz: 1, dx: 0, dy: 0, dz: 0,
            tile: indexOf('minecraft:redstone_dust_dot'), rot: 0,
          });
        }
        if (n) parts.push(arm(0, 0, 1, 0.5, 0));
        if (s) parts.push(arm(0, 0.5, 1, 0.5, 0));
        if (w) parts.push(arm(0, 0, 0.5, 1, 1));
        if (e) parts.push(arm(0.5, 0, 0.5, 1, 1));
        // 高差一格：在连接侧立一块斜面，接上高一层的粉
        if (state.north === 'up') parts.push(ramp(0, 0, 1, 0.02));
        if (state.south === 'up') parts.push(ramp(0, 0.98, 1, 0.02));
        if (state.west === 'up') parts.push(ramp(0, 0, 0.02, 1));
        if (state.east === 'up') parts.push(ramp(0.98, 0, 0.02, 1));
        return parts;
      }
      if (id === 'repeater' || id === 'comparator') {
        // 模型默认朝南（y=0）；朝西/北/东分别旋转 90/180/270 度
        const rot = { west: 1, north: 2, east: 3 }[props.facing] || 0;
        const turn = (x, z) => {
          const a = x - 0.5, b = z - 0.5;
          let rx, rz;
          if (rot === 1) { rx = -b; rz = a; }
          else if (rot === 2) { rx = -a; rz = -b; }
          else if (rot === 3) { rx = b; rz = -a; }
          else { rx = a; rz = b; }
          return [rx + 0.5, rz + 0.5];
        };
        const parts = [{
          sx: 1, sy: 0.125, sz: 1, dx: 0, dy: 0, dz: 0, tile: indexOf(name), rot,
        }];
        const rodTile = indexOf(
          props.powered === 'true' ? 'minecraft:repeater_rod_on' : 'minecraft:repeater_rod_off'
        );
        const addRod = (x0, x1, z0, z1, y0, y1) => {
          const [cx, cz] = turn((x0 + x1) / 2, (z0 + z1) / 2);
          let w = x1 - x0, d = z1 - z0;
          if (rot === 1 || rot === 3) [w, d] = [d, w];
          parts.push({ sx: w, sy: y1 - y0, sz: d, dx: cx - w / 2, dy: y0, dz: cz - d / 2, tile: rodTile, rot: 0 });
        };
        if (id === 'repeater') {
          addRod(7 / 16, 9 / 16, 2 / 16, 4 / 16, 2 / 16, 7 / 16);
          addRod(7 / 16, 9 / 16, 6 / 16, 8 / 16, 2 / 16, 7 / 16);
        } else {
          addRod(4 / 16, 6 / 16, 11 / 16, 13 / 16, 2 / 16, 7 / 16);
          addRod(10 / 16, 12 / 16, 11 / 16, 13 / 16, 2 / 16, 7 / 16);
          addRod(7 / 16, 9 / 16, 2 / 16, 4 / 16, 2 / 16, 5 / 16);
        }
        return parts;
      }
      if (id === 'redstone_torch') return box(0.5, 0.9, 0.5, 0.25, 0, 0.25, 0);
      if (id === 'redstone_wall_torch') return box(0.5, 0.9, 0.5, 0.25, 0.15, 0.25, 0);
      return box(1, 1, 1, 0, 0, 0, 0);
    };
    const rnd = (() => { let s = 1234567; return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff; })();
    const size = [0, 0, 0];

    for (const region of Object.values(regions)) {
      if (!region || !region.BlockStatePalette || !region.BlockStates) continue;
      const sx = Math.abs(region.Size?.x ?? 0);
      const sy = Math.abs(region.Size?.y ?? 0);
      const sz = Math.abs(region.Size?.z ?? 0);
      if (!sx || !sy || !sz) continue;
      size[0] = Math.max(size[0], sx);
      size[1] = Math.max(size[1], sy);
      size[2] = Math.max(size[2], sz);
      const px = region.Position?.x ?? 0;
      const py = region.Position?.y ?? 0;
      const pz = region.Position?.z ?? 0;
      const palette = region.BlockStatePalette.map((entry) => {
        const name = (entry.Name || 'minecraft:air').split('[')[0];
        const air = /(^|:)air$|cave_air|void_air|(^|:)barrier$|(^|:)light$|structure_void/.test(name);
        if (air) return { air: true };
        return { air: false, parts: partsFor(name, entry.Properties || {}) };
      });
      const bits = Math.max(2, Math.ceil(Math.log2(Math.max(1, palette.length))));
      const read = bitReader(region.BlockStates.start, region.BlockStates.len, buffer, bits);
      const volume = sx * sy * sz;
      const step = volume > MAX_SCAN ? Math.ceil(volume / MAX_SCAN) : 1;
      if (step > 1) approximate = true;

      for (let i = 0; i < volume; i += step) {
        const id = read(i);
        const entry = palette[id];
        if (!entry || entry.air) continue;
        total++;
        const slot = sampled < MAX_BLOCKS ? sampled : Math.floor(rnd() * total);
        if (slot < MAX_BLOCKS) {
          if (sampled < MAX_BLOCKS) sampled++;
          const x = i % sx;
          const rest = Math.floor(i / sx);
          const z = rest % sz;
          const y = Math.floor(rest / sz);
          for (let pi = 0; pi < entry.parts.length; pi++) {
            const part = entry.parts[pi];
            let idx = slot;
            if (pi > 0) {
              // 同一格需要多片（如红石粉拐角）时追加实例，超出上限就丢掉
              if (sampled >= MAX_BLOCKS) continue;
              idx = sampled;
              sampled++;
            }
            const base = idx * 3;
            positions[base] = x + px + part.dx;
            positions[base + 1] = y + py + part.dy;
            positions[base + 2] = z + pz + part.dz;
            scales[base] = part.sx;
            scales[base + 1] = part.sy;
            scales[base + 2] = part.sz;
            tiles[idx] = part.tile;
            rots[idx] = part.rot;
          }
        }
      }
      if (step > 1) total = Math.round(total * step);
    }

    if (!total) throw new Error('结构里没有方块');
    return {
      size,
      count: sampled,
      total,
      approximate,
      names,
      colors,
      positions: new Float32Array(positions.slice(0, sampled * 3)),
      scales: new Float32Array(scales.slice(0, sampled * 3)),
      tiles: new Uint16Array(tiles.slice(0, sampled)),
      rots: new Float32Array(rots.slice(0, sampled)),
    };
  }

  window.parseLitematic = parseLitematic;
})();
