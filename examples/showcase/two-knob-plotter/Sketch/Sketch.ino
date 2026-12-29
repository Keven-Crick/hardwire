// SPDX-License-Identifier: MIT
#include <Adafruit_SSD1306.h>
Adafruit_SSD1306 pad(128,64,&Wire,-1);
int x=-1, y;
void setup() {
  Serial.begin(115200);
  pinMode(2,INPUT_PULLUP);
  pad.begin(SSD1306_SWITCHCAPVCC,0x3C);
  pad.clearDisplay();
  pad.setTextColor(1);
}
void loop() {
  int a=analogRead(A0)>>3, b=12+analogRead(A1)*52L/1024;
  bool erase=!digitalRead(2);
  if (!erase && x==a && y==b) return;
  if (erase) pad.clearDisplay();
  else if (x>=0) pad.drawLine(x,y,a,b,1);
  x=a; y=b;
  pad.fillRect(0,0,128,10,1);
  pad.setTextColor(0); pad.setCursor(3,1); pad.print(F("INK //"));
  pad.setCursor(59,1); pad.print(F("X")); pad.print(x);
  pad.setCursor(94,1); pad.print(F("Y")); pad.print(y-12);
  // The hollow cursor is XORed out again before the next stroke.
  pad.drawRect(x-2,y-2,5,5,2); pad.display(); pad.drawRect(x-2,y-2,5,5,2);
  Serial.print(x); Serial.print(','); Serial.println(y-12);
}
