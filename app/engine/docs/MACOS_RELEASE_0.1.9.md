# macOS 0.1.9 — 2026-10-13

GUI source: `c62144bf590fd62bca82e3bd25f6c843dd06c74c` (features in `26ae9ce`).
Engine source: `0befc3d2ab33a4a1c006091b94b70aa94c01e9d2`.

Both installers were rebuilt with a fresh universal2 engine. The interrupted build
had reused the installed 0.1.8 engine, which did not advertise Courses support.
The replacement engine advertises Courses and finds both bundled verifier/search models.
Engine executable SHA-256: `18c0228722d146f1662921eff39fdea52419c18c496c7ab5415730862fa54a99`.

Validation: GUI checks pass; all 1,414 GUI tests pass; 19 targeted Goals/Courses
engine tests pass. Both packaged source trees match the committed GUI, signatures
verify with `codesign --verify --deep --strict`, and executable architectures match
their labels. Both contain the same universal2 engine. The Apple-silicon packaged
assistant smoke passes (private GUI keys, streaming, citations, reviewed edit,
acceptance, undo and graceful close).

Intel was not launched on this Apple-silicon Mac. Signatures are local ad-hoc;
these builds are not notarized. Linux and Windows were not rebuilt for this request.

Both DMGs pass `hdiutil verify`. Desktop copies match the build hashes.

```text
afd884e313da2b28efe107408a2aa8e71ef3734849b725745404d5338fb13d11  Integra-0.1.9-apple-silicon.dmg
8f90a06cee195ae31b54fd682666f690315795c14012f1ccf975465dd0ff13ce  Integra-0.1.9-intel.dmg
```

Delivered to `/Users/anonymous/Desktop/Integra Installers/macOS`.
Previous 0.1.8 DMGs and notes are preserved in the GUI checkout under
`dist/archive-0.1.8`.
