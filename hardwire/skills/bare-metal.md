# Bare metal
When: registers, linker scripts, DMA, interrupts, assembly, crashes, SWD and JTAG, reading out flash, bus sniffing, datasheets, clocks, ADC, radio receive tuning

Registers: find("reg:esp32-s3 GPIO.OUT"), or by address find("reg:esp32-s3 0x60004004"). They come from the chip makers' own files. In the examples REG(address) is (*(volatile uint32_t *)(address)).
`elf.py diff a.elf b.elf` here means run("script", {"name": "bare-metal/elf.py", "args": ["diff", "a.elf", "b.elf"]}). Paths are relative to the folder of the chat. A script without arguments says how it is used. Where it wants an ELF file, the id of an artifact from build works too.

## registers: Read and write registers from C
A register is a number at a fixed address. Reading or writing it makes the hardware do something.

```c
#include <stdint.h>
#define REG(address) (*(volatile uint32_t *)(address))

void examples(void) {                                               // these are registers of an STM32F4
    REG(0x40023830) |= 1 << 3;                                      // RCC.AHB1ENR: set one bit, leave the others
    REG(0x40020c00) = (REG(0x40020c00) & ~(3u << 24)) | 1u << 24;   // GPIOD.MODER: write 1 into the two bits 25:24
    REG(0x40020c18) = 1 << 12;                                      // GPIOD.BSRR: pin 12 high. The zeros do nothing
    while (!(REG(0x40023800) & 1 << 1)) { }                         // RCC.CR: wait until bit 1 is 1
}
```

**Is the address right?** Let the compiler compare it with the chip maker's header. This adds nothing to the program:
```c
#include "soc/gpio_reg.h"
_Static_assert(GPIO_OUT_W1TS_REG == 0x60004008, "the header has another address");
```
In a .ino or .cpp file it is called static_assert. Or read the register right after a reset: it should hold the value that find shows as "After reset".

**It reads as 0, or nothing happens**
- The peripheral has no clock, or is held in reset. Switch it on first: RESETS.RESET on RP2040 and RP2350, RCC.AHB1ENR, APB1ENR and APB2ENR on STM32F4, SYSTEM.PERIP_CLK_EN0 on ESP32-S3 and C3, PCR on C6, DPORT.PERIP_CLK_EN on ESP32.
- The pin belongs to something else. Its function has to be chosen too: FUNCSEL (Raspberry Pi), IO_MUX and FUNCn_OUT_SEL_CFG (ESP32), MODER and AFRL (STM32).
- The register is locked. Look in the same block for a name with KEY or PROTECT.
- volatile is missing. The compiler then reads once and keeps the value, and a waiting loop never ends.

**Traps**
- `|=` reads, changes and writes. If an interrupt or the other core changes the register in between, that change is lost. Use the addresses that change single bits: W1TS and W1TC on ESP32, BSRR on STM32, OUTSET and OUTCLR on nRF52. On RP2040 and RP2350 every register, except in SIO, has copies at + 0x1000 (flip), + 0x2000 (set) and + 0x3000 (clear).
- Many status bits are cleared by writing a 1 to them. `STATUS |= 8` then clears all of them, because it writes back every 1 that it read. Write only the one you mean: `STATUS = 8`.
- Reading can change something. A UART gives each byte once; if a debugger shows the data register, the program misses that byte.
- Use uint32_t for every access. An RP2040 puts a single byte that you write into all four bytes of the register.
- An AVR has two addresses for a register: the I/O address for in, out and sbi, and that + 0x20 for pointers, lds and sts. With avr/io.h you don't have to care.

## start: Build a program without an SDK
`project.py` lists the chips. For one of them:
1. `project.py new stm32f4 blink` writes main.c, start.c and link.ld into the folder blink. The program blinks a pin and prints "tick". Each register in it has its name in a comment.
2. `project.py build stm32f4 blink` compiles all .c and .S files in that folder. It prints its commands, which you can put into a Makefile, the size, and the flash call that fits.

These programs ran in emulators and printed, but nobody has tried them on real boards yet.

**What happens before main().** start.c copies the start values of variables from flash to RAM, sets all other variables to 0, and switches the floating-point unit on. If a global variable has a wrong value at the start, or the first float crashes, look here.

**link.ld** says which memory there is and what goes where. Useful things to put into main.c:
```c
__attribute__((section(".noinit"))) volatile uint32_t restarts;         // keeps its value over a reset, but is random after power-on
__attribute__((section(".data.fast"), noinline)) int from_ram(int x) {  // is copied to RAM at the start and runs there
    return x * 3;
}
```
Without volatile the compiler leaves out the last thing you write before a reset, because it sees nobody who reads it. The second one brings the warning "setting incorrect section attributes", which does no harm. You need it for code that runs while the flash is being written.

**By chip**
- RP2040: the first 256 bytes of flash (boot2.S) set up the flash controller and need a check sum. project.py works it out.
- RP2350: the image needs five fixed words in its first 4 KB (image_def in main.c). After a reset every pin is cut off until you clear ISO in PADS_BANK0.
- ESP32, S3, C3, C6: the boot ROM copies the whole program to RAM, so it can have about 60 KB (ESP32) or 128 KB of code. It takes the place of the boot loader. There is no Wi-Fi and no FreeRTOS. To go back, flash any normal program.
- STM32F4: link.ld is for the smallest chips, with 256 KB of flash and 64 KB of RAM. Enter what yours has.
- ATmega328P: avr-gcc brings start code and linker script. There is only main.c.

**What the linker says**
- `region 'RAM' overflowed by 5120 bytes`: look for the largest with `elf.py big`, using a build that still fits.
- `undefined reference to '_sbrk'` or `'_write'`: malloc() or printf() want an operating system. Write _write(int file, char *text, int length) yourself, or print without printf.
- `undefined reference to 'memcpy'`: the compiler makes such calls by itself. This compiler has no library for your chip; project.py says where to get one that has.
- The program is empty or does nothing: KEEP is missing around .vectors, or the table isn't the first thing in flash. `elf.py size` shows the addresses.

## interrupts: Write an interrupt handler
**In the handler:** take the data, clear the flag, tell the main program, leave. **Don't** print, wait, allocate memory, or use I2C or SPI there. That waits for other interrupts, which can't run now, and the program hangs.

