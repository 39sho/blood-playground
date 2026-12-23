#!/usr/bin/env node
// Builds the Clang 19 + lld toolchain disks used by `blood run`:
//   .cache/assets/clang.ext4        compiler binaries, headers, LLVM, GCC files (128 MiB)
//   .cache/assets/clang-libs.ext4   aarch64 shared libraries and CRT objects (280 MiB)
//
// The packages come from Debian trixie (aarch64): `clang` and `lld` with
// --no-install-recommends, resolved by apt inside a throwaway unkernel guest.
// Unneeded parts (libclang-19, sanitizer runtimes, binutils) are removed so each
// image stays under the 300 MB Cloudflare API upload limit for R2.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ASSETS = resolve(ROOT, '.cache/assets');
const BUILD = resolve(ROOT, '.cache/build');
const CLANG_IMAGE = resolve(ASSETS, 'clang.ext4');
const CLANG_LIBS_IMAGE = resolve(ASSETS, 'clang-libs.ext4');

mkdirSync(ASSETS, { recursive: true });
mkdirSync(BUILD, { recursive: true });

if (existsSync(CLANG_IMAGE) && existsSync(CLANG_LIBS_IMAGE)) {
	console.log('✓ clang images (cached)');
	process.exit(0);
}

function run(cmd, args, opts = {}) {
	console.log(`$ ${cmd} ${args.join(' ')}`);
	const res = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
	if (res.status !== 0) throw new Error(`${cmd} exited with ${res.status}`);
}

const { createKernel, fetchDistro, nodeFs, directBackend } = await import('unkernel');
const distro = await fetchDistro('debian');
const outDir = resolve(BUILD, 'clangroot');
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

console.log('Booting Debian with networking to install clang + lld (arm64)…');
const vm = await createKernel({
	distro,
	memoryMiB: 2048,
	net: directBackend(),
	mounts: { '/mnt/out': nodeFs(outDir) },
});

async function guest(label, cmd, timeout = 900000) {
	const t = performance.now();
	const r = await vm.exec('sh', ['-c', cmd], {
		user: 'root',
		timeout,
		maxBuffer: 128 * 1024 * 1024,
	});
	console.log(`  [${label}] exit=${r.exitCode} (${((performance.now() - t) / 1000).toFixed(1)}s)`);
	if (r.exitCode !== 0) {
		console.error((r.stderr || r.stdout || '').slice(-2000));
		throw new Error(`guest step failed: ${label}`);
	}
	return r;
}

await guest('apt-get update', 'DEBIAN_FRONTEND=noninteractive apt-get update 2>&1 | tail -4');
await guest('dpkg before', "dpkg-query -W -f='${Package}\\n' | sort > /tmp/before.txt");
await guest(
	'install clang lld',
	'DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends clang lld 2>&1 | tail -20',
);
await guest(
	'tar new packages',
	"dpkg-query -W -f='${Package}\\n' | sort > /tmp/after.txt; " +
		'comm -13 /tmp/before.txt /tmp/after.txt > /tmp/newpkgs.txt; ' +
		"xargs -r dpkg -L < /tmp/newpkgs.txt | sed 's#^/##' | grep -v '^$' | " +
		'while read -r p; do if [ -e "/$p" ] || [ -L "/$p" ]; then echo "$p"; fi; done | ' +
		'sort -u > /tmp/files.txt; ' +
		'tar -C / --no-recursion -cf /mnt/out/clang-root.tar -T /tmp/files.txt',
);

const tarPath = resolve(outDir, 'clang-root.tar');
const fsDir = resolve(BUILD, 'clangfs');
rmSync(fsDir, { recursive: true, force: true });
mkdirSync(fsDir, { recursive: true });
run('tar', ['-xf', tarPath, '-C', fsDir]);

// Trim what `blood run` does not need: libclang (C API), sanitizer runtimes
// and binutils. clang/ld.lld only need libclang-cpp, libLLVM, their transitive
// libraries, libstdc++/libgcc, libc dev files and the headers.
const libDir = resolve(fsDir, 'usr/lib/aarch64-linux-gnu');
const trimLibs = /^lib(clang-19\.so|asan\.so|tsan\.so|hwasan\.so|lsan\.so|ubsan\.so|gomp\.so|itm\.so|gprofng\.so|opcodes-|bfd-|ctf\.so|ctf-nobfd\.so)/;
for (const entry of readdirSync(libDir)) {
	if (trimLibs.test(entry)) rmSync(resolve(libDir, entry), { recursive: true, force: true });
}
const binDir = resolve(fsDir, 'usr/bin');
const binutils = new Set([
	'addr2line',
	'ar',
	'as',
	'c++filt',
	'elfedit',
	'gprof',
	'ld.bfd',
	'nm',
	'objcopy',
	'objdump',
	'ranlib',
	'readelf',
	'size',
	'strings',
	'strip',
]);
for (const entry of readdirSync(binDir)) {
	if (entry.startsWith('aarch64-linux-gnu-') || binutils.has(entry)) {
		rmSync(resolve(binDir, entry), { recursive: true, force: true });
	}
}

// Disk A: everything except the shared-library directory, which is the
// mount point for disk B.
const stageA = resolve(BUILD, 'clang-stage-a');
rmSync(stageA, { recursive: true, force: true });
mkdirSync(resolve(stageA, 'usr/lib/aarch64-linux-gnu'), { recursive: true });
for (const name of ['bin', 'include', 'share']) {
	cpSync(resolve(fsDir, 'usr', name), resolve(stageA, 'usr', name), { recursive: true, verbatimSymlinks: true });
}
for (const entry of readdirSync(resolve(fsDir, 'usr/lib'))) {
	if (entry === 'aarch64-linux-gnu') continue;
	cpSync(resolve(fsDir, 'usr/lib', entry), resolve(stageA, 'usr/lib', entry), {
		recursive: true,
		verbatimSymlinks: true,
	});
}
if (existsSync(resolve(fsDir, 'usr/libexec'))) {
	cpSync(resolve(fsDir, 'usr/libexec'), resolve(stageA, 'usr/libexec'), {
		recursive: true,
		verbatimSymlinks: true,
	});
}
if (existsSync(resolve(fsDir, 'etc'))) {
	cpSync(resolve(fsDir, 'etc'), resolve(stageA, 'etc'), { recursive: true, verbatimSymlinks: true });
}

// Disk B: the aarch64 shared libraries and CRT objects live at its root and
// are mounted at /opt/clang/usr/lib/aarch64-linux-gnu in the guest.
const stageB = resolve(BUILD, 'clang-stage-b');
rmSync(stageB, { recursive: true, force: true });
mkdirSync(stageB, { recursive: true });
cpSync(libDir, stageB, { recursive: true, verbatimSymlinks: true });

run('mke2fs', ['-q', '-t', 'ext4', '-d', stageA, '-L', 'clang-toolchain', '-F', CLANG_IMAGE, '128M']);
run('mke2fs', ['-q', '-t', 'ext4', '-d', stageB, '-L', 'clang-libs', '-F', CLANG_LIBS_IMAGE, '280M']);
rmSync(stageA, { recursive: true, force: true });
rmSync(stageB, { recursive: true, force: true });

console.log('\nClang images are ready in .cache/assets:');
for (const file of [CLANG_IMAGE, CLANG_LIBS_IMAGE]) {
	console.log(`  ${file}  ${(statSync(file).size / 1048576).toFixed(1)} MiB`);
}
process.exit(0);
