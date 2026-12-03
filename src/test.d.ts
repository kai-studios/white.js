// Type declarations for white-js/test
import type { Server } from 'node:http';
import type { Express } from 'express';
import type { Context, WhiteConfig } from './index.js';

export interface TestRequestOptions {
  json?: unknown;
  form?: Record<string, string>;
  body?: string | Uint8Array;
  headers?: Record<string, string>;
  /** Default 'manual': redirects are not followed, so they can be asserted on. */
  redirect?: 'manual' | 'follow' | 'error';
}

export interface TestResponse<T = any> {
  status: number;
  ok: boolean;
  headers: Headers;
  text: string;
  /** The parsed body when the response is JSON. */
  json: T | undefined;
  /** The Location header, for redirects. */
  location: string | null;
}

export interface TestClient {
  app: Express;
  ctx: Context;
  stop: () => Promise<unknown>;
  url: string;
  /** The cookie jar: kept between calls, as in a browser. */
  cookies: Map<string, string>;
  request(method: string, path: string, options?: TestRequestOptions): Promise<TestResponse>;
  get(path: string, options?: TestRequestOptions): Promise<TestResponse>;
  post(path: string, options?: TestRequestOptions): Promise<TestResponse>;
  put(path: string, options?: TestRequestOptions): Promise<TestResponse>;
  patch(path: string, options?: TestRequestOptions): Promise<TestResponse>;
  delete(path: string, options?: TestRequestOptions): Promise<TestResponse>;
  /** Closes the test server, then runs the onClose handlers of the app. */
  close(): Promise<void>;
}

/** Starts the app on a free port with logging off. */
export function createTestClient(config?: WhiteConfig, options?: { root?: string }): Promise<TestClient>;

export interface TestClusterDefinition {
  config?: WhiteConfig;
  /** Services this one calls; the link is two-way, with a random secret per pair. */
  peers?: string[];
  root?: string;
}

/** Several services in one process, wired to each other. */
export function createTestCluster(
  definitions: Record<string, TestClusterDefinition>,
  options?: { root?: string },
): Promise<{ services: Record<string, TestClient>; close(): Promise<unknown> }>;
