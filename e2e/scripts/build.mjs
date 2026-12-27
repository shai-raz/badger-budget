// Builds the API and the web bundles for the E2E suite. Skipped entirely with E2E_SKIP_BUILD=1.
// Builds a and b are the current code, copied out one at a time so turbo's cache cannot replay A for B (B uses
// `pnpm --filter web generate` directly). Build b is left in apps/web/.output. The old build is the last release
// before this change (OLD_COMMIT), built in a temporary worktree and cached under e2e/.builds/old; a second run reuses
// it without building.
import { execSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.E2E_SKIP_BUILD === "1") {
    console.log("E2E_SKIP_BUILD=1: reusing the builds in e2e/.builds");
    process.exit(0);
}

// v0.22.0: the release every installed app is on before this change. Its service worker has no update-flow marker.
const OLD_COMMIT = "e7c21f20c1";

const e2eDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const rootDir = resolve(e2eDir, "..");
const webOutput = join(rootDir, "apps/web/.output/public");
const buildsDir = join(e2eDir, ".builds");
const oldBuildDir = join(buildsDir, "old");
// The commit the cached old build was made from; a different one means the cache is stale.
const oldCommitFile = join(buildsDir, "old.commit");

const run = (command, cwd = rootDir, env = process.env) => execSync(command, { cwd, env, stdio: "inherit" });

/** Copies the generated public output to e2e/.builds/<name> and returns the nuxt build id it contains. */
function snapshot(name) {
    const target = join(buildsDir, name);
    rmSync(target, { recursive: true, force: true });
    cpSync(webOutput, target, { recursive: true });
    return buildIdOf(target);
}

const buildIdOf = (dir) => JSON.parse(readFileSync(join(dir, "_nuxt/builds/latest.json"), "utf8")).id;

/** Builds the web app at OLD_COMMIT in a temporary worktree and caches its public output. */
function buildOld() {
    if (existsSync(oldBuildDir) && existsSync(oldCommitFile) && readFileSync(oldCommitFile, "utf8") === OLD_COMMIT) {
        console.log(`E2E old build ${OLD_COMMIT} is cached in ${oldBuildDir}`);
        return;
    }
    const worktree = mkdtempSync(join(tmpdir(), `badger-e2e-${OLD_COMMIT}-`));
    let added = false;
    try {
        run(`git worktree add --detach "${worktree}" ${OLD_COMMIT}`);
        added = true;
        // LEFTHOOK=0: the worktree must not install git hooks into the shared repository.
        const env = { ...process.env, LEFTHOOK: "0" };
        run("pnpm install --frozen-lockfile", worktree, env);
        run("pnpm turbo run generate --filter=web", worktree, env);
        rmSync(oldBuildDir, { recursive: true, force: true });
        cpSync(join(worktree, "apps/web/.output/public"), oldBuildDir, { recursive: true });
        writeFileSync(oldCommitFile, OLD_COMMIT);
    } finally {
        if (added) run(`git worktree remove --force "${worktree}"`);
        rmSync(worktree, { recursive: true, force: true });
    }
}

run("pnpm turbo run build --filter=api");
run("pnpm turbo run generate --filter=web");
const idA = snapshot("a");

run("pnpm --filter web generate");
const idB = snapshot("b");

if (idA === idB) {
    throw new Error(`E2E builds A and B have the same nuxt build id (${idA}); the upgrade scenario needs two builds`);
}

buildOld();
const idOld = buildIdOf(oldBuildDir);
if (idOld === idA || idOld === idB) {
    throw new Error(`the old E2E build (${idOld}) has the same nuxt build id as a or b`);
}
console.log(`E2E builds ready: a=${idA} b=${idB} old=${idOld}`);
