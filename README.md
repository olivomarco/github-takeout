# github-takeout

> A utility for cloning all your repos, including issues, discussions, stargazers and more!

![Demo](./demo.gif)

The tool gives you the ability to download a copy of your data on Github. You can highly customize what you want and what not, and also in which form. With all options enabled, the downloaded data includes

- clones of the repositories, optionally with all branches on remote
- all issues, including PRs, as HTML reports and raw JSON dumps, as well as .diff and .patch files for the PRs
- release information, including an HTML report of releases, and all release assets (optionally only from the latest release)
- HTML lists and JSON dumps of your starred/watched repos, stargazer lists of all your repos, lists of deploy keys, secrets and more

If enabled, the tool can also zip every repo individually afterwards. The process runs fairly quickly since most operations are performed parallelized to utilize resources.


## How to use

Use Node.js 22.20+, 24.12+, or 26+, and install Git 2.31 or newer if you want to clone repository code. Download the npm tarball from this repository's [Releases](https://github.com/olivomarco/github-takeout/releases) page and install it:

    npm install -g ./github-takeout-VERSION.tgz

To run this fork directly from a downloaded tarball, use `npx --package ./github-takeout-VERSION.tgz github-takeout`. A bare `npx github-takeout` can pick up an existing local install or the upstream package on npm.

Run `github-takeout` and follow the prompts. Your export settings are saved as JSON in `~/.github-takeoutrc`. On the next run you can reuse them or go through the wizard again. The file stores the absolute output path. The CLI asks for fresh approval before deleting an existing output directory.

Clones and reports are staged in the system temporary directory before the completed repository is written to the output folder. For a mounted backup drive, keep `TMPDIR` on a local disk with space for up to five repositories at a time. The CLI continues after individual export failures, reports how many repositories succeeded, and exits with an error if any failed.

The CLI saves a token entered at the prompt in `~/.github-takeoutrc` and reuses it on later runs. On macOS and Linux the file has `0600` permissions. Set `GH_TOKEN` to override the saved token for one run, or remove the `token` field from the rc file to enter a replacement. Leave the token blank to export public data. The same token is used for GitHub API requests and HTTPS clones.

### Run from cron

Run the wizard once as the user who owns the crontab. Then use `--non-interactive` to reuse the saved configuration and token without prompts. Use `--output DIRECTORY` to choose a different destination for that run. Existing destinations require `--replace`, which keeps the current backup until the new export completes successfully. The destination needs room for both backups during a replacement.

This Debian example runs daily at 03:00 and uses `flock` to skip overlapping runs. Set `PATH` to include the directories where Node.js and the installed CLI live on your machine.

```cron
PATH=/home/debian/.local/bin:/usr/local/bin:/usr/bin:/bin
0 3 * * * /usr/bin/flock -n /home/debian/.github-takeout.lock github-takeout --non-interactive --output /backups/github --incremental >> /home/debian/github-takeout.log 2>&1
```

### Update an existing backup

Use `--incremental` with uncompressed output and the same export settings. It clones new repositories, pulls changes into existing clones with fast-forward-only updates, and refreshes the selected reports. Code-only exports skip repositories whose GitHub timestamps are unchanged. Git operations still run on local temporary storage.

Run once with `--replace` if an older backup has no incremental manifest. Add `--prune` to remove previously backed-up repository folders that disappear from the GitHub listing, stale remote-tracking branches, and files no longer present in the selected issue and release exports. Pruning requires the credential used for the baseline. A repository that becomes invisible to that credential can also disappear from the listing. Without `--prune`, missing repository folders are kept.

### Clone over SSH

Select **Code repo → SSH** and enter an alias such as `github-myusername` from `~/.ssh/config`. Git will clone through that alias, for example `git@github-myusername:OWNER/REPO.git`, using your existing SSH configuration and agent. The rc file saves the SSH alias.

The SSH key authenticates Git. A GitHub API token is still required to discover private repositories.

## How to develop

- `npm ci --ignore-scripts` installs the locked dependencies.
- `npm start` builds and runs the CLI.
- `npm test` builds and runs the tests.
- `npm run lint` checks the TypeScript source.

The Publish workflow uses the Git tag as the package version, builds a tested npm tarball, and attaches it to a new GitHub release. Push a version tag such as `v1.0.0` to publish automatically. To release an existing tag manually, open **Actions → Publish → Run workflow** and enter the tag. A regular branch push runs verification.
