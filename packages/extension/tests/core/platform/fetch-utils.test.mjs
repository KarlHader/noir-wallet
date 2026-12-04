import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { DedupPromise } from '../../../src/lib/async-utils'
import { installWasmWorkerWindowCompatibility } from '../../../src/core/worker/wasm-worker-runtime'
import {
  FetchHttpError,
  FetchResponseTooLargeError,
  FetchTimeoutError,
  fetchJsonWithTimeout,
  fetchWithTimeout,
  readBoundedResponseBytes
} from '../../../src/lib/fetch-utils'
async function withFetch(mock, action) {
  const originalFetch = globalThis.fetch
  globalThis.fetch = mock
  try {
    return await action()
  } finally {
    globalThis.fetch = originalFetch
  }
}
function hangingResponse(status = 200) {
  let cancelled = false
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"ok":'))
    },
    cancel() {
      cancelled = true
    }
  })
  return {
    response: new Response(body, { status }),
    wasCancelled: () => cancelled
  }
}
test('Zcash WASM transports return a live response and abort with the caller', async () => {
  const { response } = hangingResponse()
  const requestSignals = []
  const runtime = {
    fetch: async (_input, init) => {
      requestSignals.push(init.signal)
      return response
    },
    setTimeout,
    clearTimeout,
    performance
  }
  installWasmWorkerWindowCompatibility(runtime)
  const caller = new AbortController()
  const request = new Request('https://example.test/grpc', { signal: caller.signal })
  assert.equal(await runtime.fetch(request), response)
  assert.equal(await runtime.window.fetch(request), response)
  assert.equal(response.body.locked, false)
  assert.equal(requestSignals.length, 2)
  for (const signal of requestSignals) assert.equal(signal.aborted, false)
  caller.abort(new Error('Scan cancelled'))
  for (const signal of requestSignals) assert.equal(signal.reason, caller.signal.reason)
  await response.body.cancel()
})

