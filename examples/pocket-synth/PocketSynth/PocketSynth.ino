// Arduino-Pico I2S driver: https://github.com/earlephilhower/arduino-pico
// libraries/I2S (LGPL-2.1-or-later). 16-bit stereo, BCLK then LRCLK.
#include <I2S.h>
#include <Wire.h>
#include <Adafruit_SSD1306.h>
#include "tone.h"

I2S audio(OUTPUT);
Adafruit_SSD1306 oled(128,64,&Wire,-1);
Waves waves;
const char *names[]={"C","C#","D","D#","E","F","F#","G","G#","A","A#","B"};
const char *sounds[]={"SINE","TRIANGLE","SQUARE"};
int note, voice, filtered;
uint32_t phase, step;
bool screen;
char label[5];

void show() {
  snprintf(label,sizeof(label),"%s%d",names[note%12],3+note/12);
  Serial.printf("%s %s target %.3f Hz\n",label,sounds[voice],hz(note));
  if (!screen) return;
  oled.clearDisplay();
  oled.setTextColor(SSD1306_WHITE);
  oled.setTextSize(3);
  oled.setCursor(1,1);
  oled.print(label);
  oled.setTextSize(1);
  oled.setCursor(63,3);
  oled.print(sounds[voice]);
  oled.setCursor(63,15);
  oled.print(hz(note),2);
  oled.print(" Hz");
  int prev=43;
  for(int x=0;x<128;x++){
    int y=43-waves.sample(voice,uint32_t(x)<<26)*13/3800;
    if(x) oled.drawLine(x-1,prev,x,y,1);
    prev=y;
  }
  for(int i=0;i<25;i++) {
    int h=i==note?6:(i%12?1:3);
    oled.fillRect(2+i*5,64-h,3,h,1);
  }
  oled.display();
}

int readKnob() {
  int sum=0;
  for(int i=0;i<8;i++) sum+=analogRead(26);
  return sum/8;
}

void setup(){
  Serial.begin(115200);
  pinMode(14,INPUT_PULLUP);
  analogReadResolution(12);
  filtered=readKnob();
  note=filtered*25/4096;
  step=increment(note);
  waves.init();
  Wire.setSDA(4);
  Wire.setSCL(5);
  Wire.begin();
  Wire.beginTransmission(0x3c);
  screen=Wire.endTransmission()==0 && oled.begin(SSD1306_SWITCHCAPVCC,0x3c,false,false);
  if(!screen) Serial.println("OLED unavailable");
  show();
  audio.setBCLK(10);
  audio.setDATA(12);
  audio.setBitsPerSample(16);
  audio.setBuffers(8,256);
  if(!audio.begin(rate)) {
    for(;;){ Serial.println("I2S failed"); delay(1000); }
  }
}

// Count positive crossings of the actual PCM stream against elapsed time.
// Skip queue fill and display transfers, then average over whole periods.
uint32_t firstUs, firstFrame, frames, cycles;
int16_t last;
void loop(){
  static bool raw, pressed;
  static uint32_t changed, lastDraw;
  static bool dirty;
  for(int i=0;i<64;i++){
    int16_t s=waves.sample(voice,phase);
    phase+=step;
    audio.write16(s,s);
    ++frames;
    if(frames>4096 && last<0 && s>=0){
      uint32_t now=micros();
      if(!firstFrame){ firstUs=now; firstFrame=frames; }
      else {
        ++cycles;
        if(frames-firstFrame>=rate*2){
          Serial.printf("%s %s PCM %.3f Hz, timed %.3f Hz, %lu cycles in %lu frames\n",
            label,sounds[voice],double(cycles)*rate/(frames-firstFrame),
            double(cycles)*1e6/(now-firstUs),(unsigned long)cycles,(unsigned long)(frames-firstFrame));
          cycles=0; firstUs=now; firstFrame=frames;
        }
      }
    }
    last=s;
  }
  uint32_t now=millis();
  bool down=!digitalRead(14);
  if(raw!=down){ raw=down; changed=now; }
  if(raw!=pressed && now-changed>=20){
    pressed=raw;
    if(pressed){ voice=(voice+1)%3; dirty=true; }
  }
  filtered=(3*filtered+readKnob()+2)/4;
  int pos=filtered*25;
  if(pos<(note*4096-600) || pos>=((note+1)*4096+600)){
    note=pos/4096;
    step=increment(note);
    dirty=true;
  }
  if(dirty){
    frames=firstFrame=cycles=0;
    if(now-lastDraw>=60){ show(); lastDraw=now; dirty=false; }
  }
}
