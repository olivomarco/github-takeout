import { Octokit } from "@octokit/rest";
import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import prompts from "prompts";
import { COMPRESSION_LEVEL } from "zip-a-folder";
import type { Config, Settings } from "./common.js";
import { isSshHost, loadSettings, saveSettings, settingsPath } from "./settings.js";

function ask<T extends string>(question: prompts.PromptObject<T>) {
  return prompts(question, { onCancel: () => process.exit(0) });
}

async function askSettings(): Promise<Settings> {
  const { orgOrUser } = await ask({
    type: "select",
    name: "orgOrUser",
    message: "Is this an organization or a user?",
    choices: [
      { title: "User", value: "user" },
      { title: "Organization", value: "org" },
    ],
  });

  const { username } = await ask({
    type: "text",
    name: "username",
    message: "Enter the username or organization name:",
    validate: (value: string) => value.trim().length > 0 || "Enter a name",
  });
  const isOrg = orgOrUser === "org";

  const { output } = await ask({
    type: "text",
    name: "output",
    message: "Output folder",
    initial: "./output",
    validate: (value: string) => value.trim().length > 0 || "Enter an output folder",
  });

  const { features } = await ask({
    type: "multiselect",
    name: "features",
    message: "Which features do you want to download?",
    choices: [
      { title: "Code repo", description: "Requires git installed locally", value: "code", selected: true },
      { title: "Issues including PR diffs", value: "issues", selected: true },
      { title: "Releases", value: "releases", selected: true },
      {
        title: "Meta info (Stargazers, contributor lists, deploy keys...)",
        value: "meta",
        description: "Make sure the auth token has all necessary scopes",
      },
    ],
  });

  const { downloadAllBranches } = await ask({
    type: features.includes("code") ? "toggle" : null,
    name: "downloadAllBranches",
    message: "Do you want to download all branches?",
    initial: false,
    active: "Download all branches",
    inactive: "Only download the default branch",
  });

  const { transport } = await ask({
    type: features.includes("code") ? "select" : null,
    name: "transport",
    message: "How do you want to clone repositories?",
    choices: [
      { title: "HTTPS", value: "https" },
      { title: "SSH", value: "ssh" },
    ],
  });
  const { sshHost } = await ask({
    type: transport === "ssh" ? "text" : null,
    name: "sshHost",
    message: "SSH hostname or alias from ~/.ssh/config",
    initial: "github.com",
    validate: (host: string) => isSshHost(host.trim()) || "Enter a hostname or alias",
  });
  const { issueDownloadOption } = await ask({
    type: features.includes("issues") ? "multiselect" : null,
    name: "issueDownloadOption",
    message: "Which kind of issue data do you want to download?",
    choices: [
      { title: "HTML Thread", value: "report", selected: true },
      { title: ".diff files for PRs", value: "diff", selected: true },
      { title: ".patch files for PRs", value: "patch", selected: true },
      { title: "JSON Dump", value: "json", selected: true },
    ],
  });

  const { releasesDownloadOption } = await ask({
    type: features.includes("releases") ? "multiselect" : null,
    name: "releasesDownloadOption",
    message: "Which kind of release data do you want to download?",
    choices: [
      { title: "HTML Description", value: "report", selected: true },
      { title: "Release assets (Warning: This might be very big)", value: "assets", selected: false },
      { title: "JSON Dump", value: "json", selected: true },
    ],
  });

  const { downloadAllReleases } = await ask({
    type: features.includes("releases") ? "toggle" : null,
    name: "downloadAllReleases",
    message: "Do you want to download all releases, or only the latest one?",
    initial: false,
    active: "Download all releases",
    inactive: "Only latest one",
  });

  const { metaDownloadOption } = await ask({
    type: features.includes("meta") ? "multiselect" : null,
    name: "metaDownloadOption",
    message: "Which kind of meta data do you want to download?",
    choices: [
      { title: "List of repos starred by me", value: "mystars", selected: true },
      { title: "List of repos watched by me", value: "mywatching", selected: true },
      { title: "List of stargazers on my repos", value: "stars", selected: true },
      { title: "List of watchers on my repos", value: "watchers", selected: true },
      { title: "List of artifacts for my repos", value: "artifacts", selected: true },
      { title: "List of repo secrets", value: "secrets", selected: true },
      { title: "List of deploy keys", value: "deploykeys", selected: true },
      { title: "List of contributors for my repos", value: "contributors", selected: true },
    ],
  });

  const { metaDownloadOption2 } = await ask({
    type: features.includes("meta") ? "multiselect" : null,
    name: "metaDownloadOption2",
    message: "In which form do you want to download meta data?",
    choices: [
      { title: "HTML Description", value: "report", selected: true },
      { title: "JSON Dump", value: "json", selected: true },
    ],
  });

  const { shouldZip } = await ask({
    type: "select",
    name: "shouldZip",
    message: "Do you want to compress the output for each repo in an archive?",
    choices: [
      { title: "No", value: "no" },
      { title: "As Zip files", value: "zip" },
      { title: "As Tar files", value: "tar" },
    ],
  });

  const { compression } = await ask({
    type: shouldZip !== "no" ? "select" : null,
    name: "compression",
    message: "With which compression level do you want to compress the files?",
    choices: [
      { title: "High", value: COMPRESSION_LEVEL.high },
      { title: "Medium", value: COMPRESSION_LEVEL.medium },
      { title: "Uncompressed", value: COMPRESSION_LEVEL.uncompressed },
    ],
  });

  return {
    isOrg,
    username: username.trim(),
    output: path.resolve(output),
    features,
    downloadAllBranches: downloadAllBranches ?? false,
    sshHost: sshHost?.trim(),
    issueDownloadOption: issueDownloadOption ?? [],
    releasesDownloadOption: releasesDownloadOption ?? [],
    downloadAllReleases: downloadAllReleases ?? false,
    metaDownloadOption: metaDownloadOption ?? [],
    metaDownloadOption2: metaDownloadOption2 ?? [],
    shouldZip,
    compression: compression ?? COMPRESSION_LEVEL.medium,
  };
}

