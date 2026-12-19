import {
    world,
    system,
    CommandPermissionLevel,
    CustomCommandParamType,
    CustomCommandStatus
} from "@minecraft/server";

console.info("\u001b[32m[FasterMine] Release v2.0.0 - High-Speed Rail System Ready!\u001b[0m");

// === Unit Conversion ===
// 1 block = 1 meter, 20 ticks = 1 second => 1 block/tick = 20 m/s = 72 km/h
const BPT_TO_KMH = 72;

// === Speed Presets (/fm <normal|cr200|cr300|cr400|cr450>) ===
// Real-world China Railway Fuxing EMU maximum operating speeds:
const PRESETS = {
    normal: {
        id: "normal",
        label: "原版常规",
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

let activePresetId = "cr200"; // Default: Realm-safe CR200 (200 km/h)
let hudEnabled = true;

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

// === Safety & ATP (Automatic Train Protection) Constants ===
const PLAYER_SCAN_DISTANCE = 48;
const MIN_LOOKAHEAD_STEPS = 24;            // Always scans past HSR_ENTRY_MIN_STRAIGHT (20 blocks) even at 72 km/h
const MAX_LOOKAHEAD_STEPS = 58;            // Covers full CR450 braking runway inside tick-distance=4 (64 blocks)

const SAFE_BUFFER_BLOCKS = 4;
const BRAKE_DECEL_NATIVE = 0.08;           // Silky comfort braking curve for urban & native cruising (~10 blocks smooth glide)
const BRAKE_DECEL_TP = 0.35;               // Kinematic braking curve ONLY while actively in TP high-speed cruise
const MAX_SINGLE_TICK_BRAKE = 0.35;        // Smooth outside buffer; immediate full brake inside SAFE_BUFFER_BLOCKS

// Global smooth acceleration control (governs BOTH script boost AND vanilla powered-rail surges)
const ACCEL_GOVERN_MIN_SPEED = 0.32;       // Below 23 km/h allow crisp station launch without throttling
const GLOBAL_ACCEL_URBAN = 0.012;          // ~17 km/h/s on twisty urban short straights (< 14 blocks)
const GLOBAL_ACCEL_MAINLINE = 0.022;       // ~32 km/h/s on open straight tracks (>= 14 blocks)

const CRUISE_ENGAGE_SPEED = 0.35;          // Minimum speed before regular cruise kicks in
const REGULAR_CRUISE_BPT = 1.00;           // 72 km/h regular cruise held during 3s pre-HSR countdown
const HSR_COUNTDOWN_TICKS = 60;            // 3.0s (60 ticks) flashing countdown before HSR ramp-up
const HSR_ENTRY_MIN_STRAIGHT = 20;         // Minimum straight blocks ahead required to start HSR countdown (prevents urban false triggers)
const HSR_COUNTDOWN_MIN_STRAIGHT = 14;     // Abort countdown if straight runway shrinks below 14 blocks
const HSR_ENTRY_MIN_SPEED = 0.65;          // Must already be cruising smoothly before entering countdown
const HSR_ENTRY_STABLE_TICKS = 10;         // Must stay on stable straight track for 0.5s before countdown starts
const HSR_ABORT_COOLDOWN_TICKS = 20;       // 1.0s cooldown after an aborted countdown
const TP_HANDOFF_SPEED = 0.90;

const TARGET_SPEED_CURVE = 0.30;           // 90° curves, 45° diagonal zigzags, misaligned junctions
const TARGET_SPEED_VALLEY = 0.28;          // V-shaped / U-shaped downhill -> uphill transitions
const TARGET_SPEED_UPHILL_POWERED = 0.34;  // Active golden_rail uphill (+0.06 boost => ~0.40 < 0.51 threshold)
const TARGET_SPEED_UPHILL = 0.42;          // Unpowered uphill (preserves climb momentum while < 0.51)
const TARGET_SPEED_DOWNHILL = 0.36;        // Downhill crest & descent (extra margin against crest jump)
const TARGET_SPEED_STATION = 0.35;         // Unpowered golden_rail brake rail
const TARGET_SPEED_PLAYER_WALL = 0.14;     // Player-occupied cart gentle crawl into terminal solid wall
const TARGET_SPEED_UNLOADED = 0.55;        // Approaching unloaded chunk boundary (ATP auto slow-down)

const MIN_BRAKE_SPEED = 0.12;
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

// Connected rail endpoints: [ [dx0, dy0, dz0], [dx1, dy1, dz1] ]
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

// Per-cart telemetry, countdown, TP cruise, wall-stop, and dismount state
const cartStates = new Map();

// Per-player wind-roar audio state: playerId -> { tier, lastPlayTick }
const windSoundStates = new Map();
const WIND_RETRIGGER_TICKS = 140; // ~7s refresh in case client finishes single loop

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

function playCountdownBeep(playerRiders, isLaunch) {
    for (const rider of playerRiders) {
        try {
            if (isLaunch) {
                rider.playSound("note.chime", { volume: 0.40, pitch: 1.50 });
            } else {
                rider.playSound("note.hat", { volume: 0.30, pitch: 1.25 });
            }
        } catch {
            // Ignore
        }
    }
}

// === Register Native Custom Command: /fm <normal|cr200|cr300|cr400|cr450|status> ===
system.beforeEvents.startup.subscribe(({ customCommandRegistry }) => {
    customCommandRegistry.registerEnum("fm:preset", ["normal", "cr200", "cr300", "cr400", "cr450", "status"]);

    customCommandRegistry.registerCommand(
        {
            name: "fm:fm",
            description: "Faster Minecarts 速度档位切换 (normal|cr200|cr300|cr400|cr450|status)",
            permissionLevel: CommandPermissionLevel.Admin,
            optionalParameters: [{ type: CustomCommandParamType.Enum, name: "fm:preset" }],
            cheatsRequired: false
        },
        (origin, presetArg) => {
            const arg = presetArg === undefined || presetArg === null
                ? "status"
                : String(presetArg).trim().toLowerCase();

            if (arg === "status" || arg === "") {
                const p = getActivePreset();
                return {
                    status: CustomCommandStatus.Success,
                    message: `§b[FasterMine] 当前档位: §e${p.label} (${p.id}) §7| 最高时速 §a${p.maxKmh} km/h §7| 可选: normal / cr200 / cr300 / cr400 / cr450`
                };
            }

            if (!PRESETS[arg]) {
                return {
                    status: CustomCommandStatus.Failure,
                    message: "§c[FasterMine] 未知档位，请使用: /fm normal | cr200 | cr300 | cr400 | cr450 | status"
                };
            }

            const target = PRESETS[arg];
            system.run(() => {
                applyPreset(arg);
                console.info(`[FasterMine] 档位已切换为 ${target.label} (${target.id}, ${target.maxKmh} km/h)`);
                world.sendMessage(
                    `§b[FasterMine] §a全局列车档位已切换为 §e${target.label} §7(最高 §e${target.maxKmh} km/h§7)`
                );
            });

            return {
                status: CustomCommandStatus.Success,
                message: `§a[FasterMine] 正在切换至 ${target.label} (${target.maxKmh} km/h)...`
            };
        }
    );
});

// Restore saved preset once world loads
world.afterEvents.worldLoad.subscribe(() => {
    loadSavedPreset();
    const p = getActivePreset();
    console.info(`[FasterMine] Loaded preset: ${p.label} (${p.id}, ${p.maxKmh} km/h)`);
});

// Clean up HUD tag & wind audio if player disconnects while riding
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

// Optional fallback via /scriptevent for automation / command blocks
system.afterEvents.scriptEventReceive.subscribe((ev) => {
    const { id, message } = ev;
    const msg = (message || "").trim().toLowerCase();

    if (id === "fm:preset" && PRESETS[msg]) {
        applyPreset(msg);
        const target = getActivePreset();
        world.sendMessage(`§b[FasterMine] §a档位已切换为 §e${target.label} §7(${target.maxKmh} km/h)`);
    } else if (id === "fm:hud") {
        if (msg === "on" || msg === "true" || msg === "1") {
            hudEnabled = true;
            world.sendMessage("§a[FasterMine] 仪表盘 HUD 已开启");
        } else if (msg === "off" || msg === "false" || msg === "0") {
            hudEnabled = false;
            world.sendMessage("§e[FasterMine] 仪表盘 HUD 已关闭");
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

function applyKinematicLimit(rawHazardSpeed, step, decel) {
    if (step <= SAFE_BUFFER_BLOCKS) return rawHazardSpeed;
    const dist = step - SAFE_BUFFER_BLOCKS;
    return Math.sqrt(rawHazardSpeed * rawHazardSpeed + 2 * decel * dist);
}

function analyzeTrackAhead(dim, startRail, dirVecX, dirVecZ, lookaheadSteps, decel) {
    let targetSpeed = Infinity;
    let sawDownhill = false;
    let radarLabel = "直道巡航";
    let nearestHazardStep = Infinity;
    let wallStep = -1;

    const updateLimit = (limit, label4, step) => {
        if (limit < targetSpeed) {
            targetSpeed = limit;
            radarLabel = label4;
            nearestHazardStep = step;
        }
    };

    if (startRail.isCurve) {
        updateLimit(TARGET_SPEED_CURVE, "弯道限速", 0);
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
            updateLimit(cap, startRail.isPoweredGolden ? "动力上坡" : "普通上坡", 0);
        } else if (slopeSign < 0) {
            sawDownhill = true;
            updateLimit(TARGET_SPEED_DOWNHILL, "下坡控速", 0);
        }
    }

    let clearStraightOpen = startRail.isFlatStraight && !startRail.isUnpoweredGolden;
    let clearStraightCount = 0;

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
            const endBlock = safeGetBlock(dim, nx, expectedY, nz);
            if (endBlock === undefined) {
                updateLimit(applyKinematicLimit(TARGET_SPEED_UNLOADED, step, decel), "区块加载", step);
            } else if (isSolidObstacle(endBlock)) {
                const railAbove = getRailInfo(dim, nx, expectedY + 1, nz);
                if (curRail.isFlatStraight && !railAbove) {
                    wallStep = step;
                    updateLimit(applyKinematicLimit(TARGET_SPEED_PLAYER_WALL, step, decel), "前方终点", step);
                }
            }
            break;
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
            updateLimit(applyKinematicLimit(TARGET_SPEED_STATION, step, decel), "前方减速", step);
        }

        if (nextRail.isCurve || isMisaligned) {
            updateLimit(applyKinematicLimit(TARGET_SPEED_CURVE, step, decel), "前方弯道", step);
        }

        if (nextRail.isSlope) {
            const asc = ASCENDING_VEC[nextRail.dir];
            const slopeSign = nextExit[0] * asc[0] + nextExit[2] * asc[1];

            if (slopeSign > 0) {
                if (sawDownhill) {
                    updateLimit(applyKinematicLimit(TARGET_SPEED_VALLEY, step, decel), "前方谷底", step);
                } else {
                    const uphillRaw = nextRail.isPoweredGolden
                        ? TARGET_SPEED_UPHILL_POWERED
                        : TARGET_SPEED_UPHILL;
                    updateLimit(applyKinematicLimit(uphillRaw, step, decel), "前方上坡", step);
                }
            } else if (slopeSign < 0) {
                sawDownhill = true;
                updateLimit(applyKinematicLimit(TARGET_SPEED_DOWNHILL, step, decel), "前方下坡", step);
            }
        } else if (droppedY) {
            sawDownhill = true;
            updateLimit(applyKinematicLimit(TARGET_SPEED_DOWNHILL, step, decel), "前方落差", step);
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
        radarLabel,
        nearestHazardStep,
        wallStep
    };
}

function applyGentleBrake(cart, vel, velSpeed, safeLimit, urgent) {
    if (velSpeed <= safeLimit || velSpeed <= MIN_BRAKE_SPEED) return;

    const desiredSpeed = urgent
        ? safeLimit
        : Math.max(safeLimit, velSpeed - MAX_SINGLE_TICK_BRAKE);

    const factor = Math.max(-0.85, Math.min(0, desiredSpeed / velSpeed - 1));
    const impulseY = vel.y > safeLimit ? Math.max(-0.40, safeLimit - vel.y) : 0;

    cart.applyImpulse({
        x: vel.x * factor,
        y: impulseY,
        z: vel.z * factor
    });
}

/**
 * Global smooth speed controller for native rail movement:
 * Caps acceleration rate (including throttling sudden +0.06 vanilla powered-rail jolts on flat straights)
 * while preserving crisp station launch (< ACCEL_GOVERN_MIN_SPEED) and full torque on slopes.
 */
function applySmoothNativeSpeed(cart, st, vel, velSpeed, startRail, forwardDx, forwardDz, targetCap, clearStraightCount) {
    const accelStep = clearStraightCount >= HSR_COUNTDOWN_MIN_STRAIGHT
        ? GLOBAL_ACCEL_MAINLINE
        : GLOBAL_ACCEL_URBAN;

    // Reference previous speed so sudden powered-rail jolts get smoothed cleanly
    const baseSpeed = st.lastGovernedSpeed > 0
        ? Math.min(st.lastGovernedSpeed, velSpeed)
        : velSpeed;

    // Desired speed ceiling this tick under global acceleration limit
    const accelCeiling = velSpeed >= ACCEL_GOVERN_MIN_SPEED
        ? Math.min(targetCap, baseSpeed + accelStep)
        : targetCap;

    if (startRail.isFlatStraight && !startRail.isUnpoweredGolden) {
        if (velSpeed > accelCeiling + 0.004 && velSpeed > ACCEL_GOVERN_MIN_SPEED) {
            // Trim excess powered-rail surge down to smooth acceleration ramp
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
            hsrPhase: "idle",    // "idle" | "countdown" | "accel" | "cruise"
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
            dismountHold: null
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

/**
 * Fixed-width inline TPS/MSPT suffix when scoreboard metrics are enabled.
 */
function buildTpsSuffix(rider) {
    try {
        const hasMspt = rider.hasTag("mspt_");
        const hasTps = hasMspt || rider.hasTag("tps_");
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

function showRiderHud(playerRiders, baseText, activeHudPlayers) {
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
            rider.onScreenDisplay.setActionBar(`${baseText}${tpsSuffix}`);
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
 * Original high-tech debug dashboard layout with strictly constant width (no §l bold bleed, no ? tofu):
 *   » 350 km/h ( 97.2 m/s | 4.86格/t) | CR400/高速巡航 | 目标350 | 直道巡航(直44格) [| TPS:20 MSPT:50]
 */
function formatDebugHud(kmhNum, realBpt, preset, phase4, phaseColor, radar4, straightCount, speedColor) {
    const sCol = speedColor || "§e";
    const pCol = phaseColor || "§a";
    const spd = padNum(kmhNum, 3);
    const ms = Math.max(0, kmhNum / 3.6).toFixed(1).padStart(5, "0");
    const bpt = Math.max(0, realBpt).toFixed(2).padStart(4, "0");
    const cap = padNum(preset.maxKmh, 3);
    const dist = padNum(Math.min(99, Math.max(0, straightCount)), 2);
    return `§b» §r${sCol}${spd} km/h §7(${ms} m/s | ${bpt}格/t) §f| §a${preset.hudCode}§7/${pCol}${phase4} §f| 目标§e${cap} §7| ${radar4}(直${dist}格)`;
}

function processMinecart(dim, cart, tick, activeHudPlayers, activeWindPlayers) {
    const playerRiders = getPlayerRiders(cart);
    const hasPlayer = playerRiders.length > 0;

    // Fast path for non-player minecarts that were never ridden by a player:
    // 100% untouched vanilla max_speed (0.4) & vanilla bounce so redstone machines never break.
    const existingSt = cartStates.get(cart.id);
    if (!hasPlayer && (!existingSt || (!existingSt.hadPlayer && !existingSt.inHsrMode && !existingSt.dismountHold && !existingSt.pushLocked))) {
        return;
    }

    const { st, realBpt } = getOrUpdateCartState(cart, tick);
    const vel = cart.getVelocity();
    const velSpeed = Math.hypot(vel.x, vel.z);
    const startRail = findCurrentRail(dim, cart.location);

    // === Transition: Player JUST Dismounted ===
    if (!hasPlayer) {
        if (st.inHsrMode) {
            safeTriggerEvent(cart, "fm:exit_hsr");
            st.inHsrMode = false;
        }

        if (st.hadPlayer) {
            st.hadPlayer = false;
            resetHsrState(st);
            st.smoothKmh = 0;
            st.prevForwardDx = 0;
            st.prevForwardDz = 0;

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
        return;
    }

    // === Player IS Seated in Minecart ===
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
                formatDebugHud(0, 0, preset, "终点驻停", "§e", "下车解除", 0, "§7"),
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
                formatDebugHud(0, 0, preset, "终点停靠", "§a", "平稳停靠", 0, "§7"),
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
                formatDebugHud(st.smoothKmh, realBpt, preset, "离轨滑行", "§7", "轨道脱离", 0, "§f"),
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
                    startRail.isPoweredGolden ? "终点驻停" : "终点停靠",
                    startRail.isPoweredGolden ? "§e" : "§a",
                    startRail.isPoweredGolden ? "下车解除" : "拦截回弹",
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

    const effectiveSpeed = Math.max(velSpeed, st.tpSpeed, realBpt);
    if (effectiveSpeed <= 0.05) {
        resetHsrState(st);
        st.straightStableTicks = 0;
        st.prevForwardDx = 0;
        st.prevForwardDz = 0;
        st.lastGovernedSpeed = 0;
        st.wasOnFlatStraight = startRail.isFlatStraight;
        showRiderHud(
            playerRiders,
            formatDebugHud(0, 0, preset, "车辆待机", "§7", "轨道就绪", 0, "§7"),
            activeHudPlayers
        );
        return;
    }

    const dirVecX = velSpeed > 0.05 ? vel.x : st.dirX;
    const dirVecZ = velSpeed > 0.05 ? vel.z : st.dirZ;

    // CRITICAL: Only use BRAKE_DECEL_TP when ACTUALLY in active TP cruise!
    // When running in native physics (idle/countdown/normal), ALWAYS use early gentle BRAKE_DECEL_NATIVE (0.14)!
    const inActiveTp = st.hsrPhase === "accel" || st.hsrPhase === "cruise";
    const activeDecel = inActiveTp ? BRAKE_DECEL_TP : BRAKE_DECEL_NATIVE;
    const dynamicLookahead = Math.min(
        MAX_LOOKAHEAD_STEPS,
        Math.max(MIN_LOOKAHEAD_STEPS, Math.ceil(Math.max(effectiveSpeed, 1.0) * 8) + SAFE_BUFFER_BLOCKS + 4)
    );

    const track = analyzeTrackAhead(dim, startRail, dirVecX, dirVecZ, dynamicLookahead, activeDecel);
    const safeLimit = Math.min(track.targetSpeed, preset.maxBpt);
    const { forwardDx, forwardDz, clearStraightCount, radarLabel, nearestHazardStep, wallStep } = track;

    st.prevForwardDx = forwardDx;
    st.prevForwardDz = forwardDz;
    st.wasOnFlatStraight = startRail.isFlatStraight;

    // Inside SAFE_BUFFER_BLOCKS (<= 4 blocks from hazard), brake immediately with zero single-tick lag!
    const urgentBrake = nearestHazardStep <= SAFE_BUFFER_BLOCKS;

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
                startRail.isPoweredGolden ? "终点驻停" : "终点停靠",
                startRail.isPoweredGolden ? "§e" : "§a",
                startRail.isPoweredGolden ? "下车解除" : "平稳停靠",
                0,
                "§7"
            );
            engagePlayerWallStop(cart, st, vel, startRail, forwardDx, forwardDz, playerRiders, hud, activeHudPlayers);
            return;
        }
    }

    if (startRail.isFlatStraight && wallStep === 2 && velSpeed > TARGET_SPEED_PLAYER_WALL) {
        resetHsrState(st, true);
        st.straightStableTicks = 0;
        applyGentleBrake(cart, vel, velSpeed, TARGET_SPEED_PLAYER_WALL, true);
        showRiderHud(
            playerRiders,
            formatDebugHud(st.smoothKmh, realBpt, preset, "终点强刹", "§c", "前方终点", clearStraightCount, "§c"),
            activeHudPlayers
        );
        return;
    }

    // === Preset: NORMAL (72 km/h pure native rail physics, zero TP, global smooth accel) ===
    if (!preset.useTp) {
        resetHsrState(st);
        let phase4 = "常规巡航";
        let pCol = "§a";
        let sCol = "§e";

        if (velSpeed > safeLimit && velSpeed > MIN_BRAKE_SPEED) {
            applyGentleBrake(cart, vel, velSpeed, safeLimit, urgentBrake);
            st.lastGovernedSpeed = Math.min(velSpeed, safeLimit);
            phase4 = "列控制动";
            pCol = "§c";
            sCol = "§c";
        } else {
            const act = applySmoothNativeSpeed(cart, st, vel, velSpeed, startRail, forwardDx, forwardDz, safeLimit, clearStraightCount);
            if (!startRail.isFlatStraight) {
                phase4 = "轨道控速";
                pCol = "§f";
                sCol = "§f";
            } else if (act === "smooth_accel" && velSpeed < safeLimit - 0.04) {
                phase4 = "平滑提速";
                pCol = "§e";
            }
        }

        showRiderHud(
            playerRiders,
            formatDebugHud(st.smoothKmh, realBpt, preset, phase4, pCol, radarLabel, clearStraightCount, sCol),
            activeHudPlayers
        );
        return;
    }

    // === Presets: CR200 / CR400 / CR450 ===
    if (st.countdownCooldown > 0) st.countdownCooldown--;

    const isStraightTrackNow =
        startRail.isFlatStraight &&
        !startRail.isUnpoweredGolden &&
        velSpeed >= CRUISE_ENGAGE_SPEED;

    if (isStraightTrackNow && clearStraightCount >= HSR_ENTRY_MIN_STRAIGHT && safeLimit > REGULAR_CRUISE_BPT + 0.35) {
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
        safeLimit > REGULAR_CRUISE_BPT + 0.15;

    const canStartCountdown =
        st.hsrPhase === "idle" &&
        st.countdownCooldown <= 0 &&
        isStraightTrackNow &&
        velSpeed >= HSR_ENTRY_MIN_SPEED &&
        st.straightStableTicks >= HSR_ENTRY_STABLE_TICKS &&
        clearStraightCount >= HSR_ENTRY_MIN_STRAIGHT &&
        safeLimit > REGULAR_CRUISE_BPT + 0.35;

    if (!canKeepTp && !canKeepCountdown && !canStartCountdown) {
        resetHsrState(st);
        let phase4 = "常规巡航";
        let pCol = "§a";
        let sCol = "§e";

        if (velSpeed > safeLimit && velSpeed > MIN_BRAKE_SPEED) {
            applyGentleBrake(cart, vel, velSpeed, safeLimit, urgentBrake);
            st.lastGovernedSpeed = Math.min(velSpeed, safeLimit);
            phase4 = "列控制动";
            pCol = "§c";
            sCol = "§c";
        } else {
            const targetNative = Math.min(safeLimit, REGULAR_CRUISE_BPT);
            const act = applySmoothNativeSpeed(cart, st, vel, velSpeed, startRail, forwardDx, forwardDz, targetNative, clearStraightCount);
            if (!startRail.isFlatStraight) {
                phase4 = "轨道控速";
                pCol = "§f";
                sCol = "§f";
            } else if (act === "smooth_accel" && velSpeed < targetNative - 0.04) {
                phase4 = "平滑提速";
                pCol = "§e";
            }
        }

        showRiderHud(
            playerRiders,
            formatDebugHud(st.smoothKmh, realBpt, preset, phase4, pCol, radarLabel, clearStraightCount, sCol),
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
        const phase4 = `倒数0${secLeft}秒`;

        if (st.countdownTicks <= 0) {
            st.hsrPhase = "accel";
            st.tpSpeed = Math.max(velSpeed, REGULAR_CRUISE_BPT);
            playCountdownBeep(playerRiders, true);
        }

        showRiderHud(
            playerRiders,
            formatDebugHud(st.smoothKmh, realBpt, preset, phase4, pCol, radarLabel, clearStraightCount, "§f"),
            activeHudPlayers
        );
        return;
    }

    const prevSpeed = Math.max(st.tpSpeed, velSpeed, REGULAR_CRUISE_BPT);
    let desiredSpeed;
    let phase4;
    let pCol;
    let sCol;

    if (prevSpeed < safeLimit - 0.03) {
        desiredSpeed = Math.min(safeLimit, prevSpeed + preset.accelPerTick);
        st.hsrPhase = "accel";
        phase4 = "正在提速";
        pCol = "§e";
        sCol = "§e";
    } else if (prevSpeed > safeLimit + 0.05) {
        desiredSpeed = Math.max(safeLimit, prevSpeed - BRAKE_DECEL_TP);
        phase4 = "列控制动";
        pCol = "§c";
        sCol = "§c";
    } else {
        desiredSpeed = safeLimit;
        st.hsrPhase = "cruise";
        phase4 = "高速巡航";
        pCol = "§a";
        sCol = "§a";
    }

    const maxSafeStep = Math.max(0, clearStraightCount - SAFE_BUFFER_BLOCKS);
    const stepDist = Math.min(desiredSpeed, maxSafeStep);

    if (stepDist <= TP_HANDOFF_SPEED) {
        resetHsrState(st, true);
        // Immediately apply native braking on the exact TP-exit tick so there is zero 1-tick unbraked gap!
        if (velSpeed > safeLimit && velSpeed > MIN_BRAKE_SPEED) {
            applyGentleBrake(cart, vel, velSpeed, safeLimit, true);
        }
        showRiderHud(
            playerRiders,
            formatDebugHud(st.smoothKmh, realBpt, preset, "列控制动", "§c", radarLabel, clearStraightCount, "§c"),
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
        showRiderHud(
            playerRiders,
            formatDebugHud(st.smoothKmh, realBpt, preset, phase4, pCol, radarLabel, clearStraightCount, sCol),
            activeHudPlayers
        );
        updateRidersWindSound(playerRiders, st.smoothKmh, tick, activeWindPlayers);
    } else {
        resetHsrState(st, true);
        if (velSpeed > safeLimit && velSpeed > MIN_BRAKE_SPEED) {
            applyGentleBrake(cart, vel, velSpeed, safeLimit, true);
        }
        showRiderHud(
            playerRiders,
            formatDebugHud(st.smoothKmh, realBpt, preset, "等待区块", "§e", "区块加载", clearStraightCount, "§e"),
            activeHudPlayers
        );
    }
}

system.runInterval(() => {
    const tick = system.currentTick;
    const players = world.getAllPlayers();
    if (players.length === 0) return;

    const processedCarts = new Set();
    const activeHudPlayers = new Set();
    const activeWindPlayers = new Set();

    for (const player of players) {
        try {
            const dim = player.dimension;
            const minecarts = dim.getEntities({
                location: player.location,
                maxDistance: PLAYER_SCAN_DISTANCE,
                type: "minecraft:minecart"
            });

            for (const cart of minecarts) {
                if (processedCarts.has(cart.id)) continue;
                processedCarts.add(cart.id);

                try {
                    processMinecart(dim, cart, tick, activeHudPlayers, activeWindPlayers);
                } catch {
                    // Ignore transient entity lifecycle errors
                }
            }
        } catch {
            // Ignore transient player/dimension transitions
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

    if (tick % 200 === 0 && cartStates.size > 0) {
        for (const [id, st] of cartStates) {
            if (tick - st.lastTick > 100) {
                cartStates.delete(id);
            }
        }
    }
}, 1);
