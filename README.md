# SDLC demo: GitHub -> Plane

A one-page site (`index.html`). You create a work item in Plane by hand. Every GitHub event for it is then recorded on the item automatically.

| GitHub event | Plane state | Comment |
|---|---|---|
| push to a branch | In Development | who pushed, commit, diff link |
| PR opened / reopened / ready | In Review | PR link |
| PR back to draft | In Development | |
| review requested | (unchanged) | who was asked |
| review approved | Approved | who approved |
| changes requested | Changes Requested | who, and their note |
| auto-merge enabled / disabled | (unchanged) | merge requested / cancelled |
| CI fails | CI Failed | run link |
| CI passes | (CI Failed -> In Review) | run link |
| PR merged | Ready for QA (testers assigned) | who merged |
| PR closed unmerged | Closed | |

The states are created in Plane automatically the first time they're needed.
The key (e.g. `PROJ-3`) must appear in the branch name or PR title: `feature/PROJ-3-add-footer`.
No key, or no such item in Plane: the run logs a notice and skips. It does not fail.

## One-time setup

1. Start Plane: `cd ~/plane-selfhost/plane-app && docker compose --env-file plane.env -p plane-app up -d`, then open http://localhost and create the admin account, a workspace and a project (identifier `PROJ`).
2. Create a Personal Access Token in Plane (profile -> API tokens).
3. Expose Plane so GitHub can reach it: `ngrok http 80`. The URL changes on every restart.
4. Create the repo and set secrets and variable:
   ```
   gh secret set PLANE_URL --body "<ngrok-url>"
   gh secret set PLANE_API_KEY --body "<token>"
   gh secret set PLANE_WORKSPACE --body "<workspace-slug>"
   gh variable set PLANE_PROJECT_IDENTIFIER --body "PROJ"
   gh variable set PLANE_QA_IDS --body "<tester-user-id>"
   ```

## Demo

1. In Plane, create a work item, e.g. "Add a footer" (key `PROJ-1`).
2. `git checkout -b feature/PROJ-1-footer`, edit `index.html`, `npm test`, commit, push.
3. `gh pr create --title "PROJ-1: add footer" --body "PROJ-1"`.
4. Approve with a second account, or request changes. Enable auto-merge or merge.
5. To show a failure: break the `<h1>`, push, watch **CI Failed**; fix it, push, watch the recovery.

Try it without Plane: `PLANE_DRY_RUN=1 GITHUB_EVENT_NAME=push GITHUB_EVENT_PATH=event.json node scripts/track.mjs`
