/**
 * Ambient type definitions for Chrome MV3 APIs and browser globals so
 * `tsc -p jsconfig.json --noEmit` verifies the entire extension with zero
 * build step and zero runtime dependencies.
 */

declare const chrome: {
  runtime: {
    id?: string;
    getURL?(path: string): string;
    getManifest?(): { version?: string };
    sendMessage(message: any): Promise<any>;
    onMessage: {
      addListener(
        callback: (
          message: any,
          sender: { tab?: { id?: number; url?: string } },
          sendResponse: (response?: any) => void
        ) => boolean | void
      ): void;
      removeListener(callback: (...args: any[]) => any): void;
    };
    onInstalled: { addListener(callback: () => void): void };
    onStartup: { addListener(callback: () => void): void };
  };
  tabs: {
    query(queryInfo: { url?: string }): Promise<Array<{
      id?: number;
      windowId?: number;
      active?: boolean;
      discarded?: boolean;
      status?: string;
      url?: string;
      lastAccessed?: number;
    }>>;
    sendMessage(tabId: number, message: any): Promise<any>;
    update(tabId: number, props: { active?: boolean }): Promise<any>;
    create(props: { url: string; active?: boolean }): Promise<{ id?: number }>;
    onUpdated?: {
      addListener(
        callback: (
          tabId: number,
          changeInfo: { status?: string; url?: string },
          tab: { id?: number; url?: string }
        ) => void
      ): void;
    };
  };
  windows: {
    getLastFocused(): Promise<{ id?: number } | null>;
    update(windowId: number, props: { focused?: boolean }): Promise<any>;
  };
  scripting: {
    insertCSS(opts: { target: { tabId: number }; files: string[] }): Promise<any>;
    executeScript(opts: { target: { tabId: number }; files: string[] }): Promise<any>;
  };
  storage: {
    local: {
      get(key: string): Promise<Record<string, any>>;
      set(items: Record<string, any>): Promise<void>;
      remove?(key: string): Promise<void>;
    };
    sync?: {
      get(key: string): Promise<Record<string, any>>;
      set(items: Record<string, any>): Promise<void>;
      remove?(key: string): Promise<void>;
    };
    session?: {
      get(key: string): Promise<Record<string, any>>;
      set(items: Record<string, any>): Promise<void>;
      remove(key: string): Promise<void>;
      clear(): Promise<void>;
    };
    onChanged?: {
      addListener(
        callback: (
          changes: Record<string, { oldValue?: any; newValue?: any }>,
          areaName: string
        ) => void
      ): void;
      removeListener?(callback: (...args: any[]) => any): void;
    };
  };
  permissions?: {
    contains(permissions: { origins?: string[]; permissions?: string[] }): Promise<boolean>;
    request(permissions: { origins?: string[]; permissions?: string[] }): Promise<boolean>;
  };
  sidePanel?: {
    setPanelBehavior?: (opts: { openPanelOnActionClick: boolean }) => Promise<void>;
  };
};

declare function importScripts(...urls: string[]): void;

declare const module: { exports: any };
declare function require(id: string): any;
declare const process: { versions?: { node?: string } };
declare const Buffer: {
  (...args: any[]): any;
  from(data: Uint8Array | string, encoding?: string): { toString(enc?: string): string };
};

declare module "node:module" {
  export function createRequire(url: string): (id: string) => any;
}

interface Window {
  EloisaContracts: any;
  EloisaAiProviders: any;
  EloisaReliability: {
    LruCache: new (maxEntries?: number, options?: { onEvict?: (val: any, key: any) => void }) => any;
    RequestGate: new () => {
      next(): number;
      isCurrent(token: number): boolean;
      invalidate(): void;
    };
  };
  __ELOISA_ATENCIONES_PREVIAS_BRIDGE__?: boolean;
  PDFLib?: any;
}

declare var EloisaContracts: any;
declare var EloisaAiProviders: any;
declare var EloisaReliability: Window["EloisaReliability"];
