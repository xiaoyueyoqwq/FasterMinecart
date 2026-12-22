import * as mc from "@minecraft/server";

const {
    world,
    system,
    CommandPermissionLevel,
    CustomCommandParamType,
    CustomCommandStatus
} = mc;

const MSG_PREFIX = "[CTCS]";

console.info(`\u001b[32m${MSG_PREFIX} Release v2.2.3 - HSR + ATP Anti-Collision + Auto-Coupling + i18n Ready!\u001b[0m`);

// === i18n RawMessage Helpers ===
function tr(key, withArgs) {
    if (withArgs === undefined) return { translate: key };
    return { translate: key, with: withArgs };
}

function ctcsMsg(color, key, withArgs) {
    return {
        rawtext: [
            { text: `${color}${MSG_PREFIX} ` },
            tr(key, withArgs)
        ]
    };
}

function presetLabelRaw(p) {
    return p.labelKey ? { translate: p.labelKey } : { text: p.label };
}

// === Unit Conversion ===
// 1 block = 1 meter, 20 ticks = 1 second => 1 block/tick = 20 m/s = 72 km/h
const BPT_TO_KMH = 72;

// === Speed Presets (/fm <normal|cr200|cr300|cr400|cr450>) ===
// Real-world China Railway Fuxing EMU maximum operating speeds:
const PRESETS = {
    normal: {
        id: "normal",
        label: "Vanilla+",
        labelKey: "fm.preset.normal",
        hudCode: "NORM ",
        maxKmh: 72,              // 1.00 bpt (20.0 m/s), pure native rail physics, zero TP
        maxBpt: 1.0,
        useTp: false,
        accelPerTick: 0.022
    },
    cr200: {
        id: "cr200",
        label: "CR200",
        hudCode: "CR200",
        maxKmh: 160,             // 2.22 bpt (44.4 m/s), CR200J operating max — Realm-friendly
        maxBpt: 160 / BPT_TO_KMH,
        useTp: true,
        accelPerTick: 0.026
    },
    cr300: {
        id: "cr300",
        label: "CR300",
        hudCode: "CR300",
        maxKmh: 250,             // 3.47 bpt (69.4 m/s), CR300AF/BF operating max
        maxBpt: 250 / BPT_TO_KMH,
        useTp: true,
        accelPerTick: 0.032
    },
    cr400: {
        id: "cr400",
        label: "CR400",
        hudCode: "CR400",
        maxKmh: 350,             // 4.86 bpt (97.2 m/s), CR400AF/BF operating max
        maxBpt: 350 / BPT_TO_KMH,
        useTp: true,
        accelPerTick: 0.038
    },
    cr450: {
        id: "cr450",
        label: "CR450",
        hudCode: "CR450",
        maxKmh: 400,             // 5.56 bpt (111.1 m/s), CR450 operating max
        maxBpt: 400 / BPT_TO_KMH,
        useTp: true,
        accelPerTick: 0.044
    }
};

const PRESET_DP_KEY = "fm:preset";
const HUD_ACTIVE_TAG = "fm_hud_active";

let activePresetId = "cr200"; // Default: Realm-safe CR200 (160 km/h)
let hudEnabled = true;
let coupleAnyMode = false;    // Solo test toggle via /scriptevent fm:couple_any on|off (default: player-only)

function getActivePreset() {
    return PRESETS[activePresetId] || PRESETS.cr200;
}

function loadSavedPreset() {
    try {
        const saved = world.getDynamicProperty(PRESET_DP_KEY);
        if (typeof saved === "string" && PRESETS[saved]) {
            activePresetId = saved;
        }
    } catch {
        // Fallback to default
    }
}

function applyPreset(presetId) {
    const preset = PRESETS[presetId];
    if (!preset) return false;
    activePresetId = preset.id;
    try {
        world.setDynamicProperty(PRESET_DP_KEY, preset.id);
    } catch {
        // Ignore persistence errors
    }
    return true;
}

// === Safety, ATP & Coupling Constants ===
const PLAYER_SCAN_DISTANCE = 64;           // Covers full 58-block radar for oncoming/stationary carts
const MIN_LOOKAHEAD_STEPS = 40;            // Always scans past HSR_ENTRY_MIN_STRAIGHT (36 blocks) even at 72 km/h
const MAX_LOOKAHEAD_STEPS = 58;            // Covers full CR450 braking runway inside tick-distance=4 (64 blocks)

const SAFE_BUFFER_BLOCKS = 4;
const CART_SAFE_BUFFER_BLOCKS = 7;         // Larger ATP safety buffer behind oncoming, stationary, or braking carts
const BRAKE_DECEL_NATIVE = 0.08;           // Silky comfort braking curve for urban & native cruising
const BRAKE_DECEL_TP = 0.35;               // Kinematic braking curve while actively in TP high-speed cruise
const BRAKE_DECEL_TP_EMERG = 0.65;         // High-authority emergency TP braking for collision / braking lead cart
const COLLISION_PLAN_DECEL_NATIVE = 0.06;  // Conservative braking curve planner for cart-ahead hazards (native)
const COLLISION_PLAN_DECEL_TP = 0.20;      // Conservative braking curve planner for cart-ahead hazards (TP)
const MAX_SINGLE_TICK_BRAKE = 0.35;        // Smooth outside buffer; immediate full brake inside SAFE_BUFFER_BLOCKS

// Global smooth acceleration control (governs BOTH script boost AND vanilla powered-rail surges)
const ACCEL_GOVERN_MIN_SPEED = 0.32;       // Below 23 km/h allow crisp station launch without throttling
const GLOBAL_ACCEL_URBAN = 0.012;          // ~17 km/h/s on twisty urban short straights (< 24 blocks)
const GLOBAL_ACCEL_MAINLINE = 0.022;       // ~32 km/h/s on open straight tracks (>= 24 blocks)

const CRUISE_ENGAGE_SPEED = 0.35;          // Minimum speed before regular cruise kicks in
const REGULAR_CRUISE_BPT = 1.00;           // 72 km/h regular cruise held during 3s pre-HSR countdown
const HSR_COUNTDOWN_TICKS = 60;            // 3.0s (60 ticks) flashing countdown before HSR ramp-up
const HSR_ENTRY_MIN_STRAIGHT = 36;         // Minimum straight blocks ahead required to start HSR countdown
const HSR_COUNTDOWN_MIN_STRAIGHT = 24;     // Abort countdown if straight runway shrinks below 24 blocks
const HSR_ENTRY_MIN_SPEED = 0.75;          // Must already be cruising solidly before entering countdown
const HSR_ENTRY_STABLE_TICKS = 15;         // Must stay on stable straight track for 0.75s before countdown starts
const HSR_ABORT_COOLDOWN_TICKS = 20;       // 1.0s cooldown after an aborted countdown
const TP_HANDOFF_SPEED = 0.90;

// Unpowered plain-rail power-loss detection (mixed-rail friendly)
const UNPOWERED_RAIL_THRESHOLD = 20;       // >= 20 consecutive plain rails triggers "power lost" coasting
const POWER_LOST_UNSAFE_SPEED = 0.45;      // Above ~32.4 km/h (> vanilla 0.40 bpt), keep ATP safety braking active
const POWER_LOST_TP_DECEL = 0.12;          // Smooth coast-down deceleration when losing power during TP cruise
const POWER_LOST_TP_EXIT = 0.42;           // Seamless TP-to-native handoff speed while coasting without power

const TARGET_SPEED_CURVE = 0.30;           // 90° curves, 45° diagonal zigzags, misaligned junctions
const TARGET_SPEED_VALLEY = 0.28;          // V-shaped / U-shaped downhill -> uphill transitions
const TARGET_SPEED_UPHILL_POWERED = 0.34;  // Active golden_rail uphill (+0.06 boost => ~0.40 < 0.51 threshold)
const TARGET_SPEED_UPHILL = 0.42;          // Unpowered uphill (preserves climb momentum while < 0.51)
const TARGET_SPEED_DOWNHILL = 0.36;        // Downhill crest & descent
const TARGET_SPEED_STATION = 0.35;         // Unpowered golden_rail brake rail
const TARGET_SPEED_PLAYER_WALL = 0.14;     // Player-occupied cart gentle crawl into terminal wall or obstacle
const TARGET_SPEED_UNLOADED = 0.55;        // Approaching unloaded chunk boundary (ATP auto slow-down)

// Anti-Collision & Auto-Coupling tuning
const COLLISION_STOP_STEP = 4;             // Hold cleanly ~4 blocks clear of stationary obstacle cart
const COLLISION_STOP_EUCLID = 4.20;        // Euclidean trigger guard for stationary obstacle
const ONCOMING_STOP_STEP = 5;              // Extra margin for head-on oncoming carts (closing speed)
const ONCOMING_STOP_EUCLID = 5.50;         // Euclidean trigger guard for oncoming carts
const ACC_TARGET_GAP = 4.5;                // Target following distance behind non-player slow carts
const ACC_SLOW_EUCLID = 3.2;               // Crawl-cushion radius behind non-player slow carts
const ACC_PAUSE_EUCLID = 2.25;             // Temporary full pause radius (auto-resumes once gap > 2.85)
const COUPLE_GAP_BLOCKS = 1.85;            // Visual coupled car spacing (0.87 clear of 0.98 hitboxes, safe on 90° curves)
const COUPLE_ENGAGE_STEP = 3;              // Rail-step distance to engage virtual coupling
const COUPLE_ENGAGE_EUCLID = 3.6;          // Max 2D distance to engage virtual coupling
const COUPLE_MAX_DETACH_ERR = 10.0;        // Auto-detach if lead car teleports/jumps away
const MAX_TRAIL_ARC_LENGTH = 32.0;         // 3D arc-length history kept per lead cart

const MIN_BRAKE_SPEED = 0.04;
const DISMOUNT_HOLD_TICKS = 35;            // ~1.75s handbrake & anti-push grace window on player dismount
const DISMOUNT_CLEAR_DISTANCE = 1.65;      // Release non-wall dismount handbrake once player steps clear

// === Rail Metadata Tables ===
const RAIL_TYPES = new Set([
    "minecraft:rail",
    "minecraft:golden_rail",
    "minecraft:detector_rail",
    "minecraft:activator_rail"
]);

const AIR_TYPES = new Set([
    "minecraft:air",
    "minecraft:cave_air",
    "minecraft:void_air"
]);

const DIR_NAME_TO_ID = {
    north_south: 0,
    east_west: 1,
    ascending_east: 2,
    ascending_west: 3,
    ascending_north: 4,
    ascending_south: 5,
    south_east: 6,
    south_west: 7,
    north_west: 8,
    north_east: 9
};

const RAIL_EXITS = [
    [[0, 0, -1], [0, 0, 1]],   // 0: north_south
    [[-1, 0, 0], [1, 0, 0]],   // 1: east_west
    [[-1, 0, 0], [1, 1, 0]],   // 2: ascending_east (+X high)
    [[-1, 1, 0], [1, 0, 0]],   // 3: ascending_west (-X high)
    [[0, 1, -1], [0, 0, 1]],   // 4: ascending_north (-Z high)
    [[0, 0, -1], [0, 1, 1]],   // 5: ascending_south (+Z high)
    [[0, 0, 1], [1, 0, 0]],    // 6: south_east
    [[0, 0, 1], [-1, 0, 0]],   // 7: south_west
    [[0, 0, -1], [-1, 0, 0]],  // 8: north_west
    [[0, 0, -1], [1, 0, 0]]    // 9: north_east
];

const ASCENDING_VEC = {
    2: [1, 0],
    3: [-1, 0],
    4: [0, -1],
    5: [0, 1]
};

// Per-cart telemetry, trail, countdown, TP cruise, wall-stop, collision-hold, coupling & dismount state
const cartStates = new Map();
// Lightweight position-delta velocity tracker for ALL nearby minecarts (empty/mob/freight/player) in Pass 0
const nearbyCartTrack = new Map();
// Tracks only carts currently ridden or in temporary dismount handbrake / push-lock (zero-overhead idle fast path)
const activeHeldCarts = new Set();

// Per-player wind-roar audio state: playerId -> { tier, lastPlayTick }
const windSoundStates = new Map();
const WIND_RETRIGGER_TICKS = 140;

function getWindTier(kmh) {
    if (kmh < 95) return 0;
    if (kmh < 150) return 1;
    if (kmh < 240) return 2;
    if (kmh < 340) return 3;
    return 4;
}

const WIND_TIER_PARAMS = {
    1: { volume: 0.35, pitch: 0.90 },
    2: { volume: 0.55, pitch: 1.10 },
    3: { volume: 0.72, pitch: 1.30 },
    4: { volume: 0.90, pitch: 1.50 }
};

function stopPlayerWindSound(player) {
    const ws = windSoundStates.get(player.id);
    if (!ws || ws.tier === 0) return;
    windSoundStates.delete(player.id);
    try {
        player.runCommand("stopsound @s elytra.loop");
    } catch {
        // Ignore if player left
    }
}

function updateRidersWindSound(playerRiders, kmh, tick, activeWindPlayers) {
    const tier = getWindTier(kmh);
    for (const rider of playerRiders) {
        if (tier === 0) {
            stopPlayerWindSound(rider);
            continue;
        }
        activeWindPlayers.add(rider.id);
        const ws = windSoundStates.get(rider.id);
        const needPlay = !ws || ws.tier !== tier || (tick - ws.lastPlayTick >= WIND_RETRIGGER_TICKS);
        if (needPlay) {
            try {
                if (ws && ws.tier > 0) {
                    rider.runCommand("stopsound @s elytra.loop");
                }
                const params = WIND_TIER_PARAMS[tier];
                rider.playSound("elytra.loop", {
                    volume: params.volume,
                    pitch: params.pitch
                });
                windSoundStates.set(rider.id, { tier, lastPlayTick: tick });
            } catch {
                // Ignore sound errors
            }
        }
    }
}

function playRiderSound(playerRiders, soundId, volume, pitch) {
    for (const rider of playerRiders) {
        try {
            rider.playSound(soundId, { volume, pitch });
        } catch {
            // Ignore
        }
    }
}

function notifyRiders(playerRiders, msg) {
    for (const rider of playerRiders) {
        try {
            rider.sendMessage(msg);
        } catch {
            // Ignore
        }
    }
}

function playCountdownBeep(playerRiders, isLaunch) {
    if (isLaunch) {
        playRiderSound(playerRiders, "note.chime", 0.40, 1.50);
    } else {
        playRiderSound(playerRiders, "note.hat", 0.30, 1.25);
    }
}

