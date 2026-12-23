#!/usr/bin/env node
// Builds .cache/assets/warm-cache.ext4: a prewarmed `.blood` workspace store
// (compiled std + object cache) for the playground's fixed package, so the
// first `blood run` takes a couple of seconds instead of rebuilding everything
// inside the emulated guest.
//
// Needs .cache/assets/blood-toolchain.ext4, clang.ext4 and clang-libs.ext4.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ASSETS = resolve(ROOT, '.cache/assets');
const BUILD = resolve(ROOT, '.cache/build');
const OUT = resolve(ASSETS, 'warm-cache.ext4');
const TOOLCHAIN = resolve(ASSETS, 'blood-toolchain.ext4');
const CLANG = resolve(ASSETS, 'clang.ext4');
const CLANG_LIBS = resolve(ASSETS, 'clang-libs.ext4');

if (existsSync(OUT)) {
	console.log('✓ warm-cache.ext4 (cached)');
	process.exit(0);
}
for (const [name, path] of [
	['blood-toolchain.ext4', TOOLCHAIN],
	['clang.ext4', CLANG],
	['clang-libs.ext4', CLANG_LIBS],
]) {
	if (!existsSync(path)) {
		console.error(`missing ${name}: run npm run prepare-assets and npm run prepare-clang-assets first`);
		process.exit(1);
	}
}
mkdirSync(BUILD, { recursive: true });
const outDir = resolve(BUILD, 'warm-out');
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const { createKernel, fetchDistro, nodeFs } = await import('unkernel');
const distro = await fetchDistro('debian');
console.log('Booting Debian with the Blood + Clang images to prewarm .blood…');
const vm = await createKernel({
	distro,
	memoryMiB: 1024,
	disks: [
		{ kind: 'file', path: TOOLCHAIN, readOnly: true },
		{ kind: 'file', path: CLANG, readOnly: true },
		{ kind: 'file', path: CLANG_LIBS, readOnly: true },
	],
	mounts: { '/mnt/out': nodeFs(outDir) },
});

const PATH_ENV = {
	PATH: '/opt/clang/usr/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
};
async function exec(label, file, args, opts = {}) {
	const t = performance.now();
	const r = await vm.exec(file, args, {
		user: 'user',
		timeout: 300000,
		maxBuffer: 32 * 1024 * 1024,
		...opts,
	});
	console.log(`  [${label}] exit=${r.exitCode} (${((performance.now() - t) / 1000).toFixed(1)}s)`);
	if (r.exitCode !== 0) {
		console.error((r.stderr || r.stdout || '').slice(-2000));
		throw new Error(`guest step failed: ${label}`);
	}
	return r;
}

const setup = `set -e
mkdir -p /opt/blood /opt/clang/usr/lib/aarch64-linux-gnu
mount -o ro /dev/wdb /opt/blood
mount -o ro /dev/wdc /opt/clang
mount -o ro /dev/wdd /opt/clang/usr/lib/aarch64-linux-gnu
[ -e /usr/lib/gcc ] || ln -s /opt/clang/usr/lib/gcc /usr/lib/gcc
for f in /opt/clang/usr/lib/aarch64-linux-gnu/*; do b=\${f##*/}; if [ ! -e "/usr/lib/aarch64-linux-gnu/\$b" ] && [ ! -L "/usr/lib/aarch64-linux-gnu/\$b" ]; then ln -s "\$f" "/usr/lib/aarch64-linux-gnu/\$b"; fi; done`;
await exec('setup', 'sh', ['-c', setup], { user: 'root' });

await exec('write package', 'sh', ['-c', 'mkdir -p /home/user/pg && cat > /home/user/pg/package.blood'], {
	input: 'Package {\n    name: "playground"\n    version: "0.1.0"\n    entry: "pg.main"\n}\n',
});
await exec('write main', 'sh', ['-c', 'cat > /home/user/pg/main.blood'], {
	input:
		'namespace pg\n\npub fn main() needs { std.sys.Stdio } fails { std.sys.IoError } {\n' +
		'    let xs: Vec<u64> = [1, 2, 3]\n    let total: u64 = 0\n    for x in xs { total += x }\n' +
		'    std.sys.Stdio.write_out("sum = $total\\n")?\n}\n',
});
await exec('prewarm run', '/opt/blood/blood', ['run', '--dev'], {
	user: 'user',
	cwd: '/home/user/pg',
	env: PATH_ENV,
});
await exec(
	'tar .blood',
	'sh',
	['-c', 'tar -C /home/user/pg -cf /mnt/out/template-blood.tar .blood'],
	{ user: 'root' },
);

const tarPath = resolve(outDir, 'template-blood.tar');
const stage = resolve(BUILD, 'warm-stage');
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
run('tar', ['-xf', tarPath, '-C', stage]);
run('mke2fs', ['-q', '-t', 'ext4', '-d', stage, '-L', 'warm-cache', '-F', OUT, '112M']);
rmSync(stage, { recursive: true, force: true });
console.log(`\nWarm cache image is ready: ${OUT}  ${(statSync(OUT).size / 1048576).toFixed(1)} MiB`);
process.exit(0);

function run(cmd, args) {
	console.log(`$ ${cmd} ${args.join(' ')}`);
	const res = spawnSync(cmd, args, { stdio: 'inherit' });
	if (res.status !== 0) throw new Error(`${cmd} exited with ${res.status}`);
}
