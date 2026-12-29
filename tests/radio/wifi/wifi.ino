// A usual program with Wi-Fi: it joins the network at home, asks for the time, and serves a page with a button for the LED. It has a name and a password that no virtual network knows beforehand.
#include <HTTPClient.h>
#include <WebServer.h>
#include <WiFi.h>
#include <time.h>
static const char *NAME = "Villa Kunterbunt", *PASSWORD = "Pippi & Herr Nilsson";
static WebServer server(80);
static bool isOn; static int visits;

static void page() {
  visits++;
  server.send(200, "text/html", String("<!DOCTYPE html><title>Lamp</title><h1>The lamp is ") + (isOn ? "on" : "off") + "</h1><p>Visit " + visits + "</p><a href='/lamp?on=" + !isOn + "'><button>Switch</button></a>");
}

void setup() {
  Serial.begin(115200); pinMode(2, OUTPUT);
  WiFi.onEvent([](arduino_event_id_t e, arduino_event_info_t info) { if (e == ARDUINO_EVENT_WIFI_STA_DISCONNECTED) Serial.printf("event: disconnected, reason %d\n", info.wifi_sta_disconnected.reason); else Serial.printf("event: %s\n", NetworkEvents::eventName(e)); });
  uint32_t t = millis();
  WiFi.begin(NAME, PASSWORD);
  while (WiFi.status() != WL_CONNECTED && millis() - t < 15000) delay(100);
  Serial.printf("%s after %lu ms: %s, %s, channel %ld, %d dBm, gateway %s\n", WiFi.status() == WL_CONNECTED ? "joined" : "NOT joined", millis() - t, WiFi.SSID().c_str(), WiFi.localIP().toString().c_str(), WiFi.channel(), WiFi.RSSI(), WiFi.gatewayIP().toString().c_str());
  configTime(0, 0, "pool.ntp.org"); tm now; if (getLocalTime(&now, 5000)) Serial.printf("the time is %04d-%02d-%02d %02d:%02d\n", now.tm_year + 1900, now.tm_mon + 1, now.tm_mday, now.tm_hour, now.tm_min); else Serial.println("no time");
  HTTPClient http; http.begin("http://example.com/data"); t = millis(); int code = http.GET(); Serial.printf("outside: %d (%s) after %lu ms\n", code, http.errorToString(code).c_str(), millis() - t);
  server.on("/", page);
  server.on("/lamp", []() { isOn = server.arg("on") == "1"; digitalWrite(2, isOn); Serial.printf("lamp %d\n", isOn); page(); });
  server.on("/note", HTTP_POST, []() { Serial.printf("note: %s\n", server.arg("plain").c_str()); server.send(200, "text/plain", String(server.arg("plain").length())); });
  server.on("/big", []() { server.setContentLength(CONTENT_LENGTH_UNKNOWN); server.send(200, "text/plain", ""); String line; for (int i = 0; i < 1000; i++) line += (char)('a' + i % 26); for (int i = 0; i < 100; i++) server.sendContent(line); server.sendContent(""); });
  server.begin(); Serial.println("serving");
}
void loop() { server.handleClient(); delay(2); }
