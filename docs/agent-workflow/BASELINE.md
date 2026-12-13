# SETUP-001 baseline and readiness receipt

This is a no-op setup check. No product changes, installation, or branch promotion. When you pick up, state:

`SETUP-001 | role | actual model/reasoning (or unknown) | guidance b881c8a71d5af0349bd9806354c4deb8bd39136e | exact product base | PASS or HOLD | reason | next owner`

- Read the pinned `agent` AGENTS.md, workflow, gates, and your assigned role explicitly. Codex on E-dev does not automatically read files on another branch. Pass the text or pinned links when starting an authorized task; don't merge the coordination branch into a product branch. A given Cloud session is ready only if it actually accepts the assignment.
- Initial product refs: `E-dev` 8833d66d94dc629d7d3c257ceab01d208373431a; `S-Release` c5958fef8a1417ae2038472bba5a4f04bf28b844. Their common ancestor is dfe4cfb2fd3cd221372dc762a743015e975eb783; E-dev has 30 exclusive commits and S-Release seven. Re-read exact heads before staging. This is not an instruction to merge either line wholesale.
- Compare the S-Release branch's changed paths while reconciling a candidate: `code/build/scripts/test-options-menu.cjs`, `code/code/src/renderer/options-menu-content.js`, `code/code/src/renderer/pages/privacy.html`, and `code/code/src/renderer/pages/settings.html`. Preserve menu behavior, permission controls, high-contrast themes and focus. Test the exact combined package before claiming parity or performance.
- Find the exact current Dexerion package hash/source/runtime/settings; a historical unpackaged Edge trial does not qualify. Goal: 5–10% lower qualifying resource use versus current Dexerion, Edge reference; missing native evidence is HOLD.
- Wrok Dot coordination has loaded the pinned instructions and is ready to accept a plan. Dexi pickup, approved packaged baseline, and an accepted Codex task must be evidenced separately; never infer one from another.
