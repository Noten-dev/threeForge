import * as THREE from 'three';
import { createModel } from 'threeforge';

export const length = 108;
export const pathX = s => 2.45 * Math.sin(s * .111 - .32) + 1.15 * Math.sin(s * .061) + .38 * Math.sin(s * .24);

function randomSource(seed) {
	return () => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed / 4294967296;
	};
}

const smooth = THREE.MathUtils.smoothstep;
const trailWidth = s => .78 + .13 * Math.sin(s * .33) + .08 * Math.cos(s * .79);
const verge = (x, s) => smooth(Math.abs(x - pathX(s)) - trailWidth(s), -.27, .63);
const bed = s => .19 * Math.sin(s * .21) + .27 * Math.sin(s * .09 + .65) - .012 * s;

export function ground(x, s) {
	const d = x - pathX(s), edge = verge(x, s);
	const slopes = smooth(Math.abs(d), 2, 24);
	return bed(s) + edge * (.19 + .18 * Math.sin(x * 1.05 + s * .69) * Math.cos(s * .54) + .08 * Math.sin(x * 4.1 + s * 2.1))
		+ slopes * (3.4 + 2.2 * Math.sin(s * .068 + x * .17) + 1.1 * Math.cos(x * .23 - s * .13))
		+ smooth(s, 112, 149) * (4 + 2 * Math.cos(x * .14));
}

const noiseGLSL = /* glsl */`
float grainHash(vec2 p) {
	return fract(sin(dot(mod(p, 289.), vec2(127.1, 311.7))) * 43758.5453);
}
float grain(vec2 p) {
	vec2 i = floor(p), f = fract(p);
	f = f * f * (3. - 2. * f);
	return mix(mix(grainHash(i), grainHash(i+vec2(1,0)), f.x), mix(grainHash(i+vec2(0,1)), grainHash(i+vec2(1,1)), f.x), f.y);
}`;

function sky(scene) {
	const material = new THREE.ShaderMaterial({
		side: THREE.BackSide, depthWrite: false,
		uniforms: { horizon: { value: scene.fog.color }, zenith: { value: new THREE.Color(0x617f9f) }, cloud: { value: new THREE.Color(0xb9cbe0) } },
		vertexShader: /* glsl */`
			varying vec3 direction;
			void main() { direction = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
		fragmentShader: /* glsl */`
			uniform vec3 horizon, zenith, cloud;
			varying vec3 direction;
			${noiseGLSL}
			void main() {
				vec3 d = normalize(direction);
				vec2 p = d.xz / (max(d.y, 0.) + .42);
				float wisps = grain(p * 3.) * .62 + grain(p * 8.) * .26 + grain(p * 21.) * .12;
				vec3 base = mix(horizon, zenith, smoothstep(.01,.83,d.y));
				float pale = pow(max(dot(d, normalize(vec3(-.57,.58,-.59))),0.), 10.);
				gl_FragColor = vec4(mix(base, cloud, smoothstep(.015,.23,d.y) * (.66 * smoothstep(.2,.8,wisps) + .24 * pale)), 1.);
				#include <tonemapping_fragment>
				#include <colorspace_fragment>
			}`
	});
	const dome = new THREE.Mesh(new THREE.SphereGeometry(76, 32, 16), material);
	dome.renderOrder = -1;
	scene.add(dome);
	return dome;
}

function snowfield(scene) {
	const geo = new THREE.PlaneGeometry(120, 179, 110, 300);
	geo.rotateX(-Math.PI / 2);
	geo.translate(0, 0, -72);
	const p = geo.attributes.position, edges = new Float32Array(p.count);
	for (let i = 0; i < p.count; i++) {
		const u = p.getX(i), s = -p.getZ(i);
		const x = u * (.31 + .69 * Math.abs(u) / 60);
		p.setX(i, x);
		p.setY(i, ground(x, s));
		edges[i] = verge(x, s);
	}
	geo.setAttribute('verge', new THREE.BufferAttribute(edges, 1));
	geo.computeVertexNormals();
	const material = new THREE.MeshStandardMaterial({ color: 0xe7f1fc, roughness: .94 });
	material.onBeforeCompile = shader => {
		shader.vertexShader = 'attribute float verge; varying float vVerge; varying vec2 snowXZ;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
			#include <begin_vertex>
			snowXZ = position.xz;
			vVerge = verge;`);
		shader.fragmentShader = `varying float vVerge; varying vec2 snowXZ;\n${noiseGLSL}\n` + shader.fragmentShader.replace('#include <color_fragment>', `
			#include <color_fragment>
			float mottling = grain(snowXZ * 1.8) * .67 + grain(snowXZ * 5.2) * .33;
			float fine = grain(snowXZ * 37.);
			float dust = grain(snowXZ * 11.);
			vec3 crust = mix(vec3(.54,.65,.81), vec3(.91,.97,1.), mottling);
			vec3 litter = mix(vec3(.14,.16,.20), vec3(.89,.94,1.), smoothstep(.29,.64,mottling + dust * .19));
			diffuseColor.rgb *= mix(crust, litter, vVerge) * (.90 + .19 * fine);`);
	};
	const mesh = new THREE.Mesh(geo, material);
	mesh.receiveShadow = true;
	scene.add(mesh);
}

