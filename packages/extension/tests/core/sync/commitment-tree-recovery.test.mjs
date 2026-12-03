import { test as it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  isIncompleteCommitmentTreeError,
  runWithCommitmentTreeRecovery
} from '../../../src/core/worker/commitment-tree-recovery.ts'
import { decodeWorkerRpcError, encodeWorkerRpcError } from '../../../src/core/worker/rpc-errors.ts'
import {
  TRANSFER_SYNC_REQUIRED_MESSAGE,
  ZCASH_SYNC_REQUIRED
} from '../../../src/core/zcash/transfer-result.ts'

const describe = it.describe

describe('commitment tree recovery', () => {
  it('refreshes cold subtree roots before building a PCZT', async () => {
    let fresh = false
    let refreshes = 0
    let operations = 0

    const result = await runWithCommitmentTreeRecovery({
      refresh: async () => {
        refreshes += 1
        fresh = true
      },
      recover: async () => assert.fail('A successful build must not scan blocks'),
      pendingScanBlocks: async () => assert.fail('A successful build must not check scan lag'),
      operation: async () => {
        operations += 1
        assert.equal(fresh, true)
        return 'pczt'
      }
    })

    assert.equal(result, 'pczt')
    assert.equal(refreshes, 1)
    assert.equal(operations, 1)
  })

  it('refreshes and retries TreeIncomplete once', async () => {
    let refreshes = 0
    let recoveries = 0
    let operations = 0

    const result = await runWithCommitmentTreeRecovery({
      refresh: async () => {
        refreshes += 1
      },
      recover: async () => {
        recoveries += 1
      },
      pendingScanBlocks: async () => assert.fail('Tree recovery must not require a lag check'),
      operation: async () => {
        operations += 1
        if (operations === 1) {
          throw new Error(
            'Failed to create PCZT for transfer: CommitmentTree(Query(TreeIncomplete([])))'
          )
        }
        return 'txid'
      }
    })

    assert.equal(result, 'txid')
    assert.equal(refreshes, 1)
    assert.equal(recoveries, 1)
    assert.equal(operations, 2)
  })

  it('does not retry unrelated transaction failures', async () => {
    const expected = new Error('Failed to create PCZT: InsufficientFunds')
    let refreshes = 0
    let operations = 0

    await assert.rejects(
      runWithCommitmentTreeRecovery({
        refresh: async () => {
          refreshes += 1
        },
        recover: async () => assert.fail('Unrelated errors must not scan blocks'),
        pendingScanBlocks: async () => assert.fail('Unrelated errors must not check scan lag'),
        operation: async () => {
          operations += 1
          throw expected
        }
      }),
      error => error === expected
    )

    assert.equal(refreshes, 1)
    assert.equal(operations, 1)
  })

  it('preserves the transparent history spend guard after one recovery attempt', async () => {
    const incomplete = new Error('Transparent inputs need more history')
    incomplete.name = 'TransparentHistoryIncomplete'
    let recoveries = 0
    let attempts = 0

    await assert.rejects(
      runWithCommitmentTreeRecovery({
        refresh: async () => {},
        recover: async () => {
          recoveries += 1
        },
        pendingScanBlocks: async () => assert.fail('History recovery must not require a lag check'),
        operation: async () => {
          attempts += 1
          throw incomplete
        }
      }),
      error => error === incomplete
    )

    assert.equal(recoveries, 1)
    assert.equal(attempts, 2)
  })

  for (const [pending, remaining, success] of [
    [292, 0, true],
    [292, 0, false],
    [292, 10, false],
    [0, 0, false],
    [556, 556, false]
  ]) {
    it(`handles a rejected proposal with ${pending} blocks pending and ${remaining} left (funds selectable: ${success})`, async () => {
      const insufficient = new Error(
        'Failed to propose transfer. Possibly insufficient permitted funds: InsufficientFunds { available: Zatoshis(0), required: Zatoshis(510000) }'
      )
      let outstanding = pending
      let recovered = false
      let submissions = 0
      const transfer = runWithCommitmentTreeRecovery({
        refresh: async () => {},
        pendingScanBlocks: async () => outstanding,
        recover: async blocks => {
          assert.equal(recovered, false)
          assert.equal(blocks, pending)
          outstanding = remaining
          recovered = true
        },
        operation: async () => {
          if (!recovered || !success) throw insufficient
          submissions += 1
          return 'txid'
        }
      })
      if (success) {
        assert.equal(await transfer, 'txid')
        assert.equal(submissions, 1)
      } else {
        await assert.rejects(transfer, error => {
          if (remaining === 0) return error === insufficient
          const rpcError = JSON.parse(JSON.stringify(encodeWorkerRpcError(error)))
          const decoded = decodeWorkerRpcError(rpcError)
          assert.equal(decoded.code, ZCASH_SYNC_REQUIRED)
          assert.equal(decoded.message, TRANSFER_SYNC_REQUIRED_MESSAGE)
          assert.equal(rpcError.error, TRANSFER_SYNC_REQUIRED_MESSAGE)
          return true
        })
        assert.equal(submissions, 0)
      }
      assert.equal(recovered, pending === 292)
    })
  }

  it('matches the WASM error and wraps all PCZT build paths', () => {
    assert.equal(
      isIncompleteCommitmentTreeError(
        'CommitmentTree(Query(TreeIncomplete([(Address { level: Level(0), index: 1 })])))'
      ),
      true
    )

    const worker = readFileSync(
      new URL('../../../src/core/worker/zcash.worker.ts', import.meta.url),
      'utf-8'
    )
    for (const method of [
      'w.pczt_create(',
      'w.pczt_shield_create(',
      'w.oneclick_transfer(',
      'w.oneclick_pczt_shield_dynamic_fee('
    ]) {
      const methodIndex = worker.indexOf(method)
      assert.notEqual(methodIndex, -1)
      const wrapperIndex = worker.lastIndexOf('runWithFreshCommitmentTrees(', methodIndex)
      assert.ok(wrapperIndex !== -1 && methodIndex - wrapperIndex < 1_500)
    }
  })
})
