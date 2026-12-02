/**
 * Side-effect module: a context imports it before any module that sends requests, so those
 * modules reach the network through the Nym router.
 */
import { NYM_PRIVATE_BROADCAST } from '@/config/nym-private-broadcast'
import { readNymRouting } from '@/infrastructure/chains/nym-private-broadcast-preferences'
import { SETTINGS_STORAGE_KEY } from '@/lib/wallet-settings-storage'
import { installNymFetchRouter } from './fetch-router'
import { nymPrivateFetch } from './private-fetch-relay'
import type { NymRouting } from './private-broadcast-protocol'
import {
  createNymRouteLog,
  describeNymRouting,
  setNymRouteLog,
  type NymRouteLogLevel
} from './route-log'
import { classifyNymRequest } from './route-policy'
import { noteNymRouting, setNymRoutingPolicy } from './routing-state'

if (NYM_PRIVATE_BROADCAST.available) {
  // Debug builds log every Nym request's route and outcome to this context's console.
  const writeLog = __DEBUG_LOGS__
    ? (level: NymRouteLogLevel, line: string) => {
        const text = `[NymRoute] ${line}`
        if (level === 'warn') console.warn(text)
        else console.info(text)
      }
    : null

  const routeLog = writeLog
    ? createNymRouteLog({
        // The service worker has no window; every extension page does.
        context: typeof window === 'undefined' ? 'bg' : 'ui',
        now: () => performance.now(),
        write: writeLog
      })
    : null
  // Callers that decide a request's route themselves write to the same numbered log.
  if (routeLog) setNymRouteLog(routeLog)

  setNymRoutingPolicy(classifyNymRequest)
  installNymFetchRouter(globalThis, {
    classify: classifyNymRequest,
    readRouting: readNymRouting,
    tunnelFetch: nymPrivateFetch,
    base: globalThis.location?.href,
    onRouting: noteNymRouting,
    trace: routeLog ?? undefined
  })

  // Waits are sized before a request reaches the router, so the choice is also followed here.
  let loggedChoice = ''
  const follow = (routing: NymRouting | null) => {
    noteNymRouting(routing)
    if (!writeLog) return
    // Any saved setting triggers a read; only a changed Nym choice is worth a line.
    const choice = describeNymRouting(routing)
    if (choice !== loggedChoice) writeLog('info', choice)
    loggedChoice = choice
  }
  const followRouting = () => void readNymRouting().then(follow, () => follow(null))
  followRouting()
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && SETTINGS_STORAGE_KEY in changes) followRouting()
  })
}
