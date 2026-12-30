/** Сравнение на одном рендерере и прогоны полной сцены. stdout содержит только JSON. */
import {cpus,release,totalmem} from 'node:os';
import {inBrowser,openSpace} from './space-browser.mjs';

const args = process.argv.slice(2);
const gpu = args.includes('--gpu'), quick = args.includes('--quick');
const viewport = args.includes('--1080p') ? {width:1920,height:1080} : {width:800,height:450};
const samples = Number(args.find(a=>a.startsWith('--samples='))?.split('=')[1] ?? (quick ? 16 : 240));
const names = (args.find(a=>a.startsWith('--presets='))?.split('=')[1] ?? 'low,medium,high,stress').split(',');
const off = args.find(a=>a.startsWith('--off='))?.split('=')[1].split(',') ?? [];
if (!Number.isInteger(samples) || samples<1 || samples>10000 ||
	args.some(a=>!/^--(gpu|quick|1080p|quads|regions|intense|skip-field|samples=\d+|presets=[a-z,]+|off=[a-z,]+)$/.test(a))) {
	throw new Error('perf:space [--quick] [--1080p] [--quads] [--gpu] [--intense] [--regions] [--samples=1..10000] [--presets=high,stress] [--off=post,sky] [--skip-field]');
}
const config = {viewport,gpu,names,off,quads:args.includes('--quads'),samples,warmup:quick ? 4 : 60,field:!args.includes('--skip-field'),
	intense:args.includes('--intense'),regions:args.includes('--regions'),
	fieldSamples:quick ? 30 : samples,fieldWarmup:quick ? 6 : 60,seed:42,step:1/60,inFlight:2};
const report = await inBrowser(viewport,async({page,url,version})=>{
	const modes = ['quads','intense','regions'].filter(k=>config[k]).map(k=>'&'+k).join('');
	await openSpace(page,url,'manual&preset=low&samples='+samples+modes);
	const result = await page.evaluate(async config=>{
		const app = window.__space;
		const TF = await import('/src/threeForge.js'), T = await import('three');
		const gl = app.renderer.getContext(), debug = gl.getExtension('WEBGL_debug_renderer_info');
		const device = debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL);
		if (config.gpu && (!device || /swiftshader|llvmpipe|softpipe|software|lavapipe|warp/i.test(device))) {
			throw new Error('Нет подтверждённого аппаратного WebGL2');
		}
		const frame = ()=>new Promise(requestAnimationFrame);
		// В headless rAF может уйти далеко вперёд GPU. Не засчитывать такую очередь как готовые кадры.
		const fences = [];
		async function finishOne() {
			const fence = fences.shift();
			const start = performance.now();
			try {
				while (true) {
					const result = gl.clientWaitSync(fence,0,0);
					if (result===gl.WAIT_FAILED || performance.now()-start>60000) throw new Error('GPU timeout');
					if (result!==gl.TIMEOUT_EXPIRED) return;
					await new Promise(resolve=>setTimeout(resolve,2));
				}
			} finally { gl.deleteSync(fence); }
		}
		async function submit() {
			fences.push(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0));
			gl.flush();
			if (fences.length>=config.inFlight) await finishOne();
		}
		async function drain(profiler) {
			while (fences.length) await finishOne();
			for (let i=0;i<60 && profiler.poll();i++) await frame();
			if (gl.getError()!==gl.NO_ERROR) throw new Error('WebGL error');
		}
		const field = [];
		// Воспроизводит исходную пробу 540322c. Не используются планеты, FX, частицы и постпроходы.
		if (config.field) for (const mode of ['legacy','cull','lod']) {
			const random = TF.createPRNG(config.seed), renderer = app.renderer;
			const scene = new T.Scene(), camera = new T.PerspectiveCamera(43,16/9,.15,4000);
			camera.position.set(0,152*Math.sin(.66),152*Math.cos(.66));
			camera.lookAt(0,0,0);
			scene.add(new T.HemisphereLight());
			const near = new T.IcosahedronGeometry(1,2), far = new T.IcosahedronGeometry(1,0);
			const material = new T.MeshStandardMaterial(), matrix = new T.Matrix4();
			const pool = mode==='legacy' ? new TF.InstancedBatcher({geometry:near,material,parent:scene}) :
				new TF.InstancedLOD({parent:scene,lod:mode==='lod',levels:[
					{geometry:near,material,minPixels:14},{geometry:far,material}
				]});
			const profiler = new TF.FrameProfiler({renderer,capacity:config.fieldSamples});
			for (let i=0;i<2000;i++) {
				const a=random()*Math.PI*2, r=30+random()*260;
				pool.add(matrix.makeTranslation(r*Math.cos(a),random()*30-15,r*Math.sin(a)));
			}
			const tone = renderer.toneMapping;
			renderer.toneMapping = T.NoToneMapping;
			let previous,started;
			for (let i=-config.fieldWarmup;i<config.fieldSamples;i++) {
				await frame();
				if (!i) { await drain(profiler); profiler.reset(); started=previous=performance.now(); await frame(); }
				const now = performance.now();
				renderer.info.reset();
				if (mode==='legacy') pool.flush();
				else pool.update(camera,config.viewport.height);
				profiler.beginGPU();
				renderer.render(scene,camera);
				profiler.endGPU();
				if (i>=0) profiler.record(now-previous,null,performance.now()-now);
				previous=now;
				await submit();
			}
			await drain(profiler);
			const {calls,triangles} = renderer.info.render;
			field.push({mode,throughputFps:1000*config.fieldSamples/(performance.now()-started),submitted:pool.visibleCount ?? pool.count,calls,triangles,profile:profiler.snapshot()});
			profiler.dispose();
			pool.dispose();
			material.dispose(); near.dispose(); far.dispose();
			renderer.toneMapping = tone;
		}
		const runs = [];
		for (const key of config.off) app.toggle(key,false);
		for (const name of config.names) {
			app.configure(name);
			const lag = [];
			let previous,started;
			for (let i=-config.warmup;i<config.samples;i++) {
				await frame();
				if (!i) { await drain(app.profiler); app.profiler.reset(); started=previous=performance.now(); await frame(); }
				const now = performance.now();
				app.render(config.step,now-previous);
				if (i>=0) lag.push(app.view.workerLag);
				previous=now;
				await submit();
			}
			await drain(app.profiler);
			const throughputFps = 1000*config.samples/(performance.now()-started);
			for (let n=0;n<60 && app.stats().worker.pending;n++) await frame();
			lag.sort((a,b)=>a-b);
			runs.push({...app.stats(),throughputFps,lagTicks:{p95:lag[Math.ceil(.95*lag.length)-1],max:lag.at(-1)}});
		}
		app.dispose();
		return {device,field,runs,released:app.renderer.info.memory};
	},config);
	return {schema:1,environment:{node:process.version,chromium:version,cpu:cpus()[0]?.model,ramBytes:totalmem(),
		os:process.platform+' '+release(),renderer:result.device},config,field:result.field,runs:result.runs,released:result.released};
},{gpu});
console.log(JSON.stringify(report,null,2));
