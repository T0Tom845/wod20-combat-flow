/**
 * Full VTM V20 combat flow (module package — imports WoD system files by URL).
 * House rule: attack first; defense successes cancel attack successes 1:1.
 *
 * Macro (Script, async): await game.wod20CombatFlow.run()
 */

/* global foundry, game, ui, Dialog, ChatMessage, canvas, CONFIG */

/* Paths: from Data/modules/wod20-combat-flow/scripts/ → Data/systems/worldofdarkness/module/ */
import BonusHelper from "../../../systems/worldofdarkness/module/scripts/bonus-helpers.js";
import CombatHelper from "../../../systems/worldofdarkness/module/scripts/combat-helpers.js";
import { DiceRoller, DiceRollContainer } from "../../../systems/worldofdarkness/module/scripts/roll-dice.js";
import { DialogWeaponV2 } from "../../../systems/worldofdarkness/module/dialogs/dialog-weaponv2.js";
import { calculateTotals } from "../../../systems/worldofdarkness/module/scripts/totals.js";

/** @typedef {"none"|"dodge"|"parry"|"defense"} DefenseType */

/**
 * @param {Actor} actor
 * @returns {boolean}
 */
function isVampire(actor) {
	const v = CONFIG.worldofdarkness.sheettype.vampire;
	if (actor.type === v) return true;
	if (actor.type === "PC") {
		const s = actor.system?.settings?.splat?.toLowerCase?.();
		if (s === CONFIG.worldofdarkness.splat.vampire) return true;
		if (actor.system?.settings?.variantsheet === v) return true;
	}
	return false;
}

/**
 * @param {Actor} actor
 * @param {Item} itemDoc
 */
async function prepareWeaponItemLikeRollDialog(actor, itemDoc) {
	const item = foundry.utils.duplicate(itemDoc);
	if (item.type === "Melee Weapon" || item.type === "Ranged Weapon") {
		if (await BonusHelper.CheckAttributeBonus(actor, item.system.attack.attribute)) {
			const bonus = await BonusHelper.GetAttributeBonus(actor, item.system.attack.attribute);
			item.system.difficulty = parseInt(item.system.difficulty) + parseInt(bonus);
		}
		if (await BonusHelper.CheckAbilityDiff(actor, item.system.attack.ability)) {
			const bonus = await BonusHelper.GetAbilityDiff(actor, item.system.attack.ability);
			item.system.difficulty = parseInt(item.system.difficulty) + parseInt(bonus);
		}
	}
	return item;
}

/**
 * @param {Actor} defender
 * @param {DefenseType} type
 * @returns {Promise<number>} successes
 */
async function rollDefenseManeuver(defender, type) {
	if (type === "none") return 0;

	const abilityId =
		type === "dodge" ? "dodge" : type === "parry" ? "melee" : "brawl";

	if (defender.type === "PC" && defender.api) {
		const ab = defender.api.getAbility(abilityId);
		if (!ab || !ab.system?.settings?.isvisible) {
			ui.notifications.warn(
				`Defense (${abilityId}): ability not found or not visible — 0 successes.`
			);
			return 0;
		}
		try {
			return await defender.api.rollAbility(abilityId, "dexterity", { difficulty: 6 });
		} catch (e) {
			console.warn(e);
			ui.notifications.warn(String(e?.message ?? e));
			return 0;
		}
	}

	const dex = parseInt(defender.system?.attributes?.dexterity?.total) || 0;
	const dodgeVal = parseInt(defender.system?.abilities?.[abilityId]?.value) || 0;
	const abData = defender.system?.abilities?.[abilityId];
	const woundPenalty = CombatHelper.ignoresPain(defender)
		? 0
		: parseInt(defender.system?.health?.damage?.woundpenalty) || 0;

	const specLevel = parseInt(CONFIG.worldofdarkness.specialityLevel) || 4;
	const useSpec =
		parseInt(abData?.value) >= specLevel && !!(abData?.speciality);

	const dexName = game.i18n.localize(
		CONFIG.worldofdarkness.attributeSettings === "20th"
			? CONFIG.worldofdarkness.attributes20.dexterity
			: CONFIG.worldofdarkness.attributes?.dexterity ?? "Dexterity"
	);
	const labelKey =
		CONFIG.worldofdarkness.talents?.[abilityId] ??
		CONFIG.worldofdarkness.skills?.[abilityId] ??
		`wod.abilities.${abilityId}`;
	const abLabel = game.i18n.localize(labelKey);

	const diceRoll = new DiceRollContainer(defender);
	diceRoll.attribute = "dexterity";
	diceRoll.ability = abilityId;
	diceRoll.origin = "general";
	diceRoll.action = `${abLabel} (${type})`;
	diceRoll.dicetext = [`${dexName} (${dex})`, `${abLabel} (${dodgeVal})`];
	diceRoll.numDices = dex + dodgeVal;
	diceRoll.woundpenalty = woundPenalty;
	diceRoll.difficulty = 6;
	diceRoll.speciality = useSpec;
	diceRoll.specialityText = useSpec ? (abData.speciality || "") : "";
	diceRoll.usewillpower = false;
	diceRoll.bonus = 0;

	return DiceRoller(diceRoll);
}

