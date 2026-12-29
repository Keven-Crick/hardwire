// Blinks GPIO2 and prints over the serial port that the boot ROM uses, 115200 baud.
#include <stdint.h>
#define REG(address) (*(volatile uint32_t *)(address))

int ets_printf(const char *format, ...);            // both are in the boot ROM, see link.ld
void ets_delay_us(uint32_t us);

int main(void) {
    REG(@IO_MUX_GPIO2@) = @GPIO_FUNCTION@ << 12 | 2 << 10;     // IO_MUX.GPIO2: function @GPIO_FUNCTION@ is GPIO; drive strength 2
    REG(@OUT_SEL_GPIO2@) = @PLAIN@;                   // GPIO.FUNC2_OUT_SEL_CFG: no peripheral drives the pin, only GPIO.OUT
    REG(@GPIO@ + 0x24) = 1 << 2;                // GPIO.ENABLE_W1TS: output
    for (int n = 0;; n++) {
        REG(@GPIO@ + (n & 1 ? 0x0c : 0x08)) = 1 << 2;       // GPIO.OUT_W1TC: low, GPIO.OUT_W1TS: high
        ets_printf("tick %d\n", n);
        ets_delay_us(500000);
    }
}
