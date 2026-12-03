/* ============================================================
   存档驱动的体素引擎
   - 方块定义与贴图图集（来自 Minecraft 存档/模组真实贴图）
   - Chunk：数据存储 + 网格生成（含植物十字面片、地毯薄片）
   - World：按区块流式加载存档（assets/world/c.x.z.bin）
   ============================================================ */
import * as THREE from 'three';

export const CHUNK_SIZE = 16;
export const CHUNK_HEIGHT = 112;   // 世界高度（存档 Y 40..111）
export const BASE_Y = 40;
export const SEA_LEVEL = 61;
export const RENDER_DISTANCE = 5;
export const MOBILE_RENDER_DISTANCE = 4;

const SLICE = CHUNK_SIZE * CHUNK_SIZE;   // 一层方块数

/* ---------------- 方块表（运行时由存档 palette 填充） ---------------- */
export const BlockType = { AIR: 0, WATER: 0, GRASS: 0, DIRT: 0, STONE: 0, SAND: 0 };
export const BlockNames = {};
export const BLOCK_META = [];      // id -> { t, s, b, r, solid }

export function isSolid(type) {
  const m = BLOCK_META[type];
  return !!m && m.solid;
}

export function isWater(type) {
  return type !== 0 && type === BlockType.WATER;
}

/* ---------------- 图集 ---------------- */
/**
 * 依据法线做 MC 风格的方向性明暗（顶面最亮、底面最暗），
 * 配合 MeshBasicMaterial + vertexColors 得到不依赖灯光的固定亮度。
 */
function shadeColors(normals, base) {
  const colors = new Float32Array(normals.length);
  for (let i = 0; i < normals.length; i += 3) {
    const ny = normals[i + 1];
    const nzz = normals[i + 2];
    let s;
    if (ny > 0.5) s = 1.0;
    else if (ny < -0.5) s = 0.55;
    else if (Math.abs(nzz) > 0.5) s = 0.82;
    else s = 0.68;
    s *= base;
    colors[i] = colors[i + 1] = colors[i + 2] = s;
  }
  return new THREE.BufferAttribute(colors, 3);
}

const atlas = {
  cols: 16,
  rows: 5,
  tile: 16,
  offsets: null,   // 每个贴图槽位的 UV 矩形
};

function buildUVTable(cols, rows, tile) {
  const table = [];
  const iu = 0.5 / (cols * tile);   // 半像素内缩，避免 mipmap 时跨格渗色
  const iv = 0.5 / (rows * tile);
  for (let i = 0; i < cols * rows; i++) {
    const c = i % cols;
    const r = Math.floor(i / cols);
    table.push({
      u0: c / cols + iu,
      u1: (c + 1) / cols - iu,
      v0: 1 - (r + 1) / rows + iv,   // 底部
      v1: 1 - r / rows - iv,         // 顶部
    });
  }
  return table;
}

/* ---------------- 区块 ---------------- */
export class Chunk {
  constructor(cx, cz) {
    this.cx = cx;
    this.cz = cz;
    this.blocks = new Uint8Array(SLICE * CHUNK_HEIGHT);
    this.mesh = null;
    this.waterMesh = null;
    this.yMin = CHUNK_HEIGHT;
    this.yMax = 0;
    this.dirty = false;
    this.empty = true;
  }

  index(x, y, z) {
    return x + z * CHUNK_SIZE + y * SLICE;
  }

  getBlock(x, y, z) {
    if (x < 0 || x >= CHUNK_SIZE || z < 0 || z >= CHUNK_SIZE || y < 0 || y >= CHUNK_HEIGHT) return 0;
    return this.blocks[x + z * CHUNK_SIZE + y * SLICE];
  }

  setBlock(x, y, z, type) {
    if (x < 0 || x >= CHUNK_SIZE || z < 0 || z >= CHUNK_SIZE || y < 0 || y >= CHUNK_HEIGHT) return false;
    this.blocks[x + z * CHUNK_SIZE + y * SLICE] = type;
    if (type) {
      this.empty = false;
      if (y < this.yMin) this.yMin = y;
      if (y > this.yMax) this.yMax = y;
    }
    return true;
  }

