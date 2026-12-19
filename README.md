# Faster Minecarts (Bedrock Add-On v2.0.0)

A lightweight Minecraft Bedrock Edition behavior pack that turns vanilla rails into a full **High-Speed Rail (HSR)** network — complete with real-world Fuxing EMU speed tiers, 1D connected track radar, Automatic Train Protection (ATP), smooth global acceleration, and 100% vanilla compatibility for redstone machines.

## Features

* **Real-World Speed Presets (`/fm`)**: Switch global speed tiers live in-game (no cheats or Beta APIs required; saved persistently to the world):
  * `/fm normal` — **72 km/h** (`20.0 m/s`, `1.00 bpt`) — Pure native rail physics, zero teleport cruise.
  * `/fm cr200` *(Default)* — **160 km/h** (`44.4 m/s`, `2.22 bpt`) — CR200J operating speed; ideal for Realms and standard servers.
  * `/fm cr300` — **250 km/h** (`69.4 m/s`, `3.47 bpt`) — CR300AF/BF operating speed; sweet spot for self-hosted BDS servers.
  * `/fm cr400` — **350 km/h** (`97.2 m/s`, `4.86 bpt`) — CR400AF/BF operating speed; for high-performance servers.
  * `/fm cr450` — **400 km/h** (`111.1 m/s`, `5.56 bpt`) — CR450 operating speed; requires fast server chunk I/O.
  * `/fm status` — Show active speed preset.
* **1D Connected Rail Path Radar & ATP**: Traces connected tracks ahead across **all rail types** (`rail`, `golden_rail`, `detector_rail`, `activator_rail`) and **all dimensions** (Overworld, Nether, The End). Automatically applies kinematic braking before curves, 45° diagonal tracks, uphill/downhill slopes, V-shaped valleys, unpowered brake rails, and unloaded chunk boundaries — with zero interference from parallel tracks.
* **3-Second Pre-Launch Countdown & Smooth Acceleration**: On long straight mainlines (`>= 20` consecutive straight flat rails), holds regular `72 km/h` cruise for a 3-second flashing cockpit countdown (`倒数03秒` → `01秒`) before smoothly ramping up to HSR cruise with speed-scaled wind roar (`elytra.loop`). On twisty urban tracks, enforces gentle global acceleration and comfort braking with no false countdown spam.
* **Player-Only HSR & 100% Redstone-Safe Empty Carts**: Empty minecarts, mob minecarts, and utility minecarts stay at pure vanilla `0.4` (`8 m/s`) speed with vanilla bounce mechanics so redstone contraptions are never broken.
* **Terminal Anti-Rebound & Dismount Handbrake**: Player-occupied minecarts softly park at dead-end walls instead of bouncing backwards, and briefly lock against accidental hitbox pushes when a player dismounts.
* **Fixed-Width Cockpit Dashboard**: Constant-width Actionbar telemetry (`km/h`, `m/s`, `格/t`, preset/phase, forward track radar).

## Requirements

* **Minecraft Bedrock Edition `1.26.0+`** (uses stable `@minecraft/server@2.2.0` Custom Commands — **NO Beta APIs or Experimental toggles required**).
* Safe to add or remove anytime on existing worlds.

## License

This project is licensed under [Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International License](https://creativecommons.org/licenses/by-nc-sa/4.0/).

If you use or indirectly use our source code or copyrighted content, you must provide clear and visible attribution in your project.
