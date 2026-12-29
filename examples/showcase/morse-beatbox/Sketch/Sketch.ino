// SPDX-License-Identifier: MIT
#include <Adafruit_SSD1306.h>
Adafruit_SSD1306 d(128,64,&Wire,-1);
const char pattern[]="...---...";
int beat,score;
bool down;
uint32_t start;
void show() {
  d.clearDisplay(); d.setTextSize(1); d.setCursor(4,3); d.print("KEY CLUB   /   SOS");
  d.drawFastHLine(0,13,128,1);
  for(int i=0;i<9;i++) {
    int x=8+i*14;
    if(pattern[i]=='.') d.fillCircle(x,28,3,1);
    else d.fillRoundRect(x-5,25,11,6,2,1);
    if(i<beat) d.drawFastHLine(x-4,38,9,1);
    if(i==beat) d.drawRoundRect(x-7,20,15,17,3,1);
  }
  d.setCursor(4,48); d.print(pattern[beat]=='.'?"TAP":"HOLD");
  d.setCursor(58,48); d.print("HITS "); d.print(score); d.display();
  Serial.print("hits="); Serial.println(score);
}
void setup() {
  Serial.begin(115200); pinMode(10,INPUT_PULLUP);
  pinMode(12,OUTPUT); pinMode(13,OUTPUT);
  d.begin(SSD1306_SWITCHCAPVCC,0x3C); d.setTextColor(1); show();
}
void loop() {
  bool pressed=!digitalRead(10);
  if(pressed && !down) {
    start=millis(); tone(15,740); digitalWrite(12,HIGH); digitalWrite(13,LOW);
  }
  if(pressed && millis()-start>=250 && millis()-start<260) tone(15,370);
  if(!pressed && down) {
    noTone(15); digitalWrite(12,LOW);
    char symbol=millis()-start<250?'.':'-';
    if(symbol==pattern[beat]) {
      beat=(beat+1)%9; score++; digitalWrite(13,HIGH); tone(15,beat?988:1319,100);
    } else tone(15,165,160);
    show();
  }
  down=pressed; delay(5);
}
