# Skill: art

Before you start: `studio/bible/BIBLE.md`, the references in `studio/art/references.json` ("look" is for study and never ships, "use" is the dev's own), and what was said about earlier rounds (`npm run asset -- art`).

1. The style first: `studio/art/STYLE.md`, one page. Propose it: `npm run asset -- art propose studio/art/STYLE.md --kind style --title "…" --task <ID> --by <you>`.
2. Reuse before you make: `node harness/asset-catalog.mjs find --tags <a,b>`.
3. A 3D piece: `npm run asset -- spec <name> --size WxHxL`; a Blender script that builds it; `npm run asset -- make <name> --from <script.py> --by <you>`; `npm run asset -- look <name>` and really look
   at the three previews. A picture or a generated piece: docs/REFINERY.md.
4. Better versions are rounds of the same piece: `… art propose <file> --round-of 4`. Rounds don't wait for the person; their words are in `npm run asset -- art`.
5. From a library: `--licence CC0 --author "…" --source <url>`. Generated: `--generated "<tool>:<model>" --prompt <file> --terms "<terms>"`.

**Done:** the pieces the task names are proposed, each with a picture, source and licence. Approving is the person's. Nothing from `assets/staging/` or `references/` goes in the game.
