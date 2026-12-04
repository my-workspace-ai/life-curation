import AsyncStorage from '@react-native-async-storage/async-storage';

import { createVoters } from './voters';

/** 이 기기의 투표 식별자 */
export const voters = createVoters(AsyncStorage);
