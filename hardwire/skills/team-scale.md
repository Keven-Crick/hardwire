# Team: split work among helpers
When: helpers, team, parallel, several agents, large projects, delegate, split, subagents, other models

Work alone while that is quick: a fix, a change, a program of one file. A helper knows nothing yet, so each part costs its explanation and its answer.

**Split** where parts don't wait for each other: a driver for each chip, the screens, the enclosure, the documentation. First settle what they share, such as the wiring plan and a header file with the functions, and write that yourself.

**A task says**
- the goal, and how to tell that it is reached
- which files are its own; no file has two owners
- what is settled: pins, libraries, the shared header
- what to answer with: what works, on which board it was tried, what is open

**Boards.** Each helper tries its part on a virtual board of its own. Only one agent at a time works with a real board: give it to one helper with device, or keep it yourself.

**Models.** Without model and effort a helper is like you. A simple part goes faster with a small model, and a fault that you can't find is worth a look by another one. find("verb:helper") lists them.

**Then it is your turn:** read what came back, put the parts together, build, and try the whole on the board before you say that it works.
