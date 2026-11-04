import * as THREE from 'three';
import {
	scatterProps,
	FloatingProps,
	createSwordGeometry,
	createFlowerGeometry,
	createTreeGeometry,
	createRockGeometry,
	createBushGeometry,
	createGrassGeometry,
	createStylizedMaterial,
	createGradientMap,
	createModel
} from 'threeforge';

export {
	scatterProps,
	FloatingProps,
	createSwordGeometry,
	createFlowerGeometry,
	createTreeGeometry,
	createRockGeometry,
	createBushGeometry,
	createGrassGeometry,
	createStylizedMaterial,
	createGradientMap,
	createModel
};

export const meta = {
	id: 'props',
	label: 'Пропсы и парение',
	spawn: [260, 260],
	description: 'Гигантские мечи, парящие камни, галерея геометрий'
};

const SPAWN_X = meta.spawn[0];
const SPAWN_Z = meta.spawn[1];

// Галерея стоит полукругом впереди точки спавна (игрок смотрит в сторону 0,0).
const GALLERY_RADIUS = 18;
const GALLERY_CENTER = -Math.PI * 0.75;
const GALLERY_SPREAD = Math.PI * 0.8;

export function build(ctx) {
	const TF = ctx.TF;
	const { scene, engine, post } = ctx;

	// ---------------------------------------------------------------- мечи
	const giantGeometry = TF.createSwordGeometry();
	const giantMat = TF.createStylizedMaterial({ color: 0x7a86a8, steps: 3, rim: 0.5 });

	const swords = TF.scatterProps({
		geometry: giantGeometry,
		material: giantMat,
		count: 40,
		seed: 5,
		radius: 120,
		center: { x: SPAWN_X, z: SPAWN_Z },
		chunkSize: 64,
		heightFn: (x, z, scale) => ctx.ground(x, z) + scale * 0.62,
		scale: [7, 15],
		tiltMax: 0.24,
		sink: 1.4,
		baseRotation: [Math.PI, 0, 0],
		castShadow: true,
		receiveShadow: true
	});
	scene.add(swords.group);

	// ---------------------------------------------------------------- парящие камни
	const floating = new TF.FloatingProps();
	const rockGeometry = TF.createRockGeometry({ radius: 1, seed: 11, detail: 1 });
	const rockMaterial = TF.createStylizedMaterial({
		color: 0x6f7789,
		steps: 3,
		rim: 0.35,
		flatShading: true
	});

	const rockSpots = [
		{ x: -12, z: -18, y: 9, scale: 3.2, phase: 0.0, rot: 0.008 },
		{ x: 15, z: -11, y: 13, scale: 2.4, phase: 1.4, rot: -0.011 },
		{ x: -23, z: 2, y: 17, scale: 1.9, phase: 2.7, rot: 0.006 },
		{ x: 21, z: 5, y: 20, scale: 2.8, phase: 3.9, rot: -0.009 },
		{ x: -4, z: -30, y: 24, scale: 1.5, phase: 5.1, rot: 0.013 },
		{ x: 8, z: -37, y: 12, scale: 2.1, phase: 6.2, rot: -0.007 }
	];

	const rocks = [];

	for (let i = 0; i < rockSpots.length; i++) {
		const spot = rockSpots[i];
		const x = SPAWN_X + spot.x;
		const z = SPAWN_Z + spot.z;
		const rock = new THREE.Mesh(rockGeometry, rockMaterial);
		rock.position.set(x, ctx.ground(x, z) + spot.y, z);
		rock.rotation.set(0.2 * i, 0.6 * i, 0.1 * i);
		rock.scale.setScalar(spot.scale);
		rock.castShadow = true;
		rock.receiveShadow = true;
		scene.add(rock);
		floating.add(rock, {
			amp: 1.2,
			freq: 0.02,
			phase: spot.phase,
			rotSpeed: spot.rot,
			tilt: 0.015
		});
		rocks.push(rock);
		post.trackObject(rock);
	}

	floating.attach(engine);

	// ---------------------------------------------------------------- галерея
	const galleryGroup = new THREE.Group();
	galleryGroup.name = 'props-gallery';
	scene.add(galleryGroup);

	const galleryModels = [];
	const galleryDefs = [
		{ type: 'sword', geometry: { bladeLength: 1.25, bladeWidth: 0.11 }, scale: 2.4, rotation: [Math.PI, 0, 0] },
		{ type: 'flower', geometry: { petals: 6, headRadius: 0.18, stemHeight: 0.9, seed: 21 }, scale: 1.8 },
		{ type: 'tree', geometry: { height: 4.2, tiers: 3 } },
		{ type: 'rock', geometry: { radius: 0.9, seed: 5, detail: 1 }, scale: 1.4 },
		{ type: 'bush', geometry: { radius: 0.55, blobs: 4, seed: 31 }, scale: 1.6 },
		{ type: 'grass', geometry: { blades: 12, height: 0.9, seed: 7 }, scale: 2 },
		{
			name: 'rounded-chest', scale: 1.5,
			parts: [
				{ name: 'body', type: 'box', geometry: { width: 1.5, height: 0.8, depth: 1, bevel: 0.08 }, material: { color: 0x754528 } },
				{ name: 'lid', type: 'box', geometry: { width: 1.6, height: 0.3, depth: 1.1, bevel: 0.12 }, position: [0, 0.52, 0], material: { color: 0x975d30 } },
				{ name: 'lock', type: 'box', geometry: { width: 0.22, height: 0.32, depth: 0.09, bevel: 0.03 }, position: [0, 0.29, 0.55], material: { color: 0xd6b561, metalness: 0.65, roughness: 0.3 } }
			]
		},
		// Пресеты v2-рецептов: иерархия, repeat, mirror, lathe/extrude/torus.
		{ preset: 'windmill', scale: 1.05 },
		{ preset: 'character', scale: 1.15 }
	];

	for (let i = 0; i < galleryDefs.length; i++) {
		const angle = GALLERY_CENTER + (i / (galleryDefs.length - 1) - 0.5) * GALLERY_SPREAD;
		const x = SPAWN_X + Math.cos(angle) * GALLERY_RADIUS;
		const z = SPAWN_Z + Math.sin(angle) * GALLERY_RADIUS;
		const model = TF.createModel({ ...galleryDefs[i], anchor: 'base', sunShadow: true, fog: ctx.fog });
		// Сначала учитываем поворот/масштаб, затем ставим модель на видимую поверхность.
		const bounds = new THREE.Box3().setFromObject(model, true);
		model.position.set(x, ctx.ground(x, z) - bounds.min.y, z);
		galleryGroup.add(model);
		galleryModels.push(model);
	}

	// Суставы пресетов «живые»: вращаем лопасти мельницы (узел "blades") системой движка.
	const spinners = [];
	for (const model of galleryModels) {
		const blades = model.getObjectByName('blades');
		if (blades !== null && blades !== undefined) spinners.push(blades);
	}
	const spinSystem = {
		update: (dt) => {
			for (const blades of spinners) blades.rotation.z += dt * 0.7;
		}
	};
	if (spinners.length > 0) engine.addSystem(spinSystem);

	// ---------------------------------------------------------------- UI
	const propsBody = ctx.addSection('props', 'Пропсы и парение');

	const hint = document.createElement('div');
	hint.className = 'ui-hint';
	hint.textContent = 'Модели через createModel: примитивы, растения, сундук из деталей и пресеты — мельница с вращающимися лопастями, персонаж.';
	propsBody.appendChild(hint);

	const actionRow = document.createElement('div');
	actionRow.className = 'ui-btn-row';

	const jumpButton = document.createElement('button');
	jumpButton.type = 'button';
	jumpButton.className = 'ui-btn';
	jumpButton.textContent = 'К галерее';
	jumpButton.title = 'Телепорт к точке спавна зоны';
	ctx.registerButton(jumpButton, () => ctx.teleport(SPAWN_X, SPAWN_Z));
	actionRow.appendChild(jumpButton);
	propsBody.appendChild(actionRow);

	const floatLabel = document.createElement('label');
	floatLabel.className = 'ui-check';
	const floatCheckbox = document.createElement('input');
	floatCheckbox.type = 'checkbox';
	const floatText = document.createElement('span');
	floatText.textContent = 'Парение камней';
	floatLabel.appendChild(floatCheckbox);
	floatLabel.appendChild(floatText);
	propsBody.appendChild(floatLabel);
	ctx.registerToggle(floatCheckbox, () => floating.enabled === true, (on) => {
		floating.enabled = on;
	});

	const propCount = swords.count + rocks.length + galleryModels.length;
	const statEl = ctx.registerStat(() => 'Props: ' + propCount);

	// ---------------------------------------------------------------- teardown
	let disposed = false;

	return {
		dispose() {
			if (disposed === true) return;
			disposed = true;

			// Парящие камни: снять трекинг, анимацию и убрать из сцены.
			for (const rock of rocks) {
				post.untrackObject(rock);
				scene.remove(rock);
			}
			rocks.length = 0;
			floating.clear();
			floating.detach();
			rockGeometry.dispose();
			rockMaterial.dispose();

			// Гигантские мечи: группа + инстансы + общие геометрия/материал.
			scene.remove(swords.group);
			swords.dispose();
			giantGeometry.dispose();
			const giantGradient = giantMat.gradientMap;
			giantMat.dispose();
			if (giantGradient !== null && giantGradient !== undefined && typeof giantGradient.dispose === 'function') {
				giantGradient.dispose();
			}

			// createModel освобождает принадлежащие ему геометрии и материалы.
			engine.removeSystem(spinSystem);
			scene.remove(galleryGroup);
			for (const model of galleryModels) model.dispose();
			galleryModels.length = 0;

			if (statEl !== null && statEl !== undefined && typeof statEl.remove === 'function') statEl.remove();

			const section = propsBody.parentElement;
			if (section !== null && section !== undefined && typeof section.remove === 'function') section.remove();
		}
	};
}
