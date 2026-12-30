import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { EffectBatch, createStarfield, createAtmosphereMaterial } from '../../threeForge.js';

test('Эффекты держат общий предел, обновляют префиксы и освобождают ресурсы', () => {
	const scene = new T.Scene(), p = new T.Vector3(), q = new T.Vector3(1,2,3);
	const fx = new EffectBatch({parent:scene,capacity:16});
	let disposed = 0;
	for (const mesh of fx.root.children) {
		mesh.geometry.addEventListener('dispose',()=>disposed++);
		mesh.material.addEventListener('dispose',()=>disposed++);
	}
	fx.beam(p,q).shield(p).trail(p,q).glow(q).impact(q).explosion(p,{ count:100 }).update(1);
	assert.equal(fx.getStats().visible,16);
	assert.ok(fx.getStats().dropped>0);
	assert.ok(fx.root.children.every(mesh=>mesh.visible));
	fx.update(3);
	assert.equal(fx.getStats().active,0);
	for (let i=0;i<10000;i++) fx.shockwave(q).debris(p).update(.05);
	assert.equal(fx.getStats().created,16);
	fx.clear();
	assert.equal(fx.getStats().visible,0);
	fx.dispose();
	fx.dispose();
	assert.equal(disposed,6);
	assert.equal(scene.children.length,0);
});

test('Звёзды зависят от seed, фон и атмосферу можно удалить независимо', () => {
	const a = createStarfield({count:50,seed:1,nebula:0});
	const b = createStarfield({count:50,seed:1,nebula:0});
	assert.deepEqual(a.children[1].geometry.attributes.position.array,b.children[1].geometry.attributes.position.array);
	const atmosphere = createAtmosphereMaterial({intensity:3});
	assert.equal(atmosphere.uniforms.uIntensity.value,3);
	a.dispose(); b.dispose(); atmosphere.dispose();
	assert.equal(a.children.length,0);
});

test('Звёздное небо • задаём абсолютный ракурс, без времени сохраняется статичный режим', () => {
	const sky = createStarfield({count:50,nebula:0});
	const [clouds,stars] = sky.children;
	const view = mesh => {
		const {uSkyPan,uSkyZoom,uSkyTime} = mesh.material.uniforms;
		return [...uSkyPan.value.toArray(),uSkyZoom.value,uSkyTime.value];
	};
	const initial = view(stars);
	assert.deepEqual(initial,[0,0,1,-1]);
	const pan = new T.Vector2(.2,-.4);
	assert.equal(sky.setView(pan,1.3,0),sky);
	pan.set(0,0);
	assert.deepEqual(view(stars),[.2,-.4,1.3,0]);
	assert.deepEqual(view(clouds),view(stars));
	for (const args of [[pan,0],[pan,Infinity],[pan,1,NaN],[pan,1,-1],[{x:0}]]) {
		assert.throws(()=>sky.setView(...args),RangeError);
	}
	assert.deepEqual(view(stars),[.2,-.4,1.3,0]);
	sky.setView();
	assert.deepEqual(view(stars),initial);
	sky.dispose();
});

test('Точечное поле меняет предел без пересоздания атрибутов и сохраняет старый режим', async () => {
	const {ParticleManager} = await import('../../threeForge.js');
	const pm = new ParticleManager({quality:'high',atlasSize:32});
	const points = pm.createField({mode:'points',capacity:100000,seed:47}).setIntensity(1);
	const quads = pm.createField({capacity:100,seed:47}).setIntensity(1);
	assert.ok(points.mesh.isPoints && quads.mesh.isMesh);
	assert.equal(points.geometry.attributes.aSeed,points.geometry.attributes.position);
	assert.deepEqual(points.geometry.attributes.aSeed.array.slice(0,400),quads.geometry.attributes.aSeed.array);
	assert.equal(points.geometry.drawRange.count,100000);
	points.setBudget(20000);
	pm.update(.1);
	assert.equal(pm.getStats().gpu,20100);
	assert.equal(points.geometry.drawRange.count,20000);
	points.setBudget(0);
	assert.ok(!points.mesh.visible);
	points.setBudget(1000);
	assert.ok(points.mesh.visible);
	assert.equal(pm.getStats().gpu,1100);
	pm.dispose();
});
