/// <reference types="vite/client" />

declare const __WALLET_REPOSITORY_URL__: string
declare const __WALLET_RELEASES_URL__: string
/** Every wallet release, newest first (vite.config.ts, src/home/releases.ts) */
declare const __RELEASE_NOTES__: readonly import('./home/releases').Release[]
declare const __LATEST_RELEASE__: import('./home/releases').LatestRelease
