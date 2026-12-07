import { createHash } from "node:crypto";
import path from "node:path";
import fs from "fs-extra";
import type { Config, Repo } from "./common.js";

const filename = ".github-takeout-manifest.json";

export interface BackupEntry {
  id: number;
  name: string;
  pushedAt?: string | null;
  updatedAt?: string | null;
  defaultBranch?: string;
}

export function backupEntry(repo: Repo): BackupEntry {
  return {
    id: repo.id, name: repo.name, pushedAt: repo.pushed_at, updatedAt: repo.updated_at, defaultBranch: repo.default_branch,
  };
}

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function configuration(config: Config) {
  return hash(JSON.stringify([
    config.isOrg, config.username.toLowerCase(), [...config.features].sort(), config.downloadAllBranches,
    config.sshHost, [...config.issueDownloadOption].sort(), [...config.releasesDownloadOption].sort(),
    config.downloadAllReleases, [...config.metaDownloadOption].sort(), [...config.metaDownloadOption2].sort(),
    config.shouldZip, config.compression,
  ]));
}

export async function openBackup(config: Config, auth: string | undefined, existing: boolean) {
  const signature = configuration(config);
  const credential = auth ? hash(auth) : null;
  const entries = new Map<string, BackupEntry>();
  const file = path.join(config.output, filename);
  let originalCredential = credential;
  if (existing) {
    const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!stat?.isFile()) {
      throw new Error("This backup has no incremental manifest. Run once with --replace to create a baseline.");
    }
    const manifest = await fs.readJson(file);
    if (manifest?.version !== 1 || manifest.signature !== signature || !Array.isArray(manifest.repositories)) {
      throw new Error("The backup settings differ from this run or the manifest is invalid. Use a new output directory or --replace.");
    }
    originalCredential = manifest.credential;
    if (config.prune && originalCredential !== credential) {
      throw new Error("--prune requires the same GitHub credential used to create the baseline. Use --replace to establish a new baseline.");
    }
    for (const entry of manifest.repositories) {
      if (!entry || !Number.isSafeInteger(entry.id) || typeof entry.name !== "string" ||
          !/^[a-z0-9._-]+$/i.test(entry.name) || entry.name === "." || entry.name === ".." ||
          entries.has(entry.name.toLowerCase())) {
        throw new Error("Invalid repository entry in the backup manifest.");
      }
      entries.set(entry.name.toLowerCase(), entry);
    }
  }
  return {
    entries,
    save: async () => {
      const staging = await fs.mkdtemp(path.join(config.output, ".manifest-"));
      try {
        const pending = path.join(staging, filename);
        await fs.writeJson(pending, {
          version: 1, signature, credential: originalCredential, repositories: Array.from(entries.values()),
        }, { mode: 0o600, spaces: 2 });
        await fs.rename(pending, file);
      } finally {
        await fs.remove(staging);
      }
    },
  };
}

export async function pruneRepositories(config: Config, entries: Map<string, BackupEntry>) {
  const current = new Set(config.repos.map(repo => repo.name.toLowerCase()));
  for (const [key, entry] of entries) {
    if (current.has(key)) continue;
    const folder = path.join(config.output, entry.name);
    const stat = await fs.lstat(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (stat) {
      if (!stat.isDirectory() || (await fs.readJson(path.join(folder, "repo.json"))).id !== entry.id) {
        throw new Error(`Skipping cleanup of ${folder}: the folder does not match the backup manifest.`);
      }
      console.log(`Removing ${entry.name} from the backup because it is absent from the GitHub listing.`);
      await fs.remove(folder);
    }
    entries.delete(key);
  }
}
