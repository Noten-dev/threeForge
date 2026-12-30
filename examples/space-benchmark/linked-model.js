// Синтетическая сеть. Импульс одного узла меняет соседей только со следующего
// тика. Два буфера исключают зависимость результата от порядка обхода.
export function createLinkedModel({count,seed=1,snapshot=null,capture=0}) {
	if (!Number.isSafeInteger(count) || count<1) throw new RangeError('Размер сети');
	if (snapshot && (!(snapshot.nodes instanceof Uint32Array) || snapshot.nodes.length!==count ||
		!Number.isSafeInteger(snapshot.tick) || snapshot.tick<0 ||
		!Number.isSafeInteger(snapshot.events) || snapshot.events<0)) throw new TypeError('Снимок сети');
	let tick = snapshot?.tick ?? 0, events = snapshot?.events ?? 0;
	let nodes = snapshot ? snapshot.nodes.slice() :
		Uint32Array.from({length:count},(_,i)=>Math.imul(i+seed,0x9e3779b1));
	let next = new Uint32Array(count);
	return target=>{
		if (!Number.isSafeInteger(target) || target<tick) throw new RangeError('Тик сети');
		while (tick<target) {
			for (let i=0;i<count;i++) {
				const source = nodes[i ? i-1 : count-1];
				const pulse = source>>>28===0 ? (source | 1) : 0;
				if (pulse) events++;
				next[i] = Math.imul(nodes[i]^pulse,1664525)+1013904223;
			}
			const old = nodes;
			nodes = next;
			next = old;
			tick++;
		}
		let checksum = 0;
		for (const value of nodes) checksum = Math.imul(checksum^value,16777619)>>>0;
		const result = {tick,events,checksum};
		if (tick===capture) result.snapshot = {tick,events,nodes:nodes.slice()};
		return result;
	};
}