// === Register Native Custom Command: /fm <normal|cr200|cr300|cr400|cr450|status> ===
const OP_COMMAND_LEVELS = new Set([
    CommandPermissionLevel.GameDirectors,
    CommandPermissionLevel.Admin,
    CommandPermissionLevel.Host,
    CommandPermissionLevel.Owner
]);

function checkSourceOperator(entity) {
    if (!entity || entity.typeId !== "minecraft:player") {
        return { checked: true, isOp: true };
    }
    let checked = false;
    try {
        if (entity.playerPermissionLevel !== undefined) {
            checked = true;
            const permEnum = mc.PlayerPermissionLevel;
            if (
                (permEnum && entity.playerPermissionLevel === permEnum.Operator) ||
                entity.playerPermissionLevel === 2 ||
                entity.playerPermissionLevel === "Operator"
            ) {
                return { checked: true, isOp: true };
            }
        }
    } catch {
        // Property may be unavailable in restricted context
    }
    try {
        if (entity.commandPermissionLevel !== undefined) {
            checked = true;
            if (OP_COMMAND_LEVELS.has(entity.commandPermissionLevel)) {
                return { checked: true, isOp: true };
            }
        }
    } catch {
        // Property may be unavailable in restricted context
    }
    return { checked, isOp: false };
}

system.beforeEvents.startup.subscribe(({ customCommandRegistry }) => {
    customCommandRegistry.registerEnum("fm:preset", ["normal", "cr200", "cr300", "cr400", "cr450", "status"]);

    customCommandRegistry.registerCommand(
        {
            name: "fm:fm",
            description: "fm.cmd.desc",
            // Use Any + explicit operator check so Realm Operators work reliably (even when cheats are off),
            // since Realms assigns GameDirectors (not Admin) and can restrict commandPermissionLevel when cheats are disabled.
            permissionLevel: CommandPermissionLevel.Any,
            optionalParameters: [{ type: CustomCommandParamType.Enum, name: "fm:preset" }],
            cheatsRequired: false
        },
        (origin, presetArg) => {
            const arg = presetArg === undefined || presetArg === null
                ? "status"
                : String(presetArg).trim().toLowerCase();

            const replySender = (rawMsg, plainFallback) => {
                system.run(() => {
                    const src = origin.sourceEntity;
                    if (src && typeof src.sendMessage === "function") {
                        try { src.sendMessage(rawMsg); } catch {}
                    } else if (plainFallback) {
                        console.info(plainFallback);
                    }
                });
            };

            if (arg === "status" || arg === "") {
                const p = getActivePreset();
                replySender(
                    ctcsMsg("§b", "fm.cmd.status", { rawtext: [presetLabelRaw(p), { text: p.id }, { text: String(p.maxKmh) }] }),
                    `${MSG_PREFIX} Active preset: ${p.label} (${p.id}, ${p.maxKmh} km/h)`
                );
                return { status: CustomCommandStatus.Success };
            }

            if (!PRESETS[arg]) {
                replySender(
                    ctcsMsg("§c", "fm.cmd.unknown"),
                    `${MSG_PREFIX} Unknown preset. Usage: /fm normal | cr200 | cr300 | cr400 | cr450 | status`
                );
                return { status: CustomCommandStatus.Failure };
            }

            const src = origin.sourceEntity;
            const perm = checkSourceOperator(src);
            if (perm.checked && !perm.isOp) {
                replySender(
                    ctcsMsg("§c", "fm.cmd.no_perm"),
                    `${MSG_PREFIX} Permission denied: only operators can switch the global speed preset.`
                );
                return { status: CustomCommandStatus.Failure };
            }

            const target = PRESETS[arg];
            system.run(() => {
                if (!perm.checked) {
                    const deferredPerm = checkSourceOperator(src);
                    if (!deferredPerm.isOp) {
                        if (src && typeof src.sendMessage === "function") {
                            try { src.sendMessage(ctcsMsg("§c", "fm.cmd.no_perm")); } catch {}
                        }
                        return;
                    }
                }
                applyPreset(arg);
                console.info(`${MSG_PREFIX} Preset switched to ${target.label} (${target.id}, ${target.maxKmh} km/h)`);
                world.sendMessage(
                    ctcsMsg("§b", "fm.cmd.switched", { rawtext: [presetLabelRaw(target), { text: String(target.maxKmh) }] })
                );
            });

            return { status: CustomCommandStatus.Success };
        }
    );
});

world.afterEvents.worldLoad.subscribe(() => {
    loadSavedPreset();
    const p = getActivePreset();
    console.info(`${MSG_PREFIX} Loaded preset: ${p.label} (${p.id}, ${p.maxKmh} km/h)`);
});

world.afterEvents.playerSpawn.subscribe(({ player }) => {
    try {
        if (player.hasTag(HUD_ACTIVE_TAG)) {
            player.removeTag(HUD_ACTIVE_TAG);
        }
        player.runCommand("stopsound @s elytra.loop");
        windSoundStates.delete(player.id);
    } catch {
        // Ignore
    }
});

// Optional control via /scriptevent (automation & solo coupling test toggle)
system.afterEvents.scriptEventReceive.subscribe((ev) => {
    const { id, message } = ev;
    const msg = (message || "").trim().toLowerCase();

    if (id === "fm:preset" && PRESETS[msg]) {
        applyPreset(msg);
        const target = getActivePreset();
        world.sendMessage(
            ctcsMsg("§b", "fm.cmd.switched", { rawtext: [presetLabelRaw(target), { text: String(target.maxKmh) }] })
        );
    } else if (id === "fm:hud") {
        if (msg === "on" || msg === "true" || msg === "1") {
            hudEnabled = true;
            world.sendMessage(ctcsMsg("§a", "fm.cmd.hud_on"));
        } else if (msg === "off" || msg === "false" || msg === "0") {
            hudEnabled = false;
            world.sendMessage(ctcsMsg("§e", "fm.cmd.hud_off"));
        }
    } else if (id === "fm:couple_any") {
        if (msg === "on" || msg === "true" || msg === "1") {
            coupleAnyMode = true;
            console.info(`${MSG_PREFIX} couple_any=ON (solo test mode: allow coupling moving non-player carts)`);
            world.sendMessage(ctcsMsg("§a", "fm.cmd.couple_any_on"));
        } else if (msg === "off" || msg === "false" || msg === "0") {
            coupleAnyMode = false;
            console.info(`${MSG_PREFIX} couple_any=OFF (player-occupied carts only)`);
            world.sendMessage(ctcsMsg("§e", "fm.cmd.couple_any_off"));
        } else {
            world.sendMessage(ctcsMsg("§c", "fm.cmd.couple_any_usage"));
        }
    }
});

function safeGetBlock(dim, x, y, z) {
    try {
        return dim.getBlock({ x, y, z });
    } catch {
        return undefined;
    }
}

function isSolidObstacle(block) {
    return Boolean(block && !AIR_TYPES.has(block.typeId) && !RAIL_TYPES.has(block.typeId));
}

function getRailInfo(dim, x, y, z) {
    const block = safeGetBlock(dim, x, y, z);
    if (!block || !RAIL_TYPES.has(block.typeId)) return null;

    let rawDir;
    try {
        rawDir = block.permutation.getState("rail_direction");
    } catch {
        return null;
    }

    const dir = typeof rawDir === "number" ? rawDir : DIR_NAME_TO_ID[rawDir];
    if (dir === undefined || dir < 0 || dir > 9) return null;

    let isPoweredGolden = false;
    let isUnpoweredGolden = false;
    if (block.typeId === "minecraft:golden_rail") {
        try {
            const dataBit = block.permutation.getState("rail_data_bit");
            isPoweredGolden = dataBit === true || dataBit === 1;
            isUnpoweredGolden = !isPoweredGolden;
        } catch {
            isPoweredGolden = false;
            isUnpoweredGolden = false;
        }
    }

    return {
        x,
        y,
        z,
        dir,
        isPoweredGolden,
        isUnpoweredGolden,
        isCurve: dir >= 6 && dir <= 9,
        isSlope: dir >= 2 && dir <= 5,
        isFlatStraight: dir === 0 || dir === 1
    };
}

function findCurrentRail(dim, loc) {
    const bx = Math.floor(loc.x);
    const by = Math.floor(loc.y);
    const bz = Math.floor(loc.z);

    const direct =
        getRailInfo(dim, bx, by - 1, bz) ||
        getRailInfo(dim, bx, by, bz) ||
        getRailInfo(dim, bx, by + 1, bz);
    if (direct) return direct;

    const offX = loc.x - (bx + 0.5);
    const offZ = loc.z - (bz + 0.5);
    const stepX = offX >= 0 ? 1 : -1;
    const stepZ = offZ >= 0 ? 1 : -1;

    const candidates = Math.abs(offX) >= Math.abs(offZ)
        ? [[bx + stepX, bz], [bx, bz + stepZ]]
        : [[bx, bz + stepZ], [bx + stepX, bz]];

    for (const [cx, cz] of candidates) {
        const rail = getRailInfo(dim, cx, by, cz) || getRailInfo(dim, cx, by - 1, cz);
        if (rail) return rail;
    }

    return null;
}

function getPlayerRiders(cart) {
    try {
        const rideable = cart.getComponent("minecraft:rideable");
        if (!rideable) return [];
        const riders = rideable.getRiders();
        if (!riders || riders.length === 0) return [];
        return riders.filter((r) => r.typeId === "minecraft:player");
    } catch {
        return [];
    }
}

function isPlainRail(rail) {
    return Boolean(rail && !rail.isPoweredGolden && !rail.isUnpoweredGolden);
}

function applyKinematicLimit(rawHazardSpeed, step, decel, bufferBlocks = SAFE_BUFFER_BLOCKS) {
    if (step <= bufferBlocks) return rawHazardSpeed;
    const dist = step - bufferBlocks;
    return Math.sqrt(rawHazardSpeed * rawHazardSpeed + 2 * decel * dist);
}

// === Coupling Chain Helpers (Cycle-Safe Multi-Car Formation) ===
function isCoupledDescendant(candidateId, ancestorId) {
    let cur = candidateId;
    for (let i = 0; i < 16 && cur; i++) {
        if (cur === ancestorId) return true;
        const st = cartStates.get(cur);
        cur = st ? st.coupledToId : null;
    }
    return false;
}

function getCouplingDepth(cartId) {
    let depth = 0;
    let cur = cartId;
    const visited = new Set();
    while (cur && depth < 16) {
        if (visited.has(cur)) break;
        visited.add(cur);
        const st = cartStates.get(cur);
        if (!st || !st.coupledToId) break;
        depth++;
        cur = st.coupledToId;
    }
    return depth;
}

function recordTrailPoint(st, loc) {
    if (!st.trail) {
        st.trail = [{ x: loc.x, y: loc.y, z: loc.z, arc: 0 }];
        st.totalArc = 0;
        return;
    }
    const last = st.trail[st.trail.length - 1];
    const ds = Math.hypot(loc.x - last.x, loc.y - last.y, loc.z - last.z);
    if (ds < 0.01) return;
    if (ds > 18.0) {
        // Cart jumped via external /tp; reset trail cleanly
        st.trail = [{ x: loc.x, y: loc.y, z: loc.z, arc: 0 }];
        st.totalArc = 0;
        return;
    }
    st.totalArc += ds;
    st.trail.push({ x: loc.x, y: loc.y, z: loc.z, arc: st.totalArc });
    while (st.trail.length > 2 && st.totalArc - st.trail[0].arc > MAX_TRAIL_ARC_LENGTH) {
        st.trail.shift();
    }
}

function sampleTrailBehind(leadSt, distBehind) {
    const trail = leadSt ? leadSt.trail : null;
    if (!trail || trail.length < 2) return null;

    const targetArc = leadSt.totalArc - distBehind;
    if (targetArc <= trail[0].arc) {
        const p0 = trail[0];
        const p1 = trail[1];
        const len = Math.hypot(p1.x - p0.x, p1.z - p0.z) || 1;
        return { x: p0.x, y: p0.y, z: p0.z, tx: (p1.x - p0.x) / len, tz: (p1.z - p0.z) / len };
    }

    for (let i = trail.length - 1; i >= 1; i--) {
        const p1 = trail[i];
        const p0 = trail[i - 1];
        if (p0.arc <= targetArc && targetArc <= p1.arc) {
            const span = p1.arc - p0.arc;
            const t = span > 0.0001 ? (targetArc - p0.arc) / span : 0;
            const len = Math.hypot(p1.x - p0.x, p1.z - p0.z) || 1;
            return {
                x: p0.x + (p1.x - p0.x) * t,
                y: p0.y + (p1.y - p0.y) * t,
                z: p0.z + (p1.z - p0.z) * t,
                tx: (p1.x - p0.x) / len,
                tz: (p1.z - p0.z) / len
            };
        }
    }

    const last = trail[trail.length - 1];
    const prev = trail[trail.length - 2];
    const len = Math.hypot(last.x - prev.x, last.z - prev.z) || 1;
    return { x: last.x, y: last.y, z: last.z, tx: (last.x - prev.x) / len, tz: (last.z - prev.z) / len };
}

/**
 * 1D connected rail path analyzer + integrated rail-cart collision, coupling & plain-rail radar.
 */
