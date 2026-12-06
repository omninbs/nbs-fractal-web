// 极简 WebGL2 体素预览：实例化立方体 + 纯色光照，无外部依赖。
// 交互：左键旋转，右键 / Shift 平移，滚轮缩放，触屏单指旋转、双指缩放平移。
(function () {
  'use strict';

  const VERT = `#version 300 es
  precision highp float;
  layout(location=0) in vec3 aPos;
  layout(location=1) in vec3 aNormal;
  layout(location=2) in vec3 iOffset;
  layout(location=3) in float iTile;
  uniform mat4 uViewProj;
  uniform vec2 uAtlasGrid;
  out vec3 vNormal;
  out vec2 vUv;
  vec2 faceUv(vec3 p, vec3 n) {
    if (n.x > 0.5) return vec2(p.z, p.y);
    if (n.x < -0.5) return vec2(1.0 - p.z, p.y);
    if (n.y > 0.5) return vec2(p.x, p.z);
    if (n.y < -0.5) return vec2(p.x, 1.0 - p.z);
    if (n.z > 0.5) return vec2(p.x, p.y);
    return vec2(1.0 - p.x, p.y);
  }
  void main() {
    gl_Position = uViewProj * vec4(aPos + iOffset, 1.0);
    vNormal = aNormal;
    vec2 local = faceUv(aPos, aNormal);
    float col = mod(iTile, uAtlasGrid.x);
    float row = floor(iTile / uAtlasGrid.x);
    // 图集上传时做了 Y 翻转，行号从下往上排
    vUv = vec2((col + local.x) / uAtlasGrid.x,
               (uAtlasGrid.y - 1.0 - row + local.y) / uAtlasGrid.y);
  }`;

  const FRAG = `#version 300 es
  precision highp float;
  in vec3 vNormal;
  in vec2 vUv;
  uniform sampler2D uAtlas;
  uniform vec3 uLight;
  out vec4 outColor;
  void main() {
    vec4 tex = texture(uAtlas, vUv);
    // 按朝向做 Minecraft 风格固定明暗：顶面最亮，底面最暗
    float light = 0.6;
    if (vNormal.y > 0.5) {
      light = 1.0;
    } else if (vNormal.y < -0.5) {
      light = 0.5;
    } else if (abs(vNormal.z) > 0.5) {
      light = 0.8;
    } else {
      light = 0.65;
    }
    outColor = vec4(tex.rgb * light, 1.0);
  }`;

  function perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    const nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  }

  function lookAt(eye, center, up) {
    let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
    let len = Math.hypot(zx, zy, zz) || 1;
    zx /= len; zy /= len; zz /= len;
    let xx = up[1] * zz - up[2] * zy;
    let xy = up[2] * zx - up[0] * zz;
    let xz = up[0] * zy - up[1] * zx;
    len = Math.hypot(xx, xy, xz) || 1;
    xx /= len; xy /= len; xz /= len;
    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;
    return new Float32Array([
      xx, yx, zx, 0,
      xy, yy, zy, 0,
      xz, yz, zz, 0,
      -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
      -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
      -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
      1,
    ]);
  }

  function multiply(a, b) {
    const out = new Float32Array(16);
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += a[k * 4 + j] * b[i * 4 + k];
        out[i * 4 + j] = sum;
      }
    }
    return out;
  }

  class VoxelViewer {
    constructor(canvas) {
      this.canvas = canvas;
      this.wrap = canvas.parentElement;
      this.gl = canvas.getContext('webgl2', {
        antialias: true,
        alpha: true,
        depth: true,
        preserveDrawingBuffer: true,
      });
      this.count = 0;
      this.size = [1, 1, 1];
      this.target = [0.5, 0.5, 0.5];
      this.yaw = -0.72;
      this.pitch = 0.52;
      this.distance = 40;
      this.fov = Math.PI / 4;
      this.needsRender = true;
      this.supported = !!this.gl;
      this.pointers = new Map();
      this.pinch = null;
      this.atlas = null;
      this.atlasGrid = [1, 1];
      this.atlasReady = false;
      if (!this.supported) {
        canvas.insertAdjacentHTML('afterend',
          '<div class="viewport-fallback">当前浏览器不支持 WebGL2，无法显示 3D 预览。文件仍可正常下载。</div>');
        return;
      }
      this._initProgram();
      this._initGeometry();
      this._bindEvents();
      this.resize();
      this._loop = this._loop.bind(this);
      requestAnimationFrame(this._loop);
    }

    _initProgram() {
      const gl = this.gl;
      const compile = (type, source) => {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
          throw new Error(gl.getShaderInfoLog(shader) || '着色器编译失败');
        }
        return shader;
      };
      const program = gl.createProgram();
      gl.attachShader(program, compile(gl.VERTEX_SHADER, VERT));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(program) || '着色器链接失败');
      }
      this.program = program;
      this.uViewProj = gl.getUniformLocation(program, 'uViewProj');
      this.uLight = gl.getUniformLocation(program, 'uLight');
      this.uAtlas = gl.getUniformLocation(program, 'uAtlas');
      this.uAtlasGrid = gl.getUniformLocation(program, 'uAtlasGrid');
    }

    _initGeometry() {
      const gl = this.gl;
      const faces = [
        { n: [1, 0, 0], v: [[1, 0, 0], [1, 0, 1], [1, 1, 1], [1, 1, 0]] },
        { n: [-1, 0, 0], v: [[0, 0, 1], [0, 0, 0], [0, 1, 0], [0, 1, 1]] },
        { n: [0, 1, 0], v: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
        { n: [0, -1, 0], v: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
        { n: [0, 0, 1], v: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
        { n: [0, 0, -1], v: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] },
      ];
      const positions = [];
      const normals = [];
      const indices = [];
      faces.forEach((face, fi) => {
        face.v.forEach((v) => {
          positions.push(v[0], v[1], v[2]);
          normals.push(face.n[0], face.n[1], face.n[2]);
        });
        const base = fi * 4;
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      });
      this.vao = gl.createVertexArray();
      gl.bindVertexArray(this.vao);
      this._buffer(0, new Float32Array(positions), 3, false);
      this._buffer(1, new Float32Array(normals), 3, false);
      const ibo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);
      this.instanceBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 16, 0);
      gl.vertexAttribDivisor(2, 1);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 16, 12);
      gl.vertexAttribDivisor(3, 1);
      gl.bindVertexArray(null);
    }

    _buffer(location, data, size, normalized) {
      const gl = this.gl;
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, normalized, 0, 0);
    }

    _bindEvents() {
      const canvas = this.canvas;
      canvas.addEventListener('contextmenu', (e) => e.preventDefault());
      canvas.addEventListener('pointerdown', (e) => {
        canvas.setPointerCapture?.(e.pointerId);
        canvas.focus?.();
        this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, button: e.button });
        if (this.pointers.size === 2) {
          const [a, b] = [...this.pointers.values()];
          this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: [(a.x + b.x) / 2, (a.y + b.y) / 2] };
        }
      });
      canvas.addEventListener('pointermove', (e) => {
        const prev = this.pointers.get(e.pointerId);
        if (!prev) return;
        const dx = e.clientX - prev.x;
        const dy = e.clientY - prev.y;
        prev.x = e.clientX;
        prev.y = e.clientY;
        if (this.pointers.size >= 2) {
          const [a, b] = [...this.pointers.values()];
          const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
          const mid = [(a.x + b.x) / 2, (a.y + b.y) / 2];
          if (this.pinch) {
            const scale = this.pinch.dist / dist;
            this.distance = Math.min(8000, Math.max(4, this.distance * scale));
            this._pan(mid[0] - this.pinch.mid[0], mid[1] - this.pinch.mid[1]);
          }
          this.pinch = { dist, mid };
          this.needsRender = true;
          return;
        }
        if (prev.button === 0 && !e.shiftKey) {
          this.yaw -= dx * 0.008;
          this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch + dy * 0.008));
        } else {
          this._pan(dx, dy);
        }
        this.needsRender = true;
      });
      const release = (e) => {
        this.pointers.delete(e.pointerId);
        if (this.pointers.size < 2) this.pinch = null;
      };
      canvas.addEventListener('pointerup', release);
      canvas.addEventListener('pointercancel', release);
      canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        this.distance = Math.min(8000, Math.max(4, this.distance * Math.exp(e.deltaY * 0.0012)));
        this.needsRender = true;
      }, { passive: false });
      canvas.addEventListener('dblclick', () => this.reset());
      if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(() => this.resize()).observe(this.wrap);
      }
      addEventListener('resize', () => this.resize());
    }

    _pan(dx, dy) {
      const scale = this.distance * 0.0016;
      const rightX = Math.cos(this.yaw);
      const rightZ = -Math.sin(this.yaw);
      this.target[0] -= (dx * rightX) * scale;
      this.target[2] -= (dx * rightZ) * scale;
      this.target[1] += dy * scale;
    }

    // 图集由前端按「当前结构用到的方块」拼好后传进来
    setAtlas(bitmap, cols, rows) {
      if (!this.supported) return;
      const gl = this.gl;
      if (!this.atlas) this.atlas = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.atlas);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.atlasGrid = [cols, rows];
      this.atlasReady = true;
      this.needsRender = true;
      this._render();
    }

    // instances: [x, y, z, tileIndex]，每条 16 字节
    setBlocks(instances, count, size) {
      if (!this.supported) return;
      const gl = this.gl;
      this.count = count;
      this.size = size;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, instances, gl.STATIC_DRAW);
      // reset 内部会切到等轴视角并同步画一帧，不依赖 rAF 的时机
      this.reset();
    }

    clear() {
      this.count = 0;
      this.needsRender = true;
      this._render();
    }

    setView(name) {
      if (name === 'top') { this.yaw = 0; this.pitch = 1.45; }
      else if (name === 'front') { this.yaw = 0; this.pitch = 0.05; }
      else if (name === 'side') { this.yaw = Math.PI / 2; this.pitch = 0.05; }
      else { this.yaw = -0.72; this.pitch = 0.52; }
      this.needsRender = true;
      this._render();
    }

    reset() {
      const [sx, sy, sz] = this.size;
      this.target = [sx / 2, sy / 2, sz / 2];
      const radius = 0.5 * Math.hypot(sx, sy, sz);
      this.distance = Math.max(6, (radius / Math.sin(this.fov / 2)) * 1.12);
      this.setView('iso');
    }

    resize() {
      if (!this.supported) return;
      const dpr = Math.min(2, devicePixelRatio || 1);
      const width = Math.max(1, Math.floor((this.wrap.clientWidth || 1) * dpr));
      const height = Math.max(1, Math.floor((this.wrap.clientHeight || 1) * dpr));
      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.canvas.width = width;
        this.canvas.height = height;
        this.needsRender = true;
        if (this.count) this._render();
      }
    }

    _render() {
      const gl = this.gl;
      if (!gl) return;
      const width = this.canvas.width;
      const height = this.canvas.height;
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (!this.count || !this.atlasReady) return;
      const cp = Math.cos(this.pitch);
      const eye = [
        this.target[0] + this.distance * cp * Math.sin(this.yaw),
        this.target[1] + this.distance * Math.sin(this.pitch),
        this.target[2] + this.distance * cp * Math.cos(this.yaw),
      ];
      const view = lookAt(eye, this.target, [0, 1, 0]);
      const proj = perspective(this.fov, width / height, 0.1, 20000);
      const matrix = multiply(proj, view);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.useProgram(this.program);
      gl.uniformMatrix4fv(this.uViewProj, false, matrix);
      gl.uniform3f(this.uLight, 0.45, 0.85, 0.35);
      gl.uniform2f(this.uAtlasGrid, this.atlasGrid[0], this.atlasGrid[1]);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.atlas);
      gl.uniform1i(this.uAtlas, 0);
      gl.bindVertexArray(this.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, 36, gl.UNSIGNED_SHORT, 0, this.count);
      gl.bindVertexArray(null);
    }

    _loop() {
      if (this.needsRender) {
        this.needsRender = false;
        this._render();
      }
      requestAnimationFrame(this._loop);
    }
  }

  window.VoxelViewer = VoxelViewer;
})();
