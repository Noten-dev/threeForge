import * as THREE from 'three';
import * as TF from 'threeforge';
import { VALLEY, SITES, MAIN_TRAIL, EAST_TRAIL } from './route.js';

const POOL = { x: -13, z: -1, size: 50, level: VALLEY.waterLevel };
const EAST_CROSSING = 18.65;
const DECK_Y = 2.52;
const ROW_Z = SITES.gate.z;
const SCRAPE_Z = ROW_Z + 4.25;
const SCRAPE_RADIUS = 2.16;
const SILT = 0.20;
const UP = new THREE.Vector3(0, 1, 0);
const { lerp, smoothstep } = THREE.MathUtils;
const smooth = (low, high, value) => smoothstep(value, low, high);
const sq = x => x * x;

// One analytic surface drives the streamer's mesh, physics, the shoreline, and prop placement.
class ValleyTerrain extends TF.Terrain {
	height(x, z) {
		const noise = this.noise;
		let y = 1.58 + (10 - z) * 0.039 + 5.8 * (1 - smooth(-73, -37, z));
		y += 0.28 * noise.noise2D(x * 0.042, z * 0.042) + 0.10 * noise.noise2D(x * 0.105, z * 0.105);
		const flank = Math.abs(x + 3.5 * Math.sin(z * 0.053));
		const ribs = 0.47 + 0.36 * (1 - Math.abs(noise.noise2D(x * 0.028, z * 0.035)))
			+ 0.17 * noise.noise2D(x * 0.067, z * 0.046);
		y += smooth(23, 71, flank) * (12 + 31 * ribs);
		y += 25 * Math.exp(-sq((x + 46) / 26) - sq((z + 96) / 30));
		y += 37 * Math.exp(-sq((x - 46) / 33) - sq((z + 116) / 36));
		y += 32 * Math.exp(-sq((x + 11) / 56) - sq((z + 158) / 34));
		y += 6 * (1 - smooth(-100, -78, z)) + 6 * smooth(40, 61, z);

		if (Math.abs(x - POOL.x) < 28 && z > -26 && z < 22) {
			const poolX = -10.8 + 0.081 * z + 1.3 * Math.sin(0.13 * z);
			const oval = sq((x - poolX) / 9.1) + sq((z - 1) / 17.8);
			const pond = 1 - smooth(0.25, 1.22, oval);
			const channel = (1 - smooth(0.55, 2.38, Math.abs(z - ROW_Z)))
				* smooth(-27, -18, x) * (1 - smooth(7.7, 9.4, x));
			const approach = (1 - smooth(3.1, 6.2, Math.abs(x - SITES.gate.x)))
				* (1 - smooth(3.2, 8, Math.abs(z - ROW_Z)));
			y = lerp(y, DECK_Y - 0.075 - (z - ROW_Z) * 0.031, approach);
			y = lerp(y, -1.56, Math.max(pond, channel));
			const siltWeight = Math.max(0, 1 - (sq(x - SITES.gate.x) + sq(z - SCRAPE_Z)) / sq(SCRAPE_RADIUS));
			y += SILT * sq(siltWeight);
		}
		return y + this.getEditDelta(x, z);
	}
}

function trailDistanceSq(x, z, trail) {
	let distance = Infinity;
	for (let i = 1; i < trail.length; i++) {
		const [ax, az] = trail[i - 1], [bx, bz] = trail[i];
		const dx = bx - ax, dz = bz - az, px = x - ax, pz = z - az;
		const t = Math.max(0, Math.min(1, (px * dx + pz * dz) / (dx * dx + dz * dz)));
		distance = Math.min(distance, sq(px - dx * t) + sq(pz - dz * t));
	}
	return distance;
}

function trailTexture() {
	const nx = 128, nz = 320;
	const data = new Uint8Array(nx * nz * 4);
	for (let j = 0; j < nz; j++) {
		const z = -72 + 108 * (j + 0.5) / nz;
		for (let i = 0; i < nx; i++) {
			const x = -14 + 40 * (i + 0.5) / nx;
			const at = (j * nx + i) * 4;
			const edge = 0.19 * Math.sin(x * 2.4 + z * 1.8) + 0.15 * Math.cos(z * 4.1 - x * 2.1);
			data[at] = 255 * (1 - smooth(1.13, 1.77, Math.sqrt(trailDistanceSq(x, z, MAIN_TRAIL)) + edge));
			data[at + 1] = 255 * (1 - smooth(0.79, 1.46, Math.sqrt(trailDistanceSq(x, z, EAST_TRAIL)) + edge));
			data[at + 3] = 255;
		}
	}
	const map = new THREE.DataTexture(data, nx, nz);
	map.minFilter = map.magFilter = THREE.LinearFilter;
	map.needsUpdate = true;
	return map;
}

