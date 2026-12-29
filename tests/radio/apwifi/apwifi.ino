// A program that opens a network of its own, as many do for their settings: with a password, a page, and a DNS server that sends everybody there.
#include <DNSServer.h>
#include <WebServer.h>
#include <WiFi.h>
#ifndef PASSWORD
#define PASSWORD "open sesame 42"
#endif
static WebServer server(80); static DNSServer dns;
void setup() {
  Serial.begin(115200);
  WiFi.onEvent([](arduino_event_id_t e, arduino_event_info_t info) { Serial.printf("event: %s\n", NetworkEvents::eventName(e)); });
  bool ok = WiFi.softAP("Lamp-Setup", PASSWORD);
  Serial.printf("softAP %d at %s\n", ok, WiFi.softAPIP().toString().c_str());
  dns.start(53, "*", WiFi.softAPIP());
  server.onNotFound([]() { Serial.printf("asked for %s%s\n", server.hostHeader().c_str(), server.uri().c_str()); server.send(200, "text/html", "<h1>Which Wi-Fi?</h1><form action='/save'><input name='name'><input name='password' type='password'><button>Save</button></form>"); });
  server.begin(); Serial.println("serving");
}
void loop() { dns.processNextRequest(); server.handleClient(); delay(2);
 static uint32_t t; if (millis() - t > 1000) { t = millis(); Serial.printf("guests: %d\n", WiFi.softAPgetStationNum()); } }