AVR, a clock in milliseconds:
```c
#include <avr/interrupt.h>
#include <avr/io.h>
#include <util/atomic.h>

volatile uint32_t ms;                                   // volatile: main() reads it again each time
ISR(TIMER1_COMPA_vect) { ms++; }                        // the hardware clears this flag by itself

void clock_start(void) {
    OCR1A = 15999;                                      // 16 MHz / 16000 = 1000 times per second
    TCCR1B = 1 << WGM12 | 1 << CS10;                    // begin again at OCR1A, no divider
    TIMSK1 = 1 << OCIE1A;
    sei();
}

uint32_t clock_ms(void) {
    uint32_t copy;
    ATOMIC_BLOCK(ATOMIC_RESTORESTATE) { copy = ms; }    // 4 bytes take 4 steps. An interrupt in between would mix old and new
    return copy;
}
```

RP2040 without an SDK, with start.c of project.py, which calls irq() for every interrupt:
```c
static volatile uint32_t ticks;

void irq(int number) {
    if (number != 0) return;                            // interrupt 0 is alarm 0 of the timer
    REG(0x40054034) = 1;                                // TIMER.INTR: clear the flag first, or the handler is called again at once
    REG(0x40054010) += 1000;                            // TIMER.ALARM0: 1000 us after the last alarm, so that no error adds up
    ticks++;
}

void ticks_start(void) {
    REG(0x40054010) = REG(0x40054028) + 1000;           // ALARM0 = TIMERAWL + 1000
    REG(0x40054038) = 1;                                // TIMER.INTE: let the alarm ask for an interrupt
    REG(0xE000E100) = 1 << 0;                           // NVIC: let interrupt 0 through
}
```

ESP32 with Arduino. The interrupt only wakes a task, which does the work:
```cpp
TaskHandle_t worker;
volatile uint32_t done, late;

void IRAM_ATTR on_timer() {                             // IRAM_ATTR: in RAM, because flash can't be read while it is being written
  BaseType_t woken = pdFALSE;
  vTaskNotifyGiveFromISR(worker, &woken);               // in an interrupt only functions with FromISR in their name are allowed
  if (woken) portYIELD_FROM_ISR();
}

void work(void *) {
  for (;;) {
    uint32_t n = ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    done = done + 1;                                    // here you may print, wait and use I2C
    if (n > 1) late = late + n - 1;                     // the work takes longer than the time between two interrupts
  }
}

void timer_start() {
  xTaskCreate(work, "work", 4096, nullptr, 10, &worker);
  hw_timer_t *timer = timerBegin(1000000);              // counts microseconds
  timerAttachInterrupt(timer, on_timer);
  timerRestart(timer);                                  // count from 0
  timerAlarm(timer, 1000, true, 0);                     // every 1000 us
}
```

**Traps**
- volatile doesn't make `x++` or a copy of several values safe. Block interrupts for that moment: ATOMIC_BLOCK on AVR, cpsid and cpsie on a Cortex-M. The ESP32, S3, RP2040 and RP2350 have two cores, and blocking stops only one: use portENTER_CRITICAL(&lock), or a spin lock of the Pico SDK.
- The handler runs twice for one event on a fast Cortex-M: the flag was cleared at the very end. Clear it first.
- ESP32: `Cache disabled but cached memory region accessed`: an interrupt used a function without IRAM_ATTR, or a constant in flash.
- ESP32 and S3: no float in an interrupt.
- On a virtual board that runs in QEMU this timer stops for good when it is one period late, at 1 or 10 ms very soon. Take esp_timer_start_periodic() there. A real chip catches up.

## dma: Receive and send without the CPU
DMA copies bytes between memory and a peripheral. For receiving, let it write in a circle: the CPU comes along when it has time and reads up to the place where the DMA is now.

RP2040, UART0 into a ring of 256 bytes:
```c
static volatile uint8_t ring[256] __attribute__((aligned(256)));    // it has to start at a multiple of its size, or the DMA writes elsewhere
static uint32_t tail;

void ring_start(void) {
    REG(0x4000f000) = 1 << 2;                   // RESETS.RESET + 0x3000: take the DMA out of reset
    while (!(REG(0x4000c008) & 1 << 2)) { }     // RESETS.RESET_DONE
    REG(0x40034048) = 1;                        // UART0.UARTDMACR: ask the DMA for every byte that comes in
    REG(0x50000000) = 0x40034000;               // DMA.CH0_READ_ADDR: UART0.UARTDR
    REG(0x50000004) = (uint32_t)ring;           // DMA.CH0_WRITE_ADDR
    REG(0x50000008) = 0xffffffff;               // DMA.CH0_TRANS_COUNT: 4 days at 115200 baud, then start it again
    REG(0x5000000c) = 21 << 15                  // DMA.CH0_CTRL_TRIG: UART0 RX sets the pace
                    | 1 << 10 | 8 << 6          // the write address goes round in 2^8 bytes
                    | 1 << 5 | 1;               // and counts up; start
}

int ring_read(void) {                           // -> the next byte, or -1
    if (tail == (REG(0x50000004) & 255)) return -1;     // the DMA will write there next
    uint8_t byte = ring[tail];
    tail = (tail + 1) & 255;
    return byte;
}
```
On the RP2350 the bits of CTRL_TRIG are in other places, UART0 RX is number 29, and TRANS_COUNT 0xf0000001 never ends. See find("reg:rp2350 DMA.CH0_CTRL_TRIG").

STM32F4, USART2 the same way. "DMA1 request mapping" in the reference manual says that it is stream 5, channel 4:
```c
void ring_start_stm32(uint8_t *ring, uint32_t size) {
    REG(0x40023830) |= 1 << 21;                 // RCC.AHB1ENR: clock for DMA1
    REG(0x40026090) = 0x40004404;               // DMA1.S5PAR: USART2.DR
    REG(0x40026094) = (uint32_t)ring;           // DMA1.S5M0AR
    REG(0x4002608c) = size;                     // DMA1.S5NDTR counts down to 0 and begins again. The next byte goes to ring[size - NDTR]
    REG(0x40026088) = 4 << 25 | 1 << 10 | 1 << 8 | 1;       // DMA1.S5CR: channel 4, memory address counts up, circular, on
    REG(0x40004414) |= 1 << 6;                  // USART2.CR3: ask the DMA for every byte
}
```
project.py's program only sends. To receive, set bit 2 (RE) in USART2.CR1 too, and give PA3 function 7 like PA2.

An AVR has no DMA. There an interrupt fills the ring:
```c
static volatile uint8_t data[64], head, tail;           // only the interrupt writes head, only the program writes tail. So no lock is needed
ISR(USART_RX_vect) {
    uint8_t byte = UDR0, next = (head + 1) & 63;
    if (next != tail) data[head] = byte, head = next;   // if the ring is full, the byte is lost
}
```

**ESP32:** use the driver. uart_driver_install(), i2s and spi_master do this inside. For your own buffers take heap_caps_malloc(size, MALLOC_CAP_DMA). One descriptor holds at most 4095 bytes.

