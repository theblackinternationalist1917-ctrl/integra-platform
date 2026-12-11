# Integra security audit and implementation handoff

Date: 2026-09-30  
Audience: the developer continuing the security work in another chat  
Status: audit completed; implementation started, then explicitly paused; changes are untested and uncommitted.

## Scope and instructions from the user

The user first requested an audit of a proposed live, encrypted, peer-to-peer shared-vault system, then requested a deeper attacker-oriented review of Integra's existing infrastructure. After authorizing fixes, the user explicitly clarified:

> Don't begin building the shared vault system yet. Just handle the security issues.

The user subsequently paused implementation and requested this document to hand the work to another chat. **Do not interpret the shared-vault design findings below as authorization to build collaboration.** They are retained as design constraints for later. No shared-vault networking, CRDT provider, join flow, or collaboration UI has been implemented here.

The user confirmed another audit chat had made some security edits and had stopped; those edits belong to the work and should be preserved. Do not discard the working trees or assume the modifications all came from this chat.

## Repositories and evidence limits

- GUI: `/Users/anonymous/Documents/Integra GUI`, audited base commit `70dbfde`.
- Runtime/harness: `/Users/anonymous/Documents/Experimental Harness`, audited base commit `48b9cd1`.
- Original pasted collaboration plan: `/Users/anonymous/.codex/attachments/543c49ca-15ee-4ecf-a617-07d36ba60b8b/Pasted text.txt`.
- This document: `/Users/anonymous/Documents/Experimental Harness/docs/INTEGRA_SECURITY_AUDIT_HANDOFF_2026-09-30.md`.

Evidence labels used below:

- **Reproduced:** exercised using disposable files, fake credentials, real sandbox execution, or explicitly identified mocks.
- **Code-confirmed:** the relevant path was traced in source; no complete attack was executed.
- **Design finding:** follows from the proposed protocol, not an implemented feature.
- **Follow-up:** a concern worth testing; not an established vulnerability in this audit.

No real credentials or user vault contents were read. No external exfiltration, destructive payload, live prompt-injection campaign, or public-network attack was performed. The audit did not establish an initial Markdown-to-JavaScript exploit. Arbitrary-command execution through renderer capabilities is an escalation finding conditional on renderer compromise.

The short reproduction scripts were run inline and removed their temporary fixtures. Their procedures and observed outputs are recorded below. They have **not** yet been converted into persistent regression tests by this chat.

## Executive assessment

The central weakness is inconsistent authority across components. A protection in one module does not necessarily survive the next boundary:

- The assistant sandbox knows several secret stores but did not know the GUI's own store.
- The GUI binds credentials to hosts, but that binding disappeared in the engine environment.
- The renderer has no Node integration, but its settings API could select a process to execute.
- Some filesystem consumers checked symlinks while ordinary vault operations did not.
- Vault skill text was promoted to system instructions without local revision-specific trust.
- Scheduled work retained content from one vault while using the current mutable vault for publication.

Fix these independently of collaboration. Encryption of peer transport would not address any of them.

## A. Findings in existing Integra

### A1. High — sandboxed shell can read Integra's GUI credentials

**Evidence: reproduced using the actual macOS Seatbelt sandbox.**

Relevant source:

- Runtime `src/integra_runtime/sandbox.py`: `PROFILE`, `SECRET_PATHS`, `secret_locations`, `sandbox_argv`.
- Runtime `src/integra_runtime/execution.py`: `shell`.
- GUI `src/main/engineIpc.js`: default credential-store path.
- GUI `src/main/localCredentials.js`: plaintext, mode-0600 credential storage.

Original behavior: sandboxed shell could read the filesystem except for listed secret stores. The exclusions included SSH keys and Keychains but omitted `Library/Application Support/Integra/credentials.json`. File mode 0600 does not prevent a process running as the same user from reading the file.

Reproduction:

1. Create a temporary fake home and a separate scratch directory.
2. Create `home/Library/Application Support/Integra/credentials.json`, mode 0600, containing only `AUDIT_FAKE_CREDENTIAL`.
3. Create a fake `home/.ssh/id_ed25519` control file.
4. Call the actual `sandbox_argv(scratch, '/bin/cat <fixture path>', home=<fake home>)` and execute its returned argv.
5. Check only fake marker presence and exit status.

