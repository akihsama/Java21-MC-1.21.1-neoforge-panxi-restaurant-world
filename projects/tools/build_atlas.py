"""Compose atlas.png + blocks.json from extracted MC/mod textures (real assets)."""
import json, os, zipfile, io
import numpy as np
from PIL import Image

WORK = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(WORK)
RES = os.path.join(PROJ, '.mcres')   # 下载的 jar 与中间产物
OUT = os.path.join(PROJ, 'assets', 'blocks')
os.makedirs(OUT, exist_ok=True)

CLIENT = os.path.join(RES, 'client.jar')
MOD = os.path.join(RES, 'ultramarine.jar')
jars = {'minecraft': zipfile.ZipFile(CLIENT), 'ultramarine': zipfile.ZipFile(MOD)}

def read_rgba(ref):
    ns, path = ref.split(':', 1)
    z = jars.get(ns, jars['minecraft'])
    im = Image.open(io.BytesIO(z.read(f'assets/{ns}/{path}'))).convert('RGBA')
    # animated textures: frames stacked vertically, take first frame
    if im.height > im.width:
        im = im.crop((0, 0, im.width, im.width))
    return im

# 需要额外着色的灰度贴图（MC 运行时按群系染色）
TINT = {
    'minecraft:textures/block/grass_block_top.png': (0x91, 0xBD, 0x59),
    'minecraft:textures/block/grass_block_side_overlay.png': (0x91, 0xBD, 0x59),
    'minecraft:textures/block/short_grass.png': (0x91, 0xBD, 0x59),
    'minecraft:textures/block/fern.png': (0x91, 0xBD, 0x59),
    'minecraft:textures/block/oak_leaves.png': (0x59, 0xAE, 0x30),
    'minecraft:textures/block/dark_oak_leaves.png': (0x48, 0xB5, 0x18),
    'minecraft:textures/block/spruce_leaves.png': (0x61, 0x99, 0x61),
    'minecraft:textures/block/lily_pad.png': (0x4C, 0x9E, 0x3D),
    'minecraft:textures/block/water_still.png': None,  # 单独处理
}

CROSS = {
    'minecraft:short_grass', 'minecraft:fern', 'minecraft:poppy', 'minecraft:oxeye_daisy',
    'minecraft:lily_of_the_valley', 'minecraft:cornflower', 'minecraft:azure_bluet',
    'minecraft:allium', 'minecraft:azalea', 'minecraft:flowering_azalea', 'minecraft:bamboo',
    'ultramarine:carved_wooden_railing', 'ultramarine:square_palace_lantern',
    'ultramarine:octagonal_palace_lantern', 'ultramarine:wooden_stool', 'ultramarine:small_table',
    'ultramarine:blue_and_white_porcelain_vase', 'ultramarine:painted_screen',
    'minecraft:flower_pot',
}
FLAT = {'minecraft:lily_pad', 'minecraft:red_carpet', 'minecraft:moss_carpet'}

def render_kind(name):
    if name in FLAT:
        return 'flat'
    if name in CROSS:
        return 'cross'
    return 'cube'

def tint_image(im, rgb):
    a = np.array(im).astype(np.float32)
    if rgb is not None:
        r, g, b = rgb
        m = a[:, :, :3].mean(axis=2, keepdims=True) / 255.0
        a[:, :, 0] = m[:, :, 0] * r
        a[:, :, 1] = m[:, :, 0] * g
        a[:, :, 2] = m[:, :, 0] * b
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8), 'RGBA')

def main():
    raw = json.load(open(os.path.join(RES, 'blocktex_raw.json')))['blocks']
    names = sorted(raw.keys())
    palette = ['air'] + names

    # 收集唯一贴图
    tex_slots = {}
    order = []
    def slot_for(ref):
        if ref not in tex_slots:
            tex_slots[ref] = len(order)
            order.append(ref)
        return tex_slots[ref]

    blocks = {}
    for name in names:
        f = raw[name]
        top = f.get('top') or f.get('side')
        side = f.get('side') or top
        bottom = f.get('bottom') or side
        # 灰度染色检测（未在 TINT 表内的灰度图，按侧面色处理）
        blocks[name] = {
            't': slot_for(top), 's': slot_for(side), 'b': slot_for(bottom),
            'r': render_kind(name),
        }

    COLS = 16
    TILE = 16
    ROWS = (len(order) + COLS - 1) // COLS
    atlas = Image.new('RGBA', (COLS * TILE, ROWS * TILE), (0, 0, 0, 0))
    for i, ref in enumerate(order):
        im = read_rgba(ref).resize((TILE, TILE), Image.NEAREST)
        if ref in TINT:
            t = TINT[ref]
            if ref.endswith('water_still.png'):
                t = (0x3F, 0x76, 0xE4)
            im = tint_image(im, t)
        else:
            arr = np.array(im)
            vis = arr[:, :, :3][arr[:, :, 3] > 10]
            if vis.size:
                spread = float(np.mean(np.abs(vis[:, 0].astype(int) - vis[:, 1])) +
                               np.mean(np.abs(vis[:, 1].astype(int) - vis[:, 2])))
                if spread < 6 and ref.split(':')[1].startswith('textures/block/') and \
                        any(k in ref for k in ('leaves', 'grass', 'fern', 'vine', 'lily')):
                    print('WARN grayscale not tinted:', ref, spread)
        x, y = (i % COLS) * TILE, (i // COLS) * TILE
        atlas.paste(im, (x, y))
    atlas.save(os.path.join(OUT, 'atlas.png'))

    data = {
        'tile': TILE, 'cols': COLS, 'rows': ROWS,
        'palette': palette,
        'blocks': blocks,
        'textures': order,
    }
    json.dump(data, open(os.path.join(OUT, 'blocks.json'), 'w'), separators=(',', ':'))
    print('atlas', atlas.size, 'textures', len(order), 'blocks', len(blocks))

if __name__ == '__main__':
    main()
