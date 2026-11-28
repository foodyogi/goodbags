// The released app version, read from package.json at build time (only this field is bundled)
import { version } from "../package.json";

export const APP_VERSION: string = version;