  /**
   * 生成网格
   * @param {(wx:number,wy:number,wz:number)=>number} getBlock 世界级取方块
   */
  buildMesh(getBlock, material, waterMaterial) {
    if (this.mesh) {
      this.mesh.geometry.dispose();
      this.mesh.parent && this.mesh.parent.remove(this.mesh);
      this.mesh = null;
    }
    if (this.waterMesh) {
      this.waterMesh.geometry.dispose();
      this.waterMesh.parent && this.waterMesh.parent.remove(this.waterMesh);
      this.waterMesh = null;
    }
    if (this.empty) return;

    const positions = [];
    const normals = [];
    const uvs = [];
    const indices = [];       // 每个面 4 顶点 -> 2 三角形，必须显式给索引
    const wPositions = [];
    const wNormals = [];
    const wUvs = [];
    const wIndices = [];

    const wx0 = this.cx * CHUNK_SIZE;
    const wz0 = this.cz * CHUNK_SIZE;
    const waterId = BlockType.WATER;
    const meta = BLOCK_META;
    const uvTable = atlas.offsets;
    const blocks = this.blocks;

    const yStart = Math.max(0, this.yMin);
    const yEnd = Math.min(CHUNK_HEIGHT - 1, this.yMax);

    // 每个四边形压入 2 个三角形索引（非索引几何会被 Three.js 按 3 顶点硬切，导致跨面拉伸）
    const quadIndices = (idx, base) => {
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };

    // 判断面是否需要绘制
    const opaqueAt = (wx, wy, wz) => {
      if (wy < 0 || wy >= CHUNK_HEIGHT) return false;
      const t = getBlock(wx, wy, wz);
      if (!t) return false;
      const m = meta[t];
      return !!m && m.r === 'cube' && t !== waterId;
    };

    for (let y = yStart; y <= yEnd; y++) {
      for (let z = 0; z < CHUNK_SIZE; z++) {
        for (let x = 0; x < CHUNK_SIZE; x++) {
          const t = blocks[x + z * CHUNK_SIZE + y * SLICE];
          if (!t) continue;
          const m = meta[t];
          if (!m) continue;
          const wx = wx0 + x;
          const wz = wz0 + z;

          if (t === waterId) {
            // 水面：仅绘制与空气/非水相邻的面
            const addWaterFace = (nx, ny, nz, corners) => {
              const nt = getBlock(wx + nx, y + ny, wz + nz);
              if (nt === waterId) return;
              if (opaqueAt(wx + nx, y + ny, wz + nz)) return;
              const uv = uvTable[m.s];
              const wBase = wPositions.length / 3;
              for (let k = 0; k < 4; k++) {
                const c = corners[k];
                wPositions.push(wx + c[0], y + c[1], wz + c[2]);
                wNormals.push(nx, ny, nz);
              }
              quadIndices(wIndices, wBase);
              const fuv = [[0, 0], [1, 0], [1, 1], [0, 1]];
              for (let k = 0; k < 4; k++) {
                wUvs.push(uv.u0 + fuv[k][0] * (uv.u1 - uv.u0), uv.v0 + fuv[k][1] * (uv.v1 - uv.v0));
              }
            };
            addWaterFace(0, 1, 0, [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]]);
            addWaterFace(0, -1, 0, [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]]);
            addWaterFace(1, 0, 0, [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]]);
            addWaterFace(-1, 0, 0, [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]]);
            addWaterFace(0, 0, 1, [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]);
            addWaterFace(0, 0, -1, [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]]);
            continue;
          }

          if (m.r === 'cross') {
            const uv = uvTable[m.s];
            const x0 = wx + 0.08, x1 = wx + 0.92, z0 = wz + 0.08, z1 = wz + 0.92;
            const addCrossQuad = (p0, p1, p2, p3, n) => {
              const quad = [p0, p1, p2, p3];
              const base = positions.length / 3;
              for (let k = 0; k < 4; k++) {
                positions.push(quad[k][0], quad[k][1], quad[k][2]);
                normals.push(n[0], n[1], n[2]);
              }
              quadIndices(indices, base);
              const fuv = [[0, 0], [1, 0], [1, 1], [0, 1]];
              for (let k = 0; k < 4; k++) {
                uvs.push(uv.u0 + fuv[k][0] * (uv.u1 - uv.u0), uv.v0 + fuv[k][1] * (uv.v1 - uv.v0));
              }
            };
            addCrossQuad([x0, y, z0], [x1, y, z1], [x1, y + 1, z1], [x0, y + 1, z0], [0.707, 0, -0.707]);
            addCrossQuad([x1, y, z1], [x0, y, z0], [x0, y + 1, z0], [x1, y + 1, z1], [-0.707, 0, 0.707]);
            addCrossQuad([x0, y, z1], [x1, y, z0], [x1, y + 1, z0], [x0, y + 1, z1], [0.707, 0, 0.707]);
            addCrossQuad([x1, y, z0], [x0, y, z1], [x0, y + 1, z1], [x1, y + 1, z0], [-0.707, 0, -0.707]);
            continue;
          }

          if (m.r === 'flat') {
            const uv = uvTable[m.s];
            const h = 0.07;
            const flatBase = positions.length / 3;
            positions.push(wx, y + h, wz + 1, wx + 1, y + h, wz + 1, wx + 1, y + h, wz, wx, y + h, wz);
            for (let k = 0; k < 4; k++) normals.push(0, 1, 0);
            quadIndices(indices, flatBase);
            const fuv = [[0, 0], [1, 0], [1, 1], [0, 1]];
            for (let k = 0; k < 4; k++) {
              uvs.push(uv.u0 + fuv[k][0] * (uv.u1 - uv.u0), uv.v0 + fuv[k][1] * (uv.v1 - uv.v0));
            }
            continue;
          }

          // 立方体六面
          const faceDefs = [
            // [normal, corners, 纹理槽]
            [1, 0, 0, [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]], m.s],
            [-1, 0, 0, [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]], m.s],
            [0, 1, 0, [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]], m.t],
            [0, -1, 0, [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], m.b],
            [0, 0, 1, [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], m.s],
            [0, 0, -1, [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]], m.s],
          ];
          for (let f = 0; f < 6; f++) {
            const def = faceDefs[f];
            const nx = def[0], ny = def[1], nz = def[2];
            if (opaqueAt(wx + nx, y + ny, wz + nz)) continue;
            const uv = uvTable[def[4]];
            const corners = def[3];
            const base = positions.length / 3;
            for (let k = 0; k < 4; k++) {
              positions.push(wx + corners[k][0], y + corners[k][1], wz + corners[k][2]);
              normals.push(nx, ny, nz);
            }
            quadIndices(indices, base);
            const fuv = [[0, 0], [1, 0], [1, 1], [0, 1]];
            for (let k = 0; k < 4; k++) {
              uvs.push(uv.u0 + fuv[k][0] * (uv.u1 - uv.u0), uv.v0 + fuv[k][1] * (uv.v1 - uv.v0));
            }
          }
        }
      }
    }

    if (positions.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setAttribute('color', shadeColors(normals, 1));
      geo.setIndex(new THREE.BufferAttribute(new Uint32Array(indices), 1));
      geo.computeBoundingSphere();
      this.mesh = new THREE.Mesh(geo, material);
      this.mesh.frustumCulled = true;
    }

    if (wPositions.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(wPositions, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(wNormals, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(wUvs, 2));
      geo.setAttribute('color', shadeColors(wNormals, 0.94));
      geo.setIndex(new THREE.BufferAttribute(new Uint32Array(wIndices), 1));
      geo.computeBoundingSphere();
      this.waterMesh = new THREE.Mesh(geo, waterMaterial);
      this.waterMesh.renderOrder = 2;
    }
  }

  dispose() {
    if (this.mesh) {
      this.mesh.geometry.dispose();
      this.mesh.parent && this.mesh.parent.remove(this.mesh);
      this.mesh = null;
    }
    if (this.waterMesh) {
      this.waterMesh.geometry.dispose();
      this.waterMesh.parent && this.waterMesh.parent.remove(this.waterMesh);
      this.waterMesh = null;
    }
  }
}

