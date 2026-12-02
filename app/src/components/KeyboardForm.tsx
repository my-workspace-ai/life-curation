import { createContext, use, useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import {
  Dimensions,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type HostInstance,
  type ScrollViewInstance,
  type ScrollViewProps,
  type ViewProps,
} from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { revealDelta } from '@/lib/keyboardReveal';
import { duration, keyboardReveal } from '@/theme/tokens';

type Block = HostInstance | null;
const BlockContext = createContext<(block: Block, on: boolean) => void>(() => {});

/**
 * 입력칸과 그 아래 저장 버튼을 묶는다 (겹쳐 쓰지 않는다).
 * KeyboardFormScroll 안에서 이 묶음의 입력칸에 초점이 오면 버튼까지 키보드 위로 올린다.
 */
export function KeyboardBlock({ children, ...rest }: ViewProps) {
  const enter = use(BlockContext);
  const ref = useRef<HostInstance>(null);
  return (
    <View {...rest} ref={ref} collapsable={false} onFocus={() => enter(ref.current, true)} onBlur={() => enter(ref.current, false)}>
      {children}
    </View>
  );
}

/**
 * 입력칸이 있는 화면의 공용 ScrollView.
 * - 키보드 높이만큼 아래 여백을 두고, 초점이 온 입력칸(과 KeyboardBlock 묶음)을 키보드 위로 올린다
 * - 키보드는 아래로 끌거나 바깥을 누르면 닫힌다
 * - avoid="inset"(기본): ScrollView 여백으로 피한다
 * - avoid="resize": 높이를 줄여 피한다. 아래가 화면 끝에 닿는 영역에서만 쓴다.
 *   탭 화면(시스템이 탭 바 여백을 더해 inset 이면 두 번 들어간다)과 시트(inset 이 시트 위 빈 높이만큼 모자란다)용
 */
export function KeyboardFormScroll({
  avoid = 'inset',
  ref,
  children,
  onScroll,
  onContentSizeChange,
  onFocus,
  onBlur,
  ...rest
}: ScrollViewProps & { avoid?: 'inset' | 'resize'; ref?: Ref<ScrollViewInstance | null> }) {
  const scroll = useRef<ScrollViewInstance>(null);
  useImperativeHandle(ref, () => scroll.current as ScrollViewInstance, []);
  const reduced = useReducedMotion();
  const offset = useRef(0);
  // 이 화면의 입력칸에 초점이 있는지 (뒤에 깔린 다른 화면은 움직이지 않는다)
  const focusInside = useRef(false);
  const block = useRef<Block>(null);
  const keyboardTop = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reveal = useCallback(() => {
    const field = TextInput.State.currentlyFocusedInput();
    const top = keyboardTop.current;
    const list = scroll.current;
    if (!focusInside.current || !field || top === null || !list) return;
    list.measureInWindow((_x, viewTop, _w, viewHeight) => {
      field.measureInWindow((_fx, fieldTop, _fw, fieldHeight) => {
        const run = (blockBottom: number | null) => {
          const delta = revealDelta({
            fieldTop,
            fieldBottom: fieldTop + fieldHeight,
            blockBottom,
            viewTop,
            visibleBottom: Math.min(top, viewTop + viewHeight),
            margin: keyboardReveal.margin,
          });
          if (Math.abs(delta) < 1) return;
          list.scrollTo({ y: Math.max(0, offset.current + delta), animated: !reduced });
        };
        if (block.current) block.current.measureInWindow((_bx, y, _bw, h) => run(y + h));
        else run(null);
      });
    });
  }, [reduced]);

  // 시스템이 스스로 하는 스크롤이 끝난 뒤 위치를 잰다
  const revealSoon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(reveal, duration.press);
  }, [reveal]);

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      // '크로스페이드 전환 선호'에서는 좌표가 0으로 온다
      const y = e.endCoordinates.screenY;
      keyboardTop.current = y > 0 ? y : Dimensions.get('window').height - e.endCoordinates.height;
      revealSoon();
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      keyboardTop.current = null;
    });
    return () => {
      show.remove();
      hide.remove();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [revealSoon]);

  const enter = useCallback((b: Block, on: boolean) => {
    if (on) block.current = b;
    else if (block.current === b) block.current = null;
  }, []);

  const body = (
    <BlockContext value={enter}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        automaticallyAdjustKeyboardInsets={avoid === 'inset'}
        scrollEventThrottle={16}
        {...rest}
        ref={scroll}
        onFocus={(e) => {
          focusInside.current = true;
          if (keyboardTop.current !== null) revealSoon();
          onFocus?.(e);
        }}
        onBlur={(e) => {
          focusInside.current = false;
          onBlur?.(e);
        }}
        onScroll={(e) => {
          offset.current = e.nativeEvent.contentOffset.y;
          onScroll?.(e);
        }}
        // 여러 줄 입력이 길어져 저장 버튼이 밀려도 보이게 한다
        onContentSizeChange={(w, h) => {
          if (keyboardTop.current !== null) revealSoon();
          onContentSizeChange?.(w, h);
        }}
      >
        {children}
      </ScrollView>
    </BlockContext>
  );
  return avoid === 'resize' ? <BottomKeyboardAvoider>{body}</BottomKeyboardAvoider> : body;
}

/**
 * KeyboardAvoidingView 는 부모 기준 위치로 계산해 헤더 높이(시트는 시트 위 빈 높이)만큼 모자란다.
 * 시트 안에서는 화면 기준 좌표를 잴 수 없어, 아래가 화면 끝에 닿는 영역이라는 점으로 위 빈 높이를 구한다.
 */
function BottomKeyboardAvoider({ children }: { children: ReactNode }) {
  const [height, setHeight] = useState<number | null>(null);
  const top = height === null ? 0 : Math.max(0, Dimensions.get('window').height - height);
  return (
    <View style={styles.flex} onLayout={(e) => setHeight(e.nativeEvent.layout.height)}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={top}>
        {children}
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({ flex: { flex: 1 } });