function analyzeTrackAhead(dim, startRail, dirVecX, dirVecZ, lookaheadSteps, decel, inActiveTp, selfId, railCartMap) {
    let targetSpeed = Infinity;
    let sawDownhill = false;
    let radarLabel = "fm.radar.straight";
    let nearestHazardStep = Infinity;
    let wallStep = -1;
    let collisionRisk = null; // { type: "oncoming" | "stationary", step, other }
    let leadCartAhead = null; // { step, other, leadSpeed, coupleEligible, isLeadBraking }

    const cartPlanDecel = inActiveTp ? COLLISION_PLAN_DECEL_TP : COLLISION_PLAN_DECEL_NATIVE;

    const updateLimit = (limit, labelKey, step) => {
        if (limit < targetSpeed) {
            targetSpeed = limit;
            radarLabel = labelKey;
            nearestHazardStep = step;
        }
    };

    if (startRail.isCurve) {
        updateLimit(TARGET_SPEED_CURVE, "fm.radar.curve_here", 0);
    }

    const [e0, e1] = RAIL_EXITS[startRail.dir];
    const dot0 = e0[0] * dirVecX + e0[2] * dirVecZ;
    const dot1 = e1[0] * dirVecX + e1[2] * dirVecZ;
    const firstExit = dot0 >= dot1 ? e0 : e1;

    let moveDx = firstExit[0];
    let moveDy = firstExit[1];
    let moveDz = firstExit[2];
    const forwardDx = moveDx;
    const forwardDz = moveDz;

    if (startRail.isSlope) {
        const asc = ASCENDING_VEC[startRail.dir];
        const slopeSign = moveDx * asc[0] + moveDz * asc[1];
        if (slopeSign > 0) {
            const cap = startRail.isPoweredGolden ? TARGET_SPEED_UPHILL_POWERED : TARGET_SPEED_UPHILL;
            updateLimit(cap, startRail.isPoweredGolden ? "fm.radar.uphill_pwr" : "fm.radar.uphill", 0);
        } else if (slopeSign < 0) {
            sawDownhill = true;
            updateLimit(TARGET_SPEED_DOWNHILL, "fm.radar.downhill_here", 0);
        }
    }

    let clearStraightOpen = startRail.isFlatStraight && !startRail.isUnpoweredGolden;
    let clearStraightCount = 0;

    // Plain (unpowered regular) rail continuity tracking for mixed-rail vs power-loss detection
    const startIsPlain = isPlainRail(startRail);
    let plainAheadOpen = startIsPlain;
    let plainAheadCount = 0;
    let upcomingPlainOpen = !startIsPlain && startRail.isPoweredGolden;
    let upcomingPlainRun = 0;
    let sawUpcomingPlain = false;
    const poweredStepsNear = [];

    let curRail = startRail;
    let curX = startRail.x;
    let curY = startRail.y;
    let curZ = startRail.z;

    for (let step = 1; step <= lookaheadSteps; step++) {
        const nx = curX + moveDx;
        const nz = curZ + moveDz;
        const expectedY = curY + moveDy;

        let nextRail = getRailInfo(dim, nx, expectedY, nz);
        let droppedY = false;

        if (!nextRail) {
            nextRail = getRailInfo(dim, nx, expectedY - 1, nz);
            if (nextRail) droppedY = true;
        }

        if (!nextRail) {
            clearStraightOpen = false;
            plainAheadOpen = false;
            upcomingPlainOpen = false;
            const endBlock = safeGetBlock(dim, nx, expectedY, nz);
            if (endBlock === undefined) {
                updateLimit(applyKinematicLimit(TARGET_SPEED_UNLOADED, step, decel), "fm.radar.chunk", step);
            } else if (isSolidObstacle(endBlock)) {
                const railAbove = getRailInfo(dim, nx, expectedY + 1, nz);
                if (curRail.isFlatStraight && !railAbove) {
                    wallStep = step;
                    updateLimit(applyKinematicLimit(TARGET_SPEED_PLAYER_WALL, step, decel), "fm.radar.terminal", step);
                }
            }
            break;
        }

        const nextIsPlain = isPlainRail(nextRail);
        if (nextRail.isPoweredGolden && step <= 8) {
            poweredStepsNear.push(step);
        }
        if (plainAheadOpen) {
            if (nextIsPlain) {
                plainAheadCount++;
            } else {
                plainAheadOpen = false;
            }
        }
        if (upcomingPlainOpen) {
            if (nextIsPlain) {
                sawUpcomingPlain = true;
                upcomingPlainRun++;
            } else if (sawUpcomingPlain || !nextRail.isPoweredGolden) {
                upcomingPlainOpen = false;
            }
        }

        const [ne0, ne1] = RAIL_EXITS[nextRail.dir];
        let nextExit;
        let isMisaligned = false;

        if (ne0[0] === -moveDx && ne0[2] === -moveDz) {
            nextExit = ne1;
        } else if (ne1[0] === -moveDx && ne1[2] === -moveDz) {
            nextExit = ne0;
        } else {
            isMisaligned = true;
            const d0 = ne0[0] * moveDx + ne0[2] * moveDz;
            const d1 = ne1[0] * moveDx + ne1[2] * moveDz;
            nextExit = d0 >= d1 ? ne0 : ne1;
        }

        // === O(1) Rail-Cart Radar Check at (nextRail.x, nextRail.y, nextRail.z) ===
        if (railCartMap && !collisionRisk) {
            const cartsHere = railCartMap.get(`${nextRail.x},${nextRail.y},${nextRail.z}`);
            if (cartsHere) {
                let tx = moveDx + nextExit[0];
                let tz = moveDz + nextExit[2];
                const tLen = Math.hypot(tx, tz) || 1;
                tx /= tLen;
                tz /= tLen;

                for (const other of cartsHere) {
                    if (other.id === selfId) continue;
                    // Ignore our own coupled trailing cars on tight loops
                    if (isCoupledDescendant(other.id, selfId)) continue;

                    clearStraightOpen = false;
                    const vParallel = other.vx * tx + other.vz * tz;

                    if (vParallel < -0.035) {
                        // Head-on oncoming cart: halve braking distance with large safety buffer;
                        // target TARGET_SPEED_PLAYER_WALL (0.14 > 0.05 standby) so ATP never drops into standby before collisionHold!
                        collisionRisk = { type: "oncoming", step, other };
                        const effectiveStep = Math.max(1, Math.floor((step - 2) * 0.5));
                        updateLimit(
                            applyKinematicLimit(TARGET_SPEED_PLAYER_WALL, effectiveStep, cartPlanDecel, CART_SAFE_BUFFER_BLOCKS),
                            "fm.radar.oncoming",
                            effectiveStep
                        );
                        break;
                    } else if (other.isStopped || (Math.abs(vParallel) <= 0.05 && other.speed <= 0.08)) {
                        // Stationary cart blocking the rail ahead; crawl to 0.14 until engageCollisionHold latches cleanly
                        collisionRisk = { type: "stationary", step, other };
                        const effectiveStep = Math.max(1, step - 1);
                        updateLimit(
                            applyKinematicLimit(TARGET_SPEED_PLAYER_WALL, effectiveStep, cartPlanDecel, CART_SAFE_BUFFER_BLOCKS),
                            "fm.radar.occupied",
                            effectiveStep
                        );
                        break;
                    } else if (!leadCartAhead) {
                        // Same-direction cart ahead (braking hazard, ACC car-following, or auto-coupling)
                        const leadSpeed = Math.max(0.05, vParallel);
                        const isLeadBraking = Boolean(other.isBraking);
                        const coupleEligible = Boolean(
                            !isLeadBraking &&
                            other.isRegular &&
                            (other.hasPlayer || coupleAnyMode) &&
                            !isCoupledDescendant(selfId, other.id)
                        );
                        leadCartAhead = { step, other, leadSpeed, coupleEligible, isLeadBraking };

                        if (isLeadBraking) {
                            // Lead cart is actively braking: brake conservatively down to crawl (>= 0.10) until ATP hold triggers
                            const projectedLeadSpeed = Math.max(
                                0.10,
                                Math.min(
                                    other.brakingTarget !== undefined ? other.brakingTarget : TARGET_SPEED_PLAYER_WALL,
                                    leadSpeed * 0.45,
                                    TARGET_SPEED_PLAYER_WALL
                                )
                            );
                            const effectiveStep = Math.max(1, step - 1);
                            const brakeCap = applyKinematicLimit(
                                projectedLeadSpeed,
                                effectiveStep,
                                cartPlanDecel,
                                CART_SAFE_BUFFER_BLOCKS
                            );
                            updateLimit(brakeCap, "fm.radar.lead_braking", effectiveStep);
                        } else if (coupleEligible) {
                            const accCap = step > COUPLE_ENGAGE_STEP + 1
                                ? Math.sqrt(leadSpeed * leadSpeed + 2 * cartPlanDecel * (step - (COUPLE_ENGAGE_STEP + 1)))
                                : leadSpeed + 0.03;
                            updateLimit(accCap, "fm.radar.couple_ahead", step);
                        } else {
                            // Non-player slow freight/mob cart: 3-zone ACC car-following with powered-rail compensation
                            const poweredComp = startRail.isPoweredGolden ? 0.07 : 0.01;
                            let accCap;
                            if (step > 6) {
                                accCap = Math.sqrt(leadSpeed * leadSpeed + 2 * cartPlanDecel * (step - 6));
                            } else if (step <= 3) {
                                accCap = 0.07;
                            } else {
                                // Smooth proportional distance cushion between 4..6 blocks
                                const gapPenalty = Math.max(0, (ACC_TARGET_GAP - step) * 0.05);
                                accCap = Math.max(0.07, leadSpeed - poweredComp - gapPenalty);
                            }
                            updateLimit(accCap, "fm.radar.slow_cart", step);
                        }
                    }
                }
            }
        }

        if (clearStraightOpen) {
            if (
                nextRail.isFlatStraight &&
                !nextRail.isUnpoweredGolden &&
                !isMisaligned &&
                !droppedY &&
                nextExit[0] === forwardDx &&
                nextExit[2] === forwardDz
            ) {
                clearStraightCount++;
            } else {
                clearStraightOpen = false;
            }
        }

        if (nextRail.isUnpoweredGolden) {
            updateLimit(applyKinematicLimit(TARGET_SPEED_STATION, step, decel), "fm.radar.brake_rail", step);
        }

        if (nextRail.isCurve || isMisaligned) {
            updateLimit(applyKinematicLimit(TARGET_SPEED_CURVE, step, decel), "fm.radar.curve_ahead", step);
        }

        if (nextRail.isSlope) {
            const asc = ASCENDING_VEC[nextRail.dir];
            const slopeSign = nextExit[0] * asc[0] + nextExit[2] * asc[1];

            if (slopeSign > 0) {
                if (sawDownhill) {
                    updateLimit(applyKinematicLimit(TARGET_SPEED_VALLEY, step, decel), "fm.radar.valley_ahead", step);
                } else {
                    const uphillRaw = nextRail.isPoweredGolden
                        ? TARGET_SPEED_UPHILL_POWERED
                        : TARGET_SPEED_UPHILL;
                    updateLimit(applyKinematicLimit(uphillRaw, step, decel), "fm.radar.uphill_ahead", step);
                }
            } else if (slopeSign < 0) {
                sawDownhill = true;
                updateLimit(applyKinematicLimit(TARGET_SPEED_DOWNHILL, step, decel), "fm.radar.downhill_ahead", step);
            }
        } else if (droppedY) {
            sawDownhill = true;
            updateLimit(applyKinematicLimit(TARGET_SPEED_DOWNHILL, step, decel), "fm.radar.drop_ahead", step);
        }

        curRail = nextRail;
        curX = nextRail.x;
        curY = nextRail.y;
        curZ = nextRail.z;
        moveDx = nextExit[0];
        moveDy = nextExit[1];
        moveDz = nextExit[2];
    }

    return {
        targetSpeed,
        forwardDx,
        forwardDz,
        clearStraightCount,
        plainAheadCount,
        upcomingPlainRun,
        poweredStepsNear,
        radarLabel,
        nearestHazardStep,
        wallStep,
        collisionRisk,
        leadCartAhead
    };
}

/**
 * Scan 1..maxSteps blocks along the connected rail ahead of a held cart.
 * Returns whether the path is still blocked plus any oncoming non-player carts that must also be halted.
 */
function scanCollisionRisksAhead(dim, rail, forwardDx, forwardDz, selfId, railCartMap, maxSteps = 7) {
    const oncomingNonPlayers = [];
    if (!rail || !railCartMap || (forwardDx === 0 && forwardDz === 0)) {
        return { blocked: false, oncomingNonPlayers };
    }
    let curX = rail.x;
    let curY = rail.y;
    let curZ = rail.z;
    let moveDx = forwardDx;
    let moveDy = 0;
    let moveDz = forwardDz;

    const [e0, e1] = RAIL_EXITS[rail.dir];
    if (e0[0] === forwardDx && e0[2] === forwardDz) moveDy = e0[1];
    else if (e1[0] === forwardDx && e1[2] === forwardDz) moveDy = e1[1];

    let blocked = false;
    for (let step = 1; step <= maxSteps; step++) {
        const nx = curX + moveDx;
        const nz = curZ + moveDz;
        const expectedY = curY + moveDy;
        let nextRail = getRailInfo(dim, nx, expectedY, nz) || getRailInfo(dim, nx, expectedY - 1, nz);
        if (!nextRail) break;

        const [ne0, ne1] = RAIL_EXITS[nextRail.dir];
        let nextExit;
        if (ne0[0] === -moveDx && ne0[2] === -moveDz) nextExit = ne1;
        else if (ne1[0] === -moveDx && ne1[2] === -moveDz) nextExit = ne0;
        else {
            const d0 = ne0[0] * moveDx + ne0[2] * moveDz;
            const d1 = ne1[0] * moveDx + ne1[2] * moveDz;
            nextExit = d0 >= d1 ? ne0 : ne1;
        }

        const cartsHere = railCartMap.get(`${nextRail.x},${nextRail.y},${nextRail.z}`);
        if (cartsHere) {
            let tx = moveDx + nextExit[0];
            let tz = moveDz + nextExit[2];
            const tLen = Math.hypot(tx, tz) || 1;
            tx /= tLen;
            tz /= tLen;

            for (const other of cartsHere) {
                if (other.id === selfId || isCoupledDescendant(other.id, selfId)) continue;
                const dot = other.vx * tx + other.vz * tz;
                if (other.isStopped || other.isBraking || dot <= 0.05) {
                    blocked = true;
                    if (!other.hasPlayer && (dot < -0.02 || other.isStopped)) {
                        oncomingNonPlayers.push(other);
                    }
                }
            }
        }

        curX = nextRail.x;
        curY = nextRail.y;
        curZ = nextRail.z;
        moveDx = nextExit[0];
        moveDy = nextExit[1];
        moveDz = nextExit[2];
    }
    return { blocked, oncomingNonPlayers };
}

function hasCollisionRiskStillAhead(dim, rail, forwardDx, forwardDz, selfId, railCartMap, maxSteps = 7) {
    return scanCollisionRisksAhead(dim, rail, forwardDx, forwardDz, selfId, railCartMap, maxSteps).blocked;
}

/**
 * Even while a player cart is parked in standby, detect any moving cart hurtling straight toward it
 * along either exit of startRail within 1..6 blocks so runaway empty/mob/freight carts cannot ram it.
 */
