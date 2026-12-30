import assert from 'node:assert/strict';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inBrowser,openSpace} from './space-browser.mjs';
import {presets,turnTicks} from '../../../examples/space-benchmark/battle.js';
import {createBackgroundModel} from '../../../examples/space-benchmark/background-model.js';

const dir = await mkdtemp(join(tmpdir(),'threeforge-space-'));
const gpu = process.argv.includes('--gpu');
console.log('Кадры',dir);
const testSize = {width:960,height:540};
await inBrowser(gpu ? {width:1920,height:1080} : testSize,async({page,url,version})=>{
	await openSpace(page,url);
	const startup = await page.evaluate(async()=>{
		const gl = __space.renderer.getContext(), info = gl.getExtension('WEBGL_debug_renderer_info');
		const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
		gl.flush();
		try {
			for (;;) {
				const status = gl.clientWaitSync(fence,0,0);
				if (status===gl.WAIT_FAILED) throw new Error('Ошибка синхронизации первого кадра');
				if (status!==gl.TIMEOUT_EXPIRED) break;
				if (performance.now()>60000) throw new Error('Тайм-аут первого кадра');
				await new Promise(requestAnimationFrame);
			}
			return {firstFrameUpperMs:performance.now(),width:gl.drawingBufferWidth,height:gl.drawingBufferHeight,
				device:info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL)};
		} finally { gl.deleteSync(fence); }
	});
	if (gpu) assert.ok(startup.device && !/swiftshader|llvmpipe|softpipe|software|lavapipe|warp/i.test(startup.device));
	console.log('Первый кадр',version,startup);
	if (gpu) {
		assert.deepEqual([startup.width,startup.height],[1920,1080]);
		await page.setViewportSize(testSize);
		await page.waitForFunction(()=>__space.rig.width===960 && __space.rig.height===540);
	}
	const shot = name=>page.screenshot({path:join(dir,name+'.png')});
	// Синхронно читаем тот кадр, который только что отправили на отрисовку.
	const sample = () => page.evaluate(()=>{
		const app = window.__space;
		app.render(0);
		const gl = app.renderer.getContext(), w=gl.drawingBufferWidth, h=gl.drawingBufferHeight;
		const pixels = new Uint8Array(w*h*4);
		gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
		let cool=0,hot=0,bright=0,black=0,dim=0,stars=0;
		for (let i=0;i<pixels.length;i+=4) {
			const r=pixels[i], g=pixels[i+1], b=pixels[i+2];
			if (b>128 && b>r*1.35) cool++;
			if (r>140 && r>b*1.35) hot++;
			if (Math.min(r,g,b)>185) bright++;
			if (Math.max(r,g,b)<5) black++;
			const luma = .2126*r+.7152*g+.0722*b;
			if (luma<15) dim++;
			if (luma>100) stars++;
		}
		return {cool,hot,bright,black,dim,stars,pixels:w*h,error:gl.getError()};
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
	// Проверка полного эллипса с развёрнутой панелью и масштаба у курсора.
	await page.setViewportSize({width:1280,height:720});
	await page.waitForFunction(()=>__space.rig.width===1280);
	await page.click('#collapse');
	for (let i=0;i<2;i++) {
		await page.click('#map');
		await render(2);
		assert.ok(await page.evaluate(()=>{
			const {view,rig} = __space;
			const {star,outerRadius} = view.env;
			const limit = document.querySelector('aside').getBoundingClientRect().left;
			for (let i=0;i<360;i++) {
				const a = i*Math.PI/180;
				const p = star.position.clone().add(view.shift);
				p.x += Math.cos(a)*outerRadius;
				p.z += Math.sin(a)*outerRadius;
				const {x,y,z} = rig.project(p);
				if (x<0 || x>limit || y<0 || y>innerHeight || Math.abs(z)>1) return false;
			}
			return true;
		}));
		await page.getByText('Нерея',{exact:true}).hover();
		assert.equal(await page.getByText('Эол',{exact:true}).getAttribute('data-range'),'270 ед.');
		assert.equal(await page.locator('.planet[data-range]').count(),4);
		await page.mouse.move(370,320);
		assert.equal(await page.locator('.planet[data-range]').count(),0);
		const anchor = ()=>page.evaluate(()=>__space.rig.unproject(370,320).toArray());
		const before = await anchor();
		await page.mouse.wheel(0,-120);
		await page.waitForFunction(()=>__space.rig.goalDistance<__space.rig.distance);
		await render(2);
		assert.ok((await anchor()).every((v,k)=>Math.abs(v-before[k])<.001));
		await page.click('#projection');
	}
	await page.click('#home');
	await page.setViewportSize(testSize);
	await page.waitForFunction(()=>__space.rig.width===960);
	await render(3);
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
	const rejected = await page.evaluate(async()=>{
		const {SaveStore} = await import('/src/threeForge.js');
		const store = new SaveStore({game:'tf-space-benchmark'});
		const original = await store.load('quick');
		const bad = structuredClone(original);
		const {sim,view} = __space;
		bad.sim.queue[0][1][0].id = 999;
		await store.save('quick',bad);
		await document.querySelector('#load').onclick();
		await store.save('quick',original);
		return {same:sim===__space.sim && view===__space.view, snapshot:__space.sim.snapshot(),
			notice:document.querySelector('#notice').textContent};
	});
	assert.ok(rejected.same);
	assert.deepEqual(rejected.snapshot,snapshot);
	assert.match(rejected.notice,/Не удалось загрузить/);
	await page.click('#execute');
	await render(.25);
	assert.ok(await page.evaluate(()=>__space.sim.state.ships.every(s=>s.order.elapsed===15)));
	assert.ok(await page.evaluate(async()=>{
		const {SaveStore} = await import('/src/threeForge.js');
		const store = new SaveStore({game:'tf-space-benchmark'});
		const original = await store.load('quick');
		await document.querySelector('#save').onclick();
		__space.render(.5);
		await document.querySelector('#load').onclick();
		await store.save('quick',original);
		return __space.sim.remaining===165 && __space.sim.state.ships.every(s=>s.order.elapsed===15);
	}));
	await page.evaluate(()=>document.querySelector('#load').onclick());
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
	await page.evaluate(()=>{ __space.toggle('sky',true); __space.toggle('post',true); });
	const sky = await sample();
	assert.ok(sky.dim>sky.pixels*.85 && sky.stars>100 && sky.black<sky.pixels*.5,JSON.stringify(sky));
	// Проверяем пиксели каждого слоя без частиц и постобработки. При фиксированном
	// тике камера по-прежнему управляет фоном, возврат восстанавливает рисунок.
	const motion = await page.evaluate(()=>{
		const {rig,renderer,view,sim} = __space;
		const gl = renderer.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
		const [clouds,stars] = view.env.sky.children;
		const origin = rig.target.clone(), side = origin.clone().setX(origin.x+120);
		const frame = (center=origin,distance=152)=>{
			rig.moveTo(center,distance,true);
			__space.render(.2);
			const pixels = new Uint8Array(w*h*4);
			gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
			return pixels;
		};
		__space.toggle('post',false);
		__space.toggle('simulation',true);
		sim.pause();
		const checkLayer = layer=>{
			clouds.visible = layer==='clouds';
			stars.visible = layer==='stars';
			const base = frame();
			const changed = pixels=>{
				let count = 0;
				for (let j=2;j<base.length;j+=4) if (Math.abs(base[j]-pixels[j])>4) count++;
				return count;
			};
			const pan = changed(frame(side)), zoom = changed(frame(origin,25));
			const back = changed(frame());
			sim.step(60);
			const time = changed(frame());
			return {projection:rig.camera.type,layer,pan,zoom,back,time,error:gl.getError()};
		};
		const results = [];
		for (let i=0;i<2;i++) {
			results.push(checkLayer('clouds'),checkLayer('stars'));
			document.getElementById('projection').click();
		}
		clouds.visible = stars.visible = true;
		sim.resume();
		return results;
	});
	console.log('Пиксели фона',motion);
	for (const r of motion) {
		assert.ok(!r.error && r.pan>1000 && r.zoom>1000 && r.back===0 && r.time>50,JSON.stringify(r));
	}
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
	for (const speed of ['0.25','2','4','1']) {
		await page.selectOption('#speed',speed);
		await page.evaluate(async()=>{
			const click = id=>document.getElementById(id).onclick();
			if (!__space.sim.paused) await click('pause');
			await click('save');
			await click('pause');
			await click('load');
		});
		assert.equal(await page.inputValue('#speed'),speed);
		assert.equal((await stats()).timeScale,Number(speed));
		assert.equal((await stats()).paused,true);
	}
	await page.click('#map');
	for (const projection of ['PerspectiveCamera','OrthographicCamera']) {
		await render(2);
		assert.equal((await stats()).projection,projection);
		assert.equal(await page.locator('.planet').evaluateAll(elements=>elements.filter(el=>{
			const r = el.getBoundingClientRect();
			return !el.hidden && r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight &&
				document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el;
		}).length),5);
		await shot('map-'+projection);
		await page.click('#projection');
	}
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
	await page.setViewportSize({width:800,height:450});
	await openSpace(page,url,'manual&preset=stress&regions&intense');
	const route = await page.evaluate(()=>{
		const {rig,view,renderer} = __space, {group,shift} = view;
		const rows = [];
		// Смещение пересекает границу, затем телепорт отменяет неполную очередь.
		for (const x of [0,140,8000,-16000,0,140,0]) {
			rig.moveTo(shift.clone().setX(shift.x+x),420,true);
			for (let i=0;i<12;i++) {
				__space.render(1/60);
				if (!group.regions.pending || x===8000) break;
			}
			const s = __space.stats();
			const u = group.units[0];
			const screen = rig.project(u.position.clone().add(shift));
			const hit = rig.pick(screen.x,screen.y,[group.fleet]);
			const pan = view.env.sky.children[0].material.uniforms.uSkyPan.value;
			rows.push({...s.regions,pan:pan.x,x,emitters:s.fire.emitters,impacts:s.fire.impacts,fx:s.effects.visible,
				id:group.identify(hit),gl:renderer.getContext().getError(),geometries:s.geometries});
		}
		return rows;
	});
	assert.ok(route.every(r=>!r.gl && r.loaded<=25 && r.rocks===r.loaded*400 && r.emitters===500 && r.fx>0));
	const anglePerUnit = route[1].pan/route[1].x;
	assert.ok(anglePerUnit>0 && route.every(r=>Math.abs(r.pan-r.x*anglePerUnit)<1e-8));
	assert.ok(route[2].pending>0 && route[3].pending===0);
	assert.ok(route.at(-1).shifts>=5 && route.at(-1).rocks===10000 && route.at(-1).impacts>0);
	assert.deepEqual(route.at(-1).offset,[1e12,0,-1e12]);
	assert.equal(route.at(-1).id,0);
	await shot('regions');
	// После переноса проверить не только число инстансов, но и мировое положение
	// маркера, луч выбора и первый сегмент следа в системе координат флота.
	await page.evaluate(()=>document.getElementById('focus').click());
	await render(1);
	await page.evaluate(()=>document.getElementById('plan').click());
	for (const x of [130,-130]) {
		const marker = await page.evaluate(x=>{
			const {view,rig} = __space;
			const target = view.shift.clone();
			target.x+=x;
			rig.moveTo(target,420,true);
			__space.render(0);
			const unit = view.group.units[0];
			const p = rig.project(unit.position.clone().add(view.shift));
			const box = document.getElementById('marker').getBoundingClientRect();
			const hit = rig.pick(p.x,p.y,[view.group.fleet]);
			let trailError = Infinity;
			view.scene.traverse(mesh=>{
				const end = mesh.geometry?.attributes.aEnd;
				if (!end) return;
				for (let i=0;i<mesh.geometry.instanceCount;i++) {
					if (end.getW(i)!==2) continue;
					const tip = unit.position.clone().fromBufferAttribute(end,i).applyMatrix4(mesh.matrixWorld);
					const radius = tip.distanceTo(unit.position.clone().add(view.shift));
					trailError = Math.abs(radius-Math.hypot(unit.scale*1.97,unit.scale*.57,.04));
					break;
				}
			});
			return {id:view.group.identify(hit),error:Math.hypot(p.x-box.x-box.width/2,p.y-box.y-box.height/2),
				x:p.x,y:p.y,shift:view.shift.x,trailError};
		},x);
		assert.ok(marker.error<.1 && marker.shift!==0,JSON.stringify(marker));
		assert.equal(marker.id,0);
		assert.ok(marker.trailError<.001,JSON.stringify(marker));
		await page.mouse.click(marker.x,marker.y,{button:'right'});
		assert.ok(await page.evaluate(()=>{
			const sim = __space.sim, order = sim.snapshot().queue[0][1].at(-1), ship = sim.state.ships[0];
			return order.id===0 && Math.hypot(order.x-ship.x,order.z-ship.z)<1.5;
		}));
		await page.evaluate(()=>document.getElementById('projection').click());
	}
	// Дальний переход с карты переводит камеру и планету в одну локальную систему.
	await page.click('#map');
	await render(2);
	await page.getByText('Кобальт',{exact:true}).click();
	await render(2);
	assert.ok(await page.evaluate(()=>{
		const {rig,view} = __space;
		const planet = view.env.planets.find(p=>p.name==='Кобальт');
		const center = planet.getWorldPosition(planet.position.clone());
		return view.shift.length()>1000 && rig.target.distanceTo(center)<.01 &&
			Math.abs(rig.distance-planet.userData.viewDistance)<.01;
	}));
	const released = await page.evaluate(()=>{
		const {renderer,view} = __space;
		__space.dispose();
		return {...renderer.info.memory,regions:view.group.regions.count,rocks:view.group.rockCount};
	});
	assert.equal(released.geometries+released.regions+released.rocks,0);
	assert.ok(released.textures<=1);
	await openSpace(page,url,'preset=low');
	await page.waitForFunction(()=>__space.stats().profile.frames>=3 && __space.stats().tick>0);
	await page.keyboard.press('h');
	assert.ok(!await page.isVisible('#hud'));
	await page.evaluate(()=>__space.dispose());
	console.log('Space Benchmark WebGL OK',color,memory);
},{gpu});
