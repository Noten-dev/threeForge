/** Непрерывный тест настоящего цикла rAF с движущейся камерой и переключением проекции. */
import assert from 'node:assert/strict';
import {cpus,totalmem,release} from 'node:os';
import {readFile} from 'node:fs/promises';
import {inBrowser,openSpace} from './space-browser.mjs';

const args = process.argv.slice(2);
const gpu = args.includes('--gpu');
const seconds = Number(args.find(a=>a.startsWith('--seconds='))?.split('=')[1] ?? 60);
if (!Number.isInteger(seconds) || seconds<10 || seconds>86400 || args.some(a=>!/^--(gpu|seconds=\d+)$/.test(a))) {
	throw new Error('perf:space:soak [--gpu] [--seconds=10..86400]');
}
const viewport = {width:1920,height:1080};
const result = await inBrowser(viewport,async({page,url,browser,version})=>{
	// RSS процессов этого экземпляра Chromium. Общие страницы могут учитываться несколько раз.
	const cdp = await browser.newBrowserCDPSession();
	await page.exposeFunction('spaceMemory',async ms=>{
		const rss = {};
		const {processInfo} = await cdp.send('SystemInfo.getProcessInfo');
		if (process.platform==='linux') for (const {id,type} of processInfo) {
			try {
				const status = await readFile('/proc/'+id+'/status','utf8');
				const match = status.match(/^VmRSS:\s+(\d+)/m);
				if (match) rss[type] = (rss[type] ?? 0)+Number(match[1])*1024;
			} catch { /* Завершившийся процесс либо недоступный procfs. */ }
		}
		if (seconds>=300 && ms!=null) console.error('Space soak:',Math.round(ms/1000),'/',seconds,'s');
		return Object.keys(rss).length ? rss : null;
	});
	await openSpace(page,url,'preset=high');
	await page.waitForFunction(()=>__space.profiler.frames>=8 && __space.stats().worker.tick>0);
	const run = await page.evaluate(async ({seconds,gpu})=>{
		const app = window.__space, gl = app.renderer.getContext();
		const info = gl.getExtension('WEBGL_debug_renderer_info');
		const device = info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
		if (gpu && (!device || /swiftshader|llvmpipe|softpipe|software|lavapipe|warp/i.test(device))) {
			throw new Error('Нет подтверждённого аппаратного WebGL2');
		}
		const memory = gl.getExtension('GMAN_webgl_memory');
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
		const sampleMs = Math.max(2000,seconds*1000/120), actionMs = 2000;
		let next = sampleMs, nextAction = 0, index = 0, longestGap = 0, previous = started, frames = 0, maxLag = 0;
		const intervals = [];
		const listener = ()=>{
			const now = performance.now();
			longestGap = Math.max(longestGap,now-previous);
			intervals.push(now-previous);
			maxLag = Math.max(maxLag,app.view.workerLag);
			previous=now;
			frames++;
		};
		// В отличие от rAF, onAfterRender основной сцены учитывает только отрисованные кадры.
		app.view.scene.onAfterRender = listener;
		while (performance.now()-started<seconds*1000) {
			await new Promise(requestAnimationFrame);
			const elapsed = performance.now()-started;
			if (elapsed>=nextAction) {
				document.getElementById(path[index++%path.length]).click();
				nextAction = (Math.floor(elapsed/actionMs)+1)*actionMs;
			}
			if (elapsed<next && elapsed<seconds*1000) continue;
			const s = app.stats();
			const values = intervals.splice(0).sort((a,b)=>a-b);
			const rank = p=>values[Math.ceil(values.length*p)-1] ?? null;
			samples.push({ms:Math.round(elapsed),tick:s.tick,frames,geometries:s.geometries,textures:s.textures,
				frameMs:{count:values.length,p95:rank(.95),p99:rank(.99),max:rank(1)},
				actions:index,longTasks:observer ? {...tasks} : null,
				webglBytes:memory?.getMemoryInfo().memory.total ?? null,rssBytes:await window.spaceMemory(elapsed),
				programs:app.renderer.info.programs.length,heapBytes:s.heapBytes,worker:s.worker.status,
				lag:s.worker.pending,maxLag,created:s.effects.created,dropped:s.effects.dropped});
			maxLag = 0;
			next+=sampleMs;
		}
		const elapsedMs = performance.now()-started;
		observer?.disconnect();
		const end = app.stats();
		const error = gl.getError();
		app.dispose();
		await new Promise(requestAnimationFrame);
		const releasedRssBytes = await window.spaceMemory(null);
		return {device,elapsedMs,frames,fps:frames*1000/elapsedMs,longestGap,advancedTicks:end.tick-initialTick,
			actionMs,sampleMs,actions:index,samples,longTasks:observer ? tasks : null,released:app.renderer.info.memory,
			releasedRssBytes,error};
	},{seconds,gpu});
	if (gpu) assert.ok(run.device && !/swiftshader|llvmpipe|softpipe|software|lavapipe|warp/i.test(run.device));
	assert.equal(run.error,0);
	assert.ok(run.advancedTicks>0 && run.frames>0 && run.samples.length>0);
	assert.ok(run.samples.every(s=>s.worker==='worker' && s.dropped===0 && s.created<=4096));
	assert.equal(run.released.geometries,0);
	assert.ok(run.released.textures<=1);
	return {schema:2,environment:{node:process.version,chromium:version,cpu:cpus()[0]?.model,ramBytes:totalmem(),
		os:process.platform+' '+release()},config:{seconds,viewport,gpu,preset:'high'},...run};
},{gpu});
console.log(JSON.stringify(result,null,2));
