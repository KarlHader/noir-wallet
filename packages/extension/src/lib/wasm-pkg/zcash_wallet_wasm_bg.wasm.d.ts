/* tslint:disable */
/* eslint-disable */
export const __wbg_blockrange_free: (a: number, b: number) => void
export const __wbg_get_blockrange_0: (a: number) => number
export const __wbg_get_blockrange_1: (a: number) => number
export const __wbg_get_walletsummary_chain_tip_height: (a: number) => number
export const __wbg_get_walletsummary_fully_scanned_height: (a: number) => number
export const __wbg_get_walletsummary_next_ironwood_subtree_index: (a: number) => bigint
export const __wbg_get_walletsummary_next_orchard_subtree_index: (a: number) => bigint
export const __wbg_get_walletsummary_next_sapling_subtree_index: (a: number) => bigint
export const __wbg_paymentrequest_free: (a: number, b: number) => void
export const __wbg_pczt_free: (a: number, b: number) => void
export const __wbg_proofgenerationkey_free: (a: number, b: number) => void
export const __wbg_proposal_free: (a: number, b: number) => void
export const __wbg_seedfingerprint_free: (a: number, b: number) => void
export const __wbg_set_blockrange_0: (a: number, b: number) => void
export const __wbg_set_blockrange_1: (a: number, b: number) => void
export const __wbg_set_walletsummary_chain_tip_height: (a: number, b: number) => void
export const __wbg_set_walletsummary_fully_scanned_height: (a: number, b: number) => void
export const __wbg_set_walletsummary_next_ironwood_subtree_index: (a: number, b: bigint) => void
export const __wbg_set_walletsummary_next_orchard_subtree_index: (a: number, b: bigint) => void
export const __wbg_set_walletsummary_next_sapling_subtree_index: (a: number, b: bigint) => void
export const __wbg_transactionrequest_free: (a: number, b: number) => void
export const __wbg_unifiedfullviewingkey_free: (a: number, b: number) => void
export const __wbg_unifiedspendingkey_free: (a: number, b: number) => void
export const __wbg_walletsummary_free: (a: number, b: number) => void
export const __wbg_webvotingsession_free: (a: number, b: number) => void
export const __wbg_webwallet_free: (a: number, b: number) => void
export const generate_mnemonic: (a: number, b: number) => void
export const mnemonic_to_addresses: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
  g: number,
  h: number
) => void
export const mnemonic_to_seed: (a: number, b: number, c: number, d: number, e: number) => void
export const mnemonic_to_seed_fingerprint: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number
) => void
export const mnemonic_to_spending_key: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
  g: number,
  h: number
) => void
export const mnemonic_to_transparent_address: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
  g: number,
  h: number,
  i: number
) => void
export const parse_unified_address: (a: number, b: number, c: number, d: number, e: number) => void
export const paymentrequest_amount: (a: number) => bigint
export const paymentrequest_label: (a: number, b: number) => void
export const paymentrequest_memo: (a: number, b: number) => void
export const paymentrequest_message: (a: number, b: number) => void
export const paymentrequest_new: (
  a: number,
  b: number,
  c: number,
  d: bigint,
  e: number,
  f: number,
  g: number,
  h: number,
  i: number,
  j: number,
  k: number
) => void
export const paymentrequest_other_params: (a: number, b: number) => void
export const paymentrequest_recipient_address: (a: number, b: number) => void
export const paymentrequest_simple_payment: (a: number, b: number, c: number, d: bigint) => void
export const pczt_apply_ledger_signatures: (a: number, b: number, c: number, d: number) => void
export const pczt_combine: (a: number, b: number, c: number) => void
export const pczt_from_bytes: (a: number, b: number, c: number) => void
export const pczt_from_json: (a: number, b: number) => void
export const pczt_redact_for_signer: (a: number) => number
export const pczt_serialize: (a: number, b: number) => void
export const pczt_to_json: (a: number, b: number) => void
export const pczt_to_ledger_signing_payload: (a: number, b: number, c: number) => void
export const seedfingerprint_from_bytes: (a: number, b: number, c: number) => void
export const seedfingerprint_new: (a: number, b: number, c: number) => void
export const seedfingerprint_to_bytes: (a: number, b: number) => void
export const sign_message_with_transparent: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
  g: number
) => void
export const start: () => void
export const transactionrequest_empty: () => number
export const transactionrequest_from_uri: (a: number, b: number, c: number) => void
export const transactionrequest_new: (a: number, b: number, c: number) => void
export const transactionrequest_payment_requests: (a: number, b: number) => void
export const transactionrequest_to_uri: (a: number, b: number) => void
export const transactionrequest_total: (a: number, b: number) => void
export const unifiedfullviewingkey_encode: (a: number, b: number, c: number, d: number) => void
export const unifiedfullviewingkey_new: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number
) => void
export const unifiedspendingkey_new: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number
) => void
export const unifiedspendingkey_to_sapling_proof_generation_key: (a: number) => number
export const unifiedspendingkey_to_unified_full_viewing_key: (a: number) => number
export const validate_mnemonic: (a: number, b: number, c: number) => void
export const walletsummary_account_balances: (a: number, b: number) => void
export const webvotingsession_checkEligibility: (a: number, b: number, c: number) => number
export const webvotingsession_clearRound: (a: number, b: number, c: number) => number
export const webvotingsession_discoverRounds: (a: number) => number
export const webvotingsession_exportState: (a: number, b: number) => void
export const webvotingsession_new: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number
) => void
export const webvotingsession_prepareRound: (a: number, b: number, c: number) => number
export const webvotingsession_resumeRound: (a: number, b: number, c: number) => number
export const webvotingsession_roundProposals: (a: number, b: number, c: number) => number
export const webvotingsession_roundStatus: (a: number, b: number, c: number) => number
export const webvotingsession_storageKey: (a: number, b: number) => void
export const webvotingsession_submitBallot: (a: number, b: number, c: number, d: number) => number
export const webvotingsession_submitDelegation: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number
) => number
export const webwallet_bench_download_range: (a: number, b: number, c: number) => number
export const webwallet_bench_prepare_sync_batch_timed: (a: number, b: number, c: number) => number
export const webwallet_create_account: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
  g: number,
  h: number,
  i: number
) => number
export const webwallet_create_account_ufvk: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
  g: number,
  h: number,
  i: number,
  j: number,
  k: number
) => number
export const webwallet_db_to_bytes: (a: number) => number
export const webwallet_db_to_bytes_chunked: (a: number, b: number) => number
export const webwallet_enhance_transaction: (a: number, b: number, c: number) => number
export const webwallet_estimate_orchard_migration_fee: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
  g: bigint
) => number
export const webwallet_estimate_pczt_max_transfer: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
  g: bigint
) => number
export const webwallet_estimate_pczt_max_transparent_transfer: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
  g: bigint
) => number
export const webwallet_estimate_pczt_shield_fee: (a: number, b: number, c: bigint) => number
export const webwallet_estimate_pczt_transfer_fee: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: bigint,
  f: number,
  g: number,
  h: bigint
) => number
export const webwallet_estimate_pczt_transparent_transfer_fee: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: bigint,
  f: number,
  g: number,
  h: bigint
) => number
export const webwallet_estimate_transfer: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: bigint,
  f: number,
  g: number,
  h: number,
  i: number,
  j: number,
  k: bigint,
  l: number
) => number
export const webwallet_get_account_birthday: (a: number, b: number) => number
export const webwallet_get_account_hd_index: (a: number, b: number) => number
export const webwallet_get_account_id_by_name: (a: number, b: number, c: number) => number
export const webwallet_get_block_by_time: (a: number, b: number) => number
export const webwallet_get_block_time: (a: number, b: number) => number
export const webwallet_get_ironwood_activation_height: (a: number) => number
export const webwallet_get_latest_block: (a: number) => number
export const webwallet_get_latest_height: (a: number) => number
export const webwallet_get_next_shielded_address: (a: number, b: number) => number
export const webwallet_get_sync_diagnostics: (a: number) => number
export const webwallet_get_transaction_history: (a: number, b: number) => number
export const webwallet_get_unified_addresses: (a: number, b: number) => number
export const webwallet_get_wallet_summary: (a: number) => number
export const webwallet_list_shielded_addresses: (a: number, b: number) => number
export const webwallet_new: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
  g: number,
  h: number,
  i: number,
  j: number,
  k: number
) => void
export const webwallet_oneclick_pczt_orchard_migration: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
  g: number,
  h: number,
  i: number,
  j: bigint,
  k: number
) => number
export const webwallet_oneclick_pczt_shield: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number
) => number
export const webwallet_oneclick_pczt_shield_dynamic_fee: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: bigint,
  g: number
) => number
export const webwallet_oneclick_pczt_transfer: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: bigint,
  f: number,
  g: number,
  h: number,
  i: number,
  j: number
) => number
export const webwallet_oneclick_pczt_transfer_dynamic_fee: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: bigint,
  f: number,
  g: number,
  h: number,
  i: number,
  j: number,
  k: bigint,
  l: number
) => number
export const webwallet_oneclick_pczt_transparent_transfer: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: bigint,
  f: number,
  g: number,
  h: number,
  i: number,
  j: number
) => number
export const webwallet_oneclick_pczt_transparent_transfer_dynamic_fee: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: bigint,
  f: number,
  g: number,
  h: number,
  i: number,
  j: number,
  k: bigint,
  l: number
) => number
export const webwallet_oneclick_transfer: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: bigint,
  f: number,
  g: number,
  h: number,
  i: number,
  j: number,
  k: number,
  l: bigint,
  m: number
) => number
export const webwallet_pczt_create: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: bigint,
  f: number,
  g: number,
  h: bigint
) => number
export const webwallet_pczt_create_transparent: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: bigint,
  f: number,
  g: number,
  h: bigint
) => number
export const webwallet_pczt_orchard_migration_create: (
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
  g: bigint,
  h: number
) => number
export const webwallet_pczt_prove_and_send: (a: number, b: number) => number
export const webwallet_pczt_shield_create: (a: number, b: number, c: bigint) => number
export const webwallet_prepare_sync_batch: (a: number, b: number, c: number) => number
export const webwallet_prepare_sync_batch_interruptible: (
  a: number,
  b: number,
  c: number,
  d: number
) => number
export const webwallet_prepare_sync_batch_optimized: (a: number, b: number) => number
export const webwallet_replay_journal_entries: (a: number, b: number, c: number) => number
export const webwallet_rescan_range: (a: number, b: number, c: number) => number
export const webwallet_scan_journal_entry: (a: number, b: number, c: number) => number
export const webwallet_send_authorized_transactions: (a: number, b: number, c: number) => number
export const webwallet_set_zero_indexer_options: (a: number, b: number, c: number) => void
export const webwallet_sync: (a: number) => number
export const webwallet_sync_next_batch: (a: number, b: number) => number
export const webwallet_sync_next_batch_optimized: (a: number, b: number) => number
export const webwallet_sync_session_setup: (a: number) => number
export const __wbg_wbg_rayon_poolbuilder_free: (a: number, b: number) => void
export const initThreadPool: (a: number) => number
export const wbg_rayon_poolbuilder_build: (a: number) => void
export const wbg_rayon_poolbuilder_numThreads: (a: number) => number
export const wbg_rayon_poolbuilder_receiver: (a: number) => number
export const wbg_rayon_start_worker: (a: number) => void
export const rust_sqlite_wasm_abort: () => void
export const rust_sqlite_wasm_assert_fail: (a: number, b: number, c: number, d: number) => void
export const rust_sqlite_wasm_calloc: (a: number, b: number) => number
export const rust_sqlite_wasm_free: (a: number) => void
export const rust_sqlite_wasm_getentropy: (a: number, b: number) => number
export const rust_sqlite_wasm_localtime: (a: number) => number
export const rust_sqlite_wasm_malloc: (a: number) => number
export const rust_sqlite_wasm_realloc: (a: number, b: number) => number
export const sqlite3_os_end: () => number
export const sqlite3_os_init: () => number
export const task_worker_entry_point: (a: number, b: number) => void
export const __wbg_intounderlyingbytesource_free: (a: number, b: number) => void
export const __wbg_intounderlyingsink_free: (a: number, b: number) => void
export const __wbg_intounderlyingsource_free: (a: number, b: number) => void
export const intounderlyingbytesource_autoAllocateChunkSize: (a: number) => number
export const intounderlyingbytesource_cancel: (a: number) => void
export const intounderlyingbytesource_pull: (a: number, b: number) => number
export const intounderlyingbytesource_start: (a: number, b: number) => void
export const intounderlyingbytesource_type: (a: number) => number
export const intounderlyingsink_abort: (a: number, b: number) => number
export const intounderlyingsink_close: (a: number) => number
export const intounderlyingsink_write: (a: number, b: number) => number
export const intounderlyingsource_cancel: (a: number) => void
export const intounderlyingsource_pull: (a: number, b: number) => number
export const rustsecp256k1_v0_14_default_error_callback_fn: (a: number, b: number) => void
export const rustsecp256k1_v0_14_default_illegal_callback_fn: (a: number, b: number) => void
export const rustsecp256k1_v0_14_context_create: (a: number) => number
export const rustsecp256k1_v0_14_context_destroy: (a: number) => void
export const __wasm_bindgen_func_elem_16781: (a: number, b: number, c: number, d: number) => void
export const __wasm_bindgen_func_elem_16798: (a: number, b: number, c: number, d: number) => void
export const __wasm_bindgen_func_elem_12683: (a: number, b: number, c: number) => void
export const __wasm_bindgen_func_elem_16783: (a: number, b: number, c: number) => void
export const __wasm_bindgen_func_elem_12605: (a: number, b: number) => void
export const memory: WebAssembly.Memory
export const __wbindgen_export: (a: number, b: number) => number
export const __wbindgen_export2: (a: number, b: number, c: number, d: number) => number
export const __wbindgen_export3: (a: number) => void
export const __wbindgen_export4: (a: number, b: number, c: number) => void
export const __wbindgen_export5: (a: number, b: number) => void
export const __wbindgen_add_to_stack_pointer: (a: number) => number
export const __wbindgen_thread_destroy: (a?: number, b?: number, c?: number) => void
export const __wbindgen_start: (a: number) => void