/* ---------------- 世界 ---------------- */
export class World {
  constructor(scene) {
    this.scene = scene;
    this.chunks = new Map();
    this.inflight = new Set();
    this.dirty = new Set();
    this.renderDistance = RENDER_DISTANCE;
    this.material = null;
    this.waterMaterial = null;
    this.manifest = null;
    this.spawn = { x: 0.5, y: 66, z: 0.5, yaw: 0, pitch: 0 };
    this.available = new Set();
    this.baseUrl = 'assets/world/';
    this.loadedCount = 0;
    this.wantCount = 0;
  }

  chunkKey(cx, cz) {
    return cx + ',' + cz;
  }

  async init(manifestUrl = 'assets/world/manifest.json', atlasUrl = 'assets/blocks/blocks.json') {
    const [blocksJson, manifest] = await Promise.all([
      fetch(atlasUrl).then((r) => r.json()),
      fetch(manifestUrl).then((r) => r.json()),
    ]);
    this.blocksJson = blocksJson;
    this.manifest = manifest;
    this.baseUrl = manifestUrl.replace(/[^/]*$/, '');
    this.spawn = manifest.spawn;
    this.available = new Set(manifest.chunks.map((c) => c[0] + ',' + c[1]));

    atlas.cols = blocksJson.cols;
    atlas.rows = blocksJson.rows;
    atlas.tile = blocksJson.tile;
    atlas.offsets = buildUVTable(atlas.cols, atlas.rows, atlas.tile);

    // palette：存档方块 id -> 名称/贴图
    const palette = manifest.palette;
    for (let id = 0; id < palette.length; id++) {
      const name = palette[id];
      BlockNames[id] = prettyName(name);
      const info = blocksJson.blocks[name];
      if (!info || id === 0) {
        BLOCK_META[id] = { t: 0, s: 0, b: 0, r: 'cube', solid: false };
        continue;
      }
      BLOCK_META[id] = {
        t: info.t, s: info.s, b: info.b, r: info.r,
        solid: info.r === 'cube' && name !== 'minecraft:water',
      };
      if (name === 'minecraft:water') BlockType.WATER = id;
      if (name === 'minecraft:grass_block') BlockType.GRASS = id;
      if (name === 'minecraft:dirt') BlockType.DIRT = id;
      if (name === 'minecraft:stone') BlockType.STONE = id;
      if (name === 'minecraft:sand') BlockType.SAND = id;
    }
    BlockType.AIR = 0;

    // 图集贴图
    const img = await loadImage('assets/blocks/atlas.png');
    this.atlasImage = img;
    const tex = new THREE.Texture(img);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = 4;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;

    this.material = new THREE.MeshBasicMaterial({
      map: tex, alphaTest: 0.5, vertexColors: true, fog: true,
    });
    this.waterMaterial = new THREE.MeshBasicMaterial({
      map: tex,
      vertexColors: true,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: true,
    });

    // 采样每张贴图的平均色，用于 UI 预览
    this.colorCanvas = document.createElement('canvas');
    this.colorCanvas.width = img.width;
    this.colorCanvas.height = img.height;
    this.colorCanvas.getContext('2d').drawImage(img, 0, 0);
    bindAtlasForColor(img, this.colorCanvas);

    return manifest;
  }

