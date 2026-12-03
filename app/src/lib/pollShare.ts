import { Share } from 'react-native';

import type { PollCourse } from './courseSaver';
import { cancelMessage, courseMessage, decisionMessage, shareMessage, type OwnerPoll, type PollOption } from './polls';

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

/** 정한 곳을 친구에게 알린다 (iOS 공유 창) */
export async function shareDecision(poll: OwnerPoll, option: PollOption, date: string | null): Promise<void> {
  try {
    await Share.share({ message: decisionMessage(poll, option, date) });
  } catch {
    console.log('[poll] share failed');
  }
}

/** 약속을 취소했다고 친구에게 알린다 (iOS 공유 창) */
export async function shareCancel(poll: Pick<OwnerPoll, 'title' | 'decidedTitle'>): Promise<void> {
  try {
    await Share.share({ message: cancelMessage(poll) });
  } catch {
    console.log('[poll] share failed');
  }
}

/** 투표 링크에 붙인 코스를 친구에게 보낸다 (iOS 공유 창) */
export async function shareCourse(poll: OwnerPoll, course: PollCourse): Promise<void> {
  const message = courseMessage(poll, course);
  if (message === null) return;
  try {
    await Share.share({ message });
  } catch {
    console.log('[poll] share failed');
  }
}
