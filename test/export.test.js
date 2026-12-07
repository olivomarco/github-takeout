import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { Octokit } from "@octokit/rest";
import { cloneCode } from "../lib/code.js";
import { setupFileStructure } from "../lib/file-structure.js";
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

test("saves only reusable settings in a private rc file", async t => {
  const directory = await temporaryDirectory(t);
  const file = path.join(directory, ".github-takeoutrc");
  const settings = {
    isOrg: false,
    username: "example",
    output: path.join(directory, "export"),
    features: ["code"],
    downloadAllBranches: true,
    sshHost: "github-test",
    sshIdentityFile: path.join(directory, "test-identity"),
    issueDownloadOption: [],
    releasesDownloadOption: [],
    downloadAllReleases: false,
    metaDownloadOption: [],
    metaDownloadOption2: [],
    shouldZip: "no",
    compression: "medium",
  };
  assert.equal(await loadSettings(file), undefined);
  await saveSettings({
    ...settings,
    auth: "discard-me",
    octokit: { toJSON() { throw new Error("Runtime client was serialized"); } },
    replaceOutput: true,
  }, file);
  assert.deepEqual(await loadSettings(file), settings);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), settings);
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  await saveSettings({ ...settings, username: "second" }, file);
  assert.equal((await loadSettings(file)).username, "second");
});

test("writes only the matching repository to each repo.json", async t => {
  const directory = await temporaryDirectory(t);
  const output = path.join(directory, "nested", "export");
  const repos = [{ name: "first", id: 1 }, { name: "second", id: 2 }];
  const config = {
    output, repos, replaceOutput: false,
    octokit: new Octokit({ auth: "fake-token-for-local-test" }),
  };

  await setupFileStructure(config);
  for (const repo of repos) {
    assert.deepEqual(JSON.parse(await readFile(path.join(output, repo.name, "repo.json"), "utf8")), repo);
  }
  await assert.rejects(() => setupFileStructure(config), { code: "EEXIST" });
  assert.equal((await stat(path.join(output, "first", "repo.json"))).isFile(), true);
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

test("clones through an SSH alias and passes an explicit key path intact", {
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

  const identity = path.join(directory, "key's local identity");
  for (const sshIdentityFile of [undefined, identity]) {
    const output = path.join(directory, sshIdentityFile ? "explicit" : "alias");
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
        output, sshHost: "github-test", sshIdentityFile, features: ["code"], downloadAllBranches: true,
      })}, { name: "example", ssh_url: "git@github.com:example/example.git" });
    `], { env });
    const args = JSON.parse(await readFile(log, "utf8"));
    assert.ok(args.includes("git@github-test"));
    assert.equal(args.includes("-i"), Boolean(sshIdentityFile));
    if (sshIdentityFile) assert.equal(args[args.indexOf("-i") + 1], identity);
  }
});
