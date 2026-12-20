// Shapes that cross the boundary between the main process and the pages. Types only.
import type { WorldCommand, WorldEvent } from './behaviour/world'
import type { SignId } from '@stray/protocol'
import type { FriendAction, ReportReason, Settings } from './settings/schema'

export interface OverlayInit {
  /** window size in CSS px */
  width: number
  height: number
  /** y of the floor line (work area bottom) inside the window */
  floorY: number
  /** cat size in CSS px */
  size: number
  settings: Settings
  capture: boolean
}

export interface Info {
  appName: string
  version: string
  privacyTitle: string
  privacyDetail: string
  license: string
  transport: 'simulator' | 'relay' | 'supabase'
  dataDir: string
  packaged: boolean
}
export type RelayStatus =
  | { state: 'idle' }
  | { state: 'connecting'; attempt: number }
  | { state: 'connected'; code: string }
  | { state: 'reconnecting'; inMs: number; reason: string; attempt: number }
  | { state: 'failed'; reason: string }
export interface RelayFriend {
  id: number
  kind: 'friend' | 'incoming' | 'outgoing' | 'blocked'
  code: string
  name: string
  online: boolean
}
export interface RelayView {
  status: RelayStatus
  friends: RelayFriend[]
  code: string | null
}
interface GetResult {
  settings: Settings
  info: Info
  relay: RelayView
}
export type AddFriendReply =
  { ok: true; code: string; settings: Settings; status?: string } | { ok: false; reason: string }

/** What the overlay page may call. Exposed as window.stray by preloadOverlay.ts. */
export interface OverlayApi {
  ready(): void
  hit(overCat: boolean): void
  event(ev: WorldEvent): void
  onInit(fn: (d: OverlayInit) => void): void
  onCursor(fn: (d: { x: number; y: number } | null) => void): void
  onCommand(fn: (d: WorldCommand) => void): void
  onSettings(fn: (d: Settings) => void): void
  onPaused(fn: (paused: boolean) => void): void
  onDev(fn: (cmd: string) => void): void
  /** the person right-clicked the cat: main shows the small menu */
  menu(): void
}

/** What the settings page may call. Exposed as window.stray by preloadSettings.ts. */
export interface SettingsApi {
  get(): Promise<GetResult>
  set(patch: Partial<Settings>): Promise<Settings>
  addFriend(code: string): Promise<AddFriendReply>
  removeFriend(code: string): Promise<Settings>
  visit(code: string): Promise<string>
  /** send a friend a sign; resolves to 'sent', 'offline' or 'unknown' */
  sign(code: string, sign: SignId): Promise<string>
  /** send a friend a sign; resolves to 'sent', 'offline' or 'unknown' */
  sign(code: string, sign: SignId): Promise<string>
  respond(id: number, action: FriendAction): Promise<string>
  retryRelay(): Promise<string>
  allowVisits(code: string, allow: boolean): Promise<Settings>
  block(code: string): Promise<Settings>
  unblock(code: string): Promise<Settings>
  report(code: string, reason: ReportReason): Promise<Settings>
  replayIntro(): Promise<string>
  openDataFolder(): Promise<string>
  openLogFile(): Promise<string>
  /** `confirmed` is what the person said in the window's own confirmation */
  reset(what: 'cat' | 'all', confirmed: true): Promise<string>
  onSettings(fn: (d: Settings) => void): void
  onRelay(fn: (d: RelayView) => void): void
  onNotice(fn: (text: string) => void): void
}

export interface IntroState {
  settings: Settings
  appName: string
  /** the friend code to give out, or null while the relay has not assigned one */
  code: string | null
  /** stray://add/<code>, or null with the code */
  link: string | null
  packaged: boolean
}
/** What the first-run window may call. Exposed as window.stray by preloadIntro.ts. */
export interface IntroApi {
  get(): Promise<IntroState>
  set(patch: Partial<Settings>): Promise<Settings>
  addFriend(code: string): Promise<AddFriendReply>
  /** closes the window and starts the cat */
  done(): Promise<string>
}

interface InviteState {
  code: string
  relay: boolean
}
export interface InviteResult {
  ok: boolean
  message: string
}
/** What the invite question may call. Exposed as window.stray by preloadInvite.ts. */
export interface InviteApi {
  get(): Promise<InviteState>
  answer(add: boolean): Promise<InviteResult>
}