Observed:

```json
{
  "integra_credentials": {"exit_code": 0, "fake_marker_read": true},
  "ssh_control": {"exit_code": 1, "fake_marker_read": false}
}
```

Attack prerequisite: the model is allowed to use general shell tools and is induced to read the file. An external note, page, or untrusted skill could be a prompt-injection source. The full model-manipulation chain was not tested. Network denial in shell does not close this route: command output returns to the assistant and may be sent to its remote provider.

Required fix:

- Exclude the actual GUI user-data directory, including custom `--user-data-dir` locations, and any separately located secret stores.
- Protect both lexical and resolved locations. Consider relocated individual secrets, not just a symlinked top-level directory.
- Fail closed on malformed security configuration.
- Longer-term, prefer explicit readable scopes to an ever-growing blacklist. The current general-agent policy intentionally permits broad reads; do not claim that patching two directory names provides complete local-data isolation.

Partial fix status: default Integra/integra-gui directories and `INTEGRA_PRIVATE_PATHS` handling were added; GUI supplies its user-data path. Untested.

### A2. Critical impact, conditional entry — renderer capabilities permit native execution and boundary redefinition

**Evidence: mocked launch reproduced; other capability paths code-confirmed.**

Relevant GUI source:

- `src/main/preload.js`: exposed settings, preferences, mode, approval, and vault APIs.
- `src/main/engineIpc.js`: `resolveEngineCommand`, `settings`, `assistant:mode`, `assistant:approve`.
- `src/main/engineClient.js`: constructor calls `spawn(command[0], command.slice(1), ...)`.
- `src/main/ipc.js`: `prefs:set`, `vault:open`.
- `src/renderer/js/assistantSettings.js`: original executable configuration field.
- `src/renderer/js/assistant.js`: original renderer-owned full-access confirmation.

Original execution path:

1. Renderer supplies an arbitrary `engineCommand` through assistant settings.
2. Main stores it without confirming executable changes. The native dialog only checks the main provider hostname.
3. Warming or using the assistant selects this command and starts it outside the assistant shell sandbox.

Reproduction loaded the actual engine IPC module in a VM with Electron and EngineClient mocked, as existing tests already do. It saved an arbitrary command while keeping the provider hostname unchanged, then invoked `assistant:warm`.

Observed:

```json
{
  "native_confirmation_count": 0,
  "engine_launch_requests": [["/audit/arbitrary-program", "audit-argument"]]
}
```

No arbitrary program was actually launched in this reproduction. The subsequent real `spawn` call is visible in EngineClient.

Additional authority problems:

- `prefs:set` merged any supplied key into preferences. It could bypass specialized assistant-setting controls by writing `assistant` or `engineCommand` directly.
- `vault:open` accepted any folder path rather than a main-process-authorized selection. A compromised renderer could redefine what "inside the vault" means.
- A renderer-controlled full-access confirmation and `assistant:approve(..., true)` are not independent proof of user approval after renderer compromise.
- `vault:openExternal` delegates files to LaunchServices; scripts and app bundles require special handling.

Required fix:

- Remove ordinary renderer control of executable selection. Keep developer overrides explicitly local, if needed.
- Restrict general preference writes to display/editor preferences.
- Authorize vault roots in main using native selections and deliberate existing-vault policy.
- Require trusted main-process/native approval for OS permission escalation and approval decisions.
- Bind decisions to the live session and vault, invalidate them on reset, and check again after asynchronous dialogs.
- Review executable/default-app opening separately from harmless file viewing.

Partial fix status: renderer executable field removed; engineCommand preferences no longer selected; generic preferences restricted; recent-root check added; native permission confirmations and external-open checks started. These are untested. Recent vaults still constitute broad app-level authority; decide whether switching to another previously authorized vault also needs a fresh native gesture.

### A3. High — ordinary vault operations escape through symlinks

**Evidence: reproduced against the original Vault implementation.**