function findImminentOncomingInStandby(dim, rail, selfId, railCartMap) {
    if (!rail || !railCartMap || railCartMap.size === 0) return null;
    const exits = RAIL_EXITS[rail.dir];
    for (const exit of exits) {
        let curX = rail.x;
        let curY = rail.y;
        let curZ = rail.z;
        let moveDx = exit[0];
        let moveDy = exit[1];
        let moveDz = exit[2];
        const firstDx = moveDx;
        const firstDz = moveDz;

        for (let step = 1; step <= 6; step++) {
            const nx = curX + moveDx;
            const nz = curZ + moveDz;
            const expectedY = curY + moveDy;
            const nextRail = getRailInfo(dim, nx, expectedY, nz) || getRailInfo(dim, nx, expectedY - 1, nz);
            if (!nextRail) break;

            const [ne0, ne1] = RAIL_EXITS[nextRail.dir];
            let nextExit;
            if (ne0[0] === -moveDx && ne0[2] === -moveDz) nextExit = ne1;
            else if (ne1[0] === -moveDx && ne1[2] === -moveDz) nextExit = ne0;
            else {
                const d0 = ne0[0] * moveDx + ne0[2] * moveDz;
                const d1 = ne1[0] * moveDx + ne1[2] * moveDz;
                nextExit = d0 >= d1 ? ne0 : ne1;
            }

            const cartsHere = railCartMap.get(`${nextRail.x},${nextRail.y},${nextRail.z}`);
            if (cartsHere) {
                let tx = moveDx + nextExit[0];
                let tz = moveDz + nextExit[2];
                const tLen = Math.hypot(tx, tz) || 1;
                tx /= tLen;
                tz /= tLen;

                for (const other of cartsHere) {
                    if (other.id === selfId || isCoupledDescendant(other.id, selfId)) continue;
                    const vParallel = other.vx * tx + other.vz * tz;
                    if (vParallel < -0.035) {
                        return { step, other, forwardDx: firstDx, forwardDz: firstDz };
                    }
                }
            }

            curX = nextRail.x;
            curY = nextRail.y;
            curZ = nextRail.z;
            moveDx = nextExit[0];
            moveDy = nextExit[1];
            moveDz = nextExit[2];
        }
    }
    return null;
}

function applyGentleBrake(cart, vel, velSpeed, safeLimit, urgent) {
    if (velSpeed <= safeLimit || velSpeed <= MIN_BRAKE_SPEED) return;

    const desiredSpeed = urgent
        ? safeLimit
        : Math.max(safeLimit, velSpeed - MAX_SINGLE_TICK_BRAKE);

    const maxFactor = urgent ? -0.95 : -0.85;
    const factor = Math.max(maxFactor, Math.min(0, desiredSpeed / velSpeed - 1));
    const impulseY = vel.y > safeLimit ? Math.max(-0.40, safeLimit - vel.y) : 0;

    cart.applyImpulse({
        x: vel.x * factor,
        y: impulseY,
        z: vel.z * factor
    });
}

function applySmoothNativeSpeed(cart, st, vel, velSpeed, startRail, forwardDx, forwardDz, targetCap, clearStraightCount) {
    const accelStep = clearStraightCount >= HSR_COUNTDOWN_MIN_STRAIGHT
        ? GLOBAL_ACCEL_MAINLINE
        : GLOBAL_ACCEL_URBAN;

    const baseSpeed = st.lastGovernedSpeed > 0
        ? Math.min(st.lastGovernedSpeed, velSpeed)
        : velSpeed;

    const accelCeiling = velSpeed >= ACCEL_GOVERN_MIN_SPEED
        ? Math.min(targetCap, baseSpeed + accelStep)
        : targetCap;

    if (startRail.isFlatStraight && !startRail.isUnpoweredGolden) {
        if (velSpeed > accelCeiling + 0.004 && velSpeed > ACCEL_GOVERN_MIN_SPEED) {
            const factor = Math.max(-0.50, Math.min(0, accelCeiling / velSpeed - 1));
            cart.applyImpulse({ x: vel.x * factor, y: 0, z: vel.z * factor });
            st.lastGovernedSpeed = accelCeiling;
            return "smooth_accel";
        }

        if (velSpeed >= CRUISE_ENGAGE_SPEED && clearStraightCount >= SAFE_BUFFER_BLOCKS + 1 && velSpeed < accelCeiling - 0.002) {
            const deltaV = accelCeiling - velSpeed;
            cart.applyImpulse({ x: forwardDx * deltaV, y: 0, z: forwardDz * deltaV });
            st.lastGovernedSpeed = accelCeiling;
            return "smooth_accel";
        }
    }

    st.lastGovernedSpeed = velSpeed;
    return "steady";
}

function zeroCartVelocity(cart, vel) {
    try {
        cart.clearVelocity();
    } catch {
        if (Math.abs(vel.x) > 0.0005 || Math.abs(vel.z) > 0.0005) {
            cart.applyImpulse({ x: -vel.x, y: 0, z: -vel.z });
        }
    }
}

function getSafeWallParkPos(rail, wallDx, wallDz) {
    let parkX = rail.x + 0.5;
    let parkZ = rail.z + 0.5;
    if (wallDx === 1) parkX = rail.x + 0.28;
    else if (wallDx === -1) parkX = rail.x + 0.72;
    if (wallDz === 1) parkZ = rail.z + 0.28;
    else if (wallDz === -1) parkZ = rail.z + 0.72;
    return { x: parkX, y: rail.y + 0.0625, z: parkZ };
}

function safeTriggerEvent(cart, eventName) {
    try {
        cart.triggerEvent(eventName);
    } catch {
        // Ignore if entity becomes invalid
    }
}

function hasAdjacentSolidWall(dim, rail) {
    if (!rail || !rail.isFlatStraight) return false;
    const offsets = rail.dir === 0
        ? [[0, -1], [0, 1]]
        : [[-1, 0], [1, 0]];
    for (const [dx, dz] of offsets) {
        const b = safeGetBlock(dim, rail.x + dx, rail.y, rail.z + dz);
        const railAbove = getRailInfo(dim, rail.x + dx, rail.y + 1, rail.z + dz);
        if (isSolidObstacle(b) && !railAbove) return true;
    }
    return false;
}

function isAnyPlayerNear(dim, loc, radius) {
    try {
        const nearby = dim.getEntities({
            location: loc,
            maxDistance: radius,
            type: "minecraft:player"
        });
        return nearby.length > 0;
    } catch {
        return false;
    }
}

function getOrUpdateCartState(cart, tick) {
    const loc = cart.location;
    let st = cartStates.get(cart.id);
    let realBpt = 0;

    if (!st) {
        st = {
            lastTick: tick,
            lastX: loc.x,
            lastY: loc.y,
            lastZ: loc.z,
            tpSpeed: 0,
            hsrPhase: "idle",
            countdownTicks: 0,
            straightStableTicks: 0,
            countdownCooldown: 0,
            dirX: 0,
            dirZ: 0,
            prevForwardDx: 0,
            prevForwardDz: 0,
            wasOnFlatStraight: false,
            lastGovernedSpeed: 0,
            smoothKmh: 0,
            hadPlayer: false,
            inHsrMode: false,
            pushLocked: false,
            stoppedAtWall: null,
            collisionHold: null,    // { type, x, y, z, railX, railY, railZ, forwardDx, forwardDz }
            accPause: null,         // { dx, dz, tick } — temporary pause behind slow cart, auto-resumes when gap opens
            coupledToId: null,      // entityId of lead minecart when in auto-coupled formation
            coupledSpeed: 0,
            trail: [{ x: loc.x, y: loc.y, z: loc.z, arc: 0 }],
            totalArc: 0,
            dismountHold: null,
            powerLost: false,
            plainRailsTraveled: 0,
            lastRailKey: null,
            isBraking: false,
            brakingTarget: 0,
            lastSnapSpeed: 0
        };
        cartStates.set(cart.id, st);
    } else {
        const dt = tick - st.lastTick;
        if (dt > 0 && dt <= 5) {
            const dist = Math.hypot(loc.x - st.lastX, loc.z - st.lastZ);
            realBpt = dist / dt;
        }
        st.lastTick = tick;
        st.lastX = loc.x;
        st.lastY = loc.y;
        st.lastZ = loc.z;
    }

    const rawKmh = realBpt * BPT_TO_KMH;
    st.smoothKmh = st.smoothKmh * 0.6 + rawKmh * 0.4;
    return { st, realBpt };
}

function padNum(num, width) {
    const n = Math.max(0, Math.round(num));
    return String(n).padStart(width, "0");
}

function buildTpsSuffix(rider) {
    try {
        const hasMspt = rider.hasTag("loadstone_mspt") || rider.hasTag("mspt_");
        const hasTps = hasMspt || rider.hasTag("loadstone_tps") || rider.hasTag("tps_");
        if (!hasTps) return "";

        const obj = world.scoreboard.getObjective("tps");
        if (!obj) return "";

        let tpsVal;
        let msptVal;
        try { tpsVal = obj.getScore("tps"); } catch {}
        try { msptVal = obj.getScore("mspt"); } catch {}

        if (hasMspt && tpsVal !== undefined && msptVal !== undefined) {
            return ` §8| §eTPS:§3${padNum(tpsVal, 2)} §4MSPT:§e${padNum(msptVal, 2)}`;
        }
        if (tpsVal !== undefined) {
            return ` §8| §eTPS:§3${padNum(tpsVal, 2)}`;
        }
    } catch {
        // Ignore scoreboard read errors
    }
    return "";
}

function showRiderHud(playerRiders, baseParts, activeHudPlayers) {
    if (!hudEnabled || playerRiders.length === 0) return;

    let pvpSync = null;
    try {
        pvpSync = world.scoreboard.getObjective("pvp_sync");
    } catch {
        pvpSync = null;
    }

    for (const rider of playerRiders) {
        try {
            activeHudPlayers.add(rider.id);
            if (!rider.hasTag(HUD_ACTIVE_TAG)) {
                rider.addTag(HUD_ACTIVE_TAG);
            }

            if (pvpSync) {
                try {
                    const s = pvpSync.getScore(rider);
                    if (s !== undefined && s < 0) continue;
                } catch {}
            }

            const tpsSuffix = buildTpsSuffix(rider);
            const rawtext = tpsSuffix ? [...baseParts, { text: tpsSuffix }] : baseParts;
            rider.onScreenDisplay.setActionBar({ rawtext });
        } catch {
            // Ignore HUD errors
        }
    }
}

function engagePlayerWallStop(cart, st, vel, rail, wallDx, wallDz, playerRiders, hudLabel, activeHudPlayers) {
    const park = getSafeWallParkPos(rail, wallDx, wallDz);
    st.tpSpeed = 0;
    st.hsrPhase = "idle";
    st.countdownTicks = 0;
    st.smoothKmh = 0;
    st.coupledToId = null;
    st.coupledSpeed = 0;
    zeroCartVelocity(cart, vel);
    try {
        cart.tryTeleport(park, { keepVelocity: false, checkForBlocks: false });
    } catch {
        // Ignore
    }
    zeroCartVelocity(cart, { x: 0, y: 0, z: 0 });
    st.stoppedAtWall = {
        x: rail.x,
        y: rail.y,
        z: rail.z,
        parkX: park.x,
        parkY: park.y,
        parkZ: park.z,
        poweredHold: rail.isPoweredGolden,
        graceTicks: rail.isPoweredGolden ? 0 : 4
    };
    showRiderHud(playerRiders, hudLabel, activeHudPlayers);
}

function anchorExternalCart(otherSnap, externalHolds) {
    if (!otherSnap || otherSnap.hasPlayer || !otherSnap.cart) return;
    if (externalHolds.has(otherSnap.id)) return;
    try {
        const oLoc = otherSnap.cart.location;
        zeroCartVelocity(otherSnap.cart, { x: otherSnap.vx, y: 0, z: otherSnap.vz });
        otherSnap.cart.tryTeleport({ x: oLoc.x, y: oLoc.y, z: oLoc.z }, { keepVelocity: false, checkForBlocks: false });
        zeroCartVelocity(otherSnap.cart, { x: 0, y: 0, z: 0 });
        externalHolds.set(otherSnap.id, {
            x: oLoc.x,
            y: oLoc.y,
            z: oLoc.z
        });
    } catch {
        // Ignore if entity disappeared
    }
}

function engageCollisionHold(cart, st, vel, rail, forwardDx, forwardDz, riskType, otherSnap, playerRiders, preset, activeHudPlayers) {
    const park = { x: cart.location.x, y: rail.y + 0.0625, z: cart.location.z };
    resetHsrState(st, true);
    st.smoothKmh = 0;
    st.coupledToId = null;
    st.coupledSpeed = 0;
    st.lastGovernedSpeed = 0;
    st.isBraking = false;
    st.brakingTarget = 0;
    zeroCartVelocity(cart, vel);
    try {
        cart.tryTeleport(park, { keepVelocity: false, checkForBlocks: false });
    } catch {
        // Ignore
    }
    zeroCartVelocity(cart, { x: 0, y: 0, z: 0 });

    // Halt any non-player obstacle cart (oncoming, rolling, or powered-rail stationary) so it cannot slam into the held player cart
    const externalHolds = new Map();
    if (otherSnap && !otherSnap.hasPlayer) {
        anchorExternalCart(otherSnap, externalHolds);
    }

    const obsDist = otherSnap ? Math.hypot(otherSnap.x - park.x, otherSnap.z - park.z) : 5;
    const checkSteps = Math.max(7, Math.min(14, Math.ceil(obsDist) + 2));

    st.collisionHold = {
        type: riskType,
        x: park.x,
        y: park.y,
        z: park.z,
        railX: rail.x,
        railY: rail.y,
        railZ: rail.z,
        forwardDx,
        forwardDz,
        checkSteps,
        externalHolds
    };

    const reasonKey = riskType === "oncoming"
        ? "fm.radar.oncoming"
        : riskType === "lead_braking"
            ? "fm.radar.lead_braking"
            : "fm.radar.occupied";
    const alertKey = riskType === "oncoming" ? "fm.msg.atp_oncoming" : "fm.msg.atp_occupied";
    playRiderSound(playerRiders, "note.pling", 0.55, 0.75);
    notifyRiders(playerRiders, ctcsMsg("§c", alertKey));
    showRiderHud(
        playerRiders,
        formatDebugHud(0, 0, preset, "ATP", "§c", "fm.phase.collision_hold", "§c", reasonKey, 0, "§c"),
        activeHudPlayers
    );
}

function resetHsrState(st, withCooldown = false) {
    const wasCountdown = st.hsrPhase === "countdown";
    st.tpSpeed = 0;
    st.hsrPhase = "idle";
    st.countdownTicks = 0;
    if (withCooldown || wasCountdown) {
        st.countdownCooldown = Math.max(st.countdownCooldown, HSR_ABORT_COOLDOWN_TICKS);
    }
}

/**
 * Professional railway signaling cockpit HUD built as RawMessage parts for native multi-language rendering.
 */
