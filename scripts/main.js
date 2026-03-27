/**
 * WoD20 Combat Flow — Foundry module (does not patch the worldofdarkness system).
 */
import { runVt20CombatFlow } from "./combat-flow.js";

Hooks.once("ready", () => {
	game.wod20CombatFlow = {
		run: runVt20CombatFlow,
	};
	console.log("WoD20 Combat Flow | ready — macro: await game.wod20CombatFlow.run()");
});
