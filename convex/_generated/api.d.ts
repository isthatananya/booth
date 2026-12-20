/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as captions from "../captions.js";
import type * as catchup from "../catchup.js";
import type * as demo from "../demo.js";
import type * as langs from "../langs.js";
import type * as questions from "../questions.js";
import type * as rooms from "../rooms.js";
import type * as segments from "../segments.js";
import type * as translate from "../translate.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  captions: typeof captions;
  catchup: typeof catchup;
  demo: typeof demo;
  langs: typeof langs;
  questions: typeof questions;
  rooms: typeof rooms;
  segments: typeof segments;
  translate: typeof translate;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
