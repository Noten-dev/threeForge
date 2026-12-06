// The scene and each zone own a separate LIFO stack, including during build.
export function createScope(onError) {
	const cleanups = [];
	let disposed = false;

	function run(cleanup) {
		try { cleanup(); } catch (error) { onError(error); }
	}

	function defer(cleanup) {
		if (disposed) run(cleanup);
		else cleanups.push(cleanup);
	}

	return {
		get disposed() { return disposed; },
		defer,
		own(resource) {
			defer(() => resource.dispose());
			return resource;
		},
		add(parent, object) {
			parent.add(object);
			defer(() => object.removeFromParent());
			return object;
		},
		listen(target, type, listener, options) {
			target.addEventListener(type, listener, options);
			defer(() => target.removeEventListener(type, listener, options));
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			while (cleanups.length) run(cleanups.pop());
		}
	};
}
