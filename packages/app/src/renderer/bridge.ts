// Typed access to the preload API. Each page gets exactly one of the two interfaces.
import type { IntroApi, InviteApi, OverlayApi, SettingsApi } from '../shared'
export const overlayApi = (window as unknown as { stray: OverlayApi }).stray
export const settingsApi = (window as unknown as { stray: SettingsApi }).stray
export const introApi = (window as unknown as { stray: IntroApi }).stray
export const inviteApi = (window as unknown as { stray: InviteApi }).stray
