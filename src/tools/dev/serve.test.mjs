import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createDevServer } from './serve.mjs';

test('dev server handles invalid URLs and confines files to its root', async (t) => {
	const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'tf-server-'));
	t.after(() => fs.rm(temp, { recursive: true, force: true }));
	const root = path.join(temp, 'public');
	const sibling = path.join(temp, 'public-private');
	await fs.mkdir(path.join(root, 'examples'), { recursive: true });
	await fs.mkdir(sibling);
	await fs.writeFile(path.join(root, 'examples/forge-showcase.html'), 'showcase');
	await fs.writeFile(path.join(root, 'hello world.js'), 'export {};');
	await fs.writeFile(path.join(sibling, 'secret.txt'), 'private');
	await fs.symlink(sibling, path.join(root, 'escape'), 'dir');
	const server = createDevServer(root);
	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});
	t.after(() => new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve())));
	function request(urlPath) {
		return new Promise((resolve, reject) => {
			const req = http.get({ host: '127.0.0.1', port: server.address().port, path: urlPath }, res => {
				let body = '';
				res.setEncoding('utf8');
				res.on('data', chunk => { body += chunk; });
				res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
			});
			req.on('error', reject);
		});
	}
	for (const [urlPath, status, body] of [
		['/', 200, 'showcase'],
		['/%', 400],
		['/%E0%A4%A', 400],
		['/%00', 400],
		['/..%2fpublic-private/secret.txt', 403],
		['/escape/secret.txt', 403],
		['/missing.js', 404],
		['/hello%20world.js?cache=1', 200, 'export {};'],
		['/', 200, 'showcase'] // Сервер жив после некорректных запросов.
	]) {
		await t.test(urlPath, async () => {
			const response = await request(urlPath);
			assert.equal(response.status, status);
			if (body !== undefined) assert.equal(response.body, body);
			if (status !== 200) assert.ok(!response.body.includes('private'));
			if (urlPath.startsWith('/hello')) assert.match(response.headers['content-type'], /javascript/);
		});
	}
});
