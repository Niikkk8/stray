// Shapes that cross the boundary between the main process and the pages. Types only.
import type { WorldCommand, WorldEvent } from './behaviour/world'
import type { AccessoryId, CoatId, CodeChange, SignId } from '@stray/protocol'
import type { ChatEntry } from './friends/chatLog'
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
  /** the cat's name */
  name: string
  /** the person: your nickname for them, or the name they set; empty = neither */
  who: string
  /** your nickname for them, if you gave one */
  nick: string
  /** both together, for sentences: "Niket (Biscuit)" */
  label: string
  online: boolean
  coat: CoatId
  accessory: AccessoryId
  /** messages not read yet */
  unread: number
}
export interface RelayView {
  status: RelayStatus
  friends: RelayFriend[]
  code: string | null
  /** false on a server without recovery keys (an older one, or your own) */
  canRestore: boolean
  /** Windows could not open the old sign-in, so this is a new cat */
  signInLost: boolean
  /** the server passes your own name on to friends */
  canName: boolean
  /** the friend your cat is at right now */
  trip: string | null
}
export type RestoreReply = 'ok' | 'bad' | 'not_found' | 'limit' | 'offline' | 'unavailable'
/** A newer version, or null. `kind` says what this copy can do about it. */
export interface UpdateView {
  kind: 'installed' | 'portable' | 'off'
  version: string | null
}
interface GetResult {
  settings: Settings
  info: Info
  relay: RelayView
  update: UpdateView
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
  /** a new friend code for your cat; the old one stops working */
  changeCode(): Promise<CodeChange>
  addFriend(code: string): Promise<AddFriendReply>
  removeFriend(code: string): Promise<Settings>
  visit(code: string): Promise<string>
  /** opens the messages window with this friend */
  message(code: string): Promise<string>
  /** the recovery key as it is shown to a person, or null while the server does not know it */
  key(): Promise<string | null>
  /** asks where to save the key as a text file */
  saveKey(): Promise<'saved' | 'cancelled' | 'failed'>
  /** makes a new key; the old one stops working */
  newKey(): Promise<string | null>
  restore(key: string): Promise<RestoreReply>
  /** the cat was moved to another computer: take it back, or start over with a new one */
  bringBack(): Promise<RestoreReply>
  startNew(): Promise<string>
  /** send a friend a sign; resolves to 'sent', 'maybe' (they look offline), 'offline' or 'unknown' */
  sign(code: string, sign: SignId): Promise<string>
  respond(id: number, action: FriendAction): Promise<string>
  retryRelay(): Promise<string>
  allowVisits(code: string, allow: boolean): Promise<Settings>
  /** what you call a friend, only on this computer; '' takes it away */
  nickname(code: string, name: string): Promise<Settings>
  block(code: string): Promise<Settings>
  unblock(code: string): Promise<Settings>
  report(code: string, reason: ReportReason): Promise<Settings>
  replayIntro(): Promise<string>
  openDataFolder(): Promise<string>
  openLogFile(): Promise<string>
  /** `confirmed` is what the person said in the window's own confirmation */
  reset(what: 'cat' | 'all', confirmed: true): Promise<string>
  /** quits, installs the downloaded version and starts again; 'busy' while a visit is going on */
  restartToUpdate(): Promise<'ok' | 'busy' | 'none'>
  onUpdate(fn: (d: UpdateView) => void): void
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
  /** brings a cat back with its recovery key */
  restore(key: string): Promise<RestoreReply>
  /** closes the window and starts the cat */
  done(): Promise<string>
}

export interface ChatFriend {
  /** the friendship, with its server: stays when they change their code */
  id: string
  code: string
  /** short, under the cat: the person if known, else the cat */
  name: string
  /** "Niket (Biscuit)" */
  label: string
  online: boolean
  coat: CoatId
  accessory: AccessoryId
  unread: number
}
export interface ChatView {
  friends: ChatFriend[]
  /** the conversation on show */
  open: string | null
  /** the friend whose conversation was open when they left your friends list; id null = it was never on show */
  gone: { id: string | null; name: string } | null
  /** the sign being answered, until the answer is sent */
  about: SignId | null
  entries: ChatEntry[]
  /** why nothing can be sent right now, or 'ok' */
  state: 'ok' | 'off' | 'offline' | 'unavailable'
}
/** What the messages window may call. Exposed as window.stray by preloadChat.ts. */
export interface ChatApi {
  get(): Promise<ChatView>
  open(code: string): Promise<string>
  send(code: string, text: string, about: SignId | null): Promise<boolean>
  retry(code: string, key: number): Promise<string>
  /** deletes this conversation on this computer */
  clear(code: string): Promise<string>
  block(code: string): Promise<string>
  report(code: string, reason: ReportReason): Promise<string>
  turnOn(): Promise<string>
  onView(fn: (v: ChatView) => void): void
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