Relevant GUI source:

- `src/main/vault.js`: `resolve`, `read`, `write`, `create`, `rename`, tree traversal.
- Consumers: `vaultFiles.js`, `vaultIndex.js`, `media.js`, `history.js`/activity handlers, goal import, Auto folder creation.
- `vaultHost.js` and `mediaProtocol.js` originally had extra realpath checks that ordinary operations lacked.

Original `Vault.resolve` checked string containment only. Node then followed symlinks.

Reproduction used two sibling temporary directories, `vault` and `outside`:

- `vault/linked.md` linked to `outside/canary.md`.
- `vault/folder-link` linked to `outside`.
- `Vault.read('linked.md')` returned the outside canary.
- `Vault.write('linked.md', ...)` modified the outside canary.
- `Vault.create('folder-link/created.md', ...)` created a file outside the vault.

Observed:

```json
{"read_outside": true, "write_outside": true, "create_outside": true}
```

Attack prerequisite: the attacker can place a link in the vault, for example through a supplied folder/archive or another local writer. Plain text editing alone does not create a filesystem symlink.

Required fix:

- Make containment consistent for all filesystem consumers, including search and external opens.
- Handle dangling links and linked parents of not-yet-existing files.
- Validate destructive root operations and allowed file types separately.
- Do not claim a realpath-before-write check eliminates TOCTOU races. Review leaf replacement, parent swaps, hard links, and async gaps; use no-follow/descriptor-based operations or an appropriately bounded threat model.
- Preserve safe behavior for ordinary paths and any intentionally supported internal links.

Existing work from the other audit chat: `Vault.resolve` now checks the nearest existing real path, rejects dangling escaping links, and stores a canonical root. Tree enumeration excludes escaping links. VaultHost delegates to this resolver. VaultNav filters explicit ripgrep paths. Tests were added in vault, vaultFiles, vaultHost, and vaultNav suites. This chat preserved those changes and has not verified them. The current check still returns a pathname for subsequent I/O; race resistance remains a review item.

### A4. High — credential host binding is lost between GUI and runtime

**Evidence: fake-key environment construction and engine host validation both reproduced; no request sent.**

Relevant source:

- GUI `src/main/localCredentials.js`: `environment`.
- GUI `src/main/engineClient.js`: inherited process environment.
- GUI `src/main/engineIpc.js`: endpoint confirmation.
- Runtime `src/integra_runtime/credentials.py`: `BOUND`, `load`, `check_endpoint`.
- Runtime `src/integra_runtime/verifiers.py`: model verifier construction.
- Runtime `src/integra_runtime/providers.py`: provider creation.

Original behavior:

- GUI records a key's allowed hostname and conditionally places its value into the child environment.
- The host binding itself is not passed to the runtime.
- Runtime skips Keychain loading for an already-present environment key and treats that key as unbound.
- If the main provider uses a saved key at its legitimate host and the model verifier reuses the same environment-variable name at another host, the legitimate main-provider entry puts the key into the environment. A later mismatch does not remove it.
- The runtime then accepts its use at the verifier's other host.
- The native settings confirmation checked the main provider hostname, not the verifier hostname.

Reproduction used `FAKE_AUDIT_KEY_ONLY`, `https://trusted.example/v1`, and `https://untrusted.example/v1`:

```json
{"shared_verifier_key_present": true, "binding_metadata_keys": []}
```

Separately, the real runtime credential module accepted the environment key for the untrusted hostname without loading anything from Keychain:

```json
{"engine_accepted_unbound_environment_key_for_other_host": true, "keychain_loads": 0}
```

Required fix:

- Carry bindings across the process boundary and enforce them at every outbound credential use.
- Refuse assigning one credential variable to incompatible hosts.
- Confirm verifier endpoint changes independently.
- Do not inherit unrelated application-environment credentials into the engine.
- Fail closed when an old engine lacks required binding support.
- Test the GUI/engine boundary end to end, including built-in verifier, model verifier, CLI environment behavior, missing bindings, malformed manifests, saved-key mismatches, and inherited environment keys.