/**
 * @param {Actor} actor
 * @param {object} o - weapon dialog object from DialogWeaponV2
 */
async function rollAttackFromObject(actor, o) {
	const woundPenaltyVal = CombatHelper.ignoresPain(actor)
		? 0
		: parseInt(actor.system?.health?.damage?.woundpenalty) || 0;

	const weaponRoll = new DiceRollContainer(actor);
	weaponRoll.attribute = o.dice1;
	weaponRoll.ability = o.dice2;
	weaponRoll.origin = "attack";
	weaponRoll.action = `${o.name} (${game.i18n.localize("wod.dialog.weapon.attack")})`;
	const template = [`${o.attributeName} (${o.attributeValue})`];
	if (o.abilityName) template.push(`${o.abilityName} (${o.abilityValue})`);
	if (o.modename === "burst")
		weaponRoll.extraInfo.push(game.i18n.localize("wod.dialog.weapon.usingburst"));
	if (o.modename === "fullauto")
		weaponRoll.extraInfo.push(game.i18n.localize("wod.dialog.weapon.usingauto"));
	if (o.modename === "spray")
		weaponRoll.extraInfo.push(game.i18n.localize("wod.dialog.weapon.usingspray"));

	let numDices = parseInt(o.attributeValue) + parseInt(o.abilityValue) + parseInt(o.bonus);
	let difficulty = o.difficulty;
	if (await BonusHelper.CheckAttackDiff(actor, o.weaponType)) {
		const mod = await BonusHelper.GetAttackDiff(actor, o.weaponType);
		difficulty += mod;
		weaponRoll.extraInfo.push(game.i18n.localize("wod.dialog.weapon.attackdiffchat") + ` ${mod}`);
	}
	if (await BonusHelper.CheckAttackBuff(actor, o.weaponType)) {
		const mod = await BonusHelper.GetAttackBuff(actor, o.weaponType);
		numDices += mod;
		weaponRoll.extraInfo.push(game.i18n.localize("wod.dialog.weapon.attackbonuschat") + ` ${mod}`);
	}

	weaponRoll.numDices = numDices;
	weaponRoll.difficulty = difficulty;
	weaponRoll.dicetext = template;
	weaponRoll.usewillpower = !!o.useWillpower;
	weaponRoll.woundpenalty = woundPenaltyVal;
	weaponRoll.bonus = parseInt(o.bonus);
	weaponRoll.systemText = o.system || "";
	weaponRoll.speciality = !!o.useSpeciality;
	weaponRoll.specialityText = o.useSpeciality ? (o.specialityText || "") : "";

	const item = await actor.getEmbeddedDocument("Item", o._id);
	if (!item) return 0;

	if (o.dice2 === "custom" && o.secondaryabilityid) {
		const itemData = foundry.utils.duplicate(item);
		itemData.system.attack.secondaryabilityid = o.secondaryabilityid;
		await item.update(itemData);
	}

	return DiceRoller(weaponRoll);
}

/**
 * @param {Actor} actor
 * @param {object} o - damage-state object from DialogWeaponV2
 */
