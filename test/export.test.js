import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { Octokit } from "@octokit/rest";
import { cloneCode } from "../lib/code.js";
import { setupFileStructure } from "../lib/file-structure.js";
import { exportRepositories } from "../lib/export-repositories.js";
import { openBackup } from "../lib/backup-manifest.js";
import { loadSettings, saveSettings } from "../lib/settings.js";
import { zipOutput } from "../lib/zip.js";

async function temporaryDirectory(t) {
  const directory = await mkdtemp(path.join(tmpdir(), "github-takeout-test-"));
  t.after(() => rm(directory, { force: true, recursive: true }));
  return directory;
}

test("the CLI starts through its entry point without contacting GitHub", () => {
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", `
    globalThis.fetch = () => { console.log("CLI started"); process.exit(0); };
    await import(${JSON.stringify(new URL("../lib/index.js", import.meta.url).href)});
  `], { encoding: "utf8", env: { ...process.env, GH_TOKEN: "startup-test" } });
  assert.equal(output.trim(), "CLI started");
});

test("exports ZIP and gzip-compressed TAR with hidden repository data", async t => {
  const output = await temporaryDirectory(t);
  for (const shouldZip of ["zip", "tar"]) {
    const name = `repo-${shouldZip}`;
    const source = path.join(output, name);
    await mkdir(path.join(source, ".git"), { recursive: true });
    await writeFile(path.join(source, ".git", "HEAD"), "ref: refs/heads/main\n");
    await zipOutput({ output, shouldZip, compression: "medium", repos: [{ name }] });

    const archive = await readFile(`${source}.${shouldZip}`);
    if (shouldZip === "zip") {
      assert.equal(archive.readUInt32LE(), 0x04034b50);
      assert.ok(archive.includes(".git/HEAD"));
    } else {
      const tar = gunzipSync(archive);
      assert.ok(tar.includes(".git/HEAD"));
      assert.ok(tar.includes("ref: refs/heads/main\n"));
    }
    await assert.rejects(() => stat(source), { code: "ENOENT" });
  }
});

test("saves the PAT and reusable settings in a private rc file", async t => {
  const directory = await temporaryDirectory(t);
  const file = path.join(directory, ".github-takeoutrc");
  const settings = {
    isOrg: false,
    username: "example",
    output: path.join(directory, "export"),
    features: ["code"],
    downloadAllBranches: true,
    sshHost: "github-test",
    issueDownloadOption: [],
    releasesDownloadOption: [],
    downloadAllReleases: false,
    metaDownloadOption: [],
    metaDownloadOption2: [],
    shouldZip: "no",
    compression: "medium",
  };
  assert.equal(await loadSettings(file), undefined);
  await writeFile(file, JSON.stringify({ ...settings, sshIdentityFile: "/old/key/path" }));
  assert.deepEqual(await loadSettings(file), { settings, token: undefined });
  await saveSettings({
    ...settings,
    auth: "discard-me",
    octokit: { toJSON() { throw new Error("Runtime client was serialized"); } },
    replaceOutput: true,
  }, "saved-pat", file);
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { ...settings, token: "saved-pat" });
  if (process.platform !== "win32") await chmod(file, 0o644);
  assert.deepEqual(await loadSettings(file), { settings, token: "saved-pat" });
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);

  const env = { ...process.env, HOME: directory, USERPROFILE: directory };
  delete env.GH_TOKEN;
  await saveSettings(settings, undefined, file);
  const runInterview = (responses) => execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import prompts from ${JSON.stringify(import.meta.resolve("prompts"))};
    import { interview } from ${JSON.stringify(new URL("../lib/interview.js", import.meta.url).href)};
    prompts.inject(${JSON.stringify(responses)});
    globalThis.fetch = async (input, options) => {
      const request = new Request(input, options);
      assert.equal(request.headers.get("authorization"), "token saved-pat");
      switch (new URL(request.url).pathname) {
        case "/rate_limit": return Response.json({rate: {remaining: 99, limit: 100}});
        case "/user": return Response.json({login: "example"});
        case "/user/repos": return Response.json([]);
        default: throw new Error("Unexpected request");
      }
    };
    const result = await interview();
    assert.equal(result.auth, "saved-pat");
    assert.equal(result.config.token, undefined);
    console.log("Reused PAT");
  `], { env, encoding: "utf8" });
  assert.match(runInterview(["saved-pat", true]), /Saved settings/);
  assert.deepEqual(await loadSettings(file), { settings, token: "saved-pat" });
  assert.match(runInterview([true]), /Reused PAT/);
});

