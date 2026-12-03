"""Extract MC block face textures from client.jar + mod jar, build atlas + mapping JSON."""
import json, os, zipfile, io, sys
from PIL import Image

WORK = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(WORK)
RES = os.path.join(PROJ, '.mcres')   # 下载的 jar 与中间产物
CLIENT = os.path.join(RES, 'client.jar')
MOD = os.path.join(RES, 'ultramarine.jar')
OUT = os.path.join(PROJ, 'assets', 'blocks')
os.makedirs(OUT, exist_ok=True)

jars = {}
def jar_for(ns):
    """Return ZipFile that most likely holds assets/<ns>/."""
    for p in (MOD, CLIENT):
        z = jars.setdefault(p, zipfile.ZipFile(p))
        if any(n.startswith(f'assets/{ns}/') for n in z.namelist()[:5]) or \
           f'assets/{ns}/blockstates/' in '\n'.join(z.namelist()[:20000]):
            return z
    return jars[CLIENT]

def read_json(path):
    # path like 'minecraft:blockstates/dirt.json'
    ns, p = path.split(':', 1)
    for jarp in (MOD, CLIENT):
        z = jars.setdefault(jarp, zipfile.ZipFile(jarp))
        full = f'assets/{ns}/{p}'
        try:
            return json.loads(z.read(full).decode('utf-8'))
        except KeyError:
            continue
    return None

def png_exists(ns, p):
    for jarp in (MOD, CLIENT):
        z = jars.setdefault(jarp, zipfile.ZipFile(jarp))
        try:
            z.getinfo(f'assets/{ns}/{p}')
            return jarp
        except KeyError:
            continue
    return None

def read_png(ns, p):
    jarp = png_exists(ns, p)
    if not jarp:
        return None
    z = jars[jarp]
    return Image.open(io.BytesIO(z.read(f'assets/{ns}/{p}'))).convert('RGBA')

def split_id(ref):
    if ':' in ref:
        return ref.split(':', 1)
    return 'minecraft', ref

def resolve_texture_ref(ref):
    """ref like '#all' or 'minecraft:block/stone' -> actual texture path ('block/stone.png')"""
    if ref.startswith('#'):
        return None
    ns, p = split_id(ref)
    return ns, f'textures/{p}.png'

def get_blockstate(ns, name):
    return read_json(f'{ns}:blockstates/{name}.json')

def first_model_from_blockstate(bs):
    if not bs:
        return None
    if 'variants' in bs and bs['variants']:
        for k in sorted(bs['variants'].keys()):
            v = bs['variants'][k]
            if isinstance(v, list):
                v = v[0]
            if isinstance(v, dict) and 'model' in v:
                return v['model']
    if 'multipart' in bs:
        for part in bs['multipart']:
            ap = part.get('apply')
            if isinstance(ap, list):
                ap = ap[0]
            if isinstance(ap, dict) and 'model' in ap:
                return ap['model']
    return None

def load_model_tree(modelref):
    """Returns (textures dict, elements list) resolving parents."""
    chain = []
    cur = modelref
    seen = set()
    while cur and cur not in seen:
        seen.add(cur)
        ns, p = split_id(cur)
        m = read_json(f'{ns}:models/{p}.json')
        if not m:
            break
        chain.append(m)
        par = m.get('parent')
        if not par:
            break
        cur = par
    textures = {}
    for m in reversed(chain):
        textures.update(m.get('textures', {}))
    elements = None
    for m in chain:
        if 'elements' in m:
            elements = m['elements']
            break
    return textures, elements, modelref

FACE_KEYS = ('up', 'down', 'north', 'south', 'east', 'west')

def resolve_ref(textures, ref, depth=0):
    if ref is None or depth > 8:
        return None
    if isinstance(ref, str) and ref.startswith('#'):
        return textures.get(ref[1:])
    return ref

def face_textures_from_elements(elements, textures):
    """Aggregate faces by direction from the model elements."""
    res = {}
    for el in elements:
        faces = el.get('faces', {})
        for d in FACE_KEYS:
            if d in faces:
                ref = faces[d].get('texture')
                t = resolve_ref(textures, ref)
                if t:
                    res.setdefault(d, t)
    return res

def pick_default(textures):
    for k in ('all', 'side', 'top', 'texture', 'particle'):
        if k in textures:
            return textures[k]
    # first non-# resolve
    for k, v in textures.items():
        if isinstance(v, str) and not v.startswith('#'):
            return v
    return None

def block_face_textures(ns, name):
    """Return dict: top/side/bottom -> resolved texture path 'ns:textures/block/x.png'."""
    bs = get_blockstate(ns, name)
    modelref = first_model_from_blockstate(bs) if bs else None
    if not modelref:
        # fallback: guess texture by name
        for cand in (f'{ns}:block/{name}', f'minecraft:block/{name}', f'ultramarine:block/{name}'):
            tns, tp = split_id(cand)
            if png_exists(tns, f'textures/{tp}.png'):
                return {'top': (tns, f'textures/{tp}.png'), 'side': (tns, f'textures/{tp}.png'), 'bottom': (tns, f'textures/{tp}.png')}, None
        return None, None
    textures, elements, _ = load_model_tree(modelref)
    faces = {}
    if elements:
        faces = face_textures_from_elements(elements, textures)
    top = None; side = None; bottom = None
    for key in ('up', 'down', 'north', 'south', 'east', 'west'):
        t = resolve_ref(textures, faces.get(key)) if key in faces else None
        if not t:
            t = resolve_ref(textures, textures.get('top' if key == 'up' else ('bottom' if key == 'down' else 'side')))
        if not t:
            t = pick_default(textures)
        t = resolve_ref(textures, t)
        if key == 'up' and top is None:
            top = t
        elif key == 'down' and bottom is None:
            bottom = t
        elif side is None:
            side = t
    return {'top': top, 'side': side, 'bottom': bottom}, modelref

def tex_path(ref):
    ns, p = split_id(ref)
    return ns, f'textures/{p}.png' if not p.startswith('textures/') else p

if __name__ == '__main__':
    names = json.load(open(os.path.join(RES, 'used_blocks.json')))
    print('blocks:', len(names))
    result = {}
    missing = []
    for full in names:
        ns, nm = split_id(full)
        fmap, modelref = block_face_textures(ns, nm)
        if not fmap:
            missing.append(full); continue
        ok = {}
        for face, ref in fmap.items():
            if not ref:
                continue
            tns, tp = tex_path(ref)
            path = f'{tns}:{tp}'
            if not png_exists(tns, tp):
                continue
            ok[face] = path
        if not ok:
            missing.append(full); continue
        result[full] = ok
    print('resolved:', len(result), 'missing:', len(missing))
    print('missing list:', missing[:20])
    json.dump({'blocks': result, 'missing': missing}, open(os.path.join(RES, 'blocktex_raw.json'), 'w'), indent=1)