**Traps**
- The ring is too small: at 115200 baud 256 bytes are full after 22 ms. If the CPU comes later, new bytes overwrite old ones and nothing tells you.
- The DMA can't reach all memory. STM32F4: not the 64 KB at 0x10000000. nRF52: only RAM, so a text constant in flash has to be copied first. ESP32: not every PSRAM address.
- Sending: the buffer must not change or disappear until the DMA is done. So don't take a local array.
- Chips with a data cache (STM32F7, H7): the CPU sees old data. Put the buffer into memory without cache, or clean the cache before sending and invalidate it before reading.

## assembly: Inline assembly
First look at what the compiler makes: `elf.py diff old.elf new.elf FUNCTION`, or objdump from `tools.py CHIP`. Often a built-in function is enough: __builtin_clz(), __builtin_bswap32(), __builtin_popcount().

Form: `__asm__ volatile("code" : outputs : inputs : what else it changes)`. %0 is the first operand, %1 the second.
- "=r" is an output, "r" an input, "+r" both, "i" a constant. Xtensa uses "a" for its registers, AVR "d" for r16 to r31, which ldi and andi need.
- "=&r": this output is written before all inputs have been read. Without the & the compiler may use one register for both, and the result is wrong only sometimes.
- "memory" if the code reads or writes memory that isn't an operand. "cc" if it changes the flags.
- volatile if it does more than calculate. Without it the compiler may remove or move it.

```c
#if defined(__AVR__)
static inline uint8_t swap_nibbles(uint8_t x) { __asm__("swap %0" : "+r"(x)); return x; }
#elif defined(__XTENSA__)                                   // ESP32, S2, S3
static inline uint32_t leading_zeros(uint32_t x) { uint32_t n; __asm__("nsau %0, %1" : "=a"(n) : "a"(x)); return n; }
#elif defined(__riscv)                                      // ESP32-C3, C6
static inline uint32_t high_word(uint32_t a, uint32_t b) { uint32_t h; __asm__("mulhu %0, %1, %2" : "=r"(h) : "r"(a), "r"(b)); return h; }
#elif __ARM_ARCH >= 7                                       // Cortex-M3 and up: add 1 to a number that an interrupt changes too
static inline uint32_t add_one(volatile uint32_t *p) {
    uint32_t value, failed;
    __asm__ volatile("1: ldrex %0, [%2]\n   adds %0, #1\n   strex %1, %0, [%2]\n   cmp %1, #0\n   bne 1b"
                     : "=&r"(value), "=&r"(failed) : "r"(p) : "cc", "memory");
    return value;
}
#else                                                       // Cortex-M0+: it has no ldrex, so block interrupts
static inline uint32_t add_one(volatile uint32_t *p) {
    uint32_t before, value;
    __asm__ volatile("mrs %0, primask\n cpsid i" : "=r"(before) : : "memory");
    value = ++*p;
    __asm__ volatile("msr primask, %0" : : "r"(before) : "memory");
    return value;
}
#endif
```

**A whole function** belongs into a .S file. For a Cortex-M:
```asm
    .syntax unified
    .thumb
    .global sum
    .thumb_func             // without this line a call from C ends in a hard fault: the address has to be odd
sum:                        // uint32_t sum(const uint32_t *p, uint32_t n): r0 = p, r1 = n, the result goes into r0
    movs  r2, #0
    cmp   r1, #0
    beq   2f
1:  ldm   r0!, {r3}
    adds  r2, r2, r3
    subs  r1, #1
    bne   1b
2:  mov   r0, r2
    bx    lr
```

**What a function may use without saving it:** Cortex-M r0 to r3 and r12. RISC-V a0 to a7 and t0 to t6. AVR r18 to r27, r30, r31, and r0; r1 has to be 0 when you leave. Xtensa: begin with `entry a1, 32`, end with `retw`; arguments are in a2 to a7, and a0 and a1 must stay as they are.

## cycles: Count clock cycles
One function for all chips:
```c
static inline uint32_t cycles(void) {
#if defined(__AVR__)
    return TCNT1;                                           // timer 1, 16 bits
#elif defined(__XTENSA__)
    uint32_t n; __asm__ volatile("rsr.ccount %0" : "=a"(n)); return n;
#elif defined(__riscv)
    uint32_t n; __asm__ volatile("csrr %0, 0x7e2" : "=r"(n)); return n;     // ESP32-C3 and C6 have their own. Others: csrr %0, mcycle
#elif __ARM_ARCH >= 7
    return REG(0xE0001004);                                 // DWT_CYCCNT
#else
    return ~REG(0xE000E018) & 0xFFFFFF;                     // Cortex-M0+: SysTick, 24 bits, counts down
#endif
}

static void cycles_start(void) {
#if defined(__AVR__)
    TCCR1A = 0;
    TCCR1B = 1;                                             // no divider
#elif defined(__riscv)
    __asm__ volatile("csrwi 0x7e0, 1\n csrwi 0x7e1, 1");    // count cycles; on
#elif __ARM_ARCH >= 7
    REG(0xE000EDFC) |= 1 << 24;                             // DEMCR.TRCENA
    REG(0xE0001000) |= 1;                                   // DWT_CTRL.CYCCNTENA
#elif defined(__arm__)
    REG(0xE000E014) = 0xFFFFFF;                             // SYST_RVR
    REG(0xE000E010) = 5;                                    // SYST_CSR: on, with the clock of the CPU, no interrupt
#endif
}
```
Arduino for ESP32 has ESP.getCycleCount(), the core for the Pico has rp2040.getCycleCount(). On an Uno timer 1 also belongs to the Servo library. A Cortex-M7 first needs REG(0xE0001FB0) = 0xC5ACCE55.

**Measure like this**
```c
uint32_t measure(void (*work)(void)) {
    uint32_t best = ~0u;
    for (int i = 0; i < 5; i++) {                           // the first round is slower, because the code still comes from flash
        uint32_t start = cycles(), nothing = cycles() - start;      // what the measuring itself takes
        start = cycles();
        work();
        uint32_t took = cycles() - start - nothing;
        if (took < best) best = took;
    }
    return best;
}
```
- Block interrupts while you measure, or take the smallest value as above.
- Subtracting unsigned numbers is right even if the counter ran over once in between. With 16 bits on an AVR that happens every 4 ms, so there the results have to be uint16_t.
- The compiler moves or removes code whose result nobody uses. Write the result into a volatile variable.
- An emulator doesn't count real cycles, except avr8js for the Uno. Measure speed on the real board.

