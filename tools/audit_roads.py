"""Every end of a drawn road that meets nothing, by kind, against the source map's roads; and one-way roads traffic
cannot leave or reach. Changes nothing.

    node tools/dump_roads.mjs g.json && python3 tools/audit_roads.py SCRATCH_CITY_DIR g.json   (d_seg.parquet there)
"""
import json, math, sys, collections, pickle, os
import numpy as np, shapely, pyarrow.parquet as pq, pyarrow.compute as pc
from shapely.geometry import LineString, Point, box
from shapely.strtree import STRtree
D=sys.argv[1]
G=json.load(open(sys.argv[2]))
DRIVE={'motorway','trunk','primary','secondary','tertiary','residential','unclassified','living_street'}
t=pq.read_table(D+'/d_seg.parquet',columns=['class','subclass','subtype','geometry'],filters=pc.field('subtype')=='road')
g=shapely.from_wkb(t.column('geometry').to_numpy(zero_copy_only=False))
g=shapely.transform(g,lambda c:np.c_[(c[:,0]+87.626)*82873,(41.889-c[:,1])*111080])
cl=t.column('class').to_pylist(); sc=t.column('subclass').to_pylist()
keep=[i for i,c in enumerate(cl) if c in DRIVE or c=='service']
src=([g[i] for i in keep],[cl[i] for i in keep],[sc[i] for i in keep])
stree=STRtree(src[0])
def cum(p): 
    d=np.hypot(*np.diff(p,axis=0).T); return np.concatenate(([0],np.cumsum(d)))
