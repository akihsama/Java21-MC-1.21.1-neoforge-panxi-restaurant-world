# 泮溪酒家 · 内湖园林（Minecraft 存档 1:1 体素漫游）

## 项目概览
把一份 **Minecraft Java 1.21.1 存档**（中式园林作品「泮溪酒家 · 内湖园林」，含 Ultramarine 群青模组方块）
完整还原为可在浏览器中第一人称漫游的 3D 体素场景。

- **不生成地形**：世界完全来自存档，构建期用 Python 离线转换为自有二进制格式，运行时按区块流式加载。
- **不精简方块**：存档中出现的 68 种方块全部 1:1 保留，贴图来自 Minecraft 原版 `client.jar` + Ultramarine 模组 jar 的**真实贴图**。
- 技术栈：原生 HTML + CSS + ES Module JavaScript，Three.js r160（CDN importmap），**无构建步骤**。

## 目录结构
```
index.html                 # 入口：importmap、HUD、开始画面、桌面/移动端 UI
styles/main.css            # 界面样式（HUD、开始画面、触控 UI、响应式）
js/voxel.js                # 引擎核心：方块表、图集/UV、Chunk 网格生成、World 流式加载
js/game.js                 # 游戏逻辑：Player、TouchController、物理/碰撞、射线、游戏循环
assets/world/manifest.json # 世界清单：palette、chunks 列表、spawn、baseY、height
assets/world/c.<cx>.<cz>.bin # 2705 个区块数据（RLE 列压缩，合计约 11MB）
assets/blocks/atlas.png    # 方块贴图图集 256×80（16 列 × 5 行 × 16px）
assets/blocks/blocks.json  # 方块渲染描述：贴图槽位 t/s/b + 渲染类型 r
tools/                     # 离线工具链（仅在重新转换存档时使用）
  mc_export.py             # 存档 → assets/world（NBT/Anvil 解析 + 1:1 导出）
  fetch_resources.py       # 分块并发下载 jar（沙箱单连接限速，需 Range）
  extract_block_textures.py# blockstate → model → texture 解析，抽取真实贴图
  build_atlas.py           # 合成 atlas.png + blocks.json
```

## 构建 / 运行
- 无 build。`.coze` 用 Python 静态服务器在 `$DEPLOY_RUN_PORT` 提供当前目录。
- 本地预览：主仓常驻 `5000`；worktree 由用户启动预览（`.preview` 存在才可探活）。

## 数据格式（assets/world/*.bin）
```
magic 'V','X' | uint8 version | uint8 baseY | uint8 height
然后 256 列（z 外层、x 内层，每列 16×16 的竖直柱）：
  uint8 runCount
  重复 runCount 次： uint8 typeId | uint8 len   （自下而上连续同类型方块数，总和 = height）
```
- `typeId` 是 `manifest.palette` 的下标；`0` 恒为 `minecraft:air`。
- 未出现在 `manifest.chunks` 中的坐标没有文件 → 视为空区块，请求 404 时静默跳过。

## 引擎核心（js/voxel.js）
- 常量：`CHUNK_SIZE=16`、`CHUNK_HEIGHT=112`、`BASE_Y=40`（存档 Y 范围 40..111）、`SEA_LEVEL=61`
- 渲染距离：`RENDER_DISTANCE=5`（桌面）、`MOBILE_RENDER_DISTANCE=4`（移动端）
- 运行时方块表：`BlockType`（AIR/WATER/GRASS/DIRT/STONE/SAND 由 palette 回填）、`BlockNames`（中文名）、`BLOCK_META[id] = {t,s,b,r,solid}`
- `Chunk.buildMesh(getBlock, material, waterMaterial)`：
  - `r === 'cube'`：六面剔除（仅暴露面入网格，顶点色按法线做 MC 风格明暗：顶 1.0 / 底 0.55 / ±Z 0.82 / ±X 0.68）
  - `r === 'cross'`：植物类，4 个双面交叉面片（0.08~0.92）
  - `r === 'flat'`：地毯/睡莲类，单张朝上面片
  - 水单独用半透明材质（`opacity 0.88`、`depthWrite false`），仅生成边界面
