import type { JSONContent } from '@tiptap/react'

export interface Library {
  id: string
  title: string
  createdAt: number
}

export interface Group {
  id: string
  libraryId: string
  parentId: string | null
  title: string
}

export interface NoteMeta {
  id: string
  libraryId: string
  groupId: string | null
  title: string
  createdAt: number
  updatedAt: number
  trashAt: number | null
  pinned: boolean
  revision: number
}

export interface NoteSummary extends NoteMeta {
  excerpt: string
}

export interface Note extends NoteMeta {
  body: JSONContent
  contentText: string
  position: NotePosition | null
}

export interface Workspace {
  library: Library
  groups: Group[]
  notes: NoteSummary[]
}

export interface Selection {
  libraryId: string
  groupId: string | null
  noteId: string | null
}

export interface SearchResult {
  id: string
  groupId: string | null
  title: string
  path: string[]
  excerpt: string
  updatedAt: number
}

export interface Account {
  connected: boolean
  connecting: boolean
  planEnabled: boolean
  inferenceVerified: boolean
  modelsReady: boolean
  webVerified: boolean
  diagnostic: ChatGptDiagnostic | null
  selectedModel: string | null
  selectedId: string | null
  error: string
  email: string | null
  accounts: { id: string; label: string; signedIn: boolean }[]
}

export interface Model {
  id: string
  label: string
}

export type Scope = 'note' | 'group' | 'library' | 'web'
export type Action = 'ask' | 'outline' | 'proofread' | 'review' | 'integrate'

export interface NoteSource {
  id: string
  title: string
  path: string[]
  groupId: string | null
  label: number
}

export interface WebSource {
  title: string
  url: string
}

export interface Turn {
  id: string
  action: Action
  scope: Scope
  question: string
  answer: string
  notes: NoteSource[]
  webSources: WebSource[]
  createdAt: number
}

export interface Session {
  id: string
  libraryId: string
  title: string
  updatedAt: number
}

export interface Ask {
  libraryId: string
  noteId: string | null
  groupId: string | null
  sessionId: string | null
  scope: Scope
  action: Action
  question: string
}

type LibraryRef = { libraryId: string }
type NoteRef = { noteId: string }
export interface Commands {
  bootstrap: [undefined, { libraries: Library[]; workspace: Workspace | null; selection: Selection | null; workspaceId: string }]
  workspace: [LibraryRef, Workspace]
  'library:create': [{ title: string }, Library]
  'library:rename': [LibraryRef & { title: string }, Library]
  'group:create': [LibraryRef & { parentId: string | null; title: string }, Group]
  'group:rename': [LibraryRef & { groupId: string; title: string }, Group]
  'group:delete': [LibraryRef & { groupId: string }, void]
  'note:open': [NoteRef, Note]
  'note:create': [LibraryRef & { groupId: string | null; title?: string; body?: JSONContent }, Note]
  'note:save': [{ id: string; revision: number; title: string; body: JSONContent }, NoteSummary]
  'note:move': [NoteRef & { groupId: string | null }, NoteSummary]
  'note:pin': [NoteRef & { pinned: boolean }, NoteSummary]
  'note:trash': [NoteRef, void]
  'note:restore': [NoteRef, NoteSummary]
  'note:purge': [NoteRef, void]
  'trash:list': [LibraryRef, NoteSummary[]]
  search: [LibraryRef & { groupId: string | null; query: string }, SearchResult[]]
  'ui:selection': [Selection, void]
  'ui:reader': [undefined, number]
  'ui:reader-size': [{ size: number }, void]
  'ai:status': [undefined, Account]
  'ai:login': [{ accountId?: string; newAccount?: boolean }, { started: true }]
  'ai:sign-out': [undefined, { connected: false; remoteRevocationConfirmed: boolean }]
  'ai:select': [{ accountId: string }, Account]
  'ai:models': [undefined, Model[]]
  'ai:model': [{ model: string }, { model: string }]
  'ai:test': [undefined, { text: string }]
  'ai:test-web': [undefined, { text: string }]
  'ai:sessions': [LibraryRef, Session[]]
  'ai:conversation': [LibraryRef & { sessionId: string }, { session: Session; turns: Turn[] }]
  'ai:ask': [Ask & { requestId: string }, { session: Session; turn: Turn }]
  'ai:cancel': [{ requestId: string }, void]
  'ai:web-handoff': [Ask, void]
  'clipboard:write': [{ text: string }, void]
  'link:open': [{ url: string }, void]
  'data:location': [undefined, DataLocation]
  'data:open': [undefined, void]
  'data:backup': [LibraryRef, boolean]
  'data:restore': [undefined, Workspace | null]
  'workspace:new': [undefined, boolean]
  'workspace:move': [undefined, boolean]
  'workspace:open': [undefined, boolean]
  'workspace:pack': [undefined, boolean]
  'workspace:restore': [undefined, boolean]
  'note:position': [{ id: string; position: NotePosition }, void]
  'note:targets': [{ query: string }, NoteTarget[]]
  'note:backlinks': [{ id: string }, LinkedNote[]]
  'asset:choose': [{ kind: 'image' | 'pdf' }, string | null]
  'asset:image-bytes': [{ bytes: Uint8Array }, string]
  'asset:copy-image': [{ id: string; png?: Uint8Array }, void]
  'asset:open-pdf': [{ id: string }, void]
  'source:list': [{ query: string }, Source[]]
  'source:get': [{ id: string }, Source]
  'source:save': [{ id?: string; source: SourceFields }, { item: Source; duplicate: boolean }]
  'source:lookup-doi': [{ value: string }, Partial<SourceFields>]
  'source:import': [{ withPdfs: boolean }, { imported: number; duplicates: number; attached: number; copied: number; missing: number; linked: number } | null]
  'source:export': [{ id?: string }, boolean]
  'source:backlinks': [{ id: string }, LinkedNote[]]
  'endnote:bind': [undefined, { name: string; count: number } | null]
  'writing:inspect': [{ body: JSONContent }, WritingInspection]
  'writing:output': [{ body: JSONContent; name: string; mode: 'endnote' | 'plain'; format: 'clipboard' | 'docx' | 'ris'; pngImages?: Record<string, Uint8Array> }, boolean]

}

export interface NotePosition {
  top: number
  anchor: string | null
  offset: number
  reading: boolean
}

export interface Citation {
  refId: string
  label: string
  pdfId: string | null
  pageIndex: number | null
  pageLabel: string
  locator: string
  excerpt: string
}

export interface SourceFields {
  kind: string
  title: string
  authors: string[]
  year: string
  publication: string
  volume: string
  issue: string
  pages: string
  doi: string
  url: string
  pdfId: string | null
}

export interface Source extends SourceFields {
  id: string
}

export interface LinkedNote {
  id: string
  title: string
  libraryId: string
  groupId: string | null
}

export interface NoteTarget {
  id: string
  title: string
  libraryId: string
  libraryTitle: string
}

export interface NoteLink {
  noteId: string
  anchor: string | null
  label: string
}

export interface Figure {
  assetId: string
  caption: string
  width: number
  citation: Citation | null
}

export interface DataLocation {
  location: string
  ready: boolean
  error: string
}

export interface WritingInspection {
  target: string
  unmatched: string[]
  count: number
}

export interface ChatGptDiagnostic {
  step: string
  stage: string
  status: number | null
  code: string
  param: string
  requestId: string
  message: string
  at: number
}