  /* ---------- 存档读取 ---------- */
  async _fetchChunkData(cx, cz) {
    if (!this.available.has(this.chunkKey(cx, cz))) return null;
    const res = await fetch(`${this.baseUrl}c.${cx}.${cz}.bin`);
    if (!res.ok) return null;
    return await res.arrayBuffer();
  }

  _decodeInto(chunk, buffer) {
    const u8 = new Uint8Array(buffer);
    if (u8[0] !== 0x56 || u8[1] !== 0x58) return;
    const baseY = u8[3];
    const height = u8[4];
    let o = 5;
    const blocks = chunk.blocks;
    let yMin = CHUNK_HEIGHT;
    let yMax = 0;
    for (let z = 0; z < CHUNK_SIZE; z++) {
      for (let x = 0; x < CHUNK_SIZE; x++) {
        const runs = u8[o++];
        let y = baseY;
        const col = x + z * CHUNK_SIZE;
        for (let r = 0; r < runs; r++) {
          const t = u8[o++];
          const len = u8[o++];
          if (t) {
            const end = Math.min(y + len, CHUNK_HEIGHT);
            for (let yy = y; yy < end; yy++) blocks[col + yy * SLICE] = t;
            if (y < yMin) yMin = y;
            if (end - 1 > yMax) yMax = end - 1;
            chunk.empty = false;
          }
          y += len;
        }
      }
    }
    if (!chunk.empty) {
      chunk.yMin = yMin;
      chunk.yMax = Math.max(yMax, yMin + 1);
    }
  }

