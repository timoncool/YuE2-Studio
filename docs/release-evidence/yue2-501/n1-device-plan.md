# N1 device-plan retest: stable identity and Auto

## Inputs

- Shipped source in the frozen brief: `c40f8dfa777f9d63ecf7f302647b662ae28e15e7`. Dispatcher base tested: `a029054ec90734951f1dd5c5612da88c95842b84`. Frozen brief SHA-256: `3854d681185bbddf12c81b6f9651d008316c10dccc20508b9d8d76bd793d77cc`.
- Reconciled `hardware::{chosen_card, GpuChoice}`, `tool_device`, `EngineOptions::device_chain` and `yue_server::{apply_child_gpu, YueServerOptions}` with the worktree. Of the four frozen source files, only `music-server/src/lib.rs` differs from the source SHA, in unrelated install-cancellation routes. No runtime code was changed for this retest.
- CPU-only fixtures for N1/#597/#598 and MiniMax #37/PR #39. The launch test inspects command arguments and child environment overrides; startup tests use a mock subprocess and loopback. No real engine, driver probe, model, or GPU is needed by these filters.

## Reproduction

Run the existing filters from the worktree root (the dispatcher runs the unchanged acceptance contract):

```sh
cargo test --locked --offline --jobs 6 -p music-server --lib tool_device::tests
cargo test --locked --offline --jobs 6 -p music-server --lib auto_device_chain_leaves_device_selection_to_the_native_build_with_a_resolved_cuda_card
cargo test --locked --offline --jobs 6 -p music-engine --lib yue_server::tests
```

## Result

The assertions below distinguish fixture coverage from source inspection. A zero-test exit is not evidence.

- `tool_device::tests` (exit 0, `3 passed; 0 failed; 0 ignored`): `a_device_and_the_runtime_it_was_kept_as_are_the_same_choice` passed the Auto/Card/CPU round-trip through the recogniser runtime enum; `only_the_transcriber_leaves_vulkan_for_the_processor` passed the assertion that only MIDI fails the Vulkan eligibility predicate; `the_processor_is_the_processor_for_every_tool` passed for explicit CPU builds for stems, MIDI, restore, recognise, effects, foley and voice. These are not tests of per-tool settings persistence or GPU launch.
- The named Auto filter (exit 0, `running 0 tests`, `940 filtered out`) supplied no evidence on Windows: its test is compiled only with `cfg(not(windows))`. Its source supplies a resolved fake CUDA card (index 0, UUID ending `000001`, compute 8.9, driver 590, CUDA 13, 24,576 MiB) and no saved pin. Off Windows the expected chain is `[Auto, Cpu]` before a failure and `[Cpu]` once Auto has failed; neither assertion ran here. This filter does not launch a native build or enumerate a GPU.
- `yue_server::tests` (exit 0, `17 passed; 0 failed; 1 ignored`): `gpu_launch_uses_vulkan_argument_or_cuda_environment_for_each_start` passed with `--device Vulkan2` and no explicit environment changes, then two fresh CUDA commands with `--device CUDA0`, `CUDA_DEVICE_ORDER=PCI_BUS_ID` and `CUDA_VISIBLE_DEVICES` set to the respective fake UUID ending `000001` or `000002`. This checks per-command overrides, not an inherited mask or a persisted restart. `the_compute_backend_names_the_device_ggml_reads` passed with no default device flag for Auto and `CUDA0`, `Vulkan0` and `CPU` for explicit backends.

The other `yue_server::tests` passes were not stable-selection cases:

- Diagnostics: `engine_spawn_diagnoses_app_control_refusals`, `illegal_instruction_keeps_cpu_capabilities_even_without_an_event_record`.
- Mock startup: `engine_start_can_outlast_the_stall_limit_while_logging_progress`, `engine_start_stalls_and_reports_the_last_nonempty_line`, `engine_start_hits_the_cap_even_when_partial_lines_keep_growing`, `engine_exit_during_startup_keeps_the_exit_error_and_fatal_line`. The harness lists `startup_test_child` as ignored; the four startup cases invoke it as a subprocess fixture.
- Runtime and arguments: `resolves_bundled_runtime_and_names_every_model_on_the_command_line`, `the_cuda_backend_comes_from_its_folder_or_a_developer_build`, `options_become_the_documented_flags`, `an_extra_argument_line_is_split_like_a_shell_would`, `a_missing_model_is_refused_before_anything_starts`.
- Listener and health: `refuses_non_loopback_listener`, `a_port_another_program_holds_gives_way_to_a_free_one_with_the_holder_named`, `a_port_in_a_reserved_range_is_found_in_the_listing`, `health_check_is_false_without_a_server`.