**Exact pauses**
- AVR: `__builtin_avr_delay_cycles(20)` is exactly 20 cycles.
- Cortex-M and ESP32: read cycles() in a loop until the time is over. It is exact to about 10 cycles, if interrupts are blocked. Counting instructions doesn't work there, because flash, cache and bus add waiting time.
- To be exact to one cycle use hardware: PIO on RP2040 and RP2350, RMT or SPI on ESP32, a timer with DMA on STM32.

## binary: Why a program is big or behaves differently
build returns the artifact's id. All of these take it in place of a file name:
- `elf.py size ID`: flash and RAM of each section. Variables with a start value count twice, because that value is in flash.
- `elf.py big ID`: the largest functions and variables. `elf.py big ID printf` shows those with this word in their name.
- `elf.py diff OLD NEW`: what changed between two builds: size, code, start values, texts. Functions that only moved to another address are not listed.
- `elf.py diff OLD NEW loop`: the changed machine code of one function.
- `elf.py why firmware.map printf`: which file pulled it in, step by step back to your code. arduino-cli leaves the map file as SKETCH.ino.map in its build folder; elsewhere add the linker option -Wl,-Map=firmware.map.

**It got big**
- Printing a float. One Serial.println(x / 10.0, 1) in place of Serial.println(x) made a small sketch 1,420 bytes bigger on an Uno, and 560 to 760 bytes on ESP32 and Pico. Printing x / 10, a point and x % 10 took only 204 more on the Uno.
- iostream, regex, exceptions and std::function each bring a lot of library code. printf() is smaller.
- Tables in RAM: on an AVR even const data goes into RAM. Use PROGMEM and pgm_read_byte(), and F("text") for texts. On other chips it is enough to write const.
- A buffer that is much larger than needed. `big` shows it at once.

**It behaves differently, although the source is the same**
- Compare first: `diff` with the build that worked. An Arduino program for ESP32 always shows printBeforeSetupInfo(), because it prints the time of the build.
- Many functions changed: another compiler, core version or optimisation. Build with -v and compare the commands.
- It works with -O0 but not with -O2: a volatile is missing, a variable is used before it has a value, or something is written behind the end of an array. Turn on -Wall -Wextra and read the warnings.
- It breaks when you add an unrelated line: memory is overwritten. The new line only moved the victim. Look at what lies next to the variable that changes: `elf.py at ID 0x20001234`, and the one before it.
- A null pointer that doesn't crash: if nobody reads the value, the compiler removes the write, and the crash with it.

The ELF file has to be from the very same build as the program on the board. One changed line moves all addresses.

## crash-esp32: Guru Meditation on an ESP32
monitor recognises a crash and returns the reason, with function and line. For more, or for a text that the user sends:
- ESP32, S2, S3: there is a line `Backtrace: 0x400ee7df:0x3ffb20c0 0x400d169d:...`. Give the first number of each pair to `elf.py at ID 0x400ee7df 0x400d169d`. The first is the place, the next one called it, and so on.
- C3, C6, H2: there is no backtrace, only `Stack memory:`. Record it with monitor {"save": "crash.txt"}, then `elf.py stack ID crash.txt` finds the callers. `possibly` in front of one means that it's a guess and can be a leftover of an earlier call. Check in the source whether it really calls the function above it.

| It says | It means |
|---|---|
| LoadProhibited, StoreProhibited, Load or Store access fault | A bad pointer. EXCVADDR or MTVAL is the address. Near 0: a null pointer, and the number is the place inside the struct |
| InstrFetchProhibited, Instruction access fault | It jumped to a place without code: an empty function pointer, or a stack that was overwritten |
| IllegalInstruction | The same, or a function without a return value |
| IntegerDivideByZero | Only ESP32, S2, S3. A C3 or C6 doesn't stop: x / 0 gives -1 there |
| LoadStoreAlignment, LoadStoreError | A uint32_t at an odd address, or a single byte from IRAM |
| Interrupt wdt timeout | Interrupts were blocked for more than 300 ms, or a handler hangs |
| Task watchdog got triggered | A task ran for 5 s without a pause. Put vTaskDelay(1) into its loop |
| Cache disabled but cached memory region accessed | An interrupt used code or data in flash. See the section interrupts |
| Stack canary watchpoint triggered, Stack protection fault | The named task needs more stack: the third argument of xTaskCreate(), in bytes |
| Double exception | Only ESP32, S2, S3. Mostly a full stack, too: a function that calls itself without end, or a big array in a small task |
| assert failed: multi_heap..., CORRUPT HEAP | Something was written behind the end of a malloc() block, earlier and somewhere else |
| Brownout detector was triggered | The voltage dropped, mostly when Wi-Fi starts. Another cable, another USB port, a capacitor of 470 uF |

**On a virtual board that runs in QEMU** there are no watchdogs. A program that hangs or overwrites its stack simply goes silent there.

**It goes silent, without a message and without a restart.** With Arduino on a chip with one core (C3, C5, C6, H2, S2) no watchdog notices a task without a pause. If its priority is higher than that of loop(), it blocks everything. debug with halt and then registers shows where it hangs: give pc to `elf.py at ID`.

**It restarts without any message.** Look at the line `rst:0x... (...)` after the restart. 0x1: power was gone. 0x3, 0xc: the program restarted itself. 0x5: it came from deep sleep. 0x7, 0x8, 0x9, 0x10: a watchdog; the program hung, or overwrote so much that it couldn't even print. 0xf: brownout.

**To find memory that gets overwritten:** call heap_caps_check_integrity_all(true) in several places. The first one that complains lies behind the culprit. uxTaskGetStackHighWaterMark(NULL) says how many bytes of the stack were never used.

**The lines make no sense?** Then the ELF file is from another build. The crash prints `ELF file SHA256`, and its first characters have to fit the output of sha256sum for your ELF file.

## crash-arm: Hard fault on a Cortex-M, restarts on an AVR
A Cortex-M that crashes calls HardFault_Handler, which usually does nothing for ever. The board seems dead. To find the place:
1. `project.py new hardfault FOLDER` puts hardfault.c next to your code. It works with every SDK. In an Arduino sketch declare it with `extern "C" void fault_show(void (*say)(const char *));`.
2. Call `fault_show(say)` at the start, as soon as you can print. say is a function of yours that prints a text, such as `void say(const char *t) { Serial.print(t); }`.
3. Now the chip restarts after a crash and prints what happened. monitor adds function and line:
```text
***** HARD FAULT *****
Reason: it read or wrote an address where there is nothing, or a peripheral without a clock
Address that it wanted: 0xd0000004
Faulting instruction address (r15/pc): 0x080001c4
Called from r14/lr: 0x080001d1
```
Without monitor: `elf.py at ID 0x080001c4 0x080001cf`. Take 2 off the address in lr, because it points behind the call.

