#!/usr/bin/env node
import { parseArgs } from "node:util";
import { exportToOutput } from "./file-structure.js";
import { exportRepositories } from "./export-repositories.js";
import { interview } from "./interview.js";
import { downloadGeneralMetaData } from "./meta.js";

(async () => {
  const { values } = parseArgs({
    options: {
      "non-interactive": { type: "boolean" },
      output: { type: "string", short: "o" },
      replace: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(`Usage: github-takeout [--non-interactive] [--output DIRECTORY] [--replace]

  --non-interactive       Use the saved configuration without prompts.
  -o, --output DIRECTORY  Set the output directory for this run.
  --replace               Replace an existing backup after a successful export.
  -h, --help              Show this help.`);
    return;
  }
  if (values.output !== undefined && !values.output.trim()) throw new Error("--output requires a directory");

  const { config, auth } = await interview({
    nonInteractive: values["non-interactive"],
    output: values.output,
    replace: values.replace,
  });
  const failed = await exportToOutput(config, async current => {
    await downloadGeneralMetaData(current);
    return exportRepositories(current, auth);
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
