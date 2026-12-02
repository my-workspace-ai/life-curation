import { createContext, use, useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import {
  AppState,
  Dimensions,
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type HostInstance,
  type KeyboardEvent,
  type ScrollViewInstance,
  type ScrollViewProps,
  type ViewProps,
} from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { keyboardTopOf, revealDelta } from '@/lib/keyboardReveal';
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
  onScrollBeginDrag,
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
  const measured = useRef<{ field: HostInstance; height: number } | null>(null);
  // 긴 입력칸의 아래 끝을 따라가는 중 (스크롤 애니메이션 도중에 다시 재도 이어 간다). 손으로 끌면 멈춘다
  const following = useRef<HostInstance | null>(null);
  const keyboardTop = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reveal = useCallback(() => {
    const field = TextInput.State.currentlyFocusedInput();
    const top = keyboardTop.current;
    const list = scroll.current;
    if (!focusInside.current || !field || top === null || !list || AppState.currentState !== 'active') return;
    list.measureInWindow((_x, viewTop, _w, viewHeight) => {
      field.measureInWindow((_fx, fieldTop, _fw, fieldHeight) => {
        const before = measured.current?.field === field ? measured.current.height : fieldHeight;
        measured.current = { field, height: fieldHeight };
        const run = (blockBottom: number | null) => {
          const delta = revealDelta({
            fieldTop,
            fieldBottom: fieldTop + fieldHeight,
            blockBottom,
            viewTop,
            visibleBottom: Math.min(top, viewTop + viewHeight),
            margin: keyboardReveal.margin,
            grew: following.current === field && fieldHeight > before ? Infinity : fieldHeight - before,
          });
          if (Math.abs(delta) < 1) return;
          if (delta > 0) following.current = field;
          list.scrollTo({ y: Math.max(0, offset.current + delta), animated: !reduced });
        };
        if (block.current) block.current.measureInWindow((_bx, y, _bw, h) => run(y + h));
        else run(null);
      });
    });
  }, [reduced]);

  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  // 시스템이 스스로 하는 스크롤이 끝난 뒤 위치를 잰다
  const revealSoon = useCallback(
    (delay: number = duration.press) => {
      cancel();
      timer.current = setTimeout(reveal, delay);
    },
    [cancel, reveal],
  );

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      const top = keyboardTopOf(e.endCoordinates, Dimensions.get('window').height);
      if (top === null) return;
      keyboardTop.current = top;
      revealSoon();
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      keyboardTop.current = null;
    });
    // 다른 앱에 다녀오는 동안에는 재지 않고, 돌아와 화면이 안정된 뒤 한 번 다시 맞춘다
    const app = AppState.addEventListener('change', (state) => {
      if (state !== 'active') cancel();
      else if (keyboardTop.current !== null) revealSoon(duration.slow);
    });
    return () => {
      show.remove();
      hide.remove();
      app.remove();
      cancel();
    };
  }, [cancel, revealSoon]);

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
        onScrollBeginDrag={(e) => {
          following.current = null;
          onScrollBeginDrag?.(e);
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
 * 아래가 화면 끝에 닿는 영역을 키보드 높이만큼 줄인다. 시트 안에서도 같은 값이면 된다.
 * KeyboardAvoidingView 는 쓰지 않는다. 앱이 백그라운드로 갈 때 iOS 가 보내는 빈 키보드 이벤트(좌표·높이 0)를
 * 화면 전체를 덮은 키보드로 계산해 영역 높이가 0이 된다.
 * Android 는 시스템이 피한다.
 */
function BottomKeyboardAvoider({ children }: { children: ReactNode }) {
  const [bottom, setBottom] = useState(0);
  const current = useRef(0);

  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const set = (next: number, e: KeyboardEvent) => {
      if (next === current.current) return;
      current.current = next;
      Keyboard.scheduleLayoutAnimation(e);
      setBottom(next);
    };
    const show = Keyboard.addListener('keyboardWillShow', (e) => {
      const windowHeight = Dimensions.get('window').height;
      const top = keyboardTopOf(e.endCoordinates, windowHeight);
      if (top !== null) set(Math.max(0, windowHeight - top), e);
    });
    const hide = Keyboard.addListener('keyboardWillHide', (e) => set(0, e));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  return <View style={[styles.flex, { paddingBottom: bottom }]}>{children}</View>;
}

const styles = StyleSheet.create({ flex: { flex: 1 } });
