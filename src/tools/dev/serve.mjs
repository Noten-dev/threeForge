/**
 * Мини-статик-сервер для демо threeForge (live preview).
 * Запуск: node src/tools/dev/serve.mjs [port]   (PORT=... тоже уважается)
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Корень репозитория: serve.mjs лежит в <root>/src/tools/dev (или <root>/tools/dev).
// Поднимаемся на два уровня и, если попали в src/ (новая раскладка), ещё на один.
let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
if (path.basename(root) === 'src') root = path.resolve(root, '..');
const port = Number(process.argv[2] || process.env.PORT || 8123);

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
	'.wasm': 'application/wasm', '.ico': 'image/x-icon'
};

export function createDevServer(directory = root) {
	const serverRoot = fs.realpathSync(directory);
	const outsideRoot = (file) => {
		const relative = path.relative(serverRoot, file);
		return relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative);
	};
	return http.createServer(async (req, res) => {
		let urlPath;
		try {
			urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
			if (urlPath.includes('\0')) throw new Error('NUL in path');
		} catch {
			res.writeHead(400); res.end('400 Bad Request'); return;
		}
		if (urlPath === '/') urlPath = '/examples/forge-showcase.html';
		const file = path.resolve(serverRoot, '.' + urlPath);
		if (outsideRoot(file)) { res.writeHead(403); res.end(); return; }
		try {
			// Проверяем также симлинки: файл должен оставаться внутри корня.
			const realFile = await fs.promises.realpath(file);
			if (outsideRoot(realFile)) { res.writeHead(403); res.end(); return; }
			const data = await fs.promises.readFile(realFile);
			res.writeHead(200, {
				'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
				'Cache-Control': 'no-store'
			});
			res.end(data);
		} catch {
			res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('404 ' + urlPath);
		}
	});
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	const server = createDevServer();
	server.listen(port, '0.0.0.0', () => console.log('serve: http://0.0.0.0:' + port + '/ (root ' + root + ')'));
}