Partial fix status: new binding manifest, environment allowlist, cross-host name rejection, verifier confirmation, and capability check were started. Untested; see implementation caveats below.

### A5. High architectural risk — vault skill metadata is promoted to system instructions

**Evidence: code-confirmed; successful model exploitation not demonstrated.**

Relevant runtime source:

- `src/integra_runtime/skills.py`: discovery and Skill fields.
- `src/integra_runtime/engine.py`: `skill_hint`, `discover_skills`, system-message construction, `tool_use_skill`, `tool_create_from_template`.
- `src/integra_runtime/tools.py`: skill tool contracts.

Original behavior: Markdown under `Integra/Skills` is discovered automatically. Its name and description are interpolated into the system message with an instruction to follow matching procedures. The folder is visible, so blocking hidden folders does not protect it. Skill instruction/template files are subsequently read from the vault.

Today this affects untrusted imported/local vault content. Under future sharing, any member allowed to edit those files could influence another member's assistant instructions.

Required fix:

- Do not interpolate untrusted names/descriptions into high-priority instructions.
- Separate discovery metadata from authorized procedures.
- Require local trust for an exact reviewed revision of the skill **and all instruction/template dependencies**.
- Store trust outside the vault, scoped to its identity.
- Revoke trust when any dependency changes. Avoid approving one version and executing a reread version.
- Ensure direct `create_from_template` calls cannot bypass `use_skill` approval.
- Keep shell/network/write authorization independent of skill instructions.

Partial fix status: a GUI-side `SkillTrust` helper and permission-review handling were added, **but runtime discovery, system-message insertion, and skill tool execution are unchanged**. Therefore this vulnerability is still open. The runtime currently advertises `skill_approval` prematurely; remove that capability or complete the enforcement before shipping.

### A6. High confidentiality risk — scheduled output can be published into a different vault

**Evidence: reproduced with the actual Scheduler and a fake vault/engine.**

Relevant GUI source: `src/main/scheduler.js`, especially `run`; review interaction with `engineIpc.js` reset, `activityIpc.js`, and `history.js`.

Original behavior:

- A scheduled run retains an answer from vault A.
- A vault/session change emits `reset`, ending the scheduler's wait.
- The scheduler permits saving for any status not beginning with `error`, including `reset`.
- It calls `this.vault.create` on the mutable current vault, now B.
- Final task persistence also uses the current vault and deserves the same identity protection.

Reproduction:

1. Save a fixture task for fake vault A with an output folder.
2. During engine request, emit `answer` containing `AUDIT_VAULT_A_CONTENT`.
3. Switch fake vault root to B and emit `reset`.
4. Record Scheduler's create call.

Observed:

```json
{
  "writes": [{"root": "/fixture/vault-B", "contains_old_answer": true}],
  "status": "reset"
}
```

This is a real cross-vault boundary flaw even without sharing. Future synchronization would increase its impact by distributing a mistakenly published private answer.

Required fix:

- Bind a run to immutable vault identity/session generation and, where available, turn ID.
- Abort publication on reset, vault switch, timeout, cancellation, or unsuccessful completion.
- Use an explicit success status allowlist.
- Recheck identity across async gaps, not just immediately before starting the run.
- Bind task-state and history persistence to the original vault too.
- Clean up listeners/timers on every terminal path.

Partial fix status: **not started**. Scheduler and history remain unchanged by this chat.

### A7. Electron containment weaknesses increase the blast radius

**Evidence: code-confirmed; no browser-engine exploit demonstrated.**

Original GUI behavior:

- Main renderer had `sandbox: false` while launcher/print were sandboxed.
- Most IPC handlers did not validate sender identity/frame; launcher had a local sender check.
- Main-window navigation allowed any URL beginning with the renderer-directory file URL.
- No explicit default-deny Electron permission handlers were found in main startup.

Required fix:

- Enable renderer sandboxing; remove application-module imports from sandboxed preload.
- Validate sending WebContents, main frame, and exact allowed page for each IPC surface.
- Give print only required read access; give launcher only launcher/model-management access.
- Test the PDF print preload and hidden window rather than blocking them accidentally.
- Restrict navigation and explicitly deny unused Chromium permissions.
- Remember that checking origin does not make a compromised authorized renderer trustworthy; narrow its capabilities as in A2.

