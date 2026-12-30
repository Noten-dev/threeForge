import * as T from 'three';
import * as TF from '../../src/threeForge.js';
import { createBattle, planFormation, presets, turnTicks, validBattleSave, validCounts } from './battle.js';
import { createView, systems } from './scene.js';

const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const manual = query.has('manual');
const canvas = $('space');
const renderer = new T.WebGLRenderer({canvas,antialias:false,powerPreference:'high-performance'});
renderer.info.autoReset = false;
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
const perspective = new T.PerspectiveCamera(43,1,.15,12000);
const orthographic = new T.OrthographicCamera(-1,1,1,-1,.15,12000);
const rig = new TF.PlanarCamera({camera:perspective,distance:152,minDistance:8,maxDistance:8000,elevation:.66});
const capacity = Math.max(240,Math.min(10000,Math.floor(Number(query.get('samples')) || 0)));
let profiler = new TF.FrameProfiler({renderer,capacity});
let lost = false, following = false, overview = false;
const flags = Object.fromEntries(Object.keys(systems).map(key=>[key,true]));
const point = new T.Vector3(), tracked = new T.Vector3();
const save = new TF.SaveStore({game:'tf-space-benchmark',version:1,
	validate: validBattleSave});
let sim,view,counts,preset,selected=null,goal=null,frameId,last=0,refresh=0,noticeTimer;
const labels = [];
const metrics = ['P95 / P99, мс','Симуляция, мс','CPU / GPU, мс','Объекты / в кадре','Корабли в кадре',
	'Вызовы отрисовки','Треугольники','Частицы / эффекты','Текстуры / геометрии','Куча JS, МиБ','Фон / объектов','Отставание, тики',
	'Стреляют / попадания','Пропуски эффектов'];
if (query.has('regions')) metrics.push('Области / очередь');
for (const [i,label] of metrics.entries()) {
	const dt = document.createElement('dt'), dd = document.createElement('dd');
	dt.textContent = label;
	dd.id = 'm'+i;
	$('metrics').append(dt,dd);
}
for (const [key,label] of Object.entries(systems)) {
	const el = document.createElement('label');
	const input = document.createElement('input');
	input.type = 'checkbox';
	input.checked = flags[key];
	input.id = 'flag-'+key;
	input.onchange = () => toggle(key,input.checked);
	el.append(input,label);
	$('flags').append(el);
}
for (const key of Object.keys(presets.high)) {
	const el = document.createElement('label');
	el.className = 'row';
	const select = document.createElement('select');
	select.id = 'n-'+key;
	for (const set of Object.values(presets)) select.add(new Option(set[key],set[key]));
	select.onchange = () => configure({...counts,[key]:Number(select.value)});
	el.append(key==='background' ? 'Фоновые объекты' : systems[key],select);
	$('counts').append(el);
}

