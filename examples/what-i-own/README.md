# Build from what you own

Two piles of five files, as somebody could have them lying around, and what agents built from the parts in them. The shops and orders are made up. The boards
in the photos are real.

## The first pile

| In [pile](pile) | |
|---|---|
| `Order CL-20817.pdf` | an order |
| `my boxes.xlsx` | somebody's own list of the boxes on their shelf |
| `Your order was delivered.eml` | a mail from a shop |
| `IMG_4471.jpg` | a receipt on a table |
| `IMG_4468.jpg` | six boards |

Codex, with GPT-6.2 Sol, got all five in one message:

> Here's everything I have lying around: an order, the list of my boxes, a mail, a receipt and a photo of my boards. Put it all into my parts, please. From
> memory I also have 4 passive buzzers, two SG90 servos and an Uno that I fried last year.

A minute later, all 32 kinds of parts were in the Hardware Explorer, every number right. The Uno is marked as broken there, and so is one of the two distance
sensors, because the list says "one is flaky".

> Now make me something nice for my desk, only from what I have.

That became the [night window](night-window): a moon, stars and a lake that glitters, on a small OLED. A knob sets the pace, and a button turns it into a guide
for breathing slowly. It took 111 seconds.

Then a new agent, in another folder, which had seen none of these files:

> Make me something fun for the kitchen.

It looked at the parts first and made the [egg watch](egg-watch): a timer with an egg that hatches when the time is up. That took 155 seconds.

Both programs and wiring plans are as the agents left them. They were tried on the virtual XIAO ESP32-C3. Nobody has built them with real parts yet.

## The pile in the film

These are the files from the launch film.

| In [pile-in-the-film](pile-in-the-film) | |
|---|---|
| `receipt.pdf` | a receipt |
| `order SP-7731.eml` | a mail from a shop |
| `drawers.xlsx` | somebody's own list of three drawers |
| `IMG_2291.jpg` | an Arduino kit |
| `notes.txt` | what is in the blue box in the garage, and "the uno in the photo is dead. fried it last summer :(" |

Again it was Codex with GPT-6.2 Sol, and it had never seen these files:

> This is everything I could find about the parts I own. Sort it out and put it in my inventory.

56 seconds later there were 33 entries. The Uno in the photo is marked as broken, because the note says so. The knob and the wires in the photo were in the
list of the drawers already, so they aren't counted twice. "Battery holder, three of them" became three.

Then a new agent, in an empty folder:

> I keep forgetting to water my plant. Make me something cute that tells me when it's thirsty. Only use what I own.

Three minutes later there was a [little plant on an OLED](plant-in-the-film). It smiles while the soil is moist, and says "Water me!" when it's dry. You teach it
once: press the button when the soil is ready for water, water the plant, and press again. It was tried on the virtual ESP32-S3-DevKitC-1, not with real parts.
A virtual board keeps what it has learned through a reset, but not when you load the page again.

## Try it

The files would go into your own parts list. This starts Hardwire with an empty one, and leaves yours alone:

```sh
hardwire --data pile-test
```

Start a new agent there, drag all five files of a pile into the chat at once, and say what you want. Reading the photos needs a model that can see. Without an
agent, drop the other files on the Hardware Explorer. It reads tables, orders and lists, but it doesn't understand "three of them".

To run one of the builds, start an agent in its folder with the virtual board named above, and let it flash the program. It needs the Arduino core `esp32:esp32`
and the library Adafruit SSD1306, and gets what is missing.

The photo of the kit is [Arduino Uno Kit](https://www.flickr.com/photos/redcctshirt/10192467575/) by redcctshirt, in the public domain
([CC0](https://creativecommons.org/publicdomain/zero/1.0/)). The photo of the six boards is by [Kleinesfilmröllchen](https://commons.wikimedia.org/wiki/File:Microcontroller_collection.jpg),
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Here it is scaled down. The agents had it in full size, but in another run the small one was
enough for them, too.