Partial fix status: centralized IPC registration guard, sandbox enablement, exact main-page navigation, and default-deny permission handlers were added. Untested, including installed Electron behavior.

Primary references consulted:

- https://www.electronjs.org/docs/latest/tutorial/security
- https://www.electronjs.org/docs/latest/tutorial/sandbox

### A8. Model-download hardening already present from the other audit chat

**Evidence: existing uncommitted diff, not independently reproduced here.**

GUI `src/main/localModels.js` and `test/localModels.test.js` now contain:

- Incremental byte-size enforcement before excess bytes reach the download file.
- Stream pipeline error/abort propagation.
- Validation of resumed response `Content-Range` start, bounds, and total against the pinned model.
- Deletion of oversized partial downloads.
- Tests for oversized responses and wrong resume ranges.

Preserve and verify this work. The previous implementation checked final size/hash but did not stop oversized streams early. Do not represent the new tests as passing until run.

## B. Additional inspection observations, not completed findings

These are targeted follow-ups, not claims of proven remote exploitation:

1. **History persistence across vault switches.** `History.persist` captures a directory but reads `this.logs[kind]` in a delayed timer; `load` swaps those logs. Test whether one vault's log can be written to another vault's history directory. Also inspect `this.turn` ownership and overlapping async loads.
2. **Local inference listener.** Runtime local_server starts a loopback llama server without an explicit API key in the inspected argv. Evaluate local-process/browser access and resource abuse in the actual bundled version; no exploit was tested.
3. **Parser/resource isolation.** Mermaid is rendered in the main application renderer, and future CRDT parsing was planned for main. A catch around decode/render errors is not a CPU or memory limit. No Mermaid XSS was identified; strict mode and CSP are meaningful existing defenses.
4. **IPC configuration schemas.** New helper only blocks selected dangerous assistant fields. Review all runtime settings reachable from renderer, especially future settings that introduce filesystem/network authority.
5. **Filesystem race resistance.** Nearest-existing-realpath validation closes straightforward links, not every concurrent path replacement. Test before claiming a full filesystem sandbox.
6. **Existing positive controls.** Media protocol has realpath containment and SVG CSP; web fetching validates public numeric addresses and connects to that address without a second DNS lookup; shell strips most environment variables; community imports rebuild bounded fields and use an extension allowlist. Preserve these controls while refactoring.

## C. Earlier shared-vault design audit — future constraints only

**Do not implement the shared-vault system as part of this handoff.** These findings concern the user's pasted proposal and were not findings against an implemented collaboration stack.

### C1. Critical — straggler re-sealing defeats removal

Proposed rule: any member on the new epoch may seal the new key for an old-epoch device not on the signed removed list. A removed person can generate a new device key, authenticate with the old vault key, and appear to be a straggler the creator missed. Absence from a denylist is not proof of prior membership.

Require signed membership credentials/rosters or explicit readmission for unknown old-epoch identities. The collaborative members Y.Map cannot be the security authority. Without a person/device grouping protocol, say "remove device" rather than promising to remove a person with potentially multiple identities.

### C2. High — rotation protocol and global exclusion promise are incomplete

Specify durable signed rotation records, replay protection, monotonic epochs, cumulative revocations, multi-epoch catch-up, and discovery for members offline during rotation. Publishing a record on an old topic is not itself durable recovery.

Leaving a Hyperswarm topic does not close existing connections. Revoke per-vault authorization on already-open connections.

An offline partition that has not learned about a removal can still communicate with the removed device under the old key. Immediate global revocation and unrestricted offline operation cannot both be promised.

Reference: https://github.com/holepunchto/hyperswarm

### C3. High — state-vector-only digest misses deletion state

Yjs state vectors alone do not encode delete sets. Peers can have the same state-vector hash and different visible content after a deletion-only offline edit. Skipping synchronization when those hashes match can leave deleted content indefinitely.

