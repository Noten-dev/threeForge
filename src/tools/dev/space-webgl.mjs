import assert from 'node:assert/strict';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inBrowser,openSpace} from './space-browser.mjs';
import {presets,turnTicks} from '../../../examples/space-benchmark/battle.js';
import {createBackgroundModel} from '../../../examples/space-benchmark/background-model.js';

const dir = await mkdtemp(join(tmpdir(),'threeforge-space-'));
console.log('Кадры',dir);
await inBrowser({width:960,height:540},async({page,url})=>{
	await openSpace(page,url);
	const shot = name=>page.screenshot({path:join(dir,name+'.png')});
	// Синхронно читаем тот кадр, который только что отправили на отрисовку.
	const sample = () => page.evaluate(()=>{
		const app = window.__space;
		app.render(0);
		const gl = app.renderer.getContext(), w=gl.drawingBufferWidth, h=gl.drawingBufferHeight;
		const pixels = new Uint8Array(w*h*4);
		gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
		let cool=0,hot=0,bright=0,black=0;
		for (let i=0;i<pixels.length;i+=4) {
			const r=pixels[i], g=pixels[i+1], b=pixels[i+2];
			if (b>128 && b>r*1.35) cool++;
			if (r>140 && r>b*1.35) hot++;
			if (Math.min(r,g,b)>185) bright++;
			if (Math.max(r,g,b)<5) black++;
		}
		return {cool,hot,bright,black,pixels:w*h,error:gl.getError()};
	});
	const color = await sample();
	assert.equal(color.error,0);
	assert.ok(color.hot>500 && color.cool>2000 && color.bright>300 && color.bright<color.pixels*.3,JSON.stringify(color));
	await shot('battle');
	const content = await page.evaluate(()=>{
		const {group,env} = __space.view;
		return [env.planets.length,env.moons.length,env.orbits.children.length,group.stations.children.length];
	});
	assert.deepEqual(content,[5,5,10,3]);
	const render = dt=>page.evaluate(dt=>window.__space.render(dt),dt);
	const stats = ()=>page.evaluate(()=>window.__space.stats());
	const all = await stats();
	assert.equal(all.submitted.ships,100);
	await page.evaluate(()=>{ __space.toggle('culling',false); __space.toggle('particles',false); });
	await render(0);
	const unculled = await stats();
	assert.equal(unculled.particles,0);
	assert.deepEqual(unculled.inFrame,all.inFrame);
	assert.equal(unculled.submitted.rocks,2000);
	assert.ok(unculled.calls<all.calls);
	await page.evaluate(()=>{ __space.toggle('culling',true); __space.toggle('particles',true); });
	await render(0);
	await page.click('#pause');
	await render(.5);
	assert.equal((await stats()).tick,0);
	await page.click('#plan');
	const screen = await page.evaluate(()=>__space.rig.project(__space.view.group.units[0].position));
	await page.mouse.click(screen.x,screen.y);
	assert.equal(await page.evaluate(()=>__space.selected),0);
	await page.mouse.click(480,270,{button:'right'});
	assert.equal(await page.evaluate(()=>__space.sim.pending),101);
	await render(0);
	assert.ok(await page.isVisible('#intent'));
	await page.click('#save');
	await page.waitForFunction(()=>document.querySelector('#notice').textContent==='Снимок сохранён');
	const snapshot = await page.evaluate(()=>{
		const ext = __space.renderer.getContext().getExtension('WEBGL_lose_context');
		const snapshot = __space.sim.snapshot();
		window.restoreContext = ()=>ext.restoreContext();
		ext.loseContext();
		return snapshot;
	});
	await page.waitForFunction(()=>__space.view===null);
	await page.evaluate(()=>window.restoreContext());
	await page.waitForFunction(()=>__space.view!==null);
	assert.deepEqual(await page.evaluate(()=>__space.sim.snapshot()),snapshot);
	const restored = await sample();
	assert.equal(restored.error,0);
	assert.ok(restored.hot>500 && restored.cool>2000);
	await page.click('#execute');
	await render(.25);
	assert.ok(await page.evaluate(()=>__space.sim.state.ships.every(s=>s.order.elapsed===15)));
	await page.click('#load');
	await page.waitForFunction(()=>document.querySelector('#notice').textContent==='Снимок восстановлен');
	assert.equal((await stats()).phase,'planning');
	await page.click('#execute');
	for (let n=0;n<3;n++) await render(1);
	assert.equal((await stats()).tick,turnTicks);
	assert.equal((await stats()).phase,'planning');
	assert.ok(await page.evaluate(()=>Math.hypot(__space.sim.state.ships[0].x,__space.sim.state.ships[0].z)<.001));
	await page.click('#plan');
	await page.click('#projection');
	await render(.1);
	assert.equal((await stats()).projection,'OrthographicCamera');
	await page.click('#focus');
	await render(1);
	assert.ok((await stats()).distance<26);
	await shot('follow-ortho');
	await page.mouse.move(480,270);
	await page.mouse.wheel(0,120);
	await page.waitForFunction(()=>__space.rig.goalDistance>26);
	await render(.5);
	assert.ok((await stats()).distance>26);
	await page.click('#map');
	await render(1);
	assert.ok((await stats()).distance>900);
	await shot('system');
	await page.getByText('Нерея',{exact:true}).click();
	await render(1);
	assert.ok((await stats()).distance<125);
	await page.click('#projection');
	await page.click('#collapse');
	await page.locator('summary').click();
	await page.selectOption('#n-particles','1000');
	await render(.1);
	assert.equal((await stats()).particles,1000);
	await page.locator('summary').click();

	for (const [name,n] of Object.entries(presets)) {
		await page.selectOption('#preset',name);
		await render(.5);
		await page.waitForFunction(()=>__space.stats().worker.pending===0);
		const s = await stats();
		assert.deepEqual(s.counts,n);
		assert.equal(s.worker.status,'worker');
		assert.equal(s.worker.tick,30);
		assert.equal(s.worker.checksum,createBackgroundModel({count:n.background,seed:1})(30).checksum);
		assert.equal(s.particles,n.particles);
		assert.equal(s.submitted.ships,n.ships);
		assert.equal(s.effects.dropped,0);
		assert.ok(s.calls<100 && s.triangles>0);
		assert.equal(s.points,n.particles+35000);
		console.log(name,s.calls,s.triangles,s.worker.status);
	}
	const [download] = await Promise.all([page.waitForEvent('download'),page.click('#export')]);
	const json = JSON.parse(await readFile(await download.path(),'utf8'));
	assert.equal(json.preset,'stress');
	assert.ok(json.profile.frames>0);
	await page.evaluate(()=>{
		for (const key of Object.keys(__space.stats().flags)) __space.toggle(key,false);
	});
	const empty = await sample();
	assert.equal(empty.error,0);
	assert.equal(empty.black,empty.pixels);
	const disabled = await stats();
	assert.equal(disabled.worker.status,'off');
	assert.equal(disabled.visible+disabled.particles+disabled.effects.visible,0);
	await page.evaluate(()=>{
		for (const key of Object.keys(__space.stats().flags)) __space.toggle(key,true);
	});
	await page.setViewportSize({width:480,height:320});
	await page.waitForFunction(()=>__space.rig.width===480 && __space.rig.height===320);
	const cycles = await page.evaluate(async()=>{
		const data = [];
		for (let i=0;i<8;i++) {
			__space.configure('high');
			for (let j=0;j<4;j++) {
				__space.render(.2);
				await new Promise(requestAnimationFrame);
			}
			const s = __space.stats();
			const gl = __space.renderer.getContext();
			data.push([s.geometries,s.textures,__space.renderer.info.programs.length,gl.getError()]);
		}
		return data;
	});
	console.log('Ресурсы после каждой загрузки',cycles);
	assert.ok(cycles.every(row=>row[3]===0 && row.join()===cycles[0].join()));
	await page.setViewportSize({width:390,height:844});
	await page.waitForFunction(()=>__space.rig.width===390 && __space.rig.height===844);
	await render(.1);
	await shot('mobile');
	const memory = await page.evaluate(()=>{
		const app = window.__space;
		document.getElementById('projection').click();
		document.getElementById('load').click();
		app.dispose();
		return app.renderer.info.memory;
	});
	await page.evaluate(async()=>{
		const {SaveStore} = await import('/src/threeForge.js');
		await new SaveStore({game:'tf-space-benchmark'}).list();
		await new Promise(requestAnimationFrame);
	});
	assert.equal(await page.evaluate(()=>window.__space),undefined);
	assert.equal(memory.geometries,0);
	// MeshStandardMaterial загружает общий LUT BRDF самого three r186.
	assert.ok(memory.textures<=1);
	await openSpace(page,url,'preset=low');
	await page.waitForFunction(()=>__space.stats().profile.frames>=3 && __space.stats().tick>0);
	await page.keyboard.press('h');
	assert.ok(!await page.isVisible('#hud'));
	await page.evaluate(()=>__space.dispose());
	console.log('Space Benchmark WebGL OK',color,memory);
});
