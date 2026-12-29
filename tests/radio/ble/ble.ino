// No virtual board has Bluetooth. A program that starts it has to stop with a message instead of hanging.
#include <esp_arduino_version.h>
#if ESP_ARDUINO_VERSION_MAJOR < 4
#include <BLEDevice.h>
#define START BLEDevice::init
#else
#include <BLE.h>
#define START BLE.begin
#endif
void setup() { Serial.begin(115200); Serial.println("starting BLE"); START("lab"); Serial.println("BLE started"); }
void loop() { delay(100); }