Use standard Yjs synchronization on reconnect or a proven deletion-aware summary. Include a deletion-only reconnect regression.

References:

- https://github.com/yjs/yjs/blob/main/INTERNALS.md
- https://docs.yjs.dev/api/document-updates

### C4. High — disk bridge can overwrite external edits before observing them

A pending remote materialization can overwrite an external editor's save before fs.watch reads it. The last-synced-content comparison cannot recover bytes already overwritten. Atomic rename prevents torn writes, not this race. Watchers are not durable logs.

Route owned writers through one bridge, serialize file operations, reconcile after restart, detect unexpected content before materialization, and preserve conflicts. Define guarantees for arbitrary outside writers honestly.

`ChangeSet.map` transforms positions; it does not guarantee semantically lossless resolution of overlapping replacements. Assistant edits need their actual base revision/snapshot, not merely an `old_text` snippet plus the most recent generic bridge baseline.

Reference: https://nodejs.org/api/fs.html#caveats

### C5. High — index schema does not define promised conflict semantics

A Y.Map entry containing a plain object is one map value; concurrent edits to different object properties do not automatically merge field by field. Rename, blob metadata, and deleted flags need explicit semantics.

- Define delete-wins using durable tombstones/operations.
- Define deterministic name ordering without wall-clock assumptions.
- Every peer must compute collision resolution; do not depend on the losing creator being online to rename.
- Hash-based rename detection is a heuristic and confuses identical files/save patterns.
- "Trash with all concurrent edits intact" needs recovery for edits arriving after the initial Trash operation.

### C6. High — multi-vault transport authorization is underspecified

One swarm/connection may serve multiple vaults; inbound connections are not necessarily tied to a topic. Authenticate per-vault channels and bind proofs to vault ID, epoch, protocol, handshake, and transport-authenticated device identity.

Scope every update, blob request, awareness frame, and rotation to a permitted channel. Do not accept a claimed device key merely because another shared-key holder MACed it. Test vault-A membership against vault-B requests.

Reference: https://github.com/holepunchto/hyperswarm

### C7. High — persistence and saved-state guarantees are missing

Once editor autosave becomes a no-op, IPC and append-only logs are the save mechanism. Define durability acknowledgement, torn-tail recovery, crash-safe compaction, manifest reconstruction, disk/CRDT reconciliation, and disk-full handling.

`Y.mergeUpdates` deduplicates/merges updates but does not garbage-collect deleted content. Long-term bounded storage needs additional design.

Reference: https://docs.yjs.dev/api/document-updates

### C8. High — hostile-member resource limits must cover decoded state

Frame-size caps and caught decoder exceptions do not bound aggregate documents, decoded state, pending dependencies, CPU time, blob storage, or update forwarding. Main-process parsing can threaten the whole application's responsiveness.

Validate materialized metadata before filesystem effects; test malformed paths, symlink replacement, forged presence, pathological updates, and aggregate quotas. Forwarding peer identity is not necessarily authorship of the original CRDT operation.

### C9. Product/security claims requiring adjustment

- Say "no central vault server" rather than "no server": public DHT bootstrap infrastructure is still used.
- Hole punching is not guaranteed on every network. Show connection failures honestly.
- E2EE here describes transport; plaintext Markdown/logs and mode-0600 files are not encryption at rest.
- Define identity/store ownership when two local copies contain the same vault ID.
- Define behavior when a text document crosses the 2 MB text/blob threshold.
- Decide whether new members receive retained/deleted history in logs and blobs.
- Do not claim public-bootstrap payload/relay behavior without checking the actual configured transport implementation.

Reference: https://github.com/holepunchto/hyperdht

Future collaboration release gates should include new-identity rejoin, multiple missed rotations, open connections after removal, deletion-only reconnects, cross-vault authorization, disk-write races, crash recovery, and a real cross-network connectivity test. These are not tasks to execute now.

## D. Exact unfinished implementation state

No tests, syntax checks, application smoke tests, package builds, or installed-app validation were run **after** the edits below. No commits were made. Changes are drafts, not verified fixes.

### Runtime edits made by this chat

