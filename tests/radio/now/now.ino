#include <WiFi.h>
#include <esp_now.h>
void received(const esp_now_recv_info_t *info, const uint8_t *data, int n) {
  Serial.printf("RX %02x:%02x:%02x:%02x:%02x:%02x %.*s\n", info->src_addr[0], info->src_addr[1], info->src_addr[2], info->src_addr[3], info->src_addr[4], info->src_addr[5], n, (const char*) data);
}
void setup(){
  Serial.begin(115200);
  WiFi.mode(WIFI_STA);
  esp_now_peer_info_t p = {};
  memset(p.peer_addr, 255, 6);
  if(esp_now_init() || esp_now_register_recv_cb(received) || esp_now_add_peer(&p)) return;
  Serial.printf("TX %d\n", esp_now_send(p.peer_addr, (const uint8_t*)"hello", 5));
}
void loop(){delay(100);}