# graph
grid={}; nodes=[]
def node(x,z):
    cx,cz=int(x//1),int(z//1)
    for i in (-1,0,1):
        for j in (-1,0,1):
            for n in grid.get((cx+i,cz+j),()):
                if abs(nodes[n][0]-x)<0.45 and abs(nodes[n][1]-z)<0.45: return n
    nodes.append((x,z)); grid.setdefault((cx,cz),[]).append(len(nodes)-1); return len(nodes)-1
E_=[]; seen=set()
for e in G['edges']:
    p=np.array(e['p']).reshape(-1,2)
    if len(p)<2: continue
    c=cum(p); a=node(*p[0]); b=node(*p[-1])
    k=(min(a,b),max(a,b),round(float(c[-1])))
    if k in seen: continue
    seen.add(k)
    lv=e['lv']
    def y(s,lv=lv): return float(np.interp(s,lv[::2],lv[1::2])) if lv else 0.0
    E_.append(dict(a=a,b=b,p=p,c=c,len=float(c[-1]),cls=e['cls'],w=e['w'],o=e['o'],y=y,name=e['name']))
adj=collections.defaultdict(list)
for i,e in enumerate(E_): adj[e['a']].append((i,0)); adj[e['b']].append((i,1))
lines=[LineString(e['p']) for e in E_]; gtree=STRtree(lines)
have={(r[0],r[1]) for r in G['regions']}
def unit(v): n=math.hypot(*v); return (v[0]/n,v[1]/n) if n else (1,0)
def inward(e,end,d=6):
    L=e['len']; s=min(d,L) if end==0 else max(L-d,0)
    q=(np.interp(s,e['c'],e['p'][:,0]),np.interp(s,e['c'],e['p'][:,1])); p=e['p'][0 if end==0 else -1]
    return unit((q[0]-p[0],q[1]-p[1]))
def ways(P,inw):
    """source roads leaving P other than back along our own edge: (class, subclass, index, direction)"""
    out=[]
    for j in stree.query(Point(P).buffer(2.0)):
        g=src[0][j]
        if g.distance(Point(P))>2.0: continue
        s=g.project(Point(P)); L=g.length
        for sign in (-1,1):
            t=s+sign*8
            if (sign<0 and s<2.5) or (sign>0 and s>L-2.5): continue
            q=g.interpolate(max(0,min(L,t))); d=unit((q.x-P[0],q.y-P[1]))
            if d[0]*inw[0]+d[1]*inw[1]<0.8: out.append((src[1][j],src[2][j],int(j),d))
    return out
def chain(n,i,end):
    total,ids,cur,far=0,[], (i,end), None
    while True:
        i,end=cur; e=E_[i]; ids.append(i); total+=e['len']
        m=e['b'] if end==0 else e['a']
        nxt=[x for x in adj[m] if x[0]!=i]
        if len(nxt)!=1 or len(ids)>60 or nxt[0][0] in ids: return total,ids,m
        cur=nxt[0]
def at_map_edge(x,z):
    return any((int((x+dx)//2048),int((z+dz)//2048)) not in have for dx in (-60,0,60) for dz in (-60,0,60))
res=[]
for n,ar in adj.items():
    if len(ar)!=1: continue
    i,end=ar[0]; e=E_[i]; P=tuple(nodes[n]); inw=inward(e,end); ahead=(-inw[0],-inw[1])
    y=e['y'](0 if end==0 else e['len'])
    total,ids,m=chain(n,i,end)
    island=len(adj[m])==1
    w=ways(P,inw)
    drive=[v for v in w if v[0] in DRIVE]; service=[v for v in w if v[0]=='service']
    # nearest other road of the graph
    near=[]
    for j in gtree.query(Point(P).buffer(25)):
        if j in ids[:1]: continue
        o=E_[j]; L=lines[j]; d=L.distance(Point(P))
        if d>25: continue
        s=L.project(Point(P)); q=L.interpolate(s); oy=o['y'](s*o['len']/L.length if L.length else 0)
        cos=((q.x-P[0])*ahead[0]+(q.y-P[1])*ahead[1])/d if d>0.01 else 1
        near.append((d,abs(oy-y),cos,int(j),(q.x,q.y)))
    near.sort()
    short=[v for v in near if v[1]<1.2 and (v[0]<2.5 or (v[0]<14 and v[2]>0.7))]
    step=[v for v in near if v[1]>=1.2 and v[0]<2.5]
    # does the chain only run beside another road (left over)
    pts=[]
    for j in ids:
        L=lines[j]; pts+= [(L.interpolate(t),j) for t in np.arange(1,max(L.length,1.1),5)]
    beside=0
    for q,j in pts:
        for k in gtree.query(q.buffer(4)):
            if k not in ids and lines[k].distance(q)<3.5 and abs(E_[k]['y'](lines[k].project(q))-E_[j]['y'](lines[j].project(q)))<1.2: beside+=1; break
    doubled=total<200 and pts and beside/len(pts)>0.7
    if at_map_edge(*P): kind='edge of the map'
    elif island and total<300: kind='a joined to nothing'
    elif doubled: kind='e left over beside the road'
    elif drive: kind='b the data goes on (link or road missing)'
    elif step and not short: kind='d height step'
    elif short: kind='c ends short of a road'
    elif service: kind='ok runs into a driveway or car park'
    elif e['cls']<=1: kind='f motorway ramp ending, data ends too'
    else: kind='ok dead end in the data too'
    res.append(dict(x=P[0],z=P[1],y=y,kind=kind,cls=e['cls'],o=e['o'],len=total,ids=ids,name=e['name'],drive=[(v[0],v[1],v[2]) for v in drive],near=near[:3]))
# one-way traps: a junction traffic can enter and not leave, or leave and never enter
for n,ar in adj.items():
    if len(ar)<2: continue
    ins=outs=0
    for i,end in ar:
        e=E_[i]
        if not e['o']: ins+=1; outs+=1
        elif end==0: outs+=1
        else: ins+=1
    if (not ins or not outs) and not at_map_edge(*nodes[n]):
        i,end=ar[0]; res.append(dict(x=nodes[n][0],z=nodes[n][1],y=0,kind='g one-way roads that only meet head on',cls=E_[i]['cls'],o=1,len=0,ids=[i],name=E_[i]['name'],drive=[],near=[]))
print(len(E_),'edges',len(nodes),'nodes')
c=collections.Counter(r['kind'] for r in res)
for k in sorted(c): print(f'{c[k]:5d}  {k}')
# Lake Shore Drive
def lsd(r): return any('Lake Shore' in E_[j]['name'] for j in r['ids']) or any('Lake Shore' in E_[v[3]]['name'] for v in r['near'][:1])
L=[r for r in res if lsd(r) and not r['kind'].startswith('ok')]
print('Lake Shore Drive:',len(L),dict(collections.Counter(r['kind'][0] for r in L)))
for r in sorted(L,key=lambda r:r['z']):
    print(f"{r['kind'][:1]} {r['x']:.0f},{r['z']:.0f} y{r['y']:.1f} cls{r['cls']} o{r['o']} len{r['len']:.0f} {r['name'][:30]} drive={[v[:2] for v in r['drive']][:3]} near={[(round(v[0],1),round(v[1],1)) for v in r['near'][:2]]}")

# ---- steps inside a junction, islands, and one-way pieces that cannot be left or reached
steps=[]
for n,ar in adj.items():
    hs=[E_[i]['y'](0 if end==0 else E_[i]['len']) for i,end in ar]
    if len(hs)>1 and max(hs)-min(hs)>0.5: steps.append((nodes[n],round(max(hs)-min(hs),1),ar[0][0]))
print('nodes where the roads meeting differ in height by >0.5 m:',len(steps))
def sccs(N,out):
    idx=[0]*N; low=[0]*N; on=[False]*N; st=[]; comp=[-1]*N; k=1; nc=0
    for root in range(N):
        if idx[root]: continue
        work=[(root,iter(out[root]))]; idx[root]=low[root]=k; k+=1; st.append(root); on[root]=True
        while work:
            v,it=work[-1]
            for w in it:
                if not idx[w]:
                    idx[w]=low[w]=k; k+=1; st.append(w); on[w]=True; work.append((w,iter(out[w]))); break
                if on[w]: low[v]=min(low[v],idx[w])
            else:
                work.pop()
                if work: low[work[-1][0]]=min(low[work[-1][0]],low[v])
                if low[v]==idx[v]:
                    while True:
                        w=st.pop(); on[w]=False; comp[w]=nc
                        if w==v: break
                    nc+=1
    return comp
out=[[] for _ in nodes]
for e in E_:
    out[e['a']].append(e['b'])
    if not e['o']: out[e['b']].append(e['a'])
comp=sccs(len(nodes),out); main=collections.Counter(comp).most_common(1)[0][0]
def reach(adjm):
    seen={n for n in range(len(nodes)) if comp[n]==main}; todo=list(seen)
    while todo:
        v=todo.pop()
        for w in adjm[v]:
            if w not in seen: seen.add(w); todo.append(w)
    return seen
rev=[[] for _ in nodes]
for v,l in enumerate(out):
    for w in l: rev[w].append(v)
fwd,bwd=reach(out),reach(rev)
def bad(e): return (e['a'] not in bwd or e['b'] not in bwd, e['a'] not in fwd or e['b'] not in fwd)
noexit=[i for i,e in enumerate(E_) if bad(e)[0]]; noentry=[i for i,e in enumerate(E_) if bad(e)[1]]
print('edges with no way back to the network:',len(noexit),' edges the network cannot reach:',len(noentry))
def near_edge(e): return any(at_map_edge(*e['p'][i]) for i in (0,-1))
for tag,l in (('noexit',noexit),('noentry',noentry)):
    print(tag,'on motorways/ramps',sum(E_[i]['cls']==0 for i in l))
    for i in l:
        e=E_[i]
        if 'Lake Shore' in e['name']: print('   LSD',tag,[round(float(v)) for v in e['p'][0]],[round(float(v)) for v in e['p'][-1]],e['o'],round(e['len']))
lsdsteps=[s for s in steps if 'Lake Shore' in E_[s[2]]['name']]
print('LSD steps',len(lsdsteps),[(round(a[0]),round(a[1]),b) for a,b,_ in lsdsteps][:30])
print('LSD edges',sum('Lake Shore' in e['name'] for e in E_))
