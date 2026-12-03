# Build and delivery

- After application changes, compile the Windows installer with `npm run build` and deliver `releases/Dance Deck Setup.exe`.
- The user wants the installer as the default deliverable. An unpacked application build alone is not complete.
- Run checks appropriate to the changes before packaging. Do not install or launch the installer unless requested.

## Code navigation

- See [the repository map](docs/REPOSITORY.md) for entry points and the source-to-bundle layout.
- Start with the relevant feature module and its tests. Search app changes in `app/`, host changes in `desktop/`, and overlay changes in `native/`.
- Run `npm run check` and `npm test` before packaging JavaScript changes.

## Interface styles

- Reuse the variants in `app/design.css` when adding controls or surfaces. Use `data-button` with `primary` for the main action, `secondary` for supporting actions, `accent` for emphasis, and `danger` for destructive actions. Unmarked buttons use the neutral style.
- Use `data-background="dotted"` for paper surfaces, `checker` for the canvas, and `blue` for headers. Use `data-picker` on native select elements to share the dropdown styling. Keep component layout in its feature stylesheet.