function resize() {
	const w = Math.max(1,innerWidth), h = Math.max(1,innerHeight);
	renderer.setSize(w,h,false);
	rig.resize(w,h);
	if (view && overview) showSystem();
	if ((w<950 || h<610) && !$('detail').hidden) $('collapse').click();
	profiler.reset();
}
function resetCamera(immediate=false) {
	overview = false;
	rig.moveTo(view.shift,Math.max(152,143*rig.height/rig.width),immediate);
	select(null);
}
function showSystem() {
	// Вписываем эллипс внешней орбиты. В перспективе его центр смещён
	// к камере по Z, а наибольшая ширина приходится на ближнюю половину.
	const radius = view.env.outerRadius;
	const focal = .5*rig.height/Math.tan(rig.fov*Math.PI/360);
	const halfH = Math.max(.29*rig.height,rig.height*.5-124);
	const run = rig.camera.isPerspectiveCamera ? Math.cos(rig.elevation) : 0;
	// Границы справа и слева асимметричны при развёрнутой телеметрии.
	const panel = $('detail').hidden || $('hud').hidden ? 0 : rig.width-document.querySelector('aside').getBoundingClientRect().left;
	const left = rig.width*.45, right = Math.max(.1*rig.width,left-panel);
	const extent = edge=>radius*Math.hypot(focal,run*edge);
	const depth = Math.max((extent(left)+extent(right))/(left+right),radius*focal*Math.sin(rig.elevation)/halfH);
	const offset = run*radius*radius/depth;
	point.copy(view.env.star.position).add(view.shift);
	point.x += Math.max(0,extent(right)-right*depth)/focal;
	point.z += offset;
	rig.moveTo(point,depth-run*offset);
}
function configure(config='high',snapshot=null) {
	if (lost) throw new Error('Восстанавливается WebGL');
	const next = typeof config==='string' ? presets[config] : config;
	if (!validCounts(next)) throw new RangeError('Неверные параметры нагрузки');
	const battle = createBattle(next.ships);
	if (snapshot !== null) {
		if (!validBattleSave({counts:next,sim:snapshot})) throw new Error('Неверные данные боя');
		battle.restore(snapshot);
	}
	mountBattle(next,battle);
}
function mountBattle(next,battle) {
	view?.dispose();
	sim?.dispose();
	counts = {...next};
	sim = battle;
	preset = Object.keys(presets).find(p=>Object.keys(presets[p]).every(k=>presets[p][k]===counts[k])) ?? 'custom';
	$('preset').value = preset;
	for (const key of Object.keys(presets.high)) $('n-'+key).value = counts[key];
	view = createView(renderer,rig,sim,counts,flags);
	for (const el of labels) el.remove();
	labels.length = 0;
	view.env.planets.forEach((planet,i)=>{
		const el = document.createElement('button');
		el.className = 'planet';
		// Подпись ближайшего мира сверху, чтобы под ним оставался виден бой.
		el.classList.toggle('above',planet.position.length()<150);
		el.hidden = true;
		el.textContent = planet.name;
		el.onclick = ()=>visit(view.env.planets[i]);
		el.onpointerenter = el.onfocus = ()=>ranges(i);
		el.onpointerleave = el.onblur = ()=>ranges(null);
		labels.push(el);
		$('hud').append(el);
	});
	resetCamera(true);
	profiler.reset();
	refresh = last = 0;
	syncControls();
}
function toggle(key,enabled) {
	if (!Object.hasOwn(systems,key)) throw new Error('Неизвестная подсистема');
	flags[key] = !!enabled;
	$('flag-'+key).checked = flags[key];
	if (key==='ships' && !enabled) select(null);
	profiler.reset();
	refresh = last = 0;
	syncControls();
}
function stats() {
	return {preset,counts,flags:{...flags},width:canvas.width,height:canvas.height,
		projection:rig.camera.type,distance:rig.distance,phase:sim.phase,tick:sim.tick,
		timeScale:sim.timeScale,paused:sim.paused,profile:profiler.snapshot(),...view.stats()};
}
const fmt = x => x==null ? '—' : x.toFixed(2);
const num = x => x.toLocaleString('ru-RU');
function display() {
	const s = stats(), p = s.profile;
	$('fps').textContent = p.fps?.toFixed(1) ?? '—';
	$('ms').textContent = fmt(p.frameMs?.mean)+' мс';
	const data = [fmt(p.frameMs?.p95)+' / '+fmt(p.frameMs?.p99),fmt(p.simulationMs?.mean),
		fmt(p.renderMs?.mean)+' / '+fmt(p.gpuMs?.mean),num(s.objects)+' / '+num(s.visible),s.inFrame.ships,
		s.calls,num(s.triangles),num(s.particles)+' / '+s.effects.visible,s.textures+' / '+s.geometries,
		s.heapBytes==null ? '—' : (s.heapBytes/1048576).toFixed(1),s.worker.status+' / '+num(s.worker.count),s.worker.pending ?? '—',
		(flags.effects ? s.fire.emitters : 0)+' / '+num(s.fire.impacts),s.effects.dropped];
	if (s.regions) data.push(s.regions.loaded+' / '+s.regions.pending);
	data.forEach((v,i)=>$('m'+i).textContent=v);
	const seconds = Math.floor(sim.time);
	$('clock').textContent = String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');
	syncControls();
}
function syncControls() {
	const planning = sim.phase==='planning', executing = sim.phase==='executing';
	$('phase').textContent = !flags.simulation ? 'РАСЧЁТ ВЫКЛ.' : planning ? 'ПЛАН · '+sim.pending :
		sim.paused ? 'ПАУЗА' : executing ? 'ХОД · '+sim.remaining : 'РЕАЛЬНОЕ ВРЕМЯ';
	$('plan').textContent = planning ? 'В реальное время' : 'Планирование';
	$('pause').textContent = sim.paused ? 'Продолжить' : 'Пауза';
	$('pause').disabled = planning || !flags.simulation;
	$('plan').disabled = executing || !flags.simulation;
	$('execute').disabled = !planning || !flags.simulation;
	$('speed').value = String(sim.timeScale);
	$('hint').textContent = overview && flags.planets ? 'Наведите на название, чтобы сравнить расстояния · Нажмите для перехода к планете' :
		planning ? 'Маршрут для обоих флотов готов · Выберите корабль и укажите новую цель правой кнопкой' :
		'Перетаскивание — обзор   ·   Колесо — масштаб   ·   Двойной щелчок — слежение   ·   H — интерфейс';
}
function select(id) {
	following = false;
	selected = id;
	rig.follow(null);
	goal = null;
	if (id!==null && sim.phase==='planning') {
		const orders = sim.snapshot().queue.flatMap(item=>item[1]);
		const order = orders.reverse().find(o=>o.id===id);
		if (order) goal = new T.Vector3(order.x,0,order.z);
	}
}
function moveMarker(element,pos) {
	const p = rig.project(point.copy(pos).add(view.shift),point);
	element.hidden = p.z < -1 || p.z > 1 || p.x<0 || p.x>rig.width || p.y<0 || p.y>rig.height;
	element.style.left = p.x+'px';
	element.style.top = p.y+'px';
}
function screenRadius(pos,radius) {
	const camera = rig.camera;
	const depth = camera.isPerspectiveCamera ?
		Math.max(.1,-point.copy(pos).add(view.shift).applyMatrix4(camera.matrixWorldInverse).z) : 1;
	return radius*rig.height*camera.projectionMatrix.elements[5]/(2*depth);
}
function ranges(from) {
	if (!view) return;
	const planets = view.env.planets;
	labels.forEach((el,i)=>{
		if (from===null || i===from) delete el.dataset.range;
		else el.dataset.range = Math.round(planets[from].position.distanceTo(planets[i].position))+' ед.';
	});
}
function visit(mesh) {
	select(null);
	ranges(null);
	overview = false;
	rig.moveTo(point.copy(mesh.position).add(view.shift),mesh.userData.viewDistance);
}
function markers() {
	labels.forEach((el,i)=>{
		if (flags.planets && rig.distance>450) {
			const planet = view.env.planets[i];
			moveMarker(el,planet.position);
			const radius = screenRadius(planet.position,planet.scale.x);
			el.style.setProperty('--gap',Math.ceil(radius*1.35+15)+'px');
		} else el.hidden = true;
	});
	$('marker').hidden = $('intent').hidden = true;
	if (selected===null || !flags.ships) return;
	const u = view.group.units[selected];
	const marker = $('marker');
	moveMarker(marker,u.position);
	const width = screenRadius(u.position,6*u.scale);
	marker.style.width = marker.style.height = Math.min(rig.height*.49,Math.max(22,width))+'px';
	marker.dataset.label = ['ПЕРЕХВАТЧИК','ФРЕГАТ','КРЕЙСЕР'][sim.state.ships[selected].type]+' / '+(selected+1);
	if (goal && sim.phase==='planning') moveMarker($('intent'),goal);
}