test("writes only the matching repository to each repo.json", async t => {
  const directory = await temporaryDirectory(t);
  const output = path.join(directory, "nested", "export");
  const repos = [{ name: "first", id: 1 }, { name: "second", id: 2 }];
  const config = {
    output, repos, replaceOutput: false, features: [], shouldZip: "no",
    octokit: new Octokit({ auth: "fake-token-for-local-test" }),
  };

  await setupFileStructure(config);
  assert.deepEqual(await readdir(output), []);
  assert.equal(await exportRepositories(config), 0);
  for (const repo of repos) {
    assert.deepEqual(JSON.parse(await readFile(path.join(output, repo.name, "repo.json"), "utf8")), repo);
  }
  await assert.rejects(() => setupFileStructure(config), { code: "EEXIST" });
  assert.equal((await stat(path.join(output, "first", "repo.json"))).isFile(), true);
});

test("the CLI keeps Git off the backup destination and continues past a failed repository", {
  skip: process.platform === "win32",
}, async t => {
  const directory = await temporaryDirectory(t);
  const output = path.join(directory, "backup");
  const local = path.join(directory, "local");
  const repos = Array.from({ length: 7 }, (_, index) => {
    const name = `repo-${index}`;
    return { id: index + 1, name, clone_url: `https://github.com/example/${name}.git` };
  });
  await mkdir(local);
  await saveSettings({
    isOrg: false,
    username: "example",
    output,
    features: ["code"],
    downloadAllBranches: true,
    issueDownloadOption: [],
    releasesDownloadOption: [],
    downloadAllReleases: false,
    metaDownloadOption: [],
    metaDownloadOption2: [],
    shouldZip: "no",
    compression: "medium",
  }, "fixture-token", path.join(directory, ".github-takeoutrc"));
  await writeFile(path.join(directory, "git"), `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
if (path.relative(fs.realpathSync(process.env.TMPDIR), process.cwd()).startsWith("..")) {
  console.error("Stale file handle on backup mount");
  process.exit(128);
}
fs.mkdirSync(".git");
fs.writeFileSync(".git/HEAD", "snapshot");
fs.writeFileSync("README.md", "snapshot");
if (process.env.TEST_REQUIRE_UNATTENDED && process.env.GIT_TERMINAL_PROMPT !== "0") process.exit(1);
if (process.env.TEST_FAIL_CLONE && process.argv.includes("https://github.com/example/repo-0.git")) process.exit(128);
`, { mode: 0o700 });
  const env = {
    ...process.env,
    HOME: directory,
    TMPDIR: local,
    PATH: `${directory}${path.delimiter}${process.env.PATH}`,
  };
  const run = (args, { fail = false, unattended = false } = {}) => spawnSync(process.execPath, ["--input-type=module", "-e", `
    import prompts from ${JSON.stringify(import.meta.resolve("prompts"))};
    prompts.inject(process.env.TEST_REQUIRE_UNATTENDED ? [new Error("Unexpected prompt")] : [true]);
    globalThis.fetch = async (input, options) => {
      switch (new URL(new Request(input, options).url).pathname) {
        case "/rate_limit": return Response.json({rate: {remaining: 99, limit: 100}});
        case "/user": return Response.json({login: "example"});
        case "/user/repos": return Response.json(${JSON.stringify(repos)});
        default: throw new Error("Unexpected request");
      }
    };
    await import(${JSON.stringify(new URL("../lib/index.js", import.meta.url).href)});
  `, "--", ...args], {
    env: { ...env, TEST_FAIL_CLONE: fail ? "1" : "", TEST_REQUIRE_UNATTENDED: unattended ? "1" : "" },
    encoding: "utf8",
  });
  const result = run([], { fail: true });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /repo-0: Export failed/);
  assert.match(result.stdout, /Exported 6 of 7 repositories/);
  assert.deepEqual((await readdir(output)).sort(), [".github-takeout-manifest.json", ...repos.slice(1).map(repo => repo.name)]);
  assert.equal(await readFile(path.join(output, "repo-6", "code", ".git", "HEAD"), "utf8"), "snapshot");
  assert.equal(await readFile(path.join(output, "repo-6", "code", "README.md"), "utf8"), "snapshot");
  assert.deepEqual(await readdir(local), []);

  const cronOutput = path.join(directory, "cron-backup");
  await mkdir(cronOutput);
  const marker = path.join(cronOutput, "previous");
  await writeFile(marker, "previous backup");
  const flags = ["--non-interactive", "--output", cronOutput];

  const refused = run(flags, { unattended: true });
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /Use --replace/);

  const failed = run([...flags, "--replace"], { fail: true, unattended: true });
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /Kept the previous backup/);
  assert.deepEqual(await readdir(cronOutput), ["previous"]);
  assert.equal(await readFile(marker, "utf8"), "previous backup");

  const replaced = run([...flags, "--replace"], { unattended: true });
  assert.equal(replaced.status, 0, replaced.stderr);
  assert.match(replaced.stdout, /Exported 7 of 7 repositories/);
  assert.deepEqual((await readdir(cronOutput)).sort(), [".github-takeout-manifest.json", ...repos.map(repo => repo.name)]);
  assert.equal((await loadSettings(path.join(directory, ".github-takeoutrc"))).settings.output, output);
  assert.equal((await readdir(directory)).some(name => name.startsWith(".github-takeout-")), false);
});

