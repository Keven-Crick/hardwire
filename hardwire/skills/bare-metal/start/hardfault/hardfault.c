// Says where a Cortex-M crashed, and why. Works with any SDK and also without one.
//
// 1. Add this file to the program. If the SDK has its own HardFault_Handler, remove that one.
// 2. Call fault_show(say) at the start, as soon as text can be printed. say is your function that prints a text.
//
// A crash is written down in RAM that a reset leaves alone, and the chip restarts. The next start prints it. So this works with USB
// serial ports too, which are dead in a crash. The lines have the form that Hardwire's monitor turns into functions and line numbers.
#include <stdint.h>

#define REG(address) (*(volatile uint32_t *)(address))
#define SAVED 0xFA17DA7Au
#if defined(PICO_RP2040) || defined(PICO_RP2350)
#define KEEP ".uninitialized_data.fault"            // the name that the Pico SDK has for it
#else
#define KEEP ".noinit.fault"
#endif
#if __ARM_ARCH >= 7 && !defined(__ARM_ARCH_8M_BASE__)
#define HAS_REASONS 1                               // a Cortex-M0, M0+ or M23 only knows that there was a fault
#endif

enum { R0, R1, R2, R3, R12, LR, PC, PSR, FRAME };  // what the processor puts on the stack in a fault, in this order
static struct { uint32_t saved, frame[FRAME], sp, cfsr, hfsr, address; } fault __attribute__((section(KEEP)));
__attribute__((used)) static uint32_t spare_stack[32];                // the normal one may be the reason for the fault

__attribute__((used, noreturn)) static void fault_save(uint32_t *stack) {
    fault.saved = SAVED;
    fault.sp = (uint32_t)stack;
#ifdef HAS_REASONS
    fault.cfsr = REG(0xE000ED28);
    fault.hfsr = REG(0xE000ED2C);
    fault.address = fault.cfsr & 1 << 15 ? REG(0xE000ED38) : fault.cfsr & 1 << 7 ? REG(0xE000ED34) : 0;       // BFAR or MMFAR, if one is valid
    if (REG(0xE000EDF0) & 1) __asm__ volatile("bkpt 0");              // a debugger is connected: stop here
#else
    fault.cfsr = fault.hfsr = fault.address = 0;
#endif
    int there = (fault.sp >> 29 == 1 || fault.sp >> 16 == 0x1000) && !(fault.cfsr & (1 << 4 | 1 << 12));     // did it get onto the stack at all?
    for (int i = 0; i < FRAME; i++) fault.frame[i] = there ? stack[i] : 0;
    __asm__ volatile("dsb" : : : "memory");                           // everything has to be in RAM now. The compiler would leave it out: here nobody reads it
    REG(0xE000ED0C) = 0x05FA0004;                                     // AIRCR: restart the chip
    for (;;) { }
}

// The processor has put eight registers on the stack that was in use, and bit 2 of LR says which stack that was.
__attribute__((naked)) void HardFault_Handler(void) {
    __asm__ volatile("movs r0, #4\n mov r1, lr\n tst r0, r1\n beq 1f\n mrs r0, psp\n b 2f\n1: mrs r0, msp\n"
                     "2: ldr r1, 3f\n msr msp, r1\n ldr r1, 4f\n bx r1\n .align 2\n3: .word spare_stack + 128\n4: .word fault_save");
}
__attribute__((alias("HardFault_Handler"))) void isr_hardfault(void), hard_fault(void);      // the names in the Pico SDK and in Hardwire's start.c

#ifdef HAS_REASONS
static const struct { uint32_t bit; const char *text; } reasons[] = {
    {1u << 0, "it jumped to an address where no code may run"},
    {1u << 1, "it read or wrote memory that is protected"},
    {1u << 3 | 1u << 4 | 1u << 11 | 1u << 12, "the stack does not point to RAM any more: too small, or overwritten"},
    {1u << 8, "it jumped to an address where there is no memory"},
    {1u << 9, "it read or wrote an address where there is nothing, or a peripheral without a clock"},
    {1u << 10, "it wrote to an address where there is nothing. That was a few instructions before the place shown"},
    {1u << 16, "it ran something that is not code"},
    {1u << 17, "it called an address whose lowest bit is 0: a wrong or empty function pointer"},
    {1u << 18, "it returned from an interrupt with a damaged stack"},
    {1u << 19, "it used the floating-point unit, which is switched off"},
    {1u << 20, "the stack overflowed"},
    {1u << 24, "it read or wrote a number at an address that is not a multiple of its size"},
    {1u << 25, "it divided by 0"},
};
#endif

static void line(void (*say)(const char *), const char *name, uint32_t value) {
    char text[12];
    for (int i = 9; i > 1; i--, value >>= 4) text[i] = "0123456789abcdef"[value & 15];
    text[0] = '0', text[1] = 'x', text[10] = '\n', text[11] = 0;
    say(name);
    say(text);
}

void fault_show(void (*say)(const char *)) {
    if (fault.saved != SAVED) return;
    fault.saved = 0;
    say("\n***** HARD FAULT *****\n");
#ifdef HAS_REASONS
    for (unsigned i = 0; i < sizeof reasons / sizeof *reasons; i++)
        if (fault.cfsr & reasons[i].bit) say("Reason: "), say(reasons[i].text), say("\n");
    if (fault.hfsr & 2) say("Reason: the table of interrupt functions could not be read\n");
    if (fault.address) line(say, "Address that it wanted: ", fault.address);
#endif
    if (fault.frame[LR]) {
        line(say, "Faulting instruction address (r15/pc): ", fault.frame[PC]);
        line(say, "Called from r14/lr: ", fault.frame[LR]);
        line(say, "r0: ", fault.frame[R0]);
        line(say, "r1: ", fault.frame[R1]);
        line(say, "r2: ", fault.frame[R2]);
        line(say, "r3: ", fault.frame[R3]);
        line(say, "xpsr: ", fault.frame[PSR]);
    } else {
        say("The place is not known: the stack was used up, so the registers could not be saved.\n");
    }
    line(say, "sp: ", fault.sp);
#ifdef HAS_REASONS
    line(say, "cfsr: ", fault.cfsr);
    line(say, "hfsr: ", fault.hfsr);
#endif
}