**With a debug probe** and no hardfault.c: stop the chip with debug and read the registers. If PC is in HardFault_Handler, read 8 words at the address in SP. They are r0, r1, r2, r3, r12, lr, pc and xpsr of the crash. If the handler has pushed something first, they come a few words later: look for a pc that lies in your code. Then read 0xE000ED28 (CFSR) and 0xE000ED38 (BFAR, the address).

| Bit of CFSR | Meaning |
|---|---|
| 25 | divided by 0. Only if CCR.DIV_0_TRP is on; otherwise x / 0 is 0 |
| 24 | a number at an address that is not a multiple of its size |
| 19 | float, but the unit is switched off |
| 17 | called an address with an even number: a wrong or empty function pointer |
| 16 | ran something that is not code |
| 12, 4 | the stack ran out of RAM |
| 10 | wrote to a wrong address a few instructions before the PC. REG(0xE000E008) \|= 2 makes it exact on a Cortex-M3 and M4 |
| 9 | read or wrote a wrong address. BFAR has it |
| 8, 0 | jumped to a wrong address |

A Cortex-M0, M0+ or M23 (RP2040, nRF51, STM32F0) has no CFSR. There the usual reasons are a null pointer, a uint32_t at an odd address, and a used-up stack.

**A used-up stack** often shows up somewhere else, because the variables below it are overwritten. On a Pico each core has only 2 to 4 KB. Large arrays don't belong into functions: make them static.

**AVR.** There is no crash message. A wrong jump or a used-up stack ends at address 0, so the program starts again without a reset. Print a line at the start of setup() to see it. Real resets leave a bit in MCUSR: 0 power, 1 reset pin, 2 brownout, 3 watchdog. An interrupt that is switched on but has no ISR() restarts the program too. On an Uno the stack shares 2048 bytes with all variables: `elf.py size ID` says how many those take. From 75 % on arduino-cli warns, and it is right.

## swd: Look into a chip over SWD or JTAG
With a debug probe you can stop a chip, read all of its memory and flash it, even if its program has crashed.

**You need** a probe: a Raspberry Pi Debug Probe or a second Pico with the debugprobe firmware, an ST-Link (also the one on Nucleo and Discovery boards), or a J-Link. The ESP32-S3, C3 and C6 have one inside: plug the cable into the socket that leads to the chip itself.

| Chip | Pins |
|---|---|
| STM32 | SWDIO PA13, SWCLK PA14 (STM32WB0: PA2 and PA3), GND, and NRST if you can reach it |
| RP2040, RP2350 | SWDIO, SWCLK, GND on the three pins marked DEBUG |
| nRF52 | SWDIO, SWCLK, GND |
| ESP32 | JTAG: TMS 14, TDI 12, TCK 13, TDO 15. It needs a probe that speaks JTAG |
| Second Pico as the probe | GP2 is SWCLK, GP3 is SWDIO |

Connect the grounds first. Keep the wires under 20 cm. The board needs its own power: most probes only measure the voltage.

**First steps**
1. `probe` lists the probe as a device. `find("board:...")` says whether debug works for this board.
2. debug {"action": "halt"}, then "registers", then {"action": "read", "address": "0x20000000", "count": 16}. "resume" lets the chip go on. To read or write a variable of a running program, leave out halt: then the chip stops only for that moment.
3. `elf.py at ID ADDRESS` turns PC and LR into function and line.

**In a terminal**
```text
openocd -f interface/cmsis-dap.cfg -f target/rp2040.cfg -c "init; halt; reg; mdw 0x20000000 16; resume; shutdown"
openocd -f board/esp32s3-builtin.cfg -c "init; halt; reg; resume; shutdown"
probe-rs info                                      which chip is there?
probe-rs read --chip STM32F407VG b32 0xE0042000 1  its id (DBGMCU.IDCODE)
arm-none-eabi-gdb firmware.elf -ex "target extended-remote :3333"     while openocd runs
```
In gdb: `bt` shows who called whom, `info locals` the variables, `watch counter` stops when counter changes, `x/16xw 0x20000000` shows memory.

With more than one board or probe plugged in, OpenOCD takes the first one with the right USB id. Name yours before init: `-c "adapter serial NUMBER"`, its USB serial number, on an Espressif chip the MAC address. debug does this by itself.

End with resume. An ESP32 that is still stopped when OpenOCD leaves doesn't go on: OpenOCD has used registers of the program for itself, and only it knows what was in them. Then reset the board. debug keeps OpenOCD running until the chip goes on, and flash, reset, dump and the like let it go on first.

**It doesn't connect**
- Swap SWDIO and SWCLK. Check the ground. Go slower: `-c "adapter speed 100"`, or `--speed 100`.
- The program uses the debug pins for something else, or sleeps. Hold reset while connecting: `probe-rs ... --connect-under-reset`, or `-c "reset_config srst_only connect_assert_srst"`. NRST has to be wired for that. An STM32WB0 can't do it. Its board card says what helps there.
- ESP32-S3, C3, C6: the program uses the USB pins (GPIO19 and 20; 18 and 19; 12 and 13). Hold BOOT while you plug it in.
- The chip is locked. An STM32 with read protection level 1 and an nRF52 with APPROTECT let you in only after their whole flash has been erased. The program is gone then, so ask the user first. Level 2 of an STM32 stays for ever.

**While the chip is halted** its watchdog may go on and restart it. STM32: set the bits in DBG.APB1_FZ (IWDG_STOP is bit 12). Motors and heaters keep their last state, so switch them off first.

## dump: Save or examine what is on a board
**Make a backup before the first flash.** Many boards come with a program that can't be downloaded anywhere.

dump {"path": "backup.bin"} reads the whole flash into a new file. With offset and size it reads a part. Do it twice and compare the sha256: if they differ, the wiring or the speed is bad. To bring it back: erase, then flash {"path": "backup.bin", "offset": "0x0"}, on an STM32 with "0x08000000" and on an STM32WB0 with "0x10040000". Without erase, what the newer program wrote stays where the backup is empty.

These do the same in a terminal:
```text
esptool --port PORT read-flash 0 ALL backup.bin                     esptool 4: read_flash
picotool save -a backup.uf2                                         the Pico has to be in its boot loader
avrdude -p m328p -c arduino -P PORT -b 115200 -U flash:r:backup.hex:i
st-flash read backup.bin 0x08000000 0x100000
openocd ... -c "init; halt; dump_image backup.bin 0x08000000 0x100000; shutdown"
```

