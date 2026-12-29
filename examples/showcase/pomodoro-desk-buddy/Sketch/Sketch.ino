// SPDX-License-Identifier: MIT
#include <Adafruit_SSD1306.h>
Adafruit_SSD1306 d(128,64,&Wire,-1);
bool running,rest,held;
uint32_t remaining=1500000,last;
void note(int halfPeriod,int cycles) {
  for(int i=0;i<cycles;i++) {
    digitalWrite(2,HIGH); delayMicroseconds(halfPeriod);
    digitalWrite(2,LOW); delayMicroseconds(halfPeriod);
  }
}
void setup() {
  Serial.begin(115200); pinMode(1,INPUT_PULLUP); pinMode(2,OUTPUT);
  Wire.begin(5,6); d.begin(SSD1306_SWITCHCAPVCC,0x3C,false,false);
  d.setTextColor(1);
}
void loop() {
  uint32_t now=millis(); bool press=!digitalRead(1);
  if(running) {
    if(now-last>=remaining) {
      rest=!rest; remaining=rest?300000:1500000;
      note(758,80); note(568,140);
    } else remaining-=now-last;
  }
  if(press && !held) {running=!running; note(running?568:850,78);}
  held=press; last=now;
  int seconds=(remaining+999)/1000;
  d.clearDisplay(); d.setCursor(4,3); d.setTextSize(1);
  d.print(running?(rest?"BREAK":"FOCUS"):"PAUSE");
  d.drawRoundRect(42,3,82,7,3,1);
  d.fillRect(44,5,78*remaining/(rest?300000:1500000),3,1);
  int shift=(now/750)%3*3-3;
  for(int x=18;x<100;x+=62) {
    if(now%2800<150 || !running) d.fillRoundRect(x,27,30,4,2,1);
    else {
      d.fillRoundRect(x,15,30,25,9,1);
      d.fillRoundRect(x+8+shift,18,14,19,6,0);
      d.fillCircle(x+12+shift,23,2,1);
    }
  }
  d.drawLine(55,31,60,36,1); d.drawFastHLine(60,36,8,1); d.drawLine(68,36,73,31,1);
  d.setTextSize(2); d.setCursor(35,47);
  char label[12]; snprintf(label,sizeof(label),"%02d:%02d",seconds/60,seconds%60);
  d.print(label); d.display(); Serial.println(label); delay(55);
}
