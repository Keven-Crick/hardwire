// SPDX-License-Identifier: MIT
#include <Adafruit_BME280.h>
#include <Adafruit_SSD1306.h>
Adafruit_BME280 air;
Adafruit_SSD1306 d(128,64,&Wire,-1);
#if CONFIG_IDF_TARGET_ESP32C6
const int dataPin=6,clockPin=7,vent=18,lamp=19;
#else
const int dataPin=5,clockPin=6,vent=1,lamp=2;
#endif
bool online,fan;
void setup() {
  Serial.begin(115200);
  pinMode(vent,OUTPUT); pinMode(lamp,OUTPUT);
  digitalWrite(vent,LOW); digitalWrite(lamp,LOW);
  Wire.begin(dataPin,clockPin);
  d.begin(SSD1306_SWITCHCAPVCC,0x3C,false,false);
  d.setTextColor(1);
}
void loop() {
  Wire.beginTransmission(0x76);
  if(Wire.endTransmission()!=0) online=false;
  else if(!online) online=air.begin(0x76,&Wire);
  float t=online?air.readTemperature():NAN, h=online?air.readHumidity():NAN;
  online=isfinite(t) && isfinite(h);
  if(!online || (t<=25 && h<=65)) fan=false;
  else if(t>=28 || h>=75) fan=true;
  digitalWrite(vent,fan); digitalWrite(lamp,fan);
  d.clearDisplay(); d.setTextSize(1); d.setCursor(4,2); d.print("CANOPY  /  HABITAT");
  d.drawFastHLine(0,12,128,1);
  if(online) {
    d.setTextSize(2); d.setCursor(4,19); d.print(t,1); d.print("C");
    d.setCursor(4,39); d.print(h,0); d.print("% ");
    d.drawLine(96,47,96,27,1);
    d.fillTriangle(96,36,83,31,82,22,1); d.fillTriangle(96,32,103,20,114,19,1);
    d.fillTriangle(96,44,105,34,112,34,1); d.fillRect(87,46,19,3,1);
    Serial.printf("T=%.1f RH=%.1f ",t,h);
  } else {
    d.setCursor(4,27); d.print("NO SENSOR"); Serial.print("NO SENSOR ");
  }
  d.fillRect(0,55,128,9,1); d.setTextColor(0); d.setTextSize(1);
  d.setCursor(4,56); d.print(fan?"VENT ON  >>>>>>>>>> ":"VENT OFF   . . . .");
  d.setTextColor(1); d.display(); Serial.println(fan?"VENT ON":"VENT OFF");
  delay(350);
}