async function rollDamageFromObject(actor, o) {
	let woundPenaltyVal = 0;
	if (CONFIG.worldofdarkness.usePenaltyDamage && !CombatHelper.ignoresPain(actor)) {
		woundPenaltyVal = parseInt(actor.system?.health?.damage?.woundpenalty) || 0;
	}

	const weaponRoll = new DiceRollContainer(actor);
	weaponRoll.origin = "damage";
	weaponRoll.action = `${o.name} (${game.i18n.localize("wod.dialog.weapon.damage")})`;
	weaponRoll.attribute = o.dice1;
	weaponRoll.ability = "";
	const template = [];
	if (o.attributeName) template.push(`${o.attributeName} (${o.attributeValue})`);
	if (o.abilityValue > 0) template.push(o.abilityValue);
	if (o.extraSuccesses > 0) template.push(o.extraSuccesses);

	weaponRoll.dicetext = template;
	weaponRoll.damageCode = o.damageCode ? `(${o.damageCode})` : undefined;
	weaponRoll.woundpenalty = CONFIG.worldofdarkness.usePenaltyDamage ? woundPenaltyVal : 0;
	weaponRoll.speciality = false;
	weaponRoll.systemText = "";

	if (o.numberoftargets > 1 && o.modename === "spray") {
		let numberTargets = o.numberoftargets;
		const maxnumberTargets = parseInt(o.extraSuccesses) + 1;
		if (numberTargets > maxnumberTargets) numberTargets = maxnumberTargets;
		const targetlist = [];
		const baseDice =
			parseInt(o.attributeValue) +
			parseInt(o.abilityValue) +
			parseInt(o.bonus) +
			parseInt(o.dodgebonus);
		for (let i = 0; i < numberTargets; i++) {
			targetlist.push({ numDices: baseDice });
		}
		let rolledSuccesses = maxnumberTargets - numberTargets;
		let list = 0;
		while (rolledSuccesses > 0) {
			targetlist[list].numDices += 1;
			rolledSuccesses--;
			list = list >= numberTargets - 1 ? 0 : list + 1;
		}
		let spraytext = game.i18n.localize("wod.dialog.weapon.sprayresult");
		spraytext = spraytext.replace("[0]", String(o.numberoftargets)).replace("[1]", String(numberTargets));
		weaponRoll.extraInfo.push(spraytext);
		weaponRoll.targetlist = targetlist;
		weaponRoll.difficulty = parseInt(o.difficulty) || 6;
		weaponRoll.bonus = parseInt(o.bonus) + parseInt(o.dodgebonus);
		return DiceRoller(weaponRoll);
	}

	const numDices =
		parseInt(o.attributeValue) +
		parseInt(o.abilityValue) +
		parseInt(o.bonus) +
		parseInt(o.extraSuccesses);
	weaponRoll.numDices = numDices;
	weaponRoll.difficulty = parseInt(o.difficulty) || 6;
	weaponRoll.bonus = parseInt(o.bonus) + parseInt(o.dodgebonus);
	return DiceRoller(weaponRoll);
}

/**
 * @param {Actor} defender
 * @param {string} damageKey - bashing|lethal|aggravated
 * @param {number} bonusDice - extra soak dice (manual armor), default 0
 */
async function rollSoak(defender, damageKey, bonusDice = 0) {
	let difficulty = 6;
	if (await BonusHelper.CheckSoakDiff(defender)) {
		difficulty += await BonusHelper.GetSoakDiff(defender);
	}

	const actorData = defender.system;
	const attributeValue = parseInt(actorData.soak?.[damageKey]) || 0;
	const settingsSoak = actorData.settings?.soak?.[damageKey];
	const attributeBonus = settingsSoak ? parseInt(settingsSoak.bonus) || 0 : 0;

	const numDices = attributeValue + attributeBonus + bonusDice;
	const damageLabel = game.i18n.localize(CONFIG.worldofdarkness.damageTypes[damageKey] ?? damageKey);
	let damageText = `${damageLabel} (${attributeValue})`;
	if (attributeBonus > 0) damageText += ` + ${attributeBonus}`;

	const soakRoll = new DiceRollContainer(defender);
	soakRoll.action = game.i18n.localize("wod.dice.rollingsoak");
	soakRoll.attribute = "stamina";
	soakRoll.dicetext = [damageText];
	soakRoll.bonus = bonusDice;
	soakRoll.origin = "soak";
	soakRoll.numDices = numDices;
	soakRoll.woundpenalty = 0;
	soakRoll.difficulty = difficulty;
	soakRoll.usewillpower = false;

	return DiceRoller(soakRoll);
}

/**
 * @param {Actor} actor
 * @param {string} damageType
 * @param {number} amount
 */
async function applyDamageToActor(actor, damageType, amount) {
	if (amount <= 0) return;

	if (actor.type === "PC" && actor.api) {
		await actor.api.modifyHealth(damageType, amount, {});
		return;
	}

	let data = foundry.utils.duplicate(actor);
	const cur = parseInt(data.system.health.damage[damageType]) || 0;
	data.system.health.damage[damageType] = cur + amount;
	data.system.settings.isupdated = false;
	data = await calculateTotals(data);
	await actor.update(data);
}

