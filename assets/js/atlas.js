// 只为当前结构实际用到的方块请求纹理，拼成一张 16×16 单元的小图集。
// 某个方块取不到纹理时保留解析阶段算出的纯色兜底。
(function () {
  'use strict';

  const CELL = 16;
  const COLS = 16;

  async function fetchTexture(name) {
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
      const [r, g, b] = colors[i] || [0.5, 0.5, 0.5];
      // 先铺一层压暗的底色，半透明纹理也有背景可叠
      ctx.fillStyle = `rgb(${Math.round(r * 170)},${Math.round(g * 170)},${Math.round(b * 170)})`;
      ctx.fillRect(x, y, CELL, CELL);
      const image = images[i];
      if (image) {
        ctx.drawImage(image, x, y, CELL, CELL);
        image.close?.();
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
