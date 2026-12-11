# Third-party notices

## libseccomp — Linux shell syscall policy

Linux engines bundle libseccomp from the Ubuntu 22.04 build environment. Copyright the
libseccomp contributors. LGPL-2.1; the distribution copyright notice and full license are
included in `notices/`. Bubblewrap itself is a system dependency and is not bundled.

## llama.cpp — Linux CPU inference

Linux engines build the pinned b11160 source release. Copyright the llama.cpp contributors.
MIT; its full license is included beside `llama/linux-x64/llama-server`. The builder narrows
the upstream CMake CPU backend matrix to x64, SSE4.2 and Haswell/AVX2; kernels and runtime
feature dispatch are unchanged.

The Linux CPU libraries also ship the Ubuntu 22.04 GCC runtimes (libgomp, libstdc++
and libgcc_s). GPL-3 with the GCC Runtime Library Exception; full package copyright
notices, license text and library versions/hashes are beside the server in `notices/`
and `runtime-libraries.json`.

## OpenAI Codex — macOS Seatbelt base policy

`src/integra_runtime/sandbox.py` adapts the process, sysctl, IPC and device allowances of the
Seatbelt base policy in OpenAI Codex (https://github.com/openai/codex), which is itself
derived from Chromium's macOS sandbox policy. Integra's own rules — writable scratch only,
denied credential stores, no network, no LaunchServices or Apple Events — are not from Codex.

Copyright OpenAI. Licensed under the Apache License, Version 2.0 (the "License"); you may not
use this file except in compliance with the License. You may obtain a copy of the License at
http://www.apache.org/licenses/LICENSE-2.0. Unless required by applicable law or agreed to in
writing, software distributed under the License is distributed on an "AS IS" BASIS, WITHOUT
WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the
specific language governing permissions and limitations under the License.

## Chromium — macOS sandbox policy

Portions of the above derive from Chromium's `sandbox/policy/mac` profiles.
Copyright The Chromium Authors. Use of this source code is governed by a BSD-style license:
https://source.chromium.org/chromium/chromium/src/+/main:LICENSE

## numpy

Bundled in the engine. Copyright NumPy Developers. BSD 3-Clause License:
https://github.com/numpy/numpy/blob/main/LICENSE.txt

## SentencePiece

Bundled in the engine. Copyright Google LLC. Licensed under the Apache License, Version 2.0:
http://www.apache.org/licenses/LICENSE-2.0

## nli-deberta-v3-xsmall (local verifier model)

Bundled in the released engine (`models/nli/`), quantised to int8, from
https://huggingface.co/cross-encoder/nli-deberta-v3-xsmall (revision
a150876415327c80daeff35ca6f68f5ed8cf5c24). An engine run from source downloads it on first use.
Based on microsoft/deberta-v3-xsmall (MIT License); fine-tuned on MultiNLI and SNLI.
Licensed under the Apache License, Version 2.0: http://www.apache.org/licenses/LICENSE-2.0

## Training data for the local verifier's heads

The injection, tool-failure and edit checks (screening_head.py, triage_head.py, verifiers.py)
were trained or evaluated on: microsoft/llmail-inject-challenge (MIT), deepset/prompt-injections
(Apache-2.0), grammarly/coedit (Apache-2.0), stanfordnlp/snli (CC BY-SA 4.0) and tals/vitaminc
(CC BY-SA 3.0). No dataset text is shipped; the heads are a few thousand numbers.


## snowflake-arctic-embed-xs (search by meaning)

Bundled in the released engine (`models/arctic-xs/`), quantised to int8, from
https://huggingface.co/Snowflake/snowflake-arctic-embed-xs (revision
d8c86521100d3556476a063fc2342036d45c106f). An engine run from source downloads it on first use. Copyright Snowflake Inc.
Licensed under the Apache License, Version 2.0: http://www.apache.org/licenses/LICENSE-2.0
