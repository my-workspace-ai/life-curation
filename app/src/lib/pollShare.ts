import { Share } from 'react-native';

import type { PollCourse } from './courseSaver';
import { cancelMessage, changedMessage, courseMessage, decisionMessage, shareMessage, type OwnerPoll, type PollOption } from './polls';
import { wasShared } from './shareOutcome';

/** 공유 창을 연다(카카오톡 등 선택). true = 공유했거나 알 수 없음(Android), false = 닫았거나 보낼 글이 없음 */
export const shareText = async (message: string | null): Promise<boolean> => message !== null && wasShared(() => Share.share({ message }));

export const sharePoll = (poll: Pick<OwnerPoll, 'title' | 'shareUrl'>): Promise<boolean> => shareText(shareMessage(poll));

export const shareDecision = (poll: OwnerPoll, option: PollOption, date: string | null): Promise<boolean> => shareText(decisionMessage(poll, option, date));

export const shareChanged = (poll: OwnerPoll, option: PollOption, before: { date?: string | null; time?: string | null }, after: { date?: string | null; time?: string | null }): Promise<boolean> => shareText(changedMessage(poll, option, before, after));

export const shareCancel = (poll: Pick<OwnerPoll, 'title' | 'decidedTitle'>): Promise<boolean> => shareText(cancelMessage(poll));

/** 투표 링크에 붙인 코스를 친구에게 보낸다 */
export const shareCourse = (poll: OwnerPoll, course: PollCourse): Promise<boolean> => shareText(courseMessage(poll, course));