| File | Draft change | Remaining work |
| --- | --- | --- |
| `src/integra_runtime/sandbox.py` | Exclude default GUI private directories and configured `INTEGRA_PRIVATE_PATHS`, including resolved path | Real sandbox tests, custom/relocated path tests, review fail-closed behavior |
| `src/integra_runtime/credentials.py` | Parse `INTEGRA_CREDENTIAL_BINDINGS` and require per-key host binding when supplied | Unit and GUI integration tests; review malformed input and CLI compatibility |
| `src/integra_runtime/server.py` | Advertise `credential_bindings` and `skill_approval` | **skill_approval is not implemented in runtime; remove or complete before release** |

### GUI edits made by this chat

| File | Draft change |
| --- | --- |
| `src/main/engineClient.js` | Allowlist inherited environment; require credential-bindings capability when manifest supplied |
| `src/main/localCredentials.js` | Emit binding manifest; reject one key name assigned to multiple hosts; explicitly supply selected environment credentials |
| `src/main/engineIpc.js` | Stop selecting executable from prefs; pass private paths; native mode/action confirmations; verifier endpoint confirmation; skill-review scaffolding; reject selected unsafe settings |
| `src/main/ipc.js` | Restrict generic prefs; authorize recent vault roots; clear index on picker switch; confirm unusual external opens |
| `src/main/goalsIpc.js` | Confirm unusual material external opens |
| `src/main/main.js` | Install global IPC guard before registration; sandbox main renderer; exact navigation URL; deny unused permissions |
| `src/main/preload.js` | Remove local module import incompatible with sandbox; retain media-directory string locally |
| `src/renderer/js/assistantSettings.js` | Remove executable configuration field and payload |
| `src/renderer/js/assistant.js` | Remove renderer-only full-access confirmation; show main-process action decision accurately |
| `src/main/ipcSecurity.js` (new/untracked) | Wrap handler registration with sender/window/main-frame/exact-page checks and launcher/print restrictions |
| `src/main/securityPolicy.js` (new/untracked) | UI preference allowlist, assistant setting checks, external-open confirmation |
| `src/main/skillTrust.js` (new/untracked) | Local per-vault/path revision trust, full-content review preparation, mode-0600 persisted trust map |

### Existing edits from the other audit chat, preserved

- `src/main/localModels.js`
- `src/main/vault.js`
- `src/main/vaultHost.js`
- `src/main/vaultNav.js`
- `test/localModels.test.js`
- `test/vault.test.js`
- `test/vaultFiles.test.js`
- `test/vaultHost.test.js`
- `test/vaultNav.test.js`

Those edits were appearing during inspection. The user confirmed that chat stopped and this work could take ownership. Review their actual current diffs rather than assuming their implementation or tests are complete.

### Known integration gaps and pitfalls to address first