function render(dt=0,frameMs=dt*1000) {
	if (lost) return;
	const started = performance.now(), phase = sim.phase;
	const steps = flags.simulation ? sim.advance(dt) : 0;
	if (phase==='executing' && sim.phase==='planning') {
		planFormation(sim);
		select(selected);
		syncControls();
	}
	view.sync();
	const split = performance.now();
	// Камера слежения видит позицию текущего тика до расчёта LOD.
	if (following && selected!==null) {
		const ship = sim.state.ships[selected];
		tracked.set(ship.x,0,ship.z).add(view.shift);
	}
	rig.update(dt);
	profiler.beginGPU();
	try { view.draw(steps*sim.fixedTimeStep); }
	finally { profiler.endGPU(); }
	profiler.record(frameMs,split-started,performance.now()-split);
	markers();
	if (started>=refresh) { display(); refresh = started+300; }
}
function animate() {
	const now = performance.now();
	// Пока драйвер занят, оставляем браузеру возможность обработать ввод.
	// Время не теряется. Ограничиваем ожидание, если таймеры GPU перестали отвечать.
	if (last && now-last<500 && profiler.poll()>=2) {
		frameId = requestAnimationFrame(animate);
		return;
	}
	const dt = last ? (now-last)/1000 : 0;
	last = now;
	render(dt);
	frameId = requestAnimationFrame(animate);
}
function notify(text) {
	clearTimeout(noticeTimer);
	$('notice').textContent = text;
	noticeTimer = setTimeout(()=>$('notice').textContent='',2500);
}
function action(id,fn) {
	$(id).onclick = async () => {
		try {
			const pending = fn();
			if (pending?.then) await pending;
			if (sim) syncControls();
		} catch (error) {
			if (sim) notify(error.message);
			console.error(error);
		}
	};
}
function follow(id) {
	select(id);
	overview = false;
	following = true;
	rig.follow(tracked).zoomBy(25/rig.goalDistance);
}
function pick(x,y) {
	if (!flags.ships) return null;
	const id = view.group.identify(rig.pick(x,y,[view.group.fleet]));
	if (id!==null) return id;
	let nearest = null, distance = 12;
	for (const [i,u] of view.group.units.entries()) {
		const p = rig.project(point.copy(u.position).add(view.shift),point), d = Math.hypot(p.x-x,p.y-y);
		if (p.z>=-1 && p.z<=1 && d<distance) { nearest=i; distance=d; }
	}
	return nearest;
}
$('preset').onchange = e=>configure(e.target.value);
$('speed').onchange = e=>sim.timeScale=Number(e.target.value);
action('home',()=>resetCamera());
action('map',()=>{
	select(null);
	overview = true;
	showSystem();
});
action('focus',()=>follow(selected??0));
action('projection',()=>{
	rig.setCamera(rig.camera===perspective ? orthographic : perspective);
	if (overview) showSystem();
	$('projection').textContent = rig.camera===perspective ? 'Перспектива' : 'Ортография';
	profiler.reset();
});
action('collapse',()=>{
	$('detail').hidden = !$('detail').hidden;
	$('collapse').textContent = $('detail').hidden ? '+' : '−';
	if (view && overview) showSystem();
});
action('hide',()=>{
	$('hud').hidden = !$('hud').hidden;
	if (view && overview) showSystem();
});
action('pause',()=>sim.paused ? sim.resume() : sim.pause());
action('plan',()=>{
	if (sim.phase==='planning') sim.clear().realtime().resume();
	else planFormation(sim);
	select(selected);
});
action('execute',()=>sim.resume().execute(turnTicks));
action('save',async ()=>{
	await save.save('quick',{counts,sim:sim.snapshot()});
	if (sim) notify('Снимок сохранён');
});
action('load',async ()=>{
	const current = sim;
	let data,battle;
	try {
		data = await save.load('quick');
		if (data) battle = createBattle(data.counts.ships).restore(data.sim);
	} catch (error) {
		if (!lost && sim && current===sim) notify('Не удалось загрузить сохранение. '+error.message);
		return;
	}
	if (lost || !sim || current!==sim) return;
	if (data) mountBattle(data.counts,battle);
	notify(data ? 'Снимок восстановлен' : 'Нет сохранения');
});
action('export',()=>{
	const a = document.createElement('a');
	a.href = URL.createObjectURL(new Blob([JSON.stringify(stats(),null,2)],{type:'application/json'}));
	a.download = 'threeForge-'+preset+'.json';
	a.click();
	setTimeout(()=>URL.revokeObjectURL(a.href),1000);
});

