# Plugins

External modules for CarapaBoard. Each plugin is a directory `plugins/<name>/`
whose `server/index.ts` default-exports a `CarapaModule`. Plugins are loaded at
boot and compiled into the image at build time; other entries here are
git-ignored.

A plugin may also have a UI part, `ui/index.tsx`, compiled into the web bundle; see `docs/MODULES.md` ("Plugin UI"). Its `ui/**/*.vitest.tsx` files run with the board's vitest.

See `docs/MODULES.md` ("Plugins") for the contract and the security limits.

Public plugins. Each has its own version; clone a release that works with
your board version (see "Compatibility" in each plugin's README):

- `mail`: <https://github.com/carapa-ai/carapa-mail-plugin>

  ```bash
  git clone --branch v<plugin-version> https://github.com/carapa-ai/carapa-mail-plugin.git plugins/mail
  ```

- `whiteboard`: <https://github.com/carapa-ai/carapa-whiteboard-plugin>

  ```bash
  git clone --branch v<plugin-version> https://github.com/carapa-ai/carapa-whiteboard-plugin.git plugins/whiteboard
  ```

Then rebuild the image (`./build.sh`) or restart in host mode.

Every task worktree gets its own clone of each plugin repository found in the
main checkout's `plugins/`, on the task branch. Edit and commit plugin files
inside `plugins/<name>`; the worktree hooks also commit them. Review shows
them, and the merge goes into the main checkout's plugin repository on its
current branch. Nothing is pushed; the owner pushes. `bun verify:changed`
type-checks (server and UI) and runs the tests of changed clones.
