import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import fs from "fs-extra";
import { cloneCode } from "./code.js";
import { all, Config } from "./common.js";
import { downloadIssues } from "./issues.js";
import { downloadRepoMetaData } from "./meta.js";
import { downloadReleases } from "./releases.js";
import { zipOutput } from "./zip.js";

async function removeStaging(directory: string) {
  await fs.remove(directory).catch(() => console.warn(`Could not remove temporary export at ${directory}`));
}

async function publishRepository(source: string, destination: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      try {
        await fs.rename(source, destination);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;

        const staging = await fs.mkdtemp(path.join(path.dirname(destination), ".takeout-"));
        try {
          const pending = path.join(staging, path.basename(destination));
          await fs.copy(source, pending, { preserveTimestamps: true });
          await fs.rename(pending, destination);
        } finally {
          await removeStaging(staging);
        }
      }
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESTALE") throw error;
      if (attempt === 3) {
        throw new Error(`The backup filesystem kept returning a stale file handle while writing ${destination}`, {
          cause: error,
        });
      }
      console.warn(`Stale file handle while writing ${destination}. Retrying (attempt ${attempt + 1} of 3).`);
      await setTimeout(250 * attempt);
    }
  }
}

export async function exportRepositories(config: Config, auth?: string) {
  const results = await all(
    config.repos.map(repo => async () => {
      try {
        const staging = await fs.mkdtemp(path.join(tmpdir(), "github-takeout-"));
        try {
          const localConfig = { ...config, output: staging, repos: [repo] };
          const folder = path.join(staging, repo.name);
          await fs.ensureDir(folder);
          await cloneCode(localConfig, repo, auth);
          await downloadIssues(localConfig, repo);
          await downloadReleases(localConfig, repo);
          await downloadRepoMetaData(localConfig, repo);
          await fs.outputJSON(path.join(folder, "repo.json"), repo);
          await zipOutput(localConfig);

          const artifact = config.shouldZip === "no" ? repo.name : `${repo.name}.${config.shouldZip}`;
          await publishRepository(path.join(staging, artifact), path.join(config.output, artifact));
          return true;
        } finally {
          await removeStaging(staging);
        }
      } catch (error) {
        console.error(`${repo.name}: Export failed. ${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
    }),
    5
  );
  return results.filter(success => !success).length;
}