**What is in it?**
- ESP32: `esptool image-info backup.bin` for the boot loader. The table of partitions is at 0x8000: 32 bytes for each, beginning with aa 50, then type, subtype, offset (4 bytes), size (4 bytes) and the name. The program is usually at 0x10000. The partition nvs holds the settings, often with the Wi-Fi password in plain text. So never pass a backup on.
- Cortex-M: the first word is the stack pointer (0x2000....), the second the address of the first function, with an odd number. If both look right, you have the beginning of a program.
- Texts say most about an unknown program: version, commands, file names. In a terminal: `strings -n 8 backup.bin`.
- To read the code itself, and to find out which registers it uses, see find("skill:reverse-engineering").

**The data looks wrong**
- All ff: that part is empty. All 00, or the same bytes again and again: the chip refuses, or the size is larger than the flash.
- ESP32, and it looks like noise from the first byte on: flash encryption is on. Only the chip itself can read it.
- An AVR with lock bits, an STM32 or nRF52 with read protection: reading is refused. See the section swd.

**A flash chip on its own board** (8 pins, names such as W25Q32): hold the processor in reset, so that both don't talk at the same time. Then a second board can read it over SPI: command 9f gives the maker and the size (ef 40 16 is a Winbond with 2^0x16 = 4 MB), command 03 and a 24-bit address read on and on. With a Pico and the pico-serprog firmware the program flashrom does it all. Check the voltage first: some of these chips take only 1.8 V.

## sniff: Watch a bus with a second board
A second Pico or ESP32 can listen to the wires of a bus. It only listens and disturbs nothing.

**1. Wire it.** Connect the grounds of both boards. Connect the lines of the bus to pins that follow each other: on a Pico from GP2 on, on an ESP32 for example from GPIO16 on.

| Bus | Lines | Take care |
|---|---|---|
| I2C | SCL, SDA | 5 V boards: use a level shifter or a divider. A Pico and an ESP32 take 3.3 V |
| SPI | SCK, MOSI, MISO, CS | Up to about 1 MHz. Slow the clock down in the program that you watch: SPI works at any lower speed |
| UART | TX and RX, each on its own pin | A 9-pin RS-232 plug has up to 15 V: take a MAX3232 |
| CAN | the RX pin of a transceiver such as SN65HVD230 | Never CANH or CANL directly. The transceiver's TX pin goes to 3.3 V, so that it stays silent |
| SDIO | CLK, CMD | Only the start, at 400 kHz. Afterwards it is much too fast |

**2. Load the sniffer** onto the second board: `project.py new sniffer sniffer`, then build {"path": "sniffer", "board": "pico"} and flash that one, not the board you watch.

**3. Record**
```text
monitor {"device": "...", "send": "2 4 500 10", "until": "SNIFF-END", "seconds": 15, "save": "bus.bin"}
```
The four numbers: first GPIO, how many pins, how many ms to record (up to 3000), and how many seconds to wait for the first change. Then make the watched board talk. Boards with a USB serial chip need "baud": 921600 too.

**4. Look:** `bus.py look bus.bin` says what each line does, which bus fits, and which call decodes it. The section decode helps to read the result.

**Limits.** Checked with an emulated Pico at 125 MHz: it looks every 72 ns, and needs about 200 ns for each change. I2C at 400 kHz, UART at 115200 baud, CAN at 500 kbit/s and SPI at 1 MHz were recorded without a mistake, SPI at 4 MHz was not. On an ESP32 it was only compiled. Its first line tells you how often it looks. The memory holds 50,000 changes on a Pico: about 2 KB of I2C traffic. Record a short time.

**Faster buses** need a logic analyzer. The small ones with 8 channels and 24 MHz work with the free program PulseView. bus.py reads its .csv and .vcd files too.

## decode: Work out UART, SPI, I2C, CAN and SDIO
You have a recording: a file from the sniffer, or a .csv or .vcd file of a logic analyzer. Begin with `bus.py look FILE`. It tries every bus on every line:
```text
2             390 changes, high when idle, shortest pulse 1.18 us
3              84 changes, high when idle, shortest pulse 1.25 us
This fits I2C: 21 bytes read. See it with: bus.py i2c FILE 2 3
```

**I2C:** `bus.py i2c FILE SCL SDA`
```text
   0.000977  write 0x68: 75 ...
   0.001025  read  0x68: 68 12
```
The chip with address 0x68 was asked for its register 0x75, and answered 68 12. The three dots mean that the next line follows without a stop. "no answer": nobody has this address. Common addresses: 3c and 3d screen (SSD1306), 68 clock (DS3231) or motion sensor (MPU-6050), 76 and 77 pressure (BMP280), 50 to 57 memory (24C32), 20 to 27 port expander, 48 to 4b ADC or temperature.

**SPI:** `bus.py spi FILE SCK MOSI MISO CS`, with - for a line that you don't have. The first byte is mostly the command. Flash chips: 9f who are you, 03 and 0b read, 02 write a page, 20 erase 4 KB, 05 are you done. Sensors: the highest bit of the first byte is often 1 for reading. Screens have one more line, D/C: low for a command. Record it too.

**UART:** `bus.py uart FILE LINE` works out the speed. If the text is wrong, give speed and form: `bus.py uart FILE 2 9600 8E1`. Many devices speak binary: look for a fixed first byte, a length, and a check sum at the end. Press one button, record, press another, and compare.

**CAN:** `bus.py can FILE LINE` finds the speed by the check sums. A car answers questions to 0x7DF with frames from 0x7E8 on. In all other frames find the meaning by changing one thing, such as a light, and seeing which byte changes.

**SDIO:** `bus.py sdio FILE CLK CMD` shows commands and answers. CMD5 means an SDIO chip such as a Wi-Fi module, CMD8 and ACMD41 an SD card. CMD52 reads or writes one register, CMD53 many bytes. The data lines are not decoded.

**None of these:** `bus.py pulses FILE LINE` lists the length of every pulse.
- Two lengths of pauses, equal pulses: the pause is the bit. 9 ms low and 4.5 ms high at the start is an infrared remote control (NEC).
- High for 0.4 us or 0.8 us, 1.25 us in all: addressable LEDs (WS2812). Too fast for the sniffer on most boards.
- 80 us low, 80 us high, then 50 us low before each bit: DHT11 or DHT22.
- 1 to 2 ms high every 20 ms: a servo.
- 480 us low, then pulses of 1 to 60 us: 1-Wire (DS18B20).

Write down what you find in a file of the project: line, speed, address, meaning of each byte, and which recording shows it.

## datasheet: From a PDF datasheet to a driver
**1. Get the facts out.** The user can attach the PDF. In a terminal `pdftotext -layout sensor.pdf` keeps the tables readable. Search it for these, and write them into a comment at the top of the driver, with page numbers:
- supply voltage and the highest voltage on the pins
- bus address or SPI mode, and the highest clock
- how long it needs after power-on, and for one measurement
- the register that holds a fixed id (WHO_AM_I, chip id)
- the order of bytes: high byte first or last. Signed or unsigned. How many bits, and at which end
- how raw numbers become units, and an example with numbers