test("waits for the clone and honors the branch selection", async t => {
  const directory = await temporaryDirectory(t);
  const source = path.join(directory, "source");
  const runGit = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

  runGit(directory, "init", "-b", "main", source);
  await writeFile(path.join(source, "README.md"), "snapshot");
  runGit(source, "add", "README.md");
  runGit(source, "-c", "user.name=Takeout Test", "-c", "user.email=test@example.com", "commit", "-m", "snapshot");
  runGit(source, "branch", "side");

  const repo = { name: "example", clone_url: source };
  for (const downloadAllBranches of [false, true]) {
    const output = path.join(directory, downloadAllBranches ? "all" : "default");
    await cloneCode({ output, downloadAllBranches, features: ["code"] }, repo);
    const clone = path.join(output, repo.name, "code");
    assert.equal(await readFile(path.join(clone, "README.md"), "utf8"), "snapshot");
    const branches = runGit(clone, "branch", "--remotes", "--format=%(refname:short)").split("\n");
    assert.equal(branches.includes("origin/side"), downloadAllBranches);
  }
});

test("incremental exports pull changed repositories and prune only when requested", async t => {
  const directory = await temporaryDirectory(t);
  const output = path.join(directory, "backup");
  const settings = {
    isOrg: false,
    username: "example",
    output,
    features: ["code"],
    downloadAllBranches: true,
    issueDownloadOption: [],
    releasesDownloadOption: [],
    downloadAllReleases: false,
    metaDownloadOption: [],
    metaDownloadOption2: [],
    shouldZip: "no",
    compression: "medium",
  };
  await saveSettings(settings, "fixture-token", path.join(directory, ".github-takeoutrc"));

  const runGit = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const commit = async (repo, content) => {
    await writeFile(path.join(repo.clone_url, "README.md"), content);
    runGit(repo.clone_url, "add", "README.md");
    runGit(repo.clone_url, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", content);
  };
  const createRepo = async (id, name) => {
    const clone_url = path.join(directory, `source-${name}`);
    runGit(directory, "init", "-b", "main", clone_url);
    const repo = { id, name, clone_url, default_branch: "main", pushed_at: "2026-01-01", updated_at: "2026-01-01" };
    await commit(repo, "initial");
    return repo;
  };
  const active = await createRepo(1, "active");
  const removed = await createRepo(2, "removed");
  const added = await createRepo(3, "added");
  runGit(active.clone_url, "branch", "retired");
  const run = (repos, ...flags) => spawnSync(process.execPath, ["--input-type=module", "-e", `
    globalThis.fetch = async (input, options) => {
      switch (new URL(new Request(input, options).url).pathname) {
        case "/rate_limit": return Response.json({rate: {remaining: 99, limit: 100}});
        case "/user": return Response.json({login: "example"});
        case "/user/repos": return Response.json(${JSON.stringify(repos)});
        default: throw new Error("Unexpected request");
      }
    };
    await import(${JSON.stringify(new URL("../lib/index.js", import.meta.url).href)});
  `, "--", "--non-interactive", ...flags], {
    env: { ...process.env, HOME: directory, USERPROFILE: directory, GH_TOKEN: "" }, encoding: "utf8",
  });

  const baseline = run([active, removed]);
  assert.equal(baseline.status, 0, baseline.stderr);
  await writeFile(path.join(output, "unmanaged.txt"), "keep");
  await commit(active, "updated");
  runGit(active.clone_url, "branch", "-D", "retired");
  const current = [{ ...active, pushed_at: "2026-01-02" }, added];

  const incremental = run(current, "--incremental");
  assert.equal(incremental.status, 0, incremental.stderr);
  assert.match(incremental.stdout, /active: Pulling changes/);
  const code = path.join(output, "active", "code");
  assert.equal(await readFile(path.join(code, "README.md"), "utf8"), "updated");
  assert.equal(await readFile(path.join(output, "added", "code", "README.md"), "utf8"), "initial");
  assert.equal((await stat(path.join(output, "removed"))).isDirectory(), true);
  assert.match(runGit(code, "branch", "-r"), /origin\/retired/);
  const skipped = run(current, "--incremental");
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stdout, /active: Unchanged/);

  await assert.rejects(() => openBackup({ ...settings, prune: true }, "other-token", true), /same GitHub credential/);
  await assert.rejects(() => openBackup({ ...settings, downloadAllBranches: false }, "fixture-token", true), /settings differ/);
  const pruned = run(current, "--incremental", "--prune");
  assert.equal(pruned.status, 0, pruned.stderr);
  await assert.rejects(stat(path.join(output, "removed")), { code: "ENOENT" });
  assert.doesNotMatch(runGit(code, "branch", "-r"), /origin\/retired/);
  assert.equal(await readFile(path.join(output, "unmanaged.txt"), "utf8"), "keep");
});

