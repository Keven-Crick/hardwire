// SPDX-License-Identifier: MIT
#include <Adafruit_SSD1306.h>
Adafruit_SSD1306 d(128,64,&Wire,-1);
const int W=20,H=8,N=W*H;
int body[N],length,food,heading,turn;
bool playing,held;
uint32_t last;
bool occupied(int cell,int n) {
  while(n) if(body[--n]==cell) return true;
  return false;
}
void resetRound() {
  int start[]={91,90,89,88,68,48,47,46,45,65,85,105,104,103};
  length=14;
  memcpy(body,start,sizeof(start));
  food=93; heading=turn=0; playing=false;
}
void draw() {
  d.clearDisplay(); d.fillRect(0,0,128,10,1); d.setTextColor(0);
  d.setCursor(3,1); d.print("COIL"); d.setCursor(42,1);
  d.print(playing?"IN PLAY":length==N?"YOU WIN":"PRESS >");
  d.setCursor(103,1); d.print(length-14);
  d.drawRoundRect(1,11,126,53,4,1);
  for(int i=0;i<length;i++) {
    int x=4+body[i]%W*6,y=14+body[i]/W*6;
    d.fillRoundRect(x,y,5,5,1,1);
    if(!i) { d.drawPixel(x+1,y+1,0); d.drawPixel(x+3,y+1,0); }
    else if(i%3==0) d.drawPixel(x+2,y+2,0);
  }
  if(length<N) {
    int x=6+food%W*6,y=16+food/W*6;
    d.drawCircle(x,y,2,1); d.drawLine(x,y-2,x+2,y-4,1);
  }
  d.display(); Serial.print("score="); Serial.println(length-14);
}
void setup() {
  Serial.begin(115200);
  for(int p=10;p<=13;p++) pinMode(p,INPUT_PULLUP);
  d.begin(SSD1306_SWITCHCAPVCC,0x3C);
  resetRound(); draw();
}
void loop() {
  int key=-1;
  for(int k=0;k<4;k++) if(!digitalRead(10+k)) key=k;
  if(key>=0 && !held) {
    if(!playing) {resetRound(); playing=true; last=millis(); draw(); tone(15,523,90);}
    if(key!=(heading+2)%4) turn=key;
  }
  held=key>=0;
  if(!playing || millis()-last<260) { delay(5); return; }
  last=millis(); heading=turn;
  int x=body[0]%W+(turn==0)-(turn==2),y=body[0]/W+(turn==1)-(turn==3);
  int cell=(y+H)%H*W+(x+W)%W;
  if(occupied(cell,length-1)) {playing=false; tone(15,147,320); draw(); return;}
  bool eat=cell==food;
  if(eat) length++;
  memmove(body+1,body,(length-1)*sizeof(int)); body[0]=cell;
  if(eat) {
    tone(15,880,120);
    if(length==N) playing=false;
    else do {food=random(N);} while(occupied(food,length));
  }
  draw();
}