The direct Windows rerun reproduced these counts. The required section check and `git diff --check` also exited 0 when run directly. The unchanged supervisor acceptance command still returned exit 1 before executing its first check (`spawn failed: spawn EPERM` while starting the acceptance shell). The direct results do not establish an acceptance pass. Even if the contract exits 0 on Windows, require a nonzero count separately for Auto evidence: the runner's empty-test guard does not classify `cargo test` as a test command.

## Open checks

The named filters do not cover the following. Source observations describe expected behavior, not test results.

| Open case | Expected outcome and existing coverage to use next |
| --- | --- |
| Persisted Vulkan AMD choice, iGPU/dGPU renumbering | Save `vulkan:1002:Radeon` with fake Intel iGPU index 0 and AMD dGPU index 1; reload with AMD at index 0 and Intel at index 1. The selected adapter should stay AMD and the launch flag should change from `Vulkan1` to `Vulkan0`. Unpinned Vulkan should use the current index 0. `gpu_vulkan_launch_uses_stable_choice_and_default_zero` reverses vector order but leaves indices fixed and does not reload settings. `gpu_vulkan_matches_parsed_uuid_and_vendor_id` also tests identity normalization and ambiguity, not restart. |
| Persisted CUDA choice, reordered inventory | Save fake NVIDIA UUID ending `000002` at ordinal 1; reload with the two visible NVIDIA fixtures exchanged and that UUID now at ordinal 0. The selected UUID and child `CUDA0` should stay unchanged; explicit selection must not follow inventory order. No selected fixture joins settings reload, resolver and command construction. |
| Missing target and legacy ordinals | CUDA must report that the saved target is missing or outside `CUDA_VISIBLE_DEVICES`; Vulkan must report a missing or ambiguous inventory match, not silently use index 0. `gpu_legacy_migrates_once_with_writeback_or_asks_to_choose_again` covers the source scenarios of a unique CUDA ordinal 1 becoming a UUID, and an ambiguous CUDA ordinal, unavailable Auto inventory or legacy Vulkan ordinal being cleared and requiring reselection. A second read should not probe again. None of those tests were selected. |
| Readiness, runtime and watchdog agreement | The resolved UUID should drive the build, memory budget, readiness, and runtime; the watchdog should discard preparation if the plan changes under the lease. `gpu_cuda_launch_build_readiness_and_free_memory_use_card_one` expects CUDA 12, 8 GiB total/6 GiB free and the saved UUID; `gpu_watchdog_discards_preparation_for_a_changed_launch_plan` checks rejecting changed preparation and accepting a matching plan. Neither ran in the named filters; cross-backend agreement including Windows Auto remains unverified. |
| Auto chain control | Run the named Auto filter on non-Windows and require one selected test. Windows needs a separate CPU fixture for its planned CUDA/Vulkan-to-CPU chain; the filtered test does not assert that branch. |
| Inherited masks and unsupported backend | `gpu_inherited_mask_narrows_and_orders_cards_or_skips_cuda_in_auto` uses mask `0` and fake driver visibility of card 1, refuses a saved hidden UUID, and checks invalid-mask Auto versus explicit CUDA. `gpu_missing_compute_skips_auto_cuda_but_gives_explicit_driver_advice` covers `[N/A]`, compute 5.0 and same-identity Vulkan fallback. The resolver's existing incompatible-build reason is `runs neither packaged CUDA build`; explicit CUDA adds `Update the NVIDIA driver or choose Vulkan in Settings.` These resolver branches were not exercised by the named filters. |
| Per-tool Auto/Card and unsupported runtime | `acpp_gpu_uses_the_saved_cuda_card_with_cpu_or_cuda_music` and `acpp_gpu_uses_vulkan_with_cpu_music_and_errors_without_a_card` are outside the named filters. They cover shared-plan selection and the existing explicit Card reason `the selected GPU runtime is unavailable for this card and driver; choose Auto or the processor` when no GPU runtime is available (Auto selects CPU in that case). Changing and reloading independent settings and comparing all tool launches remains open. |

Manual handoff: on physical Windows and Linux multi-GPU systems, capture redacted before/after inventory mappings, saved identities and resolved devices, readiness/runtime/watchdog agreement, inherited mask handling, and per-tool changes with explicit, Auto and missing-target runs. Record actual driver/device use separately from command construction. This retest supplies no physical proof.
