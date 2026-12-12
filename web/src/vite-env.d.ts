/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPERLOG_INGEST_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
