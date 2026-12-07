import { constants } from "node:fs";
import { chmod, mkdtemp, open, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { Settings } from "./common.js";

export const settingsPath = path.join(homedir(), ".github-takeoutrc");

export const isSshHost = (host: unknown): host is string =>
  typeof host === "string" && /^[a-z0-9][a-z0-9._-]*$/i.test(host);

function selectSettings(data: Settings): Settings {
  const {
    isOrg,
    username,
    output,
    features,
    downloadAllBranches,
    sshHost,
    issueDownloadOption,
    releasesDownloadOption,
    downloadAllReleases,
    metaDownloadOption,
    metaDownloadOption2,
    shouldZip,
    compression,
  } = data;

  const choices: Array<[unknown, string[]]> = [
    [features, ["code", "issues", "releases", "meta"]],
    [issueDownloadOption, ["report", "diff", "patch", "json"]],
    [releasesDownloadOption, ["report", "assets", "json"]],
    [metaDownloadOption, ["mystars", "mywatching", "stars", "watchers", "artifacts", "secrets", "deploykeys", "contributors"]],
    [metaDownloadOption2, ["report", "json"]],
  ];
  if (
    typeof username !== "string" ||
    !username.trim() ||
    typeof output !== "string" ||
    !path.isAbsolute(output) ||
    ![isOrg, downloadAllBranches, downloadAllReleases].every(value => typeof value === "boolean") ||
    (sshHost !== undefined && !isSshHost(sshHost)) ||
    !choices.every(([values, allowed]) => Array.isArray(values) && values.every(value => allowed.includes(value))) ||
    !["no", "zip", "tar"].includes(shouldZip) ||
    !["uncompressed", "medium", "high"].includes(compression)
  ) {
    throw new Error("Invalid settings");
  }

  return {
    isOrg,
    username,
    output,
    features,
    downloadAllBranches,
    sshHost,
    issueDownloadOption,
    releasesDownloadOption,
    downloadAllReleases,
    metaDownloadOption,
    metaDownloadOption2,
    shouldZip,
    compression,
  };
}

export async function loadSettings(file = settingsPath) {
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new Error("Settings must be a regular file");
      if (process.platform !== "win32" && (info.mode & 0o7777) !== 0o600) {
        await handle.chmod(0o600);
      }
      const data = JSON.parse(await handle.readFile("utf8"));
      const token = typeof data.token === "string" ? data.token.trim() || undefined : undefined;
      return { settings: selectSettings(data), token };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn(`Could not read settings from ${file}. Starting with a fresh configuration.`);
    }
    return undefined;
  }
}

export async function saveSettings(settings: Settings, token?: string, file = settingsPath) {
  const data = JSON.stringify({ ...selectSettings(settings), token }, null, 2);
  const temporary = await mkdtemp(`${file}.`);
  const pending = path.join(temporary, "settings.json");

  try {
    await writeFile(pending, `${data}\n`, { mode: 0o600 });
    if (process.platform !== "win32") await chmod(pending, 0o600);
    await rename(pending, file);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
