import { createBackgroundModel } from './background-model.js';
import { createLinkedModel } from './linked-model.js';

let advance;
self.onmessage = ({ data: { init, tick } }) => {
	if (init) advance = init.linked ? createLinkedModel(init) : createBackgroundModel(init);
	const start = performance.now();
	const value = advance(tick);
	self.postMessage({ tick, value, ms: performance.now() - start });
};
