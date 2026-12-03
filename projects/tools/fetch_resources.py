"""分块并发下载资源（沙箱单连接上限约 2MB，需 Range 分段）。

用法: python3 tools/fetch_resources.py <url> <out_path> [workers]
"""
import sys, os, threading, urllib.request, time

def head_size(url):
    req = urllib.request.Request(url, method='GET')
    req.add_header('Range', 'bytes=0-0')
    with urllib.request.urlopen(req, timeout=60) as r:
        cr = r.headers.get('Content-Range')
        if cr:
            return int(cr.split('/')[-1]), True
        return int(r.headers.get('Content-Length') or 0), False

def fetch_range(url, start, end, out, idx, retries=6):
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url)
            req.add_header('Range', f'bytes={start}-{end}')
            with urllib.request.urlopen(req, timeout=120) as r:
                data = r.read()
            if len(data) != end - start + 1:
                raise IOError(f'short read {len(data)} expected {end-start+1}')
            with open(out, 'r+b') as f:
                f.seek(start)
                f.write(data)
            return True
        except Exception as e:
            time.sleep(1.0 + attempt)
    print(f'  chunk {idx} FAILED'); return False

def download(url, dest, workers=8, chunk=400000):
    total, ranged = head_size(url)
    print(f'total={total} ranged={ranged} -> {dest}')
    if os.path.exists(dest) and os.path.getsize(dest) == total:
        print('already complete'); return True
    with open(dest, 'wb') as f:
        f.truncate(total)
    spans = [(s, min(s + chunk - 1, total - 1)) for s in range(0, total, chunk)]
    ok = [True] * len(spans)
    lock = threading.Lock()
    def work(i):
        s, e = spans[i]
        r = fetch_range(url, s, e, dest, i)
        with lock:
            ok[i] = r
    threads = []
    queue = list(range(len(spans)))
    qi = [0]
    def worker():
        while True:
            with lock:
                if qi[0] >= len(queue): return
                i = queue[qi[0]]; qi[0] += 1
            work(i)
    ts = [threading.Thread(target=worker) for _ in range(workers)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    size = os.path.getsize(dest)
    print(f'done size={size}/{total} ok={all(ok)}')
    return all(ok) and size == total

if __name__ == '__main__':
    download(sys.argv[1], sys.argv[2], workers=int(sys.argv[3]) if len(sys.argv) > 3 else 8)
