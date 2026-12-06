import * as THREE from 'three';
import { PhysicsWorld, RigidBody, SpatialHashGrid } from 'threeforge';

export { PhysicsWorld, RigidBody, SpatialHashGrid };

export const meta = {
	id: 'physics',
	label: 'Физика',
	// Сухая точка рядом с прежней (0, −260): там было дно (−8.3 при воде −6),
	// тела падали и оставались под водой.
	spawn: [-60, -260],
	description: 'Падающие тела, взрыв, рейкаст'
};

const SPAWN_X = meta.spawn[0];
const SPAWN_Z = meta.spawn[1];
const DROP_HEIGHT = 9;

export function build(ctx) {
	const { scene, camera, renderer, physics, scope } = ctx;
	const post = ctx.post;

	// --- тела и их меши -----------------------------------------------------
	const sphereGeometry = scope.own(new THREE.SphereGeometry(0.6, 18, 12));
	const boxGeometry = scope.own(new THREE.BoxGeometry(1.6, 1.6, 1.6));
	const sphereMaterial = scope.own(new THREE.MeshStandardMaterial({
		color: 0x59a7ff,
		metalness: 0.25,
		roughness: 0.45
	}));
	const boxMaterial = scope.own(new THREE.MeshStandardMaterial({
		color: 0xffb057,
		metalness: 0.1,
		roughness: 0.65
	}));

	const layout = [
		{ shape: 'sphere', x: -2.6, z: 0.8 },
		{ shape: 'sphere', x: 2.4, z: 0.4 },
		{ shape: 'sphere', x: -1.2, z: -2.4 },
		{ shape: 'sphere', x: 1.4, z: 2.6 },
		{ shape: 'box', x: 0.2, z: 0.0 },
		{ shape: 'box', x: -3.8, z: -2.0 },
		{ shape: 'box', x: 3.6, z: -1.8 },
		{ shape: 'box', x: 1.0, z: -3.6 }
	];

	const pairs = [];

	for (const item of layout) {
		const x = SPAWN_X + item.x;
		const z = SPAWN_Z + item.z;
		const y = ctx.ground(x, z) + DROP_HEIGHT;
		const isSphere = item.shape === 'sphere';
		const body = new RigidBody({
			shape: item.shape,
			radius: isSphere ? 0.6 : undefined,
			halfExtents: isSphere ? undefined : new THREE.Vector3(0.8, 0.8, 0.8),
			mass: 1,
			position: new THREE.Vector3(x, y, z),
			restitution: isSphere ? 0.4 : 0.2,
			friction: 0.6
		});
		scope.defer(() => physics.removeBody(body));
		physics.addBody(body);

		// Боксы — AABB: синхронизируем только позицию, ориентации у тела нет.

		const mesh = new THREE.Mesh(
			isSphere ? sphereGeometry : boxGeometry,
			isSphere ? sphereMaterial : boxMaterial
		);
		mesh.position.copy(body.position);
		mesh.castShadow = true;
		mesh.receiveShadow = true;
		scope.add(scene, mesh);
		scope.defer(() => post.untrackObject(mesh));
		post.trackObject(mesh);
		pairs.push({ body, mesh });
	}

	// --- синхронизация мешей с телами --------------------------------------
	const syncSystem = {
		update: () => {
			for (const pair of pairs) {
				pair.mesh.position.copy(pair.body.position);
			}
		}
	};
	scope.system(syncSystem, 50);

	// --- маркер рейкаста ----------------------------------------------------
	const markerGeometry = scope.own(new THREE.SphereGeometry(0.25, 12, 8));
	const markerMaterial = scope.own(new THREE.MeshBasicMaterial({
		color: 0x8dfcff,
		depthTest: false,
		transparent: true,
		opacity: 0.9
	}));
	const marker = new THREE.Mesh(markerGeometry, markerMaterial);
	marker.visible = false;
	marker.renderOrder = 999;
	scope.add(scene, marker);
	scope.defer(() => post.untrackObject(marker));
	post.trackObject(marker);

	const rayOrigin = new THREE.Vector3();
	const rayDirection = new THREE.Vector3();
	let lastHitDistance = -1;

	const onClick = () => {
		rayOrigin.copy(camera.position);
		camera.getWorldDirection(rayDirection);
		const hit = physics.raycast(rayOrigin, rayDirection, 100);
		if (hit === null) {
			lastHitDistance = -1;
			marker.visible = false;
			return;
		}
		lastHitDistance = hit.distance;
		marker.position.copy(hit.point);
		marker.visible = true;
	};
	scope.listen(renderer.domElement, 'click', onClick);

	// --- UI -----------------------------------------------------------------
	const section = ctx.addSection('physics', 'Физика');
	const row = document.createElement('div');
	row.className = 'ui-btn-row';

	const explodeButton = document.createElement('button');
	explodeButton.type = 'button';
	explodeButton.className = 'ui-btn';
	explodeButton.textContent = 'Взрыв';
	ctx.registerButton(explodeButton, () => {
		physics.explode(
			new THREE.Vector3(SPAWN_X, ctx.ground(SPAWN_X, SPAWN_Z) + 1, SPAWN_Z),
			12,
			30
		);
	});
	row.appendChild(explodeButton);
	section.appendChild(row);

	const hint = document.createElement('div');
	hint.className = 'ui-hint';
	hint.textContent = 'Клик по сцене — рейкаст до 100 м, маркер в точке попадания.';
	section.appendChild(hint);

	ctx.registerStat(() =>
		lastHitDistance >= 0 ? 'Рейкаст: ' + lastHitDistance.toFixed(1) + ' м' : 'Рейкаст: —'
	);
}
