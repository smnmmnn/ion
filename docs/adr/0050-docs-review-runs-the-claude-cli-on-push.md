# The docs review runs the Claude Code CLI itself on push

Status: Accepted. Recorded from code comments on 2026-12-02.

## Context
The docs review has to run when code is pushed to main. claude-code-action doesn't accept push events. GitHub also has a few gaps the workflow has to handle: a manual run, or a push that creates a branch, has no usable "before" commit; and a workflow can only open pull requests if the repo setting "Allow GitHub Actions to create and approve pull requests" (Settings → Actions → General) is on.

## Decision
- The workflow installs the Claude Code CLI and runs `claude -p` with a fixed list of allowed tools. It needs the `CLAUDE_CODE_OAUTH_TOKEN` secret and skips the job without it.
- With no usable "before" commit, it reviews the last 10 commits.
- If opening the pull request fails (usually that setting), it leaves the branch and a link to open the PR by hand in the job summary, instead of failing.

## Consequences
Switching to claude-code-action would silently stop the review on push. Removing the "before" fallback breaks manual runs. Removing the link fallback loses the edit whenever the repo setting is off.

## Where
- `.github/workflows/docs.yml`: the "Review the docs" step