  async loadChunk(cx, cz) {
    const key = this.chunkKey(cx, cz);
    if (this.chunks.has(key) || this.inflight.has(key)) return null;
    this.inflight.add(key);
    try {
      const buf = await this._fetchChunkData(cx, cz);
      if (this.chunks.has(key)) return null;
      const chunk = new Chunk(cx, cz);
      if (buf) this._decodeInto(chunk, buf);
      // 先入表再建网格：buildMesh 需要能读到自身方块做面剔除
      this.chunks.set(key, chunk);
      this._buildChunk(chunk);
      this.loadedCount++;
      return chunk;
    } catch (e) {
      console.warn('chunk load failed', cx, cz, e);
      return null;
    } finally {
      this.inflight.delete(key);
    }
  }

  _buildChunk(chunk) {
    chunk.buildMesh(
      (wx, wy, wz) => this.getBlock(wx, wy, wz),
      this.material,
      this.waterMaterial,
    );
    if (chunk.mesh) this.scene.add(chunk.mesh);
    if (chunk.waterMesh) this.scene.add(chunk.waterMesh);
  }

  /** 预加载指定范围（用于出生点） */
  async prepareArea(cx, cz, radius, onProgress) {
    const list = [];
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        if (dx * dx + dz * dz > radius * radius + radius) continue;
        list.push([dx * dx + dz * dz, cx + dx, cz + dz]);
      }
    }
    list.sort((a, b) => a[0] - b[0]);
    const batch = 8;
    for (let i = 0; i < list.length; i += batch) {
      await Promise.all(list.slice(i, i + batch).map((c) => this.loadChunk(c[1], c[2])));
      if (onProgress) onProgress(Math.min(1, (i + batch) / list.length));
    }
  }

  /* ---------- 方块访问 ---------- */
  getBlock(wx, wy, wz) {
    if (wy < 0 || wy >= CHUNK_HEIGHT) return 0;
    const cx = Math.floor(wx / CHUNK_SIZE);
    const cz = Math.floor(wz / CHUNK_SIZE);
    const chunk = this.chunks.get(this.chunkKey(cx, cz));
    if (!chunk) return 0;
    const lx = wx - cx * CHUNK_SIZE;
    const lz = wz - cz * CHUNK_SIZE;
    return chunk.blocks[lx + lz * CHUNK_SIZE + wy * SLICE];
  }

  setBlock(wx, wy, wz, type) {
    if (wy < 0 || wy >= CHUNK_HEIGHT) return false;
    const cx = Math.floor(wx / CHUNK_SIZE);
    const cz = Math.floor(wz / CHUNK_SIZE);
    const key = this.chunkKey(cx, cz);
    const chunk = this.chunks.get(key);
    if (!chunk) return false;
    const lx = wx - cx * CHUNK_SIZE;
    const lz = wz - cz * CHUNK_SIZE;
    if (!chunk.setBlock(lx, wy, lz, type)) return false;
    this.dirty.add(key);
    if (lx === 0) this.dirty.add(this.chunkKey(cx - 1, cz));
    if (lx === CHUNK_SIZE - 1) this.dirty.add(this.chunkKey(cx + 1, cz));
    if (lz === 0) this.dirty.add(this.chunkKey(cx, cz - 1));
    if (lz === CHUNK_SIZE - 1) this.dirty.add(this.chunkKey(cx, cz + 1));
    return true;
  }

  getSurfaceHeight(wx, wz) {
    const cx = Math.floor(wx / CHUNK_SIZE);
    const cz = Math.floor(wz / CHUNK_SIZE);
    const chunk = this.chunks.get(this.chunkKey(cx, cz));
    if (!chunk) return SEA_LEVEL;
    const lx = wx - cx * CHUNK_SIZE;
    const lz = wz - cz * CHUNK_SIZE;
    for (let y = CHUNK_HEIGHT - 1; y >= 0; y--) {
      const t = chunk.blocks[lx + lz * CHUNK_SIZE + y * SLICE];
      if (t && isSolid(t)) return y + 1;
    }
    return 0;
  }

  /* ---------- 每帧更新 ---------- */
  update(playerX, playerZ) {
    const rd = this.renderDistance;
    const ccx = Math.floor(playerX / CHUNK_SIZE);
    const ccz = Math.floor(playerZ / CHUNK_SIZE);

    // 卸载远处区块
    for (const [key, chunk] of this.chunks) {
      if (Math.abs(chunk.cx - ccx) > rd + 1 || Math.abs(chunk.cz - ccz) > rd + 1) {
        chunk.dispose();
        this.chunks.delete(key);
        this.dirty.delete(key);
      }
    }
    this.loadedCount = this.chunks.size;

    // 重建被修改的区块
    let rebuildBudget = 2;
    for (const key of Array.from(this.dirty)) {
      if (rebuildBudget <= 0) break;
      const chunk = this.chunks.get(key);
      this.dirty.delete(key);
      if (chunk) {
        this._buildChunk(chunk);
        rebuildBudget--;
      }
    }

    // 排队加载缺失区块
    const MAX_INFLIGHT = 6;
    if (this.inflight.size >= MAX_INFLIGHT) return;
    const pending = [];
    for (let dx = -rd; dx <= rd; dx++) {
      for (let dz = -rd; dz <= rd; dz++) {
        if (dx * dx + dz * dz > rd * rd + rd) continue;
        const cx = ccx + dx;
        const cz = ccz + dz;
        const key = this.chunkKey(cx, cz);
        if (this.chunks.has(key) || this.inflight.has(key)) continue;
        pending.push([dx * dx + dz * dz, cx, cz]);
      }
    }
    pending.sort((a, b) => a[0] - b[0]);
    const budget = Math.min(3, MAX_INFLIGHT - this.inflight.size, pending.length);
    for (let i = 0; i < budget; i++) {
      this.loadChunk(pending[i][1], pending[i][2]);
    }
  }
}