Also look for the errata of the chip, and for the maker's own driver on GitHub. Its licence says whether you may use it.

**2. Read the id, nothing else.** If that works, power, wiring, address and byte order are right. If not, don't write any more code: watch the bus (section sniff).

**3. Keep bus and mathematics apart.** Then the mathematics can be tested without the chip. Here for the BMP280, which gives temperature as a raw number and has three factors in its memory:
```c
#include <stdint.h>

typedef int (*read_fn)(uint8_t reg, uint8_t *to, int count);        // -> 0 if it worked. The board supplies this one

int32_t bmp280_centi_degrees(int32_t raw, uint16_t t1, int16_t t2, int16_t t3) {        // data sheet, section 3.11.3
    int32_t a = (((raw >> 3) - ((int32_t)t1 << 1)) * t2) >> 11;
    int32_t b = (((((raw >> 4) - (int32_t)t1) * ((raw >> 4) - (int32_t)t1)) >> 12) * t3) >> 14;
    return ((a + b) * 5 + 128) >> 8;
}

int bmp280_read(read_fn read, int32_t *centi_degrees) {
    uint8_t id, d[6];
    if (read(0xD0, &id, 1) || id != 0x58) return -1;                // no answer, or another chip
    if (read(0x88, d, 6)) return -2;                                // the factors have their low byte first
    uint16_t t1 = d[0] | d[1] << 8;
    int16_t t2 = d[2] | d[3] << 8, t3 = d[4] | d[5] << 8;
    if (read(0xFA, d, 3)) return -3;                                // the measurement has its high byte first
    int32_t raw = (int32_t)d[0] << 12 | d[1] << 4 | d[2] >> 4;      // 20 bits, at the upper end
    *centi_degrees = bmp280_centi_degrees(raw, t1, t2, t3);
    return 0;
}
```

**4. Test with the example of the datasheet.** This one says: raw 519888 with 27504, 26435 and -1000 gives 25.08 degrees. Call bmp280_centi_degrees() with these numbers on a virtual board or on the PC. It has to return 2508. The same works for check sums: most datasheets show one with its result.

**5. Then the real thing.** Compare with something you know: room temperature, a second sensor, gravity (an acceleration sensor lying still shows 1 g on one axis). Warm it with a finger: does the value go the right way?

**Traps**
- An address such as 0xEC or 0xED is written with 8 bits. The libraries want 7 bits: divide by 2, so 0x76.
- Read all bytes of a value in one go. Otherwise the chip may put a new value in between, and you get half of each.
- `d[0] << 8 | d[1]` is never negative on a 32-bit chip. Store it in an int16_t first.
- On an AVR int has 16 bits: `d[0] << 12` is wrong there without (int32_t).
- Reserved bits: read the register, change your bits, write it back.
- Wait after a soft reset, as long as the datasheet says.
- For a microcontroller take its SVD file and not the PDF: `svd2regs.py` turns it into registers for find.

## clocks: Clocks, PLLs and overclocking
`clock.py` works out the register values: `clock.py pll rp2040 200`, `clock.py pll stm32f4 168 8`, `clock.py baud rp2040 125 115200`, `clock.py timer stm32f4 84 1000`.

A PLL multiplies the crystal to a high inner frequency and divides that. Both have limits, and clock.py keeps to them. The order is always the same: let the CPU run from another clock, set up the PLL, wait until it is stable, switch over. RP2040 without an SDK, 125 MHz from a crystal of 12 MHz:
```c
void clock_125mhz(void) {                       // the crystal runs already, see main.c of project.py
    REG(0x4000803c) = 0;                        // CLOCKS.CLK_SYS_CTRL: run from the reference clock meanwhile
    while (!(REG(0x40008044) & 1)) { }          // CLOCKS.CLK_SYS_SELECTED
    REG(0x4000e000) = 1 << 12;                  // RESETS.RESET + 0x2000: reset PLL_SYS,
    REG(0x4000f000) = 1 << 12;                  // and + 0x3000: let it go
    while (!(REG(0x4000c008) & 1 << 12)) { }
    REG(0x40028000) = 1;                        // PLL_SYS.CS: crystal / 1
    REG(0x40028008) = 125;                      // PLL_SYS.FBDIV_INT: 12 MHz * 125 = 1500 MHz
    REG(0x4002b004) = 1 << 5 | 1;               // PLL_SYS.PWR + 0x3000: switch it on
    while (!(REG(0x40028000) & 1u << 31)) { }   // PLL_SYS.CS: stable?
    REG(0x4002800c) = 6 << 16 | 2 << 12;        // PLL_SYS.PRIM: / 6 / 2 = 125 MHz
    REG(0x4002b004) = 1 << 3;                   // PLL_SYS.PWR + 0x3000: switch the dividers on
    REG(0x4000803c) = 1;                        // CLOCKS.CLK_SYS_CTRL: now run from PLL_SYS
}
```
Afterwards the serial port and everything else that uses this clock needs new dividers.

**How far?**

| Chip | By the datasheet | Beyond that |
|---|---|---|
| RP2040 | 133 MHz; 200 MHz at 1.15 V | 250 MHz runs on many boards. The flash often gives up first |
| RP2350 | 150 MHz | 250 to 300 MHz with more voltage |
| STM32F4 | 84 to 180 MHz by type, with the right number of flash wait states | a little more, but USB needs exactly 48 MHz |
| ESP32, S3 | 240, 160 or 80 MHz | not possible with the SDK |
| ESP32-C3, C6 | 160 or 80 MHz | not possible with the SDK |
| ATmega328P | 20 MHz at 4.5 V, 16 MHz at 3.8 V, 8 MHz at 2.4 V | 16 MHz at 3.3 V mostly works, but it is outside the limits |

Pico SDK: `vreg_set_voltage(VREG_VOLTAGE_1_20); sleep_ms(10); set_sys_clock_khz(250000, true);`. Raise the voltage first and the clock second. Going back it is the other way round. ESP32 with Arduino: `setCpuFrequencyMhz(80)` saves power; below 80 MHz Wi-Fi doesn't work.

**When it is too fast:** crashes at random places, wrong bytes from flash, USB that comes and goes, and all of it more often when it is warm. Go back one step and stay there. An overclocked chip is for experiments, not for something that has to run.

**Is the clock right?** Blink a pin once per second and compare 60 blinks with a watch. The RP2040 can measure its own clocks: CLOCKS.FC0_SRC and FC0_RESULT. An STM32F4 puts a clock on PA8 (RCC.CFGR, MCO1). A chip without a crystal is off by up to 10 % (ATmega328P) or 1 % (STM32): too much for USB, CAN, and sometimes for a serial port.

