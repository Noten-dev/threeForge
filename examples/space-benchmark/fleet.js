import * as T from 'three';
import * as TF from '../../src/threeForge.js';

const teal = 0x31dcff, amber = 0xff6131;
const hull = 0xc3d3de, dark = 0x2b405b, steel = 0x657d94;
const scales = [.78,1.14,1.98];

function model() {
	const parts = [];
	function add(geometry,color,x,y,z,rx=0,ry=0,rz=0) {
		const matrix = new T.Matrix4().makeRotationFromEuler(new T.Euler(rx,ry,rz)).setPosition(x,y,z);
		parts.push({geometry,color,matrix});
	}
	function plate(color,x,y,z,length,height,width,taper=1,yaw=0) {
		const g = new T.BoxGeometry(length,height,width);
		const p = g.attributes.position;
		for (let i=0;i<p.count;i++) if (p.getX(i)>0) {
			p.setZ(i,p.getZ(i)*taper);
			p.setY(i,p.getY(i)*(.65+.35*taper));
		}
		g.computeVertexNormals();
		add(g,color,x,y,z,0,yaw);
	}
	function finish() {
		const [geometry] = TF.StaticBatcher.mergeGeometries(parts,{useUint32:true});
		for (const {geometry} of parts) geometry.dispose();
		return geometry;
	}
	return {add,plate,finish};
}

function craft(type,side,simple) {
	const {plate,finish} = model();
	const accent = side > 0 ? teal : amber;
	const lamp = new T.Color(accent).multiplyScalar(5);
	const armor = side > 0 ? hull : 0xe7b197;
	const wing = type === 1 ? 1.22 : type === 2 ? .72 : .96;
	plate(dark,-.13,0,0,3.8,.52,.86,.37);
	plate(armor,.43,.13,0,3.56,.54,.93,.12);
	plate(lamp,.11,.44,0,1.36,.12,.43,.38);
	for (const sign of [-1,1]) {
		const z = n => sign*n;
		plate(armor,-.78,0,z(wing),type === 2 ? 2.85 : 2.28,.19,.92,.35,z(.62*wing));
		plate(accent,-.75,.11,z(wing+.11),1.96,.07,.29,.45,z(.62*wing));
		plate(dark,-1.23,.055,z(.57),1.51,.61,.41,.8);
		plate(lamp,-1.99,.05,z(.57),.22,.44,.34);
		if (simple) continue;
		plate(steel,-1.24,.39,z(.56),1.36,.16,.37,.38);
		plate(accent,-1.53,.61,z(.52),.61,.46,.115,.14);
		plate(armor,-.38,.22,z(.5),1.39,.24,.31,.25);
		plate(steel,.53,-.01,z(.41),1.54,.22,.21,.64);
		plate(dark,1.39,.01,z(.4),1.33,.12,.12,.71);
		plate(lamp,1.99,.01,z(.4),.16,.11,.12);
		plate(steel,-1.53,.025,z(wing*1.6),1.07,.26,.23,.55);
		plate(lamp,-1.84,.17,z(wing*1.6),.21,.06,.12);
		if (type === 2) {
			plate(hull,.14,.12,z(1.13),3.29,.41,.45,.39);
			for (let i=0;i<8;i++) plate(lamp,-1.31+i*.29,.35,z(1.09),.14,.043,.09);
			for (let i=0;i<4;i++) plate(steel,-1.6+i*.31,.53,z(.56),.23,.18,.27);
		}
	}
	if (!simple) {
		plate(steel,-.91,.37,0,1.43,.34,.62,.75);
		plate(armor,-.8,.55,0,.85,.18,.52,.7);
		plate(dark,-.21,.45,0,.32,.13,.48,.56);
		plate(accent,1.28,.38,0,1.45,.07,.23,.06);
	}
	return finish();
}

function station(variant) {
	const {plate,add,finish} = model();
	const lit = new T.Color(variant===1 ? 0xffb64a : 0x64edff).multiplyScalar(4);
	const tube = (r,w,y,color) => add(new T.TorusGeometry(r,w,8,72),color,0,y,0,Math.PI/2);
	for (const sign of [-1,1]) {
		tube(4.3,.19,sign*.31,steel);
		tube(4.3,.052,sign*.53,lit);
		tube(2.9,.13,sign*.2,hull);
		tube(1.51,.27,sign*1.01,hull);
		tube(1.39,.066,sign*1.36,lit);
	}
	const sections = variant === 1 ? 6 : 8;
	for (let i=0;i<sections;i++) {
		const a = i*Math.PI*2/sections;
		const radial = (r,y,l,h,w,c) => plate(c,r*Math.cos(a),y,-r*Math.sin(a),l,h,w,1,a);
		radial(2.76,0,3.12,.52,.48,dark);
		radial(2.69,.29,3.04,.16,.24,lit);
		radial(4.28,.09,1.09,1.35,1.63,hull);
		radial(4.28,.79,.92,.09,1.29,steel);
		radial(4.28,.85,.21,.06,1.26,lit);
		radial(5.32,0,1.19,.25,.24,hull);
		for (let j=0;j<4;j++) radial(5.63+j*.49,0,.44,.14,1.53,0x214578);
		radial(7.43,0,.09,.19,1.64,lit);
	}
	add(new T.CylinderGeometry(.82,1.44,4.5,12),steel,0,0,0);
	add(new T.CylinderGeometry(.6,1.01,.71,12),hull,0,2.38,0);
	add(new T.CylinderGeometry(.06,.27,2.28,8),dark,0,3.86,0);
	add(new T.OctahedronGeometry(.28),lit,0,5,0);
	return finish();
}

