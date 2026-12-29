from verify_stl import *
from PIL import Image,ImageDraw,ImageFont
for name,title,w,d,h,p,holes in plates:
 im=Image.new('RGB',(3200,1820),'#101d2a');pen=ImageDraw.Draw(im)
 def label(x,y,t,size,color='#e9f2f8'):
  pen.text((x*2,y*2),t,font=ImageFont.truetype('DejaVuSans-Bold.ttf',size*2),fill=color)
 label(74,44,'HARDWIRE     /     DESK SERIES                                     '+name.upper(),22,'#4edcc0');label(70,90,title,45)
 fs=list(read(name+'.stl'));s=min(2840/(2*w+8),1000/d);x0=1600-s*(w+4);y0=910+s*d/2
 for a,b,c in sorted(fs,key=lambda f:sum(q[2]for q in f)):
  n=cross(sub(b,a),sub(c,a))
  if n[2]>0:pen.polygon([(round(x0+x*s),round(y0-y*s))for x,y,z in (a,b,c)],fill=('#ffad62' if a[0]>w else '#55ddc2' if a[2]==h else '#2e7481' if a[2]<3 else '#153947'))
 label(72,766,'TRAY   +   FACEPLATE     /     TOP VIEW',23,'#55ddc2');label(72,822,f'{w} × {d} × {h} mm tray     •     2.4 mm panel     •     {p} mm cable slot',27)
 im.resize((1600,910),Image.Resampling.LANCZOS).save(name+'.png')
