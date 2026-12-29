import { auth, sheets } from "googleapis/build/src/apis/sheets/index.js";
import { storage } from "googleapis/build/src/apis/storage/index.js";

/**
 * The Google clients this server uses, from the installed `googleapis` package.
 *
 * Runtime code imports `google` from here, never from "googleapis": its root loads every Google API
 * (about 900 files), and Vercel traces them again for every function that reaches one. Type-only
 * imports from "googleapis" are fine. `_options` is where googleapis keeps defaults for all requests.
 */
export const google = { _options: {}, auth, sheets, storage };