export function createFleet(scene,ships,count,space,star) {
	const fleet = new T.Group(), rocks = new T.Group(), stations = new T.Group();
	scene.add(fleet,rocks,stations);
	const material = new T.MeshStandardMaterial({vertexColors:true,metalness:.27,roughness:.48});
	const stone = new T.MeshStandardMaterial({vertexColors:true,flatShading:true,roughness:.97});
	const batches = [], owned = new Set([material,stone]);
	for (const side of [1,-1]) for (let type=0;type<3;type++) {
		const levels = [false,true].map(simple=>{
			const geometry = craft(type,side,simple);
			owned.add(geometry);
			return {geometry,material,minPixels:simple ? 0 : 28};
		});
		batches.push(new TF.InstancedLOD({parent:fleet,levels,pageSize:128}));
	}
	const matrix = new T.Matrix4();
	const units = ships.map(s => {
		const batch = batches[(s.side===1 ? 0 : 3)+s.type];
		const handle = batch.add(matrix);
		handle.id = s.id;
		return {handle,batch,position:new T.Vector3(),scale:scales[s.type]};
	});
	const belt = new TF.InstancedLOD({parent:rocks,pageSize:2048,levels:[2,0].map(detail=>{
		const geometry = TF.createRockGeometry({detail,radius:1,seed:42,color:0x958476});
		geometry.computeVertexNormals();
		owned.add(geometry);
		return {geometry,material:stone,minPixels:detail ? 14 : 0};
	})});
	const random = TF.createPRNG(42);
	const scale = new T.Vector3();
	function addRock(random,x,y,z,a) {
		const size = .18+Math.pow(random(),3)*1.62;
		matrix.makeRotationFromEuler(new T.Euler(random()*6,a,random()*6));
		matrix.scale(scale.set(size,size*(.58+random()*.52),size*(.6+random()*.94))).setPosition(x,y,z);
		return belt.add(matrix);
	}
	let regions = null;
	if (space) {
		// В отличие от флота, координаты этих матриц глобальны до самого update.
		space.scene.add(rocks);
		const size = 128;
		regions = new TF.RegionStreamer({size,radius:2,budget:5,
			load(x,z) {
				const rng = TF.createPRNG(42 ^ Math.imul(x,73856093) ^ Math.imul(z,19349663));
				return Array.from({length:count/25},()=>addRock(rng,
					(x+rng())*size,rng()*30-15,(z+rng())*size,rng()*Math.PI*2));
			},
			unload(handles) { for (const handle of handles) belt.remove(handle); }
		});
	} else for (let i=0;i<count;i++) {
		// Два пояса по разные стороны орбиты Нереи.
		const a = random()*Math.PI*2, r = i%4 ? 432+random()*102 : 270+random()*43;
		const x = star.x+r*Math.cos(a), y = random()*30-15, z = star.z+r*Math.sin(a);
		addRock(random,x,y,z,a);
	}
	for (const [i,[x,z]] of [[-53,-29],[46,37],[-20,-119]].entries()) {
		const geometry = station(i);
		owned.add(geometry);
		const mesh = new T.Mesh(geometry,material);
		mesh.position.set(x,0,z);
		mesh.rotation.z = .24*(i-1);
		stations.add(mesh);
	}
	return {
		fleet,rocks,stations,units,regions,
		get rockCount() { return belt.count; },
		update(state,time,camera,height,flags) {
			if (regions) regions.update(space.focus);
			fleet.visible = flags.ships;
			rocks.visible = flags.rocks;
			stations.visible = flags.stations;
			for (const mesh of stations.children) mesh.rotation.y = time*.088;
			for (const s of state.ships) {
				const u = units[s.id];
				u.position.set(s.x,0,s.z);
				if (!fleet.visible) continue;
				matrix.makeRotationY(-s.angle).scale(scale.setScalar(u.scale)).setPosition(u.position);
				u.batch.setMatrix(u.handle,matrix);
			}
			let shipCount = 0;
			if (fleet.visible) for (const batch of batches) {
				batch.culling = flags.culling;
				batch.lod = flags.lod;
				shipCount += batch.update(camera,height);
			}
			belt.culling = flags.culling;
			belt.lod = flags.lod;
			return {ships:shipCount,rocks:rocks.visible ? belt.update(camera,height,space?.origin.offset) : 0};
		},
		// Только при запросе статистики с выключенным отсечением. Группы стенда без трансформаций.
		visibleCounts(frustum) {
			const sphere = new T.Sphere();
			function countIn(group) {
				let total = 0;
				for (const {batch} of group.levels) {
					batch.forEachInstance(matrix=>{
						sphere.copy(group.boundingSphere).applyMatrix4(matrix).applyMatrix4(group.parent.matrixWorld);
						if (frustum.intersectsSphere(sphere)) total++;
					});
				}
				return total;
			}
			return {
				ships:fleet.visible ? batches.reduce((n,b)=>n+countIn(b),0) : 0,
				rocks:rocks.visible ? countIn(belt) : 0
			};
		},
		identify(hit) {
			for (const batch of batches) {
				const handle = batch.getHandle(hit);
				if (handle) return handle.id;
			}
			return null;
		},
		dispose() {
			regions?.dispose();
			belt.dispose();
			for (const batch of batches) batch.dispose();
			for (const resource of owned) resource.dispose();
			rocks.removeFromParent();
			scene.remove(fleet,stations);
		}
	};
}