function formatDebugHud(kmhNum, realBpt, preset, sysMode3, sysColor, phaseKey, phaseColor, radarKey, straightCount, speedColor, phaseWith) {
    const sCol = speedColor || "§e";
    const mCol = sysColor || "§a";
    const pCol = phaseColor || "§a";
    const spd = padNum(kmhNum, 3);
    const ms = Math.max(0, kmhNum / 3.6).toFixed(1).padStart(5, "0");
    const bpt = Math.max(0, realBpt).toFixed(2).padStart(4, "0");
    const cap = padNum(preset.maxKmh, 3);
    const dist = padNum(Math.min(99, Math.max(0, straightCount)), 2);
    return [
        { text: `§b» §r${sCol}${spd} km/h §7(${ms} m/s | ${bpt}` },
        tr("fm.hud.bpt_unit"),
        { text: `) §f| ${mCol}${sysMode3}§7/${pCol}` },
        tr(phaseKey, phaseWith),
        { text: " §f| " },
        tr("fm.hud.target"),
        { text: `§e${cap} §7| ` },
        tr(radarKey),
        { text: "(" },
        tr("fm.hud.straight", [dist]),
        { text: ")" }
    ];
}

/**
 * Pass 2 handler for a player-occupied minecart currently auto-coupled to a lead cart.
 * Returns true if coupling remained active and handled this tick, false if detached (caller falls back to independent logic).
 */
function processCoupledFollower(dim, cart, st, vel, playerRiders, preset, tick, cartSnapById, activeHudPlayers, activeWindPlayers) {
    const leadId = st.coupledToId;
    if (!leadId) return false;

    const leadSnap = cartSnapById.get(leadId);
    const leadSt = cartStates.get(leadId);

    const detach = (msg) => {
        st.coupledToId = null;
        st.coupledSpeed = 0;
        resetHsrState(st, true);
        if (msg) notifyRiders(playerRiders, msg);
    };

    if (!leadSnap || !leadSt) {
        detach(ctcsMsg("§e", "fm.msg.detach_range"));
        return false;
    }

    if (!coupleAnyMode && !leadSnap.hasPlayer) {
        detach(ctcsMsg("§e", "fm.msg.detach_dismount"));
        return false;
    }

    if (isCoupledDescendant(leadId, cart.id)) {
        detach();
        return false;
    }

    // Mirror lead cart's terminal wall stop or collision hold cleanly at COUPLE_GAP behind it
    if (leadSt.stoppedAtWall || leadSt.collisionHold) {
        st.coupledSpeed = 0;
        st.smoothKmh = 0;
        zeroCartVelocity(cart, vel);
        const holdTarget = sampleTrailBehind(leadSt, COUPLE_GAP_BLOCKS);
        if (holdTarget) {
            try {
                cart.tryTeleport({ x: holdTarget.x, y: holdTarget.y, z: holdTarget.z }, { keepVelocity: false, checkForBlocks: false });
            } catch {}
        }
        const phaseKey = leadSt.collisionHold ? "fm.phase.coupled_emerg" : "fm.phase.coupled_stop";
        const radarKey = leadSt.collisionHold ? "fm.radar.lead_emerg" : "fm.radar.lead_stop";
        const pCol = leadSt.collisionHold ? "§c" : "§b";
        showRiderHud(playerRiders, formatDebugHud(0, 0, preset, "ACC", "§b", phaseKey, pCol, radarKey, 0, "§b"), activeHudPlayers);
        return true;
    }

    const loc = cart.location;
    const sampled = sampleTrailBehind(leadSt, COUPLE_GAP_BLOCKS);
    if (!sampled) {
        // Lead cart just started moving; gently wait one tick
        const leadDist = Math.hypot(leadSnap.x - loc.x, leadSnap.z - loc.z);
        if (leadDist > COUPLE_MAX_DETACH_ERR) {
            detach(ctcsMsg("§e", "fm.msg.detach_gap"));
            return false;
        }
        return true;
    }

    const errX = sampled.x - loc.x;
    const errY = sampled.y - loc.y;
    const errZ = sampled.z - loc.z;
    const errDist = Math.hypot(errX, errZ);

    if (errDist > COUPLE_MAX_DETACH_ERR) {
        detach(ctcsMsg("§e", "fm.msg.detach_derail"));
        return false;
    }

    // Lead cart's effective ground speed
    const leadSpeed = leadSt.tpSpeed > 0.1
        ? leadSt.tpSpeed
        : leadSt.coupledToId
            ? leadSt.coupledSpeed
            : Math.hypot(leadSnap.vx, leadSnap.vz);

    let destX = sampled.x;
    let destY = sampled.y;
    let destZ = sampled.z;

    // Smooth convergence when initially closing in from ~3 blocks down to 1.65 blocks at low speed
    if (errDist > 0.35 && leadSpeed < 1.2) {
        const moveStep = Math.min(errDist, Math.max(leadSpeed + 0.12, 0.25));
        const ratio = moveStep / errDist;
        destX = loc.x + errX * ratio;
        destY = loc.y + errY * ratio;
        destZ = loc.z + errZ * ratio;
    }

    const ok = cart.tryTeleport(
        { x: destX, y: destY, z: destZ },
        { keepVelocity: true, checkForBlocks: false }
    );

    if (!ok) {
        detach(ctcsMsg("§e", "fm.msg.detach_blocked"));
        return false;
    }

    // Keep smooth native velocity matching lead tangent for buttery client interpolation
    const handoffSpeed = Math.min(leadSpeed, 0.35);
    cart.applyImpulse({
        x: sampled.tx * handoffSpeed - vel.x,
        y: 0,
        z: sampled.tz * handoffSpeed - vel.z
    });

    st.dirX = sampled.tx;
    st.dirZ = sampled.tz;
    st.coupledSpeed = leadSpeed;
    st.tpSpeed = 0;
    st.smoothKmh = leadSt.smoothKmh;
    recordTrailPoint(st, { x: destX, y: destY, z: destZ });

    const gapBlocks = Math.round(Math.hypot(leadSnap.x - destX, leadSnap.z - destZ));
    showRiderHud(
        playerRiders,
        formatDebugHud(st.smoothKmh, leadSpeed, preset, "ACC", "§b", "fm.phase.coupled_cruise", "§b", "fm.radar.follow_lead", gapBlocks, "§b"),
        activeHudPlayers
    );
    updateRidersWindSound(playerRiders, st.smoothKmh, tick, activeWindPlayers);
    return true;
}

