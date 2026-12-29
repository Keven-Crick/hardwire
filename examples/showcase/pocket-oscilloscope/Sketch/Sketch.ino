// SPDX-License-Identifier: MIT
#include <Adafruit_GC9A01A.h>
Adafruit_GC9A01A lcd(17,20,21);
GFXcanvas16 plot(240,240);
const uint16_t mint=0x47fa, sun=0xfee6, steel=0x226b;
float phase;
void setup() {
  Serial.begin(115200);
  analogReadResolution(10);
  lcd.begin();
}
void loop() {
  int hz=100+analogRead(A0)*800L/1023;
  plot.fillScreen(0x0863); plot.drawCircle(120,120,116,steel);
  for(int i=0;i<60;i++) {
    float t=i*PI/30;
    int r=i%5?111:106;
    plot.drawLine(120+r*cos(t),120+r*sin(t),120+114*cos(t),120+114*sin(t),i%5?steel:sun);
  }
  for(int x=20;x<=220;x+=20) plot.drawFastVLine(x,80,81,steel);
  for(int y=80;y<=160;y+=20) plot.drawFastHLine(20,y,201,steel);
  int prev=0;
  for(int x=20;x<=220;x++) {
    float a=(x-20)*hz*TWO_PI/20000+phase;
    int y=120-32*sin(a)-6*sin(3*a+phase);
    if(x>20) for(int w=-1;w<=1;w++) plot.drawLine(x-1,prev+w,x,y+w,mint);
    prev=y;
  }
  plot.fillCircle(220,prev,4,sun);
  plot.setTextColor(sun); plot.setTextSize(2); plot.setCursor(72,40); plot.print("ORBIT 01");
  plot.setCursor(66,178); plot.setTextColor(mint); plot.setTextSize(3); plot.print(hz); plot.print(" Hz");
  plot.setTextSize(1); plot.setTextColor(0xffff); plot.setCursor(75,64); plot.print("SYNTH  1 ms/div");
  lcd.drawRGBBitmap(0,0,plot.getBuffer(),240,240);
  phase=fmodf(phase+0.3f,TWO_PI); Serial.println(hz);
}
