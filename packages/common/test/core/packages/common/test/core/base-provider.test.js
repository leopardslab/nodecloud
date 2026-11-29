const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const providerFile = path.resolve(__dirname, '../../core/base-provider.js');
const source = fs.readFileSync(providerFile, 'utf8');
const missingMessage =
	'Provider config file not found. Please create a config file in project root.';

function loadWithPaths(pathApi, cwd, configs) {
	const checked = [];
	const context = {
		process: { cwd: () => cwd },
		module: { exports: {} },
		require: name => {
			if (name === 'path') return pathApi;
			if (name === 'fs')
				return {
					existsSync: file => {
						checked.push(file);
						return Object.prototype.hasOwnProperty.call(
							configs,
							file
						);
					},
				};
			if (name === './providers-list') return ['aws'];
			if (Object.prototype.hasOwnProperty.call(configs, name))
				return configs[name];
			throw new Error('Unexpected require: ' + name);
		},
	};
	vm.runInNewContext(source, context, { filename: providerFile });
	return { Provider: context.module.exports, checked };
}

function config(marker) {
	return [
		{
			name: 'aws',
			tag: 'test',
			configPath: marker,
			plugin: value => value,
		},
	];
}

describe('provider config discovery', function() {
	it('loads the nearest parent config from a real nested working directory', function() {
		const root = fs.mkdtempSync(
			path.join(os.tmpdir(), 'nodecloud-config-')
		);
		const nested = path.join(root, 'scripts', 'nested');
		fs.mkdirSync(nested, { recursive: true });
		fs.writeFileSync(
			path.join(root, '.nc.config.js'),
			'module.exports = [{ name: "aws", tag: "test", configPath: "local-only", plugin: value => value }];'
		);
		try {
			const script =
				'const Provider = require(process.argv[1]); process.stdout.write(new Provider().test);';
			const result = spawnSync(
				process.execPath,
				['-e', script, providerFile],
				{ cwd: nested, encoding: 'utf8' }
			);
			assert.strictEqual(result.status, 0, result.stderr);
			assert.strictEqual(result.stdout, 'local-only');
		} finally {
			fs.unlinkSync(path.join(root, '.nc.config.js'));
			fs.rmdirSync(nested);
			fs.rmdirSync(path.dirname(nested));
			fs.rmdirSync(root);
		}
	});

	[
		[
			'POSIX',
			path.posix,
			'/project/scripts/nested',
			'/project/.nc.config.js',
		],
		[
			'Windows',
			path.win32,
			'C:\\project\\scripts\\nested',
			'C:\\project\\.nc.config.js',
		],
		[
			'UNC',
			path.win32,
			'\\\\server\\share\\project\\scripts',
			'\\\\server\\share\\project\\.nc.config.js',
		],
	].forEach(([name, pathApi, cwd, file]) => {
		it('finds ancestor configs on ' + name + ' paths', function() {
			const result = loadWithPaths(pathApi, cwd, {
				[file]: config('parent'),
			});
			assert.strictEqual(new result.Provider().test, 'parent');
			assert.strictEqual(result.checked[result.checked.length - 1], file);
		});
	});

	it('prefers the working directory config over an ancestor', function() {
		const result = loadWithPaths(path.posix, '/project/scripts', {
			'/project/scripts/.nc.config.js': config('nearest'),
			'/project/.nc.config.js': config('ancestor'),
		});
		assert.strictEqual(new result.Provider().test, 'nearest');
		assert.deepStrictEqual(result.checked, [
			'/project/scripts/.nc.config.js',
		]);
	});

	[
		['POSIX', path.posix, '/', '/.nc.config.js'],
		['Windows', path.win32, 'C:\\', 'C:\\.nc.config.js'],
	].forEach(([name, pathApi, cwd, file]) => {
		it('checks the ' + name + ' filesystem root once', function() {
			const result = loadWithPaths(pathApi, cwd, {
				[file]: config('root'),
			});
			assert.strictEqual(new result.Provider().test, 'root');
			assert.deepStrictEqual(result.checked, [file]);
		});
	});

	[
		[
			'POSIX',
			path.posix,
			'/project/scripts',
			[
				'/project/scripts/.nc.config.js',
				'/project/.nc.config.js',
				'/.nc.config.js',
			],
		],
		[
			'Windows',
			path.win32,
			'C:\\project',
			['C:\\project\\.nc.config.js', 'C:\\.nc.config.js'],
		],
	].forEach(([name, pathApi, cwd, expected]) => {
		it(
			'preserves the missing-config error and terminates on ' + name,
			function() {
				const configs = {};
				const checked = [];
				const probe = Object.create(pathApi);
				probe.join = (...args) => {
					const file = pathApi.join(...args);
					checked.push(file);
					return file;
				};
				assert.throws(
					() => loadWithPaths(probe, cwd, configs),
					error => error.message === missingMessage
				);
				assert.deepStrictEqual(checked, expected);
			}
		);
	});
});