const up = new THREE.Vector3(0, 1, 0);
const aim = new THREE.Quaternion(), angles = new THREE.Euler();

function barkMaterial() {
	const bark = new THREE.MeshStandardMaterial({ color: 0x5c5a60, roughness: 1 });
	bark.onBeforeCompile = shader => {
		shader.vertexShader = 'varying vec3 barkPos;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
			#include <begin_vertex>
			barkPos = position;`);
		shader.fragmentShader = `varying vec3 barkPos;\n${noiseGLSL}\n` + shader.fragmentShader.replace('#include <color_fragment>', `
			#include <color_fragment>
			vec2 fibres = vec2((barkPos.x + .73 * barkPos.z) * 73., barkPos.y * 6.);
			float split = grain(fibres + vec2(grain(fibres * .23) * 4., 0.));
			float grainTint = mix(.52, 1.28, smoothstep(.22,.81,split));
			diffuseColor.rgb *= grainTint;`);
	};
	return bark;
}

// The forest grows from recipes: tapered wood and snow pieces are merged by
// createModel, then the resulting prototypes are instanced across the valley.
function winterTree(seed, kind, materials) {
	const shrub = kind === 'shrub', infill = kind === 'infill';
	const distant = infill || kind === 'distant', canopy = kind === 'canopy';
	const rng = randomSource(seed), parts = [], twigs = [];
	const dir = new THREE.Vector3();
	function rod(a, b, r0, r1, material, segments, detail) {
		if (detail && distant) return;
		dir.subVectors(b, a);
		const height = dir.length();
		angles.setFromQuaternion(aim.setFromUnitVectors(up, dir.multiplyScalar(1 / height)));
		(detail ? twigs : parts).push({ type: 'cylinder', material, geometry: { height, radiusTop: r1, radiusBottom: r0, segments },
			position: [(a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2], rotation: [angles.x, angles.y, angles.z] });
	}
	function coated(a, b, r0, r1, depth) {
		const detail = depth === 3 || (!shrub && depth === 2 && r0 < .018);
		rod(a, b, r0, r1, 'bark', depth ? (detail ? 3 : 6) : 10, detail);
		const slope = (b.y - a.y) / a.distanceTo(b);
		if (Math.abs(slope) > .89 && rng() < .72) return;
		// Offset snow toward the top of the limb, not around its full circumference.
		const lift = Math.sqrt(1 - slope * slope);
		const c = a.clone(), d = b.clone();
		c.y += r0 * lift * .67; d.y += r1 * lift * .67;
		c.x -= (b.x - a.x) * r0 * slope * .29; c.z -= (b.z - a.z) * r0 * slope * .29;
		d.x -= (b.x - a.x) * r1 * slope * .29; d.z -= (b.z - a.z) * r1 * slope * .29;
		rod(c, d, r0 * .89 + .006, r1 * .87 + .004, 'powder', detail ? 3 : 7, detail);
	}
	function limb(start, heading, length, radius, depth) {
		const bend = heading.clone().add(new THREE.Vector3((rng() - .5) * .75, (rng() - .45) * .59, (rng() - .5) * .75)).normalize();
		const elbow = start.clone().addScaledVector(heading, length * .53);
		const tip = elbow.clone().addScaledVector(bend, length * .47);
		const tipRadius = Math.max(.002, radius * (depth === 3 ? .18 : .31));
		let knot;
		if (!distant && depth <= 2) {
			knot = start.clone().lerp(elbow, .51);
			knot.x += length * .052 * Math.cos(depth + bend.z * 3);
			knot.y += length * .044;
			knot.z -= length * .047 * Math.sin(depth + bend.x * 4);
			coated(start, knot, radius, radius * .85, depth);
			coated(knot, elbow, radius * .87, radius * .65, depth);
		} else coated(start, elbow, radius, radius * .65, depth);
		coated(elbow, tip, radius * .67, tipRadius, depth);
		if (depth >= (distant ? 2 : 3)) return;
		const forks = infill ? 2 : depth === 1 ? 3 + Math.floor(rng() * 2) : 3;
		for (let i = 0; i < forks; i++) {
			const t = .25 + .72 * (i + rng() * .7) / forks;
			const joint = t >= .53 ? elbow.clone().lerp(tip, (t - .53) / .47)
				: !knot ? start.clone().lerp(elbow, t / .53)
				: t < .27 ? start.clone().lerp(knot, t / .27) : knot.clone().lerp(elbow, (t - .27) / .26);
			const phi = Math.atan2(bend.z, bend.x) + (i % 2 ? 1 : -1) * (.47 + rng() * 1.19);
			const lateral = new THREE.Vector3(Math.cos(phi), -.12 + rng() * 1.19, Math.sin(phi));
			limb(joint, lateral.addScaledVector(bend, .45).normalize(), length * (.30 + rng() * .31) * (1 - .34 * t), radius * (.26 + rng() * .18), depth + 1);
		}
	}
	if (shrub) {
		for (let i = 0; i < 10; i++) {
			const phi = i * 2.4 + rng(), spread = .66 + rng() * .96;
			limb(new THREE.Vector3((rng() - .5) * .4, -.16, (rng() - .5) * .4),
				new THREE.Vector3(Math.cos(phi) * spread, .38 + rng() * .83, Math.sin(phi) * spread).normalize(), .59 + rng() * 1.03, .012 + rng() * .024, 2);
		}
	} else {
		const height = 5.6 + rng() * 2.3;
		let joint = new THREE.Vector3(0, -.19, 0), radius = .14 + rng() * .085;
		for (let i = 0; i < 8; i++) {
			const t = (i + 1) / 8;
			const next = new THREE.Vector3(joint.x + (rng() - .47) * .43, height * t, joint.z + (rng() - .5) * .37);
			const newRadius = radius * (i === 7 ? .23 : .76);
			coated(joint, next, radius, newRadius, 0);
			if (canopy) {
				// Local +X faces the trail. Keep the low bough above walking height.
				for (const y of [2.42, 3.58]) {
					if (y < joint.y || y >= next.y) continue;
					const fork = joint.clone().lerp(next, (y - joint.y) / (next.y - joint.y));
					const heading = new THREE.Vector3(1, .17 + rng() * .24, (rng() - .5) * 1.2).normalize();
					limb(fork, heading, 2.64 + rng() * .85, radius * .62 + .034, 1);
				}
			}
			const limbs = infill ? (i === 3 || i === 5 ? 2 : 1)
				: !distant && (i === 3 || i === 5) ? 3 : i < 6 ? 2 : 1;
			if (i >= 1) for (let j = 0; j < limbs; j++) {
				const phi = i * 2.38 + j * (limbs === 3 ? 2.1 : 2.9) + rng() * 1.15;
				limb(joint.clone().lerp(next, .22 + rng() * .56),
					new THREE.Vector3(Math.cos(phi), .13 + rng() * .75, Math.sin(phi)).normalize(),
					(1.48 + rng() * 1.45) * (1.32 - t), newRadius * .53 + .009, 1);
			}
			joint = next;
			radius = newRadius;
		}
	}
	return [parts, twigs].filter(rows => rows.length).map(rows => createModel({ merge: true, materials, parts: rows }));
}
function populate(scene, rng) {
	const n = 7, shrubs = 4;
	const canopyStart = n + shrubs;
	const infillStart = canopyStart + 3;
	const placements = Array.from({ length: infillStart + 3 }, () => new Map());
	const materials = { bark: barkMaterial(), powder: new THREE.MeshStandardMaterial({ color: 0xedf6ff, roughness: .91 }) };
	const scratch = new THREE.Object3D();
	const closeDetail = [];
	const tint = new THREE.Color();
	function plant(index, x, s, scale, angle, height = 1, shade = .74 + rng() * .25) {
		const band = Math.floor(s / 14) * 2 + Number(x >= pathX(s));
		let rows = placements[index].get(band);
		if (!rows) placements[index].set(band, rows = []);
		rows.push([x, s, scale, angle, shade, height]);
	}
	// Close stems frame the first bend; the rest of the valley is seeded.
	plant(canopyStart, pathX(2.2) - 2.13, 2.2, 1.17, .08);
	plant(canopyStart + 1, pathX(5.1) + 2.24, 5.1, 1.18, Math.PI - .24);
	plant(canopyStart + 2, pathX(9.7) - 2.25, 9.7, 1.12, .29);
	for (let i = 0; i < 310; i++) {
		const s = -5 + rng() * 147;
		const near = i < 120;
		const offset = (near ? 2.5 + rng() ** 1.85 * 10 : 9 + rng() * 39) * (i % 2 ? 1 : -1);
		plant(near ? i % 5 : 5 + i % 2, pathX(s) + offset, s, .57 + rng() * .91, rng() * Math.PI * 2);
	}
	for (let i = 0; i < 375; i++) {
		const s = -2 + rng() * 133;
		const offset = (1.67 + rng() ** 2.3 * 20) * (i % 2 ? 1 : -1);
		plant(n + i % shrubs, pathX(s) + offset, s, .52 + rng() * .88, rng() * Math.PI * 2);
	}
	for (let i = 0; i < 118; i++) {
		const s = i * .92 + rng() * 1.8;
		const offset = (1.87 + rng() * 1.64) * (i % 2 ? 1 : -1);
		plant(n + i % shrubs, pathX(s) + offset, s, .61 + rng() * .86, rng() * Math.PI * 2);
	}
	// Fill the gaps behind the undergrowth with saplings and a second row.
	// Most added stems reuse the distant crowns; keep the fine tips by the path.
	for (let i = 0; i < 280; i++) {
		const s = -3 + rng() * 136;
		const near = i < 56;
		const offset = (near ? 3.65 + rng() * 4.9 : 6.7 + rng() ** 1.7 * 22) * (i % 2 ? 1 : -1);
		const index = near ? i % 5 : 5 + (i >> 1) % 2;
		plant(index, pathX(s) + offset, s, .56 + rng() * .68, rng() * Math.PI * 2);
	}
	// Stagger the low canopy and tall thicket on alternating sides of the trail.
	for (let i = 0, s = 11; s < length + 8; i++, s += 1.25 + rng() * 2.4) {
		const side = i % 2 ? -1 : 1;
		const shoulder = 2.05 + rng() * .9;
		const angle = (side === 1 ? Math.PI : 0) + (rng() - .5) * .8;
		plant(canopyStart + i % 3, pathX(s) + side * shoulder, s, 1.03 + rng() * .22, angle);
	}
	for (let i = 0, s = -.8; s < length + 7; i++, s += .40 + rng() * .58) {
		const side = i % 2 ? 1 : -1;
		const shoulder = 1.54 + rng() * .87;
		plant(n + i % shrubs, pathX(s) + side * shoulder, s,
			.68 + rng() * .26, rng() * Math.PI * 2, 1.55 + rng() * .75);
	}
	// A staggered grid avoids random clearings and keeps the banks wooded at every bend.
	// Short saplings fill the view at eye level; taller crowns stack up behind them.
	const fill = randomSource(48619);
	for (const side of [-1, 1]) {
		for (let row = 0; row < 8; row++) {
			const sapling = row < 2;
			const stride = sapling ? 1.65 : 2.3 + row * .16;
			for (let cell = -3; cell * stride < length + 28; cell++) {
				const s = (cell + (row % 2) * .5 + (fill() - .5) * .88) * stride;
				const offset = sapling ? 3.25 + row * 1.7 + fill() * 1.4 : 7 + (row - 2) * 5 + fill() * 4.7;
				const index = infillStart + Math.floor(fill() * 3);
				const scale = sapling ? .43 + fill() * .29 : .78 + fill() * .58;
				plant(index, pathX(s) + side * offset, s, scale, fill() * Math.PI * 2,
					.87 + fill() * .39, .67 + fill() * .30);
			}
		}
	}
	for (let i = 0; i < placements.length; i++) {
		const kind = i >= infillStart ? 'infill' : i >= canopyStart ? 'canopy' : i >= n ? 'shrub' : i >= 5 ? 'distant' : 'tree';
		const models = winterTree(8179 + i * 3119, kind, materials);
		for (const [band, rows] of placements[i]) {
			for (let lod = 0; lod < models.length; lod++) for (const part of models[lod].children) {
				const mesh = new THREE.InstancedMesh(part.geometry, part.material, rows.length);
				mesh.receiveShadow = lod === 0 && kind !== 'shrub';
				mesh.castShadow = mesh.receiveShadow && kind !== 'infill';
				for (let j = 0; j < rows.length; j++) {
					const [x, s, scale, angle, shade, height] = rows[j];
					scratch.position.set(x, ground(x, s), -s);
					scratch.rotation.set(0, angle, 0);
					scratch.scale.set(scale, scale * height * (1.15 - .23 * shade), scale);
					scratch.updateMatrix();
					mesh.setMatrixAt(j, scratch.matrix);
					mesh.setColorAt(j, tint.setRGB(shade * .95, shade * .98, shade));
				}
				scene.add(mesh);
				if (lod !== 0) closeDetail.push({ mesh, center: (Math.floor(band / 2) + .5) * 14 });
			}
		}
	}
	// Fine twigs are only worth drawing in the foreground; trunks and branch
	// silhouettes stay visible (and cast the same baked shadows) along the route.
	return s => {
		for (const { mesh, center } of closeDetail) mesh.visible = Math.abs(center - s) < 27;
	};
}

function forestFloor(scene, rng) {
	const rock = new THREE.IcosahedronGeometry(1, 0);
	const body = new THREE.InstancedMesh(rock, new THREE.MeshStandardMaterial({ color: 0x465269, roughness: 1, flatShading: true }), 1550);
	const dust = new THREE.InstancedMesh(rock, new THREE.MeshStandardMaterial({ color: 0xd3e1f3, roughness: 1, flatShading: true }), body.count);
	const obj = new THREE.Object3D(), tint = new THREE.Color();
	for (let i = 0; i < body.count; i++) {
		const s = -3 + rng() * 127, d = (i % 2 ? -1 : 1) * (i < 165 ? rng() * 1.05 : 1.02 + rng() ** 2.8 * 12);
		const x = pathX(s) + d;
		const size = .016 + (i < 165 ? .057 : .22) * rng() ** 2.8;
		const y = ground(x, s);
		obj.position.set(x, y + size * .03, -s);
		obj.rotation.set(rng() * .42, rng() * Math.PI, rng() * .42);
		obj.scale.set(size * (1 + rng() * .5), size * (.30 + rng() * .34), size);
		obj.updateMatrix();
		body.setMatrixAt(i, obj.matrix);
		const shade = .42 + rng() * .57;
		body.setColorAt(i, tint.setRGB(shade, shade, shade));
		obj.position.y += size * (i < 165 ? -.6 : .29);
		obj.scale.multiplyScalar(.94);
		obj.scale.y *= .68;
		obj.updateMatrix();
		dust.setMatrixAt(i, obj.matrix);
	}
	body.receiveShadow = dust.receiveShadow = true;
	scene.add(body, dust);

	// Small, flat flecks of snow / litter make the trail read at walking height.
	const pebbles = [], grasses = [];
	for (let i = 0; i < 3700; i++) {
		const s = -3 + rng() * 122;
		const side = rng() < .5 ? -1 : 1;
		const x = pathX(s) + (1 + rng() ** 2 * 7) * side;
		const yaw = rng() * Math.PI * 2, dx = Math.cos(yaw), dz = Math.sin(yaw);
		const w = .012 + rng() * .045, h = .07 + rng() ** 2 * .37;
		const y = ground(x, s);
		pebbles.push(x - dx * w, ground(x - dx * w, s + dz * w) + .012, -s - dz * w,
			x + dx * w, ground(x + dx * w, s - dz * w) + .014, -s + dz * w,
			x + dz * w, ground(x + dz * w, s + dx * w) + .014, -s - dx * w);
		if (i % 2 === 0) {
			grasses.push(x, y - .025, -s, x + dx * w * .17, y - .025, -s + dz * w * .17, x + dx * h * .42, y + h, -s + dz * h * .42);
			grasses.push(x, y - .025, -s, x - dz * w * .16, y, -s + dx * w * .16, x - dz * h * .48, y + h * .69, -s + dx * h * .48);
		}
	}
	for (const [positions, color] of [[pebbles, 0x75849a], [grasses, 0x626678]]) {
		const geometry = new THREE.BufferGeometry();
		geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
		geometry.computeVertexNormals();
		const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: 1, side: THREE.DoubleSide }));
		mesh.receiveShadow = true;
		scene.add(mesh);
	}
}

function flurries(scene, rng) {
	const count = 680, span = 29, depth = 47;
	const coords = new Float32Array(count * 3), seeds = new Float32Array(count * 4);
	for (let i = 0; i < seeds.length; i++) seeds[i] = rng();
	const geometry = new THREE.BufferGeometry();
	const position = new THREE.BufferAttribute(coords, 3).setUsage(THREE.DynamicDrawUsage);
	geometry.setAttribute('position', position);
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = 32;
	const ctx = canvas.getContext('2d');
	const gradient = ctx.createRadialGradient(16, 16, 1, 16, 16, 15);
	gradient.addColorStop(0, '#fff');
	gradient.addColorStop(.33, '#ffffffae');
	gradient.addColorStop(1, '#ffffff00');
	ctx.fillStyle = gradient;
	ctx.fillRect(0, 0, 32, 32);
	const flakes = new THREE.Points(geometry, new THREE.PointsMaterial({ color: 0xe8f5ff, map: new THREE.CanvasTexture(canvas),
		size: .073, opacity: .63, transparent: true, depthWrite: false }));
	flakes.frustumCulled = false;
	scene.add(flakes);
	const wrap = (value, period) => value - Math.floor(value / period) * period;
	return (camera, time) => {
		for (let i = 0, j = 0; i < count; i++, j += 4) {
			const x = wrap(seeds[j] * span + time * .24 - camera.x, span) + camera.x - span / 2;
			const z = wrap(seeds[j + 1] * depth - camera.z, depth) + camera.z - depth + 4;
			const y = wrap(seeds[j + 2] * 11 - time * (.35 + seeds[j + 3] * .46), 11);
			position.setXYZ(i, x + .21 * Math.sin(time + i), y + bed(-z) - .18, z + .18 * Math.cos(time + i));
		}
		position.needsUpdate = true;
	};
}

export function createWinterScene() {
	const scene = new THREE.Scene();
	const rng = randomSource(12607);
	scene.fog = new THREE.FogExp2(0x91afd0, .032);
	scene.background = scene.fog.color;
	scene.add(new THREE.HemisphereLight(0xe0edff, 0x869ab7, 1.44));
	const sun = new THREE.DirectionalLight(0xe7efff, 1.65);
	sun.position.set(-31, 45, -19);
	sun.target.position.set(1, 0, -49);
	sun.castShadow = true;
	sun.shadow.mapSize.set(2048, 2048);
	Object.assign(sun.shadow.camera, { left: -62, right: 62, top: 57, bottom: -57, near: 1, far: 135 });
	sun.shadow.normalBias = .045;
	sun.shadow.bias = -.00016;
	sun.shadow.radius = 3;
	scene.add(sun, sun.target);
	const dome = sky(scene);
	snowfield(scene);
	const detail = populate(scene, rng);
	forestFloor(scene, rng);
	const flakes = flurries(scene, rng);
	return { scene, update(camera, time) { detail(-camera.position.z); dome.position.copy(camera.position); flakes(camera.position, time); } };
}
