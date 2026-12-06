/** 장소 종류 글자 → 코스 칸의 종류. 순수 로직 (Node 테스트용) */
export type StopKind = 'meal' | 'cafe' | 'sight';
// 아래 정규식과 kindOfCategory 는 서버(_shared/course.ts)와 같다 (테스트로 비교)
/** 낱말 하나만으로 술집인 말 */
const BAR_STRONG = /술집|주점|포차|포장마차|호프|이자카야|펍|(?:와인|칵테일|위스키|하이볼|맥주|소주|막걸리|사케)\s*(?:바|집|방|창고)(?:$|[\s,>/·()])|(?:오뎅|사케|재즈|라운지|LP|엘피)\s*바|(?:^|[\s,>/·(])바(?:$|[\s,>/·)])/i;
/** 식사·카페·볼거리 낱말이 함께 있으면 술집이 아닌 말 ("치킨/맥주", "와인 레스토랑") */
const BAR_WEAK = /와인|칵테일|위스키|하이볼|맥주|소주|막걸리/;
/** 첫 종류이지만 식사라고 볼 수 없는 술 말 ("안주/맥주", "사케/하이볼") */
const DRINK_ONLY = /^(?:술|주류|안주|사케|전통주|양주)$/;
const MEAL_WORDS = /식당|음식|요리|[한일중양분]식|브런치|레스토랑|다이닝|비스트로|이탈리|프랑스|멕시|스페인|아시아|치킨|통닭|피자|파스타|스테이크|버거|고기|구이|갈비|삼겹|족발|보쌈|곱창|막창|닭|국밥|국수|찌개|전골|찜|탕|횟집|생선|해물|해산물|초밥|스시|라멘|돈까스|카레|타코|샐러드|샌드위치|만두|김밥|떡볶이|바[베비]큐|뷔페|오마카세|(?:^|[\s,>/·(&])[전회](?=$|[\s,>/·)&])/;
const LODGING_WORDS = /숙박|숙소|호텔|모텔|호스텔|펜션|게스트하우스|리조트|글램핑|민박|콘도(?!그)|스테이(?!크|키|션|[\s,/·+&]*카페)/;
/** 카카오는 프랜차이즈의 마지막 카테고리를 브랜드 이름으로 준다 ("커피전문점 > 스타벅스") */
const CAFE_BRANDS = /스타벅스|투썸|이디야|메가MGC|빽다방|컴포즈|폴바셋|파스쿠찌|할리스|엔제리너스|커피빈|탐앤탐스|블루보틀|파리바게뜨|뚜레쥬르|던킨|배스킨라빈스|설빙|공차/i;
const CAFE_WORDS = /카페(?!\s*거리)|커피|디저트|베이커리|제과|빙수|찻집|티하우스|도넛|도너츠|케이크|케익|(?<!찐)빵|베이글|아이스크림|젤라또|마카롱/;
const SIGHT_WORDS = /관광|명소|공원|전시|미술관|뮤지엄|박물관|아트센터|갤러리|서점|소품|편집[숍샵]|산책|전망|데이트|테마|공방|체험|문화|랜드마크|고궁|해변|해수욕장|숲|팝업|쇼핑|도서관|유적|사찰(?!\s*(?:음식|요리|정식))|수목원|식물원|동물원|아쿠아리움|기념관|과학관|영화관|도보여행|둘레길|촬영지|유원지|케이블카|생태(?!\s*(?:탕|찌개|매운탕|요리|전골))|천문대|성곽|캠핑장|야영장|극장(?!식)|공연장|한옥마을|휴양림|축제/;
/** 낱말 전체이거나 낱말 끝일 때만 볼거리 ("전통시장", "카페거리". "시장통닭"과 "먹거리 식당"은 아니다) */
const SIGHT_WORD_END = /^(?:궁|산|섬|절|성|능|릉|탑|강|호수|하천|계곡|폭포|동굴|등대|저수지|온천)$|(?:시장|정원|(?<!먹)거리)(?=$|[\s,>/·()])/;
/** 코스에 넣지 않는 업종 */
const ERRAND_WORDS = /미용|헤어|네일|피부|왁싱|마사지|스파(?!게티|클링|이시|이스)|찜질|사우나|목욕|의류|옷가게|패션(?!후르츠|프루[트츠])|안경|화장품|헬스|피트니스|필라테스|요가|병원|의원|치과|약국|사진관|세탁|편의점|주차장|부동산|학원|주유소|(?:마트|은행)(?=$|[\s,>/])/;

