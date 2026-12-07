import fs from "fs-extra";
import path from "path";
import { execFile } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { Config, Repo } from "./common.js";

const git = promisify(execFile);

export const cloneCode = async (config: Config, { name, clone_url, ssh_url }: Repo, auth?: string, update = false) => {
  if (!config.features.includes("code")) {
    return;
  }

  let url = clone_url;
  if (config.sshHost) {
    const prefix = "git@github.com:";
    if (!ssh_url?.startsWith(prefix)) throw new Error(`${name}: Missing GitHub SSH clone URL`);
    url = `git@${config.sshHost}:${ssh_url.slice(prefix.length)}`;
  }
  if (!url) throw new Error(`${name}: Missing Git clone URL`);

  const repoPath = path.join(config.output, name, "code");
  await fs.ensureDir(path.dirname(repoPath));
  const branchArgs = config.downloadAllBranches ? [] : ["--single-branch"];
  let env = config.nonInteractive
    ? { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS_REQUIRE: "never" }
    : process.env;
  if (config.nonInteractive && config.sshHost) {
    const ssh = env.GIT_SSH_COMMAND || "ssh";
    env.GIT_SSH_COMMAND = `${ssh} -o BatchMode=yes`;
  }
  const gitOptions = config.nonInteractive ? ["-c", "credential.interactive=false"] : [];
  if (auth && url.startsWith("https://github.com/")) {
    const credentials = Buffer.from(`x-access-token:${auth}`).toString("base64");
    gitOptions.unshift("--config-env=http.https://github.com/.extraHeader=GITHUB_TAKEOUT_AUTH_HEADER");
    env = { ...env, GITHUB_TAKEOUT_AUTH_HEADER: `Authorization: Basic ${credentials}` };
  }

  if (update && await fs.pathExists(repoPath)) {
    const { stdout: origin } = await git("git", ["config", "--get", "remote.origin.url"], { cwd: repoPath, env });
    const head = await git("git", ["rev-parse", "--verify", "HEAD"], { cwd: repoPath, env })
      .catch((error: { code?: number }) => {
        if (error.code !== 128) throw error;
      });
    if (origin.trim() === url && head) {
      console.log(`${name}: Pulling changes...`);
      await git(
        "git",
        [...gitOptions, "pull", "--ff-only", config.prune ? "--prune" : "--no-prune", "origin"],
        { cwd: repoPath, env }
      );
      return;
    }
    await fs.remove(repoPath);
  }

  console.log(`${name}: Cloning ${url} to ${repoPath}...`);
  for (let attempt = 1; ; attempt++) {
    let staging: string | undefined;
    try {
      staging = await fs.mkdtemp(path.join(config.output, ".clone-"));
      await git("git", [...gitOptions, "clone", ...branchArgs, "--", url, "."], { cwd: staging, env });
      await fs.rename(staging, repoPath);
      return;
    } catch (error) {
      if (staging) {
        await fs.remove(staging).catch(() => console.warn(`${name}: Could not remove incomplete clone at ${staging}`));
      }
      if (!(error instanceof Error)) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ESTALE" && !/stale file handle/i.test(error.message)) throw error;
      if (attempt === 3) {
        throw new Error(
          `${name}: Stale file handle while cloning to ${repoPath}. Check the output filesystem or choose another output directory.`,
          { cause: error }
        );
      }
      console.warn(`${name}: Stale file handle. Retrying clone (attempt ${attempt + 1} of 3).`);
      await setTimeout(250 * attempt);
    }
  }
};
