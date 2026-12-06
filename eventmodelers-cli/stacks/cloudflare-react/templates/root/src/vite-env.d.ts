/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE?: string;
  readonly VITE_BACKEND_URL?: string;
  readonly VITE_DATA_MODE?: 'mock' | 'live';
  readonly VITE_MOCK_SAMPLE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
