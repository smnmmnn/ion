# Open-sourcing Ion

What has to be true before the repository is made public, and how to get there.

## License

Ion is licensed under Apache 2.0. The full text is in `LICENSE` at the repo root, and `ion-core/package.json` says `"license": "Apache-2.0"`. The copyright line reads "The Ion Authors", so no one's name or address is in it. A `NOTICE` file is only needed if Ion later bundles third-party code that requires one.

## Personal data in logs

Ion's logs (`~/.ion/core.log.jsonl` and `~/.ion/sessions/`) stay on your Mac and are never committed. They do hold what you said and what tasks found, so they can contain email addresses and your home folder path, which names your Mac account.

ion-core masks both before writing a log line: email addresses become `[email]` and the home folder becomes `~`. `ION_LOG_REDACT=0` turns that off when you need raw logs for debugging. Before pasting a log or transcript into a public issue, still read it: names, message text and phone numbers aren't masked.

## Your email in commit history

Every commit records an author and committer name and email. Those are public once the repo is. There are two ways to deal with it.

### Option 1: change it from now on (safe, recommended first)

Use GitHub's private no-reply address for new commits in this repo:

```bash
git config user.email "<id>+<username>@users.noreply.github.com"   # from GitHub → Settings → Emails
```

Also turn on "Keep my email addresses private" and "Block command line pushes that expose my email" in GitHub's email settings. Old commits keep the old address.

### Option 2: rewrite the history (also hides past commits)

With [git filter-repo](https://github.com/newren/git-filter-repo) and a mailmap file that maps the old address to the new one:

```bash
brew install git-filter-repo
git clone --mirror https://github.com/<owner>/ion.git ion-rewrite.git   # work on a fresh mirror, not your working copy
cd ion-rewrite.git
printf '%s\n' 'Your Name <id+username@users.noreply.github.com> <old@address>' > ../mailmap
git filter-repo --mailmap ../mailmap
git log --all --format='%ae %ce' | sort -u                               # check: only the new address is left
```

What to know before doing it:

- **Every commit hash changes.** Anyone with a clone, a fork or an open branch has to re-clone or rebase onto the new history; merging their old branches brings the old commits, and the old address, back.
- **Pushing it means a force push of every branch and tag** (`git push --force --mirror`). Branch protection on `main` has to be lifted for that.
- **Old copies don't disappear.** Forks, other clones, GitHub's cached views of old commit URLs, pull request refs and CI logs keep the old hashes. Ask GitHub Support to purge cached refs if it matters.
- **Signed commits lose their signatures**, and links to specific commit hashes (in issues, docs or chat) break.
- Back up first: keep the untouched mirror until you're sure.

The rewrite is cheapest **before** the repo is public, when no one else has a clone. If the repo is already public, the old address should be treated as exposed, and option 1 alone may be enough.

## Checklist before going public

1. Merge the license, log masking and skills registry (this branch).
2. Set the no-reply commit email (option 1).
3. Decide on the history rewrite (option 2) and, if yes, do it while the repo is still private.
4. Search tracked files and history for secrets and personal data: `git log -p --all | grep -iE '<your address>|api[_-]?key|token'`, and a scanner such as gitleaks.
5. Make sure `.env`, `~/.ion` and eval cases are not in the repo (they're outside it or ignored today).
6. Make the repository public.