/**
 * @param {Actor} attacker
 * @param {Item[]} weapons
 * @returns {Promise<Item|null>}
 */
function pickWeaponDialog(attacker, weapons) {
	return new Promise((resolve) => {
		const opts = weapons
			.map(
				(w) =>
					`<option value="${w.id}">${foundry.utils.escapeHTML(w.name)}</option>`
			)
			.join("");
		new Dialog({
			title: game.i18n.localize("wod.dialog.weapon.rollattack"),
			content: `<p><select id="wod-weapon-pick" style="width:100%">${opts}</select></p>`,
			buttons: {
				ok: {
					label: "OK",
					callback: (html) => resolve(attacker.items.get(html.find("#wod-weapon-pick").val())),
				},
				cancel: {
					label: "Cancel",
					callback: () => resolve(null),
				},
			},
			default: "ok",
		}).render(true);
	});
}

/**
 * @returns {Promise<DefenseType|null>}
 */
function pickDefenseDialog() {
	return new Promise((resolve) => {
		const content = `
<p>${game.i18n.localize("wod.labels.difficulty")}</p>
<label><input type="radio" name="def" value="none" checked/> ${game.i18n.localize("wod.labels.none")}</label><br/>
<label><input type="radio" name="def" value="dodge"/> ${game.i18n.localize("wod.abilities.dodge")} (Dex+Dodge)</label><br/>
<label><input type="radio" name="def" value="parry"/> ${game.i18n.localize("wod.abilities.melee")} (Dex+Melee, parry)</label><br/>
<label><input type="radio" name="def" value="defense"/> ${game.i18n.localize("wod.abilities.brawl")} (Dex+Brawl, block)</label><br/>
<p class="notes"><i>House: each defense success cancels one attack success after the hit roll.</i></p>`;
		new Dialog({
			title: "Defense",
			content,
			buttons: {
				ok: {
					label: "OK",
					callback: (html) => resolve(html.find("[name=def]:checked").val()),
				},
				cancel: {
					label: "Cancel",
					callback: () => resolve(null),
				},
			},
			default: "ok",
		}).render(true);
	});
}

/**
 * @returns {Promise<{ useSpeciality: boolean, useWillpower: boolean }|null>}
 */
function pickAttackOptionsDialog() {
	return new Promise((resolve) => {
		new Dialog({
			title: "Attack roll",
			content: `
<p><label><input type="checkbox" id="wod-sp" /> ${game.i18n.localize("wod.labels.specialty")}</label></p>
<p><label><input type="checkbox" id="wod-wp" /> ${game.i18n.localize("wod.labels.usewillpower")}</label></p>`,
			buttons: {
				ok: {
					label: "Roll",
					callback: (html) =>
						resolve({
							useSpeciality: html.find("#wod-sp").prop("checked"),
							useWillpower: html.find("#wod-wp").prop("checked"),
						}),
				},
				cancel: {
					label: "Cancel",
					callback: () => resolve(null),
				},
			},
			default: "ok",
		}).render(true);
	});
}

export async function runVt20CombatFlow() {
	try {
		await _runVt20CombatFlowCore();
	} catch (e) {
		console.error("WoD20 Combat Flow |", e);
		ui.notifications.error(
			e?.message ? String(e.message) : "Combat flow failed (see console)."
		);
	}
}