1. **Skill vulnerability is still active.** Runtime `engine.py`, `skills.py`, and tool contracts were not changed. GUI scaffolding cannot enforce trust until runtime requests approval and stops inserting untrusted metadata into system instructions.
2. **Scheduler vulnerability is untouched.** `scheduler.js` and history still need the immutable-vault/session work.
3. **Tests need real updates, not just expected-value changes.** Existing `localCredentials.test.js` exact environment assertions will need to account for the binding manifest and assert its security behavior. Existing `engineIpc.test.js` VM mocks do not include new local-module dependencies and may have `app: {}` without getPath; they need a proper harness. Avoid weakening production checks to make mocks pass.
4. **Old bundled runtime compatibility.** GUI now requires a new capability when passing a manifest. Rebuild/package the engine along with the GUI or verify a deliberate user-facing incompatibility error. Do not silently fall back to unbound credentials.
5. **Existing developer engine configuration.** Stored engineCommand is intentionally ignored, and the UI field is gone. Document or test the remaining local `INTEGRA_ENGINE` / development engine.local.json path. Do not restore renderer executable control for compatibility.
6. **Preference allowlist compatibility.** Current allowed keys are palette, zoom, leftWidth, rightWidth, keybindings, fonts, replies, logo, editor, pdfExport. Check all consumers, types, null values, and future keys. Settings handler currently blocks selected host-only fields, not a complete runtime schema.
7. **IPC guard design.** Central wrapper is installed in main startup before handlers. Validate exact file URLs, main-frame behavior in real Electron, hidden print window permissions, launcher/model channels, and denial for wrong windows/subframes. Direct isolated handler tests do not exercise startup wrapping.
8. **Trust review correctness.** New SkillTrust code caps review detail at 48,000 characters and checks requested file hashes against host reads. Review missing/extra dependency handling, schema validation, root canonicalization, duplicate keys, JSON parsing, trust-file symlinks, and revocation if any dependency changes. It has no tests yet.
9. **Asynchronous permissions.** Recheck vault/session after dialogs, after trust-file I/O, and on cached-trust paths. Review reset/expiry while approval is open. Do not treat a stale renderer click as authority.
10. **Canonical vault identity.** Recent-vault string checks and current root comparisons are a start, not a complete identity system. Test alias paths, symlinks, removal/replacement, and switch-away-and-back races.
11. **Filesystem hardening coverage.** Existing realpath checks still precede path-based async I/O. Audit all raw writers rather than marking A3 resolved based only on resolve().
12. **Default-app confirmation policy.** Extension allowlist is a convenience boundary, not proof file contents are safe. Review directory/app-bundle handling and post-dialog target replacement.
13. **Global environment behavior.** The child-environment allowlist excludes arbitrary inherited keys, but runtime startup/configuration and dotenv loading deserve integration review so another loading path cannot silently restore an unbound credential route.

## E. Suggested continuation and validation order

1. Inspect current diffs in both repositories and preserve all existing work.
2. Finish credential isolation and host binding; add fake-secret tests using actual Seatbelt and no real Keychain.
3. Finish renderer capability restrictions and sender validation; add negative IPC tests plus native-dialog mocks.
4. Complete scheduler/session/vault binding with deterministic race tests.
5. Complete skill trust end to end or remove/disable automatic skill activation until it can fail closed. Do not leave a claimed capability without enforcement.
6. Verify the other chat's symlink and model-download patches, including boundary/race limitations.
7. Run focused tests, then the projects' normal verification. GUI scripts include `npm run check`, `npm test`, `npm run smoke`, and `npm run verify`. Runtime uses pytest with source-tree paths configured in pyproject.toml.
8. Use fixture vaults and temporary user data for application tests. Check renderer preload under sandbox, launcher, editor, assistant settings, mode denial/acceptance, PDF printing, scheduled output, and skill revision changes.
9. Document results and remaining limitations. Do not report the app secure or the fixes complete merely because unit tests pass.

Minimum security regressions:

- Sandbox denies fake GUI credentials and fake collaboration-secret paths in default/custom/relocated directories while ordinary scratch work still runs.
- Wrong/missing/malformed binding manifests fail closed; main-provider and verifier cannot reuse one bound key across hosts; unrelated environment secrets do not enter child process.
- Old runtime without credential capability is refused without making authenticated requests.
- Renderer cannot set executable, trace path, or host-only local model path; generic prefs cannot set assistant/engine state.
- Unknown vault roots, incorrect IPC page, subframe, destroyed sender, and unauthorized print/launcher channels are denied.
- Full-access mode and action approval require native approval; cancellation/reset/expiry cannot authorize later work.
- Original symlink read/write/create repros fail without damaging fixtures; normal operations remain usable.
- Untrusted skill descriptions never enter system instructions; all dependencies are reviewed; changes invalidate trust; direct template creation cannot bypass trust.
- Scheduled answer from A cannot write notes, task state, or history into B, including switch-away-and-back, reset, timeout, and delayed I/O.
- Oversized or incorrectly resumed model downloads stop safely and cannot be marked installed.

## F. Handoff summary

The existing architecture has reproducible secret-store exposure, filesystem containment failures, renderer-to-process escalation, credential-binding loss, and cross-vault publication. Skill instruction promotion and Electron containment weaknesses are confirmed in code. The draft changes begin addressing several of these but are **not a finished patch**. Finish and verify security work only; shared-vault development remains explicitly out of scope.
