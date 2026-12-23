# Notes for AI agents

## Update the changelog in every commit

[`changelog.json`](changelog.json) is the changelog players read in the launcher: it opens by itself after an update, and from the What's new tab. Installed launchers fetch it from `main`, so whatever you merge there is what players see.

**Every commit to this repo updates `changelog.json` in that same commit.** That covers features, fixes, settings, wording and layout tweaks, packaging and update-flow changes, one-line fixes, and follow-up commits that change what an earlier line describes (reword that line). It applies to every agent and every session, Claude Code and Codex included, however small the change. Don't leave it for a later commit or for whoever cuts the release.

The only commits without a changelog edit are ones a player cannot notice at all: tests, CI, refactors, or docs and agent notes like this file. Say so in the commit message (`No changelog: tests only`) so a reviewer can see it was a decision, not an oversight. If you are unsure whether a player could notice, add the line.

Game changes count too. When you change the game ([sms-pc-port](https://github.com/chasem-dev/sms-pc-port)), add its `beta.game` line here as well, in the launcher PR that goes with it or a small changelog PR. Merge it once the game PR is merged, since Beta builds the newest commit on the game's branch (`src/game-release.json`).

Before you commit, check that `git diff --cached --stat` lists `changelog.json`, or that your commit message says why not.

### Where your line goes

| Your change | Add it to |
| --- | --- |
| Launcher behaviour, UI, settings, fixes (`src/`, packaging, update flow) | `beta.launcher` |
| Game changes that Beta now builds (new commits on the game's branch in `src/game-release.json`), including game PRs you open alongside a launcher change | `beta.game` |
| Selecting a new game pin | Run `npm run update:game` (below) |
| Bumping the launcher version without a new game pin | Move `beta` into a new release entry yourself (below) |
| Only tests, CI, refactors, or docs, with no visible effect | Nothing, and say `No changelog: …` in the commit message |

`beta` holds what's on `main` and in Beta but not in a release yet. Only Beta builds show it, and they show it again whenever its wording changes, so keep it accurate as you go.

### Cutting a release

- **New game pin:** `npm run update:game` (or `npm run update:game -- <port-commit>`) bumps the launcher. It moves `beta.launcher` and `beta.game` into the new version's entry, fills any empty list from commit subjects, and empties `beta`. Then rewrite any commit subjects for players, check the game notes match the commit you pinned, and commit `changelog.json` along with `src/game-release.json`, `package.json` and `package-lock.json`.
- **Launcher-only bump** (`npm version patch --no-git-tag-version`): add an entry at the top of `releases` for the new version. Move the `beta.launcher` lines into it, and copy `game.version` and `game.commit` from `src/game-release.json` with `"changes": []` (the game didn't change). Then set `beta.launcher` to `[]`, keeping `beta.game` if Beta's newer game still has those changes.

The release entry format:

```json
{
  "version": "0.1.56",
  "date": "2026-10-09",
  "launcher": ["Player-facing launcher change."],
  "game": { "version": "2026.10.09.2", "commit": "<40-character commit from src/game-release.json>", "changes": ["Player-facing game change."] }
}
```

A hotfix is a release with a `title` and `"hotfixFor": "<version it fixes>"`, whose lines are only the fix. What's new shows the fix in its own box with that release's notes in full below it, so don't copy them into the entry.

### How to write a line

- One plain sentence for players, ending with a full stop. Say what they'll notice, and where to find it if it's a setting, e.g. "Show on Discord: while you play, your Discord profile shows where you are in the game. Turn it off under Manage game."
- No commit hashes, PR or issue numbers, file names, function names or CI details. Text only: the launcher shows it as plain text, so Markdown and HTML show up literally.
- Fixes say what was wrong in the game or launcher, e.g. "Fixed Shadow Mario never taking Peach in Super Mario Eclipse's Delfino Plaza."
- Match the wording of existing entries. Fold several commits for one feature into one line.

### Rules

- Newest release first; each version once; every entry needs a date and its game pin.
- Only edit past releases to correct them. Edits reach installed launchers right away.
- `npm test` must pass. `test/changelog.test.js` fails if `changelog.json` has no entry for the `package.json` version, or that entry's game pin doesn't match `src/game-release.json`.

The README's "Versions and releases" section has the full release process.

## Offering a mod

The Mods page (Settings, Mods) offers the mods in `mods.json` at the top of the repository. Packaged launchers read that file from `main` on GitHub each time they check mods, so a mod added there reaches every launcher without a release. `src/native-mods.json` is the copy built into the launcher, for when GitHub cannot be reached: a mod only needs to be added there too when it should work offline, and its entry must then match `mods.json` (a test checks). Each entry needs `id` (the mod's folder and its `mod.ini` id), `name`, `author` (credited on the page with a link to the repository), `description`, `repository` (`owner/repo`, whose newest GitHub release has an `<id>-*.zip` containing `<id>/mod.ini`) and `api` (the mod API it needs, such as `"1.4"`). A game older than `api` shows the mod greyed out with what to update, and it can't be downloaded. The game can't tell a mod's real needs from its binary, so `api` is what counts: set it to the version that first has everything the mod requires. Add `minLauncher` (`"0.1.70"`) when the mod needs something older launchers lack, or needs a game only that launcher brings: they then leave it out. The launcher downloads the release made for the highest mod API the player's game has: one that says so (its zip named `<id>-1.3.2-api1.8.zip`, or a line of its own in its notes, `Mod API: 1.8`), pre-releases included, else the one `releases` pins for that API (`"releases": { "1.7": "v1.0.3", "1.8": "v1.3.2" }`, tags), else the repository's Latest release. Pin a mod whose Latest is not made for every game the launchers offer it to, as FLUDD Weapons' 1.7 build does nothing on a 1.8 game; launchers before 1.2.0 ignore `releases` and take Latest. Like every commit, adding a mod gets a `beta.launcher` changelog line.

## Ratings

Players rate mods and levels 1 to 5 stars on those pages, signed in with Discord (one vote per account). The server is `ratings/` (a Cloudflare Worker; its README has the setup), and launchers find it in `ratings.json` on main (`url`; empty: no ratings shown). Ratings are by `id`, so keep a mod's or level's `id` when changing its entry.

## Offering a level

The Levels page (Settings, Levels) offers the custom levels in `levels.json` at the top of the repository, read from `main` on GitHub like `mods.json` (`src/levels.json` is the copy built in). Each entry needs `id` (lower case letters, digits and dashes: the level's folder), `name`, `author`, `description` and `repository` (`owner/repo`, whose newest GitHub release has the level's World editor file, `<id>.smsworld`, made with Export, Level file; several levels may share one repository, each of its releases then carrying all of their files). The file holds only what its maker made: the launcher builds the level from the player's own disc. Its picture on the page is `pictures/<id>.png` in that repository (or the path `picture` gives), 16 by 9. Add `minLauncher` as for mods. A level can instead be a zip of finished levels (folders with a level.ini and stage0.szs, stage1.szs..., as other tools make them): give `download` (a Google Drive share link or any https link to the zip) and `version` in place of `repository`, and raise `version` when the file behind the link changes. Launchers read the link from `levels.json` on `main` each time, so a changed link reaches them without a release (keep `src/levels.json` the same). Like every commit, adding a level gets a `beta.launcher` changelog line.

A mod can bring its own levels: World editor level files (`.smsworld`), level patches (`.smslevel`, `scripts/make-level-patch.js`) or level hacks' xdelta patches of the disc (`.xdelta`, built as the Levels page's Install a level does; its levels keep the ids the hack gives them, one or a pack) in a `levels/` folder in its release's folder, never finished stage archives. An ini beside one (`snow-mountain.ini`: `name`, `author`, `description`) gives its levels those, to credit their makers, and a picture beside it (`snow-mountain.png`, 16 by 9) becomes their `picture.png`. An ini alone with `download = <https link>` (GameBanana's `/dl/<n>`, ModDB's `/downloads/start/<n>`, a Google Drive share link, or any link to a zip or an xdelta patch; `patch =` a part of the patch's name when the zip holds several) is a level hack fetched from where its makers share it, so the mod ships none of it (`src/patch-download.js`): at Play its patch is downloaded into the mod's own `levels/` folder as `<id>.xdelta` (`<id>.xdelta.link notes the link it came from, and a mod update keeps both), and built from there; downloaded and built again only when the link changes (`build = <n>` in the ini, raised, builds it again from the same download). At Play the launcher builds each from the player's own disc into the levels folder under the file's name (`levels/snow-mountain.smsworld` is the level `snow-mountain`), again when the mod's file changes, puts them aside while the mod is switched off and removes them with the mod (`src/shared-levels.js`, `syncModLevels`). A level of the player's own of the same name is left alone; one installed from the Levels page gives way to the mod's.