describe('bounded fetch response consumption', () => {
  test('times out after headers when the successful body stalls, and cancels its reader', async () => {
    const stalled = hangingResponse()
    await withFetch(
      async () => stalled.response,
      async () => {
        await assert.rejects(
          fetchJsonWithTimeout('https://example.test/data', { timeoutMs: 20 }),
          FetchTimeoutError
        )
        assert.equal(stalled.wasCancelled(), true)
      }
    )
  })
  for (const signalSource of ['options', 'Request']) {
    test(`honors external abort from ${signalSource} during body consumption`, async () => {
      const stalled = hangingResponse()
      const controller = new AbortController()
      const reason = new Error('Caller cancelled')
      const url = 'https://example.test/data'
      await withFetch(
        async () => stalled.response,
        async () => {
          const [input, signal] =
            signalSource === 'Request'
              ? [new Request(url, { signal: controller.signal }), undefined]
              : [url, controller.signal]
          const pending = fetchJsonWithTimeout(input, { signal, timeoutMs: 1000 })
          await new Promise(resolve => setTimeout(resolve, 0))
          controller.abort(reason)
          await assert.rejects(pending, error => error === reason)
          assert.equal(stalled.wasCancelled(), true)
        }
      )
    })
  }
  test('rejects an oversized Content-Length before reading', async () => {
    let cancelled = false
    const response = new Response(
      new ReadableStream({
        cancel() {
          cancelled = true
        }
      }),
      { headers: { 'content-length': '100' } }
    )
    await withFetch(
      async () => response,
      async () => {
        await assert.rejects(
          fetchJsonWithTimeout('https://example.test/data', { maxBytes: 10 }),
          FetchResponseTooLargeError
        )
        assert.equal(cancelled, true)
      }
    )
  })
  test('rejects an oversized streamed body without Content-Length', async () => {
    let cancelled = false
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(12))
        },
        cancel() {
          cancelled = true
        }
      })
    )
    await withFetch(
      async () => response,
      async () => {
        await assert.rejects(
          fetchJsonWithTimeout('https://example.test/data', { maxBytes: 10 }),
          FetchResponseTooLargeError
        )
        assert.equal(cancelled, true)
      }
    )
  })
  test('preserves a bounded JSON error detail and Retry-After', async () => {
    await withFetch(
      async () =>
        new Response(JSON.stringify({ message: 'Try a smaller amount' }), {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '120' }
        }),
      async () => {
        await assert.rejects(
          fetchJsonWithTimeout('https://example.test/data'),
          error =>
            error instanceof FetchHttpError &&
            error.status === 429 &&
            error.detail === 'Try a smaller amount' &&
            error.retryAfter === '120'
        )
      }
    )
  })
  test('bounds a large error body and cancels its stream', async () => {
    let cancelled = false
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('error'.repeat(4000)))
        },
        cancel() {
          cancelled = true
        }
      }),
      { status: 400, headers: { 'content-type': 'text/plain' } }
    )
    await withFetch(
      async () => response,
      async () => {
        await assert.rejects(
          fetchJsonWithTimeout('https://example.test/data'),
          error => error instanceof FetchHttpError && error.detail?.length === 300
        )
        assert.equal(cancelled, true)
      }
    )
  })
  test('times out when an error body stalls', async () => {
    const stalled = hangingResponse(503)
    await withFetch(
      async () => stalled.response,
      async () => {
        await assert.rejects(
          fetchJsonWithTimeout('https://example.test/data', { timeoutMs: 20 }),
          FetchTimeoutError
        )
        assert.equal(stalled.wasCancelled(), true)
      }
    )
  })
  test('preserves an authoritative HTTP status when its ignored body stalls', async () => {
    const stalled = hangingResponse(404)
    await withFetch(
      async () => stalled.response,
      async () => {
        const response = await fetchWithTimeout('https://example.test/data', {
          timeoutMs: 200,
          acceptHttpErrors: 'status-only'
        })
        assert.equal(response.status, 404)
        assert.equal(stalled.wasCancelled(), true)
      }
    )
  })
  test('parses normal JSON and preserves image content type', async () => {
    await withFetch(
      async () => new Response('{"ok":true}'),
      async () => {
        assert.deepEqual(await fetchJsonWithTimeout('https://example.test/data'), { ok: true })
      }
    )
    await withFetch(
      async () =>
        new Response(new Uint8Array([1, 2, 3]), {
          headers: { 'content-type': 'image/png' }
        }),
      async () => {
        const blob = await (await fetchWithTimeout('https://example.test/image')).blob()
        assert.equal(blob.type, 'image/png')
        assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [1, 2, 3])
      }
    )
  })
  test('a failed deduplicated request settles and a later call retries', async () => {
    const dedup = new DedupPromise()
    let calls = 0
    await withFetch(
      async () => {
        calls++
        return calls === 1 ? hangingResponse().response : new Response('{"ok":true}')
      },
      async () => {
        const request = () =>
          dedup.run(() => fetchJsonWithTimeout('https://example.test/data', { timeoutMs: 20 }))
        await assert.rejects(request(), FetchTimeoutError)
        assert.deepEqual(await request(), { ok: true })
        assert.equal(calls, 2)
      }
    )
  })
})

test('Response clients receive a bounded body and preserve status and headers', async () => {
  await withFetch(
    async () => new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }),
    async () => {
      const response = await fetchWithTimeout('https://example.test/data', { timeoutMs: 20 })
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('content-type'), 'application/json')
      assert.deepEqual(await response.json(), { ok: true })
    }
  )
  await withFetch(
    async () => new Response(null, { status: 204 }),
    async () => {
      const response = await fetchWithTimeout('https://example.test/empty')
      assert.equal(response.status, 204)
      assert.equal(await response.text(), '')
    }
  )
})

test('bounded response bytes stop an oversized chunked body without Content-Length', async () => {
  let cancelled = false
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(6))
        controller.enqueue(new Uint8Array(6))
      },
      cancel() {
        cancelled = true
      }
    })
  )

  await assert.rejects(readBoundedResponseBytes(response, 10), FetchResponseTooLargeError)
  assert.equal(cancelled, true)
})

test('a stalled cancellation does not keep the caller pending after the deadline', async () => {
  const body = new ReadableStream({
    cancel() {
      return new Promise(() => {})
    }
  })
  await withFetch(
    async () => new Response(body),
    async () => {
      await assert.rejects(
        fetchWithTimeout('https://example.test/data', { timeoutMs: 20 }),
        FetchTimeoutError
      )
    }
  )
})
