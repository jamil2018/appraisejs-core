import { redirectHistory, type HistoryBookmark } from './history-redirect'

export default async function HistoryBookmarkPage(props: HistoryBookmark) {
  return redirectHistory(props, 'chats')
}
