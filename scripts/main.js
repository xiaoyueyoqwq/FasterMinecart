import { world, system } from "@minecraft/server";

console.info("\u001b[32m[FasterMine] Release v1.0.0 - Ready to take off!\u001b[0m");

// === Config ===
const SEARCH_RADIUS = 2;
const TRIGGER_SPEED = 0.45;
const TARGET_SPEED_CURVE = 0.3;
const TARGET_SPEED_SLOPE = 0.4;

// Lists of states
const CURVE_STRINGS = ["north_east", "north_west", "south_east", "south_west"];
const SLOPE_STRINGS = ["ascending_east", "ascending_west", "ascending_north", "ascending_south"];

system.runInterval(() => {
    try {
        const overworld = world.getDimension("minecraft:overworld");
        const players = world.getAllPlayers();
        
        if (players.length === 0) return;

        for (const player of players) {
            const minecarts = overworld.getEntities({
                location: player.location,
                maxDistance: 32,
                type: "minecraft:minecart"
            });

            for (const cart of minecarts) {
                const vel = cart.getVelocity();
                const speed = Math.sqrt(vel.x * vel.x + vel.z * vel.z);

                if (speed < TRIGGER_SPEED) continue;

                const centerX = Math.floor(cart.location.x);
                const centerY = Math.floor(cart.location.y);
                const centerZ = Math.floor(cart.location.z);

                let brakeType = "none";
                let stopSearch = false;

                // === Scan Loop (Nested without labels) ===
                for (let x = -SEARCH_RADIUS; x <= SEARCH_RADIUS; x++) {
                    if (stopSearch) break;

                    for (let z = -SEARCH_RADIUS; z <= SEARCH_RADIUS; z++) {
                        if (stopSearch) break;

                        // Check current Y and Y-1
                        const yOffsets = [0, -1];
                        
                        for (const yOff of yOffsets) {
                            const block = overworld.getBlock({
                                x: centerX + x,
                                y: centerY + yOff,
                                z: centerZ + z
                            });

                            if (block && block.typeId === "minecraft:rail") {
                                const state = block.permutation.getState("rail_direction");
                                let isCurve = false;
                                let isSlope = false;

                                // 1. Check Curve
                                if (typeof state === "number") {
                                    if (state >= 6 && state <= 9) isCurve = true;
                                } else if (CURVE_STRINGS.includes(state)) {
                                    isCurve = true;
                                }

                                if (isCurve) {
                                    brakeType = "curve";
                                    stopSearch = true;
                                    break;
                                }

                                // 2. Check Slope
                                if (typeof state === "number") {
                                    if (state >= 2 && state <= 5) isSlope = true;
                                } else if (SLOPE_STRINGS.includes(state)) {
                                    isSlope = true;
                                }

                                if (isSlope) {
                                    brakeType = "slope";
                                    // Do not break here, keep looking for curves
                                }
                            }
                        }
                    }
                }

                // === Apply Brakes ===
                if (brakeType !== "none") {
                    let targetSpeed = speed;
                    let logType = "";

                    if (brakeType === "curve") {
                        targetSpeed = TARGET_SPEED_CURVE;
                        logType = "Curve";
                    } else if (brakeType === "slope") {
                        targetSpeed = TARGET_SPEED_SLOPE;
                        logType = "Slope";
                    }

                    if (speed > targetSpeed) {
                        const targetRatio = targetSpeed / speed;
                        const impulseFactor = targetRatio - 1;

                        const impulse = {
                            x: vel.x * impulseFactor,
                            y: 0,
                            z: vel.z * impulseFactor
                        };

                        cart.applyImpulse(impulse);
                    }
                }
            }
        }
    } catch (e) {
        // Handle error silently
    }
}, 1);