interface InterviewOptions {
  nonInteractive?: boolean;
  output?: string;
  replace?: boolean;
  incremental?: boolean;
  prune?: boolean;
}

async function confirmOutput(output: string, options: InterviewOptions) {
  const existing = await lstat(output).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!existing) return false;
  if (!existing.isDirectory()) throw new Error(`Output path is not a directory: ${output}`);

  const destination = await realpath(output);
  for (const protectedPath of [process.cwd(), homedir()]) {
    const relative = path.relative(destination, await realpath(protectedPath));
    if (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
      throw new Error(`Refusing to replace protected directory: ${destination}`);
    }
  }

  if (options.incremental) return false;
  if (options.replace) return true;
  if (options.nonInteractive) throw new Error(`Output directory already exists: ${destination}. Use --replace to replace it.`);
  const { replace } = await ask({
    type: "confirm",
    name: "replace",
    message: `Replace existing output directory ${destination} after a successful export?`,
    initial: false,
  });
  if (replace !== true) process.exit(0);
  return true;
}

export const interview = async (options: InterviewOptions = {}): Promise<{ config: Config; auth?: string }> => {
  const stored = await loadSettings();
  if (options.nonInteractive && !stored) {
    throw new Error(`No usable saved settings at ${settingsPath}. Run github-takeout interactively once to configure it.`);
  }
  const envToken = process.env.GH_TOKEN?.trim();
  const { auth } = envToken || stored?.token || options.nonInteractive
    ? { auth: envToken || stored?.token }
    : await ask({
        type: "password",
        name: "auth",
        message: "GitHub token (saved in ~/.github-takeoutrc, leave blank for public data)",
      });
  const token = auth?.trim() || undefined;
  const octokit = new Octokit({ auth: token });
  const {
    data: { rate: initialRatelimit },
  } = await octokit.rest.rateLimit.get();
  console.log(
    `Rate Limit details: You currently have ${initialRatelimit.remaining} of ${initialRatelimit.limit} requests remaining.`
  );

  const saved = stored?.settings;
  const { reuse } = options.nonInteractive ? { reuse: true } : saved
    ? await ask({
        type: "confirm",
        name: "reuse",
        message: `Use saved settings for ${saved.username} (output: ${saved.output}${saved.sshHost ? `, SSH: ${saved.sshHost}` : ""})?`,
        initial: true,
      })
    : { reuse: false };
  const settings = saved && reuse ? saved : await askSettings();
  if (options.incremental && settings.shouldZip !== "no") {
    throw new Error("--incremental requires uncompressed repository folders. Use a separate output directory for this configuration.");
  }
  const output = options.output === undefined ? settings.output : path.resolve(options.output);
  const replaceOutput = await confirmOutput(output, options);

  const account = token && !settings.isOrg ? (await octokit.rest.users.getAuthenticated()).data.login : undefined;
  const repos = settings.isOrg
    ? await octokit.paginate(octokit.rest.repos.listForOrg, { org: settings.username, type: "all" })
    : account?.toLowerCase() === settings.username.toLowerCase()
      ? await octokit.paginate(octokit.rest.repos.listForAuthenticatedUser, { affiliation: "owner", visibility: "all" })
      : await octokit.paginate(octokit.rest.repos.listForUser, { username: settings.username, type: "all" });
  console.log(`Found ${repos.length} repos`);

  const savedToken = envToken ? stored?.token : token;
  if (!reuse || savedToken !== stored?.token) {
    await saveSettings(settings, savedToken);
    console.log(`Saved settings to ${settingsPath}`);
  }
  return {
    config: {
      ...settings, output, octokit, repos, initialRatelimit, replaceOutput,
      nonInteractive: options.nonInteractive, incremental: options.incremental, prune: options.prune,
    },
    auth: token,
  };
};
