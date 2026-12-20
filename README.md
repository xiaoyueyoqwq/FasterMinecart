# Faster Minecarts

English | [简体中文](README.zh-CN.md)

A lightweight Minecraft Bedrock Edition behavior pack that upgrades vanilla rails into a full **High-Speed Rail** network, with Fuxing EMU speed tiers, 1D connected track radar, Automatic Train Protection anti-collision, Adaptive Cruise Control car-following and auto-coupling, and full vanilla compatibility for redstone contraptions.

## Features

* **Real-World Speed Presets via `/fm`**: Switch global speed tiers live in-game without cheats or Beta APIs. Requires Operator permission on local worlds, BDS, or Realms and persists across restarts:
  * `/fm normal` — **72 km/h**, `20.0 m/s` (`1.00 bpt`). Pure native rail physics, zero teleport cruise.
  * `/fm cr200` — **160 km/h**, `44.4 m/s` (`2.22 bpt`). Default preset, ideal for Realms and standard servers.
  * `/fm cr300` — **250 km/h**, `69.4 m/s` (`3.47 bpt`). Sweet spot for self-hosted BDS servers.
  * `/fm cr400` — **350 km/h**, `97.2 m/s` (`4.86 bpt`). For high-performance servers.
  * `/fm cr450` — **400 km/h**, `111.1 m/s` (`5.56 bpt`). Requires fast server chunk I/O.
  * `/fm status` — Show the active speed preset.
* **ATP Anti-Collision System**: Traces connected rails ahead across all minecart variants (`minecart`, `chest_minecart`, `hopper_minecart`, `tnt_minecart`) to detect oncoming head-on traffic and stationary blockages while ignoring adjacent parallel tracks. Automatically brakes and holds clear of contact, halting imminent oncoming empty or freight carts to prevent bounce-backs.
* **ACC Car-Following & Multi-Car Auto-Coupling**:
  * **Player Auto-Coupling**: Catching up to another player on the same line smoothly matches speed and locks onto their 3D trail at `1.85` blocks spacing, riding curves, slopes, and high-speed cruise together in formation.
  * **Slow Cart Following**: Catching up to non-player freight or mob carts maintains a safe powered-rail-compensated gap without bumping or disrupting redstone contraptions.
* **1D Track Radar & Smooth Urban Acceleration**: Supports all rail types (`rail`, `golden_rail`, `detector_rail`, `activator_rail`) across Overworld, Nether, and The End. Enforces smooth global acceleration and comfort braking on twisty urban tracks, triggers a 3-second flashing countdown with speed-scaled wind audio on long straight mainlines of at least 36 blocks, and tolerates short mixed-rail plain gaps while transitioning smoothly to power-lost coasting on unpowered plain stretches of 20 blocks or more.
* **Zero Idle Overhead & Redstone-Safe**: Empty, mob, and utility minecarts stay at vanilla `0.4` (`8 m/s`) speed with vanilla bounce mechanics. When no players are riding minecarts, the script performs zero entity queries and zero block lookups.
* **Signaling Dashboard**: Constant-width Actionbar telemetry showing `ATO`, `TP`, `ATP`, and `ACC` modes, forward status, and live speed.
* **Multi-Language Support**: Native Bedrock client localization covering English, Simplified Chinese, and Traditional Chinese, automatically matching each player's client language.

## Requirements

* **Minecraft Bedrock Edition `1.26.0+`** using stable `@minecraft/server@2.2.0` Custom Commands. **No Beta APIs or Experimental toggles required.**
* Declares `metadata.product_type: "addon"` to keep achievements enabled on survival worlds and Realms, and is safe to add or remove anytime.
* Install `.mcaddon` for standalone use to import both the behavior pack and the lightweight localization resource pack together. Server packs that already include `fm.*` keys in their own resource pack can install the BP-only `.mcpack`.

## License

This project is licensed under [Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International License](https://creativecommons.org/licenses/by-nc-sa/4.0/).

If you use or indirectly use our source code or copyrighted content, you must provide clear and visible attribution in your project.