- `World.init(manifestUrl, blocksJsonUrl)`：拉清单 + 方块描述 → 填方块表 → 加载图集（`NearestFilter` / `NearestMipmapLinearFilter`，UV 半像素内缩防渗色）
- `World.loadChunk(cx, cz)`：**必须先 `chunks.set(key, chunk)` 再 `_buildChunk(chunk)`**，否则 `buildMesh` 内部的 `getBlock` 读不到自身区块，面剔除失效（每区块 5 万三角面）。
- `World.update(px, pz)`：卸载远处区块 → 重建 `dirty`（每帧 2 个）→ 按距离排序补齐缺失区块（`MAX_INFLIGHT=6`，每帧最多 3 个 fetch）
- `World.prepareArea(cx, cz, radius, onProgress)`：出生点批量预载
- 读写方块：`getBlock / setBlock / getSurfaceHeight`

## 游戏（js/game.js）
- `Player`：WASD + 鼠标 PointerLock、AABB 碰撞、重力、DDA 射线拾取；碰撞用 `!isSolid(type)` 跳过（植物/薄片/水不阻挡）
- `TouchController`：左下虚拟摇杆移动、右侧拖动转视角、「跳 / 放 / 拆」按钮、底部物品栏
- 出生点从 `manifest.spawn` 读取：内湖木桥南端 `(0.5, 66.05, 78.5)`，面朝正北远眺湖心亭
- 未开始时预览相机位于桥南上方，环绕看全景；`animate()` 中仍调用 `world.update()` 让背景继续填充
- `window.__game` 暴露调试句柄

## 操作
| 桌面端 | 功能 | 移动端 | 功能 |
|---|---|---|---|
| W/A/S/D | 移动 | 左下摇杆 | 移动 |
| 鼠标 | 转视角 | 右侧滑动 | 转视角 |
| 空格 | 跳跃 | 「跳」 | 跳跃 |
| 左键 | 放置方块 | 「放」 | 放置 |
| 右键 | 破坏方块 | 「拆」 | 破坏 |
| 1-6 / 滚轮 | 切换方块 | 物品栏 | 切换方块 |
| ESC | 暂停 | — | — |

## 性能要点
1. 面剔除 + 每区块单网格（单次 draw call）；空区块直接跳过
2. 列式 RLE 二进制 + 每帧预算加载，避免主线程长任务
3. `MeshBasicMaterial + vertexColors`：不跑光照计算，暗色贴图（深橡木/黑瓦）也不会发闷
4. 移动端：渲染距离 4、`maxDPR 1.2`、`powerPreference: 'low-power'`、跳过 PointerLock
5. 雾效距离 = `renderDistance * 16 + 4`，掩盖区块加载边界

## 重新转换存档（仅在换存档/换模组时）
```bash
# 1) 解压存档到临时目录，指向 region 所在文件夹
python3 tools/mc_export.py <save_dir> <out_dir>      # → manifest.json + c.x.z.bin
# 2) 下载原版与模组 jar（沙箱需分块下载）
python3 tools/fetch_resources.py <url> .mcres/client.jar 8
# 3) 抽取真实贴图 & 合成图集（jar 与中间产物都放 .mcres/，已 gitignore）
python3 tools/extract_block_textures.py
python3 tools/build_atlas.py
```
- 出生点固定写在 `tools/mc_export.py` 的 `SPAWN` 常量（重跑导出不会被重置）。
- 方块渲染类型 `r` 由 `build_atlas.py` 按模型几何自动判定：整块 → `cube`，交叉面片 → `cross`，薄片 → `flat`。

## 代码风格
- ES Module，无分号依赖的风格统一为「带分号」，2 空格缩进，中文注释
- 不引入打包器；新增依赖只能用 CDN + importmap
- 修改 `voxel.js` 的区块/网格逻辑后，务必用浏览器实测三角面数（`renderer.info.render.triangles`）确认面剔除仍生效
