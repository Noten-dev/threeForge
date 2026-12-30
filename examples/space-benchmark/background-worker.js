import { createBackgroundModel } from './background-model.js';

let advance;
self.onmessage = ({ data: { init, tick } }) => {
	if (init) advance = createBackgroundModel(init);
	const start = performance.now();
	const value = advance(tick);
	self.postMessage({ tick, value, ms: performance.now() - start });
};
