# Withdrawn context-file experiment

Removed from the runtime after the 8 October 2026 comparison showed no consistent overall
efficiency benefit. Raw results remain in `bench/results`; analysis is in
`docs/CONTEXT_FILE_AB_RESULTS_20261008.md`.

The benchmark scripts here are historical source snapshots, not runnable in place. They
expect the experimental runtime and their original location directly under `bench/`.
`restore-experiment.patch` records how to restore the experimental runtime and its tests
from the state immediately after removal. It is archival data and is not applied automatically.
The patch also restores the shared grace schedule used in the comparison.