/* ---------------- 工具 ---------------- */
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

const NAME_ZH = {
  'minecraft:stone': '石头',
  'minecraft:bedrock': '基岩',
  'minecraft:deepslate': '深板岩',
  'minecraft:dirt': '泥土',
  'minecraft:coarse_dirt': '砂土',
  'minecraft:grass_block': '草方块',
  'minecraft:podzol': '灰化土',
  'minecraft:dirt_path': '土径',
  'minecraft:sand': '沙子',
  'minecraft:water': '水',
  'minecraft:moss_block': '苔藓块',
  'minecraft:mossy_cobblestone': '苔石',
  'minecraft:tuff': '凝灰岩',
  'minecraft:calcite': '方解石',
  'minecraft:white_terracotta': '白陶瓦',
  'minecraft:smooth_quartz': '平滑石英',
  'minecraft:smooth_stone': '平滑石头',
  'minecraft:smooth_stone_slab': '平滑石台阶',
  'minecraft:stone_bricks': '石砖',
  'minecraft:stone_brick_slab': '石砖台阶',
  'minecraft:stone_brick_wall': '石砖墙',
  'minecraft:chiseled_stone_bricks': '錾制石砖',
  'minecraft:polished_deepslate': '磨制深板岩',
  'minecraft:deepslate_bricks': '深板岩砖',
  'minecraft:dark_oak_planks': '深色橡木木板',
  'minecraft:dark_oak_log': '深色橡木原木',
  'minecraft:spruce_log': '云杉原木',
  'minecraft:cherry_log': '樱花原木',
  'minecraft:oak_leaves': '橡树叶',
  'minecraft:spruce_leaves': '云杉叶',
  'minecraft:dark_oak_leaves': '深色橡树叶',
  'minecraft:cherry_leaves': '樱花树叶',
  'minecraft:azalea_leaves': '杜鹃叶',
  'minecraft:flowering_azalea_leaves': '盛开的杜鹃叶',
  'minecraft:short_grass': '矮草',
  'minecraft:fern': '蕨',
  'minecraft:bamboo': '竹子',
  'minecraft:poppy': '虞美人',
  'minecraft:oxeye_daisy': '雏菊',
  'minecraft:cornflower': '矢车菊',
  'minecraft:azure_bluet': '蓝花美耳草',
  'minecraft:allium': '绒球葱',
  'minecraft:lily_of_the_valley': '铃兰',
  'minecraft:lily_pad': '睡莲',
  'minecraft:red_carpet': '红地毯',
  'minecraft:moss_carpet': '苔藓地毯',
  'minecraft:flower_pot': '花盆',
  'minecraft:shroomlight': '菌光体',
  'minecraft:gold_block': '金块',
  'ultramarine:cyan_floor_tile': '青砖地',
  'ultramarine:dark_cyan_floor_tile': '深青砖地',
  'ultramarine:cyan_bricks': '青砖',
  'ultramarine:gray_roof_tiles': '灰瓦',
  'ultramarine:black_roof_ridge_upper': '黑瓦脊',
  'ultramarine:black_roof_ridge_lower': '黑瓦檐',
  'ultramarine:song_wooden_window': '宋式木窗',
  'ultramarine:glazed_tile_grid_window': '琉璃格窗',
  'ultramarine:carved_wooden_railing': '雕花栏杆',
  'ultramarine:square_palace_lantern': '方形宫灯',
  'ultramarine:octagonal_palace_lantern': '八角宫灯',
  'ultramarine:wooden_stool': '木凳',
  'ultramarine:small_table': '小几',
  'ultramarine:blue_and_white_porcelain_vase': '青花瓷瓶',
  'ultramarine:painted_screen': '彩绘屏风',
};

