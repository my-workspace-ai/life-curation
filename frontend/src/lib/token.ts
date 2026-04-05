import Cookies from 'js-cookie';

const TOKEN_KEY = 'lc_token';

export const saveToken = (token: string) => {
  Cookies.set(TOKEN_KEY, token, { expires: 1, sameSite: 'lax' }); // 1일
};

export const getToken = (): string | null => {
  return Cookies.get(TOKEN_KEY) ?? null;
};

export const removeToken = () => {
  Cookies.remove(TOKEN_KEY);
};
