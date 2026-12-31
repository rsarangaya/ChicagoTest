import struct, zlib, subprocess, sys, os, time
from concurrent.futures import ThreadPoolExecutor
U='https://osm-planet-us-west-2.s3.us-west-2.amazonaws.com/planet/pbf/2026/planet-261221.osm.pbf'
SIZE=96568245666; MARK=b'\x0a\x07OSMData'
def get(a,b):
    for t in range(6):
        r=subprocess.run(['curl','-sf','-m','900','-r',f'{a}-{b}',U],capture_output=True)
        if r.returncode==0 and len(r.stdout)==b-a+1: return r.stdout
        time.sleep(3*(t+1))
    raise SystemExit(f'range {a}-{b} failed')
def varint(d,i):
    r=s=0
    while True:
        c=d[i]; i+=1; r|=(c&127)<<s; s+=7
        if c<128: return r,i
def fields(d):
    i=0
    while i<len(d):
        k,i=varint(d,i)
        if k&7==0: v,i=varint(d,i)
        elif k&7==2: n,i=varint(d,i); v=d[i:i+n]; i+=n
        else: raise ValueError(k)
        yield k>>3,v
def blob_at(d,i):
    """(end, blob bytes) of the blob starting at i, or None if d holds only part of it"""
    if i+4>len(d): return None
    h=struct.unpack('>i',d[i:i+4])[0]
    if i+4+h>len(d): return None
    n=dict(fields(d[i+4:i+4+h]))[3]; e=i+4+h+n
    return (e,d[i+4+h:e]) if e<=len(d) else None
def first(d):
    j=-1
    while True:
        j=d.find(MARK,j+1)
        if j<0: return None
        i=j-4
        if i>=0 and 0<struct.unpack('>i',d[i:i+4])[0]<64: return i
def kind(blob):   # 1/2 nodes, 3 ways, 4 relations
    f=dict(fields(blob)); raw=zlib.decompress(f[3]) if 3 in f else f[1]
    for k,v in fields(raw):
        if k==2: return next(fields(v))[0]
def probe(at):
    d=get(at,at+(16<<20)-1); i=first(d); e,b=blob_at(d,i); return at+i,kind(b)
def seek(test):
    lo,hi=0,SIZE-(16<<20)
    while hi-lo>(12<<20):
        m=(lo+hi)//2; _,k=probe(m)
        if test(k): hi=m
        else: lo=m
    return lo
A=seek(lambda k:k>=3); B=seek(lambda k:k>=4)+(40<<20)
print('ways from',A,'to',B,f'{(B-A)/1e9:.1f} GB',flush=True)
head=get(0,65535); HEAD=head[:blob_at(head,0)[0]]
CH=192<<20
def work(k):
    a=A+k*CH
    if os.path.exists(f'w{k:04}.osm.pbf'): return
    d=get(a,min(a+CH+(40<<20),SIZE)-1)
    i=first(d); start=i
    while i<CH:
        r=blob_at(d,i)
        if not r: break
        i=r[0]
    with open(f't{k}.pbf','wb') as f: f.write(HEAD); f.write(memoryview(d)[start:i])
    del d
    r=subprocess.run(['osmium','getid','-O','-i','ids.txt',f't{k}.pbf','-o',f't{k}.out.osm.pbf'],capture_output=True,text=True)
    os.remove(f't{k}.pbf')
    if r.returncode not in (0,1): raise SystemExit(r.stderr[-400:])
    os.rename(f't{k}.out.osm.pbf',f'w{k:04}.osm.pbf')
    print('chunk',k,flush=True)
n=(B-A)//CH+1
print(n,'chunks',flush=True)
with ThreadPoolExecutor(8) as ex: list(ex.map(work,range(n)))
print('done')
