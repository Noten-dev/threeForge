import * as T from 'three';
import * as TF from '../../src/threeForge.js';
import { createEnvironment } from './environment.js';
import { createFleet, createFire } from './fleet.js';
import { createBackground } from './background.js';

export const systems = {
	simulation:'Симуляция', background:'Worker', ships:'Корабли', rocks:'Астероиды',
	particles:'Частицы', effects:'Эффекты', stations:'Станции', planets:'Светила',
	orbits:'Орбиты', sky:'Фон', culling:'Отсечение', lod:'LOD', post:'Постэффекты'
};

export function createView(renderer,rig,sim,counts,flags) {
	const scene = new T.Scene();
	const query = new URLSearchParams(location.search);
	const space = query.has('regions') ? {
		scene,origin:new TF.FloatingOrigin({cellSize:128}),base:new T.Vector3(1e12,0,-1e12),
		focus:new T.Vector3(),shifts:0
	} : null;
	// Координаты боя и следов остаются относительно центра системы. Переносится вся группа.
	const system = space ? new T.Group() : scene;
	if (space) {
		scene.add(system);
		space.origin.update(space.base);
	}
	const env = createEnvironment(system);
	const light = new T.DirectionalLight(0xffe1c4,3.6);
	light.position.copy(env.star.position).setY(165);
	const fill = new T.DirectionalLight(0x92beff,.95);
	fill.position.set(10,30,50);
	scene.add(new T.HemisphereLight(0xbdd9ff,0x645174,.92),light,fill);
	const group = createFleet(system,sim.state.ships,counts.rocks,space,env.star.position);
	const fire = createFire(system,group.units,query.has('intense'));
	const pm = new TF.ParticleManager({scene,camera:rig.camera,quality:'high',atlasSize:64});
	const field = pm.createField({mode:query.has('quads') ? 'sprite' : 'points',capacity:counts.particles,seed:42,box:[270,240,340],fall:.26,
		size:[.042,.125],sway:[.38,.26],opacity:.28,color:0x9bdbff,additive:true}).setIntensity(1);
	const post = new TF.PostPipeline({renderer,scene,camera:rig.camera,ao:{enabled:false},fxaa:true,
		bloom:{enabled:true,intensity:.33,threshold:.94},grade:{vignette:.32}});
	const frustum = new T.Frustum(), clip = new T.Matrix4(), bounds = new T.Sphere();
	const bodies = [env.star,...env.planets,...env.moons,...group.stations.children];
	let submitted = {ships:0,rocks:0}, background, bodiesInFrame = 0;

	function sync() {
		if (flags.background) {
			background ??= createBackground(counts.background);
			background.advanceTo(sim.tick);
		} else if (background) {
			background.dispose();
			background = null;
		}
	}

	function draw(dt) {
		if (space) {
			const {origin,base,focus} = space;
			origin.toWorld(rig.target,focus);
			if (origin.update(focus)) {
				rig.target.sub(origin.delta);
				rig.goal.sub(origin.delta);
				origin.toLocal(base,system.position);
				rig.resize(rig.width,rig.height);
				space.shifts++;
			}
		}
		const camera = rig.camera;
		env.root.visible = flags.planets;
		env.orbits.visible = flags.orbits;
		env.sky.visible = flags.sky;
		env.update(sim.time,camera,rig.distance);
		submitted = group.update(sim.state,sim.time,camera,renderer.domElement.height,flags);
		post.camera = pm.camera = camera;
		post.enabled = flags.post;
		post.setDistortion();
		field.setBudget(flags.particles ? counts.particles : 0);
		pm.update(dt);
		fire.fx.root.visible = flags.effects;
		if (flags.effects) fire.update(sim,dt,rig,post);
		else fire.fx.clear();
		post.render();
		frustum.setFromProjectionMatrix(clip.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
		bodiesInFrame = 0;
		for (const mesh of bodies) {
			if (!mesh.parent.visible) continue;
			if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
			bounds.copy(mesh.geometry.boundingSphere).applyMatrix4(mesh.matrixWorld);
			if (frustum.intersectsSphere(bounds)) bodiesInFrame++;
		}
	}

	return {
		group,env,sync,draw,scene,shift:system.position,
		get workerLag() { return background?.pending ?? 0; },
		stats() {
			const {calls,triangles} = renderer.info.render;
			const inFrame = flags.culling ? submitted : group.visibleCounts(frustum);
			const visible = inFrame.ships+inFrame.rocks+bodiesInFrame;
			return {
				objects:counts.ships+group.rockCount+bodies.length,visible,inFrame,submitted,
				fire:fire.stats,regions:space && {loaded:group.regions.count,pending:group.regions.pending,
					rocks:group.rockCount,shifts:space.shifts,offset:space.origin.offset.toArray()},
				calls,triangles,points:renderer.info.render.points,particleMode:field.mode,particles:pm.getStats().gpu,effects:fire.fx.getStats(),
				...renderer.info.memory,heapBytes:performance.memory?.usedJSHeapSize ?? null,
				worker:background?.stats ?? {status:'off',count:0}
			};
		},
		dispose() {
			background?.dispose();
			env.dispose();
			group.dispose();
			fire.fx.dispose();
			pm.dispose();
			post.dispose();
			scene.clear();
		}
	};
}