// Сценарий огня опирается на модельное время. Пропущенные кадры не копят выстрелы.
export function createFire(scene,units,intense=false) {
	const fx = new TF.EffectBatch({parent:scene,capacity:4096,seed:9});
	const a = new T.Vector3(), b = new T.Vector3(), blast = new T.Vector3();
	const phase = new Int32Array(units.length).fill(-1);
	let waveAt = -10, impacts = 0;
	const armed = id => intense || (id<120 && (id<=3 || id%4!==0));
	const emitters = units.filter((_,id)=>armed(id)).length;
	return {
		fx,
		get stats() { return {intense,emitters,impacts}; },
		update(sim,dt,rig,post) {
			const time = sim.time, ships = sim.state.ships;
			for (const s of ships) {
				const {position,scale} = units[s.id];
				const x = Math.cos(s.angle), z = Math.sin(s.angle);
				const color = s.side===1 ? teal : amber;
				const pulse = .9+.18*Math.sin(s.id+time*16);
				for (const sign of [-1,1]) {
					a.set(s.x-scale*(1.97*x+.57*z*sign),.04,s.z-scale*(1.97*z-.57*x*sign));
					b.set(a.x-scale*x*2.7*pulse,.04,a.z-scale*z*2.7*pulse);
					fx.glow(a,{size:scale*1.48*pulse,intensity:1.75,color})
						.trail(b,a,{size:scale*.42,intensity:2,color,life:0});
				}
				const cycle = time*.36+s.id*.618034+.22, t = cycle%1;
				if (!armed(s.id)) continue;
				const dest = (s.id+1+2*(Math.floor(cycle)+Math.floor(s.id/4)))%ships.length;
				const end = units[dest].position;
				if (t<.29) {
					const k = t/.29;
					if (s.id%3===0 && t>.173) {
						fx.beam(position,end,{size:.29,intensity:1.8,color,life:0});
					} else if (s.id%3!==0) {
						a.lerpVectors(position,end,k);
						b.lerpVectors(position,end,Math.max(0,k-(s.id%3===1 ? .07 : .24)));
						if (s.id%3===2) {
							a.y = 7*Math.sin(Math.PI*k);
							b.y = 7*Math.sin(Math.PI*Math.max(0,k-.24));
							fx.trail(b,a,{color:0xff9b54,size:.26,life:0});
						} else fx.beam(b,a,{color,size:.36,life:0});
						fx.glow(a,{size:1.2,color,intensity:2.6});
					}
				} else if (phase[s.id]!==Math.floor(cycle) && t<.61) {
					impacts++;
					phase[s.id] = Math.floor(cycle);
					if (s.id%6===0) {
						fx.explosion(end,{size:5.7,count:15});
						blast.copy(end);
						waveAt = time;
					} else {
						fx.impact(end,{size:2.1});
						if (s.id%3===1) fx.shield(end,{size:3.1*units[dest].scale,color:s.side===1 ? amber : teal});
					}
				}
			}
			fx.update(dt);
			const age = (time-waveAt)/.7;
			if (age>=0 && age<1 && post.enabled) {
				rig.project(a.copy(blast).add(scene.position),a);
				if (a.z>-1 && a.z<1) post.setDistortion(a.x/rig.width,1-a.y/rig.height,.078*age,.003*(1-age));
			}
		}
	};
}
