import { Share } from 'react-native';

import { shareMessage, type OwnerPoll } from './polls';

/** iOS 공유 창을 연다 (카카오톡 등 선택). 링크가 없으면 false */
export async function sharePoll(poll: Pick<OwnerPoll, 'title' | 'shareUrl'>): Promise<boolean> {
  const message = shareMessage(poll);
  if (message === null) return false;
  try {
    await Share.share({ message });
  } catch {
    console.log('[poll] share failed');
  }
  return true;
}
