/** Два хода синтетической сети. Проверяем каждый узел, включая перезапуск Worker. */
import assert from 'node:assert/strict';
import {cpus} from 'node:os';
import {inBrowser,openSpace} from './space-browser.mjs';
import {turnTicks} from '../../../examples/space-benchmark/battle.js';

const result = await inBrowser({width:800,height:450},async({page,url,version})=>{
	await openSpace(page,url,'manual&preset=low');
	const runs = await page.evaluate(async ticks=>{
		__space.dispose();
		const {SimulationWorker} = await import('/src/threeForge.js');
		const {createLinkedModel} = await import('/examples/space-benchmark/linked-model.js');
		const url = new URL('./space-benchmark/background-worker.js',location.href);
		const frame = ()=>new Promise(requestAnimationFrame);
		const runs = [];
		for (const count of [10000,50000]) {
			const init = {count,seed:42,linked:true,capture:ticks};
			const reference = createLinkedModel(init);
			// Контрольный прогон без объединения запросов, вне измеряемого интервала.
			let mid;
			for (let i=1;i<=ticks;i++) mid = reference(i);
			const last = createLinkedModel({...init,capture:2*ticks})(2*ticks);
			let snapshot;
			const turns = [];
			for (const turn of [1,2]) {
				const target = ticks*turn;
				const bridge = new SimulationWorker({url,init:{...init,capture:target,snapshot},fallback:createLinkedModel});
				try {
					const lag = [];
					const start = performance.now();
					for (let tick=target-ticks+1;tick<=target;tick++) {
						await frame();
						lag.push(bridge.stats.pending);
						bridge.advanceTo(tick);
					}
					const sent = performance.now(), pendingAtEnd = bridge.stats.pending;
					while (bridge.stats.pending && performance.now()-sent<10000) await frame();
					const {status,value,pending} = bridge.stats;
					if (status!=='worker' || pending) throw new Error('Фоновый расчёт не завершён');
					const finished = performance.now();
					const expected = turn===1 ? mid : last;
					snapshot = value.snapshot;
					if (snapshot.tick!==target || snapshot.events!==expected.events ||
						snapshot.nodes.length!==count || !snapshot.nodes.every((v,i)=>v===expected.snapshot.nodes[i])) {
						throw new Error('Результаты расчёта сети расходятся');
					}
					lag.sort((a,b)=>a-b);
					turns.push({target,checksum:value.checksum,events:value.events,pendingAtEnd,
						beforeSubmit:{p95:lag[Math.ceil(.95*ticks)-1],max:lag.at(-1)},
						submitMs:sent-start,waitMs:finished-sent});
				} finally { bridge.dispose(); }
			}
			// Амортизируем округление часов. Копии памяти без IndexedDB и сообщений.
			const copies = 64;
			const start = performance.now();
			let saved;
			for (let i=0;i<copies;i++) saved = structuredClone(snapshot);
			const split = performance.now();
			let resumed;
			for (let i=0;i<copies;i++) resumed = createLinkedModel({...init,snapshot:saved});
			const end = performance.now();
			if (resumed(2*ticks).checksum!==last.checksum) throw new Error('Ошибка восстановления');
			runs.push({count,turns,nodeBytes:snapshot.nodes.byteLength,copies,
				copyMs:(split-start)/copies,restoreMs:(end-split)/copies});
		}
		return runs;
	},turnTicks);
	assert.equal(runs.length,2);
	return {schema:1,chromium:version,cpu:cpus()[0]?.model,turnTicks,seed:42,runs};
});
console.log(JSON.stringify(result,null,2));
