import axios from 'axios';

let initialized = false;

const PUBLIC_PATHS = ['/', '/models', '/docs', '/login', '/register'];

function handleUnauthorized() {
  const hadToken = !!localStorage.getItem('token');
  localStorage.removeItem('token');
  localStorage.removeItem('user');

  const pathname = window.location.pathname;
  const isPublic =
    PUBLIC_PATHS.some((p) => pathname === p) || pathname.startsWith('/chat/session/');
  if (hadToken || !isPublic) {
    if (pathname !== '/login' && pathname !== '/register') {
      const redirect = encodeURIComponent(pathname + window.location.search);
      window.location.href = `/login?redirect=${redirect}`;
    }
  }
}

function handleForbidden(message?: string) {
  window.dispatchEvent(
    new CustomEvent('pm:forbidden', {
      detail: message || '权限不足，无法执行该操作',
    }),
  );
}

export function setupAxiosInterceptors(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  // Wrap fetch so ServerContext / ChatContext 401s also redirect immediately
  const origFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await origFetch(input, init);
    if (res.status === 401) {
      handleUnauthorized();
    } else if (res.status === 403) {
      handleForbidden();
    }
    return res;
  };

  axios.interceptors.request.use((config) => {
    const token = localStorage.getItem('token');
    if (token && !config.headers.Authorization) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  });

  axios.interceptors.response.use(
    (response) => response,
    (error) => {
      const status = error?.response?.status;
      if (status === 401) {
        handleUnauthorized();
      } else if (status === 403) {
        handleForbidden(error?.response?.data?.error);
      }
      return Promise.reject(error);
    },
  );
}
