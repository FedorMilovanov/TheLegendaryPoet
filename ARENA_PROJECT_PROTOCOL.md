# ARENA_PROJECT_PROTOCOL.md

## Arena Rules For This Project

## Tool selection — API-first, UI when needed

- For structured project/repository state, prefer the supported API, connector, CLI or SDK. Do not open TinyFish/Fish or another browser agent just to inspect files, PRs, commits, CI status, logs or metadata already available through an API.
- Use a browser when the actual rendered interface or interaction is the evidence: responsive/visual QA, accessibility, focus and scroll behavior, animation/lifecycle, authenticated browser-only state, or a required end-to-end user journey.
- If an API establishes backend state but cannot establish what a user sees, use the browser as a narrow complementary witness. Do not claim API-only proof of UI behavior or browser-only proof of canonical backend state.
- Before a material browser run, name the concrete evidence gap it closes. Keep the run targeted; reuse a suitable authorized session and avoid repeated browsing/polling without new evidence.
- This is not a browser ban or a rigid tool order. If no supported API can expose the required state/action, or the task explicitly concerns the UI, browser use is appropriate. Preserve all required QA, security and approval gates.

Canonical shared guidance: [AuditRepo local execution and resource protocol](https://github.com/FedorMilovanov/AuditRepo/blob/main/LOCAL_EXECUTION_RESOURCE_PROTOCOL.md#11-api-first-ui-when-the-ui-is-the-evidence).


- Do not treat `150 lines` or `12 KB` as hard architecture laws. They are transfer/readability safeguards for LM Arena, not design rules.
- Write clean, logical modules first. Split files when a file has multiple responsibilities, becomes hard to review, or risks Arena truncation.
- Prefer small UI components, but do not create artificial fragmentation that makes the project harder to maintain.
- For transfer to a new Arena chat, prepare large files through summaries or a text mirror if exact restoration is needed.
- Avoid large JSX files with long Cyrillic prose. Put long texts and poetry data into `src/data/`.
- Poet data must stay modular in `src/data/library/*.ts`; do not rebuild one huge `poets.ts` file.
- New poets must be added as separate files in `src/data/library/` and exported through `src/data/library/index.ts`.
- Do not use emoji in UI. Use SVG icons via Lucide or custom SVG.
- Do not use weak placeholder 3D sections. Remove unfinished gimmicks rather than shipping them.
- Always run `build_project` before final response.

## Design Rules

- Dark luxury first.
- Brand title cyan-blue neon.
- Gold is secondary and restrained.
- Avoid clutter: no unnecessary chips, badges, labels, or weak decorative modules in hero.
- Motion must support hierarchy, not distract.
- If a feature does not meet the requested visual standard, remove it instead of leaving a weak prototype visible.

## Editorial Rules

- Poetry texts must be verified from reliable sources before use.
- Christian analysis must follow `src/docs/THEOLOGICAL_GUIDELINES.md`.
- Never invent poems, biographies, or spiritual claims.

## Package Rules

- Do not manually edit `package.json` in Arena.
- If dependencies must be removed, do it outside Arena or with an approved package command.

## Transfer Packaging Rules

- Original source files may exceed 150 lines when justified.
- If a file exceeds about 150 lines or 12 KB and must be copied into a future chat, export it in chunks or a TEXT_MIRROR format.
- The preferred long-term solution is modular source code plus a transfer mirror, not distorted source code.
- Current known large-ish files are individual poet modules and `src/index.css`; split only when responsibility or transfer safety requires it.
- Community rating/review logic is split into hooks, utils, and small components. Keep it modular.