async function _runVt20CombatFlowCore() {
	if (!CONFIG.worldofdarkness) {
		ui.notifications.error(
			"WoD20 Combat Flow: требуется активная система World of Darkness (worldofdarkness)."
		);
		return;
	}

	const attacker =
		canvas.tokens.controlled[0]?.actor ?? game.user.character;
	if (!attacker) {
		ui.notifications.warn("Select attacker token or assign character.");
		return;
	}

	const targets = Array.from(game.user.targets);
	if (!targets.length) {
		ui.notifications.warn("Select target token (T).");
		return;
	}

	const defender = targets[0].actor;
	if (!defender) {
		ui.notifications.warn("Target has no actor.");
		return;
	}

	const weapons = attacker.items.filter(
		(i) => i.type === "Melee Weapon" || i.type === "Ranged Weapon"
	);
	if (!weapons.length) {
		ui.notifications.warn("No Melee/Ranged Weapon items on attacker.");
		return;
	}

	let weapon =
		weapons.length === 1 ? weapons[0] : await pickWeaponDialog(attacker, weapons);
	if (!weapon) return;

	if (weapon.system?.attack?.isrollable === false) {
		ui.notifications.warn(
			"This weapon has attack roll disabled — use the item sheet / weapon dialog."
		);
		return;
	}

	if (
		weapon.system?.mode?.hasspray &&
		weapon.type === "Ranged Weapon"
	) {
		ui.notifications.info(
			"Spray/full-auto modes: use the weapon sheet dialog; this macro uses single shot."
		);
	}

	const itemPrepared = await prepareWeaponItemLikeRollDialog(attacker, weapon);
	const attackDlg = new DialogWeaponV2(attacker, itemPrepared, "attack");
	await attackDlg._prepareContext();

	const atkOpts = await pickAttackOptionsDialog();
	if (!atkOpts) return;

	attackDlg.object.useSpeciality = atkOpts.useSpeciality;
	attackDlg.object.useWillpower = atkOpts.useWillpower;

	const attackSuccesses = await rollAttackFromObject(attacker, attackDlg.object);

	const lines = [];
	lines.push(`<h3>Combat resolution</h3>`);
	lines.push(`<p><b>Attacker:</b> ${attacker.name} · <b>Defender:</b> ${defender.name}</p>`);
	lines.push(`<p><b>Weapon:</b> ${weapon.name}</p>`);
	lines.push(`<p><b>Attack successes:</b> ${attackSuccesses}</p>`);

	if (attackSuccesses <= 0) {
		lines.push(`<p><i>No hit — end.</i></p>`);
		await ChatMessage.create({
			user: game.user.id,
			speaker: ChatMessage.getSpeaker({ actor: attacker }),
			content: lines.join(""),
		});
		return;
	}

	const defenseType = await pickDefenseDialog();
	if (defenseType === null) return;

	let defenseSuccesses = 0;
	if (defenseType !== "none") {
		defenseSuccesses = await rollDefenseManeuver(defender, defenseType);
		lines.push(`<p><b>Defense (${defenseType}):</b> ${defenseSuccesses}</p>`);
	}

	const effectiveAttack = Math.max(0, attackSuccesses - defenseSuccesses);
	lines.push(`<p><b>Effective attack successes:</b> ${effectiveAttack}</p>`);

	if (effectiveAttack <= 0) {
		lines.push(`<p><i>Defense cancels the hit.</i></p>`);
		await ChatMessage.create({
			user: game.user.id,
			speaker: ChatMessage.getSpeaker({ actor: attacker }),
			content: lines.join(""),
		});
		return;
	}

	const damageRollable = weapon.system?.damage?.isrollable !== false;
	if (!damageRollable) {
		lines.push(`<p><i>Damage roll disabled on weapon.</i></p>`);
		await ChatMessage.create({
			user: game.user.id,
			speaker: ChatMessage.getSpeaker({ actor: attacker }),
			content: lines.join(""),
		});
		return;
	}

	const attackResult = {
		extraSuccesses: effectiveAttack - 1,
		numberoftargets: 1,
		modename: "single",
	};

	const dmgDlg = new DialogWeaponV2(
		attacker,
		itemPrepared,
		"damage",
		attackResult
	);
	await dmgDlg._prepareContext();

	const damageSuccesses = await rollDamageFromObject(attacker, dmgDlg.object);
	lines.push(`<p><b>Damage successes:</b> ${damageSuccesses}</p>`);

	const rawType = weapon.system?.damage?.type || "lethal";
	const damageKey = ["bashing", "lethal", "aggravated"].includes(rawType)
		? rawType
		: "lethal";

	const soakSuccesses = await rollSoak(defender, damageKey, 0);
	lines.push(`<p><b>Soak (${damageKey}):</b> ${soakSuccesses}</p>`);

	let net = Math.max(0, damageSuccesses - soakSuccesses);
	let vNote = "";
	if (damageKey === "bashing" && isVampire(defender)) {
		const halved = Math.floor(net / 2);
		vNote = `Vampire: bashing halved ${net} → ${halved}.`;
		net = halved;
		lines.push(`<p><i>${vNote}</i></p>`);
	}

	lines.push(`<p><b>Health levels applied:</b> ${net} (${damageKey})</p>`);

	await applyDamageToActor(defender, damageKey, net);

	await ChatMessage.create({
		user: game.user.id,
		speaker: ChatMessage.getSpeaker({ actor: defender }),
		content: lines.join(""),
	});

	ui.notifications.info(`Applied ${net} ${damageKey} to ${defender.name}`);
}
