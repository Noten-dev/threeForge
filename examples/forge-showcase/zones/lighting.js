import * as THREE from 'three';
import {
	LightManager,
	LIGHT_FLICKER,
	EmissiveManager,
	createEmissiveMaterial,
	SunShadowHelper,
	applyShadowQuality
} from 'threeforge';

export {
	LightManager,
	LIGHT_FLICKER,
	EmissiveManager,
	createEmissiveMaterial,
	SunShadowHelper,
	applyShadowQuality
};

export const meta = {
	id: 'lighting',
	label: 'Свет и тени',
	// Сухая площадка рядом с прежней точкой (-260, 0): там рельеф (−5.8)
	// стоит на самой кромке воды (−6), а кольцо стен уходит под воду.
	spawn: [-260, 90],
	description: 'Факелы, emissive-окна, качество теней'
};

export function build(ctx) {
	const TF = ctx.TF;
	const [sx, sz] = meta.spawn;

	const root = new THREE.Group();
	root.name = 'tfLightingZone';
	ctx.scene.add(root);

	const geometries = [];
	const materials = [];
	const emissiveMats = [];
	const addedLights = [];

	const ownGeometry = (geometry) => {
		geometries.push(geometry);
		return geometry;
	};
	const ownMaterial = (material) => {
		materials.push(material);
		return material;
	};
	const ownEmissive = (material) => {
		materials.push(material);
		emissiveMats.push(material);
		ctx.emissive.register(material);
		return material;
	};

	// ------------------------------------------------------------- materials
	// Emissive-патч компилируется в движке; регрессии — npm run shaders.
	const wallMat = ownMaterial(new THREE.MeshStandardMaterial({
		color: 0x232833,
		roughness: 0.88,
		metalness: 0.06
	}));

	const winMat = ownEmissive(createEmissiveMaterial({
		color: 0x10131c,
		emissive: 0xffb85c,
		emissiveIntensity: 1.6,
		roughness: 0.42,
		metalness: 0.1,
		flicker: 0.25
	}));

	const runeMat = ownEmissive(createEmissiveMaterial({
		color: 0x0d1624,
		emissive: 0x4aa8ff,
		emissiveIntensity: 1.2,
		roughness: 0.35,
		metalness: 0.15,
		pulseSpeed: 1.5,
		pulseAmount: 0.6
	}));

	const flameMat = ownEmissive(createEmissiveMaterial({
		color: 0x1a0d06,
		emissive: 0xff8a2a,
		emissiveIntensity: 2.4,
		roughness: 0.6,
		flicker: 0.65
	}));

	// ------------------------------------------------------------- geometry
	const wallGeo = ownGeometry(new THREE.BoxGeometry(7, 5, 0.5));
	const winGeo = ownGeometry(new THREE.BoxGeometry(0.9, 1.3, 0.08));
	const poleGeo = ownGeometry(new THREE.CylinderGeometry(0.09, 0.14, 2.6, 6));
	const flameGeo = ownGeometry(new THREE.OctahedronGeometry(0.3, 0));
	const altarGeo = ownGeometry(new THREE.BoxGeometry(2.4, 1.1, 1.6));
	const runeGeo = ownGeometry(new THREE.BoxGeometry(0.8, 0.5, 0.12));

	const WALL_RADIUS = 10;
	const WALL_HEIGHT = 5;
	const wallAngles = [0, 60, 120, 180, 240, 300];

	for (const deg of wallAngles) {
		const angle = THREE.MathUtils.degToRad(deg);
		const px = sx + Math.sin(angle) * WALL_RADIUS;
		const pz = sz + Math.cos(angle) * WALL_RADIUS;
		const gy = ctx.ground(px, pz);

		const panel = new THREE.Group();
		panel.position.set(px, gy, pz);
		panel.rotation.y = angle;

		const wall = new THREE.Mesh(wallGeo, wallMat);
		wall.position.y = WALL_HEIGHT / 2;
		wall.castShadow = true;
		wall.receiveShadow = true;
		panel.add(wall);

		for (const lx of [-2.2, 0, 2.2]) {
			const win = new THREE.Mesh(winGeo, winMat);
			win.position.set(lx, 2.9, -0.3);
			panel.add(win);
		}

		root.add(panel);
	}

	// ------------------------------------------------------------- sanctuary
	// Игрок телепортируется в spawn и смотрит на origin (см. applySpawn в entry):
	// фокусная ось алтаря должна совпадать с этим направлением, а не быть
	// жёстко зашитой под старую точку (-260, 0).
	const FOCAL_ANGLE = Math.atan2(-sx, -sz);
	const ALTAR_RADIUS = 5;
	const ax = sx + Math.sin(FOCAL_ANGLE) * ALTAR_RADIUS;
	const az = sz + Math.cos(FOCAL_ANGLE) * ALTAR_RADIUS;
	const ay = ctx.ground(ax, az);

	const altar = new THREE.Mesh(altarGeo, wallMat);
	altar.position.set(ax, ay + 0.55, az);
	altar.castShadow = true;
	altar.receiveShadow = true;
	root.add(altar);

	for (const offset of [-0.62, 0.62]) {
		const rune = new THREE.Mesh(runeGeo, runeMat);
		rune.position.set(ax - 1.26, ay + 0.62, az + offset);
		rune.rotation.y = Math.PI / 2;
		root.add(rune);
	}

	// ------------------------------------------------------------- torches
	const TORCH_RADIUS = 7;
	const torchAngles = [90, 162, 234, 306, 18];

	torchAngles.forEach((deg, index) => {
		const angle = THREE.MathUtils.degToRad(deg);
		const tx = sx + Math.sin(angle) * TORCH_RADIUS;
		const tz = sz + Math.cos(angle) * TORCH_RADIUS;
		const gy = ctx.ground(tx, tz);

		const pole = new THREE.Mesh(poleGeo, wallMat);
		pole.position.set(tx, gy + 1.3, tz);
		pole.castShadow = true;
		root.add(pole);

		const flame = new THREE.Mesh(flameGeo, flameMat);
		flame.position.set(tx, gy + 2.75, tz);
		root.add(flame);

		const light = new TF.PointLight(0xff9a3a, 2.2, 18, 2, { castShadow: false });
		light.position.set(tx, gy + 1.6, tz);
		ctx.lights.add(light, {
			range: 18,
			priority: 2,
			shadow: index < 2,
			shadowRate: 10,
			group: 'lighting-zone'
		});
		ctx.lights.setFlicker(light, LIGHT_FLICKER.torch);
		addedLights.push(light);
	});

	// ------------------------------------------------------------- spotlights
	const spotSpecs = [
		{ x: -4, z: -6, color: 0x7fb2ff, intensity: 5.5 },
		{ x: -4, z: 6, color: 0xffd08a, intensity: 4.5 }
	];

	for (const spec of spotSpecs) {
		const px = sx + spec.x;
		const pz = sz + spec.z;
		const gy = ctx.ground(px, pz);

		const spot = new TF.SpotLight(spec.color, spec.intensity, 42, Math.PI / 7, 0.45, 2, { castShadow: false });
		spot.position.set(px, gy + 6.5, pz);
		spot.setCone(26, 0.55);
		spot.aimAt(new THREE.Vector3(ax, ay + 0.8, az));
		ctx.lights.add(spot, {
			range: 44,
			priority: 3,
			shadow: false,
			group: 'lighting-zone'
		});
		addedLights.push(spot);
	}

	// ------------------------------------------------------------- UI
	const body = ctx.addSection('lighting', 'Свет и тени');

	const makeButton = (text) => {
		const button = document.createElement('button');
		button.type = 'button';
		button.className = 'ui-btn';
		button.textContent = text;
		return button;
	};

	const presetRow = document.createElement('div');
	presetRow.className = 'ui-btn-row';
	body.appendChild(presetRow);

	const presetButtons = new Map();
	const setPresetActive = (preset) => {
		for (const [id, button] of presetButtons) {
			const on = id === preset;
			button.classList.toggle('active', on);
			button.setAttribute('aria-pressed', on ? 'true' : 'false');
		}
	};

	for (const [preset, label] of [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']]) {
		const button = makeButton(label);
		ctx.registerButton(button, () => {
			applyShadowQuality(preset, { rig: ctx.rig, lights: ctx.lights });
			setPresetActive(preset);
		});
		presetButtons.set(preset, button);
		presetRow.appendChild(button);
	}
	setPresetActive('high');

	const flashButton = makeButton('Flash');
	body.appendChild(flashButton);
	ctx.registerButton(flashButton, () => {
		ctx.emissive.flash(winMat, 4, 0.3);
	});

	const helperLabel = document.createElement('label');
	helperLabel.className = 'ui-check';
	const helperInput = document.createElement('input');
	helperInput.type = 'checkbox';
	const helperText = document.createElement('span');
	helperText.textContent = 'SunShadowHelper';
	helperLabel.appendChild(helperInput);
	helperLabel.appendChild(helperText);
	body.appendChild(helperLabel);

	const activeStat = ctx.registerStat(() => {
		const stats = ctx.lights.getStats();
		const active = (Number(stats.pointActive) || 0) + (Number(stats.spotActive) || 0);
		return 'Active lights: ' + active;
	});
	const budgetStat = ctx.registerStat(() => 'Shadow budget: ' + ctx.lights.shadowBudget);

	const helper = new TF.SunShadowHelper(ctx.rig.sun);
	helper.visible = false;
	ctx.scene.add(helper);

	const helperSystem = {
		update: () => {
			if (helper.visible === true) helper.update(ctx.camera);
		}
	};
	ctx.engine.addSystem(helperSystem, 90);

	ctx.registerToggle(helperInput, () => helper.visible === true, (on) => {
		helper.visible = on === true;
	});

	// ------------------------------------------------------------- dispose
	let disposed = false;
	return {
		dispose() {
			if (disposed === true) return;
			disposed = true;

			ctx.engine.removeSystem(helperSystem);
			helper.visible = false;
			ctx.scene.remove(helper);
			helper.dispose();

			for (const light of addedLights) {
				ctx.lights.remove(light);
				if (typeof light.dispose === 'function') light.dispose();
			}
			addedLights.length = 0;

			for (const material of emissiveMats) ctx.emissive.unregister(material);
			emissiveMats.length = 0;

			ctx.scene.remove(root);

			for (const material of materials) material.dispose();
			materials.length = 0;

			for (const geometry of geometries) geometry.dispose();
			geometries.length = 0;

			for (const el of [activeStat, budgetStat]) {
				if (el !== null && el !== undefined && typeof el.remove === 'function') el.remove();
			}
			const section = body.parentElement;
			if (section !== null && section !== undefined && typeof section.remove === 'function') section.remove();
		}
	};
}
