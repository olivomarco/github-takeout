#!/usr/bin/env node
import { parseArgs } from "node:util";
import { exportToOutput } from "./file-structure.js";
import { exportRepositories } from "./export-repositories.js";
import { interview } from "./interview.js";
import { downloadGeneralMetaData } from "./meta.js";
import { openBackup, pruneRepositories } from "./backup-manifest.js";

(async () => {
  const { values } = parseArgs({
    options: {
      "non-interactive": { type: "boolean" },
      output: { type: "string", short: "o" },
      replace: { type: "boolean" },
      incremental: { type: "boolean" },
      prune: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(`Usage: github-takeout [--non-interactive] [--output DIRECTORY] [--replace | --incremental [--prune]]

  --non-interactive       Use the saved configuration without prompts.
  -o, --output DIRECTORY  Set the output directory for this run.
  --replace               Replace an existing backup after a successful export.
  --incremental           Update an existing uncompressed backup using the same settings.
  --prune                 Remove managed repositories absent from GitHub and stale remote-tracking branches.
  -h, --help              Show this help.`);
    return;
  }
  if (values.output !== undefined && !values.output.trim()) throw new Error("--output requires a directory");
  if (values.incremental && values.replace) throw new Error("--incremental and --replace cannot be used together");
  if (values.prune && !values.incremental) throw new Error("--prune requires --incremental");

  const { config, auth } = await interview({
    nonInteractive: values["non-interactive"],
    output: values.output,
    replace: values.replace,
    incremental: values.incremental,
    prune: values.prune,
  });
  const failed = await exportToOutput(config, async (current, existing = false) => {
    const backup = await openBackup(current, auth, existing);
    await downloadGeneralMetaData(current);
    const failures = await exportRepositories(current, auth, backup.entries);
    try {
      if (current.prune && failures === 0) await pruneRepositories(current, backup.entries);
    } finally {
      await backup.save();
    }
    return failures;
  });
  console.log(`Exported ${config.repos.length - failed} of ${config.repos.length} repositories.`);
  if (failed > 0) {
    console.error(`${failed} repositories failed to export. See the errors above.`);
    process.exitCode = 1;
  }
  const {
    data: { rate: finalRateLimit },
  } = await config.octokit.rest.rateLimit.get();
  console.log(
    `\n\nRate Limit details\nYou currently have ${finalRateLimit.remaining} of ${finalRateLimit.limit} requests remaining.`
  );
  console.log(`This used up ${config.initialRatelimit.remaining - finalRateLimit.remaining} requests.`);
})().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
