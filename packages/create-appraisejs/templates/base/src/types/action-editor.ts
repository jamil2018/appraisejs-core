/** A code editor installed on this computer that an action's code can be opened in. */
export type ActionEditor = { id: 'vscode' | 'cursor'; name: string }

/** What happened to an action's file since AppraiseJS last saved it. */
export type ActionEditorChanges = {
  /** The editor the code is open in, or null when it is edited in AppraiseJS. */
  editor: ActionEditor | null
  /** The file's text when it was saved there and AppraiseJS doesn't have it yet. */
  handlerSource: string | null
}