test("clones through an SSH alias using existing SSH configuration", {
  skip: process.platform === "win32",
}, async t => {
  const directory = await temporaryDirectory(t);
  const source = path.join(directory, "source");
  execFileSync("git", ["init", "--bare", source]);

  const log = path.join(directory, "ssh-arguments.json");
  await writeFile(path.join(directory, "ssh"), `#!/usr/bin/env node
const { writeFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
writeFileSync(process.env.TEST_SSH_LOG, JSON.stringify(process.argv.slice(2)));
const result = spawnSync("git", ["upload-pack", process.env.TEST_SSH_REPO], { stdio: "inherit" });
process.exit(result.status ?? 1);
`, { mode: 0o700 });

  const env = {
    ...process.env,
    PATH: `${directory}${path.delimiter}${process.env.PATH}`,
    GIT_SSH_VARIANT: "ssh",
    TEST_SSH_LOG: log,
    TEST_SSH_REPO: source,
  };
  delete env.GIT_SSH;
  delete env.GIT_SSH_COMMAND;
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { cloneCode } from ${JSON.stringify(new URL("../lib/code.js", import.meta.url).href)};
    await cloneCode(${JSON.stringify({
      output: path.join(directory, "export"), sshHost: "github-test", features: ["code"], downloadAllBranches: true,
    })}, { name: "example", ssh_url: "git@github.com:example/example.git" }, "fixture-token");
  `], { env });
  const args = JSON.parse(await readFile(log, "utf8"));
  assert.ok(args.includes("git@github-test"));
  assert.equal(args.includes("-i"), false);
});

test("retries a stale clone in a clean directory and keeps the PAT out of Git arguments", {
  skip: process.platform === "win32",
}, async t => {
  const directory = await temporaryDirectory(t);
  const log = path.join(directory, "git-arguments.json");
  await writeFile(path.join(directory, "git"), `#!/usr/bin/env node
const { existsSync, writeFileSync } = require("node:fs");
if (!existsSync(process.env.TEST_GIT_LOG)) {
  writeFileSync(process.env.TEST_GIT_LOG, "");
  writeFileSync("partial-clone", "");
  console.error("error: chmod on .git/config.lock failed: Stale file handle");
  process.exit(128);
}
if (existsSync("partial-clone")) process.exit(1);
writeFileSync("complete-clone", "");
writeFileSync(process.env.TEST_GIT_LOG, JSON.stringify({
  args: process.argv.slice(2),
  auth: process.env.GITHUB_TAKEOUT_AUTH_HEADER,
}));
`, { mode: 0o700 });
  const env = {
    ...process.env,
    PATH: `${directory}${path.delimiter}${process.env.PATH}`,
    TEST_GIT_LOG: log,
  };
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { cloneCode } from ${JSON.stringify(new URL("../lib/code.js", import.meta.url).href)};
    await cloneCode(${JSON.stringify({ output: directory, features: ["code"] })},
      { name: "example", clone_url: "https://github.com/example/example.git" }, "fixture-token");
  `], { env });
  const { args, auth } = JSON.parse(await readFile(log, "utf8"));
  assert.deepEqual(args, [
    "--config-env=http.https://github.com/.extraHeader=GITHUB_TAKEOUT_AUTH_HEADER",
    "clone", "--single-branch", "--", "https://github.com/example/example.git", ".",
  ]);
  assert.equal(auth, `Authorization: Basic ${Buffer.from("x-access-token:fixture-token").toString("base64")}`);
  assert.deepEqual(await readdir(path.join(directory, "example", "code")), ["complete-clone"]);
  assert.equal((await readdir(directory)).some(name => name.startsWith(".clone-")), false);
});