function prettyName(name) {
  return NAME_ZH[name] || name.replace(/^.*:/, '').replace(/_/g, ' ');
}

/** 方块平均色（用于 UI 小色块） */
export function getBlockColor(type) {
  const m = BLOCK_META[type];
  if (!m || !atlas.offsets) return '#666';
  // 结果缓存
  const cache = getBlockColor.cache || (getBlockColor.cache = {});
  if (cache[type]) return cache[type];
  const uv = atlas.offsets[m.s];
  const w = atlasImageRef ? atlasImageRef.width : 0;
  const h = atlasImageRef ? atlasImageRef.height : 0;
  let color = '#8a8a8a';
  if (w) {
    const ctx = atlasCanvasRef;
    const x0 = Math.floor(uv.u0 * w);
    const y0 = Math.floor((1 - uv.v1) * h);
    const tw = Math.max(1, Math.floor((uv.u1 - uv.u0) * w));
    const th = Math.max(1, Math.floor((uv.v1 - uv.v0) * h));
    const data = ctx.getImageData(x0, y0, tw, th).data;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 40) continue;
      r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
    }
    if (n) color = `rgb(${(r / n) | 0},${(g / n) | 0},${(b / n) | 0})`;
  }
  cache[type] = color;
  return color;
}

let atlasImageRef = null;
let atlasCanvasRef = null;

export function bindAtlasForColor(img, canvas) {
  atlasImageRef = img;
  atlasCanvasRef = canvas.getContext('2d');
}

/* ---------------- 设备适配 ---------------- */
export function isMobileDevice() {
  if (typeof window === 'undefined') return false;
  const touch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  const small = Math.min(window.innerWidth, window.innerHeight) <= 820;
  const ua = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(navigator.userAgent);
  return (touch && small) || ua;
}

export function getRenderDistance() {
  return isMobileDevice() ? MOBILE_RENDER_DISTANCE : RENDER_DISTANCE;
}
