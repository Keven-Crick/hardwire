// Makes rp2350js.js from a clone of https://github.com/c1570/rp2350js: node rp2350js.build.mjs CLONE, with esbuild in NODE_PATH or beside it.
//
// Four things are different from the original. The Arm processors are left out, because arm.wasm takes their place: what remains of them only has the
// methods that the other units call, and rp2.js says what those do. The boot ROM of the RP2040 is left out, because its licence doesn't let us pass it
// on. There is no code that reads files. And `mistakes` are corrected.
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { build } = createRequire(process.env.ESBUILD ?? import.meta.url)('esbuild');
const clone = resolve(process.argv[2]);
const commit = execFileSync('git', ['-C', clone, 'rev-parse', '--short=10', 'HEAD'], { encoding: 'utf8' }).trim();

const processor = (name) => `
export class ${name} {
  cycles = 0;
  waiting = false;
  interruptNMIMask = 0;
  pendingFault = -1;
  secure = true;
  mul64Scratch = { hi: 0, lo: 0 };
  constructor(chip, label, index) { Object.assign(this, { chip, label, coreIndex: index }); }
  ppb() { return this.chip.ppb.coreState[this.coreIndex]; }
  getCycles() { return this.cycles; }
  addCycles() {}
  setInterrupt() {}
  setTimerInterrupt() {}
  setSoftwareInterrupt() {}
  setOtherCore() {}
  reset() {}
}`;
const instead = [
  [/^\.\/cortex-m0-core$/, processor('CortexM0Core')],
  [/\/core$|^\.\/core$/, `${processor('CortexM33Core')}\nexport const Fault = { UsageFault: 0, MemManage: 1, BusFault: 2, Nmi: 3 };\nexport const NO_DCP_REG = 16;`],
  [/\/bootroms$/, `export const bootromB1 = []; export { bootrom_rp2350 } from ${JSON.stringify(`${clone}/src/bootroms/bootrom-rp2350.ts`)};`],
  [/\/load-firmware$/, 'export const loadFirmware = undefined;'],
  [/\/time$/, "export const formatTime = () => '';"],
];

// In which file, what is there, and what it has to be.
const mistakes = [
  [/dma_rp2350\.ts$/, 'CHn_CTRL_TRIG_WRITE_MASK = 0xffffff;', 'CHn_CTRL_TRIG_WRITE_MASK = 0x3ffffff;'], // the RP2350 has two bits more: swap bytes, add up a checksum
  // A program can ask for 49 GHz. From 2.1 GHz on that is a negative number in 32 bits, and then time goes backwards. The PLLs are specified up to 1.6 GHz.
  [/pll\.ts$/, '(refFreq * this.fbdiv) / postdiv', 'Math.min((refFreq * this.fbdiv) / postdiv, 1.6e9)'],
  [/pll_rp2350\.ts$/, '(refFreq * this.fbdiv) / ((this.postdiv1 || 1) * (this.postdiv2 || 1))', 'Math.min((refFreq * (this.fbdiv & 0xfff)) / ((this.postdiv1 || 1) * (this.postdiv2 || 1)), 1.6e9)'],
];

await build({
  stdin: {
    contents: `export { GPIOPinState } from './src/gpio-pin'; export { RP2040 } from './src/rp2040'; export { RP2350 } from './src/rp2350';
      export { USBCDC } from './src/usb/cdc'; export { BasePeripheral } from './src/peripherals/peripheral'; export { coprocessorExecute } from './src/cortex-m33/coprocessor';`,
    resolveDir: clone,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  target: 'es2022',
  outfile: fileURLToPath(new URL('rp2350js.js', import.meta.url)),
  legalComments: 'none',
  absWorkingDir: clone,
  banner: { js: `/*! rp2350js ${commit}, changed: see rp2350js.build.mjs | MIT | https://github.com/c1570/rp2350js | licence: rp2350js.LICENSE */` },
  plugins: [{
    name: 'instead',
    setup(b) {
      instead.forEach(([filter, contents], i) => {
        b.onResolve({ filter }, () => ({ path: String(i), namespace: 'instead' }));
        b.onLoad({ filter: new RegExp(`^${i}$`), namespace: 'instead' }, () => ({ contents, loader: 'ts', resolveDir: clone }));
      });
      for (const [filter, was, is] of mistakes) {
        b.onLoad({ filter }, ({ path }) => {
          const parts = readFileSync(path, 'utf8').split(was);
          if (parts.length !== 2) throw new Error(`${path} is different now. Is this still wrong? ${was}`);
          return { contents: parts.join(is), loader: 'ts' };
        });
      }
    },
  }],
});
