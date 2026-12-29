// The first code that runs. The boot ROM has copied the whole program from flash to RAM: it takes it for a boot loader.
// It leaves its watchdogs running, and they would restart the chip after a moment.
#include <stdint.h>
#define REG(address) (*(volatile uint32_t *)(address))

extern uint32_t bss_start, bss_end;                 // these come from link.ld
int main(void);

__attribute__((noreturn, used)) void begin(void) {
    REG(@RTC_WDT_KEY@) = 0x50D83AA1;                  // unlock the RTC watchdog, then switch it off
    REG(@RTC_WDT@) = 0;
    REG(@MAIN_WDT_KEY@) = 0x50D83AA1;                  // the same for the watchdog of timer group 0
    REG(@MAIN_WDT@) = 0;
@SUPER_WDT@    for (uint32_t *to = &bss_start; to < &bss_end;) *to++ = 0;       // variables without a start value are 0
    main();
    for (;;) { }
}

#ifdef __riscv                                      // C needs a stack and, on RISC-V, a pointer to the small variables
__asm__(".section .text.start, \"ax\"\n .global start\n start:\n .option push\n .option norelax\n la gp, __global_pointer$\n .option pop\n la sp, stack_top\n j begin");
#else                                               // on Xtensa the stack of the boot ROM is good enough: 8 KB or more
void start(void) { begin(); }
#endif
