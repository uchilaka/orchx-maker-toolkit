# Syncing the terminal design system

This folder is the master copy. The [design system page](https://claude.ai/artifact/WeRJRFK5Pka5wgBAjeqn3r) (private to the maintainer) is updated from it, never the other way round without review.

```mermaid
flowchart LR
  canvas["UX flows canvas<br/>new ideas"] -->|approved| pr["Pull request<br/>code, tests, decision"]
  pr -->|merged| repo["design/terminal/"]
  repo -->|sync| page["Design system page"]
  page -.->|hand edit found| pr
```

The page stays editable. A hand edit there is a proposal: the sync stops, and the edit comes back through a pull request or is dropped, by the maintainer's choice.

## After a merge that touches this folder

Ask Claude, in a session with the artifact tools, to "sync the terminal design system". It should:

1. List the page's files (`list_files`, slug `f0128427-8d83-44bf-ae98-6f2e1a5d7349`) and save the result as JSON outside the repo.
2. Run `node design/terminal/sync/drift.mjs <listing.json>`.
   - **Exit 0:** publish the files under `push`, and delete the ones under `remove`, in patch mode, on the version that was listed.
   - **Exit 1:** the page was edited by hand. Show the maintainer each file under `page` and `both`, and publish nothing.
3. List the files again and run it with `--record`. That updates `sync/synced.json`. Commit it.

A file here maps to `project/<same path>` on the page. `sync/` and `test/` stay in the repo. The page's own index, its libraries and the files it generates are ignored.

Saving on the page can append a generated "Consuming this system" section to `README.md`, which shows up as a hand edit. If that section is the only difference, it's safe to overwrite.

`/design-sync` isn't used: it makes the page read-only.
