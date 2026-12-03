// drawerClient.ts·drawerNudgeSync.ts 를 Node 에서 불러오기 위한 모듈 대체 (네이티브 모듈 → drawerStub.mjs)
const STUBS = new Set(['expo-notifications', '@react-native-async-storage/async-storage', './supabase', './notifications', './auth']);
export async function resolve(specifier, context, next) {
  if (STUBS.has(specifier)) return { url: new URL('./drawerStub.mjs', import.meta.url).href, shortCircuit: true };
  if (specifier.startsWith('./') && !/\.\w+$/.test(specifier) && context.parentURL?.includes('/src/lib/')) return next(`${specifier}.ts`, context);
  return next(specifier, context);
}
