// 只为当前结构实际用到的方块请求纹理，拼成一张 16×16 单元的小图集。
// 某个方块取不到纹理时保留解析阶段算出的纯色兜底。
(function () {
  'use strict';

  const CELL = 16;
  const COLS = 16;
  // 中继器/比较器的红石火把杆子：用纯色小块代替，避免整张火把贴图被压缩进小柱
  const RODS = {
    'minecraft:repeater_rod_on': [230, 34, 34],
    'minecraft:repeater_rod_off': [112, 20, 20],
  };

  async function fetchTexture(name) {
    if (RODS[name]) return null;
    // 本地 debug：强制走纯色自绘，不请求纹理
    if (window.FORCE_SOLID) return null;
    try {
      const res = await fetch('./api/texture?block=' + encodeURIComponent(name));
      if (!res.ok) return null;
      return await createImageBitmap(await res.blob());
    } catch {
      return null;
    }
  }

  async function buildBlockAtlas(names, colors) {
    const images = await Promise.all(names.map(fetchTexture));
    const rows = Math.max(1, Math.ceil(names.length / COLS));
    const canvas = document.createElement('canvas');
    canvas.width = COLS * CELL;
    canvas.height = rows * CELL;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    for (let i = 0; i < names.length; i++) {
      const x = (i % COLS) * CELL;
      const y = Math.floor(i / COLS) * CELL;
      const rod = RODS[names[i]];
      if (rod) {
        ctx.fillStyle = `rgb(${rod[0]},${rod[1]},${rod[2]})`;
        ctx.fillRect(x, y, CELL, CELL);
        continue;
      }
      const id = names[i].replace(/^minecraft:/, '');
      // 红石粉与火把靠透明轮廓成形，不能垫实色底；红石粉纹理本身就是灰白的，需染红
      const dust = id === 'redstone_wire' || id.startsWith('redstone_dust_');
      const cutout = dust || id === 'redstone_torch' || id === 'redstone_wall_torch';
      const tint = dust ? [1, 0.14, 0.14] : null;
      const image = images[i];
      const [r, g, b] = colors[i] || [0.5, 0.5, 0.5];
      if (dust && !image) {
        // 自绘红石粉：按原版贴图的透明轮廓画，线宽 4px、点 7px 居中，
        // 不能铺满整格，否则几何会被看成整块红方片
        const R = Math.round(r * 255);
        const G = Math.round(g * 255);
        const B = Math.round(b * 255);
        ctx.fillStyle = `rgb(${R},${G},${B})`;
        if (id.endsWith('_dot')) {
          ctx.fillRect(x + 5, y + 5, 7, 7);
        } else {
          // line0/line1 都是纵向线条，靠 UV 旋转适配各方向连接臂
          ctx.fillRect(x + 6, y, 4, CELL);
        }
        continue;
      }
      if ((id === 'repeater' || id === 'comparator') && !image) {
        // 自绘中继器/比较器底座：浅灰底板 + 1px 深色边框 + 中间凹槽
        // （中继器竖槽沿输入输出方向，比较器横槽），对应原版贴图轮廓
        const shade = (k) => `rgb(${Math.round(r * k)},${Math.round(g * k)},${Math.round(b * k)})`;
        ctx.fillStyle = shade(255);
        ctx.fillRect(x, y, CELL, CELL);
        ctx.fillStyle = shade(140);
        ctx.fillRect(x, y, CELL, 1);
        ctx.fillRect(x, y + CELL - 1, CELL, 1);
        ctx.fillRect(x, y, 1, CELL);
        ctx.fillRect(x + CELL - 1, y, 1, CELL);
        ctx.fillStyle = shade(90);
        if (id === 'repeater') ctx.fillRect(x + 7, y + 5, 2, 9);
        else ctx.fillRect(x + 4, y + 10, 8, 2);
        continue;
      }
      if (!cutout || !image) {
        // 先铺一层压暗的底色，半透明纹理也有背景可叠
        ctx.fillStyle = `rgb(${Math.round(r * 170)},${Math.round(g * 170)},${Math.round(b * 170)})`;
        ctx.fillRect(x, y, CELL, CELL);
      }
      if (image) {
        ctx.drawImage(image, x, y, CELL, CELL);
        image.close?.();
        if (tint) {
          const data = ctx.getImageData(x, y, CELL, CELL);
          const px = data.data;
          for (let k = 0; k < px.length; k += 4) {
            if (!px[k + 3]) continue;
            px[k] = Math.round(px[k] * tint[0]);
            px[k + 1] = Math.round(px[k + 1] * tint[1]);
            px[k + 2] = Math.round(px[k + 2] * tint[2]);
          }
          ctx.putImageData(data, x, y);
        }
      } else {
        // 没有纹理时加一个内框，和正常材质区分开
        ctx.fillStyle = 'rgba(255, 255, 255, 0.09)';
        ctx.fillRect(x + 2, y + 2, CELL - 4, CELL - 4);
      }
    }

    const bitmap = await createImageBitmap(canvas);
    return { bitmap, cols: COLS, rows };
  }

  window.buildBlockAtlas = buildBlockAtlas;
})();