/** 함께 적힌 종류를 나누는 글자 ("이자카야/일식", "카페, 와인바") */
const KIND_SEPARATOR = /[/,·+&]/;

/**
 * 네이버 지도 리스트에서 가져온 장소의 업종(`mcidName`, docs/api-contract.md "네이버 지도 리스트 가져오기")은
 * 낱말 판정으로는 틀리는 값이 있다 ("BAR"는 영어, "여행"·"생활,편의"는 낱말에 없어 식사가 된다).
 * 업종 이름 전체가 같을 때만 여기서 정한다. 쉼표·공백 차이는 무시한다. 없는 값은 아래 낱말 판정으로 간다.
 * 위 정규식과 달리 서버(_shared/course.ts)에는 아직 없다.
 */
const NAVER_KIND: Readonly<Record<string, StopKind | 'bar' | null>> = {
  BAR: 'bar',
  '술집': 'bar',
  '음식점': 'meal',
  '카페': 'cafe',
  '카페,디저트': 'cafe',
  '여행': 'sight',
  '여행,명소': 'sight',
  '문화,예술': 'sight',
  '스포츠,레저': 'sight',
  '숙박': null,
  '생활,편의': null,
  '생활': null,
  '교육,학문': null,
  '공공,사회기관': null,
  '금융,보험': null,
  '자동차': null,
  '병원,의료': null,
  '기타': null,
};

function naverKind(category: string): StopKind | 'bar' | null | undefined {
  const key = category.trim().replace(/\s*[,/·]\s*/g, ',').replace(/\s+/g, '');
  if (Object.hasOwn(NAVER_KIND, key)) return NAVER_KIND[key];
  const upper = key.toUpperCase();
  return upper === 'BAR' ? 'bar' : undefined;
}

/** 술집을 구분한 종류 */
export function classify(category: string): StopKind | 'bar' | null {
  const naver = naverKind(category);
  if (naver !== undefined) return naver;
  const parts = category.split(KIND_SEPARATOR).map((p) => p.trim()).filter((p) => p !== '');
  const [first = ''] = parts;
  // 술집이나 숙소가 다른 종류와 함께 적히면 첫 종류를 따른다. 술 이름은 첫 종류가 술이 아닐 때만
  const weak = BAR_WEAK.test(category) && !BAR_WEAK.test(first) && !DRINK_ONLY.test(first);
  const c = parts.length > 1 && (BAR_STRONG.test(category) || LODGING_WORDS.test(category) || weak) ? first : category.trim();
  if (c === '' || LODGING_WORDS.test(c)) return null;
  if (CAFE_BRANDS.test(c)) return 'cafe';
  // 펍은 식사 낱말이 함께 있으면 식사 ("수제버거 펍")
  const pubMeal = /펍/.test(c) && MEAL_WORDS.test(c.replaceAll('음식점', ''));
  if (BAR_STRONG.test(pubMeal ? c.replaceAll('펍', '') : c)) return 'bar';
  if (CAFE_WORDS.test(c)) return 'cafe';
  if (SIGHT_WORDS.test(c) || (SIGHT_WORD_END.test(c) && !(parts.length > 1 && MEAL_WORDS.test(first)))) return 'sight';
  if (ERRAND_WORDS.test(c)) return null;
  return BAR_WEAK.test(c) && !MEAL_WORDS.test(c) ? 'bar' : 'meal';
}

/** 종류 → 코스 칸의 종류. 숙소·술집·미용실 같은 업종은 null */
export function kindOfCategory(category: string | null | undefined): StopKind | null {
  const kind = classify(category ?? '');
  return kind === 'bar' ? null : kind;
}
