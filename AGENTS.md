# Build and delivery

- After application changes, compile the Windows installer with `npm run build` and deliver `releases/Dance Deck Setup.exe`.
- The user wants the installer as the default deliverable. An unpacked application build alone is not complete.
- Run checks appropriate to the changes before packaging. Do not install or launch the installer unless requested.

## Code navigation

- See [the repository map](docs/REPOSITORY.md) for entry points and the source-to-bundle layout.
- Start with the relevant feature module and its tests. Search app changes in `app/`, host changes in `desktop/`, and overlay changes in `native/`.
- Run `npm run check` and `npm test` before packaging JavaScript changes.

## Interface styles

- Reuse the native styles and control helpers in `desktop/NativeUi/DeckDesign.cs`. Keep component layout in its feature window.
