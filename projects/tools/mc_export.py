#!/usr/bin/env python3
"""Minecraft Java (Anvil) -> voxel world binary chunks.

Usage: python3 tools/mc_export.py <save_dir> <out_dir>
Outputs: <out_dir>/c.<cx>.<cz>.bin  + <out_dir>/manifest.json
Block ids follow assets/blocks/blocks.json "palette".
"""
import os, sys, json, struct, zlib, glob, time

BASE_Y = 40
HEIGHT = 72  # y 40..111
# 出生点：内湖木桥南端，面朝正北（-Z）远眺湖心亭
SPAWN = {'x': 0.5, 'y': 66.05, 'z': 78.5, 'yaw': 0.0, 'pitch': -0.06}


# ---------------- NBT ----------------
class Reader:
    __slots__ = ('d', 'i')

    def __init__(self, data):
        self.d = data
        self.i = 0

    def take(self, n):
        v = self.d[self.i:self.i + n]
        self.i += n
        return v

    def u8(self):
        v = self.d[self.i]
        self.i += 1
        return v

    def i16(self):
        v = struct.unpack_from('>h', self.d, self.i)[0]
        self.i += 2
        return v

    def i32(self):
        v = struct.unpack_from('>i', self.d, self.i)[0]
        self.i += 4
        return v

    def i64(self):
        v = struct.unpack_from('>q', self.d, self.i)[0]
        self.i += 8
        return v

    def f32(self):
        v = struct.unpack_from('>f', self.d, self.i)[0]
        self.i += 4
        return v

    def f64(self):
        v = struct.unpack_from('>d', self.d, self.i)[0]
        self.i += 8
        return v

    def string(self):
        n = self.i16()
        s = self.d[self.i:self.i + n].decode('utf-8', 'replace')
        self.i += n
        return s


def read_payload(r, tag):
    if tag == 1:
        return r.u8()
    if tag == 2:
        return r.i16()
    if tag == 3:
        return r.i32()
    if tag == 4:
        return r.i64()
    if tag == 5:
        return r.f32()
    if tag == 6:
        return r.f64()
    if tag == 7:
        n = r.i32()
        return r.take(n)
    if tag == 8:
        return r.string()
    if tag == 9:
        et = r.u8()
        n = r.i32()
        return [read_payload(r, et) for _ in range(n)]
    if tag == 10:
        out = {}
        while True:
            t = r.u8()
            if t == 0:
                return out
            name = r.string()
            out[name] = read_payload(r, t)
    if tag == 11:
        n = r.i32()
        return list(struct.unpack_from('>%di' % n, r.d, r.i)) if False else [struct.unpack_from('>i', r.d, r.i + 4 * k)[0] for k in range(n)]
    if tag == 12:
        n = r.i32()
        vals = [struct.unpack_from('>q', r.d, r.i + 8 * k)[0] for k in range(n)]
        r.i += 8 * n
        return vals
    raise ValueError('bad tag %d' % tag)


def parse_nbt(buf):
    r = Reader(buf)
    tag = r.u8()
    assert tag == 10
    r.string()
    return read_payload(r, 10)


# ---------------- Anvil ----------------
def iter_region(path):
    data = open(path, 'rb').read()
    header = data[:4096]
    for idx in range(1024):
        off = struct.unpack_from('>I', header, idx * 4)[0]
        if off == 0:
            continue
        sector = off >> 8
        count = off & 0xFF
        start = sector * 4096
        end = start + count * 4096
        if start >= len(data):
            continue
        raw = data[start:end]
        length = struct.unpack_from('>I', raw, 0)[0]
        comp = raw[4]
        payload = raw[5:4 + length]
        try:
            if comp == 2:
                dec = zlib.decompress(payload)
            elif comp == 1:
                dec = zlib.decompress(payload, 15 + 32)
            else:
                continue
        except Exception:
            continue
        yield idx, dec


def unpack_bits(longs, bits, count):
    mask = (1 << bits) - 1
    per = 64 // bits
    out = [0] * count
    o = 0
    for v in longs:
        u = v & 0xFFFFFFFFFFFFFFFF
        for k in range(per):
            if o >= count:
                return out
            out[o] = (u >> (k * bits)) & mask
            o += 1
    return out


