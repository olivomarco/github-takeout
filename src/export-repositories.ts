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
import { backupEntry, BackupEntry } from "./backup-manifest.js";
import { replaceDirectory } from "./file-structure.js";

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

export async function exportRepositories(config: Config, auth?: string, entries = new Map<string, BackupEntry>()) {
  const results = await all(
    config.repos.map(repo => async () => {
      try {
        const key = repo.name.toLowerCase();
        const previous = config.incremental ? entries.get(key) : undefined;
        const entry = backupEntry(repo);
        const destination = path.join(config.output, previous?.name ?? repo.name);
        const existing = config.incremental ? await fs.lstat(destination).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        }) : undefined;
        const metadata = existing?.isDirectory() ? await fs.readJson(path.join(destination, "repo.json")) : undefined;
        if (existing && (!metadata || (metadata.id !== previous?.id && metadata.id !== entry.id))) {
          throw new Error(`Existing folder is not managed by this backup: ${destination}`);
        }
        const update = Boolean(existing && metadata.id === entry.id);
        const keepClone = update && metadata.default_branch === entry.defaultBranch;
        if (existing && !update && !config.prune) {
          throw new Error(`A different GitHub repository now uses the name ${repo.name}. Use --prune to replace it.`);
        }
        if (keepClone && !config.prune && config.features.length === 1 && config.features[0] === "code" &&
            entry.pushedAt && entry.updatedAt &&
            previous?.pushedAt === entry.pushedAt && previous.updatedAt === entry.updatedAt &&
            await fs.pathExists(path.join(destination, "code", ".git"))) {
          console.log(`${repo.name}: Unchanged.`);
          return true;
        }

        const staging = await fs.mkdtemp(path.join(tmpdir(), "github-takeout-"));
        try {
          const localConfig = { ...config, output: staging, repos: [repo] };
          const folder = path.join(staging, repo.name);
          if (update) {
            await fs.copy(destination, folder, { preserveTimestamps: true });
            if (!keepClone) await fs.remove(path.join(folder, "code"));
            if (config.prune) {
              for (const feature of ["issues", "releases"]) {
                if (config.features.includes(feature)) await fs.remove(path.join(folder, feature));
              }
            }
          } else {
            await fs.ensureDir(folder);
          }
          await cloneCode(localConfig, repo, auth, keepClone);
          await downloadIssues(localConfig, repo);
          await downloadReleases(localConfig, repo);
          await downloadRepoMetaData(localConfig, repo);
          await fs.outputJSON(path.join(folder, "repo.json"), repo);
          await zipOutput(localConfig);

          const artifact = config.shouldZip === "no" ? repo.name : `${repo.name}.${config.shouldZip}`;
          const source = path.join(staging, artifact);
          if (existing) {
            await replaceDirectory(destination, async next => {
              await publishRepository(source, next);
              return true;
            });
          } else {
            await publishRepository(source, path.join(config.output, artifact));
          }
          entries.set(key, { ...entry, name: previous?.name && existing ? previous.name : entry.name });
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
