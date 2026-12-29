// The first code that runs. After a reset a Cortex-M reads two words from the start of the flash: the value for the stack pointer and
// the address of the first function. The words behind them are the functions for faults and interrupts.
#include <stdint.h>

extern uint32_t stack_top, data_load, data_start, data_end, bss_start, bss_end;      // these come from link.ld
int main(void);

void stop(void) { for (;;) { } }                    // an unexpected fault or interrupt ends here, where a debugger can find it

// To handle one of these, write a function with the same name in your own code. irq() gets the interrupts of all peripherals.
__attribute__((weak, alias("stop"))) void hard_fault(void), other_fault(void), sv_call(void), pend_sv(void), systick(void);
__attribute__((weak)) void irq(int number) { (void)number; stop(); }

static void any_irq(void) {
    uint32_t number;
    __asm__ volatile("mrs %0, ipsr" : "=r"(number));
    irq((int)number - 16);
}

typedef void (*function)(void);
void reset(void);

__attribute__((section(".vectors"), used)) const function vectors[16 + @IRQS@] = {
    (function)&stack_top, reset, [2] = stop, [3] = hard_fault, [4 ... 7] = other_fault, [11] = sv_call, [14] = pend_sv, [15] = systick,
    [16 ... 15 + @IRQS@] = any_irq,
};

__attribute__((noreturn)) void reset(void) {
    *(volatile uint32_t *)0xE000ED08 = (uint32_t)vectors;                                   // VTOR: use this table, also after a boot loader
    for (uint32_t *from = &data_load, *to = &data_start; to < &data_end;) *to++ = *from++;  // variables with a start value
    for (uint32_t *to = &bss_start; to < &bss_end;) *to++ = 0;                              // all other variables are 0
#ifdef __ARM_FP
    *(volatile uint32_t *)0xE000ED88 |= 0xF << 20;  // CPACR: switch on the floating-point unit, or the first float is a hard fault
    __asm__ volatile("dsb\n isb");
#endif
    main();
    for (;;) { }
}