def main():
    save_dir, out_dir = sys.argv[1], sys.argv[2]
    root = save_dir
    subs = [d for d in glob.glob(os.path.join(save_dir, '*')) if os.path.isdir(d)]
    if subs and not os.path.isdir(os.path.join(save_dir, 'region')):
        root = subs[0]
    blocks_json = json.load(open(os.path.join(os.path.dirname(os.path.dirname(
        os.path.abspath(__file__))), 'assets', 'blocks', 'blocks.json')))
    palette = blocks_json['palette']
    id_of = {n: i for i, n in enumerate(palette)}
    unknown = {}
    os.makedirs(out_dir, exist_ok=True)

    regions = sorted(glob.glob(os.path.join(root, 'region', '*.mca')))
    print('regions:', len(regions))
    chunks_out = []
    counts = {}
    t0 = time.time()
    for rp in regions:
        base = os.path.basename(rp)[2:-4]
        rx, rz = base.split('.')
        rx, rz = int(rx), int(rz)
        for idx, nbt in iter_region(rp):
            try:
                chunk = parse_nbt(nbt)
            except Exception as e:
                continue
            status = chunk.get('Status', '')
            if status != 'minecraft:full':
                continue
            cx = rx * 32 + (idx % 32)
            cz = rz * 32 + (idx // 32)
            ypos = chunk.get('yPos', 0)
            # 世界高度列：0..(secs)  每 section 16 高
            # 用 3D 数组列式存储：cols[col][y]
            columns = [[0] * HEIGHT for _ in range(256)]
            sections = chunk.get('sections') or []
            for sec in sections:
                sy = sec.get('Y', 0)
                base_y = sy * 16
                if base_y + 16 <= BASE_Y or base_y >= BASE_Y + HEIGHT:
                    continue
                bs = sec.get('block_states')
                if not bs:
                    continue
                sp = bs.get('palette') or []
                ids = []
                for p in sp:
                    name = p.get('Name', '')
                    bid = id_of.get(name)
                    if bid is None:
                        unknown[name] = unknown.get(name, 0) + 1
                        bid = 0
                    ids.append(bid)
                if not ids:
                    continue
                if len(ids) == 1:
                    data = None
                else:
                    data = bs.get('data') or []
                    bits = max(4, (len(ids) - 1).bit_length())
                    data = unpack_bits(data, bits, 4096)
                for ly in range(16):
                    wy = base_y + ly
                    if wy < BASE_Y or wy >= BASE_Y + HEIGHT:
                        continue
                    ci = wy - BASE_Y
                    for lz in range(16):
                        for lx in range(16):
                            bi = lx + lz * 16 + ly * 256
                            pid = ids[0] if data is None else ids[data[bi]]
                            if pid:
                                columns[lz * 16 + lx][ci] = pid
                                counts[palette[pid]] = counts.get(palette[pid], 0) + 1
            # 编码
            body = bytearray()
            nonempty = False
            for col in columns:
                runs = []
                y = 0
                while y < HEIGHT:
                    t = col[y]
                    j = y + 1
                    while j < HEIGHT and col[j] == t and j - y < 255:
                        j += 1
                    runs.append((t, j - y))
                    y = j
                if len(runs) > 255:
                    runs = runs[:255]
                body.append(len(runs))
                for t, ln in runs:
                    body.append(t)
                    body.append(ln)
                    if t:
                        nonempty = True
            if not nonempty:
                continue
            # 封底：最底层填充石头，避免玩家掉落虚空
            data = b'VX2' + bytes([BASE_Y, HEIGHT]) + bytes(body)
            with open(os.path.join(out_dir, 'c.%d.%d.bin' % (cx, cz)), 'wb') as f:
                f.write(data)
            chunks_out.append([cx, cz])
    print('chunks:', len(chunks_out), 'time %.1fs' % (time.time() - t0))
    if unknown:
        print('UNKNOWN blocks:', list(unknown.items())[:20])
    manifest = {
        'name': '泮溪酒家 · 内湖园林',
        'source': 'Minecraft Java 1.21.1 存档（原尺寸 1:1）',
        'chunkSize': 16,
        'baseY': BASE_Y,
        'height': HEIGHT,
        'palette': palette,
        'chunks': chunks_out,
        'spawn': SPAWN,
    }
    json.dump(manifest, open(os.path.join(out_dir, 'manifest.json'), 'w'), separators=(',', ':'))
    print('manifest written, palette', len(palette))


if __name__ == '__main__':
    main()
