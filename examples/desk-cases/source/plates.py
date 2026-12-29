# Keven Crick • MIT • all measurements in millimetres
# name, title, outer xyz, connector clearance width, panel features (x,y,width,height; 0=round)
plates=[
 ('01-orbit','XIAO ESP32-S3  /  GC9A01',76,54,24,14,[(28,27,34,0),(58,27,13,0)]),
 ('02-studio','Arduino Uno R3  /  SSD1306',102,80,34,18,[(51,55,25,14),(31,24,8,0),(71,24,8,0)]),
 ('03-pocket','Pico 2  /  Pocket synth',94,60,28,14,[(29,34,25,14),(70,31,8,0)]+[(x,15,3,0) for x in (21,27,33,39)]),
 ('04-nova','ESP32-C6  /  Space observatory',94,78,32,14,[(47,39,54,0)]),
 ('05-climate','BME280  /  OLED thermostat',84,62,26,14,[(28,31,25,14)]+[(x,31,3,22) for x in (53,59,65)]),
 ('06-play','Four-button handheld  /  Arcade',128,72,30,14,[(38,36,48,36)]+[(x,y,13,0) for x in (81,105) for y in (24,48)])]
T=2.4
N=80
def posts(w,d):return [(x,y) for x in (6,w-6) for y in (6,d-6)]
if __name__=='__main__':
 import struct, numpy as np
 from manifold3d import Manifold as M
 def box(x,y,z,a,b,c):return M.cube((a,b,c)).translate((x,y,z))
 def rod(x,y,z,r,h):return M.cylinder(h,r,quality=N).translate((x,y,z))
 for name,title,w,d,h,p,holes in plates:
  tray=box(0,0,0,w,d,h)-box(T,T,T,w-2*T,d-2*T,h)-box((w-p)/2,-1,5,p,T+2,h)
  lid=box(0,0,0,w,d,T)
  for x,y in posts(w,d):
   tray=(tray+box(x-4,y-4,0,8,8,h))-rod(x,y,h-12,1.25,14)
   lid-=rod(x,y,-1,1.8,5)
  for x,y,a,b in holes:lid-=box(x-a/2,y-b/2,-1,a,b,5) if b else rod(x,y,-1,a/2,5)
  m=(tray+lid.translate((w+8,0,0))).to_mesh();faces=m.vert_properties[m.tri_verts,:3].astype(float)
  with open(name+'.stl','wb')as f:
   f.write(struct.pack('<80sI',title.encode(),len(faces)))
   for a,b,c in faces:
    n=np.cross(b-a,c-a);f.write(struct.pack('<12fH',*(n/np.linalg.norm(n)),*a,*b,*c,0))
