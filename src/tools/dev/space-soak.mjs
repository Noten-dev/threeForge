/** Непрерывный тест настоящего цикла rAF с движущейся камерой и переключением проекции. */
import assert from 'node:assert/strict';
import {cpus,totalmem,release} from 'node:os';
import {inBrowser,openSpace} from './space-browser.mjs';

const args = process.argv.slice(2);
const gpu = args.includes('--gpu');
const seconds = Number(args.find(a=>a.startsWith('--seconds='))?.split('=')[1] ?? 60);
if (!Number.isInteger(seconds) || seconds<10 || seconds>86400 || args.some(a=>!/^--(gpu|seconds=\d+)$/.test(a))) {
	throw new Error('perf:space:soak [--gpu] [--seconds=10..86400]');
}
const viewport = {width:1920,height:1080};
const result = await inBrowser(viewport,async({page,url,version})=>{
	await openSpace(page,url,'preset=high');
	await page.waitForFunction(()=>__space.profiler.frames>=8 && __space.stats().worker.tick>0);
	const run = await page.evaluate(async seconds=>{
		const app = window.__space, gl = app.renderer.getContext();
		const info = gl.getExtension('WEBGL_debug_renderer_info');
		const device = info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
		const path = ['home','focus','map','home','projection','projection'];
		const samples = [];
		const tasks = {count:0,maxMs:0};
		const observer = PerformanceObserver.supportedEntryTypes.includes('longtask') ? new PerformanceObserver(list=>{
			for (const entry of list.getEntries()) {
				tasks.count++;
				tasks.maxMs = Math.max(tasks.maxMs,entry.duration);
			}
		}) : null;
		observer?.observe({type:'longtask'});
		const started = performance.now(), initialTick = app.sim.tick;
		let next = 0, index = 0, longestGap = 0, previous = started, frames = 0;
		const listener = ()=>{
			const now = performance.now();
			longestGap = Math.max(longestGap,now-previous);
			previous=now;
			frames++;
		};
		// В отличие от rAF, onAfterRender основной сцены учитывает только отрисованные кадры.
		app.view.scene.onAfterRender = listener;
		while (performance.now()-started<seconds*1000) {
			await new Promise(requestAnimationFrame);
			const elapsed = performance.now()-started;
			if (elapsed<next) continue;
			const s = app.stats();
			const action = path[index++%path.length];
			samples.push({ms:Math.round(elapsed),tick:s.tick,frames,geometries:s.geometries,textures:s.textures,
				programs:app.renderer.info.programs.length,heapBytes:s.heapBytes,worker:s.worker.status,
				lag:s.worker.pending,created:s.effects.created,dropped:s.effects.dropped,next:action});
			document.getElementById(action).click();
			next+=Math.max(2000,seconds*1000/120);
		}
		const elapsedMs = performance.now()-started;
		observer?.disconnect();
		const end = app.stats();
		const error = gl.getError();
		app.dispose();
		return {device,elapsedMs,frames,fps:frames*1000/elapsedMs,longestGap,advancedTicks:end.tick-initialTick,
			samples,longTasks:observer ? tasks : null,released:app.renderer.info.memory,error};
	},seconds);
	if (gpu) assert.ok(run.device && !/swiftshader|llvmpipe|softpipe|software|lavapipe|warp/i.test(run.device));
	assert.equal(run.error,0);
	assert.ok(run.advancedTicks>0 && run.frames>0);
	assert.ok(run.samples.every(s=>s.worker==='worker' && s.dropped===0 && s.created<=4096));
	assert.equal(run.released.geometries,0);
	assert.ok(run.released.textures<=1);
	return {schema:1,environment:{node:process.version,chromium:version,cpu:cpus()[0]?.model,ramBytes:totalmem(),
		os:process.platform+' '+release()},config:{seconds,viewport,gpu,preset:'high'},...run};
},{gpu});
console.log(JSON.stringify(result,null,2));