## adc: Better values from the ADC
**Noise.** One reading jumps by several steps. Take many and average them: 4 times as many readings give one more bit, as long as the readings really differ. For slow values average over 20 ms: that also removes the hum of a 50 Hz mains supply (16.7 ms for 60 Hz).
```c
uint32_t oversample(uint16_t (*read)(void), int more_bits) {    // 2 more bits from 16 readings, 4 more from 256
    uint32_t sum = 0;
    for (uint32_t i = 0; i < 1u << 2 * more_bits; i++) sum += read();
    return sum >> more_bits;
}
```

**The source is too weak.** Each reading draws a little charge. With more than about 10 kOhm in front the value is too low, and a channel shows something of the one before. Put 100 nF from the pin to ground, or read twice and drop the first.

**The reference moves.** A value is always a share of the reference. If that is the supply voltage, it changes with every load. Measure something known and work it out backwards. ATmega328P, the supply voltage in mV, without any wiring:
```c
uint16_t supply_mv(void) {
    ADMUX = 1 << REFS0 | 0x0E;                          // measure the inner 1.1 V against the supply voltage
    ADCSRA = 1 << ADEN | 7;                             // on, 16 MHz / 128 = 125 kHz
    _delay_ms(2);                                       // the 1.1 V need time
    ADCSRA |= 1 << ADSC;
    while (ADCSRA & 1 << ADSC) { }
    return 1125300UL / ADC;                             // 1100 mV * 1023. The 1.1 V are off by up to 10 %: measure once and correct the number
}
```
An STM32F4 has its reference measured in the factory: `3300 * *(uint16_t *)0x1FFF7A2A / reading_of_channel_17` is the supply in mV.

**Fast.** RP2040, 500,000 readings per second into a buffer, without the CPU doing more than fetching them:
```c
void adc_fast(uint16_t *to, uint32_t count) {           // GPIO26. The ADC needs its 48 MHz clock and has to be out of reset
    REG(0x4004c000) = 1;                                // ADC.CS: on
    while (!(REG(0x4004c000) & 1 << 8)) { }             // ready?
    REG(0x4004c008) = 1 << 24 | 1;                      // ADC.FCS: use the FIFO
    REG(0x4004c000) = 1 << 3 | 1;                       // ADC.CS: go on and on, channel 0
    while (count--) {
        while (REG(0x4004c008) & 1 << 8) { }            // FIFO empty?
        *to++ = REG(0x4004c00c);                        // ADC.FIFO
    }
    REG(0x4004c000) = 1;                                // stop
}
```

**By chip**
- ATmega328P: exact up to about 15,000 readings per second. With `ADCSRA = 1 << ADEN | 4` it does 77,000, with about 8 useful bits.
- RP2040: 12 bits, but about 8.7 useful ones. It jumps at 512, 1536, 2560 and 3584. On a Pico set GP23 high: the voltage regulator then makes less noise.
- ESP32: not straight, and unusable near 0 V and above about 3.1 V. Use analogReadMilliVolts(), which has the factory's correction in it. ADC2 (GPIO0, 2, 4, 12 to 15, 25 to 27) doesn't work while Wi-Fi is on.
- ESP32 continuous mode: we measured only 250,000 real readings per second at the driver's setting of 2 million. Each came 8 times.
- ESP32-C3: use only ADC1 (GPIO0 to 4). ADC2 gives wrong values on this chip.
- STM32F4: up to 2.4 million per second and ADC. A weak source needs a longer sampling time: ADC1.SMPR2.

## radio: Receive outside the Wi-Fi channels (ESP32-C6, S3)
This section is only about receiving. The bands around Wi-Fi belong to mobile networks and satellites, and emergency calls run there.

**What is possible.** The tuner in these chips reaches much further than the Wi-Fi channels, and the raw samples of its receiver can get to the CPU. The path for that was found by the project ESP-SDR (https://github.com/ESPARGOS/esp-sdr). Our own project builds on it: https://github.com/Keven-Crick/esp32-space-observatory. Both are GPL-3.0, so link to them, but don't copy their code into a project with another licence.

| Chip | Tuning range, measured | What was received |
|---|---|---|
| ESP32-C6 | 1777 to 2929 MHz | Starlink Direct to Cell on 1992.5 MHz, LTE and 5G towers, satellite radio on 2.33 GHz, Bluetooth LE |
| ESP32-S3 | 1830 to 2799 MHz | Bluetooth LE, Wi-Fi frames, the energy of LTE |
| ESP32 | 1784 to 2910 MHz | Wi-Fi, Bluetooth, the energy of LTE |

GPS, aircraft on 1090 MHz, FM and everything below 1.7 GHz are out of reach with any antenna. An RTL-SDR stick is the right tool there.

**Try it.** Download the ready-made firmware from the release page of the project: https://github.com/Keven-Crick/esp32-space-observatory/releases. There is one file for the Seeed XIAO ESP32-C6 and one for the ESP32-S3. Compare its SHA-256 with the list there. Make a backup first (section dump). Then:
```text
flash {"path": "esp32c6-space-observatory-v1.2.0-rx-only-merged.bin", "offset": "0x0"}
monitor {"send": "FSID", "seconds": 3}        chip, tuning, temperature
monitor {"send": "TXAUDIT", "seconds": 3}     has to say rx_only=1 and after_boot_blocked=0
```
Its page with the sky, the decoders and all commands are described in the README of the project.

**Good to know**
- The board holds about 1 ms of samples and needs 36 ms to send them over USB. For weak signals many such pieces are added up.
- The samples come as (I, -Q). Negate Q first, or the spectrum is mirrored.
- XIAO ESP32-C6: GPIO3 has to be low to power the antenna switch. GPIO14 low selects the antenna on the board, high the small socket. If a program leaves them open, 7 to 9 dB are lost.
- A line at every whole MHz that moves with the tuning is no signal. It comes from Wi-Fi nearby. Lines at multiples of 8 MHz come from the clocks of the board itself.
- A hump in the spectrum proves nothing. A decoded message with a right check sum does.
- The crystal is off by about 10 ppm (C6) to 30 ppm (S3): 20 to 60 kHz at 2 GHz. Measure it on an LTE tower.

**Receiving with the normal SDK,** inside the Wi-Fi channels: esp_wifi_set_promiscuous(true) with a callback hands over every frame on one channel. On a C6, esp_ieee802154_energy_detect() measures the level on the channels of Thread and Zigbee.

**Before you publish anything:** recordings and lists of cells show where the receiver stands. Decode only what is sent to everybody, never calls or messages.
