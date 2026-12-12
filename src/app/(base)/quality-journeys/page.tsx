import { redirectHistory, type HistoryBookmark } from '../conversations/history-redirect'

export default async function HistoryBookmarkPage(props: HistoryBookmark) {
  return redirectHistory(props, 'journeys')
}
