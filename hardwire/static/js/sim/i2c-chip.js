// A chip on I2C that is a row of registers. The program writes the number of one, and then writes or reads from there on.
// A subclass says what is special about some of them, in get() and put().
export class I2cChip {
  values = new Uint8Array(256);
  at = 0;
  head = false; // the next byte is the number of a register

  start(isRead) {
    if (!isRead) this.head = true;
  }

  write(byte) {
    if (this.head) this.at = byte;
    else this.put(this.at++, byte);
    this.head = false;
  }

  read() {
    return this.get(this.at++) & 0xff;
  }

  get(register) {
    return this.values[register];
  }

  put(register, byte) {
    this.values[register] = byte;
  }
}