function processMinecart(dim, cart, snap, tick, railCartMap, cartSnapById, activeHudPlayers, activeWindPlayers) {
    const playerRiders = snap.playerRiders;
    const hasPlayer = snap.hasPlayer;

    // Record trail for non-player regular minecarts ONLY when solo testing `coupleAnyMode` is enabled
    if (!hasPlayer && coupleAnyMode && snap.isRegular && snap.speed > 0.04) {
        const { st } = getOrUpdateCartState(cart, tick);
        recordTrailPoint(st, cart.location);
        return;
    }

    // Fast path for non-player minecarts that were never ridden by a player:
    // 100% untouched vanilla max_speed (0.4) & vanilla bounce so redstone machines never break.
    const existingSt = cartStates.get(cart.id);
    if (!hasPlayer && (!existingSt || (!existingSt.hadPlayer && !existingSt.inHsrMode && !existingSt.dismountHold && !existingSt.pushLocked))) {
        return;
    }

    const { st, realBpt } = getOrUpdateCartState(cart, tick);
    const vel = cart.getVelocity();
    const velSpeed = Math.hypot(vel.x, vel.z);
    const startRail = snap.rail && snap.rail.dir !== undefined ? snap.rail : findCurrentRail(dim, cart.location);

    // === Transition: Player JUST Dismounted ===
    if (!hasPlayer) {
        if (st.inHsrMode) {
            safeTriggerEvent(cart, "fm:exit_hsr");
            st.inHsrMode = false;
        }

        if (st.hadPlayer) {
            st.hadPlayer = false;
            resetHsrState(st);
            st.coupledToId = null;
            st.coupledSpeed = 0;
            st.collisionHold = null;
            st.accPause = null;
            st.smoothKmh = 0;
            st.prevForwardDx = 0;
            st.prevForwardDz = 0;
            st.powerLost = false;
            st.plainRailsTraveled = 0;
            st.lastRailKey = null;
            st.isBraking = false;
            st.brakingTarget = 0;

            const anchorX = st.stoppedAtWall ? st.stoppedAtWall.parkX : cart.location.x;
            const anchorY = st.stoppedAtWall ? st.stoppedAtWall.parkY : cart.location.y;
            const anchorZ = st.stoppedAtWall ? st.stoppedAtWall.parkZ : cart.location.z;
            const poweredWallHold = Boolean(
                startRail &&
                startRail.isPoweredGolden &&
                (st.stoppedAtWall?.poweredHold || hasAdjacentSolidWall(dim, startRail))
            );

            st.stoppedAtWall = null;
            zeroCartVelocity(cart, vel);
            if (!st.pushLocked) {
                safeTriggerEvent(cart, "fm:dismount_lock");
                st.pushLocked = true;
            }
            try {
                cart.tryTeleport({ x: anchorX, y: anchorY, z: anchorZ }, { keepVelocity: false, checkForBlocks: false });
            } catch {
                // Ignore
            }
            zeroCartVelocity(cart, { x: 0, y: 0, z: 0 });

            st.dismountHold = {
                x: anchorX,
                y: anchorY,
                z: anchorZ,
                railX: startRail ? startRail.x : Math.floor(anchorX),
                railY: startRail ? startRail.y : Math.floor(anchorY),
                railZ: startRail ? startRail.z : Math.floor(anchorZ),
                ticksLeft: DISMOUNT_HOLD_TICKS,
                poweredWallHold
            };
            return;
        }

        if (st.dismountHold) {
            const hold = st.dismountHold;
            const stillPoweredWall = Boolean(
                hold.poweredWallHold &&
                startRail &&
                startRail.isPoweredGolden &&
                startRail.x === hold.railX &&
                startRail.y === hold.railY &&
                startRail.z === hold.railZ
            );

            if (hold.ticksLeft > 0) hold.ticksLeft--;
            const playerStillTouching = isAnyPlayerNear(dim, { x: hold.x, y: hold.y, z: hold.z }, DISMOUNT_CLEAR_DISTANCE);

            if (stillPoweredWall || (hold.ticksLeft > 0 && playerStillTouching) || hold.ticksLeft > DISMOUNT_HOLD_TICKS - 6) {
                zeroCartVelocity(cart, vel);
                try {
                    cart.tryTeleport({ x: hold.x, y: hold.y, z: hold.z }, { keepVelocity: false, checkForBlocks: false });
                } catch {
                    // Ignore
                }
                return;
            }

            st.dismountHold = null;
            if (st.pushLocked) {
                safeTriggerEvent(cart, "fm:dismount_unlock");
                st.pushLocked = false;
            }
            zeroCartVelocity(cart, vel);
            return;
        }

        if (st.pushLocked) {
            safeTriggerEvent(cart, "fm:dismount_unlock");
            st.pushLocked = false;
        }
        activeHeldCarts.delete(cart.id);
        return;
    }

    // === Player IS Seated in Minecart ===
    activeHeldCarts.add(cart.id);
    st.hadPlayer = true;
    if (st.dismountHold) st.dismountHold = null;
    if (st.pushLocked) {
        safeTriggerEvent(cart, "fm:dismount_unlock");
        st.pushLocked = false;
    }
    if (!st.inHsrMode) {
        safeTriggerEvent(cart, "fm:enter_hsr");
        st.inHsrMode = true;
    }

    const preset = getActivePreset();

    // Record 3D arc-length trail for potential trailing coupled carts
    if (!st.coupledToId) {
        recordTrailPoint(st, cart.location);
    }

    // === Pass 2: Handle Auto-Coupled Follower Cart ===
    if (st.coupledToId) {
        const stillCoupled = processCoupledFollower(
            dim, cart, st, vel, playerRiders, preset, tick, cartSnapById, activeHudPlayers, activeWindPlayers
        );
        if (stillCoupled) return;
    }

    // === Active ATP Anti-Collision Hold (100% Collision Risk Ahead) ===
    if (st.collisionHold) {
        const hold = st.collisionHold;
        const scan = startRail
            ? scanCollisionRisksAhead(dim, startRail, hold.forwardDx, hold.forwardDz, cart.id, railCartMap, hold.checkSteps || 7)
            : { blocked: false, oncomingNonPlayers: [] };

        if (!scan.blocked) {
            const resumeDx = hold.forwardDx;
            const resumeDz = hold.forwardDz;
            st.collisionHold = null;
            notifyRiders(playerRiders, ctcsMsg("§a", "fm.msg.atp_clear"));
            if (startRail && startRail.isFlatStraight && !startRail.isUnpoweredGolden && (resumeDx !== 0 || resumeDz !== 0)) {
                cart.applyImpulse({ x: resumeDx * 0.18, y: 0, z: resumeDz * 0.18 });
            }
        } else {
            resetHsrState(st);
            st.smoothKmh = 0;
            zeroCartVelocity(cart, vel);
            try {
                cart.tryTeleport({ x: hold.x, y: hold.y, z: hold.z }, { keepVelocity: false, checkForBlocks: false });
            } catch {
                // Ignore
            }
            // Anchor any approaching/blocking non-player carts so active powered rails cannot push them into us
            for (const otherSnap of scan.oncomingNonPlayers) {
                anchorExternalCart(otherSnap, hold.externalHolds);
            }
            if (hold.externalHolds && hold.externalHolds.size > 0) {
                for (const [extId, pos] of Array.from(hold.externalHolds.entries())) {
                    const extSnap = cartSnapById.get(extId);
                    if (!extSnap || extSnap.hasPlayer || !extSnap.cart) {
                        hold.externalHolds.delete(extId);
                        continue;
                    }
                    try {
                        zeroCartVelocity(extSnap.cart, { x: extSnap.vx, y: 0, z: extSnap.vz });
                        extSnap.cart.tryTeleport(
                            { x: pos.x, y: pos.y, z: pos.z },
                            { keepVelocity: false, checkForBlocks: false }
                        );
                    } catch {
                        hold.externalHolds.delete(extId);
                    }
                }
            }
            const blink = Math.floor(tick / 6) % 2 === 0;
            const pCol = blink ? "§c" : "§e";
            const radarKey = hold.type === "oncoming"
                ? "fm.radar.oncoming"
                : hold.type === "lead_braking"
                    ? "fm.radar.lead_braking"
                    : "fm.radar.occupied";
            showRiderHud(
                playerRiders,
                formatDebugHud(0, 0, preset, "ATP", "§c", "fm.phase.collision_hold", pCol, radarKey, 0, "§c"),
                activeHudPlayers
            );
            return;
        }
    }

    // === Active Powered-Rail Wall Hold & Post-Stop Grace ===
    if (st.stoppedAtWall) {
        const sameBlock =
            startRail &&
            startRail.x === st.stoppedAtWall.x &&
            startRail.y === st.stoppedAtWall.y &&
            startRail.z === st.stoppedAtWall.z;

        if (!sameBlock) {
            st.stoppedAtWall = null;
        } else if (st.stoppedAtWall.poweredHold && startRail.isPoweredGolden) {
            resetHsrState(st);
            st.smoothKmh = 0;
            zeroCartVelocity(cart, vel);
            try {
                cart.tryTeleport(
                    { x: st.stoppedAtWall.parkX, y: st.stoppedAtWall.parkY, z: st.stoppedAtWall.parkZ },
                    { keepVelocity: false, checkForBlocks: false }
                );
            } catch {
                // Ignore
            }
            showRiderHud(
                playerRiders,
                formatDebugHud(0, 0, preset, "ATP", "§e", "fm.phase.term_hold", "§e", "fm.radar.dismount", 0, "§7"),
                activeHudPlayers
            );
            return;
        } else if (st.stoppedAtWall.graceTicks > 0) {
            st.stoppedAtWall.graceTicks--;
            resetHsrState(st);
            st.smoothKmh = 0;
            zeroCartVelocity(cart, vel);
            showRiderHud(
                playerRiders,
                formatDebugHud(0, 0, preset, "ATP", "§a", "fm.phase.term_stop", "§a", "fm.radar.soft_stop", 0, "§7"),
                activeHudPlayers
            );
            return;
        } else if (velSpeed < 0.03) {
            st.stoppedAtWall = null;
        }
    }

    if (!startRail) {
        resetHsrState(st);
        st.straightStableTicks = 0;
        st.wasOnFlatStraight = false;
        if (velSpeed > 0.05) {
            showRiderHud(
                playerRiders,
                formatDebugHud(st.smoothKmh, realBpt, preset, "ATO", "§7", "fm.phase.off_rail", "§7", "fm.radar.derailed", 0, "§f"),
                activeHudPlayers
            );
        }
        return;
    }

    // === Layer 2 Reactive Anti-Rebound (STRICTLY flat-straight dead-end wall ONLY) ===
    if (
        startRail.isFlatStraight &&
        st.wasOnFlatStraight &&
        (st.prevForwardDx !== 0 || st.prevForwardDz !== 0) &&
        velSpeed > 0.02
    ) {
        const axisMatches =
            (startRail.dir === 0 && st.prevForwardDx === 0 && st.prevForwardDz !== 0) ||
            (startRail.dir === 1 && st.prevForwardDz === 0 && st.prevForwardDx !== 0);

        const dotPrev = vel.x * st.prevForwardDx + vel.z * st.prevForwardDz;
        if (axisMatches && dotPrev < -0.02) {
            const wx = startRail.x + st.prevForwardDx;
            const wz = startRail.z + st.prevForwardDz;
            const wallBlock = safeGetBlock(dim, wx, startRail.y, wz);
            const railAbove = getRailInfo(dim, wx, startRail.y + 1, wz);
            if (isSolidObstacle(wallBlock) && !railAbove) {
                const hud = formatDebugHud(
                    0,
                    0,
                    preset,
                    "ATP",
                    startRail.isPoweredGolden ? "§e" : "§a",
                    startRail.isPoweredGolden ? "fm.phase.term_hold" : "fm.phase.term_stop",
                    startRail.isPoweredGolden ? "§e" : "§a",
                    startRail.isPoweredGolden ? "fm.radar.dismount" : "fm.radar.anti_bounce",
                    0,
                    "§7"
                );
                engagePlayerWallStop(cart, st, vel, startRail, st.prevForwardDx, st.prevForwardDz, playerRiders, hud, activeHudPlayers);
                return;
            }
        }
    }

    if (velSpeed > 0.05) {
        st.dirX = vel.x / velSpeed;
        st.dirZ = vel.z / velSpeed;
    }

    // === Temporary ACC Pause Auto-Resume (behind slow non-player cart) ===
    if (st.accPause && startRail) {
        const p = st.accPause;
        const stillTooClose = hasCollisionRiskStillAhead(dim, startRail, p.dx, p.dz, cart.id, railCartMap);
        let closeCart = false;
        for (let step = 1; step <= 3; step++) {
            const bucket = railCartMap.get(`${startRail.x + p.dx * step},${startRail.y},${startRail.z + p.dz * step}`)
                || railCartMap.get(`${startRail.x + p.dx * step},${startRail.y - 1},${startRail.z + p.dz * step}`)
                || railCartMap.get(`${startRail.x + p.dx * step},${startRail.y + 1},${startRail.z + p.dz * step}`);
            if (bucket) {
                for (const other of bucket) {
                    if (other.id !== cart.id && !isCoupledDescendant(other.id, cart.id)) {
                        const d = Math.hypot(other.x - cart.location.x, other.z - cart.location.z);
                        if (d < 2.85) {
                            closeCart = true;
                            break;
                        }
                    }
                }
            }
            if (closeCart) break;
        }

        if (closeCart) {
            zeroCartVelocity(cart, vel);
            showRiderHud(
                playerRiders,
                formatDebugHud(0, 0, preset, "ACC", "§b", "fm.phase.acc_follow", "§b", "fm.radar.slow_cart", 2, "§b"),
                activeHudPlayers
            );
            return;
        }

        st.accPause = null;
        if (velSpeed < 0.10 && !stillTooClose) {
            cart.applyImpulse({ x: p.dx * 0.14, y: 0, z: p.dz * 0.14 });
        }
    }

    const effectiveSpeed = Math.max(velSpeed, st.tpSpeed, realBpt);
    if (effectiveSpeed <= 0.05) {
        // Even while parked in standby, protect against oncoming moving carts (especially runaway empty/mob/freight carts!)
        const standbyThreat = findImminentOncomingInStandby(dim, startRail, cart.id, railCartMap);
        if (standbyThreat) {
            engageCollisionHold(
                cart, st, vel, startRail, standbyThreat.forwardDx, standbyThreat.forwardDz,
                "oncoming", standbyThreat.other, playerRiders, preset, activeHudPlayers
            );
            return;
        }

        resetHsrState(st);
        st.straightStableTicks = 0;
        st.prevForwardDx = 0;
        st.prevForwardDz = 0;
        st.lastGovernedSpeed = 0;
        st.wasOnFlatStraight = startRail.isFlatStraight;
        st.powerLost = false;
        st.plainRailsTraveled = 0;
        st.lastRailKey = null;
        st.isBraking = false;
        st.brakingTarget = 0;
        showRiderHud(
            playerRiders,
            formatDebugHud(0, 0, preset, "ATO", "§7", "fm.phase.standby", "§7", "fm.radar.rail_ready", 0, "§7"),
            activeHudPlayers
        );
        return;
    }

    st.isBraking = false;
    st.brakingTarget = preset.maxBpt;

    const dirVecX = velSpeed > 0.05 ? vel.x : st.dirX;
    const dirVecZ = velSpeed > 0.05 ? vel.z : st.dirZ;

    const inActiveTp = st.hsrPhase === "accel" || st.hsrPhase === "cruise";
    const activeDecel = inActiveTp ? BRAKE_DECEL_TP : BRAKE_DECEL_NATIVE;
    const dynamicLookahead = Math.min(
        MAX_LOOKAHEAD_STEPS,
        Math.max(MIN_LOOKAHEAD_STEPS, Math.ceil(Math.max(effectiveSpeed, 1.0) * 8) + SAFE_BUFFER_BLOCKS + 4)
    );

    const track = analyzeTrackAhead(
        dim, startRail, dirVecX, dirVecZ, dynamicLookahead, activeDecel, inActiveTp, cart.id, railCartMap
    );
    const safeLimit = Math.min(track.targetSpeed, preset.maxBpt);
    const {
        forwardDx,
        forwardDz,
        clearStraightCount,
        plainAheadCount,
        upcomingPlainRun,
        poweredStepsNear,
        radarLabel,
        nearestHazardStep,
        wallStep,
        collisionRisk,
        leadCartAhead
    } = track;

    // Track continuous unpowered plain rails (allows mixed-rail gaps < 20, switches to power-lost at >= 20)
    const curRailKey = `${startRail.x},${startRail.y},${startRail.z}`;
    if (startRail.isPoweredGolden) {
        st.powerLost = false;
        st.plainRailsTraveled = 0;
        st.lastRailKey = curRailKey;
    } else if (isPlainRail(startRail)) {
        if (st.lastRailKey !== curRailKey) {
            st.plainRailsTraveled = (st.plainRailsTraveled || 0) + 1;
            st.lastRailKey = curRailKey;
        }
        const totalPlainRun = st.plainRailsTraveled + plainAheadCount;
        if (plainAheadCount >= UNPOWERED_RAIL_THRESHOLD || totalPlainRun >= UNPOWERED_RAIL_THRESHOLD) {
            st.powerLost = true;
        }
    } else {
        st.lastRailKey = curRailKey;
    }

    st.prevForwardDx = forwardDx;
    st.prevForwardDz = forwardDz;
    st.wasOnFlatStraight = startRail.isFlatStraight;

    const urgentBrake =
        nearestHazardStep <= SAFE_BUFFER_BLOCKS ||
        Boolean(collisionRisk || leadCartAhead?.isLeadBraking || (leadCartAhead && leadCartAhead.step <= 6));

    const updateTpPlainRailProgress = (destX, destZ) => {
        const destBx = Math.floor(destX);
        const destBz = Math.floor(destZ);
        const deltaBlocks = Math.abs(destBx - startRail.x) + Math.abs(destBz - startRail.z);
        if (deltaBlocks <= 0) return;

        let lastPoweredStep = 0;
        for (const s of poweredStepsNear) {
            if (s <= deltaBlocks && s > lastPoweredStep) {
                lastPoweredStep = s;
            }
        }
        if (lastPoweredStep > 0) {
            st.plainRailsTraveled = Math.max(0, deltaBlocks - lastPoweredStep);
            st.powerLost = false;
        } else if (isPlainRail(startRail)) {
            st.plainRailsTraveled = (st.plainRailsTraveled || 0) + deltaBlocks;
        } else {
            st.plainRailsTraveled = deltaBlocks;
        }
        st.lastRailKey = `${destBx},${startRail.y},${destBz}`;
    };

    const computeTpMaxSafeStep = () => {
        let cap = Math.max(0, clearStraightCount - SAFE_BUFFER_BLOCKS);
        if (collisionRisk) {
            cap = Math.min(cap, Math.max(0, collisionRisk.step - CART_SAFE_BUFFER_BLOCKS));
        }
        if (leadCartAhead) {
            const leadBuf = leadCartAhead.isLeadBraking
                ? CART_SAFE_BUFFER_BLOCKS
                : leadCartAhead.coupleEligible
                    ? 4
                    : 6;
            cap = Math.min(cap, Math.max(0, leadCartAhead.step - leadBuf));
        }
        return cap;
    };

    // === ATP Anti-Collision Trigger (Oncoming or Stationary Cart Ahead, Speed-Predictive) ===
    if (collisionRisk) {
        const distToObs = Math.hypot(
            collisionRisk.other.x - cart.location.x,
            collisionRisk.other.z - cart.location.z
        );
        const triggerStep = collisionRisk.type === "oncoming" ? ONCOMING_STOP_STEP : COLLISION_STOP_STEP;
        const triggerEuclid = collisionRisk.type === "oncoming" ? ONCOMING_STOP_EUCLID : COLLISION_STOP_EUCLID;
        const closingPred = collisionRisk.type === "oncoming"
            ? effectiveSpeed + collisionRisk.other.speed
            : effectiveSpeed;
        if (
            collisionRisk.step <= triggerStep ||
            distToObs <= triggerEuclid ||
            distToObs - closingPred <= triggerEuclid
        ) {
            engageCollisionHold(
                cart, st, vel, startRail, forwardDx, forwardDz,
                collisionRisk.type, collisionRisk.other, playerRiders, preset, activeHudPlayers
            );
            return;
        }
    }

    // === Braking Lead Cart ATP Hold / ACC Auto-Coupling / Non-Player Safe-Gap Cushion ===
    if (leadCartAhead) {
        const distToLead = Math.hypot(
            leadCartAhead.other.x - cart.location.x,
            leadCartAhead.other.z - cart.location.z
        );
        const closingSpeed = Math.max(0, effectiveSpeed - leadCartAhead.leadSpeed);

        if (
            leadCartAhead.isLeadBraking &&
            (
                leadCartAhead.step <= COLLISION_STOP_STEP ||
                distToLead <= COLLISION_STOP_EUCLID ||
                (closingSpeed > 0.20 && distToLead - closingSpeed <= COLLISION_STOP_EUCLID)
            )
        ) {
            // Enter REAL ATP collisionHold (never raw zero-velocity stop -> never conflicts with standby!)
            engageCollisionHold(
                cart, st, vel, startRail, forwardDx, forwardDz,
                "lead_braking", leadCartAhead.other, playerRiders, preset, activeHudPlayers
            );
            return;
        }

        if (leadCartAhead.coupleEligible) {
            if (
                leadCartAhead.step <= COUPLE_ENGAGE_STEP &&
                distToLead <= COUPLE_ENGAGE_EUCLID &&
                leadCartAhead.other.speed >= 0.10 &&
                closingSpeed <= 0.45
            ) {
                st.coupledToId = leadCartAhead.other.id;
                st.coupledSpeed = leadCartAhead.leadSpeed;
                resetHsrState(st);
                playRiderSound(playerRiders, "note.chime", 0.45, 1.80);
                notifyRiders(playerRiders, ctcsMsg("§b", "fm.msg.coupled"));
                const handled = processCoupledFollower(
                    dim, cart, st, vel, playerRiders, preset, tick, cartSnapById, activeHudPlayers, activeWindPlayers
                );
                if (handled) return;
            }
        } else if (
            !leadCartAhead.isLeadBraking &&
            (distToLead <= ACC_PAUSE_EUCLID || (closingSpeed > 0.25 && distToLead - closingSpeed <= ACC_PAUSE_EUCLID))
        ) {
            // Emergency minimum-gap ACC pause; auto-resumes once gap > 2.85 (never drops into standby)
            resetHsrState(st, true);
            st.lastGovernedSpeed = 0;
            st.accPause = { dx: forwardDx, dz: forwardDz, tick };
            zeroCartVelocity(cart, vel);
            showRiderHud(
                playerRiders,
                formatDebugHud(0, 0, preset, "ACC", "§b", "fm.phase.acc_follow", "§b", "fm.radar.slow_cart", Math.round(distToLead), "§b"),
                activeHudPlayers
            );
            return;
        } else if (!leadCartAhead.isLeadBraking && (leadCartAhead.step <= 3 || distToLead <= ACC_SLOW_EUCLID)) {
            // Gentle slow crawl keeping forward momentum alive while letting slow lead cart pull back to ~4.5 blocks
            resetHsrState(st, true);
            const crawlCap = startRail.isPoweredGolden
                ? Math.max(0.07, Math.min(0.10, leadCartAhead.leadSpeed - 0.10))
                : Math.max(0.07, Math.min(0.12, leadCartAhead.leadSpeed * 0.55));
            if (velSpeed > crawlCap) {
                applyGentleBrake(cart, vel, velSpeed, crawlCap, true);
                st.isBraking = true;
                st.brakingTarget = crawlCap;
            }
            st.lastGovernedSpeed = crawlCap;
            showRiderHud(
                playerRiders,
                formatDebugHud(st.smoothKmh, realBpt, preset, "ACC", "§b", "fm.phase.acc_follow", "§b", "fm.radar.slow_cart", Math.round(distToLead), "§b"),
                activeHudPlayers
            );
            return;
        }
    }

    // === Layer 1 Proactive Terminal Soft-Stop (STRICTLY flat-straight dead-end wall ONLY) ===
    if (startRail.isFlatStraight && wallStep === 1) {
        const loc = cart.location;
        let distToWall = 1.0;
        if (forwardDx === 1) distToWall = (startRail.x + 1) - loc.x;
        else if (forwardDx === -1) distToWall = loc.x - startRail.x;
        else if (forwardDz === 1) distToWall = (startRail.z + 1) - loc.z;
        else if (forwardDz === -1) distToWall = loc.z - startRail.z;

        if (distToWall - velSpeed <= 0.62 || distToWall <= 0.88) {
            const hud = formatDebugHud(
                0,
                0,
                preset,
                "ATP",
                startRail.isPoweredGolden ? "§e" : "§a",
                startRail.isPoweredGolden ? "fm.phase.term_hold" : "fm.phase.term_stop",
                startRail.isPoweredGolden ? "§e" : "§a",
                startRail.isPoweredGolden ? "fm.radar.dismount" : "fm.radar.soft_stop",
                0,
                "§7"
            );
            engagePlayerWallStop(cart, st, vel, startRail, forwardDx, forwardDz, playerRiders, hud, activeHudPlayers);
            return;
        }
    }

    if (
        startRail.isFlatStraight &&
        wallStep === 2 &&
        velSpeed > TARGET_SPEED_PLAYER_WALL &&
        (!st.powerLost || velSpeed > POWER_LOST_UNSAFE_SPEED)
    ) {
        resetHsrState(st, true);
        st.straightStableTicks = 0;
        st.isBraking = true;
        st.brakingTarget = 0;
        applyGentleBrake(cart, vel, velSpeed, TARGET_SPEED_PLAYER_WALL, true);
        showRiderHud(
            playerRiders,
            formatDebugHud(st.smoothKmh, realBpt, preset, "ATP", "§c", "fm.phase.term_brake", "§c", "fm.radar.terminal", clearStraightCount, "§c"),
            activeHudPlayers
        );
        return;
    }

    // === Power-Lost Coasting Mode (>= 20 consecutive plain rails without powered rails) ===
    if (st.powerLost) {
        const isCartHazard = Boolean(collisionRisk || leadCartAhead?.isLeadBraking);

        // If losing power while actively in TP high-speed mode, coast down smoothly instead of abrupt teleport stop
        if (
            inActiveTp &&
            st.tpSpeed > POWER_LOST_TP_EXIT &&
            startRail.isFlatStraight &&
            !startRail.isUnpoweredGolden &&
            clearStraightCount >= SAFE_BUFFER_BLOCKS + 2
        ) {
            const coastSpeed = Math.max(0, st.tpSpeed - POWER_LOST_TP_DECEL);
            const needSafetyBrake = safeLimit < coastSpeed && st.tpSpeed > POWER_LOST_UNSAFE_SPEED;
            const tpDecel = isCartHazard ? BRAKE_DECEL_TP_EMERG : BRAKE_DECEL_TP;
            const desiredSpeed = needSafetyBrake
                ? Math.max(safeLimit, st.tpSpeed - tpDecel)
                : coastSpeed;
            const stepDist = Math.min(desiredSpeed, computeTpMaxSafeStep());

            if (stepDist > POWER_LOST_TP_EXIT) {
                const nativeHandoff = 0.40;
                const tpDelta = Math.max(0, stepDist - nativeHandoff);
                const loc = cart.location;
                const destX = forwardDx !== 0 ? loc.x + forwardDx * tpDelta : startRail.x + 0.5;
                const destZ = forwardDz !== 0 ? loc.z + forwardDz * tpDelta : startRail.z + 0.5;
                const destY = startRail.y + 0.0625;

                const ok = cart.tryTeleport(
                    { x: destX, y: destY, z: destZ },
                    { keepVelocity: true, checkForBlocks: false }
                );
                if (ok) {
                    st.tpSpeed = stepDist;
                    st.isBraking = true;
                    st.brakingTarget = needSafetyBrake ? safeLimit : 0;
                    cart.applyImpulse({
                        x: forwardDx * nativeHandoff - vel.x,
                        y: 0,
                        z: forwardDz * nativeHandoff - vel.z
                    });
                    recordTrailPoint(st, { x: destX, y: destY, z: destZ });
                    updateTpPlainRailProgress(destX, destZ);

                    if (needSafetyBrake) {
                        const phaseKey = isCartHazard ? "fm.phase.emerg_brake" : "fm.phase.atp_brake";
                        showRiderHud(
                            playerRiders,
                            formatDebugHud(st.smoothKmh, realBpt, preset, "ATP", "§c", phaseKey, "§c", radarLabel, clearStraightCount, "§c"),
                            activeHudPlayers
                        );
                    } else {
                        showRiderHud(
                            playerRiders,
                            formatDebugHud(st.smoothKmh, realBpt, preset, "ATO", "§7", "fm.phase.power_lost", "§7", "fm.radar.plain_rail", clearStraightCount, "§7"),
                            activeHudPlayers
                        );
                    }
                    updateRidersWindSound(playerRiders, st.smoothKmh, tick, activeWindPlayers);
                    return;
                }
            }
        }

        // Native coasting without power: no acceleration, no unnecessary braking unless speed exceeds unsafe threshold
        resetHsrState(st);
        st.straightStableTicks = 0;
        st.lastGovernedSpeed = velSpeed;

        const unsafeSpeed = velSpeed > safeLimit && velSpeed > POWER_LOST_UNSAFE_SPEED;
        if (unsafeSpeed) {
            applyGentleBrake(cart, vel, velSpeed, safeLimit, urgentBrake);
            st.isBraking = true;
            st.brakingTarget = safeLimit;
            const phaseKey = isCartHazard ? "fm.phase.emerg_brake" : "fm.phase.atp_brake";
            showRiderHud(
                playerRiders,
                formatDebugHud(st.smoothKmh, realBpt, preset, "ATP", "§c", phaseKey, "§c", radarLabel, clearStraightCount, "§c"),
                activeHudPlayers
            );
        } else {
            showRiderHud(
                playerRiders,
                formatDebugHud(st.smoothKmh, realBpt, preset, "ATO", "§7", "fm.phase.power_lost", "§7", "fm.radar.plain_rail", clearStraightCount, "§7"),
                activeHudPlayers
            );
        }
        return;
    }

    // Unified ACC state indicator: when following a steady lead cart (without collision/lead-braking emergency),
    // keep speedometer & mode steadily Cyan (`§b`) so it NEVER flickers red/yellow!
    const isAccControlling = Boolean(
        leadCartAhead &&
        !collisionRisk &&
        !leadCartAhead.isLeadBraking &&
        (radarLabel === "fm.radar.slow_cart" || radarLabel === "fm.radar.couple_ahead" || leadCartAhead.step <= 8)
    );

    const resolveNativeHudState = (isBraking, actResult, capSpeed) => {
        if ((collisionRisk || leadCartAhead?.isLeadBraking) && isBraking) {
            return { sys: "ATP", mCol: "§c", phase4: "fm.phase.emerg_brake", pCol: "§c", sCol: "§c", count: clearStraightCount };
        }
        if (isAccControlling) {
            const accPhase = leadCartAhead.coupleEligible ? "fm.phase.acc_match" : "fm.phase.acc_follow";
            return { sys: "ACC", mCol: "§b", phase4: accPhase, pCol: "§b", sCol: "§b", count: leadCartAhead.step };
        }
        if (isBraking) {
            return { sys: "ATP", mCol: "§c", phase4: "fm.phase.atp_brake", pCol: "§c", sCol: "§c", count: clearStraightCount };
        }
        if (!startRail.isFlatStraight) {
            return { sys: "ATP", mCol: "§f", phase4: "fm.phase.rail_limit", pCol: "§f", sCol: "§f", count: clearStraightCount };
        }
        if (actResult === "smooth_accel" && velSpeed < capSpeed - 0.04) {
            return { sys: "ATO", mCol: "§e", phase4: "fm.phase.smooth_accel", pCol: "§e", sCol: "§e", count: clearStraightCount };
        }
        return { sys: "ATO", mCol: "§a", phase4: "fm.phase.regular_cruise", pCol: "§a", sCol: "§e", count: clearStraightCount };
    };

    // === Preset: NORMAL (72 km/h pure native rail physics, zero TP, global smooth accel) ===
    if (!preset.useTp) {
        resetHsrState(st);
        let isBraking = false;
        let act = "steady";

        if (velSpeed > safeLimit && velSpeed > MIN_BRAKE_SPEED) {
            applyGentleBrake(cart, vel, velSpeed, safeLimit, urgentBrake);
            st.lastGovernedSpeed = Math.min(velSpeed, safeLimit);
            st.isBraking = true;
            st.brakingTarget = safeLimit;
            isBraking = true;
        } else {
            act = applySmoothNativeSpeed(cart, st, vel, velSpeed, startRail, forwardDx, forwardDz, safeLimit, clearStraightCount);
        }

        const hudState = resolveNativeHudState(isBraking, act, safeLimit);
        showRiderHud(
            playerRiders,
            formatDebugHud(st.smoothKmh, realBpt, preset, hudState.sys, hudState.mCol, hudState.phase4, hudState.pCol, radarLabel, hudState.count, hudState.sCol),
            activeHudPlayers
        );
        return;
    }

    // === Presets: CR200 / CR300 / CR400 / CR450 ===
    if (st.countdownCooldown > 0) st.countdownCooldown--;

    const isStraightTrackNow =
        startRail.isFlatStraight &&
        !startRail.isUnpoweredGolden &&
        velSpeed >= CRUISE_ENGAGE_SPEED &&
        !collisionRisk &&
        !leadCartAhead;

    if (
        isStraightTrackNow &&
        clearStraightCount >= HSR_ENTRY_MIN_STRAIGHT &&
        upcomingPlainRun < UNPOWERED_RAIL_THRESHOLD &&
        safeLimit > REGULAR_CRUISE_BPT + 0.35
    ) {
        st.straightStableTicks = Math.min(100, st.straightStableTicks + 1);
    } else if (!isStraightTrackNow || clearStraightCount < HSR_COUNTDOWN_MIN_STRAIGHT) {
        st.straightStableTicks = 0;
    }

    const canKeepTp =
        inActiveTp &&
        startRail.isFlatStraight &&
        !startRail.isUnpoweredGolden &&
        clearStraightCount >= SAFE_BUFFER_BLOCKS + 2 &&
        safeLimit > TP_HANDOFF_SPEED;

    const canKeepCountdown =
        st.hsrPhase === "countdown" &&
        isStraightTrackNow &&
        clearStraightCount >= HSR_COUNTDOWN_MIN_STRAIGHT &&
        upcomingPlainRun < UNPOWERED_RAIL_THRESHOLD &&
        safeLimit > REGULAR_CRUISE_BPT + 0.15;

    const canStartCountdown =
        st.hsrPhase === "idle" &&
        st.countdownCooldown <= 0 &&
        isStraightTrackNow &&
        velSpeed >= HSR_ENTRY_MIN_SPEED &&
        st.straightStableTicks >= HSR_ENTRY_STABLE_TICKS &&
        clearStraightCount >= HSR_ENTRY_MIN_STRAIGHT &&
        upcomingPlainRun < UNPOWERED_RAIL_THRESHOLD &&
        safeLimit > REGULAR_CRUISE_BPT + 0.35;

    if (!canKeepTp && !canKeepCountdown && !canStartCountdown) {
        resetHsrState(st);
        let isBraking = false;
        let act = "steady";
        const targetNative = Math.min(safeLimit, REGULAR_CRUISE_BPT);

        if (velSpeed > safeLimit && velSpeed > MIN_BRAKE_SPEED) {
            applyGentleBrake(cart, vel, velSpeed, safeLimit, urgentBrake);
            st.lastGovernedSpeed = Math.min(velSpeed, safeLimit);
            st.isBraking = true;
            st.brakingTarget = safeLimit;
            isBraking = true;
        } else {
            act = applySmoothNativeSpeed(cart, st, vel, velSpeed, startRail, forwardDx, forwardDz, targetNative, clearStraightCount);
        }

        const hudState = resolveNativeHudState(isBraking, act, targetNative);
        showRiderHud(
            playerRiders,
            formatDebugHud(st.smoothKmh, realBpt, preset, hudState.sys, hudState.mCol, hudState.phase4, hudState.pCol, radarLabel, hudState.count, hudState.sCol),
            activeHudPlayers
        );
        return;
    }

    if (canStartCountdown) {
        st.hsrPhase = "countdown";
        st.countdownTicks = HSR_COUNTDOWN_TICKS;
        st.tpSpeed = 0;
    }

    if (st.hsrPhase === "countdown") {
        const regularCap = Math.min(safeLimit, REGULAR_CRUISE_BPT);
        if (velSpeed > regularCap + 0.02) {
            applyGentleBrake(cart, vel, velSpeed, regularCap, urgentBrake);
            st.lastGovernedSpeed = Math.min(velSpeed, regularCap);
            st.isBraking = true;
            st.brakingTarget = regularCap;
        } else {
            applySmoothNativeSpeed(cart, st, vel, velSpeed, startRail, forwardDx, forwardDz, regularCap, clearStraightCount);
        }

        st.countdownTicks--;
        const secLeft = Math.max(1, Math.ceil(st.countdownTicks / 20));
        if (st.countdownTicks === 59 || st.countdownTicks === 39 || st.countdownTicks === 19) {
            playCountdownBeep(playerRiders, false);
        }
        const blink = Math.floor(tick / 5) % 2 === 0;
        const pCol = blink ? "§e" : "§c";

        if (st.countdownTicks <= 0) {
            st.hsrPhase = "accel";
            st.tpSpeed = Math.max(velSpeed, REGULAR_CRUISE_BPT);
            playCountdownBeep(playerRiders, true);
        }

        showRiderHud(
            playerRiders,
            formatDebugHud(st.smoothKmh, realBpt, preset, "ATO", "§e", "fm.phase.countdown", pCol, radarLabel, clearStraightCount, "§f", [String(secLeft)]),
            activeHudPlayers
        );
        return;
    }

    const prevSpeed = Math.max(st.tpSpeed, velSpeed, REGULAR_CRUISE_BPT);
    let desiredSpeed;
    let sysMode3;
    let mCol;
    let phase4;
    let pCol;
    let sCol;

    if (prevSpeed < safeLimit - 0.03) {
        desiredSpeed = Math.min(safeLimit, prevSpeed + preset.accelPerTick);
        st.hsrPhase = "accel";
        sysMode3 = "TP";
        mCol = "§e";
        phase4 = "fm.phase.hsr_accel";
        pCol = "§e";
        sCol = "§e";
    } else if (prevSpeed > safeLimit + 0.05) {
        const isEmergencyBrake = Boolean(collisionRisk || leadCartAhead?.isLeadBraking);
        const fastClosingSlowCart = Boolean(leadCartAhead && prevSpeed - leadCartAhead.leadSpeed > 0.6);
        const tpDecel = (isEmergencyBrake || fastClosingSlowCart) ? BRAKE_DECEL_TP_EMERG : BRAKE_DECEL_TP;
        desiredSpeed = Math.max(safeLimit, prevSpeed - tpDecel);
        st.isBraking = true;
        st.brakingTarget = safeLimit;
        if (isAccControlling) {
            sysMode3 = "ACC";
            mCol = "§b";
            phase4 = leadCartAhead.coupleEligible ? "fm.phase.acc_match" : "fm.phase.acc_follow";
            pCol = "§b";
            sCol = "§b";
        } else {
            sysMode3 = "ATP";
            mCol = "§c";
            phase4 = isEmergencyBrake ? "fm.phase.emerg_brake" : "fm.phase.atp_brake";
            pCol = "§c";
            sCol = "§c";
        }
    } else {
        desiredSpeed = safeLimit;
        st.hsrPhase = "cruise";
        sysMode3 = "TP";
        mCol = "§a";
        phase4 = "fm.phase.hsr_cruise";
        pCol = "§a";
        sCol = "§a";
    }

    const maxSafeStep = computeTpMaxSafeStep();
    const stepDist = Math.min(desiredSpeed, maxSafeStep);

    if (stepDist <= TP_HANDOFF_SPEED) {
        resetHsrState(st, true);
        st.isBraking = true;
        st.brakingTarget = safeLimit;
        if (velSpeed > safeLimit && velSpeed > MIN_BRAKE_SPEED) {
            applyGentleBrake(cart, vel, velSpeed, safeLimit, true);
        }
        const isEmergencyExit = Boolean(collisionRisk || leadCartAhead?.isLeadBraking);
        const exitSys = isAccControlling ? "ACC" : "ATP";
        const exitCol = isAccControlling ? "§b" : "§c";
        const exitPhase = isAccControlling
            ? (leadCartAhead.coupleEligible ? "fm.phase.acc_match" : "fm.phase.acc_follow")
            : (isEmergencyExit ? "fm.phase.emerg_brake" : "fm.phase.atp_brake");
        showRiderHud(
            playerRiders,
            formatDebugHud(st.smoothKmh, realBpt, preset, exitSys, exitCol, exitPhase, exitCol, radarLabel, clearStraightCount, exitCol),
            activeHudPlayers
        );
        return;
    }

    const nativeHandoff = 0.40;
    const tpDelta = Math.max(0, stepDist - nativeHandoff);
    const loc = cart.location;

    const destX = forwardDx !== 0 ? loc.x + forwardDx * tpDelta : startRail.x + 0.5;
    const destZ = forwardDz !== 0 ? loc.z + forwardDz * tpDelta : startRail.z + 0.5;
    const destY = startRail.y + 0.0625;

    const ok = cart.tryTeleport(
        { x: destX, y: destY, z: destZ },
        { keepVelocity: true, checkForBlocks: false }
    );

    if (ok) {
        st.tpSpeed = stepDist;
        const targetVx = forwardDx * nativeHandoff;
        const targetVz = forwardDz * nativeHandoff;
        cart.applyImpulse({
            x: targetVx - vel.x,
            y: 0,
            z: targetVz - vel.z
        });
        recordTrailPoint(st, { x: destX, y: destY, z: destZ });
        updateTpPlainRailProgress(destX, destZ);
        showRiderHud(
            playerRiders,
            formatDebugHud(st.smoothKmh, realBpt, preset, sysMode3, mCol, phase4, pCol, radarLabel, clearStraightCount, sCol),
            activeHudPlayers
        );
        updateRidersWindSound(playerRiders, st.smoothKmh, tick, activeWindPlayers);
    } else {
        resetHsrState(st, true);
        if (velSpeed > safeLimit && velSpeed > MIN_BRAKE_SPEED) {
            applyGentleBrake(cart, vel, velSpeed, safeLimit, true);
            st.isBraking = true;
            st.brakingTarget = safeLimit;
        }
        showRiderHud(
            playerRiders,
            formatDebugHud(st.smoothKmh, realBpt, preset, "ATP", "§e", "fm.phase.chunk_wait", "§e", "fm.radar.chunk", clearStraightCount, "§e"),
            activeHudPlayers
        );
    }
}

