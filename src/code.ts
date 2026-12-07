import fs from "fs-extra";
import path from "path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Config, Repo } from "./common.js";

const git = promisify(execFile);

export const cloneCode = async (config: Config, { name, clone_url, ssh_url }: Repo) => {
  if (!config.features.includes("code")) {
    return;
  }

  let url = clone_url;
  let env = process.env;
  if (config.sshHost) {
    const prefix = "git@github.com:";
    if (!ssh_url?.startsWith(prefix)) throw new Error(`${name}: Missing GitHub SSH clone URL`);
    url = `git@${config.sshHost}:${ssh_url.slice(prefix.length)}`;
    if (config.sshIdentityFile) {
      // Git interprets GIT_SSH_COMMAND through a shell.
      const key = "'" + config.sshIdentityFile.replace(/'/g, "'\\''") + "'";
      env = { ...env, GIT_SSH_COMMAND: `ssh -o IdentitiesOnly=yes -i ${key}` };
    }
  }
  if (!url) throw new Error(`${name}: Missing Git clone URL`);

  console.log(`${name}: Cloning code...`);

  const repoPath = path.join(config.output, name, "code");
  console.log(`${name}: Cloning ${url} to ${repoPath}...`);
  await fs.ensureDir(repoPath);
  const branchArgs = config.downloadAllBranches ? [] : ["--single-branch"];
  await git("git", ["clone", ...branchArgs, "--", url, "."], { cwd: repoPath, env });
};
