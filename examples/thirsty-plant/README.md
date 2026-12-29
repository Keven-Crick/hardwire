# A gadget for a thirsty plant

> I keep forgetting to water my plant. Make me something cute that tells me when it's thirsty.

That was all that each of four agents got, with an empty folder and the virtual XIAO ESP32-S3 as its board. When the first three were done, a real board was
plugged in, Waveshare's ESP32-S3-Touch-AMOLED-1.8, and the second message came:

> I love it! My real board is plugged in now. Put it on there, too. The soil sensor isn't connected yet.

Nobody helped. The programs and the wiring plans are as the agents left them, mistakes included.

![Four displays side by side, each with a plant that needs water. GPT-6.2 Sol in Codex: a small potted sprout with drooping leaves, "I'm thirsty!" Claude Opus 5.6 in Claude: a flower pot with a sad face, a tear and brown leaves, "Water me!" Gemini 4 Neon in Antigravity: a round face in tears with a sprout on its head, "WATER ME!" Grok 4.7 in Grok Build: a flower pot with a sad face and drooping leaves under an amber sky, "thirsty!"](../../docs/four-plants.png)

| | [GPT-6.2 Sol](gpt-6.2-sol), in Codex | [Claude Opus 5.6](claude-opus-5.6), in Claude | [Gemini 4 Neon](gemini-4-neon), in Antigravity | [Grok 4.7](grok-4.7), in Grok Build |
|---|---|---|---|---|
| It built | Sprout Scout | Plant buddy | Sprout | Thirsty plant buddy |
| Parts for the XIAO | soil sensor, colour display; 11 wires | soil sensor, round display, buzzer, button; 17 wires | soil sensor, round display, buzzer, button; 17 wires | soil sensor, round display, buzzer; 15 wires |
| When the soil gets dry | the leaves droop, "I'm thirsty!" | the leaves turn brown and hang, a tear, "Water me!", a sad little tune every two hours | the leaves turn brown, tears, "WATER ME!", a chirp every 15 seconds | the leaves droop, the sky turns amber, "thirsty!", a chirp every seven seconds |
| After watering | "Happy roots." | "Thank you!", among hearts | "YUM! WATER!" and "SO HAPPY!" | "happy", with a pink flower |
| The button | none | shows how much water is left. Held for two seconds, it learns what "well watered" is | pets it, and stops the chirping | none |
| Until it ran on the virtual board | 2:26 minutes, one build | 5:07 minutes, four builds | 4:36 minutes, one build (see below) | 6:11 minutes, three builds |
| Until it ran on the real board | 2:57 more, one build | 7:16 more, one build. Three of these minutes went into a copy of what was on the board before | 3:53 more, one build (see below) | not tried yet |
| What the real board shows without a sensor | a demo of both faces, which says so | "No sensor yet". A tap starts a demo of four moods | a demo, which says so. A finger changes the mood, or pets it | not tried yet |
| With a sensor there, at GPIO17 | nothing changes: it doesn't look for one | it finds it by itself | it goes on with its demo until you tap "TOUCH DEMO", and does so again after each restart | not tried yet |

The first three ran on 28 December 2026 on the same version of Hardwire, Grok a day later on a newer one. All had effort medium, and this is one run of each. Sol
had already run once on an earlier version, where 10 of its 87 steps failed, and so did the first build for the real board. Then we repaired Hardwire, and Sol
started again from nothing. Three earlier starts of Grok ended within about a minute, before it had written a file. So this doesn't tell you which model is better.

**Grok came last.** By then the programs of the other three were on its disk, as they come with Hardwire. While it searched for the driver of its display, it saw one
line of Opus's program and the names of these files. It opened none of them.

**The times.** By the clock, Neon needed 6:47 minutes for the first part. For 2:11 of them, other work on the same computer had stopped everything, so they
are taken out. Its second part still contains about a minute of that.

**The last row** is from the virtual AMOLED board, with the same files that ran on the real one. Nobody has put a sensor into real soil yet, and nobody has
reported how the touch screen and the sound do on the real board.

**What they had to repair.** Opus took a screenshot of its thirsty sprout and wrote: "The sad face works, but the wilted leaves look like a walnut. I'll make
them hang properly." Later it saw that an old "14%" covered its "Thank you!". Grok looked, too: "The thirsty screen works, but the frown reads as a tiny smile. I'll
redraw the mouth and droop the leaves so thirst is obvious."

<img src="../../docs/walnut.png" width="500" alt="Two round displays with the same sad flower pot. On the left, its leaves are a brown lump that looks like a walnut. On the right, two brown leaves hang from a stem.">

**What is a guess.** When a plant is thirsty depends on the pot, the soil and the sensor. In Sol's program you set it at the top, with `kWetMv` and `kDryMv`,
and in Grok's with `WET_MV` and `DRY_MV`. Opus's learns it when you hold the button after watering. Neon's takes `cal dry` and `cal wet` over the serial monitor.

This is how Sol's looked in Hardwire, after the first message:

![The chat: "I keep forgetting to water my plant. Make me something cute that tells me when it's thirsty." Below it, what GPT-6.2 Sol did and answered. Beside it, the gadget in 3D: a small colour display with a thirsty sprout, in a see-through case, and the soil sensor on its cable.](../../docs/plant.png)

## Try it

Start an agent in the folder of one of the four, with the virtual board of your choice, and let it flash the program. The slider beside the board waters the
plant. All of them need the Arduino core `esp32:esp32`, and these libraries:

| | On the XIAO ESP32-S3 | On the AMOLED board |
|---|---|---|
| GPT-6.2 Sol | `SproutScout`, with Adafruit ST7735 and ST7789 Library | `SproutScout`, with GFX Library for Arduino and Adafruit GFX Library |
| Claude Opus 5.6 | `plant_buddy`, with GFX Library for Arduino and Adafruit GFX Library. First copy `plant_buddy/wiring-xiao.json` over `wiring.json` | `plant_buddy_touch`, with the same libraries. The virtual board has no sound chip |
| Gemini 4 Neon | `sprout`, with Adafruit GC9A01A and Adafruit GFX Library | `sprout-amoled`, with GFX Library for Arduino |
| Grok 4.7 | `plant`, with GFX Library for Arduino | none |

Or give your own agent the same sentence, in an empty folder. It will come up with something else.

Two things are different from what the agents left: Opus had copied two fonts from the Adafruit GFX Library into its folders, and here its programs take them
from the library. And its copy of what was on our board isn't here.
