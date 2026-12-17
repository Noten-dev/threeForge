// Release only GPU allocations. Three r186 replaces the renderer's caches on
// restore, but their old disposal listeners otherwise stay on live resources.
function releaseSceneBuffers(renderer, scene, viewScene) {
	const buffers = new Set(), materials = new Set();
	function collect(material) {
		if (materials.has(material)) return;
		materials.add(material);
		// Includes textures supplied by onBeforeCompile, not just material.map.
		const uniforms = renderer.properties.get(material).uniforms;
		for (const key in uniforms) {
			const texture = uniforms[key].value;
			if (texture?.isTexture && !texture.isRenderTargetTexture && !texture.isDepthTexture) buffers.add(texture);
		}
	}
	function visit(object) {
		if (object.isLight && object.castShadow) {
			const shadow = object.shadow;
			shadow.dispose();
			shadow.map = shadow.mapPass = null;
			// Even inactive moon and light slots need valid comparison samplers.
			shadow.needsUpdate = true;
		}
		if (object.isInstancedMesh) object.dispose();
		if (object.geometry) buffers.add(object.geometry);
		if (Array.isArray(object.material)) object.material.forEach(collect);
		else if (object.material) collect(object.material);
	}
	scene.traverse(visit);
	viewScene.traverse(visit);
	for (const buffer of buffers) buffer.dispose();
}

function showRecovery() {
	const dialog = document.createElement('dialog');
	dialog.setAttribute('aria-label', 'Восстановление WebGL');
	dialog.style.cssText = 'max-width:min(90vw,28rem);padding:1.5rem;background:#151c24;color:#fff;border:1px solid #8794a2;border-radius:8px;font:1rem/1.5 system-ui';
	const status = document.createElement('p');
	status.setAttribute('role', 'status');
	status.tabIndex = -1;
	status.autofocus = true;
	status.textContent = 'Связь с видеокартой прервана. Ждём восстановления WebGL. Прогресс сохранён в этой вкладке.';
	const restart = document.createElement('button');
	restart.type = 'button';
	restart.style.cssText = 'margin-top:1rem;padding:.6rem 1rem;background:#ffdc9b;color:#171c21;border:0;border-radius:4px;cursor:pointer;font:inherit';
	restart.textContent = 'Перезапустить со сбросом прогресса';
	restart.addEventListener('click', () => location.reload());
	dialog.addEventListener('cancel', event => event.preventDefault());
	dialog.addEventListener('keydown', event => event.stopPropagation());
	dialog.append(status, restart);
	document.body.append(dialog);
	dialog.showModal();
	return { dialog, status };
}

// Register after WebGLRenderer: its webglcontextrestored handler must rebuild
// Three's state before we draw. Never remount the world or replay user actions.
export function webglSession({ engine, input, viewScene, onLost, onRestored, createLighting }) {
	const { renderer, scene } = engine;
	const canvas = renderer.domElement;
	let overlay = null, lighting = null, running, ready;
	let observing = false, started = false;
	function observe() {
		if (observing) return;
		observing = true;
		canvas.addEventListener('webglcontextlost', lost);
		canvas.addEventListener('webglcontextrestored', restored);
		// The context could have been lost during async asset loading.
		if (renderer.getContext().isContextLost()) lost();
	}
	function lost(event) {
		event?.preventDefault();
		if (overlay) return;
		if (event) running = engine.running;
		engine.stop();
		window.__ready = false;
		input.setEnabled(false);
		if (document.pointerLockElement === canvas) input.unlockPointer();
		onLost?.();
		overlay = showRecovery();
		lighting?.dispose();
		lighting = null;
		releaseSceneBuffers(renderer, scene, viewScene);
	}
	function restored() {
		if (!overlay) return;
		try {
			if (started) {
				lighting = createLighting?.();
				// Draw now (also in manual mode) without advancing the simulation.
				engine.frame(0);
				const gl = renderer.getContext();
				const error = gl.getError();
				if (gl.isContextLost() || error !== gl.NO_ERROR) throw new Error(`WebGL error: ${error}`);
				if (running) engine.start();
				input.setEnabled(true);
				window.__ready = ready;
			}
			overlay.dialog.close();
			overlay.dialog.remove();
			overlay = null;
		} catch (error) {
			engine.stop();
			overlay.status.textContent = 'Не удалось восстановить изображение. Перезапустите страницу, чтобы начать заново.';
			console.error('WebGL: восстановление не удалось', error);
			return;
		}
		onRestored?.();
	}
	return {
		observe,
		start({ manual = false, usable = true } = {}) {
			running = !manual;
			ready = usable;
			started = true;
			observe();
			if (overlay) return;
			lighting = createLighting?.();
			if (manual) engine.frame(1 / 60);
			else engine.start();
			window.__ready = ready;
		},
		dispose() {
			observing = started = false;
			canvas.removeEventListener('webglcontextlost', lost);
			canvas.removeEventListener('webglcontextrestored', restored);
			engine.stop();
			lighting?.dispose();
			overlay?.dialog.remove();
			window.__ready = false;
		},
	};
}
