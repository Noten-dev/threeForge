import * as THREE from 'three';
import {
	InstancedBatcher,
	StaticBatcher,
	LODGroup,
	installDitherLODPatch,
	SceneCuller,
	OcclusionCuller,
	CullGroup,
	MeshBVH,
	raycastMesh
} from 'threeforge';

export {
	InstancedBatcher,
	StaticBatcher,
	LODGroup,
	installDitherLODPatch,
	SceneCuller,
	OcclusionCuller,
	CullGroup,
	MeshBVH,
	raycastMesh
};

export const meta = {
	id: 'core',
	label: 'Ядро и оптимизация',
	spawn: [260, 0],
	description: 'Батчинг, LOD, куллинг, рейкаст'
};

export function build(ctx) {
	const TF = ctx.TF;
	const baseX = meta.spawn[0];
	const baseZ = meta.spawn[1];

	// Единые наборы для идемпотентного dispose: геометрии/материалы могут
	// шариться между мешами, поэтому освобождаем каждый ресурс ровно один раз.
	const disposedGeometries = new Set();
	const disposedMaterials = new Set();

	function disposeGeometry(geometry) {
		if (geometry === null || geometry === undefined || disposedGeometries.has(geometry)) return;
		disposedGeometries.add(geometry);
		geometry.dispose();
	}

	function disposeMaterial(material) {
		if (material === null || material === undefined || disposedMaterials.has(material)) return;
		disposedMaterials.add(material);
		material.dispose();
	}

	function disposeObject(root) {
		root.traverse(obj => {
			if (obj.geometry !== undefined && obj.geometry !== null) disposeGeometry(obj.geometry);
			if (obj.material !== undefined && obj.material !== null) {
				const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
				for (const material of materials) disposeMaterial(material);
			}
		});
	}

	// ------------------------------------------------------------ 1. InstancedBatcher
	const instanceGeometry = new THREE.IcosahedronGeometry(0.55, 1);
	const instanceMaterial = new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true });
	const batcher = new TF.InstancedBatcher({
		geometry: instanceGeometry,
		material: instanceMaterial,
		parent: ctx.scene,
		pageSize: 1024,
		useColor: true,
		castShadow: true,
		receiveShadow: true
	});

	const fieldRand = TF.createPRNG(2600);
	const fieldMatrix = new THREE.Matrix4();
	const instanceColor = new THREE.Color();
	let instanceCount = 0;

	for (let x = -58; x <= 58; x += 1.25) {
		for (let z = -58; z <= 58; z += 1.25) {
			if (x * x + z * z > 3600) continue;
			const wx = baseX + x;
			const wz = baseZ + z;
			const wy = ctx.ground(wx, wz);
			fieldMatrix.setPosition(wx, wy, wz);
			instanceColor.setHSL(
				0.075 + fieldRand() * 0.05,
				0.36 + fieldRand() * 0.2,
				0.3 + fieldRand() * 0.2
			);
			batcher.add(fieldMatrix, instanceColor);
			instanceCount++;
		}
	}
	batcher.flush();

	const instanceStat = ctx.registerStat(() => 'Instances: ' + instanceCount);

	// ------------------------------------------------------------ 2. StaticBatcher
	const rockGeo = TF.createRockGeometry();
	const sharedRockMaterial = new THREE.MeshStandardMaterial({ roughness: 1, vertexColors: true });
	const rockRand = TF.createPRNG(912);
	const rockItems = [];

	for (let i = 0; i < 12; i++) {
		const angle = (i / 12) * Math.PI * 2 + rockRand() * 0.35;
		const radius = 12 + rockRand() * 40;
		const x = baseX + Math.cos(angle) * radius;
		const z = baseZ + Math.sin(angle) * radius;
		const y = ctx.ground(x, z);
		const scale = 1.6 + rockRand() * 2.8;
		const matrix = new THREE.Matrix4().compose(
			new THREE.Vector3(x, y, z),
			new THREE.Quaternion().setFromEuler(new THREE.Euler(
				rockRand() * 0.4,
				rockRand() * Math.PI * 2,
				rockRand() * 0.4
			)),
			new THREE.Vector3(scale, scale * (0.75 + rockRand() * 0.5), scale)
		);
		rockItems.push({
			geometry: rockGeo,
			matrix,
			color: i % 2 === 0 ? 0x887766 : 0x6f6b63
		});
	}

	const mergedRockGeometries = TF.StaticBatcher.mergeGeometries(rockItems);
	const rockMeshes = [];
	for (const geometry of mergedRockGeometries) {
		const mesh = new THREE.Mesh(geometry, sharedRockMaterial);
		mesh.castShadow = true;
		mesh.receiveShadow = true;
		ctx.scene.add(mesh);
		rockMeshes.push(mesh);
	}
	disposeGeometry(rockGeo);

	// ------------------------------------------------------------ 3. LODGroup + dither
	const lodRand = TF.createPRNG(41);
	const towers = [];

	function makeTowerLevel(radialSegments, height, color) {
		const group = new THREE.Group();
		const material = new THREE.MeshStandardMaterial({
			color,
			roughness: 0.82,
			metalness: 0.08,
			flatShading: true
		});

		const bodyGeometry = new THREE.CylinderGeometry(2.0, 2.6, height, radialSegments, 1);
		const body = new THREE.Mesh(bodyGeometry, material);
		body.position.y = height * 0.5;
		body.castShadow = true;
		body.receiveShadow = true;
		group.add(body);

		const roofGeometry = new THREE.ConeGeometry(2.9, 3.4, radialSegments);
		const roof = new THREE.Mesh(roofGeometry, material);
		roof.position.y = height + 1.7;
		roof.castShadow = true;
		group.add(roof);

		if (radialSegments >= 12) {
			const ringGeometry = new THREE.TorusGeometry(2.55, 0.18, 6, radialSegments);
			const ring = new THREE.Mesh(ringGeometry, material);
			ring.rotation.x = Math.PI * 0.5;
			ring.position.y = height * 0.62;
			group.add(ring);
		}

		return group;
	}

	const towerSpots = [
		[baseX - 24, baseZ + 10],
		[baseX + 20, baseZ + 28],
		[baseX + 28, baseZ - 22]
	];

	for (let i = 0; i < towerSpots.length; i++) {
		const x = towerSpots[i][0];
		const z = towerSpots[i][1];
		const y = ctx.ground(x, z);
		const height = 10 + i * 2.5;
		const hue = 0.58 + lodRand() * 0.05;

		const high = makeTowerLevel(16, height, new THREE.Color().setHSL(hue, 0.12, 0.58));
		const mid = makeTowerLevel(8, height, new THREE.Color().setHSL(hue, 0.12, 0.55));
		const low = makeTowerLevel(5, height, new THREE.Color().setHSL(hue, 0.1, 0.5));

		const lod = new TF.LODGroup({ camera: ctx.camera, dither: true });
		lod.position.set(x, y, z);
		lod.addLevel(high, 0);
		lod.addLevel(mid, 40);
		lod.addLevel(low, 120);
		lod.computeRadius();
		ctx.scene.add(lod);
		ctx.engine.addSystem(lod);
		towers.push(lod);
	}

	// Отдельный материал + mesh: LODGroup.autoPatch уже патчит уровни своим
	// uniform'ом, поэтому ручную демонстрацию делаем на независимом материале.
	const ditherUniform = { value: 1 };
	const ditherGeometry = new THREE.IcosahedronGeometry(1.15, 2);
	const ditherMaterial = new THREE.MeshStandardMaterial({
		color: 0xc9a86a,
		roughness: 0.55,
		metalness: 0.15,
		flatShading: true
	});
	TF.installDitherLODPatch(ditherMaterial, ditherUniform);
	const ditherDemo = new THREE.Mesh(ditherGeometry, ditherMaterial);
	const ditherX = baseX + 9;
	const ditherZ = baseZ + 7;
	ditherDemo.position.set(ditherX, ctx.ground(ditherX, ditherZ) + 1.15, ditherZ);
	ditherDemo.castShadow = true;
	ditherDemo.receiveShadow = true;
	ctx.scene.add(ditherDemo);

	// ------------------------------------------------------------ 5. OcclusionCuller
	const occl = new TF.OcclusionCuller({ camera: ctx.camera, gridWidth: 128, gridHeight: 72 });

	const wallGeometry = new THREE.BoxGeometry(24, 14, 3);
	const wallMaterial = new THREE.MeshStandardMaterial({ color: 0x5a5f6b, roughness: 0.95 });
	const wallX = baseX - 15;
	const wallZ = baseZ;
	const wall = new THREE.Mesh(wallGeometry, wallMaterial);
	wall.position.set(wallX, ctx.ground(wallX, wallZ) + 7, wallZ);
	wall.rotation.y = Math.PI * 0.5;
	wall.castShadow = true;
	wall.receiveShadow = true;
	ctx.scene.add(wall);
	occl.addOccluder(wall);

	const crateGeometry = new THREE.BoxGeometry(2.2, 2.8, 2.2);
	const crateMaterial = new THREE.MeshStandardMaterial({ color: 0x9a7a52, roughness: 0.9 });
	const crates = [];

	for (let i = 0; i < 5; i++) {
		const x = baseX - 21 - (i % 2) * 2;
		const z = baseZ - 9 + i * 4.5;
		const y = ctx.ground(x, z);
		const crate = new THREE.Mesh(crateGeometry, crateMaterial);
		crate.position.set(x, y + 1.4, z);
		crate.rotation.y = (i * 0.37) % Math.PI;
		crate.castShadow = true;
		crate.receiveShadow = true;
		ctx.scene.add(crate);
		occl.addOccludee(crate);
		crates.push(crate);
	}

	// ------------------------------------------------------------ 4. SceneCuller
	const culler = new TF.SceneCuller({ camera: ctx.camera });
	for (const lod of towers) culler.add(lod);
	for (const mesh of rockMeshes) culler.add(mesh);
	culler.add(wall);
	for (const crate of crates) culler.add(crate);

	// ------------------------------------------------------------ 6. CullGroup
	const cg = new TF.CullGroup();
	const cgPillarGeometry = new THREE.CylinderGeometry(0.45, 0.6, 4.2, 10);
	const cgOrbGeometry = new THREE.IcosahedronGeometry(0.85, 1);
	const cgMaterial = new THREE.MeshStandardMaterial({
		color: 0xb8a37f,
		roughness: 0.75,
		flatShading: true
	});

	for (let i = 0; i < 3; i++) {
		const angle = (i / 3) * Math.PI * 2 + 0.5;
		const x = baseX + Math.cos(angle) * 7;
		const z = baseZ + Math.sin(angle) * 7;
		const y = ctx.ground(x, z);

		const pillar = new THREE.Mesh(cgPillarGeometry, cgMaterial);
		pillar.position.set(x, y + 2.1, z);
		pillar.castShadow = true;
		pillar.receiveShadow = true;
		cg.add(pillar);

		const orb = new THREE.Mesh(cgOrbGeometry, cgMaterial);
		orb.position.set(x, y + 4.5, z);
		orb.castShadow = true;
		cg.add(orb);
	}

	ctx.scene.add(cg);
	cg.computeBoundingSphere();
	culler.add(cg);

	ctx.engine.addSystem(culler);
	ctx.engine.addSystem(occl);

	const culledStat = ctx.registerStat(() => 'Culled: ' + culler.stats.culled + '/' + culler.stats.total);
	const occludedStat = ctx.registerStat(() => 'Occluded: ' + occl.stats.occluded);

	// ------------------------------------------------------------ 7. MeshBVH + raycast
	const detailGeometry = new THREE.IcosahedronGeometry(5.2, 4);
	const detailMaterial = new THREE.MeshStandardMaterial({
		color: 0x7d8794,
		roughness: 0.88,
		metalness: 0.05,
		flatShading: true
	});
	const detailMesh = new THREE.Mesh(detailGeometry, detailMaterial);
	const detailX = baseX + 12;
	const detailZ = baseZ - 10;
	detailMesh.position.set(detailX, ctx.ground(detailX, detailZ) + 5.2, detailZ);
	detailMesh.rotation.set(0.2, 0.7, 0.1);
	detailMesh.castShadow = true;
	detailMesh.receiveShadow = true;
	ctx.scene.add(detailMesh);

	const bvh = new TF.MeshBVH(detailGeometry);

	const markerGeometry = new THREE.SphereGeometry(0.28, 12, 8);
	const markerMaterial = new THREE.MeshStandardMaterial({
		color: 0xffd27a,
		emissive: 0xffa63d,
		emissiveIntensity: 2.4,
		roughness: 0.35
	});
	const marker = new THREE.Mesh(markerGeometry, markerMaterial);
	marker.visible = false;
	ctx.scene.add(marker);
	ctx.post.trackObject(marker);

	const rayOrigin = new THREE.Vector3();
	const rayDirection = new THREE.Vector3();

	function onCanvasClick() {
		rayOrigin.copy(ctx.camera.position);
		ctx.camera.getWorldDirection(rayDirection);
		const hit = TF.raycastMesh(detailMesh, bvh, rayOrigin, rayDirection, 1000);
		if (hit === null) return;
		marker.position.copy(hit.point).addScaledVector(hit.normal, 0.12);
		marker.visible = true;
		marker.updateMatrixWorld();
	}
	ctx.renderer.domElement.addEventListener('click', onCanvasClick);

	// ------------------------------------------------------------ UI зоны
	const body = ctx.addSection(meta.id, meta.label);
	const hint = document.createElement('div');
	hint.className = 'ui-hint';
	hint.textContent = 'Клик по крупному камню — BVH-рейкаст из центра камеры.';
	body.appendChild(hint);

	const row = document.createElement('div');
	row.className = 'ui-btn-row';

	const goButton = document.createElement('button');
	goButton.type = 'button';
	goButton.className = 'ui-btn';
	goButton.textContent = 'К ядру';
	ctx.registerButton(goButton, () => ctx.teleport(baseX, baseZ));
	row.appendChild(goButton);

	const resetButton = document.createElement('button');
	resetButton.type = 'button';
	resetButton.className = 'ui-btn';
	resetButton.textContent = 'Сбросить маркер';
	ctx.registerButton(resetButton, () => { marker.visible = false; });
	row.appendChild(resetButton);

	body.appendChild(row);

	const ditherLabel = document.createElement('label');
	ditherLabel.className = 'ui-check';
	const ditherCheck = document.createElement('input');
	ditherCheck.type = 'checkbox';
	const ditherText = document.createElement('span');
	ditherText.textContent = 'Dither-демо';
	ditherLabel.appendChild(ditherCheck);
	ditherLabel.appendChild(ditherText);
	body.appendChild(ditherLabel);
	ctx.registerToggle(
		ditherCheck,
		() => ditherUniform.value > 0.999,
		on => { ditherUniform.value = on ? 1 : 0.2; }
	);

	// ------------------------------------------------------------ dispose
	let disposed = false;

	return {
		dispose() {
			if (disposed === true) return;
			disposed = true;

			ctx.renderer.domElement.removeEventListener('click', onCanvasClick);
			ctx.post.untrackObject(marker);

			ctx.engine.removeSystem(culler);
			ctx.engine.removeSystem(occl);
			for (const lod of towers) ctx.engine.removeSystem(lod);

			culler.dispose();
			occl.dispose();

			batcher.dispose();
			disposeGeometry(instanceGeometry);
			disposeMaterial(instanceMaterial);

			for (const mesh of rockMeshes) {
				ctx.scene.remove(mesh);
				disposeGeometry(mesh.geometry);
			}
			disposeMaterial(sharedRockMaterial);

			for (const lod of towers) {
				disposeObject(lod);
				lod.dispose();
				ctx.scene.remove(lod);
			}
			disposeObject(ditherDemo);
			ctx.scene.remove(ditherDemo);

			ctx.scene.remove(wall);
			disposeObject(wall);
			for (const crate of crates) ctx.scene.remove(crate);
			disposeGeometry(crateGeometry);
			disposeMaterial(crateMaterial);

			ctx.scene.remove(cg);
			disposeObject(cg);

			ctx.scene.remove(detailMesh);
			disposeObject(detailMesh);

			ctx.scene.remove(marker);
			disposeObject(marker);

			for (const el of [instanceStat, culledStat, occludedStat]) {
				if (el !== null && el !== undefined && typeof el.remove === 'function') el.remove();
			}
			const section = body.parentElement;
			if (section !== null && section !== undefined && typeof section.remove === 'function') section.remove();
		}
	};
}
