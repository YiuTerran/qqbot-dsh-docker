// Run inside an existing image with the current adapter. Verifies the 0.5.6
// patch pass is idempotent and that an incomplete marked state fails closed
// without writing any adapter file. Historical profile upgrades are covered by
// test-runtime-upgrade.sh against real published images.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const sourceDist = process.env.QQBOT_ADAPTER_DIST;
const integration = sourceDist ? test : test.skip;
const enforcer = process.env.QQBOT_ENFORCER_SCRIPT ?? '/usr/local/lib/enforce-chat-only.mjs';

async function run(script, args = []) {
    return execute(process.execPath, [script, ...args], { timeout: 30_000, maxBuffer: 256 * 1024 });
}

async function isolatedAdapter(t) {
    const temporary = await mkdtemp(join(tmpdir(), 'qqbot-recovery-upgrade-'));
    t.after(() => rm(temporary, { recursive: true, force: true }));
    const copiedDist = join(temporary, 'lib');
    await cp(resolve(sourceDist), copiedDist, { recursive: true });
    await cp(join(dirname(resolve(sourceDist)), 'package.json'), join(temporary, 'package.json'));
    return copiedDist;
}

async function hashes(root, relative = '') {
    const result = {};
    const entries = await readdir(join(root, relative), { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
        const name = join(relative, entry.name);
        if (entry.isDirectory()) Object.assign(result, await hashes(root, name));
        else if (entry.isSymbolicLink()) result[name] = `symlink:${await readlink(join(root, name))}`;
        else result[name] = createHash('sha256').update(await readFile(join(root, name))).digest('hex');
    }
    return result;
}

integration('current adapter passes the patch twice without changing file hashes', async (t) => {
    const lib = await isolatedAdapter(t);
    const before = await hashes(lib);
    await run(enforcer, [lib]);
    assert.deepEqual(await hashes(lib), before, 'already-current adapter must be unchanged');
    await run(enforcer, [lib]);
    assert.deepEqual(await hashes(lib), before, 'second patch pass must be idempotent');
});

integration('an incomplete marked reset branch fails closed without writing files', async (t) => {
    const lib = await isolatedAdapter(t);
    const path = join(lib, 'session/session-manager.js');
    const source = await readFile(path, 'utf8');
    assert.ok(source.includes('record !== recoveryOptions.expectedRecord'));
    await writeFile(path, source.replace('record !== recoveryOptions.expectedRecord', 'false'));
    const before = await hashes(lib);
    await assert.rejects(run(enforcer, [lib]), /strict automatic session reset|strict SessionManager|strict expected record guard/iu);
    assert.deepEqual(await hashes(lib), before, 'a rejected patch pass must not write any adapter file');
});

integration('an altered bootstrap capability assertion fails closed without writing files', async (t) => {
    const lib = await isolatedAdapter(t);
    const path = join(lib, 'gateway/bootstrap.js');
    const source = await readFile(path, 'utf8');
    assert.ok(source.includes("toolSchemas: ctx.get('tools')?.getAll?.() ?? [],"));
    await writeFile(path, source.replace("toolSchemas: ctx.get('tools')?.getAll?.() ?? [],", 'toolSchemas: [],'));
    const before = await hashes(lib);
    await assert.rejects(run(enforcer, [lib]), /status effective tool schemas|expected one matching location/iu);
    assert.deepEqual(await hashes(lib), before, 'a rejected patch pass must not write any adapter file');
});
