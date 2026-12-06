import * as THREE from 'three';
import { modelBounds } from './model-scene.js';

const views = {
	iso: [1, 0.75, 1],
	front: [0, 0, 1],
	side: [1, 0, 0],
	top: [0, 1, 0]
};

export function createModelPreview(model, disposeModel) {
	let renderer;
	const dispose = () => {
		disposeModel();
		renderer?.dispose();
	};
	try {
		const bounds = modelBounds(model);
		const half = bounds.getSize(new THREE.Vector3()).multiplyScalar(0.5);
		const center = bounds.getCenter(new THREE.Vector3());
		if (bounds.isEmpty() || ![...half, ...center].every(Number.isFinite)) {
			throw new Error('Предпросмотр: не удалось вычислить конечные габариты');
		}

		renderer = new THREE.WebGLRenderer({ antialias: true });
		renderer.setSize(768, 768, false);
		renderer.toneMapping = THREE.ACESFilmicToneMapping;
		const gl = renderer.getContext();
		const scene = new THREE.Scene();
		scene.background = new THREE.Color(0x263244);
		const frameRoot = new THREE.Group();
		frameRoot.position.copy(center).negate();
		frameRoot.add(model);
		scene.add(frameRoot, new THREE.HemisphereLight(0xe4efff, 0x9d8b7b, 2));
		for (const [color, intensity, x, y, z] of [
			[0xffeddb, 3, 4, 6, 5], [0xbad5ff, 1.8, -4, 3, -5]
		]) {
			const light = new THREE.DirectionalLight(color, intensity);
			light.position.set(x, y, z);
			scene.add(light);
		}

		const camera = new THREE.OrthographicCamera();
		const radius = Math.max(half.length(), 1e-6);
		const right = new THREE.Vector3(), up = new THREE.Vector3();
		const extentAlong = v => Math.abs(v.x) * half.x + Math.abs(v.y) * half.y + Math.abs(v.z) * half.z;
		return {
			views: Object.keys(views),
			draw(view) {
				camera.position.fromArray(views[view]).setLength(2 * radius);
				camera.up.set(0, view === 'top' ? 0 : 1, view === 'top' ? -1 : 0);
				camera.lookAt(0, 0, 0);
				const frame = 1.15 * Math.max(extentAlong(right.set(1, 0, 0).applyQuaternion(camera.quaternion)),
					extentAlong(up.set(0, 1, 0).applyQuaternion(camera.quaternion)), radius * 0.01);
				camera.left = camera.bottom = -frame;
				camera.right = camera.top = frame;
				camera.near = radius * 0.01;
				camera.far = radius * 4;
				camera.updateProjectionMatrix();
				renderer.render(scene, camera);
				const error = gl.getError();
				if (error !== gl.NO_ERROR) throw new Error(`WebGL (${view}): ${error}`);
				return renderer.domElement.toDataURL('image/png');
			},
			dispose
		};
	} catch (error) {
		dispose();
		throw error;
	}
}
