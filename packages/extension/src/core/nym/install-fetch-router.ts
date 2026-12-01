/**
 * Side-effect module: a context imports it before any module that sends requests, so those
 * modules reach the network through the Nym router.
 */
import { NYM_PRIVATE_BROADCAST } from '@/config/nym-private-broadcast'
import { readNymRouting } from '@/infrastructure/chains/nym-private-broadcast-preferences'
import { SETTINGS_STORAGE_KEY } from '@/lib/wallet-settings-storage'
import { installNymFetchRouter } from './fetch-router'
import { nymPrivateFetch } from './private-fetch-relay'
import { classifyNymRequest } from './route-policy'
import { noteNymRouting, setNymRoutingPolicy } from './routing-state'

if (NYM_PRIVATE_BROADCAST.available) {
  setNymRoutingPolicy(classifyNymRequest)
  installNymFetchRouter(globalThis, {
    classify: classifyNymRequest,
    readRouting: readNymRouting,
    tunnelFetch: nymPrivateFetch,
    base: globalThis.location?.href,
    onRouting: noteNymRouting
  })

  // Waits are sized before a request reaches the router, so the choice is also followed here.
  const followRouting = () => void readNymRouting().then(noteNymRouting, () => noteNymRouting(null))
  followRouting()
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && SETTINGS_STORAGE_KEY in changes) followRouting()
  })
}