let drag;
canvas.onpointerdown = e=>{
	if (e.button!==0) return;
	canvas.setPointerCapture(e.pointerId);
	drag = {x:e.clientX,y:e.clientY,moved:false};
};
canvas.onpointermove = e=>{
	if (!drag) return;
	if (!drag.moved && Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<4) return;
	const a = rig.unproject(drag.x,drag.y), b = rig.unproject(e.clientX,e.clientY);
	if (a && b) { overview = following = false; rig.pan(a.x-b.x,a.z-b.z); }
	drag = {x:e.clientX,y:e.clientY,moved:true};
};
canvas.onpointerup = e=>{
	if (drag && !drag.moved) select(pick(e.clientX,e.clientY));
	drag = null;
};
canvas.onpointercancel = ()=>drag=null;
canvas.ondblclick = e=>{
	const id = pick(e.clientX,e.clientY);
	if (id!==null) follow(id);
	else {
		if (flags.planets) {
			const hit = rig.pick(e.clientX,e.clientY,view.env.planets);
			if (hit) {
				let planet = hit.object;
				while (planet.parent !== view.env.root) planet = planet.parent;
				visit(planet);
				return;
			}
		}
		const p = rig.unproject(e.clientX,e.clientY);
		if (p) { overview = following = false; rig.moveTo(p,rig.distance*.44); }
	}
};
canvas.oncontextmenu = e=>{
	e.preventDefault();
	if (selected===null || sim.phase!=='planning') return;
	goal = rig.unproject(e.clientX,e.clientY)?.sub(view.shift);
	if (goal) sim.enqueue({id:selected,x:goal.x,z:goal.z});
	syncControls();
};
canvas.onwheel = e=>{
	e.preventDefault();
	overview = false;
	const distance = rig.goalDistance;
	rig.zoomBy(Math.exp(Math.sign(e.deltaY)*.18));
	// При приближении к далёкой орбите держим точку под курсором на месте.
	const anchor = !following && rig.unproject(e.clientX,e.clientY);
	if (anchor) rig.goal.addScaledVector(anchor.sub(rig.target),(distance-rig.goalDistance)/rig.distance);
};
function key(e) {
	if (lost || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
	if (e.code==='Escape') resetCamera();
	if (e.code==='KeyH') $('hide').click();
	if (e.code==='Space' && e.target.tagName!=='SELECT') { e.preventDefault(); $('pause').click(); }
}
function visibility() { last = 0; }
// Во время потери контекста сохраняются часы, команды и камера. GPU-запросы
// и представление принадлежат конкретному контексту.
function contextLost(event) {
	event.preventDefault();
	if (lost) return;
	lost = true;
	cancelAnimationFrame(frameId);
	drag = null;
	canvas.inert = $('hud').inert = true;
	clearTimeout(noticeTimer);
	$('notice').textContent = 'Ожидание восстановления WebGL';
	profiler.dispose();
	rig.target.sub(view.shift);
	rig.goal.sub(view.shift);
	view.dispose();
	view = null;
}
function contextRestored() {
	if (!lost) return;
	renderer.info.autoReset = false;
	profiler = new TF.FrameProfiler({renderer,capacity});
	view = createView(renderer,rig,sim,counts,flags);
	if (following && selected!==null) rig.follow(tracked);
	canvas.inert = $('hud').inert = lost = false;
	last = refresh = 0;
	render();
	notify('WebGL восстановлен');
	if (!manual) frameId = requestAnimationFrame(animate);
}
function dispose() {
	if (!sim) return;
	canvas.removeEventListener('webglcontextlost',contextLost);
	canvas.removeEventListener('webglcontextrestored',contextRestored);
	cancelAnimationFrame(frameId);
	clearTimeout(noticeTimer);
	removeEventListener('keydown',key);
	removeEventListener('resize',resize);
	document.removeEventListener('visibilitychange',visibility);
	for (const el of document.querySelectorAll('#hud button,#hud select,#hud input,#hide')) el.onclick = el.onchange = null;
	for (const el of labels) el.remove();
	labels.length = 0;
	canvas.onpointerdown = canvas.onpointermove = canvas.onpointerup = canvas.onpointercancel = null;
	canvas.ondblclick = canvas.oncontextmenu = canvas.onwheel = null;
	rig.follow(null);
	profiler.dispose();
	view?.dispose();
	sim.dispose();
	view = sim = null;
	renderer.dispose();
	delete window.__space;
}
canvas.addEventListener('webglcontextlost',contextLost);
canvas.addEventListener('webglcontextrestored',contextRestored);
addEventListener('keydown',key);
addEventListener('resize',resize);
document.addEventListener('visibilitychange',visibility);
resize();
configure(Object.hasOwn(presets,query.get('preset')) ? query.get('preset') : 'high');
render();
window.__space = {configure,toggle,stats,render,rig,renderer,dispose,get profiler(){ return profiler; },
	get sim(){ return sim; },get view(){ return view; },get selected(){ return selected; }};
if (!manual) frameId = requestAnimationFrame(animate);
