"""Binary STL strict audit for the six two-piece plates. Python 3.10+, stdlib only."""
import math, struct, sys
from collections import defaultdict,Counter
from pathlib import Path
from plates import plates,T,N,posts

def check(b,m):
 if not b:raise ValueError(m)
def sub(a,b):return tuple(x-y for x,y in zip(a,b))
def cross(a,b):return tuple(a[i-2]*b[i-1]-a[i-1]*b[i-2] for i in range(3))
def dot(a,b):return sum(x*y for x,y in zip(a,b))
def read(path):
 data=Path(path).read_bytes();check(len(data)>=84 and len(data)==84+50*struct.unpack_from('<I',data,80)[0],'length')
 for r in struct.iter_unpack('<12fH',data[84:]):
  check(all(map(math.isfinite,r)),'nonfinite');a,b,c=r[3:6],r[6:9],r[9:12];n=cross(sub(b,a),sub(c,a));s=math.hypot(*n)
  check(s>1e-9,'degenerate');check(math.dist(tuple(v/s for v in n),r[:3])<1e-5,'facet normal')
  check(n[2]>=0 or a[2]==b[2]==c[2]==0,'downward off bed');yield (a,b,c)
def connected(adj,start):
 seen=set();stack=[start]
 while stack:
  v=stack.pop()
  if v not in seen:seen.add(v);stack.extend(adj[v])
 return seen
def topology(fs):
 edges={};links=defaultdict(lambda:defaultdict(set));adj=defaultdict(set)
 for i,f in enumerate(fs):
  for j,a in enumerate(f):
   b,c=f[j-2],f[j-1];check((a,b) not in edges,'edge repeated');edges[a,b]=i;links[a][b].add(c);links[a][c].add(b)
 for (a,b),i in edges.items():
  check((b,a) in edges,'open');adj[i].add(edges[b,a])
 for link in links.values():check(len(connected(link,next(iter(link))))==len(link),'pinched vertex')
 todo=set(range(len(fs)));parts=[]
 while todo:
  ids=connected(adj,min(todo));todo-=ids;part=[fs[i] for i in ids];vs={v for f in part for v in f};v=math.fsum(dot(a,cross(b,c)) for a,b,c in part)/6
  check(v>0 and min(z for x,y,z in vs)==0,'inverted or floating');parts.append((min(x for x,y,z in vs),v,vs,part))
 check(len(parts)==2,'not tray and lid');return sorted(parts)
def sections(fs,height):
 # intersect at every layer centre, merging intersections by exact source edge
 bins=[defaultdict(set) for _ in range(round(height*5))]
 for f in fs:
  lo,hi=min(v[2] for v in f),max(v[2] for v in f)
  for j in range(round(lo*5),round(hi*5)):
   z=(j+.5)/5
   pair=[(a,b) if a<b else (b,a) for a,b in zip(f,f[1:]+f[:1]) if (a[2]<z)!=(b[2]<z)]
   a,b=pair;bins[j][a].add(b);bins[j][b].add(a)
 for graph in bins:
  check(graph and all(len(n)==2 for n in graph.values()),'open slice');left=set(graph);n=0
  while left:left-=connected(graph,next(iter(left)));n+=1
  yield n
def audit(row):
 name,title,w,d,h,p,holes=row;fs=list(read(name+'.stl'));tray,lid=topology(fs);offset=w+8
 def dims(vs):return [max(q)-min(q) for q in zip(*vs)]
 check(tray[0]==0 and lid[0]==offset and dims(tray[2])==[w,d,h] and math.dist(dims(lid[2]),[w,d,T])<1e-5,'size')
 check(T>=1.6 and p>=(16 if 'Uno' in title else 12)+2 and h-5>=16,'port')
 def corner(part,x,y,z):check((round(x,4),round(y,4),round(z,4)) in part,'missing corner')
 points=[{tuple(round(c,4) for c in v) for v in r[2]} for r in [tray,lid]]
 for x in [(w-p)/2,(w+p)/2]:
  for y in (0,T):
   for z in (5,h):corner(points[0],x,y,z)
 def disk(r):return N*r*r*math.sin(2*math.pi/N)/2
 vol=w*d*h-((w-2*T)*(d-2*T)-4*(10-T)**2)*(h-T)-p*T*(h-5)-48*disk(1.25)
 check(abs(vol-tray[1])<.05,'tray volume');area=w*d;rects=[]
 for layer,regions in enumerate([[(x,y,2.5,0)for x,y in posts(w,d)],holes+[(x,y,3.6,0)for x,y in posts(w,d)]]):
  for x,y,a,b in regions:
   if layer:
    area-=a*b if b else disk(a/2);u=a/2;v=(b or a)/2
    check(min(x-u,y-v,w-x-u,d-y-v)>=1.6 and all(max(abs(x-X)-u-U,abs(y-Y)-v-V)>=1.6 for X,Y,U,V in rects),'panel web');rects.append((x,y,u,v))
   if b:verts=[(x+i*a/2,y+j*b/2) for i in (-1,1) for j in (-1,1)]
   else:verts=[(x+a/2*math.cos(i*math.tau/N),y+a/2*math.sin(i*math.tau/N)) for i in range(N)]
   for z in ((0,T) if layer else (h-12,h)):
    for X,Y in verts:
     # binary32 quantization before comparison
     X,Y=struct.unpack('ff',struct.pack('ff',X+offset*layer,Y));corner(points[layer],X,Y,z)
 check(abs(area*T-lid[1])<.05,'lid volume');check(all(n==5+len(holes) for n in sections(lid[3],T)),'lid section')
 for j,n in enumerate(sections(tray[3],h)):check(n==1+int(12<=j<25)+4*int(j>=5*(h-12)),'tray section')
 print(f'|{name}|{len(fs)}|{3*len(fs)//2}|{tray[1]:.4f}|{lid[1]:.4f}|{5*h}+12|{p} × {h-5}|')
if __name__=='__main__':
 for row in plates:audit(row)