function indexSnapInRailMap(railCartMap, snap, fx, fy, fz) {
    // Index at fy, fy - 1, and fy + 1 (matching findCurrentRail on flat and slope transitions) with ZERO dim.getBlock() calls!
    for (let dy = -1; dy <= 1; dy++) {
        const key = `${fx},${fy + dy},${fz}`;
        let bucket = railCartMap.get(key);
        if (!bucket) {
            bucket = [];
            railCartMap.set(key, bucket);
        }
        bucket.push(snap);
    }
}

system.runInterval(() => {
    const tick = system.currentTick;
    const players = world.getAllPlayers();
    if (players.length === 0) return;

    const activeHudPlayers = new Set();
    const activeWindPlayers = new Set();

    // === Ultra-Fast Pre-Check: Find ONLY players actively riding a minecart (zero getEntities / getBlock when idle!) ===
    const ridingCartsByDim = new Map(); // dimId -> { dim, carts: Map<cartId, { cart, riders: Player[] }> }
    const ridingCartIds = new Set();

    for (const player of players) {
        try {
            const ridingComp = player.getComponent("minecraft:riding");
            const vehicle = ridingComp ? ridingComp.entityRidingOn : undefined;
            if (!vehicle || vehicle.typeId !== "minecraft:minecart") continue;

            const dim = player.dimension;
            let dimEntry = ridingCartsByDim.get(dim.id);
            if (!dimEntry) {
                dimEntry = { dim, carts: new Map() };
                ridingCartsByDim.set(dim.id, dimEntry);
            }
            let cartEntry = dimEntry.carts.get(vehicle.id);
            if (!cartEntry) {
                cartEntry = { cart: vehicle, riders: [] };
                dimEntry.carts.set(vehicle.id, cartEntry);
            }
            cartEntry.riders.push(player);
            ridingCartIds.add(vehicle.id);
        } catch {
            // Ignore transient player/dimension states
        }
    }

    // Process recently-dismounted carts still finishing dismount handbrake / push-unlock without scanning the world
    if (activeHeldCarts.size > 0) {
        const emptyMap = new Map();
        for (const heldId of Array.from(activeHeldCarts)) {
            if (ridingCartIds.has(heldId)) continue;
            try {
                const heldCart = world.getEntity(heldId);
                if (!heldCart) {
                    activeHeldCarts.delete(heldId);
                    continue;
                }
                const loc = heldCart.location;
                const snap = {
                    cart: heldCart,
                    id: heldCart.id,
                    typeId: heldCart.typeId,
                    isRegular: true,
                    hasPlayer: false,
                    playerRiders: [],
                    rail: null,
                    x: loc.x,
                    y: loc.y,
                    z: loc.z,
                    vx: 0,
                    vz: 0,
                    speed: 0
                };
                processMinecart(heldCart.dimension, heldCart, snap, tick, emptyMap, emptyMap, activeHudPlayers, activeWindPlayers);
            } catch {
                activeHeldCarts.delete(heldId);
            }
        }
    }

    // === Process Active Riding Dimensions (ZERO Pass 0 getBlock calls!) ===
    for (const { dim, carts: ridingMap } of ridingCartsByDim.values()) {
        const cartSnapById = new Map();
        const railCartMap = new Map();

        // Pass 0: Only query nearby minecarts around RIDING players; index by integer coords with ZERO getBlock()!
        for (const { cart: riderCart } of ridingMap.values()) {
            try {
                const nearbyCarts = dim.getEntities({
                    location: riderCart.location,
                    maxDistance: PLAYER_SCAN_DISTANCE,
                    families: ["minecart"]
                });

                for (const c of nearbyCarts) {
                    if (cartSnapById.has(c.id)) continue;
                    try {
                        const loc = c.location;
                        const isRegular = c.typeId === "minecraft:minecart";
                        const rideEntry = ridingMap.get(c.id);
                        const playerRiders = rideEntry ? rideEntry.riders : [];
                        const hasPlayer = playerRiders.length > 0;

                        const prevSt = cartStates.get(c.id);
                        const prevTrack = nearbyCartTrack.get(c.id);
                        let deltaVx = 0;
                        let deltaVz = 0;
                        let deltaSpeed = 0;
                        let hasDelta = false;
                        if (prevTrack) {
                            const dt = tick - prevTrack.tick;
                            if (dt > 0 && dt <= 5) {
                                deltaVx = (loc.x - prevTrack.x) / dt;
                                deltaVz = (loc.z - prevTrack.z) / dt;
                                deltaSpeed = Math.hypot(deltaVx, deltaVz);
                                hasDelta = true;
                            }
                        }

                        let vx = 0;
                        let vz = 0;
                        let speed = 0;

                        const heldStopped = Boolean(
                            prevSt && (prevSt.stoppedAtWall || prevSt.collisionHold || prevSt.dismountHold || prevSt.accPause)
                        );
                        if (heldStopped) {
                            vx = 0;
                            vz = 0;
                            speed = 0;
                        } else if (prevSt && prevSt.tpSpeed > 0.1) {
                            vx = prevSt.dirX * prevSt.tpSpeed;
                            vz = prevSt.dirZ * prevSt.tpSpeed;
                            speed = prevSt.tpSpeed;
                        } else if (prevSt && prevSt.coupledToId) {
                            vx = prevSt.dirX * prevSt.coupledSpeed;
                            vz = prevSt.dirZ * prevSt.coupledSpeed;
                            speed = prevSt.coupledSpeed;
                        } else {
                            const v = c.getVelocity();
                            const vSpd = Math.hypot(v.x, v.z);
                            // Prefer real position-delta velocity when getVelocity() under-reports on empty/mob/freight minecarts
                            if (hasDelta && deltaSpeed > Math.max(vSpd, 0.02)) {
                                vx = deltaVx;
                                vz = deltaVz;
                                speed = deltaSpeed;
                            } else {
                                vx = v.x;
                                vz = v.z;
                                speed = vSpd;
                            }
                        }

                        const isStopped = heldStopped || speed <= 0.05;
                        const prevSnapSpeed = prevTrack ? prevTrack.speed : (prevSt && prevSt.lastSnapSpeed !== undefined ? prevSt.lastSnapSpeed : speed);
                        const decelDetected = !isStopped && (prevSnapSpeed - speed > 0.035);
                        const isBraking = !isStopped && Boolean((prevSt && prevSt.isBraking) || decelDetected);
                        const brakingTarget = prevSt && prevSt.isBraking ? prevSt.brakingTarget : 0;
                        if (prevSt) {
                            prevSt.lastSnapSpeed = speed;
                        }
                        nearbyCartTrack.set(c.id, { x: loc.x, y: loc.y, z: loc.z, tick, vx, vz, speed });

                        const snap = {
                            cart: c,
                            id: c.id,
                            typeId: c.typeId,
                            isRegular,
                            hasPlayer,
                            playerRiders,
                            rail: null, // Lazily resolved only for actively processed player carts
                            x: loc.x,
                            y: loc.y,
                            z: loc.z,
                            vx,
                            vz,
                            speed,
                            isStopped,
                            isBraking,
                            brakingTarget
                        };

                        cartSnapById.set(c.id, snap);
                        indexSnapInRailMap(railCartMap, snap, Math.floor(loc.x), Math.floor(loc.y), Math.floor(loc.z));
                    } catch {
                        // Ignore invalid entity
                    }
                }
            } catch {
                // Ignore transient errors
            }
        }

        // Pass 1 & Pass 2: Topological order — uncoupled lead carts first, coupled followers by chain depth
        const cartsToProcess = [];
        for (const snap of cartSnapById.values()) {
            if (snap.hasPlayer || (coupleAnyMode && snap.isRegular && snap.speed > 0.04)) {
                cartsToProcess.push(snap);
            }
        }

        cartsToProcess.sort((a, b) => getCouplingDepth(a.id) - getCouplingDepth(b.id));

        for (const snap of cartsToProcess) {
            try {
                processMinecart(dim, snap.cart, snap, tick, railCartMap, cartSnapById, activeHudPlayers, activeWindPlayers);
            } catch {
                // Ignore transient entity lifecycle errors
            }
        }
    }

    // Release HUD tag & wind audio on any player not actively riding / below wind speed
    for (const player of players) {
        if (!activeHudPlayers.has(player.id)) {
            try {
                if (player.hasTag(HUD_ACTIVE_TAG)) {
                    player.removeTag(HUD_ACTIVE_TAG);
                }
            } catch {
                // Ignore
            }
        }
        if (!activeWindPlayers.has(player.id)) {
            stopPlayerWindSound(player);
        }
    }

    if (tick % 200 === 0) {
        for (const [id, st] of cartStates) {
            if (tick - st.lastTick > 100 && !activeHeldCarts.has(id)) {
                cartStates.delete(id);
            }
        }
        for (const [id, trk] of nearbyCartTrack) {
            if (tick - trk.tick > 100) {
                nearbyCartTrack.delete(id);
            }
        }
    }
}, 1);