function paintValley(material, map) {
	const main = { value: new THREE.Color(0xb3855b) };
	const east = { value: new THREE.Color(0x9b7852) };
	const litter = { value: new THREE.Color(0x856942) };
	TF.tfAddProgramCacheKey(material, 'last-signal-trails');
	TF.tfChainOnBeforeCompile(material, shader => {
		shader.uniforms.valleyTrail = { value: map };
		shader.uniforms.valleyMain = main;
		shader.uniforms.valleyEast = east;
		shader.uniforms.valleyLitter = litter;
		shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vValleyXZ;')
			.replace('#include <begin_vertex>', '#include <begin_vertex>\nvValleyXZ = (modelMatrix * vec4(position, 1.0)).xz;');
		shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
			varying vec2 vValleyXZ;
			uniform sampler2D valleyTrail;
			uniform vec3 valleyMain, valleyEast, valleyLitter;
			float valleyHash(vec2 p) {
				vec3 v = fract(vec3(p.xyx) * 0.1031);
				v += dot(v, v.yzx + 33.33);
				return fract((v.x + v.y) * v.z);
			}`)
			.replace('#include <color_fragment>', `#include <color_fragment>
			vec2 trail = texture2D(valleyTrail, (vValleyXZ + vec2(14.0, 72.0)) / vec2(40.0, 108.0)).rg;
			float carpet = 0.5 + 0.25 * sin(vValleyXZ.x * 0.44 + sin(vValleyXZ.y * 0.49))
				+ 0.25 * cos(vValleyXZ.y * 0.25 - vValleyXZ.x * 0.36);
			float nearGrain = 1.0 - smoothstep(0.055, 0.20, length(fwidth(vValleyXZ)));
			float grains = valleyHash(floor(vValleyXZ * 15.0));
			diffuseColor.rgb = mix(diffuseColor.rgb, valleyLitter, carpet * 0.44);
			diffuseColor.rgb = mix(diffuseColor.rgb, valleyEast, trail.g * 0.92);
			diffuseColor.rgb = mix(diffuseColor.rgb, valleyMain, trail.r * 0.97);
			diffuseColor.rgb *= 0.90 + carpet * 0.18 + (grains - 0.5) * nearGrain * 0.21;`);
	});
}

function pineGeometry(seed) {
	const random = TF.createPRNG(seed);
	const xyz = [], rgb = [];
	const bark = new THREE.Color(0x957e68), bough = new THREE.Color(0x92a294);
	const lower = new THREE.Color(0x6a8275), tip = new THREE.Color(0xbfc6aa);
	function triangle(a, b, c, colorA, colorB = colorA, colorC = colorA) {
		xyz.push(...a, ...b, ...c);
		for (const color of [colorA, colorB, colorC]) rgb.push(color.r, color.g, color.b);
	}
	function ring(y, radius, sides, phase, lean, ripple) {
		return Array.from({ length: sides }, (_, i) => {
			const a = phase + i * Math.PI * 2 / sides;
			const r = radius * (0.82 + 0.32 * random());
			return [lean + Math.cos(a) * r, y + random() * ripple, Math.sin(a) * r];
		});
	}
	const foot = ring(0, 0.031, 5, 0, 0, 0);
	const trunk = ring(0.62, 0.012, 5, 0, 0.020, 0);
	for (let i = 0; i < foot.length; i++) {
		const next = (i + 1) % foot.length;
		triangle(foot[i], trunk[i], foot[next], bark);
		triangle(foot[next], trunk[i], trunk[next], bark);
	}
	const lean = (random() - 0.5) * 0.16;
	const start = 0.20 + random() * 0.08;
	const width = 0.18 + random() * 0.041;
	for (let i = 0; i < 5; i++) {
		const y = start + i * (0.71 - start) / 4;
		const sides = 6 + (i % 2), r = width * (1 - i * 0.145);
		const phase = i * 0.72;
		const rim = ring(y, r, sides, phase, lean * y, 0.085);
		const shoulder = ring(y + 0.09, r * 0.63, sides, phase - 0.15, lean * (y + 0.1), 0.038);
		const center = [lean * y, y + 0.038, 0], apex = [lean * (y + 0.29), y + 0.29, -0.02];
		for (let j = 0; j < sides; j++) {
			const next = (j + 1) % sides;
			triangle(center, rim[j], rim[next], lower);
			triangle(rim[j], shoulder[j], rim[next], lower, bough, bough);
			triangle(rim[next], shoulder[j], shoulder[next], bough, bough, tip);
			triangle(shoulder[j], apex, shoulder[next], bough, tip, tip);
		}
	}
	const geometry = new THREE.BufferGeometry();
	geometry.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
	geometry.setAttribute('color', new THREE.Float32BufferAttribute(rgb, 3));
	geometry.computeVertexNormals();
	return geometry;
}

function grassGeometry() {
	const xyz = [];
	for (let i = 0; i < 6; i++) {
		const a = i * 2.4, dx = Math.cos(a), dz = Math.sin(a);
		const h = 0.46 + 0.105 * i, r = 0.15 + 0.026 * (i % 3);
		xyz.push(dx * 0.04 - dz * 0.045, 0, dz * 0.04 + dx * 0.045,
			dx * 0.04 + dz * 0.045, 0, dz * 0.04 - dx * 0.045,
			dx * r, h, dz * r);
	}
	const geom = new THREE.BufferGeometry();
	geom.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
	geom.computeVertexNormals();
	return geom;
}

function cliffGeometry() {
	// Broad flat faces meet the collider; irregular corners catch directional light.
	const rim = [[-0.5, -0.37], [-0.38, -0.5], [0.34, -0.5], [0.5, -0.34],
		[0.5, 0.36], [0.36, 0.5], [-0.34, 0.5], [-0.5, 0.35]];
	const xyz = [];
	for (let i = 0; i < rim.length; i++) {
		const [x, z] = rim[i], [u, v] = rim[(i + 1) % rim.length];
		const a = [x, -0.54, z], b = [u, -0.54, v];
		const c = [x * 0.83, 0.39 + 0.16 * (i % 2), z * 0.88];
		const d = [u * 0.83, 0.39 + 0.16 * ((i + 1) % 2), v * 0.88];
		xyz.push(...a, ...c, ...b, ...b, ...c, ...d, ...c, 0.07, 0.58, -0.04, ...d);
	}
	const geometry = new THREE.BufferGeometry();
	geometry.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
	geometry.computeVertexNormals();
	return geometry;
}

export function buildWorld({ scene, camera, engine, physics, fog, rig, sky, renderer, post, solidGroup, playerGroup, probeGroup }) {
	const random = TF.createPRNG(18107);
	const resources = new Set(), bodies = [], batches = [];
	const own = resource => (resources.add(resource), resource);
	const linear = hex => new THREE.Color(hex).toArray();
	const terrain = new ValleyTerrain({ seed: 1987, ...VALLEY,
		palette: { grassA: linear(0x65643b), grassB: linear(0x496660), sand: linear(0x615648),
			rock: linear(0x696b6b), snow: linear(0x9fa7a7) } });
	const trailFocus = new THREE.Vector3(SITES.spawn.x, 0, SITES.spawn.z);
	// Refraction uses the separate post depth pass; the initial target is needed at construction.
	if (post && post.sceneRT === null) {
		const size = renderer.getDrawingBufferSize(new THREE.Vector2());
		post.setSize(size.x, size.y);
	}
	const world = TF.createTerrainSystem({ scene, camera, engine, physics, fog, lights: rig, terrain, focus: trailFocus,
		streamer: { chunkSize: 28, viewDistance: 6, workers: 0, budgetMs: 6,
			lodRings: [{ maxDist: 1, segments: 40 }, { maxDist: 2, segments: 22 }, { maxDist: 4, segments: 14 }, { maxDist: 6, segments: 10 }] },
		edits: { cellSize: 0.5 }, collision: { cellSize: 0.5 }, details: false, textures: false,
		material: { cloudShadows: sky?.clouds ? { enabled: true, cloudLayer: sky.clouds, strength: 0.22 } : false },
		water: { size: POOL.size, segments: 38, follow: null, colorDeep: 0x233d47, colorShallow: 0x526d69,
			colorFoam: 0xbec5ba, opacity: 0.76, foamScale: 0.28, shoreRange: 1.6, specStrength: 0.32,
			reflection: { enabled: true, resolutionScale: 0.27, nearDistance: 23, farUpdateEvery: 6 },
			refraction: post ? { enabled: true, strength: 0.024, underwaterTint: 0x37534c,
				depthTexture: post.sceneRT.depthTexture } : false,
			waves: [0.4, 1.7, 2.4, 3.9].map((direction, i) => ({ direction, length: 4.1 - i * 0.73, amplitude: 0.037 - i * 0.008, speed: 0.55 + i * 0.13 })) }
	});
	const ground = (x, z) => world.groundHeight(x, z);
	paintValley(world.material, own(trailTexture()));
	world.water.position.set(POOL.x, POOL.level, POOL.z);
	const shoreRect = { centerX: POOL.x, centerZ: POOL.z, worldSize: POOL.size, range: 1.6 };
	world.water.setShoreHeightTexture(own(TF.createShoreHeightTexture(terrain, { ...shoreRect, size: 128 })), shoreRect);
	if (post) post.prepassExclude.push(world.water);

	const scenery = new THREE.Group();
	scenery.name = 'Северный створ — станции и лес';
	world.group.add(scenery);
	function material(color, options) {
		const mat = own(new THREE.MeshStandardMaterial({ color, roughness: 0.87, ...options }));
		if (fog) TF.installFogPatch(mat, fog);
		TF.installSunShadowPatch(mat);
		return mat;
	}
	const timber = material(0x78513a), darkWood = material(0x463b32), tar = material(0x343d3c);
	const orange = material(0xe16e2d), cream = material(0xe6d6ad), steel = material(0x4f666b);
	const concrete = material(0x747c73), red = material(0xa84631), rust = material(0x87523b);
	const lit = material(0xffbf6e, { emissive: 0xffa148, emissiveIntensity: 0.72 });
	const boxGeo = own(new THREE.BoxGeometry(1, 1, 1));
	const postGeo = own(new THREE.CylinderGeometry(0.5, 0.55, 1, 6));
	const rockGeo = own(new THREE.IcosahedronGeometry(1, 0));
	const plane = own(new THREE.PlaneGeometry(1, 1));
	const logGeo = own(new THREE.CylinderGeometry(0.40, 0.51, 1, 8));
	const paleWood = material(0xb18a5c);
	const tmp = new THREE.Object3D(), tint = new THREE.Color();
	function mesh(geometry, mat, x, y, z, sx, sy, sz, parent = scenery) {
		const object = new THREE.Mesh(geometry, mat);
		object.position.set(x, y, z);
		object.scale.set(sx, sy, sz);
		object.castShadow = object.receiveShadow = true;
		parent.add(object);
		return object;
	}
	function box(mat, x, y, z, sx, sy, sz, parent) {
		return mesh(boxGeo, mat, x, y, z, sx, sy, sz, parent);
	}
	function solid(x, y, z, sx, sy, sz, type = 'static') {
		const body = physics.addBody({ shape: 'box', mass: 0, type,
			position: new THREE.Vector3(x, y, z), halfExtents: new THREE.Vector3(sx * 0.5, sy * 0.5, sz * 0.5),
			collisionGroup: solidGroup, collisionMask: playerGroup | probeGroup });
		bodies.push(body);
		return body;
	}
	function solidBox(mat, x, y, z, sx, sy, sz) {
		solid(x, y, z, sx, sy, sz);
		return box(mat, x, y, z, sx, sy, sz);
	}
	function beam(mat, ax, ay, az, bx, by, bz, width, parent) {
		const dx = bx - ax, dy = by - ay, dz = bz - az;
		const object = box(mat, (ax + bx) / 2, (ay + by) / 2, (az + bz) / 2, width, Math.hypot(dx, dy, dz), width, parent);
		object.quaternion.setFromUnitVectors(UP, tmp.position.set(dx, dy, dz).normalize());
		return object;
	}
	function batch(name, geometry, mat, entries, shadow) {
		if (!entries.length) return;
		const object = new THREE.InstancedMesh(geometry, mat, entries.length);
		object.name = name;
		for (let i = 0; i < entries.length; i++) {
			const [x, y, z, sx, sy, sz, yaw, color] = entries[i];
			tmp.position.set(x, y, z);
			tmp.rotation.set(0, yaw, 0);
			tmp.scale.set(sx, sy, sz);
			tmp.updateMatrix();
			object.setMatrixAt(i, tmp.matrix);
			object.setColorAt(i, tint.setHex(color));
		}
		object.computeBoundingSphere();
		object.castShadow = shadow;
		object.receiveShadow = true;
		scenery.add(object);
		batches.push(object);
	}
	function consolidateDetails(dynamic) {
		const sets = new Map();
		for (const object of scenery.children) {
			if (!object.isMesh || object.isInstancedMesh || dynamic.has(object)) continue;
			const { x, z } = object.position;
			const key = `${object.geometry.id}:${object.material.id}:${Math.floor(x / 28)}:${Math.floor(z / 28)}:${object.castShadow}`;
			let items = sets.get(key);
			if (!items) sets.set(key, items = []);
			items.push(object);
		}
		for (const items of sets.values()) {
			if (items.length < 3) continue;
			const first = items[0];
			const instanced = new THREE.InstancedMesh(first.geometry, first.material, items.length);
			instanced.castShadow = first.castShadow;
			instanced.receiveShadow = first.receiveShadow;
			for (let i = 0; i < items.length; i++) {
				const object = items[i];
				object.updateMatrix();
				instanced.setMatrixAt(i, object.matrix);
				object.removeFromParent();
			}
			instanced.computeBoundingSphere();
			scenery.add(instanced);
			batches.push(instanced);
		}
	}
	function label(text, x, y, z, width, height, yaw, background = '#38433d') {
		const canvas = document.createElement('canvas');
		canvas.width = 256;
		canvas.height = 64;
		const context = canvas.getContext('2d');
		context.fillStyle = background;
		context.fillRect(0, 0, 256, 64);
		context.strokeStyle = '#e9d7a8';
		context.lineWidth = 2;
		context.strokeRect(4, 4, 248, 56);
		context.font = 'bold 25px sans-serif';
		context.textAlign = 'center';
		context.textBaseline = 'middle';
		context.fillStyle = '#fff1c8';
		context.fillText(text, 128, 34, 233);
		const map = own(new THREE.CanvasTexture(canvas));
		map.colorSpace = THREE.SRGBColorSpace;
		const plate = mesh(plane, material(0xffffff, { map }), x, y, z, width, height, 1);
		plate.rotation.y = yaw;
		plate.castShadow = false;
	}

	// A continuous spillway wall seals the low saddle; only the deck and the east cut cross it.
	const cliffBulk = [];
	const strata = [0x6a706d, 0x7d8171, 0x6b6660, 0x86867a, 0x5b625e];
	function face(x0, z0, x1, z1, depth, rise) {
		const across = z0 === z1;
		const n = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 4.8);
		for (let i = 0; i < n; i++) {
			const x = lerp(x0, x1, (i + 0.5) / n), z = lerp(z0, z1, (i + 0.5) / n);
			const sx = across ? (x1 - x0) / n : depth, sz = across ? depth : (z1 - z0) / n;
			const a = ground(x - sx * 0.5, z - sz * 0.5), b = ground(x + sx * 0.5, z + sz * 0.5);
			const c = ground(x - sx * 0.5, z + sz * 0.5), d = ground(x + sx * 0.5, z - sz * 0.5);
			const base = Math.min(a, b, c, d, ground(x, z)) - 0.65;
			const top = Math.max(a, b, c, d) + rise + random() * 0.74;
			solid(x, (base + top) * 0.5, z, sx, top - base, sz);
			cliffBulk.push([x, (base + top) * 0.5, z, sx * (across ? 1.09 : 1.16), top - base,
				sz * (across ? 1.16 : 1.09), 0, strata[i % strata.length]]);
		}
	}
	const westEdge = -45.4, eastEdge = 45.4;
	face(westEdge, ROW_Z, 2.40, ROW_Z, 2.35, 2.65);
	face(7.60, ROW_Z, EAST_CROSSING - 2.48, ROW_Z, 2.95, 3.1);
	face(EAST_CROSSING + 2.48, ROW_Z, eastEdge, ROW_Z, 3.0, 3.35);
	face(westEdge, -84, westEdge, 43, 3.1, 3.25);
	face(eastEdge, -84, eastEdge, 43, 3.1, 3.25);
	face(westEdge, -84, eastEdge, -84, 3.1, 3.15);
	face(westEdge, 43, eastEdge, 43, 3.1, 3.15);
	batch('Обнажённый гранит', own(cliffGeometry()), material(0xffffff), cliffBulk, true);

	const targets = {};
	function target(name, x, y, z) { targets[name] = new THREE.Vector3(x, y, z); }
	function marker(x, z, yaw, height = 1.48) {
		const y = ground(x, z);
		mesh(postGeo, darkWood, x, y + height * 0.37, z, 0.15, height * 0.82, 0.15);
		const top = box(orange, x, y + height * 0.78, z, 0.24, height * 0.42, 0.19);
		top.rotation.y = yaw;
		for (const side of [-1, 1]) {
			box(cream, x + Math.sin(yaw) * side * 0.099, y + height * 0.86, z + Math.cos(yaw) * side * 0.099,
				0.173, 0.080, 0.013).rotation.y = yaw;
		}
	}
	function markTrail(trail, offset, spacing) {
		for (let i = 1; i < trail.length; i++) {
			const [a, b] = [trail[i - 1], trail[i]], dx = b[0] - a[0], dz = b[1] - a[1];
			const count = Math.ceil(Math.hypot(dx, dz) / spacing), yaw = Math.atan2(-dx, -dz);
			for (let k = 0; k < count; k++) {
				const t = (k + 0.5) / count;
				const x = a[0] + dx * t + Math.cos(yaw) * offset;
				const z = a[1] + dz * t - Math.sin(yaw) * offset;
				if (Math.abs(z - ROW_Z) > 2.4) marker(x, z, yaw);
			}
		}
	}
	markTrail(MAIN_TRAIL, 1.73, 7.9);
	markTrail(EAST_TRAIL, -1.38, 6.8);
	marker(EAST_CROSSING + 1.75, ROW_Z + 2.06, 0, 1.8);
	marker(EAST_CROSSING - 1.72, ROW_Z - 2.12, 0, 1.8);
	marker(-1.35, 23.8, 0, 1.85);
	const shelterX = -4.75, shelterZ = 27.1, shelterY = ground(shelterX, shelterZ);
	solidBox(timber, shelterX, shelterY + 1.09, shelterZ, 2.50, 2.30, 0.16);
	for (const dx of [-1.17, 1.17]) solidBox(darkWood, shelterX + dx, shelterY + 1.22, shelterZ - 1.38, 0.18, 2.50, 0.19);
	box(tar, shelterX, shelterY + 2.46, shelterZ - 0.69, 2.87, 0.20, 1.97).rotation.x = 0.13;
	box(paleWood, shelterX, shelterY + 0.58, shelterZ - 0.27, 2.08, 0.14, 0.43);
	for (const [x, z, text, yaw] of [[-2.36, 24.7, 'СЕВЕРНЫЙ СТВОР', 0.20], [1.73, 8.05, '↑  ШЛЮЗ', 0.13],
		[2.62, 5.53, 'ОБХОД  →', 0.18], [20.4, -10.25, 'ВОСТОЧНАЯ ТРОПА', -0.12]]) {
		const y = ground(x, z);
		box(darkWood, x, y + 0.87, z, 0.12, 1.93, 0.14);
		box(orange, x, y + 1.73, z, 1.46, 0.37, 0.13).rotation.y = yaw;
		label(text, x + Math.sin(yaw) * 0.071, y + 1.73, z + Math.cos(yaw) * 0.071, 1.40, 0.34, yaw);
	}

	// Staff scale, exposed above the water, with a deck reachable right off the trail.
	const gaugeX = SITES.gauge.x - 1.70, gaugeZ = SITES.gauge.z;
	const gaugeY = ground(SITES.gauge.x, gaugeZ);
	const dockX = gaugeX + 0.39;
	solidBox(darkWood, dockX, gaugeY - 0.125, gaugeZ, 2.10, 0.29, 1.65);
	for (const dz of [-0.71, 0.72]) box(darkWood, dockX - 0.94, gaugeY - 0.73, gaugeZ + dz, 0.16, 1.38, 0.16);
	for (let i = 0; i < 8; i++) box(i % 2 ? timber : paleWood, dockX, gaugeY - 0.015, gaugeZ - 0.75 + i * 0.214, 2.10, 0.12, 0.198);
	const staffX = gaugeX - 0.83;
	const scaleBottom = POOL.level - 0.50, scaleTop = gaugeY + 1.77;
	solidBox(steel, staffX, (scaleTop + scaleBottom) / 2, gaugeZ, 0.24, scaleTop - scaleBottom, 0.43);
	box(cream, staffX + 0.128, (scaleTop + scaleBottom - 0.11) / 2, gaugeZ,
		0.024, scaleTop - scaleBottom - 0.11, 0.31);
	box(red, staffX + 0.145, POOL.level - 0.34, gaugeZ, 0.016, 0.043, 0.29);
	for (let i = 0, y = POOL.level - 0.26; y < scaleTop - 0.16; i++, y += 0.10) {
		box(i % 5 === 0 ? red : darkWood, staffX + 0.145, y, gaugeZ + (i % 2 ? -0.04 : 0.04),
			0.016, i % 5 === 0 ? 0.040 : 0.021, i % 5 === 0 ? 0.255 : 0.143);
	}
	box(orange, staffX, gaugeY + 1.87, gaugeZ, 0.35, 0.21, 0.51);
	target('gauge', gaugeX, gaugeY + 1.42, gaugeZ);

	// Deck and dressed stone abutments. Rails only constrain the sides; the jam owns the access collider.
	const gateX = SITES.gate.x;
	for (let i = 0; i < 20; i++) {
		const z = ROW_Z + (i - 9.5) * 0.27;
		box(i % 3 === 0 ? paleWood : timber, gateX, DECK_Y - 0.075, z, 4.90, 0.15, 0.255);
	}
	solid(gateX, DECK_Y - 0.09, ROW_Z, 4.9, 0.18, 5.4);
	// The submerged trash rack prevents walking along the bed under the raised deck.
	solid(gateX, 0.14, ROW_Z, 5.2, 4.4, 0.24);
	for (let i = -10; i <= 10; i++) box(rust, gateX + i * 0.243, 0.47, ROW_Z, 0.079, 3.75, 0.14);
	for (const y of [0.26, 1.08, 2.16]) box(steel, gateX, y, ROW_Z, 5.03, 0.15, 0.26);
	for (const side of [-1, 1]) {
		const x = gateX + side * 2.40;
		box(darkWood, x, DECK_Y - 0.29, ROW_Z, 0.25, 0.46, 5.53);
		solidBox(steel, x, DECK_Y + 0.94, ROW_Z, 0.19, 0.18, 5.39);
		box(rust, x, DECK_Y + 0.50, ROW_Z, 0.13, 0.12, 5.39);
		for (const dz of [-2.64, -0.87, 0.87, 2.64]) box(steel, x, DECK_Y + 0.51, ROW_Z + dz, 0.18, 1.11, 0.19);
		solidBox(concrete, x, DECK_Y - 1.62, ROW_Z, 0.58, 2.69, 2.44);
		solidBox(steel, x, DECK_Y + 2.19, ROW_Z, 0.26, 4.52, 0.37);
	}
	box(orange, gateX, DECK_Y + 4.53, ROW_Z, 5.20, 0.38, 0.51);
	box(steel, gateX, DECK_Y + 4.77, ROW_Z, 1.02, 0.24, 0.68);
	box(orange, gateX + 2.1, DECK_Y + 1.17, ROW_Z + 1.30, 0.37, 0.53, 0.34);
	box(lit, gateX + 2.1, DECK_Y + 1.23, ROW_Z + 1.48, 0.14, 0.11, 0.026);
	label('ШЛЮЗ  02', gateX, DECK_Y + 4.53, ROW_Z + 0.263, 1.51, 0.31, 0);
	const jam = new THREE.Group();
	jam.position.set(gateX, DECK_Y, ROW_Z);
	scenery.add(jam);
	for (const dz of [-0.49, 0.46]) box(steel, 0, 0.18, dz, 4.74, 0.29, 0.24, jam);
	for (const side of [-1, 1]) box(rust, side * 2.04, 0.25, 0, 0.23, 0.36, 1.26, jam);
	for (let i = 0; i < 10; i++) {
		const log = mesh(logGeo, i % 4 === 0 ? darkWood : timber, (random() - 0.5) * 0.48, 0.40 + i * 0.147,
			(random() - 0.5) * 0.61, 0.37 + random() * 0.21, 3.54 + random() * 0.82, 0.41 + random() * 0.16, jam);
		log.rotation.set((random() - 0.5) * 0.21, (random() - 0.5) * 0.42, Math.PI * 0.5 + (random() - 0.5) * 0.27);
		for (const side of [-1, 1]) mesh(postGeo, paleWood, 0, side * 0.503, 0, 0.74, 0.009, 0.74, log);
	}
	for (const side of [-1, 1]) box(orange, side * 1.62, 0.96, 0.69, 0.15, 1.83, 0.10, jam);
	const gateBody = solid(gateX, DECK_Y + 0.98, ROW_Z, 4.80, 1.96, 1.34, 'kinematic');
	const ropes = [-1.62, 1.62].map(x => box(tar, gateX + x, DECK_Y + 3, ROW_Z + 0.20, 0.051, 2.97, 0.051));
	target('gate', gateX, DECK_Y + 1.44, ROW_Z + 0.84);

	const markX = SITES.mark.x + 1.50, markZ = SITES.mark.z;
	const markY = ground(markX, markZ);
	const surveyRock = mesh(rockGeo, concrete, markX, markY + 0.60, markZ, 0.77, 1.16, 0.81);
	surveyRock.rotation.y = -0.63;
	solid(markX, markY + 0.48, markZ, 0.89, 1.29, 0.91);
	box(orange, markX - 0.54, markY + 1.33, markZ, 0.15, 0.45, 0.64);
	label('1987  ━', markX - 0.625, markY + 1.33, markZ, 0.59, 0.32, -Math.PI * 0.5, '#684731');
	target('mark', markX - 0.66, markY + 1.33, markZ);

	// Cedar service hut, mounted to the west shoulder so both approaches remain open.
	const hutX = SITES.relay.x - 3.75, hutZ = SITES.relay.z - 0.50;
	const hutY = ground(hutX, hutZ) + 0.22;
	solidBox(concrete, hutX, hutY - 0.23, hutZ, 5.29, 0.54, 4.80);
	solidBox(timber, hutX, hutY + 1.30, hutZ, 5.07, 2.72, 4.56);
	for (let i = 0; i < 11; i++) {
		const y = hutY + 0.09 + i * 0.24;
		for (const s of [-1, 1]) {
			box(darkWood, hutX + s * 2.551, y, hutZ, 0.053, 0.045, 4.59);
			box(darkWood, hutX, y, hutZ + s * 2.301, 5.15, 0.045, 0.053);
		}
	}
	for (const s of [-1, 1]) {
		box(tar, hutX, hutY + 2.99, hutZ + s * 1.27, 5.61, 0.20, 2.96).rotation.x = s * 0.30;
		box(darkWood, hutX, hutY + 2.57, hutZ + s * 2.66, 5.63, 0.22, 0.11);
	}
	const gable = new THREE.Shape().moveTo(-2.31, 0).lineTo(2.31, 0).lineTo(0, 0.72).closePath();
	const gableGeo = own(new THREE.ShapeGeometry(gable));
	for (const s of [-1, 1]) mesh(gableGeo, timber, hutX + s * 2.55, hutY + 2.62, hutZ, 1, 1, 1).rotation.y = s * Math.PI * 0.5;
	box(tar, hutX - 1.80, hutY + 3.34, hutZ - 0.97, 0.41, 1.72, 0.38);
	box(steel, hutX - 1.80, hutY + 4.24, hutZ - 0.97, 0.61, 0.13, 0.53);
	box(darkWood, hutX + 2.59, hutY + 1.09, hutZ + 0.60, 0.12, 2.20, 1.05);
	box(orange, hutX + 2.66, hutY + 1.08, hutZ + 0.60, 0.08, 2.00, 0.86);
	box(steel, hutX + 2.73, hutY + 1.13, hutZ + 0.89, 0.10, 0.12, 0.15);
	box(darkWood, hutX + 2.63, hutY + 1.58, hutZ - 1.05, 0.13, 0.91, 1.24);
	box(lit, hutX + 2.706, hutY + 1.58, hutZ - 1.05, 0.022, 0.73, 1.06);
	box(darkWood, hutX + 2.734, hutY + 1.58, hutZ - 1.05, 0.035, 0.75, 0.072);
	box(darkWood, hutX + 2.734, hutY + 1.58, hutZ - 1.05, 0.035, 0.065, 1.06);
	box(steel, hutX + 2.74, hutY + 2.28, hutZ + 0.60, 0.27, 0.24, 0.36);
	box(lit, hutX + 2.88, hutY + 2.23, hutZ + 0.60, 0.045, 0.11, 0.25);
	label('ПОСТ  04', hutX + 2.62, hutY + 2.29, hutZ - 1.05, 1.12, 0.28, Math.PI * 0.5);
	const relayY = ground(SITES.relay.x, SITES.relay.z);
	target('relay', SITES.relay.x - 0.45, relayY + 1.44, SITES.relay.z);

	// Counterweighted radio mast. Alternating paint bands and the beacon carry above the canopy.
	const towerX = SITES.tower.x, towerZ = SITES.tower.z - 3.0;
	const towerY = ground(towerX, towerZ), pylon = 15.8;
	const nodes = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
	for (const [dx, dz] of nodes) {
		const x = towerX + dx * 1.91, z = towerZ + dz * 1.91, base = ground(x, z);
		solidBox(concrete, x, base + 0.31, z, 0.84, 0.88, 0.84);
	}
	for (let level = 0; level < 5; level++) {
		const ya = towerY + 0.49 + level * pylon / 5, yb = ya + pylon / 5;
		const ra = lerp(1.91, 0.70, level / 5), rb = lerp(1.91, 0.70, (level + 1) / 5);
		const band = level % 2 ? cream : red;
		for (let i = 0; i < nodes.length; i++) {
			const [dx, dz] = nodes[i], [ex, ez] = nodes[(i + 1) % nodes.length];
			beam(band, towerX + dx * ra, ya, towerZ + dz * ra, towerX + dx * rb, yb, towerZ + dz * rb, 0.17);
			beam(band, towerX + dx * ra, ya, towerZ + dz * ra, towerX + ex * rb, yb, towerZ + ez * rb, 0.095);
			beam(band, towerX + ex * ra, ya, towerZ + ez * ra, towerX + dx * rb, yb, towerZ + dz * rb, 0.095);
			beam(tar, towerX + dx * rb, yb, towerZ + dz * rb, towerX + ex * rb, yb, towerZ + ez * rb, 0.12);
		}
	}
	const head = towerY + pylon + 0.49;
	box(tar, towerX, head, towerZ, 3.85, 0.25, 3.85);
	box(steel, towerX, head + 1.0, towerZ, 2.73, 1.82, 2.73);
	box(lit, towerX, head + 1.15, towerZ + 1.38, 2.20, 0.67, 0.048);
	box(lit, towerX + 1.38, head + 1.15, towerZ, 0.048, 0.67, 2.20);
	box(tar, towerX, head + 1.98, towerZ, 3.23, 0.29, 3.23);
	mesh(postGeo, red, towerX, head + 4.4, towerZ, 0.16, 5.0, 0.16);
	for (const [y, w] of [[3.71, 2.5], [4.57, 1.9], [5.36, 1.34]]) box(cream, towerX, head + y, towerZ, w, 0.067, 0.066);
	const beaconMat = material(0xff8749, { emissive: 0xff5b25, emissiveIntensity: 1.5 });
	mesh(postGeo, beaconMat, towerX, head + 6.91, towerZ, 0.31, 0.22, 0.31);
	const cabinetZ = SITES.tower.z - 0.30, cabinetY = ground(towerX, cabinetZ);
	solidBox(steel, towerX, cabinetY + 0.91, cabinetZ, 1.24, 1.84, 0.62);
	box(orange, towerX, cabinetY + 1.70, cabinetZ + 0.32, 1.19, 0.26, 0.077);
	label('РЕТРАНСЛЯТОР', towerX, cabinetY + 1.70, cabinetZ + 0.365, 1.10, 0.24, 0);
	box(tar, towerX, cabinetY + 1.40, cabinetZ + 0.327, 0.78, 0.27, 0.035);
	for (let i = -1; i <= 1; i++) box(i ? cream : lit, towerX + 0.13 * i, cabinetY + 1.40, cabinetZ + 0.352,
		0.071, 0.065, 0.020);
	target('tower', towerX, cabinetY + 1.43, cabinetZ + 0.384);

	// Site clearings and wet shoulders are deliberately omitted from the pine scatter.
	const treeMat = material(0xffffff, { vertexColors: true });
	const pine = [own(pineGeometry(32)), own(pineGeometry(146)), own(pineGeometry(493))];
	const forest = new Map();
	const treeColors = [0x73a18d, 0x568b76, 0x709a73, 0x4c8276, 0xa2ac73, 0xc98d3c, 0xdba34a, 0xb47839];
	function tree(x, z, height, color, variant, width = 1, collide = false) {
		const y = ground(x, z) - 0.06;
		const key = `${Math.floor(x / 28)},${Math.floor(z / 28)},${variant}`;
		let tile = forest.get(key);
		if (!tile) {
			tile = { entries: [], variant, shadow: Math.abs(x) < 46 && z > -89 && z < 45 };
			forest.set(key, tile);
		}
		tile.entries.push([x, y, z, height * width, height, height * width, random() * Math.PI * 2, color]);
		if (collide) solid(x, y + height * 0.22, z, height * width * 0.056, height * 0.45, height * width * 0.056);
	}
	const clearings = [[SITES.spawn.x, SITES.spawn.z, 3.1], [shelterX, shelterZ, 1.90],
		[gaugeX - 0.6, gaugeZ, 2.4], [gateX, ROW_Z, 5.8], [EAST_CROSSING, ROW_Z, 3.1],
		[markX, markZ, 2.2], [hutX, hutZ, 5.15], [towerX, towerZ, 6.8]];
	const frameTrees = [[-4.8, 23.2, 11.6, 1], [4.9, 21.3, 10.1, 5], [-5.4, 15.1, 8.4, 0],
		[7.4, 15.3, 9.2, 6], [-8.5, 20.1, 8.2, 2], [5.0, 6.8, 9.7, 3], [26.3, -13.1, 11.4, 7]];
	for (const [x, z, h, color] of frameTrees) tree(x, z, h, treeColors[color], color % 3, 0.91, true);
	for (let j = -35; j <= 10; j++) {
		for (let i = -23; i <= 23; i++) {
			const x = i * 4.27 + (random() - 0.5) * 3.30, z = j * 4.27 + (random() - 0.5) * 3.30;
			const near = Math.abs(x) < 35 && z > -78;
			if (random() > (near ? 0.95 : 0.69) || (Math.abs(x) > 36 && Math.abs(z) > 120 && random() < 0.47)) continue;
			const mainPath = trailDistanceSq(x, z, MAIN_TRAIL), eastPath = trailDistanceSq(x, z, EAST_TRAIL);
			if (mainPath < 6.5 || eastPath < 4.75 || Math.abs(z - ROW_Z) < 2.35 || ground(x, z) < POOL.level + 0.50) continue;
			if (clearings.some(([ax, az, r]) => sq(x - ax) + sq(z - az) < r * r)
				|| frameTrees.some(([ax, az]) => sq(x - ax) + sq(z - az) < 6.9)) continue;
			const gold = random() < (x < -3 ? 0.25 : 0.19);
			const color = gold ? 5 + Math.floor(random() * 3) : Math.floor(random() * 5);
			const h = (4.1 + Math.pow(random(), 0.82) * 7.5) * (gold ? 0.82 : 1);
			tree(x, z, h, treeColors[color], Math.floor(random() * 3), 0.74 + 0.44 * random(), near && Math.min(mainPath, eastPath) < 44);
		}
	}
	for (const { entries, variant, shadow } of forest.values()) batch('Сосны и лиственницы', pine[variant], treeMat, entries, shadow);

	const grasses = [], stones = [];
	const meadow = [0xa1844a, 0x8c8549, 0xc29853, 0x737243, 0x657657, 0x9a6b3f, 0xc49b58];
	for (let i = 0; i < 1700; i++) {
		const x = -32 + random() * 66, z = 34 - random() * 111;
		const path = Math.min(trailDistanceSq(x, z, MAIN_TRAIL), trailDistanceSq(x, z, EAST_TRAIL));
		const y = ground(x, z);
		if (y < POOL.level + 0.03 || (path < 1.3 && random() > 0.045)
			|| (Math.abs(z - ROW_Z) < 2.7 && path < 7) || sq(x - gateX) + sq(z - SCRAPE_Z) < sq(SCRAPE_RADIUS)) continue;
		const sparse = path < 2.7;
		const s = (sparse ? 0.15 : 0.27) + random() * (sparse ? 0.19 : 0.65);
		const yaw = random() * Math.PI * 2;
		grasses.push([x, y - 0.03, z, s * 1.75, s, s * 1.75, yaw, meadow[i % meadow.length]]);
		if (i % 7 === 0 && path > 2.5) {
			const r = 0.14 + random() * 0.5;
			stones.push([x, y + r * 0.14, z, r * 1.4, r * 0.74, r, yaw, strata[i % strata.length]]);
		}
	}
	for (const [x, z, s] of [[-3.5, 15.7, 1.26], [3.7, 23, 0.94], [-8.4, 8.7, 1.19], [-2.5, -5, 1.03],
		[12.4, -5.7, 1.55], [22.9, -23.1, 1.52], [-1.5, -27.8, 0.99], [10.5, -50.2, 1.6], [3.1, -60.7, 1.28]]) {
		const y = ground(x, z);
		stones.push([x, y + s * 0.22, z, s * 1.15, s * 0.83, s, random() * 6.28, strata[1]]);
		solid(x, y + s * 0.21, z, s * 1.20, s * 1.25, s * 1.08);
	}
	batch('Осока и осенние травы', own(grassGeometry()), material(0xffffff, { side: THREE.DoubleSide }), grasses, false);
	batch('Камни и осыпь', rockGeo, material(0xffffff), stones, true);

	let gateOpen = false, progress = 0, time = 0;
	function raiseJam(t) {
		const lift = smooth(0, 1, t) * 2.20;
		jam.position.y = DECK_Y + lift;
		gateBody.position.y = jam.position.y + 0.98;
		for (const rope of ropes) {
			const bottom = DECK_Y + 1.80 + lift;
			rope.scale.y = DECK_Y + 4.46 - bottom;
			rope.position.y = bottom + rope.scale.y * 0.5;
		}
	}
	function setGate(open, immediate) {
		if (gateOpen !== open) {
			gateOpen = open;
			if (open) world.editHeight(gateX, SCRAPE_Z, SCRAPE_RADIUS, SILT, 'lower');
			else world.clearEdits();
		}
		if (immediate) {
			progress = open ? 1 : 0;
			raiseJam(progress);
			gateBody.prevPosition.copy(gateBody.position);
		}
	}
	raiseJam(0);
	consolidateDetails(new Set(ropes));
	// Establish the banks and causeway before the first frame; wider rings stream around the camera.
	for (const z of [-1, 0, 1]) {
		for (const x of [-1, 0]) world.streamer.markDirty(x, z);
	}
	world.streamer.rebuildEdited();
	world.setFocus(camera);
	return {
		world, ground, targets,
		get gateGround() { return ground(gateX, SCRAPE_Z); },
		clearGate() { setGate(true, false); },
		restoreGate(open) { setGate(open, true); },
		update(dt) {
			if (gateOpen && progress < 1) {
				progress = Math.min(1, progress + dt / 2.05);
				raiseJam(progress);
			}
			time += dt;
			beaconMat.emissiveIntensity = 0.56 + 2.7 * Math.pow(0.5 + 0.5 * Math.cos(time * 3.45), 7);
		},
		dispose() {
			if (post) {
				const i = post.prepassExclude.indexOf(world.water);
				if (i !== -1) post.prepassExclude.splice(i, 1);
			}
			for (const body of bodies) physics.removeBody(body);
			for (const object of batches) object.dispose();
			world.dispose();
			for (const resource of resources) resource.dispose();
		}
	};
}
