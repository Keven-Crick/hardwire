# Check a sensor driver
When: sensor driver, I2C measurement, data ready, CRC, sensor timing, sensor readings

Look up the exact chip and board revision. Check the pins against the board facts and the wiring.
Prefer the manufacturer's driver and a matching example if the project allows dependencies.
For Arduino, build accepts libraries by name. For PlatformIO, put them in lib_deps in platformio.ini.
If you lack the datasheet or driver for a raw command, ask for it or flag the assumption.

## protocol: Check a measurement against the datasheet

- Trace startup, measurement and recovery separately. Check the power-up delay and the allowed commands in each state.
- Distinguish an I2C acknowledgement from a reply with data. Read only the documented number of bytes, after the required delay.
  Request the bytes before checking how many arrived. Check whether the command needs a STOP or a repeated START.
- Poll the documented ready flag when available. Bound the wait. Treat a sample that is still pending separately from a bus failure.
- Check frame length, byte order, signedness, checksum coverage, scaling and units before publishing a reading.
  Keep the time of the last valid sample when a read fails.

## test: Check the result without a physical board

- Compare decoding against a known frame and expected units from the manufacturer. Test a short frame, a corrupt checksum,
  a delayed sample and a disconnected sensor. Verify that none publishes a fresh reading.
- Build the final change for the requested board. Use the first compiler error and its notes to fix the cause, then rebuild.
  Keep the target and dependencies the same unless they caused the failure.
- Check what the virtual board actually models. Feeding example values to a dashboard tests the consumer only.
  Report the build, simulated checks and observations on a real device separately. Say which checks remain.
